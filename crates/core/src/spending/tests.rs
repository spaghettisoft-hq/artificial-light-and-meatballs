use std::collections::HashMap;

use proptest::prelude::*;
use time::Duration;

use super::*;

const SHOT: Uuid = Uuid::from_u128(1);
const BEAT: Uuid = Uuid::from_u128(3);
const APPROVAL: Uuid = Uuid::from_u128(2);
const EPOCH: OffsetDateTime = OffsetDateTime::UNIX_EPOCH;

fn account(cap: u64) -> Account {
    Account {
        approval: Approval {
            provider: "fake".to_owned(),
            shot_ids: [SHOT].into_iter().chain((0..20).map(shot)).collect(),
            beat_ids: vec![BEAT],
            standing: false,
            cap_centicredits: cap,
            basis: "Cut 1".to_owned(),
            status: ApprovalStatus::Requested,
            expires_at: EPOCH + Duration::days(1),
            reserved_centicredits: 0,
            spent_centicredits: 0,
            reason: "A take".to_owned(),
            words: None,
        },
        jobs: BTreeMap::new(),
    }
}

fn recipe(provider: &str) -> Recipe {
    Recipe {
        provider: provider.to_owned(),
        model: "reel".to_owned(),
        prompt: String::new(),
        params: Fields::new(),
        reference_asset_ids: Vec::new(),
        cost_centicredits: None,
        lines: None,
    }
}

fn input(shot_id: Uuid, provider: &str) -> GenerateInput {
    GenerateInput::Take {
        quote_id: Uuid::nil(),
        shot_id,
        take_id: Uuid::nil(),
        recipe: recipe(provider),
        people: BTreeSet::new(),
        reference_hashes: BTreeMap::new(),
    }
}

fn voice(beat_id: Uuid) -> GenerateInput {
    GenerateInput::Voice {
        quote_id: Uuid::nil(),
        beat_id,
        line: "It’s ten p.m.".to_owned(),
        speaker: None,
        recipe: recipe("fake"),
        people: BTreeSet::new(),
        reference_hashes: BTreeMap::new(),
    }
}

/// An approved account with these prices, and its first job claimable.
fn approved(cap: u64, prices: &[u64]) -> Account {
    let mut account = account(cap);
    for (at, price) in prices.iter().enumerate() {
        account
            .add(job(at), APPROVAL, &input(shot(at), "fake"), *price)
            .unwrap();
    }
    account.decide(Decision::Approved, None).unwrap();
    release([&mut account], BTreeSet::new());
    account
}

/// A shot of its own for each job, unless a test is about one shot.
fn shot(at: usize) -> Uuid {
    Uuid::from_u128(1000 + u128::try_from(at).unwrap())
}

fn job(at: usize) -> Uuid {
    Uuid::from_u128(100 + u128::try_from(at).unwrap())
}

fn state(account: &Account, at: usize) -> PaidState {
    account.jobs[&job(at)].paid.as_ref().unwrap().state
}

fn start(account: &mut Account, at: usize) {
    account.jobs.get_mut(&job(at)).unwrap().start().unwrap();
}

fn settled(outcome: Settlement, charged: u64) -> Step {
    Step::Settled {
        outcome,
        charged_centicredits: charged,
        result: None,
        error: None,
        moderation: None,
    }
}

fn unsent(error: &str) -> Step {
    Step::Unsent {
        error: error.to_owned(),
        reference_changed: false,
        moderation: None,
    }
}

fn accepted(id: &str) -> Step {
    Step::Accepted {
        provider_job_id: id.to_owned(),
    }
}

#[test]
fn nothing_can_start_before_owner_says_yes() {
    let mut account = account(1000);
    account
        .add(job(0), APPROVAL, &input(SHOT, "fake"), 400)
        .unwrap();
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 0), PaidState::Quoted);
    account.decide(Decision::Approved, Some(500)).unwrap();
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 0), PaidState::Reserved);
    assert_eq!(account.approval.reserved_centicredits, 400);
    // The same click again is harmless. A different one is not.
    account.decide(Decision::Approved, Some(500)).unwrap();
    assert!(account.decide(Decision::Approved, Some(900)).is_err());
}

#[test]
fn a_new_recipe_fits_under_the_cap_and_a_new_shot_does_not() {
    let mut account = approved(1000, &[400]);
    let mut add =
        |at, shot, provider, price| account.add(job(at), APPROVAL, &input(shot, provider), price);
    add(1, SHOT, "fake", 600).unwrap();
    assert_eq!(add(2, SHOT, "fake", 1).unwrap_err().code, "over_cap");
    let other = Uuid::from_u128(9);
    assert_eq!(add(2, other, "fake", 0).unwrap_err().code, "needs_approval");
    assert_eq!(add(2, SHOT, "else", 0).unwrap_err().code, "needs_approval");
}

#[test]
fn a_voice_shares_the_cap_and_needs_its_line_approved() {
    let mut account = approved(1000, &[400]);
    account.add(job(1), APPROVAL, &voice(BEAT), 600).unwrap();
    assert_eq!(state(&account, 1), PaidState::Approved);
    let mut add = |at, beat, price| account.add(job(at), APPROVAL, &voice(beat), price);
    assert_eq!(add(2, BEAT, 1).unwrap_err().code, "over_cap");
    // A shot's id doesn't cover a line.
    assert_eq!(add(2, SHOT, 0).unwrap_err().code, "needs_approval");
    account.approval.standing = true;
    account.add(job(2), APPROVAL, &voice(SHOT), 0).unwrap();
}

#[test]
fn an_overcharge_stops_the_provider() {
    let mut account = approved(1000, &[400, 400]);
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    account
        .report(job(0), settled(Settlement::Succeeded, 700), true)
        .unwrap();
    assert!(account.stops_provider());
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 1), PaidState::Approved);
    // Once the director lets it go on, what's left of the cap no longer fits the second take.
    account.resume();
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 1), PaidState::Failed);
    assert_eq!(account.approval.spent_centicredits, 700);
}

#[test]
fn a_provider_that_stops_late_still_stops_the_next_send() {
    let mut account = approved(1000, &[400]);
    start(&mut account, 0);
    let refused = account.report(job(0), Step::Submitting {}, false);
    assert_eq!(refused.unwrap_err().code, "provider_stopped");
    assert_eq!(state(&account, 0), PaidState::Approved);
    assert_eq!(account.approval.reserved_centicredits, 0);
}

#[test]
fn a_lost_reply_keeps_its_credits_until_owner_settles_it() {
    let mut account = approved(1000, &[400, 400, 200]);
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    // Asking again could mean the first answer led to a call.
    let again = account.report(job(0), Step::Submitting {}, true);
    assert_eq!(again.unwrap_err().code, "already_submitted");
    account.lose_worker(job(0)).unwrap();
    assert_eq!(state(&account, 0), PaidState::Unknown);
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 1), PaidState::Reserved);
    assert_eq!(account.approval.reserved_centicredits, 800);
    assert!(
        account
            .report(job(0), settled(Settlement::Refunded, 0), true)
            .is_err()
    );
    account.settle_unknown(job(0), 0).unwrap();
    account.settle_unknown(job(0), 0).unwrap();
    assert_eq!(account.approval.reserved_centicredits, 400);
    assert!(account.settle_unknown(job(1), 0).is_err());
}

#[test]
fn a_job_the_provider_named_is_followed_up_and_never_sent_again() {
    let mut account = approved(1000, &[400]);
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    account.report(job(0), accepted("a1"), true).unwrap();
    account.report(job(0), accepted("a1"), true).unwrap();
    assert!(account.report(job(0), accepted("b2"), true).is_err());
    let unsent = unsent("no");
    assert!(account.report(job(0), unsent, true).is_err());
    account.lose_worker(job(0)).unwrap();
    assert_eq!(account.jobs[&job(0)].status, JobStatus::Queued);
    start(&mut account, 0);
    assert!(account.report(job(0), Step::Submitting {}, true).is_err());
    account
        .report(job(0), settled(Settlement::Succeeded, 400), true)
        .unwrap();
    release([&mut account], BTreeSet::new());
    assert_eq!(account.approval.spent_centicredits, 400);
    assert_eq!(account.approval.status, ApprovalStatus::Approved);
}

#[test]
fn a_provider_gets_the_oldest_next_whoever_pays() {
    let mut later = account(1000);
    later
        .add(job(5), APPROVAL, &input(SHOT, "fake"), 100)
        .unwrap();
    later.decide(Decision::Approved, None).unwrap();
    let mut first = approved(1000, &[100, 100]);
    release([&mut later, &mut first], BTreeSet::new());
    assert_eq!(later.approval.reserved_centicredits, 0);
    let finish = |account: &mut Account, at| {
        start(account, at);
        account.report(job(at), Step::Submitting {}, true).unwrap();
        account
            .report(job(at), settled(Settlement::Succeeded, 100), true)
            .unwrap();
    };
    finish(&mut first, 0);
    // The oldest goes next, whatever order the accounts come in.
    release([&mut later, &mut first], BTreeSet::new());
    assert_eq!(state(&first, 1), PaidState::Reserved);
    // A lost job isn't out any more, as far as anybody can tell.
    start(&mut first, 1);
    first.report(job(1), Step::Submitting {}, true).unwrap();
    first.lose_worker(job(1)).unwrap();
    release([&mut first, &mut later], BTreeSet::new());
    assert_eq!(
        later.jobs[&job(5)].paid.as_ref().unwrap().state,
        PaidState::Reserved
    );
}

#[test]
fn a_few_are_in_the_works_and_one_is_on_its_way() {
    use PaidState::{Approved, Reserved, Submitted, Succeeded};
    let mut account = approved(1000, &[100; 5]);
    let states = |account: &Account| [0, 1, 2, 3, 4].map(|at| state(account, at));
    for at in 0..3 {
        start(&mut account, at);
        account.report(job(at), Step::Submitting {}, true).unwrap();
        // Until the provider says which job it is, nothing else goes there.
        release([&mut account], BTreeSet::new());
        assert_eq!(state(&account, at + 1), Approved);
        account
            .report(job(at), accepted(&format!("p{at}")), true)
            .unwrap();
        release([&mut account], BTreeSet::new());
    }
    assert_eq!(
        states(&account),
        [Submitted, Submitted, Submitted, Approved, Approved]
    );
    assert_eq!(account.approval.reserved_centicredits, 300);
    account
        .report(job(1), settled(Settlement::Succeeded, 100), true)
        .unwrap();
    release([&mut account], BTreeSet::new());
    assert_eq!(
        states(&account),
        [Submitted, Succeeded, Submitted, Reserved, Approved]
    );
}

#[test]
fn a_shot_has_one_take_out_at_a_time() {
    let mut account = account(1000);
    for (at, on) in [(0, shot(1)), (1, shot(1)), (2, shot(2))] {
        account
            .add(job(at), APPROVAL, &input(on, "fake"), 100)
            .unwrap();
    }
    account.decide(Decision::Approved, None).unwrap();
    release([&mut account], BTreeSet::new());
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    account.report(job(0), accepted("p0"), true).unwrap();
    release([&mut account], BTreeSet::new());
    // If the first turns out unclear, the second must not have been bought.
    assert_eq!(state(&account, 1), PaidState::Approved);
    assert_eq!(state(&account, 2), PaidState::Reserved);
}

#[test]
fn a_job_that_does_not_fit_gives_its_turn_to_the_oldest_that_does() {
    let mut first = approved(1000, &[300, 600]);
    first
        .add(job(9), APPROVAL, &input(SHOT, "fake"), 100)
        .unwrap();
    start(&mut first, 0);
    first.report(job(0), Step::Submitting {}, true).unwrap();
    // It cost more, so the second one can't fit any more.
    first
        .report(job(0), settled(Settlement::Succeeded, 500), true)
        .unwrap();
    first.resume();
    let mut second = account(1000);
    second
        .add(job(5), APPROVAL, &input(SHOT, "fake"), 100)
        .unwrap();
    second.decide(Decision::Approved, None).unwrap();
    release([&mut first, &mut second], BTreeSet::new());
    assert_eq!(state(&first, 1), PaidState::Failed);
    assert_eq!(state(&second, 5), PaidState::Reserved);
    assert_eq!(state(&first, 9), PaidState::Approved);
}

#[test]
fn nothing_is_bought_again_for_a_shot_whose_last_take_is_unclear() {
    let mut account = account(1000);
    for (at, shot) in [(0, SHOT), (1, SHOT), (2, shot(2))] {
        account
            .add(job(at), APPROVAL, &input(shot, "fake"), 100)
            .unwrap();
    }
    account.decide(Decision::Approved, None).unwrap();
    // Somebody else's unclear job counts too.
    release([&mut account], BTreeSet::from([SHOT, shot(2)]));
    assert_eq!(state(&account, 0), PaidState::Approved);
    release([&mut account], BTreeSet::new());
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    account.lose_worker(job(0)).unwrap();
    // The other shot goes on.
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 1), PaidState::Approved);
    assert_eq!(state(&account, 2), PaidState::Reserved);
    start(&mut account, 2);
    account.report(job(2), unsent("No"), true).unwrap();
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 1), PaidState::Approved);
    account.settle_unknown(job(0), 100).unwrap();
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 1), PaidState::Reserved);
}

#[test]
fn after_a_restore_nothing_goes_out_and_every_open_job_is_unclear() {
    use PaidState::{Approved, Failed, Quoted, Reserved, Submitted, Succeeded, Unknown};
    let mut open = approved(1000, &[100; 5]);
    for at in 0..3 {
        start(&mut open, at);
        open.report(job(at), Step::Submitting {}, true).unwrap();
        open.report(job(at), accepted(&format!("p{at}")), true)
            .unwrap();
        release([&mut open], BTreeSet::new());
    }
    open.report(job(0), settled(Settlement::Succeeded, 90), true)
        .unwrap();
    open.report(job(1), settled(Settlement::Failed, 0), true)
        .unwrap();
    release([&mut open], BTreeSet::new());
    let states = |account: &Account| [0, 1, 2, 3, 4].map(|at| state(account, at));
    assert_eq!(
        states(&open),
        [Succeeded, Failed, Submitted, Reserved, Approved]
    );
    let mut asked = account(300);
    asked
        .add(job(9), APPROVAL, &input(SHOT, "fake"), 300)
        .unwrap();
    assert_eq!(state(&asked, 9), Quoted);

    for _ in 0..2 {
        open.after_restore();
        asked.after_restore();
    }
    assert_eq!(
        states(&open),
        [Succeeded, Failed, Unknown, Unknown, Unknown]
    );
    assert_eq!(state(&asked, 9), Unknown);
    for account in [&open, &asked] {
        assert_eq!(account.approval.status, ApprovalStatus::Expired);
        assert_eq!(account.approval.reserved_centicredits, 300);
    }
    assert_eq!(open.approval.spent_centicredits, 90);
    release([&mut open, &mut asked], BTreeSet::new());
    assert_eq!(state(&open, 4), Unknown);
    assert!(open.decide(Decision::Approved, None).is_err());
    let sent = open.report(job(3), Step::Submitting {}, true);
    assert!(sent.is_err());
    // Only the director ends them, with what the provider's own records say.
    open.settle_unknown(job(3), 0).unwrap();
    assert_eq!(state(&open, 3), Failed);
}

#[test]
fn an_unclear_job_that_cost_too_much_stops_the_provider_too() {
    let mut account = approved(1000, &[300, 300]);
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    account.lose_worker(job(0)).unwrap();
    account.settle_unknown(job(0), 400).unwrap();
    assert!(account.stops_provider());
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 1), PaidState::Approved);
    account.resume();
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 1), PaidState::Reserved);
}

#[test]
fn a_file_that_arrived_counts_once_its_cost_is_settled() {
    let mut account = approved(1000, &[400, 400]);
    let file = Fields::from_iter([("assetId".to_owned(), Value::from("a"))]);
    for (at, result) in [(0, Some(file.clone())), (1, None)] {
        start(&mut account, at);
        account.report(job(at), Step::Submitting {}, true).unwrap();
        let error = "No charge in the records.".to_owned();
        let step = Step::Unclear {
            error,
            result,
            moderation: None,
        };
        account.report(job(at), step.clone(), true).unwrap();
        account.report(job(at), step, true).unwrap();
        assert_eq!(state(&account, at), PaidState::Unknown);
        release([&mut account], BTreeSet::new());
    }
    assert_eq!(account.approval.reserved_centicredits, 800);
    for at in [0, 1] {
        account.settle_unknown(job(at), 300).unwrap();
        account.settle_unknown(job(at), 300).unwrap();
        assert!(account.settle_unknown(job(at), 299).is_err());
    }
    assert_eq!(state(&account, 0), PaidState::Succeeded);
    assert_eq!(account.jobs[&job(0)].status, JobStatus::Succeeded);
    assert_eq!(account.jobs[&job(0)].result, Some(file));
    assert_eq!(account.jobs[&job(0)].error, None);
    assert_eq!(state(&account, 1), PaidState::Failed);
    assert_eq!(account.approval.spent_centicredits, 600);
}

#[test]
fn time_running_out_stops_only_what_was_not_sent() {
    let mut account = approved(1000, &[400, 400]);
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    account.expire(EPOCH);
    assert_eq!(account.approval.status, ApprovalStatus::Approved);
    account.expire(EPOCH + Duration::days(1));
    assert_eq!(account.approval.status, ApprovalStatus::Expired);
    assert_eq!(account.jobs[&job(1)].status, JobStatus::Cancelled);
    account
        .report(job(0), settled(Settlement::Failed, 100), true)
        .unwrap();
    release([&mut account], BTreeSet::new());
    assert_eq!(account.approval.spent_centicredits, 100);
    assert_eq!(account.approval.status, ApprovalStatus::Expired);
}

#[test]
fn credits_read_like_the_app_writes_them() {
    let all =
        [0, 50, 100, 1205, 4200, 10_000].map(|all| Money::new(Unit::Credits, all).to_string());
    let want = [
        "0 credits",
        "0.5 credits",
        "1 credit",
        "12.05 credits",
        "42 credits",
        "100 credits",
    ];
    assert_eq!(all, want);
}

#[test]
fn a_lower_cap_holds_takes_while_an_unclear_one_may_give_its_credits_back() {
    let mut account = account(800);
    for at in 0..2 {
        account
            .add(job(at), APPROVAL, &input(shot(at), "fake"), 400)
            .unwrap();
    }
    account.decide(Decision::Approved, Some(500)).unwrap();
    release([&mut account], BTreeSet::new());
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    account.lose_worker(job(0)).unwrap();
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 1), PaidState::Approved);
    account.settle_unknown(job(0), 0).unwrap();
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 1), PaidState::Reserved);
}

#[test]
fn a_take_that_can_never_fit_does_not_wait_for_an_unclear_one() {
    let mut account = approved(1000, &[400, 300, 200]);
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    account.lose_worker(job(0)).unwrap();
    release([&mut account], BTreeSet::new());
    start(&mut account, 1);
    account.report(job(1), Step::Submitting {}, true).unwrap();
    account
        .report(job(1), settled(Settlement::Succeeded, 900), true)
        .unwrap();
    // 100 are left even if the unclear 400 come back.
    account.resume();
    release([&mut account], BTreeSet::new());
    assert_eq!(state(&account, 2), PaidState::Failed);
}

#[test]
fn a_provider_job_needs_a_real_id() {
    let mut account = approved(1000, &[400]);
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    for empty in ["", "  "] {
        assert!(account.report(job(0), accepted(empty), true).is_err());
    }
    account.lose_worker(job(0)).unwrap();
    assert_eq!(state(&account, 0), PaidState::Unknown);
}

/// One thing that may happen next. Numbers pick a worker or a job, and wrap around.
#[derive(Debug, Clone)]
enum Act {
    /// A take or a voice under one of the approvals, at this price.
    Quote(usize, bool, u64),
    Decide(usize, Decision, u64),
    Claim(usize),
    /// The worker asks to send, and the answer arrives or gets lost.
    Send {
        worker: usize,
        answered: bool,
    },
    Accept(usize),
    /// The charge is this many hundredths of the quote.
    Finish {
        worker: usize,
        outcome: Settlement,
        percent: u64,
        answered: bool,
    },
    /// Nothing was sent, maybe because a file changed after its price.
    GiveUp(usize, bool),
    /// The worker lost track, with or without the file.
    Unclear(usize, bool),
    /// The worker dies, or its lease runs out while it is still at work.
    Crash {
        worker: usize,
        still_alive: bool,
    },
    Resume,
    SettleUnknown(usize, u64),
    Wait,
}

fn act() -> impl Strategy<Value = Act> {
    let worker = 0..WORKERS;
    let account = 0..2_usize;
    let decision = prop_oneof![9 => Just(Decision::Approved), 1 => Just(Decision::Declined)];
    let outcome = prop_oneof![
        3 => Just(Settlement::Succeeded),
        1 => Just(Settlement::Failed),
        1 => Just(Settlement::Refunded),
    ];
    let percent = prop_oneof![8 => 0..=100_u64, 1 => 101..300_u64];
    prop_oneof![
        6 => (account.clone(), any::<bool>(), 0..600_u64)
            .prop_map(|(account, speaks, price)| Act::Quote(account, speaks, price)),
        3 => (account, decision, 0..2000_u64)
            .prop_map(|(account, decision, cap)| Act::Decide(account, decision, cap)),
        8 => worker.clone().prop_map(Act::Claim),
        8 => (worker.clone(), prop::bool::weighted(0.8))
            .prop_map(|(worker, answered)| Act::Send { worker, answered }),
        6 => worker.clone().prop_map(Act::Accept),
        8 => (worker.clone(), outcome, percent, prop::bool::weighted(0.8)).prop_map(
            |(worker, outcome, percent, answered)| Act::Finish { worker, outcome, percent, answered }
        ),
        1 => (worker.clone(), any::<bool>())
            .prop_map(|(worker, changed)| Act::GiveUp(worker, changed)),
        2 => (worker.clone(), any::<bool>())
            .prop_map(|(worker, has_file)| Act::Unclear(worker, has_file)),
        3 => (worker, any::<bool>())
            .prop_map(|(worker, still_alive)| Act::Crash { worker, still_alive }),
        2 => Just(Act::Resume),
        2 => (0..20_usize, 0..600_u64).prop_map(|(at, charged)| Act::SettleUnknown(at, charged)),
        1 => Just(Act::Wait),
    ]
}

const WORKERS: usize = 4;

/// Two approvals on one provider, a few workers that make every mistake a real one can, and a count of
/// what the provider got.
struct World {
    accounts: [Account; 2],
    now: OffsetDateTime,
    /// What each worker believes it holds, even after ALM gave the job to the other one.
    holds: [Option<Uuid>; WORKERS],
    /// Who ALM says holds each job.
    leases: HashMap<Uuid, usize>,
    sent: HashMap<Uuid, u32>,
    /// What was set aside when each job was sent.
    set_aside: HashMap<Uuid, u64>,
}

impl World {
    fn new() -> Self {
        let [mut first, mut second] = [account(1500), account(700)];
        first.approval.expires_at = EPOCH + Duration::hours(12);
        second.approval.expires_at = EPOCH + Duration::hours(6);
        Self {
            accounts: [first, second],
            now: EPOCH,
            holds: [None; WORKERS],
            leases: HashMap::new(),
            sent: HashMap::new(),
            set_aside: HashMap::new(),
        }
    }

    /// The account a job belongs to.
    fn of(&mut self, id: Uuid) -> &mut Account {
        let mut accounts = self.accounts.iter_mut();
        accounts
            .find(|account| account.jobs.contains_key(&id))
            .unwrap()
    }

    fn paid(&mut self, id: Uuid) -> Paid {
        self.of(id).jobs[&id].paid.clone().unwrap()
    }

    fn is_open(&self) -> bool {
        !self.accounts.iter().any(Account::stops_provider)
    }

    /// What the server does after every step.
    fn tidy(&mut self) {
        for account in &mut self.accounts {
            account.expire(self.now);
        }
        release(&mut self.accounts, BTreeSet::new());
    }

    /// A report counts only from the worker that holds the lease.
    fn report(&mut self, worker: usize, step: Step) -> Result<(), Refusal> {
        let id = self.holds[worker].ok_or_else(moved_on)?;
        if self.leases.get(&id) != Some(&worker) {
            self.holds[worker] = None;
            return Err(moved_on());
        }
        let open = self.is_open();
        self.of(id).report(id, step, open)
    }

    fn step(&mut self, act: &Act) {
        // A refusal is a normal answer. The promises below have to hold either way.
        match act {
            Act::Quote(at, speaks, price) => {
                let id = job(self.accounts.iter().map(|account| account.jobs.len()).sum());
                let input = if *speaks {
                    voice(BEAT)
                } else {
                    input(shot(usize::try_from(*price % 3).unwrap()), "fake")
                };
                let _refused = self.accounts[*at].add(id, APPROVAL, &input, *price);
            }
            Act::Decide(at, decision, cap) => {
                let _refused = self.accounts[*at].decide(*decision, Some(*cap));
            }
            Act::Claim(worker) => self.claim(*worker),
            Act::Send { worker, answered } => self.send(*worker, *answered),
            Act::Accept(worker) => self.accept(*worker),
            Act::Finish {
                worker,
                outcome,
                percent,
                answered,
            } => self.finish(*worker, *outcome, *percent, *answered),
            Act::GiveUp(worker, reference_changed) => {
                let step = Step::Unsent {
                    error: "refused".to_owned(),
                    reference_changed: *reference_changed,
                    moderation: None,
                };
                let _refused = self.report(*worker, step);
            }
            Act::Unclear(worker, has_file) => {
                let error = "timed out".to_owned();
                let result = has_file.then(Fields::new);
                let step = Step::Unclear {
                    error,
                    result,
                    moderation: None,
                };
                let _refused = self.report(*worker, step);
            }
            Act::Crash {
                worker,
                still_alive,
            } => self.crash(*worker, *still_alive),
            Act::Resume => self.accounts.iter_mut().for_each(Account::resume),
            Act::SettleUnknown(at, charged) => {
                for account in &mut self.accounts {
                    let _refused = account.settle_unknown(job(*at), *charged);
                }
            }
            Act::Wait => self.now += Duration::hours(1),
        }
        self.tidy();
    }

    fn claim(&mut self, worker: usize) {
        let open = self.is_open();
        let mut jobs = self
            .accounts
            .iter_mut()
            .flat_map(|account| &mut account.jobs);
        let next = jobs.find(|(_, job)| {
            let state = job.paid.as_ref().unwrap().state;
            let may_go = state == PaidState::Submitted || (state == PaidState::Reserved && open);
            job.status == JobStatus::Queued && may_go
        });
        if let Some((id, job)) = next {
            job.start().unwrap();
            self.leases.insert(*id, worker);
            self.holds[worker] = Some(*id);
        }
    }

    fn send(&mut self, worker: usize, answered: bool) {
        let Some(id) = self.holds[worker] else { return };
        let allowed = self.report(worker, Step::Submitting {}).is_ok();
        if allowed {
            let reserved = self.paid(id).reserved_centicredits;
            self.set_aside.insert(id, reserved);
        }
        if allowed && answered {
            *self.sent.entry(id).or_default() += 1;
        }
    }

    fn accept(&mut self, worker: usize) {
        // Only a job the provider really has gets an id from it.
        if let Some(id) = self.holds[worker]
            && self.sent.contains_key(&id)
        {
            let _refused = self.report(worker, accepted(&id.to_string()));
        }
    }

    fn finish(&mut self, worker: usize, outcome: Settlement, percent: u64, answered: bool) {
        let Some(id) = self.holds[worker].filter(|id| self.sent.contains_key(id)) else {
            return;
        };
        let charged = self.paid(id).quote_centicredits * percent / 100;
        let first = self.report(worker, settled(outcome, charged));
        if first.is_ok() && !answered {
            let before = self.accounts.clone();
            self.report(worker, settled(outcome, charged)).unwrap();
            assert_eq!(self.accounts, before, "a repeated report changed something");
        }
    }

    fn crash(&mut self, worker: usize, still_alive: bool) {
        if let Some(id) = self.holds[worker]
            && self.leases.get(&id) == Some(&worker)
        {
            let _finished_already = self.of(id).lose_worker(id);
            self.leases.remove(&id);
        }
        if !still_alive {
            self.holds[worker] = None;
        }
    }

    fn check(&self) -> Result<(), TestCaseError> {
        prop_assert!(self.sent.values().all(|times| *times == 1), "sent twice");
        let is_out =
            |paid: &&Paid| matches!(paid.state, PaidState::Reserved | PaidState::Submitted);
        let all = || self.accounts.iter().flat_map(Account::paid);
        let out = all().filter(is_out).count();
        prop_assert!(out <= MOST_OUT, "too many at once");
        let leaving = all()
            .filter(is_out)
            .filter(|paid| paid.provider_job_id.is_none());
        prop_assert!(leaving.count() <= 1, "two on their way at once");
        let targets = |state| {
            self.accounts
                .iter()
                .flat_map(move |account| account.targets_in(state))
        };
        let unsettled: BTreeSet<Uuid> = targets(PaidState::Unknown).collect();
        let mut going: Vec<Uuid> = targets(PaidState::Reserved)
            .chain(targets(PaidState::Submitted))
            .collect();
        going.sort_unstable();
        prop_assert!(
            going.windows(2).all(|two| two[0] != two[1]),
            "two takes of one shot at once"
        );
        for account in &self.accounts {
            self.check_money(account)?;
            // Nothing waits for nobody: when the provider is free, whatever still waits can't fit yet.
            let is_free = out == 0 && self.is_open();
            let left = account.approval.left();
            let mut waiting = account.jobs.values().filter(|job| {
                let paid = job.paid.as_ref().unwrap();
                paid.state == PaidState::Approved && paid.quote_centicredits <= left
            });
            prop_assert!(
                !is_free || waiting.all(|job| unsettled.contains(&target(job).unwrap())),
                "stuck"
            );
            // Nothing goes out for a shot or a line whose last job may have been charged.
            let mut going = account.jobs.values().filter(|job| {
                let paid = job.paid.as_ref().unwrap();
                paid.state == PaidState::Reserved
            });
            prop_assert!(
                going.all(|job| !unsettled.contains(&target(job).unwrap())),
                "bought again"
            );
        }
        Ok(())
    }

    fn check_money(&self, account: &Account) -> Result<(), TestCaseError> {
        let approval = &account.approval;
        prop_assert_eq!(
            approval.reserved_centicredits,
            account.sum(|paid| paid.reserved_centicredits)
        );
        // What was set aside for jobs that finished, plus what is set aside now.
        let mut promised = 0;
        for (id, job) in &account.jobs {
            let paid = job.paid.as_ref().unwrap();
            let charged = paid.charged_centicredits.unwrap_or_default();
            // The director may settle an unclear job at any price.
            promised += self.set_aside.get(id).map_or(0, |set| charged.min(*set));
            promised += paid.reserved_centicredits;
            if paid.state == PaidState::Unknown {
                prop_assert_eq!(paid.reserved_centicredits, self.set_aside[id]);
            }
            if paid.reference_changed {
                let end = (paid.state, paid.charged_centicredits);
                prop_assert_eq!(end, (PaidState::Failed, Some(0)), "a changed file");
            }
            // The provider got it, so ALM must not say it never did.
            if self.sent.contains_key(id) {
                prop_assert!(!matches!(
                    paid.state,
                    PaidState::Quoted | PaidState::Approved | PaidState::Reserved
                ));
            }
        }
        prop_assert!(promised <= approval.cap_centicredits, "past the cap");
        Ok(())
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    #[test]
    fn money_never_runs_away(acts in prop::collection::vec(act(), 1..120)) {
        let mut world = World::new();
        for act in &acts {
            world.step(act);
            world.check()?;
        }
    }
}

#[test]
fn amounts_say_what_they_are_in() {
    let said = |provider, hundredths| Money::at(provider, hundredths).to_string();
    for (hundredths, credits, usd) in [
        (0, "0 credits", "$0.00"),
        (50, "0.5 credits", "$0.50"),
        (100, "1 credit", "$1.00"),
        (123, "1.23 credits", "$1.23"),
        (4200, "42 credits", "$42.00"),
    ] {
        assert_eq!(said("higgsfield", hundredths), credits);
        assert_eq!(said("fal", hundredths), usd);
        assert_eq!(
            said("fake", hundredths),
            credits,
            "from before the registry"
        );
    }
}

#[test]
fn credits_and_dollars_never_add_up() {
    let (credits, usd) = (Money::at("higgsfield", 100), Money::at("fal", 100));
    for (one, other) in [(credits, usd), (usd, credits)] {
        assert_eq!(one.plus(other).unwrap_err().code, "mixed_units");
    }
    // Two that count in the same do.
    let both = credits.plus(Money::at("elevenlabs", 50)).unwrap();
    assert_eq!((both.unit(), both.hundredths()), (Unit::Credits, 150));
    assert!(usd.plus(Money::at("fal", MOST)).is_err());

    let prices = QuoteResult {
        centicredits: vec![100, 23],
        balance_centicredits: None,
        reference_hashes: None,
    };
    assert_eq!(prices.total("fal").unwrap().to_string(), "$1.23");
    assert_eq!(prices.total("fake").unwrap().to_string(), "1.23 credits");

    // An approval in one can't pay for a take in the other.
    let mut account = account(1000);
    account.approval.provider = "fal".to_owned();
    let refused = account.add(job(0), APPROVAL, &input(SHOT, "higgsfield"), 100);
    assert_eq!(refused.unwrap_err().code, "needs_approval");
}

#[test]
fn a_quote_names_the_very_file_of_each_reference_and_no_other() {
    let (one, two) = (Uuid::from_u128(71), Uuid::from_u128(72));
    let item = |files: Vec<Uuid>| QuoteItem {
        subject: Subject::Shot(SHOT),
        recipe: Recipe {
            reference_asset_ids: files,
            ..recipe("fake")
        },
    };
    let hash = "0a".repeat(32);
    let of = |ids: &[Uuid], hash: &str| -> BTreeMap<Uuid, String> {
        ids.iter().map(|id| (*id, hash.to_owned())).collect()
    };
    let items = [item(vec![two, one, two]), item(vec![])];
    let check = |reference_hashes| {
        let prices = QuoteResult {
            centicredits: vec![100, 100],
            balance_centicredits: None,
            reference_hashes,
        };
        prices.check_references(&items).map_err(|error| error.code)
    };
    assert_eq!(check(None), Err("invalid_data"), "nobody would know which");
    assert_eq!(
        check(Some(vec![of(&[one, two], &hash), BTreeMap::new()])),
        Ok(())
    );
    let wrong = [
        vec![],
        vec![of(&[one, two], &hash)],
        vec![of(&[one], &hash), BTreeMap::new()],
        vec![of(&[one, two, SHOT], &hash), BTreeMap::new()],
        vec![BTreeMap::new(), of(&[one, two], &hash)],
        vec![of(&[one, two], &hash.to_uppercase()), BTreeMap::new()],
        vec![of(&[one, two], &"0".repeat(63)), BTreeMap::new()],
        vec![of(&[one, two], &"g".repeat(64)), BTreeMap::new()],
    ];
    for hashes in wrong {
        assert_eq!(
            check(Some(hashes.clone())),
            Err("invalid_data"),
            "{hashes:?}"
        );
    }
}

#[test]
fn a_paid_job_keeps_the_files_it_was_priced_with() {
    let file = Uuid::from_u128(71);
    for mut input in [input(SHOT, "fake"), voice(BEAT)] {
        let written = serde_json::to_value(&input).unwrap();
        assert_eq!(written.get("referenceHashes"), None);
        assert_eq!(
            serde_json::from_value::<GenerateInput>(written).unwrap(),
            input,
            "one from before"
        );
        let (GenerateInput::Take {
            reference_hashes, ..
        }
        | GenerateInput::Voice {
            reference_hashes, ..
        }) = &mut input;
        reference_hashes.insert(file, "0a".repeat(32));
        let written = serde_json::to_value(&input).unwrap();
        assert_eq!(
            written["referenceHashes"][file.to_string()],
            "0a".repeat(32)
        );
        assert_eq!(
            serde_json::from_value::<GenerateInput>(written).unwrap(),
            input
        );
    }
}

#[test]
fn a_job_whose_file_changed_after_its_price_says_so_for_good() {
    let changed: Step = serde_json::from_value(serde_json::json!({
        "type": "unsent", "error": "A file changed.", "referenceChanged": true
    }))
    .unwrap();
    for is_out in [false, true] {
        let mut account = approved(1000, &[400]);
        start(&mut account, 0);
        if is_out {
            account.report(job(0), Step::Submitting {}, true).unwrap();
        }
        account.report(job(0), changed.clone(), true).unwrap();
        // The answer to the first report got lost.
        account.report(job(0), changed.clone(), true).unwrap();
        let paid = account.jobs[&job(0)].paid.as_ref().unwrap();
        assert!(paid.reference_changed);
        assert_eq!(
            (paid.state, paid.charged_centicredits),
            (PaidState::Failed, Some(0))
        );
        assert_eq!(account.approval.reserved_centicredits, 0);
        let written = serde_json::to_value(paid).unwrap();
        assert_eq!(written["referenceChanged"], true);
    }

    let mut account = approved(1000, &[400]);
    start(&mut account, 0);
    account.report(job(0), unsent("No"), true).unwrap();
    let paid = serde_json::to_value(&account.jobs[&job(0)].paid).unwrap();
    assert_eq!(paid.get("referenceChanged"), None, "any other end");
}

#[test]
fn what_a_filter_turned_down_says_so_for_good_and_costs_what_the_provider_says() {
    let step = |more: Value| -> Step {
        let Value::Object(mut step) = more else {
            panic!("a step is an object")
        };
        step.insert("error".to_owned(), "The filter said no.".into());
        serde_json::from_value(Value::Object(step)).unwrap()
    };
    let refunded = serde_json::json!({ "type": "settled", "outcome": "refunded", "chargedCenticredits": 0, "moderation": "nsfw" });
    let unsent = serde_json::json!({ "type": "unsent", "moderation": "content_policy" });
    let unclear = serde_json::json!({ "type": "unclear", "moderation": "ip_detected" });
    for (said, state, word) in [
        (refunded, PaidState::Refunded, "nsfw"),
        (unsent, PaidState::Failed, "content_policy"),
        (unclear, PaidState::Unknown, "ip_detected"),
    ] {
        let mut account = approved(1000, &[400]);
        start(&mut account, 0);
        account.report(job(0), Step::Submitting {}, true).unwrap();
        account.report(job(0), step(said.clone()), true).unwrap();
        // The answer to the first report got lost.
        account.report(job(0), step(said), true).unwrap();
        if state == PaidState::Unknown {
            assert_eq!(account.approval.reserved_centicredits, 400);
            account.settle_unknown(job(0), 0).unwrap();
        } else {
            assert_eq!(account.jobs[&job(0)].paid.as_ref().unwrap().state, state);
        }
        let paid = serde_json::to_value(&account.jobs[&job(0)].paid).unwrap();
        assert_eq!(paid["moderation"], word);
        assert_eq!(paid["chargedCenticredits"], 0);
        assert_eq!(account.approval.spent_centicredits, 0);
    }

    // Nothing that arrived was turned down.
    let mut account = approved(1000, &[400]);
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    let both = step(serde_json::json!({
        "type": "settled", "outcome": "succeeded", "chargedCenticredits": 400, "moderation": "nsfw"
    }));
    assert!(account.report(job(0), both, true).is_err());
    account
        .report(job(0), settled(Settlement::Succeeded, 400), true)
        .unwrap();
    let paid = serde_json::to_value(&account.jobs[&job(0)].paid).unwrap();
    assert_eq!(paid.get("moderation"), None);
}

#[test]
fn a_filters_no_to_one_take_ends_the_others_of_that_shot_and_no_other() {
    let steps = [
        serde_json::json!({ "type": "unsent", "error": "No.", "moderation": "content_policy" }),
        serde_json::json!({ "type": "settled", "outcome": "refunded", "chargedCenticredits": 0, "moderation": "nsfw" }),
        serde_json::json!({ "type": "unclear", "error": "No.", "moderation": "nsfw" }),
    ];
    for step in steps {
        let mut account = account(2000);
        for (at, on) in [(0, shot(0)), (1, shot(0)), (2, shot(1))] {
            account
                .add(job(at), APPROVAL, &input(on, "fake"), 400)
                .unwrap();
        }
        account.decide(Decision::Approved, None).unwrap();
        release([&mut account], BTreeSet::new());
        start(&mut account, 0);
        account.report(job(0), Step::Submitting {}, true).unwrap();
        let step: Step = serde_json::from_value(step).unwrap();
        account.report(job(0), step, true).unwrap();
        let other = &account.jobs[&job(1)];
        assert_eq!(other.status, JobStatus::Cancelled);
        assert_eq!(other.error.as_deref(), Some(TURNED_DOWN));
        let paid = other.paid.as_ref().unwrap();
        assert_eq!(
            (paid.state, paid.charged_centicredits, paid.moderation),
            (PaidState::Failed, Some(0), None)
        );
        release([&mut account], BTreeSet::new());
        assert_eq!(
            state(&account, 2),
            PaidState::Reserved,
            "another shot goes on"
        );
    }
}

#[test]
fn a_job_that_is_turned_away_gives_its_credits_back_and_was_no_failure() {
    let mut account = approved(1000, &[400]);
    start(&mut account, 0);
    account.turn_away(job(0));
    assert_eq!(account.jobs[&job(0)].status, JobStatus::Cancelled);
    assert_eq!(account.approval.reserved_centicredits, 0);
    // Its worker hears a no, and says that it never sent it.
    account.report(job(0), unsent("No."), true).unwrap();
    assert_eq!(account.jobs[&job(0)].status, JobStatus::Cancelled);
    // One that is out already stays what it is.
    let mut account = approved(1000, &[400]);
    start(&mut account, 0);
    account.report(job(0), Step::Submitting {}, true).unwrap();
    account.turn_away(job(0));
    assert_eq!(state(&account, 0), PaidState::Submitted);
}

#[test]
fn a_prompt_is_cleaned_up_once_and_before_anybody_sees_it() {
    for (written, sent) in [
        ("Turn", "Turn"),
        ("  Turn.\n\nSlowly \n", "Turn.\n\nSlowly"),
        ("@image1 is the look", "Shot: @image1 is the look"),
        ("- a list", "Shot: - a list"),
        (" ", ""),
    ] {
        assert_eq!(canonical_prompt(written, false), sent);
        assert_eq!(canonical_prompt(sent, false), sent);
    }
    // Nobody may hear a word that isn't in the line.
    for (line, said) in [
        ("- Well.", "Well."),
        (" @Karen, hi", "Karen, hi"),
        ("--", ""),
    ] {
        assert_eq!(canonical_prompt(line, true), said);
    }
}

#[test]
fn a_quote_for_something_with_files_says_which_ones() {
    let mut item = QuoteItem {
        subject: Subject::Shot(shot(0)),
        recipe: input(shot(0), "fake").recipe().clone(),
    };
    let bare = QuoteResult {
        centicredits: vec![400],
        balance_centicredits: None,
        reference_hashes: None,
    };
    bare.check_references(std::slice::from_ref(&item)).unwrap();
    item.recipe.reference_asset_ids = vec![Uuid::from_u128(7)];
    assert!(bare.check_references(&[item]).is_err());
}
