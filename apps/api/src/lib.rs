//! ALM's server. `docs/protocol.md` is the contract it keeps.

mod access;
mod asks;
mod changes;
pub mod config;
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
use sqlx::PgPool;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use tokio::net::{TcpListener, UnixListener};
use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::{Notify, broadcast, watch};

use config::{Bind, Config};
use media::files::Files;
pub use search::SEARCH;

/// Any failure that ends the program.
pub type Fatal = Box<dyn std::error::Error + Send + Sync>;

/// The largest request body, and so the largest part of an upload.
const MAX_BODY: usize = 8 * 1024 * 1024;

#[derive(Debug)]
struct App {
    config: Config,
    pool: PgPool,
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
    let pool = connect(&config).await?;
    migrate(&pool).await?;
    let bind = config.bind.clone();
    let router = router(config, pool)?;

    let mut stop = signal(SignalKind::terminate())?;
    let served = async {
        match bind {
            Bind::Tcp(address) => {
                let listener = TcpListener::bind(address).await?;
                tracing::info!("listening on http://{}", listener.local_addr()?);
                axum::serve(listener, router).await
            }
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
        _ = stop.recv() => {}
        result = tokio::signal::ctrl_c() => result?,
    }
    Ok(())
}

async fn connect(config: &Config) -> Result<PgPool, Fatal> {
    // The database is on this machine, and the binary has no TLS.
    let options = config
        .database_url
        .parse::<PgConnectOptions>()?
        .ssl_mode(PgSslMode::Disable);
    // Small on purpose. A database role with few connections still has room for a command, and for the
    // next release while this one stops.
    let pool = PgPoolOptions::new().max_connections(6);
    Ok(pool.connect_with(options).await?)
}

/// An older release has to start on a newer database after a rollback, so migrations only add,
/// and ones this build does not know are fine.
async fn migrate(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    let mut migrator = sqlx::migrate!();
    migrator.set_ignore_missing(true);
    migrator.run(pool).await
}

impl App {
    fn new(config: Config, pool: PgPool) -> Result<Self, Fatal> {
        let files = Files::open(&config.media_dir)?;
        Ok(Self {
            memos: files.memos(&config.media_dir)?,
            files,
            config,
            pool,
            changed: Notify::new(),
            job_queued: Notify::new(),
            settings_changed: watch::Sender::new(()),
            said: broadcast::Sender::new(64),
            asked: watch::Sender::new(()),
        })
    }
}

/// The whole server as a router, and the timer that takes jobs back from lost workers.
pub fn router(config: Config, pool: PgPool) -> Result<Router, Fatal> {
    let web = config.web_dir.as_deref().map(web::router);
    let app = Arc::new(App::new(config, pool)?);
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
