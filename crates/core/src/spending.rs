//! The one state machine for money. Nothing else moves a paid job or an approval.
//!
//! Every amount is in hundredths of what its provider counts in, credits or dollars, whatever the field is called.
//! An approval is for one provider, so nothing in here ever adds two units. [`Money`] refuses to.
//!
//! An [`Account`] is one approval and every paid job under it. Its totals are always added up from
//! its jobs, so they can't drift. Three promises hold whatever crashes:
//!
//! 1. Credits are set aside before a worker can take a job, never past the cap. At each provider one
//!    job is on its way there at a time, and a few may be in the works.
//! 2. A job is sent to its provider once. The answer to [`Step::Submitting`] is the only
//!    permission to send, and it is given once.
//! 3. When nobody can say whether the provider charged, the job stays `unknown` with its credits
//!    set aside until the director settles it. After a restore that is every job that wasn't over,
//!    because the backup may be from before it was sent. See [`Account::after_restore`].

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::ops::Not;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_with::skip_serializing_none;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::data::Recipe;
use crate::data::spending::{Approval, ApprovalStatus, Moderation, Paid, PaidState};
use crate::job::{Job, JobStatus, JobType, MAX_ATTEMPTS};
use crate::providers::{self, Unit};
use crate::{Fields, Refusal};

/// The most any price, cap or charge may be: one million credits or dollars. Anything above it is a mistake.
pub const MOST: u64 = 100_000_000;

/// How many jobs a provider may work on at once. Each of them can cost more than its price before ALM
/// notices, so this is also the most that can go wrong past a cap.
const MOST_OUT: usize = 3;

pub fn check_amount(hundredths: u64) -> Result<(), Refusal> {
    if hundredths <= MOST {
        return Ok(());
    }
    Err(Refusal::invalid(
        "An amount can't be more than 1,000,000 credits or dollars.",
    ))
}

/// An amount and what it is in. Two of them only add up when they are in the same.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Money {
    unit: Unit,
    hundredths: u64,
}

impl Money {
    pub const fn new(unit: Unit, hundredths: u64) -> Self {
        Self { unit, hundredths }
    }

    /// An amount of this provider's, in what it counts in.
    pub fn at(provider: &str, hundredths: u64) -> Self {
        Self::new(providers::unit_of(provider), hundredths)
    }

    pub const fn unit(self) -> Unit {
        self.unit
    }

    pub const fn hundredths(self) -> u64 {
        self.hundredths
    }

    /// Refuses credits and dollars together, because there is no rate between them that ALM could know.
    pub fn plus(self, other: Self) -> Result<Self, Refusal> {
        if self.unit != other.unit {
            return Err(Refusal::new(
                "mixed_units",
                format!("{self} and {other} don't add up."),
            ));
        }
        let hundredths = self.hundredths.saturating_add(other.hundredths);
        check_amount(hundredths)?;
        Ok(Self { hundredths, ..self })
    }
}

/// "$1.23", "42 credits", "0.5 credits", "1 credit"
impl fmt::Display for Money {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (whole, part) = (self.hundredths / 100, self.hundredths % 100);
        let exact = format!("{whole}.{part:02}");
        let short = exact.trim_end_matches('0').trim_end_matches('.');
        match self.unit {
            Unit::Usd => write!(f, "${exact}"),
            Unit::Credits if self.hundredths == 100 => write!(f, "{short} credit"),
            Unit::Credits => write!(f, "{short} credits"),
            Unit::None => f.write_str(short),
        }
    }
}

/// The input of a `quote` job.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuoteInput {
    pub items: Vec<QuoteItem>,
}

/// What somebody pays for: a take of a shot, or a voice for a line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Subject {
    Shot(Uuid),
    Beat(Uuid),
}

impl Subject {
    pub const fn id(self) -> Uuid {
        match self {
            Self::Shot(id) | Self::Beat(id) => id,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "WrittenItem", into = "WrittenItem")]
pub struct QuoteItem {
    pub subject: Subject,
    pub recipe: Recipe,
}

#[skip_serializing_none]
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WrittenItem {
    shot_id: Option<Uuid>,
    beat_id: Option<Uuid>,
    recipe: Recipe,
}

impl TryFrom<WrittenItem> for QuoteItem {
    type Error = Refusal;

    fn try_from(item: WrittenItem) -> Result<Self, Refusal> {
        let subject = match (item.shot_id, item.beat_id) {
            (Some(shot), None) => Subject::Shot(shot),
            (None, Some(beat)) => Subject::Beat(beat),
            _ => return Err(Refusal::invalid("an item needs a `shotId` or a `beatId`")),
        };
        Ok(Self {
            subject,
            recipe: item.recipe,
        })
    }
}

impl From<QuoteItem> for WrittenItem {
    fn from(item: QuoteItem) -> Self {
        let (shot_id, beat_id) = match item.subject {
            Subject::Shot(shot) => (Some(shot), None),
            Subject::Beat(beat) => (None, Some(beat)),
        };
        Self {
            shot_id,
            beat_id,
            recipe: item.recipe,
        }
    }
}

/// The result of a `quote` job: one price for each item, in the same order.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteResult {
    pub centicredits: Vec<u64>,
    /// What the director has left at the provider, when it says so.
    pub balance_centicredits: Option<u64>,
    /// The SHA-256 of the very file that goes out for each reference, for each item in the same order.
    /// It may only be left out when no item has a file.
    #[serde(default)]
    pub reference_hashes: Option<Vec<BTreeMap<Uuid, String>>>,
}

impl QuoteResult {
    /// Refuses hashes that don't say exactly which file goes out for each reference of each item. Without them nobody
    /// could tell later whether the director's yes was to what goes out.
    pub fn check_references(&self, items: &[QuoteItem]) -> Result<(), Refusal> {
        let Some(all) = &self.reference_hashes else {
            let has_files = |item: &QuoteItem| !item.recipe.reference_asset_ids.is_empty();
            return if items.iter().any(has_files) {
                Err(Refusal::invalid(
                    "A quote for something with files has to say in `referenceHashes` which ones they are.",
                ))
            } else {
                Ok(())
            };
        };
        if all.len() != items.len() {
            return Err(Refusal::invalid(
                "A quote's `referenceHashes` need one entry for each item.",
            ));
        }
        for (hashes, item) in all.iter().zip(items) {
            let wanted: BTreeSet<&Uuid> = item.recipe.reference_asset_ids.iter().collect();
            if !hashes.keys().eq(wanted) {
                return Err(Refusal::invalid(
                    "A quote's `referenceHashes` have to name each file of its item, and no other.",
                ));
            }
            if !hashes.values().all(|hash| is_sha256(hash)) {
                return Err(Refusal::invalid(
                    "Each of a quote's `referenceHashes` has to be a SHA-256 in small hex letters.",
                ));
            }
        }
        Ok(())
    }

    /// The sum, if every price and the sum itself make sense. A quote is for one provider, so all of it is in
    /// what that one counts in.
    pub fn total(&self, provider: &str) -> Result<Money, Refusal> {
        let mut prices = self.centicredits.iter();
        prices.try_fold(Money::at(provider, 0), |sum, price| {
            sum.plus(Money::at(provider, *price))
        })
    }
}

fn is_sha256(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// The input of a `generate` job. ALM writes it from a quote.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum GenerateInput {
    Take {
        quote_id: Uuid,
        shot_id: Uuid,
        take_id: Uuid,
        recipe: Recipe,
        /// Who the quote was about.
        #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
        people: BTreeSet<Uuid>,
        /// The files as they were priced, by their asset. The worker sends these or nothing.
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
        reference_hashes: BTreeMap<Uuid, String>,
    },
    Voice {
        quote_id: Uuid,
        beat_id: Uuid,
        /// What the line said and who said it when it was priced.
        line: String,
        speaker: Option<String>,
        recipe: Recipe,
        #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
        people: BTreeSet<Uuid>,
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
        reference_hashes: BTreeMap<Uuid, String>,
    },
}

impl GenerateInput {
    pub const fn recipe(&self) -> &Recipe {
        match self {
            Self::Take { recipe, .. } | Self::Voice { recipe, .. } => recipe,
        }
    }

    /// The quote that the director saw the price in.
    pub const fn quote_id(&self) -> Uuid {
        match self {
            Self::Take { quote_id, .. } | Self::Voice { quote_id, .. } => *quote_id,
        }
    }

    pub const fn people(&self) -> &BTreeSet<Uuid> {
        match self {
            Self::Take { people, .. } | Self::Voice { people, .. } => people,
        }
    }

    /// The files it was priced with, by their asset. Empty when it has none, or is from before ALM wrote them down.
    pub const fn reference_hashes(&self) -> &BTreeMap<Uuid, String> {
        match self {
            Self::Take {
                reference_hashes, ..
            }
            | Self::Voice {
                reference_hashes, ..
            } => reference_hashes,
        }
    }

    pub const fn subject(&self) -> Subject {
        match self {
            Self::Take { shot_id, .. } => Subject::Shot(*shot_id),
            Self::Voice { beat_id, .. } => Subject::Beat(*beat_id),
        }
    }
}

/// What a worker says about a paid job it holds.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Step {
    /// "I am about to call the provider." The worker calls it only after ALM says yes.
    #[expect(
        clippy::empty_enum_variants_with_brackets,
        reason = "serde lets unknown fields through on a tagged unit variant"
    )]
    Submitting {},
    /// The provider took the job and gave it this id.
    Accepted { provider_job_id: String },
    /// The provider certainly never took the job, so nothing was charged.
    Unsent {
        error: String,
        /// A file isn't the one it was priced with any more, so nobody may try it again without a new yes.
        #[serde(default, skip_serializing_if = "Not::not")]
        reference_changed: bool,
        /// Its filter turned it down.
        moderation: Option<Moderation>,
    },
    /// The provider finished, and its own records say what it charged after any refund.
    Settled {
        outcome: Settlement,
        charged_centicredits: u64,
        result: Option<Fields>,
        error: Option<String>,
        /// Its filter turned it down. Not with `succeeded`.
        moderation: Option<Moderation>,
    },
    /// The call may or may not have reached the provider, or nobody can say what it charged. A file
    /// that arrived anyway counts once the director settles the cost.
    Unclear {
        error: String,
        result: Option<Fields>,
        /// Its filter turned it down, and only what that cost is in doubt.
        moderation: Option<Moderation>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Settlement {
    Succeeded,
    Failed,
    Refunded,
}

impl Settlement {
    const fn states(self) -> (PaidState, JobStatus) {
        match self {
            Self::Succeeded => (PaidState::Succeeded, JobStatus::Succeeded),
            Self::Failed => (PaidState::Failed, JobStatus::Failed),
            Self::Refunded => (PaidState::Refunded, JobStatus::Failed),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Approved,
    Declined,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Account {
    pub approval: Approval,
    /// By id. `UUIDv7` ids sort by age, so the oldest job goes first.
    pub jobs: BTreeMap<Uuid, Job>,
}

impl Account {
    /// Adds one priced take or voice. A new recipe may join an approval that has room, a new shot
    /// or line may not.
    pub fn add(
        &mut self,
        id: Uuid,
        approval_id: Uuid,
        input: &GenerateInput,
        quote: u64,
    ) -> Result<(), Refusal> {
        let state = match self.approval.status {
            ApprovalStatus::Requested => PaidState::Quoted,
            ApprovalStatus::Approved => PaidState::Approved,
            ApprovalStatus::Declined | ApprovalStatus::Expired | ApprovalStatus::Spent => {
                return Err(Refusal::new(
                    "approval_over",
                    "That approval is over, so this needs a new one.",
                ));
            }
        };
        let recipe = input.recipe();
        if recipe.provider != self.approval.provider {
            let message = format!("That approval is only for {}.", self.approval.provider);
            return Err(Refusal::new("needs_approval", message));
        }
        let (what, is_covered) = match input.subject() {
            Subject::Shot(shot) => ("shot", self.approval.shot_ids.contains(&shot)),
            Subject::Beat(beat) => ("line", self.approval.beat_ids.contains(&beat)),
        };
        if !self.approval.standing && !is_covered {
            let message =
                format!("That approval doesn't cover this {what}, so it needs a new one.");
            return Err(Refusal::new("needs_approval", message));
        }
        let waiting = self.sum(|paid| {
            if matches!(paid.state, PaidState::Quoted | PaidState::Approved) {
                paid.quote_centicredits
            } else {
                0
            }
        });
        check_amount(quote)?;
        if waiting
            .checked_add(quote)
            .is_none_or(|all| all > self.approval.left())
        {
            return Err(Refusal::new(
                "over_cap",
                "That costs more than the approval has left.",
            ));
        }
        let Ok(Value::Object(fields)) = serde_json::to_value(input) else {
            return Err(Refusal::invalid("ALM can't store that recipe."));
        };
        let mut job = Job::queued(JobType::Generate, fields);
        job.paid = Some(Paid {
            provider: recipe.provider.clone(),
            model: recipe.model.clone(),
            approval_id: Some(approval_id),
            quote_centicredits: quote,
            reserved_centicredits: 0,
            charged_centicredits: None,
            provider_job_id: None,
            state,
            stopped_provider: false,
            reference_changed: false,
            moderation: None,
        });
        self.jobs.insert(id, job);
        Ok(())
    }

    /// The director's click. Declining an approval he gave earlier stops everything not yet sent.
    pub fn decide(&mut self, decision: Decision, cap: Option<u64>) -> Result<(), Refusal> {
        use ApprovalStatus::{Approved, Declined, Expired, Requested, Spent};
        cap.map_or(Ok(()), check_amount)?;
        match (self.approval.status, decision) {
            (Requested, Decision::Approved) => {
                self.approval.status = Approved;
                self.approval.cap_centicredits = cap.unwrap_or(self.approval.cap_centicredits);
                let quoted = self
                    .paid_mut()
                    .filter(|paid| paid.state == PaidState::Quoted);
                quoted.for_each(|paid| paid.state = PaidState::Approved);
                Ok(())
            }
            (Requested | Approved, Decision::Declined) => {
                self.approval.status = Declined;
                self.cancel_unsent("The director said no to this one.");
                Ok(())
            }
            // The answer to the first click got lost.
            (Approved, Decision::Approved)
                if cap.is_none_or(|cap| cap == self.approval.cap_centicredits) =>
            {
                Ok(())
            }
            (Declined, Decision::Declined) => Ok(()),
            (Approved | Declined | Expired | Spent, _) => Err(Refusal::new(
                "already_decided",
                "That request was already settled. Ask for a new one.",
            )),
        }
    }

    /// Ends an approval whose time is up. A job the provider has goes on and settles as usual.
    pub fn expire(&mut self, now: OffsetDateTime) {
        let open = matches!(
            self.approval.status,
            ApprovalStatus::Requested | ApprovalStatus::Approved
        );
        if open && self.approval.expires_at <= now {
            self.approval.status = ApprovalStatus::Expired;
            self.cancel_unsent("The approval ran out before this take could start.");
        }
    }

    fn end_if_spent(&mut self) {
        if self.approval.status == ApprovalStatus::Approved
            && self.approval.spent_centicredits >= self.approval.cap_centicredits
        {
            self.approval.status = ApprovalStatus::Spent;
            self.cancel_unsent("All that the approval allowed is spent.");
        }
    }

    /// Ends every waiting job that can never fit, even if every unclear job gives its credits back.
    fn end_too_dear(&mut self) {
        let cap = self.approval.cap_centicredits;
        let most = cap.saturating_sub(self.approval.spent_centicredits);
        for job in self.jobs.values_mut() {
            let is_too_dear =
                |paid: &Paid| paid.state == PaidState::Approved && paid.quote_centicredits > most;
            if job.paid.as_ref().is_some_and(is_too_dear) {
                let why = "It costs more than the approval has left.";
                close(job, why, JobStatus::Failed);
            }
        }
    }

    /// The oldest job the director allowed that hasn't had its turn, fits under the cap now, and isn't for
    /// something with an unclear job.
    fn next(&self, unsettled: &BTreeSet<Uuid>) -> Option<Uuid> {
        let left = self.approval.left();
        let fits =
            |paid: &Paid| paid.state == PaidState::Approved && paid.quote_centicredits <= left;
        let mut jobs = self.jobs.iter();
        jobs.find(|(_, job)| {
            let is_held = target(job).is_some_and(|target| unsettled.contains(&target));
            !is_held && job.paid.as_ref().is_some_and(fits)
        })
        .map(|(id, _)| *id)
    }

    /// Sets credits aside for a job.
    fn reserve(&mut self, id: Uuid) {
        if let Some(paid) = self.jobs.get_mut(&id).and_then(|job| job.paid.as_mut()) {
            paid.state = PaidState::Reserved;
            paid.reserved_centicredits = paid.quote_centicredits;
        }
        self.add_up();
    }

    /// The shots and lines that have a job in this state.
    fn targets_in(&self, wanted: PaidState) -> impl Iterator<Item = Uuid> {
        let jobs = self.jobs.values().filter(move |job| {
            let state = job.paid.as_ref().map(|paid| paid.state);
            state == Some(wanted)
        });
        jobs.filter_map(target)
    }

    /// Ends a job that didn't go out, and says why.
    pub fn refuse(&mut self, id: Uuid, why: &str) {
        if let Some(job) = self.jobs.get_mut(&id)
            && job
                .paid
                .as_ref()
                .is_some_and(|paid| matches!(paid.state, PaidState::Quoted | PaidState::Approved))
        {
            close(job, why, JobStatus::Cancelled);
        }
        self.add_up();
    }

    /// Takes a job back from its worker before it is sent, to wait for its turn again.
    pub fn hold_back(&mut self, id: Uuid) {
        if let Some(job) = self.jobs.get_mut(&id)
            && job.status == JobStatus::Running
            && let Some(paid) = &mut job.paid
            && paid.state == PaidState::Reserved
        {
            paid.state = PaidState::Approved;
            paid.reserved_centicredits = 0;
            job.status = JobStatus::Queued;
        }
        self.add_up();
    }

    /// Moves a paid job one step. When this refuses [`Step::Submitting`], the job may have changed
    /// too, so store the account either way.
    pub fn report(&mut self, id: Uuid, step: Step, provider_open: bool) -> Result<(), Refusal> {
        let job = self.jobs.get_mut(&id).ok_or_else(moved_on)?;
        if job.status != JobStatus::Running {
            // The answer to the last report got lost, so the worker sent it again.
            let is_repeat = has_happened(job, &step);
            return is_repeat.then_some(()).ok_or_else(moved_on);
        }
        let paid = job.paid.as_mut().ok_or_else(moved_on)?;
        let done = match (paid.state, step) {
            (PaidState::Reserved, Step::Submitting {}) if !provider_open => {
                paid.state = PaidState::Approved;
                paid.reserved_centicredits = 0;
                job.status = JobStatus::Queued;
                Err(stopped(&paid.provider))
            }
            (PaidState::Reserved, Step::Submitting {}) => {
                paid.state = PaidState::Submitted;
                Ok(())
            }
            (PaidState::Submitted, Step::Submitting {}) => Err(Refusal::new(
                "already_submitted",
                "The provider may already have this job, so ALM won't send it again.",
            )),
            (PaidState::Submitted, Step::Accepted { provider_job_id }) => {
                accept(paid, provider_job_id)
            }
            (
                PaidState::Reserved | PaidState::Submitted,
                Step::Unsent {
                    error,
                    reference_changed,
                    moderation,
                },
            ) if paid.provider_job_id.is_none() => {
                paid.reference_changed = reference_changed;
                paid.moderation = moderation;
                close(job, &error, JobStatus::Failed);
                Ok(())
            }
            (PaidState::Submitted, step @ Step::Settled { .. }) => settle(job, step),
            (
                PaidState::Submitted,
                Step::Unclear {
                    error,
                    result,
                    moderation,
                },
            ) => {
                paid.moderation = moderation;
                lose_track(job, &error);
                job.result = result;
                Ok(())
            }
            _ => Err(Refusal::new(
                "paid_step",
                "A paid job can't take that step from where it is.",
            )),
        };
        self.drop_turned_down(id);
        self.add_up();
        done
    }

    /// Once a filter turned a take down, the others of the same shot or line that haven't gone out don't go either. Each
    /// would be turned down as well, and the director hasn't said yes to trying that.
    fn drop_turned_down(&mut self, id: Uuid) {
        let refused = self.jobs.get(&id).filter(|job| {
            job.paid
                .as_ref()
                .is_some_and(|paid| paid.moderation.is_some())
        });
        let Some(refused) = refused.and_then(target) else {
            return;
        };
        for (other, job) in &mut self.jobs {
            let is_waiting = job
                .paid
                .as_ref()
                .is_some_and(|paid| matches!(paid.state, PaidState::Quoted | PaidState::Approved));
            if *other != id && is_waiting && target(job) == Some(refused) {
                close(job, TURNED_DOWN, JobStatus::Cancelled);
            }
        }
    }

    /// Ends a job that its worker was about to send, because a filter turned the same shot or line down since the
    /// director's yes. It never failed, so nobody has a reason to try it again.
    pub fn turn_away(&mut self, id: Uuid) {
        if let Some(job) = self.jobs.get_mut(&id)
            && job
                .paid
                .as_ref()
                .is_some_and(|paid| paid.state == PaidState::Reserved)
        {
            close(job, TURNED_DOWN, JobStatus::Cancelled);
        }
        self.add_up();
    }

    /// The worker went quiet. Only a job the provider certainly doesn't have may start again, and
    /// one with a provider id may only be followed up.
    pub fn lose_worker(&mut self, id: Uuid) -> Result<(), Refusal> {
        let job = self.jobs.get_mut(&id).ok_or_else(moved_on)?;
        let Some(paid) = &job.paid else {
            return Err(moved_on());
        };
        if job.status != JobStatus::Running {
            return Err(moved_on());
        }
        let may_go_on = job.attempt < MAX_ATTEMPTS;
        let is_out = paid.state == PaidState::Submitted;
        if is_out && (paid.provider_job_id.is_none() || !may_go_on) {
            let why = "The worker stopped while the provider may have had this job.";
            lose_track(job, why);
        } else if may_go_on {
            job.status = JobStatus::Queued;
            job.progress = None;
        } else {
            let why = "The worker stopped partway, three times in a row.";
            close(job, why, JobStatus::Failed);
        }
        self.add_up();
        Ok(())
    }

    /// The director looked at the provider's own records and says what an unclear job cost.
    pub fn settle_unknown(&mut self, id: Uuid, charged: u64) -> Result<(), Refusal> {
        check_amount(charged)?;
        let not_unknown = || {
            Refusal::new(
                "not_unknown",
                "That job's cost isn't in doubt, so there is nothing to settle.",
            )
        };
        let job = self.jobs.get_mut(&id).ok_or_else(not_unknown)?;
        let paid = job.paid.as_mut().ok_or_else(not_unknown)?;
        let is_over = matches!(paid.state, PaidState::Failed | PaidState::Succeeded);
        if is_over && paid.charged_centicredits == Some(charged) {
            return Ok(());
        }
        if paid.state != PaidState::Unknown {
            return Err(not_unknown());
        }
        paid.stopped_provider = charged > paid.reserved_centicredits;
        paid.reserved_centicredits = 0;
        paid.charged_centicredits = Some(charged);
        let has_arrived = job.result.is_some();
        (paid.state, job.status) = if has_arrived {
            Settlement::Succeeded.states()
        } else {
            Settlement::Failed.states()
        };
        let why = if charged == 0 {
            "The provider never charged for this one."
        } else {
            "The provider charged for this one, but the take never arrived."
        };
        job.error = (!has_arrived).then(|| why.to_owned());
        self.add_up();
        Ok(())
    }

    /// The director has seen the overcharge and lets the provider go on.
    pub fn resume(&mut self) {
        for paid in self.paid_mut() {
            paid.stopped_provider = false;
        }
    }

    /// Whether an overcharge under this approval still stops its provider.
    pub fn stops_provider(&self) -> bool {
        self.paid().any(|paid| paid.stopped_provider)
    }

    /// A backup took the place of the database, so this account may be older than what really happened.
    /// Any job in it that wasn't over may have been approved, sent and charged since. Nobody can say, so
    /// each is `unknown` with its price set aside, and what was allowed then allows nothing now.
    pub fn after_restore(&mut self) {
        if matches!(
            self.approval.status,
            ApprovalStatus::Requested | ApprovalStatus::Approved
        ) {
            self.approval.status = ApprovalStatus::Expired;
        }
        for job in self.jobs.values_mut() {
            let Some(paid) = &mut job.paid else { continue };
            if matches!(
                paid.state,
                PaidState::Quoted
                    | PaidState::Approved
                    | PaidState::Reserved
                    | PaidState::Submitted
            ) {
                paid.reserved_centicredits = paid.quote_centicredits;
                let why =
                    "ALM came back from a backup, which may be from before this one was sent.";
                lose_track(job, why);
            }
        }
        self.add_up();
    }

    fn cancel_unsent(&mut self, why: &str) {
        for job in self.jobs.values_mut() {
            let state = job.paid.as_ref().map(|paid| paid.state);
            if matches!(
                state,
                Some(PaidState::Quoted | PaidState::Approved | PaidState::Reserved)
            ) {
                close(job, why, JobStatus::Cancelled);
            }
        }
        self.add_up();
    }

    fn add_up(&mut self) {
        self.approval.reserved_centicredits = self.sum(|paid| paid.reserved_centicredits);
        self.approval.spent_centicredits =
            self.sum(|paid| paid.charged_centicredits.unwrap_or_default());
    }

    fn paid(&self) -> impl Iterator<Item = &Paid> {
        self.jobs.values().filter_map(|job| job.paid.as_ref())
    }

    fn paid_mut(&mut self) -> impl Iterator<Item = &mut Paid> {
        self.jobs.values_mut().filter_map(|job| job.paid.as_mut())
    }

    fn sum(&self, amount: impl Fn(&Paid) -> u64) -> u64 {
        self.paid().map(amount).fold(0, u64::saturating_add)
    }
}

/// Lets one provider's next job go, the oldest first, whichever approval pays for it.
///
/// Pass every account that has a job waiting for this provider, out with it or stopping it. The next
/// one goes only when the provider has said which job is the one before, because its records don't
/// always say which job a charge was for. For the same reason only a few are in the works at once.
/// A shot has one of its takes out at a time, so when that one turns out unclear, nothing more was bought.
///
/// Nothing is bought again for a shot or a line whose last job may have been charged. `unsettled`
/// has those of every other account.
pub fn release<'a>(
    accounts: impl IntoIterator<Item = &'a mut Account>,
    mut unsettled: BTreeSet<Uuid>,
) {
    let mut accounts: Vec<&mut Account> = accounts.into_iter().collect();
    for account in &mut accounts {
        account.end_if_spent();
    }
    let is_out = |paid: &&Paid| paid.state == PaidState::Submitted;
    let is_leaving = |paid: &Paid| {
        paid.state == PaidState::Reserved || is_out(&paid) && paid.provider_job_id.is_none()
    };
    let is_held =
        |account: &&mut Account| account.stops_provider() || account.paid().any(is_leaving);
    let out: usize = accounts
        .iter()
        .map(|account| account.paid().filter(is_out).count())
        .sum();
    if accounts.iter().any(is_held) || out >= MOST_OUT {
        return;
    }
    for account in &mut accounts {
        account.end_too_dear();
        unsettled.extend(account.targets_in(PaidState::Unknown));
        unsettled.extend(account.targets_in(PaidState::Submitted));
    }
    let next = accounts.into_iter();
    let next = next.filter_map(|account| Some((account.next(&unsettled)?, account)));
    if let Some((id, account)) = next.min_by_key(|(id, _)| *id) {
        account.reserve(id);
    }
}

/// The shot or line a paid job is for.
pub fn target(job: &Job) -> Option<Uuid> {
    let id = job.input.get("shotId").or_else(|| job.input.get("beatId"));
    id?.as_str()?.parse().ok()
}

/// The sentence for anything a stopped provider holds up.
pub fn stopped(provider: &str) -> Refusal {
    Refusal::new(
        "provider_stopped",
        format!(
            "{provider} charged more than it quoted, so ALM sends it nothing until the director looks."
        ),
    )
}

fn moved_on() -> Refusal {
    Refusal::new("job_state", "That job has already moved on.")
}

/// Why something doesn't go out on a yes from before a filter's no.
pub const TURNED_DOWN: &str =
    "The provider's filter turned this one down, so another try needs a new yes from the director.";

/// A prompt as it is priced, shown and sent, letter for letter. No provider's own way of cleaning one up may change
/// it after the director's yes, so what they would do is done here first: no space around it, and no start that a
/// command line takes for a file or a flag. What is spoken can't have a word in front of it, so there that start goes.
///
/// `canonicalPrompt` in `apps/web/src/production/sanitize.ts` does the same.
pub fn canonical_prompt(text: &str, is_spoken: bool) -> String {
    let text = text.trim();
    let is_odd = |letter: char| matches!(letter, '@' | '-');
    if is_spoken {
        let rest = text.trim_start_matches(|letter: char| is_odd(letter) || letter.is_whitespace());
        return rest.to_owned();
    }
    if text.starts_with(is_odd) {
        format!("Shot: {text}")
    } else {
        text.to_owned()
    }
}

/// Writes down which job of the provider's this is. It never becomes another one.
fn accept(paid: &mut Paid, provider_job_id: String) -> Result<(), Refusal> {
    match &paid.provider_job_id {
        _ if provider_job_id.trim().is_empty() => Err(Refusal::invalid(
            "That isn't a provider's job id. Report `unclear` if you didn't get one.",
        )),
        Some(known) if *known != provider_job_id => Err(Refusal::new(
            "provider_job",
            "This job already has another id at the provider.",
        )),
        _ => {
            paid.provider_job_id = Some(provider_job_id);
            Ok(())
        }
    }
}

/// Ends a job that the provider finished, at what its own records say. Any other step leaves it as it is.
fn settle(job: &mut Job, step: Step) -> Result<(), Refusal> {
    let Step::Settled {
        outcome,
        charged_centicredits,
        result,
        error,
        moderation,
    } = step
    else {
        return Ok(());
    };
    let has_worked = outcome == Settlement::Succeeded;
    if has_worked && moderation.is_some() {
        return Err(Refusal::invalid(
            "A take that the provider turned down can't have succeeded.",
        ));
    }
    check_amount(charged_centicredits)?;
    let paid = job.paid.as_mut().ok_or_else(moved_on)?;
    paid.stopped_provider = charged_centicredits > paid.reserved_centicredits;
    paid.reserved_centicredits = 0;
    paid.charged_centicredits = Some(charged_centicredits);
    paid.moderation = moderation;
    (paid.state, job.status) = outcome.states();
    job.progress = None;
    job.result = result;
    job.error = (!has_worked)
        .then(|| error.unwrap_or_else(|| "The provider didn't say what went wrong.".to_owned()));
    Ok(())
}

/// Ends a job the provider never took.
fn close(job: &mut Job, why: &str, status: JobStatus) {
    job.status = status;
    job.progress = None;
    job.error = Some(why.to_owned());
    if let Some(paid) = &mut job.paid {
        paid.state = PaidState::Failed;
        paid.reserved_centicredits = 0;
        paid.charged_centicredits = Some(0);
    }
}

fn lose_track(job: &mut Job, why: &str) {
    job.status = JobStatus::Failed;
    job.progress = None;
    job.error = Some(why.to_owned());
    if let Some(paid) = &mut job.paid {
        paid.state = PaidState::Unknown;
    }
}

/// Whether a finished job already shows what this step would have done.
fn has_happened(job: &Job, step: &Step) -> bool {
    let Some(paid) = &job.paid else { return false };
    match step {
        Step::Settled {
            outcome,
            charged_centicredits,
            ..
        } => {
            paid.state == outcome.states().0
                && paid.charged_centicredits == Some(*charged_centicredits)
        }
        Step::Unsent { .. } => {
            matches!(job.status, JobStatus::Failed | JobStatus::Cancelled)
                && paid.state == PaidState::Failed
                && paid.charged_centicredits == Some(0)
        }
        Step::Unclear { .. } => paid.state == PaidState::Unknown,
        Step::Submitting {} | Step::Accepted { .. } => false,
    }
}

#[cfg(test)]
mod tests;
