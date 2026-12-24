//! Leaving without losing a word.
//!
//! The web app writes every keystroke to disk, but it must first have seen the key. So the window
//! goes away at once, and the app stays until the page has answered, which it does in order.

use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::memory::Memory;
use crate::window;

const PAGE_ANSWERS_WITHIN: Duration = Duration::from_secs(2);
/// For the write the answer set off. In tests nothing was lost without it.
const SETTLE: Duration = Duration::from_millis(100);
/// For the page to see the last keys and write, when it cannot be heard.
const UNHEARD: Duration = Duration::from_millis(400);

/// Set once the page has been told to put everything down.
#[derive(Debug, Default)]
pub(crate) struct Leaving(AtomicBool);

pub(crate) fn quit(app: &AppHandle) {
    leave(app, None);
}

/// Quits, and opens the app at `bundle` once this one is gone.
pub(crate) fn restart(app: &AppHandle, bundle: PathBuf) {
    leave(app, Some(bundle));
}

fn leave(app: &AppHandle, then_open: Option<PathBuf>) {
    if app.state::<Leaving>().0.swap(true, Ordering::AcqRel) {
        return;
    }
    let (told, answer) = mpsc::channel();
    if let Some(window) = window::main(app) {
        drop(window.eval_with_callback(goodbye(), move |look| drop(told.send(look))));
        // A full screen window would slide away for a second, and leave an empty space behind.
        if !window.is_fullscreen().unwrap_or_default() {
            drop(window.hide());
        }
    }
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        if let Ok(look) = answer.recv_timeout(PAGE_ANSWERS_WITHIN) {
            window::keep_look(&app, &look);
        }
        wait(SETTLE);
        drop(app.state::<Memory>().write());
        if let Some(bundle) = then_open {
            open_after_exit(&bundle);
        }
        app.exit(0);
    }));
}

/// macOS can end the app without asking: from the Dock, at log out or at shut down. The page is
/// still running then, so it gets the same moment.
pub(crate) fn last_chance(app: &AppHandle) {
    if app.state::<Leaving>().0.swap(true, Ordering::AcqRel) {
        return;
    }
    if let Some(window) = window::main(app) {
        drop(window.eval(goodbye()));
        wait(UNHEARD);
    }
    if let Some(memory) = app.try_state::<Memory>() {
        drop(memory.write());
    }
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

/// `open` run by the app itself would only bring this copy forward.
fn open_after_exit(bundle: &std::path::Path) {
    // For a moment after it is gone, macOS still answers that it is closing. Hence the tries.
    let script = r#"while kill -0 "$0" 2>/dev/null; do sleep 0.05; done
        for _ in $(seq 100); do /usr/bin/open "$1" 2>/dev/null && exit; sleep 0.1; done"#;
    let started = Command::new("/bin/sh")
        .args(["-c", script, &std::process::id().to_string()])
        .arg(bundle)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    drop(started);
}
