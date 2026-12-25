//! The studio in the app: its server, and the page that shows it.
//!
//! The window is there at once and the page follows, as soon as the server is up. Without a server there
//! is the offline page, which says why.

use std::error::Error;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use alm_api::config::{Config, ConfigError};
use alm_api::diagnostics::{self, Archive};
use alm_api::port::{self, PortError};
use alm_api::secrets::{SecretBackend, Secrets};
use alm_api::{Fatal, Server, StartError};
use tauri::async_runtime::spawn_blocking;
use tauri::path::BaseDirectory;
use tauri::utils::platform::bundle_type;
use tauri::webview::Cookie;
use tauri::webview::cookie::SameSite;
use tauri::{AppHandle, Manager, Url};
use tokio::net::TcpListener;

use crate::memory::Memory;
use crate::os::{self, Question};
use crate::place::{self, Site};
use crate::{downloads, home, quit, updates, window, worker};

/// A copy of ALM that is closing keeps the port for a moment, as after an update.
const TRIES: u32 = 8;
const BETWEEN: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// There is no server yet.
    Starting,
    /// The page is on its way.
    Opening,
    /// ALM is on screen. From here on the web app looks after itself.
    Open,
    /// The offline page is on screen, because the server could not start.
    Away,
}

#[derive(Debug, Clone)]
struct Running {
    server: Arc<Server>,
    site: Site,
}

#[derive(Debug)]
struct State {
    phase: Phase,
    /// The place in ALM to open. A link may name one before there is a server.
    path: String,
    running: Option<Running>,
}

#[derive(Debug)]
pub(crate) struct Studio(Mutex<State>);

impl Default for Studio {
    fn default() -> Self {
        Self(Mutex::new(State {
            phase: Phase::Starting,
            path: "/".to_owned(),
            running: None,
        }))
    }
}

impl Studio {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Nothing until the server is up.
    pub(crate) fn site(&self) -> Option<Site> {
        self.state()
            .running
            .as_ref()
            .map(|running| running.site.clone())
    }

    /// An address that lets the director's browser in at `path`, once and soon.
    pub(crate) fn ticket(&self, path: &str) -> Option<String> {
        let running = self.state().running.clone()?;
        running.server.ticket(path).ok()
    }

    /// Nothing until the server is up.
    pub(crate) fn server(&self) -> Option<Arc<Server>> {
        let state = self.state();
        state
            .running
            .as_ref()
            .map(|running| Arc::clone(&running.server))
    }

    /// The API keys, for the worker. Nothing until the server is up.
    pub(crate) fn secrets(&self) -> Option<Arc<Secrets>> {
        let state = self.state();
        state
            .running
            .as_ref()
            .map(|running| running.server.secrets())
    }
}

/// Starts the server and then opens the page, or the offline page.
pub(crate) fn start(app: &AppHandle) {
    let app = app.clone();
    drop(tauri::async_runtime::spawn(async move {
        match plug_in(&app).await {
            Ok(()) => {
                show(&app);
                // It looks for the server in `session.json`, which is there now.
                worker::start(&app);
            }
            Err(why) => unplug(&app, &why),
        }
    }));
}

/// Starts the server and gives the window the director's key to it. The error is a sentence for the
/// director.
pub(crate) async fn plug_in(app: &AppHandle) -> Result<(), String> {
    let mut config = config(app).map_err(|error| error.to_string())?;
    let web = app.path().resolve("web", BaseDirectory::Resource);
    config.web_dir = Some(web.map_err(|error| error.to_string())?);
    let keys = keys(&config.data_dir);
    config.secrets = keys.map_err(|error| error.to_string())?;

    let listener = listen(app, &config).await?;
    let server = Server::start(config, listener).await;
    let server = Arc::new(server.map_err(|error| report(&error))?);
    let site = match hand_over_key(app, &server) {
        Ok(site) => site,
        Err(why) => {
            // Behind the offline page it would keep the port, the database and `session.json`.
            server.stop().await;
            return Err(why);
        }
    };
    app.state::<Studio>().state().running = Some(Running {
        server: Arc::clone(&server),
        site,
    });
    if quit::is_leaving(app) {
        stop(app).await;
        return Err("ALM is closing.".to_owned());
    }
    updates::connected(app, &server);
    Ok(())
}

/// Where this app keeps API keys.
fn keys(data_dir: &Path) -> Result<SecretBackend, ConfigError> {
    let named = worker::setting("ALM_SECRETS");
    let named = named.as_deref().map(Path::to_string_lossy);
    place_for_keys(data_dir, named.as_deref(), cfg!(feature = "drive"))
}

/// The system's keychain, unless `ALM_SECRETS` says `file`. All copies of ALM share the keychain, so a test build never
/// goes near it, whatever anybody says.
fn place_for_keys(
    data_dir: &Path,
    named: Option<&str>,
    is_test_build: bool,
) -> Result<SecretBackend, ConfigError> {
    match named {
        None | Some("keychain") if !is_test_build => Ok(SecretBackend::system(data_dir)),
        None | Some("keychain" | "file") => Ok(SecretBackend::file(data_dir)),
        Some(other) => Err(ConfigError::Bad("ALM_SECRETS", other.to_owned())),
    }
}

/// Where the studio is and what this app is, which is all there is to know without a page.
fn config(app: &AppHandle) -> tauri::Result<Config> {
    let folder = home::folder(app)?;
    let mut config = Config::new(folder.join("data"), folder.join("media"));
    config.version = app.package_info().version.to_string();
    config.revision.clone_from(&config.version);
    config.package = bundle_type().map_or_else(|| "app".to_owned(), |kind| kind.to_string());
    Ok(config)
}

/// Puts the director's key to `server` into the window, and says which pages are the server's.
fn hand_over_key(app: &AppHandle, server: &Server) -> Result<Site, String> {
    let site = Site::new(server.origin())?;
    let window = window::main(app).ok_or("The window is gone.")?;
    // At launch the window is on `about:blank`, so the key has to say whose it is.
    let key = Cookie::build((alm_api::COOKIE, server.owner_token().to_owned()))
        .domain("127.0.0.1")
        .path("/")
        .http_only(true)
        // It isn't `secure`, because there is no certificate here, and then it would never go out.
        .same_site(SameSite::Strict)
        .build();
    let given = window.set_cookie(key);
    given.map_err(|error| error.to_string())?;
    Ok(site)
}

/// Ends the server, within two seconds or so.
pub(crate) async fn stop(app: &AppHandle) {
    let running = app.state::<Studio>().state().running.take();
    if let Some(running) = running {
        running.server.stop().await;
    }
}

/// Puts the details where a terminal shows them, and gives back the sentence.
fn report(error: &StartError) -> String {
    let details =
        std::iter::successors(error.source(), |&error| error.source()).map(ToString::to_string);
    let details = details.collect::<Vec<_>>().join(": ");
    let class = diagnostics::class(error);
    tracing::error!(%error, details, error_class = class, "the server did not start");
    error.to_string()
}

/// Puts a ZIP about how ALM is doing into Downloads and shows it. It asks neither the page nor the server's address,
/// so it is there when both are gone and the database is damaged.
pub(crate) fn export_diagnostics(app: &AppHandle) {
    let app = app.clone();
    drop(tauri::async_runtime::spawn(async move {
        match save_diagnostics(&app).await {
            Ok(file) => os::reveal(&file),
            Err(error) => {
                let class = diagnostics::class(&*error);
                tracing::error!(%error, error_class = class, "the diagnostics could not be saved");
                let detail = format!(
                    "ALM could not put the file into Downloads. Check that {} has space left and that the folder is yours, and try it again.",
                    os::MACHINE
                );
                os::tell(
                    &app,
                    Question::note("The diagnostics were not saved.", &detail),
                );
            }
        }
    }));
}

async fn save_diagnostics(app: &AppHandle) -> Result<PathBuf, Fatal> {
    let mut config = config(app)?;
    // Without a server it looks for the keys itself. A bad `ALM_SECRETS` may be why there is none.
    if let Ok(keys) = keys(&config.data_dir) {
        config.secrets = keys;
    }
    let running = app.state::<Studio>().state().running.clone();
    let server = running.as_ref().map(|running| &*running.server);
    let Archive { name, bytes } = diagnostics::export(&config, server).await?;
    let folder = app.path().download_dir()?;
    let kept = spawn_blocking(move || downloads::keep(&folder, &name, &bytes));
    Ok(kept.await??)
}

/// Listens on the port that this computer's edits are kept under. Another one needs the director's word,
/// because edits that ALM's server doesn't have yet would stay behind.
async fn listen(app: &AppHandle, config: &Config) -> Result<TcpListener, String> {
    let mut tries = 0;
    loop {
        let blocked = match port::listen(&config.data_dir).await {
            Ok(listener) => return Ok(listener),
            Err(blocked) => blocked,
        };
        if let PortError::Folder(error) = blocked {
            let class = diagnostics::class(&error);
            tracing::error!(%error, error_class = class, "the studio's folder can't be used");
            let folder = config.data_dir.display();
            return Err(format!(
                "ALM can't write to its own folder, {folder}. Check that it is yours and not locked."
            ));
        }
        tries += 1;
        if tries < TRIES && matches!(blocked, PortError::Taken(..)) {
            tokio::time::sleep(BETWEEN).await;
            continue;
        }
        match ask(app, about(&blocked)).await {
            // It shows at once that it tried.
            Some(0) => tries = TRIES - 1,
            Some(1) => port::forget(&config.data_dir).map_err(|error| error.to_string())?,
            _ => {
                let why = why(&blocked);
                return Err(format!("Your edits are safe on this computer. {why}"));
            }
        }
    }
}

fn why(blocked: &PortError) -> String {
    if let PortError::Taken(port, _) = blocked {
        format!("They are kept under port {port}, and another program is using it.")
    } else {
        "The note that says where they are is damaged.".to_owned()
    }
}

fn about(blocked: &PortError) -> Question {
    let why = why(blocked);
    Question {
        title: "ALM can't get to the edits waiting on this computer.".to_owned(),
        detail: format!(
            "{why} Try again once that is over. If you open without them, any edits that were not saved yet stay behind for good."
        ),
        buttons: vec![
            "Try again",
            "Open without the edits waiting on this computer",
            "Not now",
        ],
        return_answers: true,
    }
}

/// The number of the button, or nothing if there is no window to ask on.
async fn ask(app: &AppHandle, question: Question) -> Option<usize> {
    let (tell, told) = tokio::sync::oneshot::channel();
    os::ask(app, question, move |button| {
        tell.send(button).unwrap_or_default();
    });
    told.await.ok()
}

fn show(app: &AppHandle) {
    let page = {
        let studio = app.state::<Studio>();
        let mut state = studio.state();
        let Some(running) = &state.running else {
            return;
        };
        let page = running.site.page(&state.path);
        state.phase = Phase::Opening;
        page
    };
    if let Some(window) = window::main(app) {
        drop(window.navigate(page));
    }
}

pub(crate) fn unplug(app: &AppHandle, why: &str) {
    app.state::<Studio>().state().phase = Phase::Away;
    updates::disconnected(app);
    let theme = app.state::<Memory>().kept().theme.clone();
    if let (Some(window), Ok(page)) = (window::main(app), place::offline_page(&theme, why)) {
        drop(window.navigate(page));
    }
}

pub(crate) fn loaded(app: &AppHandle, url: &Url) {
    let studio = app.state::<Studio>();
    let ours = studio.site().is_some_and(|site| site.owns(url));
    let mut state = studio.state();
    if state.phase == Phase::Opening && ours {
        state.phase = Phase::Open;
    }
}

/// Goes where an `alm://` link points. With ALM open it is a step inside the page, so nothing
/// reloads. Before that it only changes what opens.
pub(crate) fn open_link(app: &AppHandle, link: &Url) {
    let Some(path) = place::path_for(link) else {
        return;
    };
    let phase = {
        let studio = app.state::<Studio>();
        let mut state = studio.state();
        state.path.clone_from(&path);
        state.phase
    };
    let Some(window) = window::main(app) else {
        return;
    };
    match phase {
        Phase::Starting | Phase::Away => {}
        Phase::Opening => show(app),
        Phase::Open => drop(window.eval(format!(
            "history.pushState(null, '', {}); dispatchEvent(new PopStateEvent('popstate'));",
            serde_json::Value::from(path)
        ))),
    }
    drop(window.unminimize());
    drop(window.show());
    drop(window.set_focus());
}

/// Loads the page again. From the offline page it tries to start the server again.
pub(crate) fn reload(app: &AppHandle) {
    let phase = {
        let studio = app.state::<Studio>();
        let mut state = studio.state();
        let phase = state.phase;
        if phase == Phase::Away {
            state.phase = Phase::Starting;
        }
        phase
    };
    match phase {
        Phase::Away => start(app),
        Phase::Open => {
            if let Some(window) = window::main(app) {
                drop(window.reload());
            }
        }
        Phase::Starting | Phase::Opening => {}
    }
}

/// The same place, in the default browser.
pub(crate) fn open_in_browser(app: &AppHandle) {
    let studio = app.state::<Studio>();
    let shown = window::main(app)
        .and_then(|window| window.url().ok())
        .filter(|url| studio.site().is_some_and(|site| site.owns(url)));
    let path = shown.map_or_else(|| studio.state().path.clone(), |url| place::path_of(&url));
    open_path_in_browser(app, &path);
}

/// The browser has no key of its own, so it gets a ticket. The key itself is in no address.
pub(crate) fn open_path_in_browser(app: &AppHandle, path: &str) {
    if let Some(ticket) = app.state::<Studio>().ticket(path) {
        os::open(&ticket);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_real_app_that_is_not_told_otherwise_uses_the_keychain() {
        let data = Path::new("/x");
        let place = |named, is_test_build| place_for_keys(data, named, is_test_build);
        let keychain = Ok(SecretBackend::system(data));
        let file = Ok(SecretBackend::file(data));
        assert_eq!(place(None, false), keychain);
        assert_eq!(place(Some("keychain"), false), keychain);
        assert_eq!(place(Some("file"), false), file);
        for named in [None, Some("keychain"), Some("file")] {
            assert_eq!(place(named, true), file, "{named:?}");
        }
        for is_test_build in [false, true] {
            assert!(place(Some("File"), is_test_build).is_err(), "a typo");
        }
    }
}
