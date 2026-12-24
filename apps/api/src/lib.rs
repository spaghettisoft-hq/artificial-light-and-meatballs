//! ALM's server. `docs/protocol.md` is the contract it keeps.

mod access;
mod asks;
mod changes;
pub mod clock;
pub mod config;
pub mod db;
mod drawing;
mod error;
mod events;
pub mod grant;
pub mod import;
mod jobs;
mod looks;
mod making;
mod mcp;
mod media;
mod policy;
mod search;
mod settings;
mod spending;
mod splicey;
mod store;
mod sync;
mod web;

use std::sync::Arc;

use alm_protocol::{Health, Said};
use axum::extract::{DefaultBodyLimit, State};
use axum::routing::{get, post, put};
use axum::{Json, Router, middleware};
use tokio::net::TcpListener;
#[cfg(unix)]
use tokio::net::UnixListener;
use tokio::sync::{Notify, broadcast, watch};

use clock::Clock;
use config::{Bind, Config};
use db::Db;
use media::files::Files;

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

type Shared = State<Arc<App>>;

/// Connects, migrates and serves until told to stop.
///
/// Stopping is abrupt on purpose. A change is one transaction, and a client that hears no answer
/// sends it again with the same id.
pub async fn run(config: Config) -> Result<(), Fatal> {
    let db = Db::open(&config.data_dir).await?;
    let bind = config.bind.clone();
    let router = router(config, db, Clock::default())?;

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

/// The whole server as a router, and the timer that takes jobs back from lost workers.
pub fn router(config: Config, db: Db, clock: Clock) -> Result<Router, Fatal> {
    let web = config.web_dir.as_deref().map(web::router);
    let app = Arc::new(App::new(config, db, clock)?);
    tokio::spawn(jobs::reclaim_lost(Arc::downgrade(&app)));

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
    Ok(router
        .layer(middleware::from_fn_with_state(
            Arc::clone(&app),
            access::check,
        ))
        .route("/api/health", get(health))
        .layer(middleware::from_fn(access::check_host))
        .with_state(app))
}

async fn health(State(app): Shared) -> Json<Health> {
    Json(Health {
        ok: true,
        revision: app.config.revision.clone(),
    })
}
