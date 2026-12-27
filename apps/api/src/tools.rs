//! The programs and models that work on this computer: what there is, what is here, and what the director wants
//! of it. The worker does the installing. It reads here what is wanted, and says here how far it is.

mod catalog;
mod machine;

use std::collections::BTreeSet;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use alm_core::author::AuthorType;
use alm_core::{Author, Refusal};
use axum::extract::State;
use axum::http::StatusCode;
use axum::{Extension, Json};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio::task::spawn_blocking;

use crate::access::ByHand;
use crate::error::{ApiError, Body};
use crate::{App, Shared};
use catalog::{Entry, Found, Kind, More, NONE, Own, RECOMMENDED, Selection};

/// The longest sentence the worker may say about a failure, in characters.
const MOST_WORDS: usize = 500;

/// The tools folder, and what is wanted for it. That part is only in memory. Whatever a stopped download had
/// stays on the disk, so asking again after a start carries on from there.
#[derive(Debug)]
pub(crate) struct ToolsManager {
    folder: PathBuf,
    own: Own,
    /// What was asked for and hasn't come yet, in order, and what went wrong with the last try.
    asked: Mutex<Vec<Asked>>,
    /// Two choices at once would lose one of them.
    choosing: Mutex<()>,
    /// Tells event streams that `GET /api/tools` has a new answer.
    changed: watch::Sender<()>,
}

#[derive(Debug)]
struct Asked {
    id: String,
    now: Now,
}

impl Asked {
    const fn is_wanted(&self) -> bool {
        matches!(self.now, Now::Queued | Now::Downloading { .. })
    }
}

/// How it is with an entry right now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Now {
    Idle,
    Queued,
    Downloading {
        #[serde(skip_serializing_if = "Option::is_none")]
        done_bytes: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        total_bytes: Option<u64>,
    },
    Installed,
    Error {
        error: String,
    },
}

#[derive(Debug, Serialize)]
pub(crate) struct ToolsState {
    platform: Option<&'static str>,
    decided: bool,
    selection: Selection,
    entries: Vec<Shown>,
    /// What the worker should install, in this order. Whatever it is working on that isn't here was cancelled.
    wanted: Vec<String>,
}

#[derive(Debug, Serialize)]
struct Shown {
    #[serde(flatten)]
    entry: Entry,
    installed: bool,
    #[serde(flatten)]
    now: Now,
}

impl ToolsManager {
    /// Fails only when ALM's own list is broken, which a test would have found.
    pub(crate) fn new(folder: PathBuf) -> serde_json::Result<Self> {
        Ok(Self {
            folder,
            own: Own::on(catalog::this_platform())?,
            asked: Mutex::default(),
            choosing: Mutex::default(),
            changed: watch::Sender::new(()),
        })
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<()> {
        self.changed.subscribe()
    }

    fn asked(&self) -> MutexGuard<'_, Vec<Asked>> {
        self.asked.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Reads the disk, so nobody asks while they hold a lock.
    fn found(&self) -> Vec<Found> {
        catalog::load(&self.folder, &self.own, machine::this_one())
    }

    pub(crate) fn state(&self) -> ToolsState {
        let chosen = catalog::read_selection(&self.folder);
        // The disk is read by now, so nobody waits for it at the lock.
        let entries = self.found();
        let asked = self.asked();
        let show = |(entry, installed): Found| {
            let now = asked.iter().find(|one| one.id == entry.id);
            let now = now.map_or(Now::Idle, |one| one.now.clone());
            Shown {
                entry,
                installed,
                now: if installed { Now::Installed } else { now },
            }
        };
        let wanted = asked.iter().filter(|one| one.is_wanted());
        ToolsState {
            platform: catalog::this_platform(),
            decided: chosen.is_some(),
            selection: chosen.unwrap_or_else(usual),
            entries: entries.into_iter().map(show).collect(),
            wanted: wanted.map(|one| one.id.clone()).collect(),
        }
    }

    /// Keeps what the director picked. What is left out stays as it was. It installs nothing.
    fn choose(&self, choice: Choice) -> Result<ToolsState, ApiError> {
        let Choice {
            preset,
            tts,
            stt,
            more,
        } = choice;
        let names_one = tts.is_some() || stt.is_some() || more != More::default();
        let (tts, stt) = match preset {
            None if names_one => (tts, stt),
            // The rest does nothing until somebody asks for it, so there is nothing to skip.
            Some(preset) if !names_one => {
                let both = match preset {
                    Preset::Recommended => RECOMMENDED,
                    Preset::Skip => NONE,
                };
                (Some(both.to_owned()), Some(both.to_owned()))
            }
            _ => {
                let why = "Choose a `preset`, or a model for `tts`, `stt` or anything else that one does.";
                return Err(Refusal::invalid(why).into());
            }
        };
        let entries = self.found();
        // Only what is new is checked, so someone can leave a model that is gone.
        let two = [(Kind::TTS, tts.as_ref()), (Kind::STT, stt.as_ref())];
        let others = more.all().map(|(task, id)| (Kind::Model(task), id));
        for (kind, id) in two.into_iter().chain(others) {
            let is_known = |id: &str| {
                let is_it = |(one, _): &Found| one.kind == kind && one.id == id;
                [RECOMMENDED, NONE].contains(&id) || entries.iter().any(is_it)
            };
            if let Some(id) = id.filter(|id| !is_known(id)) {
                return Err(unknown(id));
            }
        }
        let one_at_a_time = self.choosing.lock().unwrap_or_else(PoisonError::into_inner);
        let was = catalog::read_selection(&self.folder);
        let before = was.clone().unwrap_or_else(usual);
        let chosen = Selection {
            tts: tts.unwrap_or(before.tts),
            stt: stt.unwrap_or(before.stt),
            more: more.over(before.more),
        };
        if was.as_ref() != Some(&chosen) {
            catalog::write_selection(&self.folder, &chosen)?;
            self.changed.send_replace(());
        }
        drop(one_at_a_time);
        Ok(self.state())
    }

    /// Puts what isn't here yet in line, with whatever it needs ahead of it.
    fn install(&self, order: Order) -> Result<ToolsState, ApiError> {
        let found = self.found();
        let (here, entries): (Vec<bool>, Vec<Entry>) = found
            .into_iter()
            .map(|(entry, is_here)| (is_here, entry))
            .unzip();
        let ids = match order {
            Order {
                ids: Some(ids),
                preset: None,
                include_dictation: None,
            } => ids,
            Order {
                ids: None,
                preset: Some(Defaults::Recommended),
                include_dictation,
            } => {
                // Whatever else a model does is large, and comes only when somebody names it.
                let is_in = |entry: &&Entry| {
                    let is_wanted = entry.kind == Kind::STT && include_dictation == Some(true);
                    entry.recommended
                        && ([Kind::TOOL, Kind::TTS].contains(&entry.kind) || is_wanted)
                };
                entries
                    .iter()
                    .filter(is_in)
                    .map(|one| one.id.clone())
                    .collect()
            }
            Order { .. } => {
                let why = "Say which `ids` to install, or the `preset` with or without dictation.";
                return Err(Refusal::invalid(why).into());
            }
        };
        let mut all = Vec::new();
        for id in &ids {
            add_with_needs(id, &entries, &mut BTreeSet::new(), &mut all)?;
        }
        let is_here = |id: &str| {
            let mut both = entries.iter().zip(&here);
            both.any(|(entry, is_here)| entry.id == id && *is_here)
        };
        all.retain(|entry| !is_here(&entry.id));
        let mut asked = self.asked();
        let mut is_news = false;
        for Entry { id, .. } in all {
            if asked.iter().any(|one| one.id == *id && one.is_wanted()) {
                continue;
            }
            // One that failed is tried again.
            asked.retain(|one| one.id != *id);
            asked.push(Asked {
                id: id.clone(),
                now: Now::Queued,
            });
            is_news = true;
        }
        drop(asked);
        self.tell_if(is_news);
        Ok(self.state())
    }

    /// Takes one entry out of the line, or all of them. The worker stops when it sees that.
    fn cancel(&self, id: Option<&str>) -> Result<ToolsState, ApiError> {
        let is_known = |id: &str| self.found().iter().any(|(entry, _)| entry.id == id);
        let mut asked = self.asked();
        let before = asked.len();
        asked.retain(|one| id.is_some_and(|id| one.id != id));
        let is_news = asked.len() < before;
        drop(asked);
        if let Some(id) = id
            && !is_news
            && !is_known(id)
        {
            return Err(unknown(id));
        }
        self.tell_if(is_news);
        Ok(self.state())
    }

    /// What the worker says about one entry. It may be a moment late, so what nobody wants any more is ignored.
    fn progress(&self, said: Progress) {
        // The disk is read before the lock, so nobody waits for it there.
        let is_here = matches!(said.status, Step::Installed)
            && self
                .found()
                .iter()
                .any(|(entry, is_here)| entry.id == said.id && *is_here);
        let mut asked = self.asked();
        let place = asked
            .iter()
            .position(|one| one.id == said.id && one.is_wanted());
        let Some(one) = place.and_then(|place| asked.get_mut(place)) else {
            return;
        };
        let now = match said.status {
            Step::Downloading => Some(Now::Downloading {
                done_bytes: said.done_bytes,
                total_bytes: said.total_bytes,
            }),
            Step::Installed if is_here => None,
            Step::Installed => Some(Now::Error {
                error: "It was installed in another folder than the one ALM looks in.".to_owned(),
            }),
            Step::Error => Some(Now::Error {
                error: sentence(said.error),
            }),
            // It is wanted again since the worker stopped it.
            Step::Cancelled if one.now == Now::Queued => Some(Now::Queued),
            Step::Cancelled => None,
        };
        let is_news = now.as_ref() != Some(&one.now);
        match now {
            Some(now) => one.now = now,
            None => asked.retain(|one| one.id != said.id),
        }
        drop(asked);
        self.tell_if(is_news);
    }

    fn tell_if(&self, is_news: bool) {
        if is_news {
            self.changed.send_replace(());
        }
    }
}

/// What ALM goes by until somebody chooses.
fn usual() -> Selection {
    Selection {
        tts: RECOMMENDED.to_owned(),
        stt: RECOMMENDED.to_owned(),
        more: More::default(),
    }
}

fn unknown(id: &str) -> ApiError {
    let id: String = id.chars().take(80).collect();
    ApiError::UnknownTool(format!("This computer has nothing called {id} for that."))
}

fn sentence(error: Option<String>) -> String {
    let error = error.filter(|error| !error.trim().is_empty());
    error.map_or_else(
        || "Something broke while it was installed. Try it again.".to_owned(),
        |error| error.trim().chars().take(MOST_WORDS).collect(),
    )
}

/// Adds an entry and what it needs, with what it needs first. `under` has whatever needs this one, so a circle ends.
fn add_with_needs<'a>(
    id: &'a str,
    entries: &'a [Entry],
    under: &mut BTreeSet<&'a str>,
    all: &mut Vec<&'a Entry>,
) -> Result<(), ApiError> {
    let entry = entries.iter().find(|entry| entry.id == id);
    let entry = entry.ok_or_else(|| unknown(id))?;
    if all.iter().any(|one| one.id == id) || !under.insert(id) {
        return Ok(());
    }
    for need in &entry.requires {
        add_with_needs(need, entries, under, all)?;
    }
    all.push(entry);
    Ok(())
}

// -------------------------------------------------------------------------------------------------
// Requests
// -------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Preset {
    Recommended,
    Skip,
}

/// `{ preset }`, or a model for anything that one does
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Choice {
    preset: Option<Preset>,
    tts: Option<String>,
    stt: Option<String>,
    #[serde(flatten)]
    more: More,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Defaults {
    Recommended,
}

/// `{ ids }`, or `{ preset, includeDictation? }`
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Order {
    ids: Option<Vec<String>>,
    preset: Option<Defaults>,
    include_dictation: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Cancel {
    id: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Step {
    Downloading,
    Installed,
    Error,
    Cancelled,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Progress {
    id: String,
    status: Step,
    done_bytes: Option<u64>,
    total_bytes: Option<u64>,
    error: Option<String>,
}

/// Runs this where it may wait for the disk.
async fn on_disk<T: Send + 'static>(
    app: Arc<App>,
    work: impl FnOnce(&ToolsManager) -> T + Send + 'static,
) -> Result<T, ApiError> {
    let done = spawn_blocking(move || work(&app.tools)).await;
    Ok(done.map_err(io::Error::other)?)
}

/// `GET /api/tools`
pub(crate) async fn read(State(app): Shared) -> Result<Json<ToolsState>, ApiError> {
    Ok(Json(on_disk(app, ToolsManager::state).await?))
}

/// `POST /api/tools/choice`
pub(crate) async fn choose(
    State(app): Shared,
    _: ByHand,
    Body(choice): Body<Choice>,
) -> Result<Json<ToolsState>, ApiError> {
    Ok(Json(on_disk(app, |tools| tools.choose(choice)).await??))
}

/// `POST /api/tools/install`
pub(crate) async fn install(
    State(app): Shared,
    _: ByHand,
    Body(order): Body<Order>,
) -> Result<Json<ToolsState>, ApiError> {
    Ok(Json(on_disk(app, |tools| tools.install(order)).await??))
}

/// `POST /api/tools/cancel`
pub(crate) async fn cancel(
    State(app): Shared,
    _: ByHand,
    Body(Cancel { id }): Body<Cancel>,
) -> Result<Json<ToolsState>, ApiError> {
    let state = on_disk(app, move |tools| tools.cancel(id.as_deref()));
    Ok(Json(state.await??))
}

/// `POST /api/tools/progress`
pub(crate) async fn progress(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Body(said): Body<Progress>,
) -> Result<StatusCode, ApiError> {
    if author.r#type != AuthorType::Agent {
        return Err(ApiError::Forbidden(
            "Only the worker says how far an install is.",
        ));
    }
    on_disk(app, |tools| tools.progress(said)).await?;
    Ok(StatusCode::NO_CONTENT)
}
