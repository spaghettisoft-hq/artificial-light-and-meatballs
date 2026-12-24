//! ALM's server. `docs/protocol.md` is the contract it keeps.

mod access;
mod asks;
mod backup;
mod changes;
pub mod clock;
pub mod config;
pub mod db;
mod drawing;
mod error;
mod events;
pub mod grant;
pub mod import;
mod integrity;
mod jobs;
mod looks;
mod making;
mod mcp;
mod media;
mod policy;
mod recovery;
mod search;
mod settings;
mod spending;
mod splicey;
mod store;
mod sync;
mod web;

use std::sync::{Arc, Weak};
use std::time::Duration;

use alm_protocol::{Health, Said};
use axum::extract::{DefaultBodyLimit, State};
use axum::routing::{get, post, put};
use axum::{Json, Router, middleware};
use time::OffsetDateTime;
use tokio::net::TcpListener;
#[cfg(unix)]
use tokio::net::UnixListener;
use tokio::sync::{Mutex, Notify, broadcast, watch};

use backup::Backups;
use clock::Clock;
use config::{Bind, Config};
use db::Db;
use media::files::Files;
use recovery::Lock;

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
    /// What Splicey is saying right now.
    said: broadcast::Sender<Said>,
    /// Splicey asked the page something, or the page took it or answered.
    asked: watch::Sender<()>,
}

/// How often ALM makes a backup while something changes.
const BACKUP_EVERY: Duration = Duration::from_mins(15);

/// A studio that has its data folder to itself.
///
/// [`run`] is this with a socket and a timer. A simulation calls [`Studio::tick`] itself, so that nothing
/// happens between two of its steps.
#[derive(Debug)]
pub struct Studio {
    app: Arc<App>,
    backups: Backups,
    /// The change that the last backup ends with, and when it was made.
    last: Mutex<Option<(i64, OffsetDateTime)>>,
    _lock: Lock,
}

impl Studio {
    /// Looks the database over, and comes back from a backup if it is damaged.
    pub async fn open(config: Config, clock: Clock) -> Result<Self, Fatal> {
        let lock = Lock::take(&config.data_dir).await?;
        let lock = lock.ok_or("ALM is running already with this data folder")?;
        let db = recovery::open(&config, &clock).await?;
        let backups = Backups::new(&config.data_dir, &config.revision, config.fuse.clone());
        Ok(Self {
            app: Arc::new(App::new(config, db, clock)?),
            backups,
            last: Mutex::new(None),
            _lock: lock,
        })
    }

    pub fn router(&self) -> Router {
        routes(&self.app)
    }

    /// Does what is due by the clock: takes jobs back from lost workers, ends approvals and makes a backup.
    pub async fn tick(&self) -> Result<(), Fatal> {
        jobs::look_after(&self.app).await?;
        self.back_up().await
    }

    /// Makes a backup right after the start, and then whenever something changed and it has been a while.
    /// Not when ALM quits, which has to be quick.
    async fn back_up(&self) -> Result<(), Fatal> {
        let mut last = self.last.lock().await;
        let now = self.app.clock.now();
        let made = store::head(&mut *self.app.db.reader.acquire().await?).await;
        let made = made.inspect_err(|error| self.app.db.note(error))?;
        // A clock that was put back must not keep the next one away.
        let is_recent = |at| at <= now && now - at < BACKUP_EVERY;
        let is_kept = last.is_some_and(|(seq, at)| seq == made || is_recent(at));
        if is_kept || self.app.db.is_damaged() {
            return Ok(());
        }
        // One that fails is tried again only after as long, and then also if nothing has changed.
        *last = Some((-1, now));
        match self.backups.take(now, false).await {
            Ok(backup) => {
                *last = Some((backup.manifest.seq, now));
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

/// Makes backups for as long as the studio lives.
async fn keep_backing_up(studio: Weak<Studio>) {
    loop {
        let Some(open) = studio.upgrade() else { return };
        if let Err(error) = open.back_up().await {
            tracing::error!("could not make a backup: {error}");
        }
        drop(open);
        tokio::time::sleep(Duration::from_secs(20)).await;
    }
}

type Shared = State<Arc<App>>;

/// Connects, migrates and serves until told to stop.
///
/// Stopping is abrupt on purpose. A change is one transaction, and a client that hears no answer
/// sends it again with the same id.
pub async fn run(config: Config) -> Result<(), Fatal> {
    let bind = config.bind.clone();
    let studio = Arc::new(Studio::open(config, Clock::default()).await?);
    let router = studio.router();
    tokio::spawn(jobs::reclaim_lost(Arc::downgrade(&studio.app)));
    tokio::spawn(keep_backing_up(Arc::downgrade(&studio)));

    let served = async {
        match bind {
            Bind::Tcp(address) => {
                let listener = TcpListener::bind(address).await?;
                tracing::info!("listening on http://{}", listener.local_addr()?);
                axum::serve(listener, router).await
            }
            #[cfg(unix)]
            Bind::Unix(path) => {
                if path.exists() {
                    std::fs::remove_file(&path)?;
                }
                let listener = UnixListener::bind(&path)?;
                tracing::info!("listening on {}", path.display());
                axum::serve(listener, router).await
            }
        }
    };
    tokio::select! {
        result = served => result?,
        result = told_to_stop() => result?,
    }
    Ok(())
}

#[cfg(unix)]
async fn told_to_stop() -> std::io::Result<()> {
    use tokio::signal::unix::{SignalKind, signal};

    let mut stop = signal(SignalKind::terminate())?;
    tokio::select! {
        _ = stop.recv() => Ok(()),
        result = tokio::signal::ctrl_c() => result,
    }
}

#[cfg(not(unix))]
async fn told_to_stop() -> std::io::Result<()> {
    tokio::signal::ctrl_c().await
}

impl App {
    fn new(config: Config, db: Db, clock: Clock) -> Result<Self, Fatal> {
        let files = Files::open(&config.media_dir)?;
        Ok(Self {
            memos: files.memos(&config.media_dir)?,
            files,
            config,
            db,
            clock,
            changed: Notify::new(),
            job_queued: Notify::new(),
            settings_changed: watch::Sender::new(()),
            said: broadcast::Sender::new(64),
            asked: watch::Sender::new(()),
        })
    }
}

/// The whole server as a router, and the timer that takes jobs back from lost workers. It takes the database
/// as it is. [`Studio`] looks it over first.
pub fn router(config: Config, db: Db, clock: Clock) -> Result<Router, Fatal> {
    let app = Arc::new(App::new(config, db, clock)?);
    tokio::spawn(jobs::reclaim_lost(Arc::downgrade(&app)));
    Ok(routes(&app))
}

fn routes(app: &Arc<App>) -> Router {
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
        .route("/exports/check", post(policy::check_export))
        .route("/recovery", get(recovery::read))
        .route("/recovery/acknowledge", post(recovery::acknowledge))
        .route("/search", get(search::search))
        .route("/settings", get(settings::read).patch(settings::change))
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
        .layer(DefaultBodyLimit::max(MAX_BODY));
    if let Some(web) = web {
        router = router.fallback_service(web);
    }
    router
        .layer(middleware::from_fn_with_state(
            Arc::clone(app),
            access::check,
        ))
        .route("/api/health", get(health))
        .layer(middleware::from_fn(access::check_host))
        .with_state(Arc::clone(app))
}

async fn health(State(app): Shared) -> Json<Health> {
    Json(Health {
        ok: true,
        revision: app.config.revision.clone(),
    })
}
