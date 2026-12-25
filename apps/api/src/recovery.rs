//! What happens before the server opens its database, and coming back from a backup when the file is damaged.
//!
//! 1. The damaged file moves into `quarantine/`, and nothing ever changes or deletes it there.
//! 2. The furthest whole backup becomes the new database, beside its place. Changes after it that can still be
//!    read in a copy of the damaged file are added. Money is frozen, and the recovery is written down in it.
//! 3. Only then it takes its place, in one step. A crash before that starts this over.

mod salvage;

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use alm_protocol::{AcknowledgeRequest, Recovered, Recovery};
use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqliteConnection};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::access::ByHand;
use crate::backup::{self, Backup, Backups, stamp, sync, sync_folder, write_whole};
use crate::clock::Clock;
use crate::config::{Config, Fuse};
use crate::db::{At, BESIDE, Db, FILE, Id, PATIENCE, SUSPECT};
use crate::error::{ApiError, Body};
use crate::integrity::{self, Depth, Found, Place};
use crate::session::Session;
use crate::{App, Fatal, Shared, diagnostics, metered, spending};

const LOCK: &str = "studio.lock";
const QUARANTINE: &str = "quarantine";
/// The next database while it is made.
const NEXT: &str = "studio.db.next";
/// What a quarantine folder says about itself.
const ABOUT: &str = "recovery.json";
/// Beside it once the new database is in its place.
const DONE: &str = "done";

/// Held for as long as a server or `alm-api grant` uses a data folder, so that no two do. The system lets go
/// of it when the program ends, however it ends.
#[derive(Debug)]
pub(crate) struct Lock {
    file: fs::File,
}

impl Drop for Lock {
    /// Closing the file isn't enough at once. A program that is being started has a copy of it for a moment.
    fn drop(&mut self) {
        if let Err(error) = self.file.unlock() {
            let class = diagnostics::class(&error);
            tracing::warn!(%error, error_class = class, "the studio may stay locked for a moment");
        }
    }
}

impl Lock {
    /// Waits a little for the one before to go, as when the app is started again. `None` when it stays.
    pub(crate) async fn take(folder: &Path) -> Result<Option<Self>, Fatal> {
        let end = tokio::time::Instant::now() + PATIENCE;
        loop {
            if let Some(lock) = Self::try_take(folder)? {
                return Ok(Some(lock));
            }
            if tokio::time::Instant::now() >= end {
                return Ok(None);
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }

    pub(crate) fn try_take(folder: &Path) -> io::Result<Option<Self>> {
        fs::create_dir_all(folder)?;
        let mut options = fs::File::options();
        // It never holds anything, so there is nothing to cut off either.
        let options = options.create(true).truncate(false).write(true);
        let file = options.open(folder.join(LOCK))?;
        match file.try_lock() {
            Ok(()) => Ok(Some(Self { file })),
            Err(fs::TryLockError::WouldBlock) => Ok(None),
            Err(fs::TryLockError::Error(error)) => Err(error),
        }
    }
}

/// Another program has the data folder.
#[derive(Debug, thiserror::Error)]
#[error("ALM is running already with this data folder")]
pub(crate) struct Taken;

/// The database can't be used, and no backup can take its place.
#[derive(Debug, thiserror::Error)]
#[error(
    "the database in {} can't be used ({why}), and there is no whole backup to come back from in {}. Nothing \
     was changed",
    .folder.display(),
    .backups.display()
)]
pub(crate) struct NoWayBack {
    folder: PathBuf,
    why: String,
    backups: PathBuf,
}

/// What the database in a data folder is, before anybody opens it.
#[derive(Debug)]
pub(crate) enum Looked {
    /// It is whole, and no backup of it is further.
    Ready(Place),
    /// There is none, and nothing says that there ever was.
    New,
    /// It can't be used as it is, and this is why. Only the server may do something about it.
    Lost(String),
}

/// Looks the database over and changes nothing. Hold the [`Lock`].
pub(crate) async fn look_over(folder: &Path, backups: &Backups) -> Result<Looked, Fatal> {
    let file = folder.join(FILE);
    let depth = if folder.join(SUSPECT).try_exists()? {
        Depth::Full
    } else {
        Depth::Quick
    };
    let found = if file.try_exists()? {
        integrity::check(&file, depth).await?
    } else {
        Found::Empty
    };
    let place = match found {
        Found::Damaged(why) => return Ok(Looked::Lost(why)),
        // An empty studio in the place of one that was backed up would look like everything is gone. So this
        // asks for anything at all, also for what no longer counts.
        Found::Empty if backups.has_any()? => {
            return Ok(Looked::Lost("the database is gone".to_owned()));
        }
        Found::Empty => return Ok(Looked::New),
        Found::Whole(place) => place,
    };
    // When its own backup has changes that it doesn't, it lost them. A manifest that only says so is no reason
    // to replace a whole database.
    let further = backups.newest_whole_after(&place).await?;
    Ok(match further {
        Some(_) => Looked::Lost("the database is older than its own backup".to_owned()),
        None => Looked::Ready(place),
    })
}

/// Opens the database for the server, after looking it over. Hold the [`Lock`].
pub(crate) async fn open(config: &Config, clock: &Clock) -> Result<Db, Fatal> {
    let folder = &config.data_dir;
    let desk = Desk {
        config,
        clock,
        backups: Backups::new(folder, &config.revision, config.fuse.clone()),
    };
    match look_over(folder, &desk.backups).await? {
        Looked::Lost(why) => desk.recover(&why).await?,
        Looked::Ready(place) if place.schema < Db::schema() => {
            desk.backups.take(clock.now(), true).await?;
        }
        Looked::Ready(_) | Looked::New => {}
    }
    backup::remove(&folder.join(SUSPECT))?;
    let db = Db::open(folder).await?;
    // A crash can come right after the new database took its place. Its recovery is over all the same, and the
    // next one must not take it up again.
    for case in cases(&folder.join(QUARANTINE))? {
        if case.about.epoch <= db.epoch && !case.is_done() {
            case.finish()?;
        }
    }
    Ok(db)
}

/// Why a database was set aside, and what takes its place.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct About {
    /// The epoch that begins with this recovery. It is on the disk before anything moves, so that no other
    /// recovery gets the same.
    epoch: i64,
    #[serde(with = "time::serde::rfc3339")]
    at: OffsetDateTime,
    why: String,
}

/// A damaged database that was set aside.
struct Case {
    folder: PathBuf,
    about: About,
}

impl Case {
    fn is_done(&self) -> bool {
        self.folder.join(DONE).exists()
    }

    fn finish(&self) -> io::Result<()> {
        write_whole(&self.folder.join(DONE), b"")
    }
}

struct Desk<'a> {
    config: &'a Config,
    clock: &'a Clock,
    backups: Backups,
}

impl Desk<'_> {
    const fn fuse(&self) -> &Fuse {
        &self.config.fuse
    }

    async fn recover(&self, why: &str) -> Result<(), Fatal> {
        let folder = &self.config.data_dir;
        let Some(backup) = self.backups.newest_whole().await? else {
            return Err(NoWayBack {
                folder: folder.clone(),
                why: why.to_owned(),
                backups: self.backups.folder(),
            }
            .into());
        };
        let from = backup.name();
        tracing::error!(
            why,
            from,
            "the database can't be used, so ALM comes back from a backup"
        );
        let case = self.set_aside(why, &backup)?;
        let next = folder.join(NEXT);
        self.build(&next, &case, &backup).await?;
        self.fuse().burn()?;
        fs::rename(&next, folder.join(FILE))?;
        sync_folder(folder)?;
        self.fuse().burn()?;
        Ok(case.finish()?)
    }

    /// Moves the damaged files out of the way together. After a crash partway it goes on with the same case.
    fn set_aside(&self, why: &str, backup: &Backup) -> Result<Case, Fatal> {
        let folder = &self.config.data_dir;
        let cases = cases(&folder.join(QUARANTINE))?;
        let is_here = folder.join(FILE).try_exists()?;
        let last = cases.iter().max_by_key(|case| case.about.epoch);
        let unfinished = last.filter(|case| {
            // With both, the one here came after it. So did a backup that knows of it.
            let is_replaced = is_here && case.folder.join(FILE).exists();
            let is_known = backup.manifest.epoch >= case.about.epoch;
            !(case.is_done() || is_replaced || is_known)
        });
        let case = match unfinished {
            Some(case) => Case {
                folder: case.folder.clone(),
                about: case.about.clone(),
            },
            None => self.new_case(why, &cases)?,
        };
        self.fuse().burn()?;
        // The database goes first. Without its `-wal` file it would look whole, and be older than it was.
        for beside in [""].into_iter().chain(BESIDE) {
            let name = format!("{FILE}{beside}");
            let from = folder.join(&name);
            if from.try_exists()? {
                fs::rename(from, case.folder.join(&name))?;
                sync_folder(&case.folder)?;
                sync_folder(folder)?;
            }
            self.fuse().burn()?;
        }
        Ok(case)
    }

    fn new_case(&self, why: &str, cases: &[Case]) -> Result<Case, Fatal> {
        let known = cases.iter().map(|case| case.about.epoch);
        let backups = self.backups.list()?;
        let backups = backups.iter().map(|backup| backup.manifest.epoch);
        let epoch = known.chain(backups).max().unwrap_or_default() + 1;
        let now = self.clock.now();
        let quarantine = self.config.data_dir.join(QUARANTINE);
        fs::create_dir_all(&quarantine)?;
        let mut at = now;
        let folder = loop {
            let folder = quarantine.join(stamp(at));
            match fs::create_dir(&folder) {
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    at += Duration::microseconds(1);
                }
                made => break made.map(|()| folder)?,
            }
        };
        let why = why.to_owned();
        let about = About {
            epoch,
            at: now,
            why,
        };
        write_whole(&folder.join(ABOUT), &serde_json::to_vec_pretty(&about)?)?;
        for made in [&quarantine, &self.config.data_dir] {
            sync_folder(made)?;
        }
        Ok(Case { folder, about })
    }

    /// Makes the whole next database, so that it is never in its place without money frozen in it.
    async fn build(&self, next: &Path, case: &Case, backup: &Backup) -> Result<(), Fatal> {
        for beside in ["", "-journal"].into_iter().chain(BESIDE) {
            backup::remove(&with(next, beside))?;
        }
        fs::copy(&backup.file, next)?;
        sync(next)?;
        let copied = integrity::check(next, Depth::Full).await?;
        if !matches!(copied, Found::Whole(_)) {
            return Err(format!("the backup didn't copy: {copied:?}").into());
        }
        self.fuse().burn()?;
        let db = Db::open_file(next).await?;
        let built = self.fill(&db, case, backup).await;
        db.close().await;
        built?;
        if with(next, "-wal").try_exists()? {
            return Err("something still has the new database open".into());
        }
        backup::remove(&with(next, "-shm"))?;
        sync(next)?;
        Ok(())
    }

    async fn fill(&self, db: &Db, case: &Case, backup: &Backup) -> Result<(), Fatal> {
        let scratch = with(&self.config.data_dir.join(FILE), ".reading");
        let (damaged, epoch) = (case.folder.join(FILE), case.about.epoch);
        let salvaged = salvage::run(&damaged, &scratch, db, backup, epoch).await?;
        self.fuse().burn()?;
        // Nobody talks to this one.
        let session = Session::closed()?;
        let app = App::new(self.config.clone(), db.clone(), self.clock.clone(), session)?;
        spending::freeze(&app).await?;
        let mut tx = db.begin().await?;
        take_jobs_back(&mut tx).await?;
        metered::after_restore(&mut tx).await?;
        let folder = case.folder.file_name().unwrap_or_default();
        let quarantine = Path::new(QUARANTINE).join(folder);
        sqlx::query(
            "insert into recoveries (epoch, at, seq, backup, backup_at, salvaged, quarantine)
             select $1, $2, coalesce(max(seq), 0), $3, $4, $5, $6 from changes",
        )
        .bind(epoch)
        .bind(At(self.clock.now()))
        .bind(backup.name())
        .bind(At(backup.manifest.at))
        .bind(salvaged)
        .bind(quarantine.to_string_lossy())
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        tracing::warn!(salvaged, "ALM came back from a backup, and money is frozen");
        Ok(())
    }
}

/// Every lease is another one now, and is over. So a worker from before gets nothing in, and its job starts
/// again like that of any worker that went quiet.
async fn take_jobs_back(db: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    let running: Vec<Id> = sqlx::query_scalar(
        "select id from entities where kind = 'job' and data ->> 'status' = 'running'
         union select job_id from job_leases",
    )
    .fetch_all(&mut *db)
    .await?;
    for job in running {
        sqlx::query(
            "insert into job_leases (job_id, lease, worker, expires_at) values ($1, $2, '', $3)
             on conflict (job_id) do update set
                 lease = excluded.lease, worker = '', expires_at = excluded.expires_at",
        )
        .bind(job)
        .bind(Id(Uuid::now_v7()))
        .bind(At(OffsetDateTime::UNIX_EPOCH))
        .execute(&mut *db)
        .await?;
    }
    Ok(())
}

fn cases(quarantine: &Path) -> io::Result<Vec<Case>> {
    let entries = match fs::read_dir(quarantine) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    let mut cases = Vec::new();
    for entry in entries {
        let folder = entry?.path();
        let about = fs::read(folder.join(ABOUT)).ok();
        // Without one nothing had moved yet.
        if let Some(about) = about.and_then(|text| serde_json::from_slice(&text).ok()) {
            cases.push(Case { folder, about });
        }
    }
    Ok(cases)
}

/// The same path with something at its end.
fn with(path: &Path, more: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(more);
    name.into()
}

#[derive(FromRow)]
struct Row {
    epoch: i64,
    #[sqlx(try_from = "At")]
    at: OffsetDateTime,
    backup: String,
    #[sqlx(try_from = "At")]
    backup_at: OffsetDateTime,
    salvaged: i64,
    quarantine: String,
}

/// The last recovery, for as long as the director hasn't acknowledged it.
pub(crate) async fn pending(
    app: &App,
    db: &mut SqliteConnection,
) -> Result<Option<Recovery>, sqlx::Error> {
    let row: Option<Row> = sqlx::query_as(
        "select epoch, at, backup, backup_at, salvaged, quarantine from recoveries
         where acknowledged_at is null order by epoch desc limit 1",
    )
    .fetch_optional(db)
    .await?;
    Ok(row.map(|row| {
        let folder = app.config.data_dir.join(row.quarantine);
        Recovery {
            epoch: row.epoch,
            at: row.at,
            backup: row.backup,
            backup_at: row.backup_at,
            salvaged: row.salvaged,
            quarantine: folder.to_string_lossy().into_owned(),
        }
    }))
}

/// Refuses whatever would let money go, until the director has seen that the studio may not know of
/// everything that was bought.
pub(crate) async fn check_thawed(db: &mut SqliteConnection) -> Result<(), ApiError> {
    let is_frozen: bool = sqlx::query_scalar(
        "select exists (select 1 from recoveries where acknowledged_at is null)",
    )
    .fetch_one(db)
    .await?;
    if is_frozen {
        return Err(alm_core::Refusal::new(
            "recovered",
            "ALM came back from a backup and may not know of everything that was bought since. The director \
             has to acknowledge that in ALM first.",
        )
        .into());
    }
    Ok(())
}

/// `GET /api/recovery`
pub(crate) async fn read(_: ByHand, State(app): Shared) -> Result<Json<Recovered>, ApiError> {
    let mut db = app.db.reader.acquire().await?;
    Ok(Json(Recovered {
        epoch: app.db.epoch,
        recovery: pending(&app, &mut db).await?,
    }))
}

/// `POST /api/recovery/acknowledge`. Money may be approved again. What was unclear stays unclear.
pub(crate) async fn acknowledge(
    _: ByHand,
    State(app): Shared,
    Body(request): Body<AcknowledgeRequest>,
) -> Result<Json<Recovered>, ApiError> {
    let mut tx = app.db.begin().await?;
    sqlx::query(
        "update recoveries set acknowledged_at = $2
         where acknowledged_at is null and epoch <= $1",
    )
    .bind(request.epoch)
    .bind(At(app.clock.now()))
    .execute(&mut *tx)
    .await?;
    let recovery = pending(&app, &mut tx).await?;
    tx.commit().await?;
    // Every other page reads it again.
    app.settings_changed.send_replace(());
    Ok(Json(Recovered {
        epoch: app.db.epoch,
        recovery,
    }))
}
