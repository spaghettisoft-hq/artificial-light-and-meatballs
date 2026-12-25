//! Reads on in a damaged database from where a backup ends.
//!
//! It works on a copy, change by change in the order they happened. The first one that is missing, that can't
//! be read whole or that doesn't fit onto the one before is the end. A change says how many revisions it wrote,
//! and it counts only with all of them. With fewer, its id would be known and its words gone, so a device that
//! sends it again would hear that it is there already.
//!
//! SQLite notices a page that is gone, but not always one that is half gone: what was in it then reads as
//! zeros, or a search finds nothing there. So nothing here goes through an index. Revisions are only ever
//! added, so their rows are numbered without a gap, in the order of the changes that wrote them. Each is
//! asked for by its number, and one that is missing shows.

use std::fs;
use std::path::Path;

use alm_core::data::library::Sha256Hex;
use alm_core::data::{Data, Kind};
use alm_core::{Author, Fields};
use serde_json::Value;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::types::Json;
use sqlx::{ConnectOptions, Connection, FromRow, SqliteConnection};

use super::with;
use crate::Fatal;
use crate::backup::{self, Backup};
use crate::db::{At, BESIDE, Db, Id};
use crate::{integrity, metered};

/// SQLite refused a value, such as an id that is there already.
const CONSTRAINT: i32 = 19;

/// Adds what can be read to `into`, and says how many changes that were. `epoch` begins with this recovery.
pub(super) async fn run(
    damaged: &Path,
    scratch: &Path,
    into: &Db,
    backup: &Backup,
    epoch: i64,
) -> Result<i64, Fatal> {
    let files = [""].into_iter().chain(BESIDE);
    for beside in files.clone() {
        backup::remove(&with(scratch, beside))?;
    }
    if !damaged.try_exists()? {
        return Ok(0);
    }
    // SQLite makes the `-shm` file again from the `-wal` file.
    for beside in ["", "-wal"] {
        let from = with(damaged, beside);
        if from.try_exists()? {
            fs::copy(from, with(scratch, beside))?;
        }
    }
    // This also has SQLite read a file that is shorter than it says, which it refuses otherwise.
    let options = SqliteConnectOptions::new()
        .filename(scratch)
        .pragma("writable_schema", "ON");
    let salvaged = match options.connect().await {
        Ok(mut from) => {
            let done = read_on(&mut from, into, backup, epoch).await;
            // It may be too damaged even for this.
            drop(from.close().await);
            done?
        }
        Err(_unreadable) => 0,
    };
    for beside in files {
        backup::remove(&with(scratch, beside))?;
    }
    Ok(salvaged)
}

async fn read_on(
    from: &mut SqliteConnection,
    into: &Db,
    backup: &Backup,
    epoch: i64,
) -> Result<i64, Fatal> {
    let last = backup.manifest.seq;
    if !is_same_history(from, into, last).await? {
        return Ok(0);
    }
    let known: i64 = sqlx::query_scalar("select count(*) from revisions")
        .fetch_one(&into.reader)
        .await?;
    let mut row = known + 1;
    let mut seq = last;
    while let Ok(Some(change)) = read(from, seq + 1, row).await {
        let mut tx = into.begin().await?;
        if !add(&mut tx, &change).await? {
            tx.rollback().await?;
            break;
        }
        tx.commit().await?;
        seq += 1;
        row += i64::try_from(change.written.len())?;
    }
    add_recoveries(from, into, (seq, epoch)).await?;
    add_the_rest(from, into).await?;
    Ok(seq - last)
}

/// Whether the backup's last change is in the damaged file too. Otherwise the two are not about the same past.
async fn is_same_history(
    from: &mut SqliteConnection,
    into: &Db,
    seq: i64,
) -> Result<bool, sqlx::Error> {
    const ID: &str = "select id from changes where seq = $1";
    if seq == 0 {
        return Ok(true);
    }
    let ours: Option<String> = sqlx::query_scalar(ID)
        .bind(seq)
        .fetch_optional(&into.reader)
        .await?;
    let theirs: Result<Option<String>, _> =
        sqlx::query_scalar(ID).bind(seq).fetch_optional(from).await;
    Ok(theirs.is_ok_and(|theirs| theirs == ours))
}

#[derive(FromRow)]
struct Change {
    seq: i64,
    id: Id,
    label: String,
    author: Json<Author>,
    request: Option<Vec<u8>>,
    at: At,
    is_look: bool,
    turn: Option<Id>,
    wrote: Option<i64>,
    #[sqlx(skip)]
    written: Vec<Written>,
}

#[derive(FromRow)]
struct Written {
    id: Id,
    rev: i64,
    seq: i64,
    data: Json<Fields>,
    deleted: bool,
    #[sqlx(skip)]
    about: Option<About>,
}

/// What a revision doesn't say, because it never changes, or because it is no edit.
#[derive(FromRow)]
struct About {
    kind: String,
    project_id: Option<Id>,
    seen_at: Option<At>,
}

const ABOUT: &str = "select kind, project_id, seen_at from entities where id = $1";

/// One change with everything it wrote, which begins at this row. `None` when some of it is missing. Any error
/// here means that it can't be read, whatever it is.
async fn read(
    from: &mut SqliteConnection,
    seq: i64,
    mut row: i64,
) -> Result<Option<Change>, sqlx::Error> {
    let change: Option<Change> = sqlx::query_as(
        "select seq, id, label, author, request, at, is_look, turn, wrote from changes where seq = $1",
    )
    .bind(seq)
    .fetch_optional(&mut *from)
    .await?;
    let Some(mut change) = change else {
        return Ok(None);
    };
    loop {
        let next: Option<Written> = sqlx::query_as(
            "select entity_id as id, rev, seq, data, deleted from revisions where rowid = $1",
        )
        .bind(row)
        .fetch_optional(&mut *from)
        .await?;
        // The last change ends with the last row, and any other where the next one begins. A row that is gone
        // looks the same, and only the count tells them apart.
        let Some(mut one) = next.filter(|one| one.seq <= seq) else {
            break;
        };
        if one.seq != seq {
            return Ok(None);
        }
        // It is somewhere else in the file, so it may be gone when the revision isn't.
        let about = sqlx::query_as(ABOUT).bind(one.id);
        one.about = about.fetch_optional(&mut *from).await.unwrap_or_default();
        change.written.push(one);
        row += 1;
    }
    let is_whole = change.wrote == i64::try_from(change.written.len()).ok();
    Ok(is_whole.then_some(change))
}

/// Writes one change as it was. False when it can't be right.
async fn add(into: &mut SqliteConnection, change: &Change) -> Result<bool, sqlx::Error> {
    if change.label.contains('\0') {
        return Ok(false);
    }
    match write(into, change).await {
        Err(error) if integrity::code(&error) == Some(CONSTRAINT) => Ok(false),
        other => other,
    }
}

fn makes_sense(kind: &str, data: &Fields) -> bool {
    match Kind::try_from(kind.to_owned()) {
        Ok(kind) => Data::parse(kind, data.clone()).is_ok(),
        // A kind from a newer release is kept as it is.
        Err(_unknown) => {
            !kind.is_empty() && kind.chars().all(|letter| letter.is_ascii_alphabetic())
        }
    }
}

async fn write(into: &mut SqliteConnection, change: &Change) -> Result<bool, sqlx::Error> {
    sqlx::query(
        "insert into changes (seq, id, label, author, request, at, is_look, turn, wrote)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(change.seq)
    .bind(change.id)
    .bind(&change.label)
    .bind(&change.author)
    .bind(&change.request)
    .bind(change.at)
    .bind(change.is_look)
    .bind(change.turn)
    .bind(change.wrote)
    .execute(&mut *into)
    .await?;
    for one in &change.written {
        let known: Option<i64> = sqlx::query_scalar("select rev from entities where id = $1")
            .bind(one.id)
            .fetch_optional(&mut *into)
            .await?;
        if one.rev != known.unwrap_or_default() + 1 {
            return Ok(false);
        }
        let ours: Option<About> = sqlx::query_as(ABOUT)
            .bind(one.id)
            .fetch_optional(&mut *into)
            .await?;
        let Some(about) = ours.as_ref().or(one.about.as_ref()) else {
            return Ok(false);
        };
        if !makes_sense(&about.kind, &one.data) {
            return Ok(false);
        }
        // A look is no edit, so it leaves alone who edited it last. When it was isn't in the change.
        let seen_at = one.about.as_ref().and_then(|about| about.seen_at);
        let seen_at = change.is_look.then(|| seen_at.unwrap_or(change.at));
        sqlx::query(
            "insert into entities
                 (id, kind, project_id, rev, seq, data, deleted, updated_at, updated_by, seen_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             on conflict (id) do update set
                 rev = excluded.rev, seq = excluded.seq, data = excluded.data,
                 deleted = excluded.deleted,
                 updated_at = case when $11 then updated_at else excluded.updated_at end,
                 updated_by = case when $11 then updated_by else excluded.updated_by end,
                 seen_at = coalesce(excluded.seen_at, seen_at)",
        )
        .bind(one.id)
        .bind(&about.kind)
        .bind(about.project_id)
        .bind(one.rev)
        .bind(change.seq)
        .bind(&one.data)
        .bind(one.deleted)
        .bind(change.at)
        .bind(&change.author)
        .bind(seen_at)
        .bind(change.is_look)
        .execute(&mut *into)
        .await?;
        sqlx::query(
            "insert into revisions (entity_id, rev, seq, data, deleted) values ($1, $2, $3, $4, $5)",
        )
        .bind(one.id)
        .bind(one.rev)
        .bind(change.seq)
        .bind(&one.data)
        .bind(one.deleted)
        .execute(&mut *into)
        .await?;
    }
    Ok(true)
}

/// Earlier recoveries that the backup is from before. A device that was away for all of them asks where the
/// first one left off.
async fn add_recoveries(
    from: &mut SqliteConnection,
    into: &Db,
    (seq, next): (i64, i64),
) -> Result<(), sqlx::Error> {
    type Row = (i64, i64, i64, String, i64, i64, String, Option<i64>);
    let earlier: Vec<Row> = sqlx::query_as(
        "select epoch, at, seq, backup, backup_at, salvaged, quarantine, acknowledged_at
         from recoveries where seq <= $1 order by epoch",
    )
    .bind(seq)
    .fetch_all(from)
    .await
    .unwrap_or_default();
    for (epoch, at, seq, backup, backup_at, salvaged, quarantine, acknowledged_at) in earlier {
        if !(1..next).contains(&epoch) || backup.contains('\0') || quarantine.contains('\0') {
            continue;
        }
        sqlx::query(
            "insert into recoveries
                 (epoch, at, seq, backup, backup_at, salvaged, quarantine, acknowledged_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict do nothing",
        )
        .bind(epoch)
        .bind(at)
        .bind(seq)
        .bind(backup)
        .bind(backup_at)
        .bind(salvaged)
        .bind(quarantine)
        .bind(acknowledged_at)
        .execute(&into.writer)
        .await?;
    }
    Ok(())
}

/// What is beside the history: which files are stored, what was said into a microphone, what the metered
/// providers were asked for and the settings. Each
/// stands by itself, so whatever can be read is taken. Whether a file is a photo of somebody only gets
/// stricter.
async fn add_the_rest(from: &mut SqliteConnection, into: &Db) -> Result<(), sqlx::Error> {
    let mut tx = into.begin().await?;
    let blobs: Vec<(String, i64, String, i64, bool)> =
        sqlx::query_as("select sha256, bytes, mime, stored_at, is_photo from blobs")
            .fetch_all(&mut *from)
            .await
            .unwrap_or_default();
    for (sha256, bytes, mime, stored_at, is_photo) in blobs {
        if Sha256Hex::try_from(sha256.clone()).is_err() || mime.contains('\0') {
            continue;
        }
        sqlx::query(
            "insert into blobs (sha256, bytes, mime, stored_at, is_photo) values ($1, $2, $3, $4, $5)
             on conflict (sha256) do update set is_photo = max(is_photo, excluded.is_photo)",
        )
        .bind(sha256)
        .bind(bytes)
        .bind(mime)
        .bind(stored_at)
        .bind(is_photo)
        .execute(&mut *tx)
        .await?;
    }
    let memos: Vec<(Id, i64, i64)> = sqlx::query_as("select id, bytes, started_at from memos")
        .fetch_all(&mut *from)
        .await
        .unwrap_or_default();
    for (id, bytes, started_at) in memos {
        sqlx::query(
            "insert into memos (id, bytes, started_at) values ($1, $2, $3)
             on conflict (id) do update set bytes = max(bytes, excluded.bytes)",
        )
        .bind(id)
        .bind(bytes)
        .bind(started_at)
        .execute(&mut *tx)
        .await?;
    }
    metered::salvage(&mut *from, &mut tx).await?;
    let settings: Option<(Json<Value>, Option<Json<Value>>)> =
        sqlx::query_as("select chosen, worker from settings")
            .fetch_optional(from)
            .await
            .unwrap_or_default();
    if let Some((chosen, worker)) = settings {
        sqlx::query(
            "insert into settings (chosen, worker) values ($1, $2)
             on conflict (only_one) do update set
                 chosen = excluded.chosen, worker = excluded.worker",
        )
        .bind(chosen)
        .bind(worker)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}
