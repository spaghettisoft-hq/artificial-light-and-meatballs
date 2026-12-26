//! What has to be so after every step, whatever happened.

use std::collections::BTreeMap;

use tear_host::Failure;

use crate::lab::{Lab, hold};
use crate::look::{Job, Look};

impl Lab {
    pub fn check(&self) -> Result<(), Failure> {
        self.check_words()?;
        self.check_accounts()?;
        self.check_provider()?;
        self.check_meter()?;
        self.check_engine()?;
        self.check_unknown()?;
        self.check_freeze()?;
        self.check_jobs()
    }

    /// The last thing the server said yes to is what each line says.
    fn check_words(&self) -> Result<(), Failure> {
        let mut last = BTreeMap::new();
        for typed in &self.memory.typed {
            last.insert(typed.beat, &typed.text);
        }
        for (beat, text) in last {
            let (_, line) = &self.look.lines[&beat];
            hold(line == text, "acked-survives-kill", || {
                format!("a line says {line:?}, and the last that was kept is {text:?}")
            })?;
        }
        Ok(())
    }

    fn check_accounts(&self) -> Result<(), Failure> {
        for approval in &self.look.approvals {
            let jobs = || {
                let paid = self.look.paid().map(|(_, paid)| paid);
                paid.filter(|paid| paid.approval == approval.id)
            };
            let reserved: u64 = jobs().map(|paid| paid.reserved).sum();
            let spent: u64 = jobs().map(|paid| paid.charged).sum();
            hold(
                (reserved, spent) == (approval.reserved, approval.spent),
                "totals-add-up",
                || format!("its jobs have {reserved} set aside and {spent} spent: {approval:?}"),
            )?;
            // A provider may charge more than it said. That is the only way past a cap.
            let over: u64 = jobs()
                .map(|paid| paid.charged.saturating_sub(paid.quote))
                .sum();
            let is_within = reserved + spent <= approval.cap + over;
            hold(is_within, "within-cap", || {
                format!("{reserved} set aside and {spent} spent: {approval:?}")
            })?;
        }
        Ok(())
    }

    /// By the provider's own records, which no restore changes.
    fn check_provider(&self) -> Result<(), Failure> {
        let twice = self.memory.bills.iter().find(|(_, bill)| bill.times > 1);
        hold(twice.is_none(), "sent-at-most-once", || {
            format!("{twice:?}")
        })?;
        let mut bought = BTreeMap::new();
        for bill in self.memory.bills.values() {
            let cost = bill.charged.unwrap_or(bill.quote).min(bill.quote);
            *bought.entry(bill.approval).or_insert(0) += cost;
        }
        for approval in &self.look.approvals {
            let sent = bought.get(&approval.id).copied().unwrap_or_default();
            hold(sent <= approval.cap, "within-cap", || {
                format!("the provider got jobs for {sent}: {approval:?}")
            })?;
        }
        let paid = || self.look.paid().map(|(_, paid)| paid);
        let is_leaving =
            |state: &str, is_named: bool| state == "reserved" || state == "submitted" && !is_named;
        let leaving = paid().filter(|paid| is_leaving(&paid.state, paid.provider_job.is_some()));
        let leaving = leaving.count();
        hold(leaving <= 1, "one-leaving-per-provider", || {
            format!("{leaving} are on their way")
        })?;
        let out = paid().filter(|paid| paid.state == "submitted").count();
        hold(out <= 3, "at-most-three-out", || format!("{out} are out"))
    }

    fn check_unknown(&self) -> Result<(), Failure> {
        for id in &self.memory.unknown {
            let job = self.look.job(*id);
            hold(
                job.is_none_or(Job::is_held_back),
                "unknown-stays-until-settled",
                || format!("nobody settled it, and now there is {job:?}"),
            )?;
        }
        Ok(())
    }

    /// Right after a recovery every paid job that wasn't over is unclear, with its whole price set aside. That
    /// goes for those that weren't over before it, and for those that the backup only knows from before they were.
    /// One that the backup never knew is gone.
    pub fn check_restored(&self, before: &Look) -> Result<(), Failure> {
        let is_open = |state: &str| {
            matches!(
                state,
                "quoted" | "approved" | "reserved" | "submitted" | "unknown"
            )
        };
        for (job, paid) in self.look.paid() {
            let was = before.job(job.id).map_or("", Job::state);
            let is_over = matches!(
                &*paid.state,
                "succeeded" | "failed" | "refunded" | "cancelled"
            );
            let is_so = job.is_held_back() || (is_over && !is_open(was));
            hold(is_so, "restore-leaves-unknown", || {
                format!("a job that was {was:?} is {job:?}")
            })?;
        }
        Ok(())
    }

    fn check_freeze(&self) -> Result<(), Failure> {
        if !self.look.is_frozen {
            return Ok(());
        }
        let mut open = self.look.approvals.iter();
        let open = open.find(|approval| matches!(&*approval.status, "requested" | "approved"));
        let mut going = self.look.paid();
        let going = going.find(|(job, _)| job.is_going());
        hold(
            open.is_none() && going.is_none(),
            "restore-freezes-money",
            || format!("{open:?} and {going:?}"),
        )
    }

    fn check_jobs(&self) -> Result<(), Failure> {
        let look = &self.look;
        for job in &look.jobs {
            let has_lease = look.leases.contains_key(&job.id);
            hold(
                job.status != "running" || has_lease,
                "running-job-has-a-lease",
                || format!("{job:?}"),
            )?;
            hold(job.attempt <= 3, "three-attempts-at-most", || {
                format!("{job:?}")
            })?;
            let is_out = job
                .paid
                .as_ref()
                .is_some_and(|paid| paid.state == "submitted" && paid.provider_job.is_none());
            hold(
                !(is_out && job.status == "queued"),
                "paid-job-never-requeued-after-submit",
                || format!("{job:?}"),
            )?;
        }
        hold(look.ended_twice.is_empty(), "ends-once", || {
            format!("{:?}", look.ended_twice)
        })?;
        for id in &self.memory.cancelled {
            let status = look.job(*id).map(|job| job.status.as_str());
            hold(
                status == Some("cancelled"),
                "cancelled-stays-cancelled",
                || format!("it is {status:?}"),
            )?;
        }
        Ok(())
    }

    /// Whatever is unclear now stays that until the director settles it.
    pub fn remember_unknown(&mut self) {
        let paid = self.look.paid();
        let unknown = paid.filter(|(_, paid)| paid.state == "unknown");
        self.memory.unknown.extend(unknown.map(|(job, _)| job.id));
    }
}
