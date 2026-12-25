//! Leaving without losing a word.
//!
//! The web app writes every keystroke to disk, but it must first have seen the key. So the window
//! goes away at once, and the app stays until the page has answered, which it does in order. The worker
//! ends after that, and the server last, so it still takes the page's last edits and what the worker has
//! to say about its jobs.

use std::process::Command;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError, mpsc};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::memory::Memory;
use crate::{studio, window, worker};

const PAGE_ANSWERS_WITHIN: Duration = Duration::from_secs(2);
/// For the write the answer set off. In tests nothing was lost without it.
const SETTLE: Duration = Duration::from_millis(100);
/// For the page to see the last keys and write, when it cannot be heard.
const UNHEARD: Duration = Duration::from_millis(400);

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum Phase {
    #[default]
    Here,
    /// Somebody has begun to leave. The page, the worker and the server end, in that order.
    Leaving,
    /// All three are done.
    Gone,
}

/// How far the app is with leaving. Only one thread does it, and the others can wait for that one.
#[derive(Debug, Default)]
pub(crate) struct Leaving {
    phase: Mutex<Phase>,
    changed: Condvar,
}

impl Leaving {
    fn phase(&self) -> MutexGuard<'_, Phase> {
        self.phase.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn turn(&self, phase: Phase) {
        *self.phase() = phase;
        self.changed.notify_all();
    }

    /// True for the one who has to do it.
    fn begin(&self) -> bool {
        let mut phase = self.phase();
        let is_first = *phase == Phase::Here;
        if is_first {
            *phase = Phase::Leaving;
        }
        is_first
    }

    /// As `begin`, but when somebody else is at it, this returns only once they are done.
    fn begin_or_wait(&self) -> bool {
        let phase = self.phase();
        let mut phase = self
            .changed
            .wait_while(phase, |phase| *phase == Phase::Leaving)
            .unwrap_or_else(PoisonError::into_inner);
        // An update that failed may have brought the app back in the meantime.
        let is_first = *phase == Phase::Here;
        if is_first {
            *phase = Phase::Leaving;
        }
        is_first
    }

    /// Says that it is done when it is dropped, so that a panic leaves nobody waiting.
    fn done_at_the_end(&self) -> Done<'_> {
        Done(self)
    }
}

struct Done<'a>(&'a Leaving);

impl Drop for Done<'_> {
    fn drop(&mut self) {
        self.0.turn(Phase::Gone);
    }
}

pub(crate) fn is_leaving(app: &AppHandle) -> bool {
    *app.state::<Leaving>().phase() != Phase::Here
}

pub(crate) fn quit(app: &AppHandle) {
    leave(app, None);
}

/// Quits, and leaves `reopen` behind to open the app again. See `os::reopen`.
#[cfg(not(windows))]
pub(crate) fn restart(app: &AppHandle, reopen: Option<Command>) {
    leave(app, reopen);
}

fn leave(app: &AppHandle, reopen: Option<Command>) {
    let Some(answer) = say_goodbye(app) else {
        return;
    };
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        write_down(&app, &answer);
        if let Some(mut reopen) = reopen {
            drop(reopen.spawn());
        }
        app.exit(0);
    }));
}

/// Does all of quitting but the end, for an installer that ends the app itself. The worker and the server are
/// part of that, or their files would be in the installer's way. False when the app is leaving already.
#[cfg(windows)]
pub(crate) async fn put_down(app: &AppHandle) -> bool {
    let Some(answer) = say_goodbye(app) else {
        return false;
    };
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || write_down(&app, &answer))
        .await
        .is_ok()
}

/// Takes `put_down` back, because the installer did not start. The page never stopped, and finds a new
/// server where the old one was.
#[cfg(windows)]
pub(crate) async fn come_back(app: &AppHandle) {
    app.state::<Leaving>().turn(Phase::Here);
    match studio::plug_in(app).await {
        Ok(()) => worker::start(app),
        Err(why) => studio::unplug(app, &why),
    }
    if let Some(window) = window::main(app) {
        drop(window.show());
        drop(window.set_focus());
    }
}

/// Hides the window and tells the page, which answers on the channel. Nothing if it was told.
fn say_goodbye(app: &AppHandle) -> Option<mpsc::Receiver<String>> {
    if !app.state::<Leaving>().begin() {
        return None;
    }
    worker::hold_relaunch(app);
    let (told, answer) = mpsc::channel();
    let owner = app.clone();
    // Nobody waits for this. The main thread may be in `last_chance`, waiting for whoever called.
    drop(app.run_on_main_thread(move || {
        let Some(window) = window::main(&owner) else {
            return;
        };
        drop(window.eval_with_callback(goodbye(), move |look| drop(told.send(look))));
        // A full screen window would slide away for a second, and leave an empty space behind.
        if !window.is_fullscreen().unwrap_or_default() {
            drop(window.hide());
        }
    }));
    Some(answer)
}

/// Waits until everything is on disk, and ends the worker and the server.
fn write_down(app: &AppHandle, answer: &mpsc::Receiver<String>) {
    let leaving = app.state::<Leaving>();
    let _done = leaving.done_at_the_end();
    if let Ok(look) = answer.recv_timeout(PAGE_ANSWERS_WITHIN) {
        window::keep_look(app, &look);
    }
    wait(SETTLE);
    drop(app.state::<Memory>().write());
    tauri::async_runtime::block_on(end(app));
}

/// The worker first. A job that is being paid for tells the server how it went, and needs it until then.
async fn end(app: &AppHandle) {
    worker::stop(app).await;
    studio::stop(app).await;
}

/// The system can end the app without asking: from the Dock, at log out or at shut down. The page is
/// still running then, so it gets the same moment. If the app is leaving already, this waits until that is done,
/// because the system ends the app as soon as this returns.
pub(crate) fn last_chance(app: &AppHandle) {
    let leaving = app.state::<Leaving>();
    let window = window::main(app);
    // Also when it was told before. That may still be waiting for this thread, and hearing it twice does no harm.
    let is_over = *leaving.phase() == Phase::Gone;
    if let (false, Some(window)) = (is_over, &window) {
        drop(window.eval(goodbye()));
    }
    if !leaving.begin_or_wait() {
        return;
    }
    let _done = leaving.done_at_the_end();
    worker::hold_relaunch(app);
    if window.is_some() {
        wait(UNHEARD);
    }
    if let Some(memory) = app.try_state::<Memory>() {
        drop(memory.write());
    }
    tauri::async_runtime::block_on(end(app));
}

/// The page hears what it would hear if its tab closed, then says how it looks.
fn goodbye() -> String {
    format!("dispatchEvent(new Event('pagehide')); {}", window::LOOK)
}

#[expect(
    clippy::disallowed_methods,
    reason = "it holds the app open, which is the point"
)]
fn wait(time: Duration) {
    std::thread::sleep(time);
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG: Duration = Duration::from_secs(10);
    const MOMENT: Duration = Duration::from_millis(100);

    /// What `last_chance` does while the app is leaving already, on a thread of its own.
    fn last_chance_beside<'scope>(
        scope: &'scope std::thread::Scope<'scope, '_>,
        leaving: &'scope Leaving,
    ) -> mpsc::Receiver<bool> {
        let (tell, told) = mpsc::channel();
        scope.spawn(move || tell.send(leaving.begin_or_wait()));
        told
    }

    #[test]
    fn the_last_chance_waits_for_whoever_is_leaving() {
        let leaving = Leaving::default();
        assert!(leaving.begin());
        assert!(!leaving.begin(), "only one does it");
        std::thread::scope(|scope| {
            // Dropped before the threads are joined, so a failure here can't hang.
            let done = leaving.done_at_the_end();
            let last = last_chance_beside(scope, &leaving);
            let early = last.recv_timeout(MOMENT);
            assert!(early.is_err(), "the page has not answered yet");
            drop(done);
            assert_eq!(last.recv_timeout(LONG), Ok(false), "nothing is left to do");
        });
        assert!(!leaving.begin_or_wait(), "and later it returns at once");
    }

    #[test]
    fn the_last_chance_does_it_all_when_nobody_is_leaving() {
        let leaving = Leaving::default();
        assert!(leaving.begin_or_wait());
        assert!(!leaving.begin());
    }

    #[test]
    fn a_panic_while_leaving_leaves_nobody_waiting() {
        let leaving = Leaving::default();
        assert!(leaving.begin());
        std::thread::scope(|scope| {
            let last = last_chance_beside(scope, &leaving);
            let broken = scope.spawn(|| {
                let _done = leaving.done_at_the_end();
                panic!("on purpose");
            });
            assert!(broken.join().is_err());
            assert_eq!(last.recv_timeout(LONG), Ok(false));
        });
    }

    /// As in `come_back`, after an update that could not be installed.
    #[test]
    fn an_app_that_came_back_can_leave_again() {
        let leaving = Leaving::default();
        assert!(leaving.begin());
        drop(leaving.done_at_the_end());
        leaving.turn(Phase::Here);
        assert!(leaving.begin_or_wait());
    }
}
