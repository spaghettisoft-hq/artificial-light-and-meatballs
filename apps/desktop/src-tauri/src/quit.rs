//! Leaving without losing a word.
//!
//! The web app writes every keystroke to disk, but it must first have seen the key. So the window
//! goes away at once, and the app stays until the page has answered, which it does in order. The server
//! ends after that, so it still takes the page's last edits.

use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::memory::Memory;
use crate::{studio, window};

const PAGE_ANSWERS_WITHIN: Duration = Duration::from_secs(2);
/// For the write the answer set off. In tests nothing was lost without it.
const SETTLE: Duration = Duration::from_millis(100);
/// For the page to see the last keys and write, when it cannot be heard.
const UNHEARD: Duration = Duration::from_millis(400);

/// Set once the page has been told to put everything down.
#[derive(Debug, Default)]
pub(crate) struct Leaving(AtomicBool);

pub(crate) fn is_leaving(app: &AppHandle) -> bool {
    app.state::<Leaving>().0.load(Ordering::Acquire)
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

/// Does all of quitting but the end, for an installer that ends the app itself. The server is part of
/// that, or its files would be in the installer's way. False when the app is leaving already.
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
    app.state::<Leaving>().0.store(false, Ordering::Release);
    if let Err(why) = studio::plug_in(app).await {
        studio::unplug(app, &why);
    }
    if let Some(window) = window::main(app) {
        drop(window.show());
        drop(window.set_focus());
    }
}

/// Hides the window and tells the page, which answers on the channel. Nothing if it was told.
fn say_goodbye(app: &AppHandle) -> Option<mpsc::Receiver<String>> {
    if app.state::<Leaving>().0.swap(true, Ordering::AcqRel) {
        return None;
    }
    let (told, answer) = mpsc::channel();
    if let Some(window) = window::main(app) {
        drop(window.eval_with_callback(goodbye(), move |look| drop(told.send(look))));
        // A full screen window would slide away for a second, and leave an empty space behind.
        if !window.is_fullscreen().unwrap_or_default() {
            drop(window.hide());
        }
    }
    Some(answer)
}

/// Waits until everything is on disk, and ends the server.
fn write_down(app: &AppHandle, answer: &mpsc::Receiver<String>) {
    if let Ok(look) = answer.recv_timeout(PAGE_ANSWERS_WITHIN) {
        window::keep_look(app, &look);
    }
    wait(SETTLE);
    drop(app.state::<Memory>().write());
    tauri::async_runtime::block_on(studio::stop(app));
}

/// The system can end the app without asking: from the Dock, at log out or at shut down. The page is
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
    tauri::async_runtime::block_on(studio::stop(app));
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
