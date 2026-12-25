//! The worker: a program of its own beside the app, which makes the voices, the pictures and the films.
//!
//! The app starts it once the server is up, starts it again when it breaks, and ends it before the server.
//! `supervisor.rs` does that without knowing about the app, and this file is the app's side of it. What the two
//! programs tell each other is in "Under the desktop app" in `apps/worker/README.md`.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use tauri::menu::MenuItem;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, Wry};
use tokio::sync::watch;

use crate::studio::Studio;
use crate::{home, quit};
use supervisor::{Ended, LIMITS, Program, Wish};

#[cfg(target_os = "macos")]
mod path;
mod supervisor;
#[cfg(test)]
mod tests;
#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;

/// The menu item, which is gray until the app gives up on the worker.
pub(crate) const START_AGAIN: &str = "Start Background Work Again";
const STOPPED: &str = "Background Work Stopped. Start It Again";

const NODE: &str = if cfg!(windows) { "node.exe" } else { "node" };

#[derive(Default)]
struct State {
    /// Tells the task that looks after the worker what the app wants, and is closed once that task is over.
    stop: Option<watch::Sender<Wish>>,
    item: Option<MenuItem<Wry>>,
}

#[derive(Default)]
pub(crate) struct Worker(Mutex<State>);

impl Worker {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn set_menu_item(&self, item: MenuItem<Wry>) {
        self.state().item = Some(item);
    }
}

/// Starts the worker and keeps it running. Only with a server, which has written `session.json` by then. Does
/// nothing when the worker runs already, or when the app is leaving.
pub(crate) fn start(app: &AppHandle) {
    let Some(program) = find(app) else {
        return;
    };
    let Some(secrets) = app.state::<Studio>().secrets() else {
        return;
    };
    let told = {
        let worker = app.state::<Worker>();
        let mut state = worker.state();
        let runs = state.stop.as_ref().is_some_and(|stop| !stop.is_closed());
        // `hold_relaunch` and `stop` come after the app has said that it leaves, and take the same lock. So
        // whatever starts here before that, they find.
        if runs || quit::is_leaving(app) {
            return;
        }
        let (stop, told) = watch::channel(Wish::Run);
        state.stop = Some(stop);
        told
    };
    show_in_menu(app, false);
    let app = app.clone();
    drop(tauri::async_runtime::spawn(async move {
        if supervisor::supervise(&program, &LIMITS, &secrets, told).await == Ended::GaveUp {
            show_in_menu(&app, true);
        }
    }));
}

/// From here on no worker is started, also not the next one after a crash. One that runs goes on until `stop`,
/// because the page may still be saving. After an update that failed, `start` begins anew.
pub(crate) fn hold_relaunch(app: &AppHandle) {
    if let Some(stop) = &app.state::<Worker>().state().stop {
        stop.send_replace(Wish::NoMore);
    }
}

/// Tells the worker to finish, and waits until it and all that it started are gone. That takes a moment, and up to
/// two minutes when it is in the middle of a job that is being paid for. Anybody may call it at any time.
pub(crate) async fn stop(app: &AppHandle) {
    let stop = app.state::<Worker>().state().stop.clone();
    if let Some(stop) = stop {
        stop.send_replace(Wish::Finish);
        stop.closed().await;
    }
}

/// The director can go on editing without the worker, so nothing gets in the way. The menu says it, and has the
/// way back.
fn show_in_menu(app: &AppHandle, has_stopped: bool) {
    let Some(item) = app.state::<Worker>().state().item.clone() else {
        return;
    };
    // Nobody waits for this. The main thread may be waiting for the worker.
    drop(app.run_on_main_thread(move || {
        let title = if has_stopped { STOPPED } else { START_AGAIN };
        drop(item.set_text(title));
        drop(item.set_enabled(has_stopped));
    }));
}

/// The worker that this app carries, or the one that a setting names. Nothing in a build without either.
fn find(app: &AppHandle) -> Option<Program> {
    let folder = home::folder(app).ok()?;
    let resources = app.path().resolve("", BaseDirectory::Resource).ok()?;
    let named = Named {
        node: setting("ALM_WORKER_NODE"),
        entry: setting("ALM_WORKER_ENTRY"),
    };
    // Windows may name that folder in a way that Node can't read.
    match choose(dunce::simplified(&resources), named, &folder) {
        #[cfg(target_os = "macos")]
        Ok(mut program) => {
            let path = setting("PATH").unwrap_or_default();
            let home = app.path().home_dir().ok()?;
            let all = path::enrich_path(path.as_os_str(), &path::usual_folders(&home));
            program.env.push(("PATH", all));
            Some(program)
        }
        #[cfg(not(target_os = "macos"))]
        Ok(program) => Some(program),
        Err(why) => {
            tracing::warn!("There is no worker, so nothing runs in the background. {why}");
            None
        }
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "this is the one place that reads them"
)]
pub(crate) fn setting(name: &str) -> Option<PathBuf> {
    let value = std::env::var_os(name).filter(|value| !value.is_empty());
    value.map(PathBuf::from)
}

#[derive(Default)]
struct Named {
    /// `ALM_WORKER_NODE`: the Node to run the worker with.
    node: Option<PathBuf>,
    /// `ALM_WORKER_ENTRY`: the worker's script, such as `apps/worker/src/main.ts` while working on it.
    entry: Option<PathBuf>,
}

/// `resources` is where a package has its `runtime` and its `worker`. Its Node is only ever looked for there. On Linux
/// the app's own program lies in `/usr/bin`, and a Node beside it is somebody else's.
fn choose(resources: &Path, named: Named, folder: &Path) -> Result<Program, &'static str> {
    let bundle = resources.join("worker");
    let carried = resources.join("runtime").join(NODE);
    let mut node = named.node.or_else(|| carried.is_file().then_some(carried));
    let mut env = settings(folder);
    let entry = if let Some(entry) = named.entry {
        // Whoever works on ALM has a Node.
        node = node.or_else(|| Some(NODE.into()));
        entry
    } else {
        for (name, part) in [("ALM_AGENTS_DIR", "agents"), ("ALM_STAGE_DIR", "stage")] {
            env.push((name, bundle.join(part).into()));
        }
        bundle.join("main.js")
    };
    if !entry.is_file() {
        return Err("This build doesn't carry one. ALM_WORKER_ENTRY can name its script.");
    }
    Ok(Program {
        node: node.ok_or("This build doesn't carry Node. ALM_WORKER_NODE can name one.")?,
        entry,
        env,
        log: folder.join("worker.log"),
    })
}

/// What the worker has to know. The key to the server is in `session.json`, and never here or among the
/// arguments, which every program on this computer can read. `ALM_FFMPEG_DIR` and the worker's other settings come
/// along from the app's own environment.
fn settings(folder: &Path) -> Vec<(&'static str, OsString)> {
    let tools = folder.join("tools");
    vec![
        (
            "ALM_SESSION_FILE",
            folder.join("data").join("session.json").into(),
        ),
        ("ALM_WORK_DIR", folder.join("work").into()),
        ("ALM_TOOLS_DIR", tools.clone().into()),
        ("ALM_MODEL_DIR", tools.into()),
        // The worker empties it at a start when it has grown too long.
        ("ALM_CRASH_LOG", folder.join("worker.log").into()),
        // `LIMITS` counts on it.
        ("ALM_DRAIN_SECONDS", "120".into()),
    ]
}
