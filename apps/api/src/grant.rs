//! `alm-api grant` records a spending approval that the director gave somewhere else.
//!
//! It writes straight to the database, so it only works in a shell on the server. That and
//! the director's own click are the only two ways an approval can exist.

use alm_core::providers::{Unit, unit_of};
use alm_core::spending::Money;
use time::format_description::well_known::{Iso8601, Rfc3339};
use time::{Date, OffsetDateTime, Time};

use crate::backup::Backups;
use crate::clock::Clock;
use crate::config::Config;
use crate::db::Db;
use crate::recovery::{Lock, Looked, look_over};
use crate::session::Session;
use crate::{App, Fatal, spending};

const USAGE: &str = "usage: alm-api grant --credits <whole number>, or --usd <whole number>, --provider <name> \
     --note <what the director said and where> --expires <2026-12-31 or 2026-12-31T18:00:00Z>";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grant {
    cap_centicredits: u64,
    provider: String,
    note: String,
    expires_at: OffsetDateTime,
}

impl Grant {
    pub fn from_args(args: &[String]) -> Result<Self, Fatal> {
        let (mut credits, mut usd) = (None, None);
        let (mut provider, mut note, mut expires) = (None, None, None);
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            let slot = match arg.as_str() {
                "--credits" => &mut credits,
                "--usd" => &mut usd,
                "--provider" => &mut provider,
                "--note" => &mut note,
                "--expires" => &mut expires,
                _ => return Err(USAGE.into()),
            };
            let value = args.next().map(|value| value.trim().to_owned());
            *slot = value.filter(|value| !value.is_empty());
        }
        let provider = provider.ok_or(USAGE)?;
        // Each counts in one of them, and nobody can say what the other would be worth there.
        let (amount, other, flag) = if unit_of(&provider) == Unit::Usd {
            (usd, credits, "--usd")
        } else {
            (credits, usd, "--credits")
        };
        let (Some(amount), None) = (amount, other) else {
            return Err(format!("a grant on {provider} needs {flag} and no other amount").into());
        };
        let amount: u64 = amount.parse()?;
        if amount == 0 {
            return Err("a grant of nothing allows nothing".into());
        }
        Ok(Self {
            cap_centicredits: amount.checked_mul(100).ok_or(USAGE)?,
            provider,
            note: note.ok_or(USAGE)?,
            expires_at: parse_expiry(&expires.ok_or(USAGE)?)?,
        })
    }

    /// Returns what it did, in a sentence.
    pub async fn run(self, config: Config) -> Result<String, Fatal> {
        // Whoever has this may be about to put another database in the place of this one, and an approval in the
        // old one would be gone, or would make it look newer than its backup.
        let _lock = Lock::try_take(&config.data_dir)?.ok_or(
            "ALM is running with this data folder, so nothing was recorded. Quit it, run this again, and then \
             start it",
        )?;
        let backups = Backups::new(&config.data_dir, &config.revision, config.fuse.clone());
        let why = match look_over(&config.data_dir, &backups).await? {
            // The server makes a backup before it changes an older one.
            Looked::Ready(place) if place.schema < Db::schema() => {
                Some("it is from an older ALM".to_owned())
            }
            Looked::Ready(_) => None,
            Looked::New => Some("there is none yet".to_owned()),
            Looked::Lost(why) => Some(why),
        };
        if let Some(why) = why {
            return Err(format!(
                "the database here isn't ready ({why}), so nothing was recorded. Start ALM once first, and quit \
                 it again"
            )
            .into());
        }
        let db = Db::open(&config.data_dir).await?;
        // Nobody talks to this one, so its secrets stay in here.
        let app = App::new(config, db, Clock::default(), Session::closed()?)?;
        let budget = (self.provider.as_str(), self.cap_centicredits);
        let recorded = spending::record_grant(&app, budget, &self.note, self.expires_at).await;
        app.db.close().await;
        let id = recorded?;
        Ok(format!(
            "recorded approval {id}: up to {} on {} until {}",
            Money::at(&self.provider, self.cap_centicredits),
            self.provider,
            self.expires_at.format(&Rfc3339)?
        ))
    }
}

/// A date alone lasts to the end of that day, in UTC.
fn parse_expiry(text: &str) -> Result<OffsetDateTime, time::error::Parse> {
    match Date::parse(text, &Iso8601::DATE) {
        Ok(date) => Ok(date.with_time(Time::MAX.truncate_to_second()).assume_utc()),
        Err(_not_a_date) => OffsetDateTime::parse(text, &Rfc3339),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(line: &str) -> Result<Grant, Fatal> {
        let args: Vec<String> = line.split('|').map(str::to_owned).collect();
        Grant::from_args(&args)
    }

    #[test]
    fn a_grant_says_everything_or_is_refused() {
        let whole = "--credits|200|--provider|higgsfield|--note|Said in chat|--expires|2026-12-31";
        let grant = parse(whole).unwrap();
        assert_eq!(grant.cap_centicredits, 20_000);
        assert_eq!(
            grant.expires_at.format(&Rfc3339).unwrap(),
            "2026-12-31T23:59:59Z"
        );
        for part in ["200", "higgsfield", "Said in chat", "2026-12-31"] {
            assert!(parse(&whole.replace(part, "")).is_err(), "without {part}");
        }
        assert!(parse(&whole.replace("200", "0")).is_err());
        assert!(parse(&whole.replace("200", "-5")).is_err());

        // Never dollars on somebody who counts in credits, or the other way around.
        let dollars = whole
            .replace("--credits", "--usd")
            .replace("higgsfield", "fal");
        assert_eq!(parse(&dollars).unwrap().cap_centicredits, 20_000);
        assert!(parse(&dollars.replace("--usd", "--credits")).is_err());
        assert!(parse(&whole.replace("--credits", "--usd")).is_err());
        assert!(parse(&format!("{whole}|--usd|5")).is_err());
    }
}
