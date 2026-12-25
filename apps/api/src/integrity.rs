//! Whether a database file is whole: what SQLite can say about it, and what ALM knows beyond that.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection, SqliteConnection};

use crate::db::{KnownDamage, PATIENCE};
use crate::metered;

const CORRUPT: i32 = 11;
const NOT_A_DATABASE: i32 = 26;

/// Whether the file itself is broken, by what SQLite says now or said before. A full disk, a missing right, a lock or a disk that
/// doesn't answer say nothing about that, and must never lead to a restore.
pub(crate) fn is_damage(error: &sqlx::Error) -> bool {
    let is_known = matches!(error, sqlx::Error::Configuration(why) if why.is::<KnownDamage>());
    is_known || matches!(code(error), Some(CORRUPT | NOT_A_DATABASE))
}

/// SQLite's own number for what went wrong, without the detail in its upper bits.
pub(crate) fn code(error: &sqlx::Error) -> Option<i32> {
    let code: i32 = error.as_database_error()?.code()?.parse().ok()?;
    Some(code & 0xff)
}

/// How far a database is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Place {
    pub(crate) epoch: i64,
    pub(crate) seq: i64,
    /// Changes to monthly caps and to the calls under them, which are no changes of the history.
    pub(crate) metered_seq: i64,
    /// Its newest migration.
    pub(crate) schema: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Found {
    Whole(Place),
    /// A database without a studio in it, as a file of no bytes is.
    Empty,
    /// It says what is wrong.
    Damaged(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Depth {
    /// Everything but whether each index agrees with its table.
    Quick,
    Full,
}

/// Ends work that takes long when the server stops.
#[derive(Debug, Clone, Default)]
pub(crate) struct Halt(Arc<AtomicBool>);

/// How many of SQLite's own steps pass between two looks. That is far less than a millisecond.
const STEPS: i32 = 1000;

impl Halt {
    pub(crate) fn call(&self) {
        self.0.store(true, Ordering::Relaxed);
    }

    pub(crate) fn is_called(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    /// From now on whatever this connection does ends with an error once it is called.
    pub(crate) async fn reach(&self, db: &mut SqliteConnection) -> Result<(), sqlx::Error> {
        let halt = self.clone();
        let mut db = db.lock_handle().await?;
        db.set_progress_handler(STEPS, move || !halt.is_called());
        Ok(())
    }
}

/// Reads through a database file without changing it. An error that says nothing about the file, such as a
/// missing right, is an error here.
pub(crate) async fn check(file: &Path, depth: Depth) -> Result<Found, sqlx::Error> {
    check_unless(file, depth, &Halt::default()).await
}

/// The same, until it is called off.
pub(crate) async fn check_unless(
    file: &Path,
    depth: Depth,
    halt: &Halt,
) -> Result<Found, sqlx::Error> {
    match look(file, depth, halt).await {
        Err(error) if is_damage(&error) => Ok(Found::Damaged(error.to_string())),
        other => other,
    }
}

async fn look(file: &Path, depth: Depth, halt: &Halt) -> Result<Found, sqlx::Error> {
    // Closing a connection that may write would put the `-wal` file into a database that may be damaged.
    let options = SqliteConnectOptions::new()
        .filename(file)
        .read_only(true)
        .busy_timeout(PATIENCE);
    let mut db = options.connect().await?;
    halt.reach(&mut db).await?;
    let found = look_in(&mut db, depth).await;
    db.close().await?;
    found
}

async fn look_in(db: &mut SqliteConnection, depth: Depth) -> Result<Found, sqlx::Error> {
    let sound = match depth {
        Depth::Quick => "pragma quick_check(1)",
        Depth::Full => "pragma integrity_check(1)",
    };
    let said: String = sqlx::query_scalar(sound).fetch_one(&mut *db).await?;
    if said != "ok" {
        return Ok(Found::Damaged(said));
    }
    if !has_table(db, "changes").await? {
        return Ok(Found::Empty);
    }
    let (count, first, seq): (i64, i64, i64) = sqlx::query_as(
        "select count(*), coalesce(min(seq), 1), coalesce(max(seq), 0) from changes",
    )
    .fetch_one(&mut *db)
    .await?;
    if (count, first) != (seq, 1) {
        return Ok(Found::Damaged(format!(
            "{count} changes are there, and the last is number {seq}"
        )));
    }
    let odd: Option<String> = sqlx::query_scalar(
        "select id from entities as now
         where not exists (
                 select 1 from revisions as last
                 where last.entity_id = now.id and last.rev = now.rev and last.seq = now.seq
                     and last.deleted = now.deleted and last.data = now.data)
             or exists (
                 select 1 from revisions as later
                 where later.entity_id = now.id and later.rev > now.rev)
         limit 1",
    )
    .fetch_optional(&mut *db)
    .await?;
    if let Some(id) = odd {
        return Ok(Found::Damaged(format!(
            "{id} isn't as its last change left it"
        )));
    }
    let schema = sqlx::query_scalar("select coalesce(max(version), 0) from _sqlx_migrations")
        .fetch_one(&mut *db)
        .await?;
    let epoch = if has_table(db, "recoveries").await? {
        sqlx::query_scalar("select coalesce(max(epoch), 0) from recoveries")
            .fetch_one(&mut *db)
            .await?
    } else {
        0
    };
    let metered_seq = if has_table(db, "metered_progress").await? {
        metered::progress(&mut *db).await?
    } else {
        0
    };
    Ok(Found::Whole(Place {
        epoch,
        seq,
        metered_seq,
        schema,
    }))
}

async fn has_table(db: &mut SqliteConnection, name: &str) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "select exists (select 1 from sqlite_master where type = 'table' and name = $1)",
    )
    .bind(name)
    .fetch_one(db)
    .await
}
