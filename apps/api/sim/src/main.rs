//! Three simulations of the studio, for `tear test`. They do the same things and make the same promises, and
//! each does one kind of thing most of the time.

mod acts;
mod disk;
mod engine;
mod lab;
mod look;
mod meters;
mod promises;

use serde::Serialize;
use serde_json::Value;
use tear_host::{
    Choice, CoverRequirement, Failure, Host, HostCtx, Hosts, Test, TestInfo, World, serve_tests,
};

use acts::{Act, Cost, WAITS};
use disk::Harm;
use engine::Work;
use lab::{Lab, Stage, bugs, odd};
use look::Job;
use meters::{CAPS, End, MOSTS};

const HOST: &str = "studio";

struct Studio;

/// For recordings. No ids, because they differ from run to run.
#[derive(Debug, Serialize)]
struct Snap {
    seq: i64,
    epoch: i64,
    frozen: bool,
    lines: Vec<String>,
    jobs: Vec<String>,
    approvals: Vec<String>,
    cap: Option<u64>,
    calls: Vec<String>,
    backups: usize,
}

impl Host for Studio {
    type App = Lab;
    type Action = Act;
    type Reply = Value;
    type Snap = Snap;

    fn open(&self, ctx: &HostCtx) -> Result<Lab, Failure> {
        let mut lab = Lab::open(ctx.bug.clone()).map_err(odd)?;
        lab.check_backups()?;
        Ok(lab)
    }

    fn act(&self, lab: &mut Lab, act: Act, _: &HostCtx) -> Result<Value, Failure> {
        let done = lab.act(act)?;
        lab.remember_unknown();
        Ok(done)
    }

    fn observe(&self, lab: &Lab, _: &HostCtx) -> Option<Snap> {
        let look = &lab.look;
        let jobs = look.jobs.iter();
        let approvals = look.approvals.iter();
        Some(Snap {
            seq: look.seq,
            epoch: look.epoch,
            frozen: look.is_frozen,
            lines: look.lines.values().map(|(_, line)| line.clone()).collect(),
            jobs: jobs
                .map(|job| format!("{} {} {} #{}", job.kind, job.status, job.state(), job.rev))
                .collect(),
            approvals: approvals
                .map(|one| format!("{} {}+{}/{}", one.status, one.reserved, one.spent, one.cap))
                .collect(),
            cap: look.meter.cap,
            calls: look
                .meter
                .calls
                .values()
                .map(|call| {
                    format!(
                        "{} {} {:?}/{}",
                        call.month, call.state, call.charged, call.most
                    )
                })
                .collect(),
            backups: lab.memory.whole.len(),
        })
    }
}

/// What happens most.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum About {
    Recovery,
    Spending,
    Leases,
}

impl Test for About {
    type State = ();
    type Action = Act;

    fn info(&self) -> TestInfo {
        let (id, bug, about) = match self {
            Self::Recovery => (
                "recovery",
                bugs::DROP_WAL,
                "Crashes and damage: what the server said it kept is there, or it says what isn't",
            ),
            Self::Spending => (
                "spending",
                bugs::SUBMIT_TWICE,
                "Money: nothing is bought twice, past a cap or without the director",
            ),
            Self::Leases => (
                "leases",
                bugs::ANY_LEASE,
                "Workers: a job belongs to one of them at a time and ends once",
            ),
        };
        TestInfo {
            id: id.to_owned(),
            description: Some(about.to_owned()),
            max_steps: Some(40),
            bug: Some(bug.to_owned()),
            services: None,
            hosts: vec![HOST.to_owned()],
            concurrency: None,
            allow_pending: None,
            processes: None,
            cover: Some(self.gets_to().map(cover).collect()),
        }
    }

    fn hosts(&self) -> Hosts {
        Hosts::new().host(HOST, Studio)
    }

    fn state(&self) {}

    fn choices(&self, w: &World<'_, ()>) -> Vec<Choice<Act>> {
        let lab = w.app::<Lab>(HOST);
        let mut choices = Vec::new();
        let mut add = |act: Act, weight: u32| {
            if weight > 0 {
                choices.push(Choice::exact(act).weight(weight));
            }
        };
        self.add_disasters(lab, &mut add);
        self.add_money(lab, &mut add);
        self.add_calls(lab, &mut add);
        self.add_work(lab, &mut add);
        self.add_engine(lab, &mut add);
        choices
    }

    fn act(&self, w: &mut World<'_, ()>, act: Act) -> Result<(), Failure> {
        w.send(HOST, act);
        Ok(())
    }

    fn check(&self, w: &World<'_, ()>) -> Result<(), Failure> {
        let lab = w.app::<Lab>(HOST);
        for label in &lab.memory.reached {
            w.collect(*label);
        }
        lab.check()
    }
}

fn cover((label, least): (&str, f64)) -> CoverRequirement {
    CoverRequirement {
        label: label.to_owned(),
        min_percent: least,
    }
}

impl About {
    /// How many trials in a hundred have to get to each of these. A simulation that never gets there proves
    /// nothing about it.
    fn gets_to(self) -> impl Iterator<Item = (&'static str, f64)> {
        let all: &[_] = match self {
            Self::Recovery => &[
                ("came-back", 50.0),
                ("salvaged", 5.0),
                ("lost-an-edit", 5.0),
            ],
            Self::Spending => &[
                ("bought", 50.0),
                ("turned-down", 5.0),
                ("kept-what-was-turned-down", 2.0),
                ("came-back-with-a-job-out", 2.0),
                ("money-was-frozen", 5.0),
                ("called", 20.0),
                ("called-again", 5.0),
                ("a-cap-was-reached", 5.0),
                ("an-older-file", 5.0),
                ("came-back-with-a-call-out", 2.0),
                ("made-here", 10.0),
                ("kept-from-getting-out", 10.0),
            ],
            Self::Leases => &[("came-back", 20.0), ("a-worker-was-too-late", 30.0)],
        };
        all.iter().copied()
    }

    const fn weigh(self, about: Self, mostly: u32, otherwise: u32) -> u32 {
        if matches!(
            (self, about),
            (Self::Recovery, Self::Recovery)
                | (Self::Spending, Self::Spending)
                | (Self::Leases, Self::Leases)
        ) {
            mostly
        } else {
            otherwise
        }
    }

    fn add_disasters(self, lab: &Lab, add: &mut impl FnMut(Act, u32)) {
        let often = |mostly, otherwise| self.weigh(Self::Recovery, mostly, otherwise);
        for beat in 0..lab.film.beats.len() {
            add(Act::Type { beat }, often(6, 1));
        }
        for (seconds, weight) in WAITS.into_iter().zip([2, 3, often(6, 2), 1]) {
            add(Act::Wait { seconds }, weight);
        }
        add(Act::Kill, often(4, 2));
        for steps in 1..=5 {
            add(Act::CrashInBackup { steps }, often(1, 0));
        }
        // With no whole backup there is nothing to come back from, and the server says so and stays down.
        if !lab.memory.whole.is_empty() {
            let all = self == Self::Recovery;
            // The worst moment there is: the provider has a job.
            let is_out = lab.look.paid().any(|(_, paid)| paid.state == "submitted");
            let weight = if is_out { 4 } else { 1 };
            let harms = [Harm::Gone, Harm::Emptied].into_iter();
            let harms = harms.chain([2, 5, 7].map(Harm::CutShort));
            let harms = harms.chain([0, 1, 3, 6, 9, 12, 15].map(Harm::WrittenOver));
            // Nothing can say so about a file that is as far as the newest backup.
            if lab.older_file().is_some() {
                let harm = Harm::PutBack;
                add(Act::Damage { harm }, weight.max(often(1, 2)));
            }
            for harm in
                harms.filter(|harm| all || matches!(harm, Harm::Gone | Harm::WrittenOver(1)))
            {
                add(Act::Damage { harm }, weight);
            }
            for steps in 1..=9 {
                let harm = Harm::WrittenOver(1);
                add(Act::CrashInRecovery { harm, steps }, often(1, 0));
            }
        }
        if lab.memory.whole.len() > 1 {
            add(Act::SpoilBackup, often(3, 0));
        }
        if lab.look.is_frozen {
            add(Act::Acknowledge, 8);
        }
    }

    fn add_money(self, lab: &Lab, add: &mut impl FnMut(Act, u32)) {
        let often = |mostly, otherwise| self.weigh(Self::Spending, mostly, otherwise);
        let has = |status: &str| lab.look.approvals.iter().any(|one| one.status == status);
        // Somebody who doesn't know yet asks for more.
        let more = match lab.memory.quotes.len() {
            _ if lab.look.is_frozen => 6,
            0 => 5,
            _ => 1,
        };
        for (shot, price) in [(0, 100), (0, 40), (1, 100), (2, 70)] {
            let is_wanted = self == Self::Spending && lab.was_turned_down(lab.film.shots[shot]);
            let more = if is_wanted { more * 4 } else { more };
            add(Act::Price { shot, price }, often(more, 1));
        }
        if !lab.memory.quotes.is_empty() {
            add(Act::AskToPay, often(24, 4));
            if has("approved") {
                // Somebody who heard a no tries the same shot again on the yes that is there.
                let more = 8 + 52 * u32::from(lab.may_try_again());
                add(Act::AddToApproval, often(more, 1));
            }
        }
        if has("requested") {
            add(Act::Decide { yes: true }, often(24, 5));
            add(Act::Decide { yes: false }, 1);
        }
        add(Act::AgentOversteps, 1);
        if lab.look.paid().any(|(_, paid)| paid.state == "unknown") {
            add(Act::Settle { charge: 0 }, often(3, 1));
            add(Act::Settle { charge: 40 }, often(3, 1));
        }
        if lab.look.is_stopped() {
            add(Act::LetGoOn, 5);
        }
    }

    /// Only where it is about money. Elsewhere it would only take the place of something else.
    fn add_calls(self, lab: &Lab, add: &mut impl FnMut(Act, u32)) {
        if self != Self::Spending {
            return;
        }
        let meter = &lab.memory.meter;
        for cap in CAPS.into_iter().filter(|cap| *cap != meter.cap) {
            let is_first = meter.cap.is_none() && cap.is_some_and(|cap| cap > 0);
            add(Act::SetCap { cap }, if is_first { 4 } else { 1 });
        }
        for most in MOSTS {
            add(Act::Call { most }, if meter.cap.is_some() { 5 } else { 1 });
        }
        if meter.open_call().is_some() {
            for end in End::ALL {
                add(Act::EndCall { end }, 1);
            }
            add(Act::CallAgain, 4);
        }
    }

    /// Like the calls, only where it is about money, and seldom, because it takes the place of something else.
    fn add_engine(self, lab: &Lab, add: &mut impl FnMut(Act, u32)) {
        if self != Self::Spending {
            return;
        }
        let work = Work::ALL[lab.look.jobs.len() % Work::ALL.len()];
        add(Act::MakeHere { work }, 1);
        add(Act::SneakOut { work }, 1);
    }

    fn add_work(self, lab: &Lab, add: &mut impl FnMut(Act, u32)) {
        let often = |mostly, otherwise| self.weigh(Self::Leases, mostly, otherwise);
        let paid = self.weigh(Self::Spending, 10, 2);
        add(Act::Queue, often(8, 1));
        if lab
            .look
            .jobs
            .iter()
            .any(|job| job.kind == "render" && job.is_going())
        {
            add(Act::Stop, often(3, 1));
        }
        let is_waiting = |job: &Job| job.state() == "reserved" && job.status == "queued";
        let claims = if lab.look.jobs.iter().any(is_waiting) {
            14
        } else {
            4
        };
        for (who, held) in lab.memory.workers.iter().enumerate() {
            let Some(held) = held else {
                add(Act::Claim { who }, often(9, claims));
                continue;
            };
            add(Act::Renew { who }, often(5, 1));
            add(Act::Die { who }, often(3, 2));
            if !held.is_paid {
                add(Act::Finish { who, well: true }, often(4, 2));
                add(Act::Finish { who, well: false }, often(2, 1));
                continue;
            }
            if held.stage < Stage::Named {
                add(Act::Send { who, hears: true }, paid * 2);
                add(Act::Send { who, hears: false }, 1);
            }
            if held.stage < Stage::Sent {
                add(Act::NeverSent { who }, 1);
                continue;
            }
            add(Act::Name { who }, paid);
            for cost in [Cost::Nothing, Cost::AsQuoted, Cost::More] {
                add(Act::Bill { who, cost }, 2);
            }
            add(Act::TurnDown { who }, self.weigh(Self::Spending, 10, 1));
            add(Act::LoseTrack { who }, 2);
        }
    }
}

fn main() {
    let tests: Vec<Box<dyn tear_host::ErasedTest>> = vec![
        Box::new(About::Recovery),
        Box::new(About::Spending),
        Box::new(About::Leases),
    ];
    if let Err(error) = serve_tests(tests) {
        eprintln!("the simulation stopped: {error}");
        std::process::exit(1);
    }
}
