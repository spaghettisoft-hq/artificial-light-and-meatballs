//! Signed updates from a feed. `tauri.conf.json` names none, so only a release looks for them:
//! `tauri.release.conf.json` gives it the one on GitHub. A copy from a package manager never looks.
//!
//! The updater checks the signature, and that the archive was signed as the version the feed
//! names. This module keeps it to one folder on one server, and decides when to ask the director.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use reqwest::redirect::Policy;
use tauri::menu::MenuItem;
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{AppHandle, Config, Manager, Url, Wry};
use tauri_plugin_updater::{Update, UpdaterBuilder, UpdaterExt};

use crate::os::{self, Question};
use crate::{quit, window};

/// Once the page is up, and before the director is in the middle of something.
const FIRST: Duration = Duration::from_secs(1);
const EVERY: Duration = Duration::from_mins(5);
/// Coming back to the window looks again, but not on every switch.
const REST: Duration = Duration::from_secs(60);

const GITHUB: &str = "github.com";
/// Where ALM's releases are. Each has a folder of its own, named after its version.
const RELEASES: &str = "/spaghettisoft-hq/artificial-light-and-meatballs/releases/download/v";
/// GitHub sends a download from its own address to one of the others, which is where it keeps the files.
const GITHUB_HOSTS: [&str; 3] = [
    GITHUB,
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
];
/// From the newest release to the one it is, from there to the file, and one to spare.
const MOST_REDIRECTS: usize = 3;
/// A file among the app's resources that says a package manager updates this copy. The `.deb` and the
/// AUR package have it, and an `AppImage` beside them doesn't mind.
const PACKAGED: &str = "no-self-update";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Why {
    Launch,
    Timer,
    Focus,
    /// The director chose it from the menu, so he gets an answer whatever it is.
    Menu,
}

#[derive(Default)]
struct State {
    item: Option<MenuItem<Wry>>,
    /// The version he said "Later" to. It waits in the menu until the next launch.
    later: Option<String>,
    looked: Option<Instant>,
}

#[derive(Default)]
pub(crate) struct Updates {
    state: Mutex<State>,
    /// One check, question or install at a time.
    busy: AtomicBool,
}

impl Updates {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn set_menu_item(&self, item: MenuItem<Wry>) {
        self.state().item = Some(item);
    }
}

/// Picks the library behind HTTPS, once, for this app and the updater.
#[expect(
    deprecated,
    reason = "the updater is built with ring, and two would only add weight"
)]
pub(crate) fn use_ring() {
    // Only fails when there is one already, which is as good.
    drop(rustls::crypto::ring::default_provider().install_default());
}

pub(crate) fn start(app: &AppHandle) {
    if feed(app).is_none() {
        return;
    }
    let app = app.clone();
    drop(tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST).await;
        look(&app, Why::Launch).await;
        let mut timer = tokio::time::interval(EVERY);
        timer.tick().await;
        loop {
            timer.tick().await;
            look(&app, Why::Timer).await;
        }
    }));
}

pub(crate) fn focused(app: &AppHandle) {
    let rested = app
        .state::<Updates>()
        .state()
        .looked
        .is_some_and(|last| last.elapsed() > REST);
    if rested {
        soon(app, Why::Focus);
    }
}

pub(crate) fn asked(app: &AppHandle) {
    soon(app, Why::Menu);
}

fn soon(app: &AppHandle, why: Why) {
    let app = app.clone();
    drop(tauri::async_runtime::spawn(
        async move { look(&app, why).await },
    ));
}

async fn look(app: &AppHandle, why: Why) {
    let updates = app.state::<Updates>();
    if updates.busy.swap(true, Ordering::AcqRel) {
        return;
    }
    updates.state().looked = Some(Instant::now());
    let found = find(app.updater_builder(), feed(app)).await;
    match found {
        Ok(Some(update)) => {
            name_in_menu(app, &update.version);
            if may_ask(app, why, &update.version) {
                offer(app, update, why);
                return;
            }
        }
        Ok(None) if why == Why::Menu => {
            let version = app.package_info().version.to_string();
            os::tell(
                app,
                Question::note(
                    "ALM is up to date.",
                    &format!("Version {version} is the newest."),
                ),
            );
        }
        Err(reason) if why == Why::Menu => {
            os::tell(
                app,
                Question::note("ALM could not check for updates.", &reason),
            );
        }
        Ok(None) | Err(_) => {}
    }
    updates.busy.store(false, Ordering::Release);
}

/// Never in the middle of a line or a screening. The timer only changes the menu, and the
/// question waits until he next comes to the window.
fn may_ask(app: &AppHandle, why: Why, version: &str) -> bool {
    let showing =
        window::main(app).is_some_and(|window| window.is_fullscreen().unwrap_or_default());
    let declined = app.state::<Updates>().state().later.as_deref() == Some(version);
    match why {
        Why::Menu => true,
        Why::Timer => false,
        Why::Launch | Why::Focus => !showing && !declined,
    }
}

fn name_in_menu(app: &AppHandle, version: &str) {
    let item = app.state::<Updates>().state().item.clone();
    if let Some(item) = item {
        drop(item.set_text(format!("Install {version} and Restart…")));
    }
}

fn offer(app: &AppHandle, update: Update, why: Why) {
    let question = Question {
        title: format!("ALM {} is ready.", update.version),
        detail: "It takes a few seconds and brings you back to this spot.".to_owned(),
        buttons: vec!["Install and Restart", "Later"],
        return_answers: why == Why::Menu,
    };
    let owner = app.clone();
    os::ask(app, question, move |button| {
        if button == 0 {
            drop(tauri::async_runtime::spawn(async move {
                install(&owner, update).await;
            }));
        } else {
            let updates = owner.state::<Updates>();
            updates.state().later = Some(update.version);
            updates.busy.store(false, Ordering::Release);
        }
    });
}

async fn install(app: &AppHandle, update: Update) {
    let mut have = 0_usize;
    let shown = app.clone();
    let progress = move |bytes: usize, of: Option<u64>| {
        have = have.saturating_add(bytes);
        let whole = of
            .and_then(|size| usize::try_from(size).ok())
            .unwrap_or(usize::MAX)
            .max(1);
        dock(&shown, Some(have.saturating_mul(100) / whole));
    };
    let downloaded = update.download(progress, || ()).await;
    dock(app, None);
    if let Ok(archive) = downloaded {
        // The installer for Windows ends the app on the spot, so the last words go to disk before it, and
        // the worker and the server end. Elsewhere `quit::restart` does all of it.
        #[cfg(windows)]
        if !quit::put_down(app).await {
            return;
        }
        if update.install(archive).is_ok() {
            // The installer opens ALM again. `put_down` has done the rest of quitting, so `quit::restart`
            // would take the app for gone already and leave it running with no window.
            #[cfg(windows)]
            app.exit(0);
            #[cfg(not(windows))]
            quit::restart(app, os::reopen(app));
            return;
        }
        #[cfg(windows)]
        quit::come_back(app).await;
    }
    os::tell(
        app,
        Question::note(
            "ALM could not install the update.",
            &format!(
                "It was damaged, did not come from the studio, or {} could not replace the app. You still have the version you had.",
                os::MACHINE
            ),
        ),
    );
    app.state::<Updates>().busy.store(false, Ordering::Release);
}

fn dock(app: &AppHandle, percent: Option<usize>) {
    if let Some(window) = window::main(app) {
        drop(window.set_progress_bar(ProgressBarState {
            status: Some(if percent.is_some() {
                ProgressBarStatus::Normal
            } else {
                ProgressBarStatus::None
            }),
            progress: percent.and_then(|part| u64::try_from(part.min(100)).ok()),
        }));
    }
}

fn feed(app: &AppHandle) -> Option<Url> {
    feed_of(app.config(), &app.path().resource_dir().ok()?)
}

fn feed_of(config: &Config, resources: &Path) -> Option<Url> {
    if resources.join(PACKAGED).exists() {
        return None;
    }
    let updater = config.plugins.0.get("updater")?;
    Url::parse(updater.get("endpoints")?.get(0)?.as_str()?).ok()
}

/// The newer version the feed offers, if it is one this app may take. Errors are for the director.
async fn find(updater: UpdaterBuilder, feed: Option<Url>) -> Result<Option<Update>, String> {
    let feed = feed
        .ok_or("This copy does not update itself. Get the new version where you got this one.")?;
    let update = updater
        .timeout(Duration::from_secs(15))
        .configure_client(|client| client.no_proxy().redirect(redirects()))
        .build()
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|_unreachable| "The update server is not answering.")?;
    let Some(mut update) = update else {
        return Ok(None);
    };
    if !trusted(&feed, &update.version, &update.download_url) {
        return Err(
            "The update points outside the studio's own feed, so ALM refused it.".to_owned(),
        );
    }
    update.timeout = Some(Duration::from_mins(10));
    Ok(Some(update))
}

/// An address that sends the app elsewhere is not the feed. The app then gets the redirect itself as the
/// answer, which is no update.
fn redirects() -> Policy {
    Policy::custom(|attempt| {
        if may_follow(attempt.previous(), attempt.url()) {
            attempt.follow()
        } else {
            attempt.stop()
        }
    })
}

/// Only GitHub may send the app on, only to itself, and never back to where it has been. `so_far` are
/// all the addresses it has asked, with the first one.
fn may_follow(so_far: &[Url], next: &Url) -> bool {
    so_far.len() <= MOST_REDIRECTS
        && !so_far.contains(next)
        && so_far.iter().all(on_github)
        && on_github(next)
}

/// The query is GitHub's own signature for the file, so it may be there, and `%` in it too.
fn on_github(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url
            .host_str()
            .is_some_and(|host| GITHUB_HOSTS.contains(&host))
        && is_plain(url)
}

/// Nobody's name and password in it, and a path that says what it means.
fn is_plain(url: &Url) -> bool {
    url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && !url.path().contains(['%', '\\'])
}

/// An archive must sit in the feed's own folder, and be of a kind this system installs. On GitHub every
/// release has its own folder, so there it must be the one of the version that the signature names.
fn trusted(feed: &Url, version: &str, archive: &Url) -> bool {
    let folder = if feed.host_str() == Some(GITHUB) {
        format!("{RELEASES}{version}")
    } else {
        feed.path()
            .rsplit_once('/')
            .map_or("", |(folder, _)| folder)
            .to_owned()
    };
    let inside = archive
        .path()
        .strip_prefix(folder.as_str())
        .and_then(|rest| rest.strip_prefix('/'));
    archive.origin() == feed.origin()
        && is_plain(archive)
        && archive.query().is_none()
        && inside.is_some_and(|name| {
            os::UPDATES.iter().any(|kind| name.ends_with(kind)) && !name.contains('/')
        })
}

#[cfg(test)]
mod tests;
