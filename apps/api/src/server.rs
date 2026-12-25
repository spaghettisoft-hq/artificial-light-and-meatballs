//! The server from its start to its end. `alm-api` runs one, and so does the desktop app.

use std::error::Error;
use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use alm_core::settings::UpdateChannel;
use axum::serve::Listener;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::timeout;

use crate::clock::Clock;
use crate::config::Config;
use crate::db::Db;
use crate::media::serve::percent_encode;
use crate::secrets::Secrets;
use crate::session;
use crate::{Fatal, Studio, diagnostics, jobs, keep_backing_up, recovery, settings};

/// For the requests that are under way when the server stops. A change that hears no answer is sent
/// again with the same id, so cutting one off loses nothing.
const DRAIN: Duration = Duration::from_secs(1);
/// For the jobs, the backups and the database to end.
const CLOSE: Duration = Duration::from_secs(1);

/// A running server.
#[derive(Debug)]
pub struct Server {
    studio: Arc<Studio>,
    origin: String,
    running: Mutex<Option<Running>>,
}

#[derive(Debug)]
struct Running {
    served: JoinHandle<()>,
    /// What goes on by itself: looking after jobs, and backups.
    chores: JoinSet<()>,
}

impl Server {
    /// Opens the studio in the folders that `config` names, and serves it on `listener`.
    pub async fn start(config: Config, listener: TcpListener) -> Result<Self, StartError> {
        Self::start_at(config, listener, Clock::default()).await
    }

    /// The same with a clock that a test may set by hand.
    pub async fn start_at(
        config: Config,
        listener: TcpListener,
        clock: Clock,
    ) -> Result<Self, StartError> {
        let listen = async {
            let origin = format!("http://{}", listener.local_addr()?);
            Ok((listener, origin))
        };
        Self::serve(config, listen, clock).await
    }

    /// The same on a Unix socket at `path`. The socket is made here, because a file that is there already may
    /// only go once the data folder is this server's.
    #[cfg(unix)]
    pub async fn start_on_socket(
        config: Config,
        path: &std::path::Path,
    ) -> Result<Self, StartError> {
        let listen = async {
            let origin = format!("unix:{}", path.display());
            Ok((listen_at(path).await?, origin))
        };
        Self::serve(config, listen, Clock::default()).await
    }

    async fn serve<L>(
        config: Config,
        listen: impl Future<Output = Result<(L, String), Fatal>>,
        clock: Clock,
    ) -> Result<Self, StartError>
    where
        L: Listener,
        L::Addr: fmt::Debug,
    {
        let opened = open(config.clone(), listen, clock).await;
        let (studio, listener, origin) = opened.map_err(|error| StartError::new(&config, error))?;
        let studio = Arc::new(studio);
        let mut chores = JoinSet::new();
        chores.spawn(jobs::reclaim_lost(Arc::downgrade(&studio.app)));
        chores.spawn(keep_backing_up(Arc::downgrade(&studio)));
        Ok(Self::with(studio, listener, origin, chores))
    }

    /// Serves a studio that is open already, and does nothing by itself. Only a test wants that. It calls
    /// [`Studio::tick`], so that it knows what has happened.
    pub fn only_serve(studio: Arc<Studio>, listener: TcpListener) -> std::io::Result<Self> {
        let origin = format!("http://{}", listener.local_addr()?);
        Ok(Self::with(studio, listener, origin, JoinSet::new()))
    }

    fn with<L>(studio: Arc<Studio>, listener: L, origin: String, chores: JoinSet<()>) -> Self
    where
        L: Listener,
        L::Addr: fmt::Debug,
    {
        // For as long as anybody can still call it, the data folder is this one's.
        let over = Arc::clone(&studio);
        let serve = axum::serve(listener, studio.router())
            .with_graceful_shutdown(async move { over.app.stopped().await });
        let served = tokio::spawn(async move {
            if let Err(error) = serve.await {
                let class = diagnostics::class(&error);
                tracing::error!(%error, error_class = class, "the server ended");
            }
        });
        Self {
            studio,
            origin,
            running: Mutex::new(Some(Running { served, chores })),
        }
    }

    /// Where it is, such as `http://127.0.0.1:4300`.
    pub fn origin(&self) -> &str {
        &self.origin
    }

    /// The director's secret, for the cookie [`crate::COOKIE`] of the app's own window. It goes nowhere
    /// else, and into no address or log.
    pub fn owner_token(&self) -> &str {
        self.studio.owner_token()
    }

    /// The API keys, for whoever starts the worker.
    pub fn secrets(&self) -> Arc<Secrets> {
        self.studio.secrets()
    }

    /// Which updates the director wants, for the app around this server. It only reads, and says `Stable` when the
    /// database is damaged or doesn't answer within two seconds.
    pub async fn update_channel(&self) -> UpdateChannel {
        settings::update_channel(&self.studio.app).await
    }

    /// Hears of every change to the settings, and of some that change nothing for the one who listens.
    pub fn subscribe_settings(&self) -> watch::Receiver<()> {
        self.studio.app.settings_changed.subscribe()
    }

    pub fn db(&self) -> &Db {
        &self.studio.app.db
    }

    /// An address that opens `to`, a path in ALM, in a browser that hasn't been here before. It works
    /// once, for 30 seconds.
    pub fn ticket(&self, to: &str) -> Result<String, Fatal> {
        if !session::is_inside(to) {
            return Err("a ticket only leads to a path in ALM".into());
        }
        let app = &self.studio.app;
        let ticket = app.session.ticket(app.clock.now())?;
        let to = percent_encode(to);
        Ok(format!("{}/enter?ticket={ticket}&to={to}", self.origin))
    }

    /// Ends the server, within two seconds or so.
    ///
    /// Event streams and workers that wait for a job hear at once that it is over, and a backup that isn't
    /// done is given up. Other requests get a moment to finish. Then the database goes back into its one file,
    /// and somebody else may have the data folder. A request that takes longer than its moment keeps the folder
    /// locked until it is over, also after this returns. A second call does nothing.
    pub async fn stop(&self) {
        self.studio.call_off();
        let running = self.running.lock();
        let running = running.unwrap_or_else(PoisonError::into_inner).take();
        let Some(Running {
            mut served,
            mut chores,
        }) = running
        else {
            return;
        };
        if timeout(DRAIN, &mut served).await.is_err() {
            served.abort();
            tracing::warn!("some requests were cut off");
        }
        // While the folder is still locked. The next server writes a file of its own there.
        session::forget(&self.studio.app.config.data_dir);
        let studio = Arc::clone(&self.studio);
        let closing = tokio::spawn(async move {
            // Neither ends in the middle of anything, or it could go on in a folder that isn't its own any more.
            while chores.join_next().await.is_some() {}
            studio.close().await;
        });
        if timeout(CLOSE, closing).await.is_err() {
            tracing::warn!("the studio is still in use, so its folder stays locked until it isn't");
        }
    }
}

async fn open<L>(
    config: Config,
    listen: impl Future<Output = Result<(L, String), Fatal>>,
    clock: Clock,
) -> Result<(Studio, L, String), Fatal> {
    if let Some(web) = &config.web_dir {
        let page = web.join("index.html");
        std::fs::metadata(&page).map_err(|_error| NoPage(page))?;
    }
    Studio::open_with(config, listen, clock).await
}

/// Listens on a Unix socket. A socket that a dead server left there makes room. Anything else stays: another
/// server may be answering there, or it may be no socket at all.
#[cfg(unix)]
async fn listen_at(path: &std::path::Path) -> Result<tokio::net::UnixListener, Fatal> {
    use std::io::ErrorKind;
    use std::os::unix::fs::FileTypeExt;

    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
        Ok(there) => {
            let is_left = there.file_type().is_socket()
                && tokio::net::UnixStream::connect(path)
                    .await
                    .is_err_and(|error| error.kind() == ErrorKind::ConnectionRefused);
            if !is_left {
                return Err(InTheWay(path.to_owned()).into());
            }
            std::fs::remove_file(path)?;
        }
    }
    Ok(tokio::net::UnixListener::bind(path)?)
}

#[derive(Debug, thiserror::Error)]
#[error("{} is missing", .0.display())]
struct NoPage(PathBuf);

/// Something is where the socket should be, and it isn't ALM's to remove.
#[cfg(unix)]
#[derive(Debug, thiserror::Error)]
#[error("{} is in use, or is no socket", .0.display())]
struct InTheWay(PathBuf);

/// Why there is no server. It reads as a sentence for the director, and its source has the details.
#[derive(Debug)]
pub struct StartError {
    says: String,
    source: Fatal,
}

impl StartError {
    fn new(config: &Config, source: Fatal) -> Self {
        let data = config.data_dir.display();
        let says = match Trouble::of(&*source) {
            Trouble::NoPage => {
                "Some of ALM's own files are missing. Install ALM again. Your films stay."
                    .to_owned()
            }
            Trouble::Damaged => format!(
                "The file with your films is damaged, and there is no backup that ALM can use. It left everything as it is: {data}. Keep a copy of that folder."
            ),
            Trouble::Busy => {
                format!("Another program is using ALM's files in {data}. Close it first.")
            }
            #[cfg(unix)]
            Trouble::NoSocket => {
                "Something else is in the place of ALM's socket, so ALM left it alone.".to_owned()
            }
            Trouble::Full => "The disk is full. Free some space first.".to_owned(),
            Trouble::Closed => format!(
                "ALM can't write to its own folder, {data}. Check that it is yours and not locked."
            ),
            Trouble::Other => format!("ALM could not open its files in {data}."),
        };
        Self { says, source }
    }
}

impl fmt::Display for StartError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.says)
    }
}

impl Error for StartError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        Some(&*self.source)
    }
}

/// What a person can do something about.
enum Trouble {
    NoPage,
    Damaged,
    Busy,
    #[cfg(unix)]
    NoSocket,
    Full,
    Closed,
    Other,
}

impl Trouble {
    /// Looks through what went wrong, and why, and why that.
    fn of(error: &(dyn Error + 'static)) -> Self {
        std::iter::successors(Some(error), |&error| error.source())
            .find_map(Self::in_one)
            .unwrap_or(Self::Other)
    }

    fn in_one(error: &(dyn Error + 'static)) -> Option<Self> {
        if error.is::<NoPage>() {
            return Some(Self::NoPage);
        }
        if error.is::<recovery::NoWayBack>() {
            return Some(Self::Damaged);
        }
        if error.is::<recovery::Taken>() {
            return Some(Self::Busy);
        }
        #[cfg(unix)]
        if error.is::<InTheWay>() {
            return Some(Self::NoSocket);
        }
        if let Some(sqlx::Error::Database(error)) = error.downcast_ref() {
            return error.code().and_then(|code| Self::in_sqlite(&code));
        }
        let error = error.downcast_ref::<std::io::Error>()?;
        let is_full = error.kind() == std::io::ErrorKind::StorageFull;
        Some(if is_full { Self::Full } else { Self::Closed })
    }

    /// SQLite's codes have the kind of trouble in their lowest byte.
    fn in_sqlite(code: &str) -> Option<Self> {
        match code.parse::<u32>().ok()? & 0xff {
            5 | 6 => Some(Self::Busy),
            // Forbidden, read-only, a failed read or write, and a file that can't be opened.
            3 | 8 | 10 | 14 => Some(Self::Closed),
            11 | 26 => Some(Self::Damaged),
            13 => Some(Self::Full),
            _ => None,
        }
    }
}
