//! What an API key that costs something with every use may spend in a month.
//!
//! Such a provider says what a call cost only afterwards, so nobody can approve a price. The director sets one cap
//! for each month instead, and it holds until they change it. Three promises hold, whatever crashes:
//!
//! 1. Without a cap nothing is called. Before a call its most is set aside, and never past the cap.
//! 2. Each call has an id of its own, and counts once however often it is reported.
//! 3. When nobody can say whether a call was charged, what was set aside for it stays so for that month. No
//!    worker can take that back.
//!
//! Sums are always added up from the calls, so they can't drift.

use std::fmt;

use serde::{Deserialize, Serialize};
use time::{OffsetDateTime, UtcOffset};

use crate::Refusal;
use crate::providers::{self, BillingKind, Provider};
use crate::spending::{Money, check_amount};

/// The provider behind this id, when it has a cap for each month. Any other never does: it is free, or it names
/// its price first.
pub fn provider(id: &str) -> Result<&'static Provider, Refusal> {
    let provider = providers::by_id(id);
    provider
        .filter(|provider| provider.billing.kind == BillingKind::Metered)
        .ok_or_else(|| {
            let who = providers::label_of(id);
            Refusal::new(
                "not_metered",
                format!("{who} has no monthly cap, because it isn't paid by use."),
            )
        })
}

pub fn all() -> impl Iterator<Item = &'static Provider> {
    let is_metered = |provider: &&Provider| provider.billing.kind == BillingKind::Metered;
    providers::all().iter().filter(is_metered)
}

/// A month in UTC, such as `2026-12`. A call belongs to the one in which it was allowed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Month {
    year: i32,
    month: u8,
}

impl Month {
    pub fn of(at: OffsetDateTime) -> Self {
        let at = at.to_offset(UtcOffset::UTC);
        Self {
            year: at.year(),
            month: at.month().into(),
        }
    }

    /// Reads what [`fmt::Display`] writes, and nothing else.
    pub fn read(text: &str) -> Option<Self> {
        let (year, month) = text.split_once('-')?;
        let read = Self {
            year: year.parse().ok()?,
            month: month.parse().ok()?,
        };
        let is_month = (1..=12).contains(&read.month) && read.to_string() == text;
        is_month.then_some(read)
    }
}

impl fmt::Display for Month {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:04}-{:02}", self.year, self.month)
    }
}

/// One provider's month. Amounts are hundredths of what it counts in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Meter {
    /// `None` until the director sets one.
    pub cap: Option<u64>,
    pub spent: u64,
    /// For calls that are out, and for those that may have been charged while nobody knows.
    pub reserved: u64,
}

impl Meter {
    /// What may still be set aside. Without a cap that is nothing.
    pub fn left(&self) -> u64 {
        let used = self.spent.saturating_add(self.reserved);
        self.cap.unwrap_or_default().saturating_sub(used)
    }

    /// Whether a call that costs this much at most may go out now.
    pub fn check(&self, provider: &Provider, estimate: u64) -> Result<(), Refusal> {
        check_amount(estimate)?;
        if estimate == 0 {
            return Err(Refusal::invalid(
                "A call to a metered provider costs something. Say how much at most, rounded up.",
            ));
        }
        let label = &provider.label;
        let cap = self.some_cap(provider)?;
        if estimate <= self.left() {
            return Ok(());
        }
        let amount = |hundredths| Money::new(provider.billing.unit, hundredths);
        Err(Refusal::new(
            "cap_reached",
            format!(
                "{label} has {} left of {} for this month, and this could cost {}. The director can raise the \
                 cap.",
                amount(self.left()),
                amount(cap),
                amount(estimate)
            ),
        ))
    }

    /// Whether a call that is counted in `reserved` already may still go out. The director can take the cap away or
    /// lower it between the first question and the same one again.
    pub fn check_held(&self, provider: &Provider) -> Result<(), Refusal> {
        let cap = self.some_cap(provider)?;
        let used = self.spent.saturating_add(self.reserved);
        if used <= cap {
            return Ok(());
        }
        let amount = |hundredths| Money::new(provider.billing.unit, hundredths);
        Err(Refusal::new(
            "cap_reached",
            format!(
                "{} is at {} of {} for this month with this call in it, so it may not go out any more. The \
                 director can raise the cap.",
                provider.label,
                amount(used),
                amount(cap)
            ),
        ))
    }

    fn some_cap(&self, provider: &Provider) -> Result<u64, Refusal> {
        self.cap.filter(|cap| *cap > 0).ok_or_else(|| {
            let why = format!(
                "{} costs money with every use, and the director hasn't set a monthly cap for it.",
                provider.label
            );
            Refusal::new("needs_approval", why)
        })
    }
}

/// One call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Charge {
    pub provider: String,
    /// The most it was said to cost. This much is set aside.
    pub estimate: u64,
    pub state: ChargeState,
    /// What it did cost, once somebody knows.
    pub charged: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChargeState {
    /// It may be on its way.
    Reserved,
    Charged,
    /// The provider certainly never got it.
    Released,
    /// Nobody knows whether it was charged.
    Unknown,
}

impl ChargeState {
    pub const ALL: [Self; 4] = [Self::Reserved, Self::Charged, Self::Released, Self::Unknown];

    /// As it is stored, and as JSON has it.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Reserved => "reserved",
            Self::Charged => "charged",
            Self::Released => "released",
            Self::Unknown => "unknown",
        }
    }

    pub fn read(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|state| state.name() == name)
    }

    /// Whether what was set aside for it still is.
    pub const fn is_held(self) -> bool {
        matches!(self, Self::Reserved | Self::Unknown)
    }
}

/// How a call ended, by the worker that made it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "outcome",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Outcome {
    /// The provider answered, and this is what it cost. A call that failed may have cost something too.
    Charged { actual_hundredths: u64 },
    /// It certainly never reached the provider.
    NotSent,
    /// It may have reached the provider, or nobody can say what it cost.
    Unknown,
}

impl Charge {
    /// Ends the call once. Hearing the same again changes nothing, and says so.
    pub fn settle(&mut self, outcome: Outcome) -> Result<bool, Refusal> {
        let (state, charged) = match outcome {
            Outcome::Charged { actual_hundredths } => {
                check_amount(actual_hundredths)?;
                (ChargeState::Charged, Some(actual_hundredths))
            }
            Outcome::NotSent => (ChargeState::Released, None),
            Outcome::Unknown => (ChargeState::Unknown, None),
        };
        if (self.state, self.charged) == (state, charged) {
            return Ok(false);
        }
        if self.state != ChargeState::Reserved {
            return Err(already_settled());
        }
        (self.state, self.charged) = (state, charged);
        Ok(true)
    }

    /// The same call asked about again, because the first answer got lost. One that is over is never made twice.
    /// Whether it may go out is for [`Meter::check_held`] to say.
    pub fn check_again(&self, provider: &str, estimate: u64) -> Result<(), Refusal> {
        if self.provider != provider || self.estimate != estimate {
            return Err(Refusal::new(
                "id_reused",
                "That id already belongs to another call, so nothing was set aside.",
            ));
        }
        if self.state == ChargeState::Reserved {
            return Ok(());
        }
        Err(already_settled())
    }
}

fn already_settled() -> Refusal {
    Refusal::new(
        "already_settled",
        "That call is over. A new one needs an id of its own.",
    )
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;
    use time::format_description::well_known::Rfc3339;

    use super::*;

    fn charge(estimate: u64) -> Charge {
        Charge {
            provider: "openai".to_owned(),
            estimate,
            state: ChargeState::Reserved,
            charged: None,
        }
    }

    #[test]
    fn only_who_is_paid_by_use_has_a_monthly_cap() {
        for id in ["openai", "anthropic", "gemini-api", "openrouter", "xai"] {
            assert_eq!(provider(id).unwrap().id, id);
        }
        // The subscription by its old name is no provider at all here.
        for id in ["codex", "ollama", "fal", "elevenlabs", "openai-api", ""] {
            assert_eq!(provider(id).unwrap_err().code, "not_metered", "{id}");
        }
        assert_eq!(all().count(), 5);
    }

    #[test]
    fn a_month_ends_in_utc() {
        let of = |at| Month::of(OffsetDateTime::parse(at, &Rfc3339).unwrap()).to_string();
        assert_eq!(of("2026-12-31T23:59:59Z"), "2026-12");
        assert_eq!(of("2027-01-01T00:59:59+01:00"), "2026-12");
        assert_eq!(of("2027-01-01T00:00:00Z"), "2027-01");
        assert_eq!(Month::read("2026-12").unwrap().to_string(), "2026-12");
        for bad in [
            "2026-13", "2026-1", "2026-00", "+2026-12", "2026", "", "a-b",
        ] {
            assert_eq!(Month::read(bad), None, "{bad}");
        }
    }

    #[test]
    fn nothing_goes_out_without_a_cap_or_past_it() {
        let openai = provider("openai").unwrap();
        let meter = |cap| Meter {
            cap,
            spent: 60,
            reserved: 30,
        };
        for none in [None, Some(0)] {
            let refused = meter(none).check(openai, 1).unwrap_err();
            assert_eq!(refused.code, "needs_approval");
        }
        assert!(meter(Some(100)).check(openai, 10).is_ok());
        let over = meter(Some(100)).check(openai, 11).unwrap_err();
        assert_eq!(over.code, "cap_reached");
        assert!(over.message.contains("$0.10 left of $1.00"), "{over}");
        // The director lowered it since.
        assert_eq!(meter(Some(50)).left(), 0);
        assert!(meter(Some(100)).check(openai, 0).is_err());
        assert!(meter(Some(u64::MAX)).check(openai, u64::MAX).is_err());
        // One that is set aside already isn't counted twice.
        assert!(meter(Some(90)).check_held(openai).is_ok());
        for (cap, code) in [
            (Some(89), "cap_reached"),
            (Some(0), "needs_approval"),
            (None, "needs_approval"),
        ] {
            let refused = meter(cap).check_held(openai).unwrap_err();
            assert_eq!(refused.code, code, "{cap:?}");
        }
    }

    #[test]
    fn a_call_ends_once() {
        let ends = [
            Outcome::Charged {
                actual_hundredths: 7,
            },
            Outcome::NotSent,
            Outcome::Unknown,
        ];
        for first in ends {
            for next in ends {
                let mut one = charge(10);
                assert_eq!(one.settle(first), Ok(true));
                let after = one.clone();
                let again = one.settle(next);
                assert_eq!(again.is_ok(), first == next, "{first:?} and then {next:?}");
                assert_eq!(one, after, "the first word stays");
                assert_eq!(
                    one.check_again("openai", 10).unwrap_err().code,
                    "already_settled"
                );
            }
        }
        let one = charge(10);
        assert!(one.check_again("openai", 10).is_ok());
        for (provider, estimate) in [("openai", 11), ("xai", 10)] {
            let other = one.check_again(provider, estimate).unwrap_err();
            assert_eq!(other.code, "id_reused");
        }
    }

    proptest! {
        /// Whatever is asked for and however it ends, what is out and spent stays under the cap, except for what a
        /// provider charged beyond the most it was said to cost.
        #[test]
        fn the_cap_holds_in_any_order(
            cap in 0_u64..300,
            steps in prop::collection::vec((any::<bool>(), 1_u64..90, 0_usize..4, 0_u64..120), 1..60)
        ) {
            let openai = provider("openai").unwrap();
            let mut calls: Vec<Charge> = Vec::new();
            for (is_new, estimate, how, actual) in steps {
                let held = |call: &&Charge| call.state.is_held();
                let meter = Meter {
                    cap: Some(cap),
                    spent: calls.iter().filter_map(|call| call.charged).sum(),
                    reserved: calls.iter().filter(held).map(|call| call.estimate).sum(),
                };
                if is_new && meter.check(openai, estimate).is_ok() {
                    prop_assert!(meter.spent + meter.reserved + estimate <= cap);
                    calls.push(charge(estimate));
                } else if let Some(call) = calls.iter_mut().rev().nth(how) {
                    let outcome = match how {
                        0 => Outcome::Unknown,
                        1 => Outcome::NotSent,
                        _ => Outcome::Charged { actual_hundredths: actual },
                    };
                    drop(call.settle(outcome));
                }
                let over: u64 = calls
                    .iter()
                    .map(|call| call.charged.unwrap_or_default().saturating_sub(call.estimate))
                    .sum();
                let held = |call: &&Charge| call.state.is_held();
                let reserved: u64 = calls.iter().filter(held).map(|call| call.estimate).sum();
                let spent: u64 = calls.iter().filter_map(|call| call.charged).sum();
                prop_assert!(spent + reserved <= cap + over);
            }
        }
    }
}
