//! Whether the studio answers. The page that needs it opens at once, and the offline page takes
//! over only if the studio stays silent.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Url};

use crate::memory::Memory;
use crate::os::{self, Question};
use crate::place::{self, Site};
use crate::window;

const ANSWER_WITHIN: Duration = Duration::from_secs(4);
const LOAD_WITHIN: Duration = Duration::from_secs(12);
const ASK_AGAIN: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Opening,
    /// A page arrived, and the studio has yet to say that it is well.
    Loaded,
    /// ALM is on screen. From here the web app copes with a lost studio by itself.
    Open,
    /// The offline page is on screen.
    Away,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Next {
    Wait,
    /// Load the page, from the start.
    Show,
    /// Show the offline page.
    Unplug,
    Done,
}

#[derive(Debug)]
struct State {
    phase: Phase,
    page: Url,
}

#[derive(Debug)]
pub(crate) struct Studio {
    site: Site,
    client: reqwest::Client,
    state: Mutex<State>,
}

impl Studio {
    pub(crate) fn new() -> std::io::Result<Self> {
        let site = Site::pinned().map_err(std::io::Error::other)?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(ANSWER_WITHIN)
            .build()
            .map_err(std::io::Error::other)?;
        let state = State {
            phase: Phase::Opening,
            page: site.home(),
        };
        Ok(Self {
            site,
            client,
            state: Mutex::new(state),
        })
    }

    pub(crate) const fn site(&self) -> &Site {
        &self.site
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn answers(&self) -> bool {
        let sent = self.client.get(self.site.health()).send().await;
        sent.is_ok_and(|answer| answer.status().is_success())
    }
}

/// Opens the page and watches until it is up.
pub(crate) fn start(app: &AppHandle) {
    show(app);
    let app = app.clone();
    drop(tauri::async_runtime::spawn(
        async move { watch(&app).await },
    ));
}

fn show(app: &AppHandle) {
    let studio = app.state::<Studio>();
    let page = {
        let mut state = studio.state();
        state.phase = Phase::Opening;
        state.page.clone()
    };
    if let Some(window) = window::main(app) {
        drop(window.navigate(page));
    }
}

fn unplug(app: &AppHandle) {
    app.state::<Studio>().state().phase = Phase::Away;
    let theme = app.state::<Memory>().kept().theme.clone();
    if let (Some(window), Ok(page)) = (window::main(app), place::offline_page(&theme)) {
        drop(window.navigate(page));
    }
}

async fn watch(app: &AppHandle) {
    let studio = app.state::<Studio>();
    let mut since = Instant::now();
    loop {
        let answers = studio.answers().await;
        let phase = studio.state().phase;
        match next(phase, answers, since.elapsed()) {
            Next::Wait => {}
            Next::Show => {
                since = Instant::now();
                show(app);
            }
            Next::Unplug => unplug(app),
            Next::Done => {
                studio.state().phase = Phase::Open;
                return;
            }
        }
        let pause = if studio.state().phase == Phase::Away {
            ASK_AGAIN
        } else {
            ASK_AGAIN / 10
        };
        tokio::time::sleep(pause).await;
    }
}

fn next(phase: Phase, answers: bool, waited: Duration) -> Next {
    match (phase, answers) {
        (Phase::Open, _) | (Phase::Loaded, true) => Next::Done,
        (Phase::Away, true) => Next::Show,
        (Phase::Opening | Phase::Loaded, false) => Next::Unplug,
        (Phase::Opening, true) if waited > LOAD_WITHIN => Next::Show,
        (Phase::Opening, true) | (Phase::Away, false) => Next::Wait,
    }
}

pub(crate) fn loaded(app: &AppHandle, url: &Url) {
    let studio = app.state::<Studio>();
    let mut state = studio.state();
    if state.phase == Phase::Opening && studio.site.owns(url) {
        state.phase = Phase::Loaded;
    }
}

/// Goes where an `alm://` link points. With ALM open it is a step inside the page, so nothing
/// reloads. Before that it only changes what opens.
pub(crate) fn open_link(app: &AppHandle, link: &Url) {
    let studio = app.state::<Studio>();
    let Some(page) = studio.site.page_for(link) else {
        return;
    };
    let phase = {
        let mut state = studio.state();
        state.page = page.clone();
        state.phase
    };
    let Some(window) = window::main(app) else {
        return;
    };
    match phase {
        Phase::Away => {}
        Phase::Opening | Phase::Loaded => show(app),
        Phase::Open => {
            let mut href = page.path().to_owned();
            if let Some(query) = page.query() {
                href = format!("{href}?{query}");
            }
            drop(window.eval(format!(
                "history.pushState(null, '', {}); dispatchEvent(new PopStateEvent('popstate'));",
                serde_json::Value::from(href)
            )));
        }
    }
    drop(window.unminimize());
    drop(window.show());
    drop(window.set_focus());
}

/// Loads the page again, unless that would trade a working page for an offline one.
pub(crate) fn reload(app: &AppHandle) {
    let app = app.clone();
    drop(tauri::async_runtime::spawn(async move {
        let studio = app.state::<Studio>();
        if studio.state().phase != Phase::Open {
            return;
        }
        if studio.answers().await {
            if let Some(window) = window::main(&app) {
                drop(window.reload());
            }
        } else {
            os::tell(
                &app,
                Question::note(
                    "The studio is not answering.",
                    &format!(
                        "ALM did not reload, because it could not come back. Keep working. Your edits are safe on {}. Check that the ALM server is running.",
                        os::MACHINE
                    ),
                ),
            );
        }
    }));
}

/// The same place, in the default browser.
pub(crate) fn open_in_browser(app: &AppHandle) {
    let studio = app.state::<Studio>();
    let shown = window::main(app)
        .and_then(|window| window.url().ok())
        .filter(|url| studio.site.owns(url));
    let page = shown.unwrap_or_else(|| studio.state().page.clone());
    os::open(page.as_str());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_offline_page_comes_and_goes_with_the_studio() {
        let soon = Duration::from_millis(300);
        assert_eq!(next(Phase::Opening, true, soon), Next::Wait);
        assert_eq!(next(Phase::Loaded, true, soon), Next::Done);
        // A gateway can send a page of its own while the studio is down.
        assert_eq!(next(Phase::Loaded, false, soon), Next::Unplug);
        assert_eq!(next(Phase::Opening, false, soon), Next::Unplug);
        assert_eq!(next(Phase::Away, false, soon), Next::Wait);
        assert_eq!(next(Phase::Away, true, soon), Next::Show);
        assert_eq!(
            next(Phase::Opening, true, Duration::from_secs(13)),
            Next::Show
        );
        // Never takes a working page away.
        assert_eq!(next(Phase::Open, false, soon), Next::Done);
    }
}
