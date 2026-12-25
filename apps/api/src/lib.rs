//! ALM's server. `docs/protocol.md` is the contract it keeps.

mod access;
mod asks;
mod backup;
mod changes;
pub mod clock;
pub mod config;
pub mod db;
pub mod diagnostics;
mod drawing;
mod error;
mod events;
pub mod grant;
mod hold;
#[cfg(feature = "import")]
pub mod import;
mod integrity;
mod jobs;
mod looks;
mod making;
mod mcp;
mod media;
mod metered;
mod policy;
pub mod port;
mod recovery;
mod search;
pub mod secrets;
mod server;
mod session;
mod settings;
mod small_file;
mod spending;
mod splicey;
mod store;
mod sync;
mod tools;
mod web;

use std::future::ready;
use std::sync::{Arc, Weak};
use std::time::Duration;

use alm_protocol::{Health, Said};
use axum::extract::{DefaultBodyLimit, State};
use axum::routing::{get, post, put};
use axum::{Json, Router, middleware};
use time::OffsetDateTime;
use tokio::sync::{Mutex, Notify, broadcast, watch};
use tokio::time::{Instant, timeout};
use tracing_subscriber::layer::SubscriberExt as _;
use tracing_subscriber::util::SubscriberInitExt as _;

use backup::{Backup, Backups};
use clock::Clock;
use config::Config;
use db::Db;
use hold::Hold;
use media::files::Files;
use recovery::Lock;
use secrets::Secrets;
use session::Session;
use tools::ToolsManager;

pub use alm_core::settings::UpdateChannel;
pub use server::{Server, StartError};
pub use session::COOKIE;

/// Any failure that ends the program.
pub type Fatal = Box<dyn std::error::Error + Send + Sync>;

/// The largest request body, and so the largest part of an upload.
const MAX_BODY: usize = 8 * 1024 * 1024;

#[derive(Debug)]
struct App {
    config: Config,
    db: Db,
    clock: Clock,
    files: Files,
    memos: Files,
    /// Wakes event streams after a commit.
    changed: Notify,
    /// Wakes waiting workers when a job is queued.
    job_queued: Notify,
    /// Tells event streams that the settings or the worker's models are others now.
    settings_changed: watch::Sender<()>,
    /// The programs and models on this computer. It has a word of its own for event streams.
    tools: ToolsManager,
    /// A monthly cap or a call under one changed, so a backup is due sooner.
    metered_changed: watch::Sender<()>,
    /// What Splicey is saying right now.
    said: broadcast::Sender<Said>,
    /// Splicey asked the page something, or the page took it or answered.
    asked: watch::Sender<()>,
    session: Session,
    secrets: Arc<Secrets>,
    /// True once the server is on its way out. Whatever would wait for news ends then.
    stopping: watch::Sender<bool>,
}

/// How often ALM makes a backup while something changes.
const BACKUP_EVERY: Duration = Duration::from_mins(15);
/// The same after a change to a monthly cap or a call under one. A file from before a cap was taken away is noticed only
/// next to a backup from after it, and nobody can write such a change again from memory.
const METERED_BACKUP_EVERY: Duration = Duration::from_mins(1);

/// The last backup, or the last try at one.
#[derive(Debug, Clone, Copy)]
struct LastBackup {
    /// The change and the metered change that it ends with. `None` when it failed.
    ends: Option<(i64, i64)>,
    at: OffsetDateTime,
}

/// A studio that has its data folder to itself.
///
/// [`Server`] is this with a socket and timers. A simulation calls [`Studio::tick`] itself, so that nothing
/// happens between two of its steps.
#[derive(Debug)]
pub struct Studio {
    app: Arc<App>,
    backups: Backups,
    last: Mutex<Option<LastBackup>>,
    hold: Hold,
}

impl Studio {
    /// Looks the database over, and comes back from a backup if it is damaged. Then it makes the secrets of
    /// this start. `origin` is where agents find it.
    pub async fn open(config: Config, origin: &str, clock: Clock) -> Result<Self, Fatal> {
        let is_there = ready(Ok(((), origin.to_owned())));
        let (studio, (), _) = Self::open_with(config, is_there, clock).await?;
        Ok(studio)
    }

    /// The same, where `listen` gives a listener and its origin. It is asked only once the data folder is
    /// this one's, so it may clear away what a server before left.
    async fn open_with<L>(
        config: Config,
        listen: impl Future<Output = Result<(L, String), Fatal>>,
        clock: Clock,
    ) -> Result<(Self, L, String), Fatal> {
        diagnostics::keep_in(&config.data_dir);
        // Before anything else is done there. `session.json` belongs to whoever has the lock, and so does the database.
        let lock = Lock::take(&config.data_dir).await?;
        let lock = lock.ok_or(recovery::Taken)?;
        // One that is still here is of a server that died.
        session::clear(&config.data_dir)?;
        let data_dir = config.data_dir.clone();
        let backups = Backups::new(&data_dir, &config.revision, config.fuse.clone());
        let (session, agent) = Session::new()?;
        let db = recovery::open(&config, &clock).await?;
        let opened = async {
            let app = App::new(config, db.clone(), clock, session)?;
            let (listener, origin) = listen.await?;
            // Last, because whoever reads it expects an answer there.
            session::publish(&data_dir, &origin, agent)?;
            Ok((app, listener, origin))
        };
        let (app, listener, origin) = match opened.await {
            Ok(opened) => opened,
            Err(error) => {
                // While the folder is still locked.
                db.close().await;
                return Err(error);
            }
        };
        let studio = Self {
            app: Arc::new(app),
            backups,
            last: Mutex::new(None),
            hold: Hold::new(lock),
        };
        tracing::info!("the studio is open");
        Ok((studio, listener, origin))
    }

    pub fn router(&self) -> Router {
        let hold = middleware::from_fn_with_state(self.hold.clone(), hold::keep);
        router(&self.app).layer(hold)
    }

    /// The director's secret, for the cookie [`COOKIE`].
    pub fn owner_token(&self) -> &str {
        self.app.session.owner()
    }

    /// The API keys, for whoever starts the worker. No address of the server gives one out.
    pub fn secrets(&self) -> Arc<Secrets> {
        Arc::clone(&self.app.secrets)
    }

    /// Does what is due by the clock: takes jobs back from lost workers, ends approvals and makes a backup.
    pub async fn tick(&self) -> Result<(), Fatal> {
        jobs::look_after(&self.app).await?;
        self.back_up().await
    }

    /// Tells everything that waits or takes long to end. A backup that isn't done is given up.
    fn call_off(&self) {
        self.app.stopping.send_replace(true);
        self.backups.call_off();
    }

    /// Lets go of the data folder, once nothing here uses it any more. That includes a request that is still
    /// under way.
    async fn close(&self) {
        self.app.db.close().await;
        tracing::info!("the studio is closed");
        // Another server may come right after this.
        self.hold.let_go().await;
    }

    /// The last change, and the last metered one.
    async fn made(&self) -> Result<(i64, i64), sqlx::Error> {
        // One moment for both.
        let mut tx = self.app.db.reader.begin().await?;
        Ok((
            store::head(&mut tx).await?,
            metered::progress(&mut tx).await?,
        ))
    }

    /// Makes a backup right after the start, and then whenever something changed and it has been a while.
    /// Not when ALM quits, which has to be quick.
    async fn back_up(&self) -> Result<(), Fatal> {
        let mut last = self.last.lock().await;
        let now = self.app.clock.now();
        let made = self.made().await;
        let made = made.inspect_err(|error| self.app.db.note(error))?;
        let is_kept = last.is_some_and(|LastBackup { ends, at }| {
            let every = match ends {
                Some((_, metered)) if metered != made.1 => METERED_BACKUP_EVERY,
                _ => BACKUP_EVERY,
            };
            // A clock that was put back must not keep the next one away.
            ends == Some(made) || (at <= now && now - at < every)
        });
        if is_kept || self.app.db.is_damaged() {
            return Ok(());
        }
        // One that fails is tried again only after as long, and then also if nothing has changed.
        *last = Some(LastBackup {
            ends: None,
            at: now,
        });
        let begun = Instant::now();
        match self.backups.take(now, false).await {
            Ok(Backup { manifest, .. }) => {
                let took = u64::try_from(begun.elapsed().as_millis()).unwrap_or(u64::MAX);
                tracing::info!(duration_ms = took, "ALM made a backup");
                *last = Some(LastBackup {
                    ends: Some((manifest.seq, manifest.metered_seq)),
                    at: now,
                });
                Ok(())
            }
            Err(error) => {
                if let Some(error) = error.downcast_ref::<sqlx::Error>() {
                    self.app.db.note(error);
                }
                Err(error)
            }
        }
    }
}

/// Makes backups until the server stops.
async fn keep_backing_up(studio: Weak<Studio>) {
    let metered = studio
        .upgrade()
        .map(|open| open.app.metered_changed.subscribe());
    let Some(mut metered) = metered else { return };
    while let Some(open) = studio.upgrade().filter(|open| !open.app.is_stopping()) {
        let made = open.back_up().await;
        if let Err(error) = made
            && !open.app.is_stopping()
        {
            let class = diagnostics::class(&*error);
            tracing::error!(%error, error_class = class, "could not make a backup");
        }
        let app = Arc::downgrade(&open.app);
        drop(open);
        tokio::select! {
            () = pause(&app, Duration::from_secs(20)) => {}
            Ok(()) = metered.changed() => {}
        }
    }
}

/// Waits this long, or until the server stops.
async fn pause(app: &Weak<App>, time: Duration) {
    let Some(mut stopping) = app.upgrade().map(|app| app.stopping.subscribe()) else {
        return;
    };
    // It also ends when the server is gone.
    drop(timeout(time, stopping.wait_for(|is_over| *is_over)).await);
}

type Shared = State<Arc<App>>;

/// Writes what happens to the standard output, and once there is a studio also into the `logs` in its data folder. A
/// program calls this once.
///
/// Say what happened in one fixed sentence, and put everything else into fields. Only the sentence and the fields that
/// `diagnostics/journal.rs` knows get into the file.
pub fn log() {
    let out = tracing_subscriber::fmt().with_ansi(false);
    // Whoever started ALM may not read on, and an app has no output at all.
    let out = out.log_internal_errors(false).finish();
    out.with(diagnostics::journal()).init();
}

impl App {
    fn new(config: Config, db: Db, clock: Clock, session: Session) -> Result<Self, Fatal> {
        let files = Files::open(&config.media_dir)?;
        Ok(Self {
            secrets: Arc::new(Secrets::new(config.secrets.clone())),
            memos: files.memos(&config.media_dir)?,
            files,
            tools: ToolsManager::new(config.tools_dir.clone())?,
            config,
            db,
            clock,
            changed: Notify::new(),
            job_queued: Notify::new(),
            settings_changed: watch::Sender::new(()),
            metered_changed: watch::Sender::new(()),
            said: broadcast::Sender::new(64),
            asked: watch::Sender::new(()),
            session,
            stopping: watch::Sender::new(false),
        })
    }

    fn is_stopping(&self) -> bool {
        *self.stopping.borrow()
    }

    /// Waits until the server is on its way out.
    async fn stopped(&self) {
        // `self` has the sender, so this only ends with the word it waits for.
        drop(self.stopping.subscribe().wait_for(|is_over| *is_over).await);
    }
}

/// The whole server. Only what has none of the director's work in it is open to everybody.
fn router(app: &Arc<App>) -> Router {
    let web = app.config.web_dir.as_deref().map(web::router);
    let api = Router::new()
        .route("/changes", post(changes::create))
        .route("/changes/{id}/revert", post(changes::revert))
        .route("/entities/{id}/history", get(sync::history))
        .route("/sync", get(sync::sync))
        .route("/events", get(events::events))
        .route("/jobs", post(jobs::create))
        .route("/runs/{run}/stop", post(jobs::stop_run))
        .route("/jobs/{id}/cancel", post(jobs::cancel))
        .route("/jobs/{id}/undo", post(changes::undo_turn))
        .route("/jobs/{id}/settle", post(spending::settle))
        .route("/quotes", post(spending::quote))
        .route("/approvals", post(spending::request))
        .route("/approvals/{id}/jobs", post(spending::more))
        .route("/approvals/{id}/decide", post(spending::decide))
        .route("/providers/{provider}/resume", post(spending::resume))
        .route("/providers/caps", get(metered::read))
        .route("/providers/{provider}/cap", put(metered::set_cap))
        .route(
            "/providers/{provider}/metered/reserve",
            post(metered::reserve),
        )
        .route(
            "/providers/{provider}/metered/settle",
            post(metered::settle),
        )
        .route("/secrets", get(secrets::read))
        .route("/secrets/{slot}", put(secrets::put).delete(secrets::remove))
        .route("/diagnostics", post(diagnostics::create))
        .route("/exports/check", post(policy::check_export))
        .route("/recovery", get(recovery::read))
        .route("/recovery/acknowledge", post(recovery::acknowledge))
        .route("/search", get(search::search))
        .route("/settings", get(settings::read).patch(settings::change))
        .route("/tools", get(tools::read))
        .route("/tools/choice", post(tools::choose))
        .route("/tools/install", post(tools::install))
        .route("/tools/cancel", post(tools::cancel))
        .route("/tools/progress", post(tools::progress))
        .route("/worker/status", put(settings::report))
        .route("/worker/claim", post(jobs::claim))
        .route("/worker/jobs/{id}", post(jobs::report))
        .route("/worker/jobs/{id}/pictures", post(jobs::pictures))
        .route("/worker/jobs/{id}/said", post(jobs::said))
        .route("/worker/jobs/{id}/ask", post(asks::ask))
        .route("/asks/{id}/take", post(asks::take))
        .route("/asks/{id}/answer", post(asks::answer))
        .route("/worker/jobs/{id}/paid", post(spending::report))
        .route("/uploads", post(media::uploads::start))
        .route(
            "/uploads/{id}",
            get(media::uploads::offset).patch(media::uploads::append),
        )
        .route(
            "/memos/{id}",
            get(media::memos::offset).patch(media::memos::append),
        )
        .route("/memos/{id}/sound", get(media::memos::sound))
        .fallback(async || error::ApiError::NotFound)
        .layer(web::compression());
    let mut router = Router::new()
        .nest("/api", api)
        .route("/mcp", post(mcp::answer))
        .route("/media/{sha256}", get(media::serve::serve))
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .layer(middleware::from_fn_with_state(
            Arc::clone(app),
            access::check,
        ))
        .route("/api/health", get(health))
        .route("/enter", get(session::enter));
    if let Some(web) = web {
        router = router.fallback_service(web);
    }
    router
        .layer(middleware::from_fn(access::check_host))
        .with_state(Arc::clone(app))
}

async fn health(State(app): Shared) -> Json<Health> {
    Json(Health {
        ok: true,
        revision: app.config.revision.clone(),
    })
}
