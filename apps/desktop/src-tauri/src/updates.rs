//! Signed updates from a feed. `tauri.conf.json` names none, so only a release looks for them:
//! `tauri.release.conf.json` gives it the one on GitHub. A copy from a package manager never looks.
//!
//! The updater checks the signature, and that the archive was signed as the version the feed
//! names. This module keeps it to one folder on one server, and decides when to ask the director.
//!
//! Which feed it is follows the director's setting, and the app reads that from its own server. The page has no part in
//! it. No feed ever takes the app back to an older version, because that one may not be able to read the database.

use std::env::consts::{ARCH, OS};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use alm_api::{Server, UpdateChannel};
use reqwest::redirect::Policy;
use tauri::menu::MenuItem;
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{AppHandle, Config, Manager, Url, Wry};
use tauri_plugin_updater::{Update, UpdaterBuilder, UpdaterExt};
use tokio::sync::Notify;

use crate::os::{self, Question};
use crate::studio::Studio;
use crate::{menu, quit, window};

/// Once the page is up, and before the director is in the middle of something.
const FIRST: Duration = Duration::from_secs(1);
/// For the server to come up and say which updates the director wants. A studio that doesn't open looks for a stable one
/// without it, because that may be what repairs it.
const PATIENCE: Duration = Duration::from_secs(10);
const EVERY: Duration = Duration::from_mins(5);
/// Coming back to the window looks again, but not on every switch.
const REST: Duration = Duration::from_secs(60);

const GITHUB: &str = "github.com";
/// Where GitHub shows the files of a branch. Only the feed of the nightly versions is there, and never an archive.
const RAW: &str = "raw.githubusercontent.com";
/// What `tauri.release.conf.json` has. GitHub sends it on to the newest release that is no prerelease.
const STABLE: &str = "https://github.com/spaghettisoft-hq/artificial-light-and-meatballs/releases/latest/download/latest.json";
/// The release workflow writes it, after the release itself is out.
const NIGHTLY: &str = "https://raw.githubusercontent.com/spaghettisoft-hq/artificial-light-and-meatballs/feeds/nightly.json";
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
    /// The director has just changed which updates he wants.
    Channel,
    /// The director chose it from the menu, so he gets an answer whatever it is.
    Menu,
}

/// What the director had chosen when something began. The number goes up with every change, so a channel that he left and
/// came back to is another choice.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct Choice {
    channel: UpdateChannel,
    generation: u64,
}

#[derive(Default)]
struct State {
    item: Option<MenuItem<Wry>>,
    /// The version that the menu offers. `redraw` puts it there.
    newer: Option<String>,
    /// The version he said "Later" to. It waits in the menu until the next launch.
    later: Option<String>,
    looked: Option<Instant>,
    /// The one that `newer` and `later` are about.
    choice: Choice,
    /// One check, question or install at a time.
    busy: bool,
    /// The channel changed while it was busy, so it looks once more after that.
    again: bool,
}

#[derive(Default)]
pub(crate) struct Updates {
    state: Mutex<State>,
    /// The server is up, or it won't be.
    settled: Notify,
}

impl Updates {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn set_menu_item(&self, item: MenuItem<Wry>) {
        self.state().item = Some(item);
    }

    /// False when something else is under way. A new channel is looked at right after that.
    fn begin(&self, why: Why) -> bool {
        let mut state = self.state();
        if state.busy {
            state.again |= why == Why::Channel;
            return false;
        }
        state.busy = true;
        state.looked = Some(Instant::now());
        true
    }

    /// Whether to look once more.
    fn end(&self) -> bool {
        let mut state = self.state();
        state.busy = false;
        std::mem::take(&mut state.again)
    }

    fn choice(&self) -> Choice {
        self.state().choice
    }

    /// Follows the director to another channel, where a version from the last one means nothing. False when it is the
    /// same one.
    fn follow(&self, channel: UpdateChannel) -> bool {
        let mut state = self.state();
        if state.choice.channel == channel {
            return false;
        }
        state.choice.channel = channel;
        state.choice.generation += 1;
        state.newer = None;
        state.later = None;
        true
    }

    /// Whether `choice` still holds. It asks the server, because a change is there before anybody hears of it.
    async fn still_wants(&self, server: Option<&Server>, choice: Choice) -> bool {
        if let Some(server) = server {
            self.follow(server.update_channel().await);
        }
        self.choice() == choice
    }

    /// Offers `version` in the menu, unless `choice` is over. One lock holds the look and the change together.
    fn found(&self, choice: Choice, version: &str) -> bool {
        let mut state = self.state();
        let is_wanted = state.choice == choice;
        if is_wanted {
            state.newer = Some(version.to_owned());
        }
        is_wanted
    }

    /// He said "Later" to a version that `choice` led to.
    fn put_off(&self, choice: Choice, version: String) {
        let mut state = self.state();
        if state.choice == choice {
            state.later = Some(version);
        }
    }

    fn title(&self) -> String {
        self.state().newer.as_ref().map_or_else(
            || menu::UPDATE_TITLE.to_owned(),
            |version| format!("Install {version} and Restart…"),
        )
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
    if feed(app, UpdateChannel::Stable).is_none() {
        return;
    }
    let app = app.clone();
    drop(tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST).await;
        let updates = app.state::<Updates>();
        drop(tokio::time::timeout(PATIENCE, updates.settled.notified()).await);
        look(&app, Why::Launch).await;
        let mut timer = tokio::time::interval(EVERY);
        timer.tick().await;
        loop {
            timer.tick().await;
            look(&app, Why::Timer).await;
        }
    }));
}

/// The server is up. From here on this follows the director's choice, until that server is gone.
pub(crate) fn connected(app: &AppHandle, server: &Arc<Server>) {
    if feed(app, UpdateChannel::Stable).is_none() {
        return;
    }
    let mut news = server.subscribe_settings();
    // Whoever quits waits for the server to go, so this doesn't hold on to it.
    let server = Arc::downgrade(server);
    let app = app.clone();
    drop(tauri::async_runtime::spawn(async move {
        let updates = app.state::<Updates>();
        while let Some(open) = server.upgrade() {
            let channel = open.update_channel().await;
            drop(open);
            // The look at launch hasn't been yet when nobody has looked, and it goes by the same channel.
            if follow(&app, channel) && updates.state().looked.is_some() {
                soon(&app, Why::Channel);
            }
            updates.settled.notify_one();
            if news.changed().await.is_err() {
                return;
            }
        }
    }));
}

/// There is no server, and only the offline page.
pub(crate) fn disconnected(app: &AppHandle) {
    app.state::<Updates>().settled.notify_one();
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
    if !updates.begin(why) {
        return;
    }
    let mut why = why;
    let (choice, found) = loop {
        let is_new = follow(app, channel(app).await);
        let choice = updates.choice();
        if is_new && why == Why::Timer {
            // It is the first to hear of the new channel, and whoever tells of that one will look no more.
            why = Why::Channel;
        }
        let found = find(app.updater_builder(), feed(app, choice.channel)).await;
        // He may have changed it meanwhile, and then this is an answer to the wrong question.
        if is_wanted(app, choice).await && note(app, choice, &found) {
            break (choice, found);
        }
        if why == Why::Timer {
            why = Why::Channel;
        }
    };
    match found {
        Ok(Some(update)) => {
            if may_ask(app, why, &update.version) {
                offer(app, update, why, choice);
                return;
            }
        }
        Ok(None) if why == Why::Menu => {
            let version = app.package_info().version.to_string();
            let detail = newest(&version, choice.channel);
            os::tell(app, Question::note("ALM is up to date.", &detail));
        }
        Err(reason) if why == Why::Menu => {
            os::tell(
                app,
                Question::note("ALM could not check for updates.", &reason),
            );
        }
        Ok(None) | Err(_) => {}
    }
    done(app);
}

/// The next one may look. It is due at once when the channel changed meanwhile.
fn done(app: &AppHandle) {
    if app.state::<Updates>().end() {
        soon(app, Why::Channel);
    }
}

/// The channel changed under an offer. Whoever noticed may be the only one who ever does, so it looks again itself.
fn superseded(app: &AppHandle) {
    app.state::<Updates>().state().again = true;
    done(app);
}

/// The one that the director chose. Without a server it stays the last one that is known, which is `Stable` at first.
async fn channel(app: &AppHandle) -> UpdateChannel {
    match app.state::<Studio>().server() {
        Some(server) => server.update_channel().await,
        None => app.state::<Updates>().choice().channel,
    }
}

/// `Updates::follow`, and the menu with it.
fn follow(app: &AppHandle, channel: UpdateChannel) -> bool {
    let is_new = app.state::<Updates>().follow(channel);
    if is_new {
        redraw(app);
    }
    is_new
}

/// `Updates::still_wants`, and the menu with it.
async fn is_wanted(app: &AppHandle, choice: Choice) -> bool {
    let server = app.state::<Studio>().server();
    let updates = app.state::<Updates>();
    let is_wanted = updates.still_wants(server.as_deref(), choice).await;
    if !is_wanted {
        redraw(app);
    }
    is_wanted
}

/// Puts a version that was found into the menu. False when `choice` is over.
fn note(app: &AppHandle, choice: Choice, found: &Result<Option<Update>, String>) -> bool {
    let updates = app.state::<Updates>();
    let Ok(Some(update)) = found else {
        return updates.choice() == choice;
    };
    let is_wanted = updates.found(choice, &update.version);
    redraw(app);
    is_wanted
}

/// Shows the title that holds once the main thread gets to it, so the last one there is never an old one. Nobody may
/// have the lock while they wait for that thread, because it takes the lock itself.
fn redraw(app: &AppHandle) {
    let owner = app.clone();
    drop(app.run_on_main_thread(move || {
        let updates = owner.state::<Updates>();
        let item = updates.state().item.clone();
        if let Some(item) = item {
            drop(item.set_text(updates.title()));
        }
    }));
}

/// Says which channel was asked. A version from the other one may be ahead of it.
fn newest(version: &str, channel: UpdateChannel) -> String {
    match channel {
        UpdateChannel::Stable if version.contains('-') => {
            format!("Version {version} is newer than anything on Stable.")
        }
        UpdateChannel::Stable => format!("Version {version} is the newest on Stable."),
        UpdateChannel::Nightly => format!("Version {version} is the newest on Nightly."),
    }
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
        Why::Launch | Why::Focus | Why::Channel => !showing && !declined,
    }
}

fn offer(app: &AppHandle, update: Update, why: Why, choice: Choice) {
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
                install(&owner, update, choice).await;
            }));
        } else {
            let updates = owner.state::<Updates>();
            updates.put_off(choice, update.version);
            done(&owner);
        }
    });
}

enum Fetched {
    Archive(Vec<u8>),
    Failed,
    /// Nobody wants it any more, whatever became of the download.
    Superseded,
}

/// Elsewhere the director may go back to Stable while the question is on the screen, or in the minutes that a download
/// takes, and nothing takes a nightly version back. So this asks before the download and again after it.
async fn fetch<Asked: Future<Output = bool>, E>(
    is_wanted: impl Fn() -> Asked,
    download: impl Future<Output = Result<Vec<u8>, E>>,
) -> Fetched {
    if !is_wanted().await {
        return Fetched::Superseded;
    }
    let downloaded = download.await;
    if !is_wanted().await {
        return Fetched::Superseded;
    }
    downloaded.map_or(Fetched::Failed, Fetched::Archive)
}

async fn install(app: &AppHandle, update: Update, choice: Choice) {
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
    let download = update.download(progress, || ());
    let fetched = fetch(|| is_wanted(app, choice), download).await;
    dock(app, None);
    if let Fetched::Superseded = fetched {
        superseded(app);
        return;
    }
    if let Fetched::Archive(archive) = fetched {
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
    done(app);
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

fn feed(app: &AppHandle, channel: UpdateChannel) -> Option<Url> {
    feed_of(app.config(), &app.path().resource_dir().ok()?, channel)
}

/// Only ALM's own feed has another one for the nightly versions. A test's feed is the same for both.
fn feed_of(config: &Config, resources: &Path, channel: UpdateChannel) -> Option<Url> {
    if resources.join(PACKAGED).exists() {
        return None;
    }
    let updater = config.plugins.0.get("updater")?;
    let stable = Url::parse(updater.get("endpoints")?.get(0)?.as_str()?).ok()?;
    match channel {
        UpdateChannel::Nightly if stable.as_str() == STABLE => Url::parse(NIGHTLY).ok(),
        UpdateChannel::Nightly | UpdateChannel::Stable => Some(stable),
    }
}

/// The newer version the feed offers, if it is one this app may take. Errors are for the director.
async fn find(updater: UpdaterBuilder, feed: Option<Url>) -> Result<Option<Update>, String> {
    let feed = feed
        .ok_or("This copy does not update itself. Get the new version where you got this one.")?;
    let update = updater
        .endpoints(vec![feed.clone()])
        .map_err(|error| error.to_string())?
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
/// release has its own folder, so there it must be the one of the version that the signature names, and have the very
/// name that the release workflow gives it for this system. That goes for both of ALM's feeds, wherever GitHub keeps them.
fn trusted(feed: &Url, version: &str, archive: &Url) -> bool {
    let (at_home, folder, name) = if matches!(feed.host_str(), Some(GITHUB | RAW)) {
        let on_github = archive.scheme() == "https"
            && archive.host_str() == Some(GITHUB)
            && archive.port().is_none();
        let name = format!("alm_{version}_{OS}_{ARCH}");
        (on_github, format!("{RELEASES}{version}"), Some(name))
    } else {
        let folder = feed.path().rsplit_once('/');
        (
            archive.origin() == feed.origin(),
            folder.map_or("", |(folder, _)| folder).to_owned(),
            None,
        )
    };
    let inside = archive
        .path()
        .strip_prefix(folder.as_str())
        .and_then(|rest| rest.strip_prefix('/'));
    at_home
        && is_plain(archive)
        && archive.query().is_none()
        && inside.is_some_and(|file| {
            let mut stems = os::UPDATES
                .iter()
                .filter_map(|kind| file.strip_suffix(kind));
            !file.contains('/') && stems.any(|stem| name.as_deref().is_none_or(|name| name == stem))
        })
}

#[cfg(test)]
mod tests;
