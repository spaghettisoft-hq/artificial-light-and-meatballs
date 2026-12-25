//! Holding the worker on a Mac and on Linux. There every program that it starts leads a process group, and the
//! worker says which. Whoever is left when it ends is stopped by that number.

use std::collections::BTreeSet;
use std::time::Duration;

use rustix::io::Errno;
use rustix::process::{Pid, Signal, getpgrp, kill_process_group, test_kill_process_group};
use tokio::process::Child;
use tokio::time::{Instant, sleep};

use super::supervisor::SURELY_GONE;

const LOOK_AGAIN: Duration = Duration::from_millis(20);

#[derive(Debug)]
pub(super) struct Hold {
    /// The worker's own group has its number, and what it starts without a group is in there.
    worker: Pid,
    /// The groups that it has told of and that still run.
    groups: BTreeSet<i32>,
}

impl Hold {
    pub(super) fn on(worker: &Child) -> std::io::Result<Self> {
        let worker = worker.id().and_then(|pid| ours(pid.into()));
        Ok(Self {
            worker: worker.ok_or_else(|| std::io::Error::other("it has ended already"))?,
            groups: BTreeSet::new(),
        })
    }

    pub(super) fn group(&mut self, pid: i64, runs: bool) {
        let Some(group) = ours(pid) else {
            tracing::warn!("The worker named a group that can't be its own: {pid}");
            return;
        };
        let group = group.as_raw_nonzero().get();
        if runs {
            self.groups.insert(group);
        } else {
            self.groups.remove(&group);
        }
    }

    /// Asks the worker to end, unless it has. It then takes along what it can.
    pub(super) fn ask(&self, worker: &Child) {
        if worker.id().is_some() {
            kill_process_group(self.worker, Signal::TERM).unwrap_or_default();
        }
    }

    /// Once the worker has ended: asks everybody it left behind to end too, and kills whoever is there after `grace`.
    pub(super) async fn end(self, grace: Duration) {
        for (signal, time) in [(Signal::TERM, grace), (Signal::KILL, SURELY_GONE)] {
            if !self.is_anybody_left() {
                return;
            }
            for group in self.all() {
                // It fails when nobody is in there, which is as good.
                kill_process_group(group, signal).unwrap_or_default();
            }
            let deadline = Instant::now() + time;
            while self.is_anybody_left() && Instant::now() < deadline {
                sleep(LOOK_AGAIN).await;
            }
        }
        if self.is_anybody_left() {
            tracing::error!("Something that the worker started can't be stopped.");
        }
    }

    pub(super) fn all(&self) -> impl Iterator<Item = Pid> {
        let groups = self.groups.iter().filter_map(|&group| ours(group.into()));
        std::iter::once(self.worker).chain(groups)
    }

    fn is_anybody_left(&self) -> bool {
        self.all().any(|group| {
            // A Mac refuses to signal a group that is still on its way out.
            matches!(test_kill_process_group(group), Ok(()) | Err(Errno::PERM))
        })
    }
}

/// The number of a group that may be signalled. 0 stands for the app's own group, -1 for every program there is, and
/// 1 is the system's first program. Nothing that the worker says may lead to any of them, or to the app.
fn ours(pid: i64) -> Option<Pid> {
    let pid = i32::try_from(pid).ok().filter(|&pid| pid > 1)?;
    Pid::from_raw(pid).filter(|&pid| pid != getpgrp())
}
