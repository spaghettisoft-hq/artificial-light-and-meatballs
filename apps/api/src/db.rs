//! The studio's database: one SQLite file, and how ALM's own types are stored in it.

use std::ffi::c_int;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use libsqlite3_sys::{SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, SQLITE_OK, sqlite3_db_config};
use sqlx::encode::IsNull;
use sqlx::error::BoxDynError;
use sqlx::pool::PoolConnection;
use sqlx::sqlite::{
    SqliteArgumentsBuffer, SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions,
    SqliteSynchronous, SqliteTypeInfo, SqliteValueRef,
};
use sqlx::{Connection, Decode, Encode, Sqlite, SqliteConnection, SqlitePool, Transaction, Type};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Fatal;
use crate::diagnostics;
use crate::integrity::is_damage;

/// Its name in the data folder. SQLite keeps two more files beside it while it is open.
pub(crate) const FILE: &str = "studio.db";
/// What SQLite adds to a database's name for those two.
pub(crate) const BESIDE: [&str; 2] = ["-wal", "-shm"];

/// SQLite found damage while ALM ran. The next start looks through all of the database, and not only at
/// what is quick to check.
pub(crate) const SUSPECT: &str = "studio.suspect";

/// The most that read at once. No reader waits for a writer or the other way around.
const READERS: u32 = 4;

/// How long to wait for another process that has the database, such as a server that is about to go.
pub(crate) const PATIENCE: Duration = Duration::from_secs(5);

/// The open database.
///
/// Everything that writes goes through `writer`, which has one connection. So there is one writer at a
/// time, and a transaction on it sees everything that was committed before it.
#[derive(Debug, Clone)]
pub struct Db {
    pub writer: SqlitePool,
    /// It refuses to write. A transaction on it sees one moment, whatever is written meanwhile.
    pub reader: SqlitePool,
    /// How often the studio came back from a backup. It only changes before the server starts.
    pub epoch: i64,
    pub damage: Arc<Damage>,
}

/// What SQLite said about the file while it was in use.
#[derive(Debug)]
pub struct Damage {
    is_found: AtomicBool,
    marker: PathBuf,
}

/// Why nothing is written any more.
#[derive(Debug, thiserror::Error)]
#[error("the database is damaged, so nothing is written to it")]
pub(crate) struct KnownDamage;

impl Db {
    /// Opens the database in this folder, and makes both if they aren't there. The server looks it over first,
    /// in [`crate::recovery`].
    pub async fn open(folder: &Path) -> Result<Self, Fatal> {
        std::fs::create_dir_all(folder)?;
        Self::open_file(&folder.join(FILE)).await
    }

    pub(crate) async fn open_file(file: &Path) -> Result<Self, Fatal> {
        // A commit is on the disk before anybody hears of it. A Mac needs `fullfsync` for that.
        let options = SqliteConnectOptions::new()
            .filename(file)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Full)
            .foreign_keys(true)
            .busy_timeout(PATIENCE)
            .pragma("fullfsync", "ON")
            .pragma("checkpoint_fullfsync", "ON");
        // A connection to a file never goes stale, so none is ever replaced.
        let pool = || {
            SqlitePoolOptions::new()
                .idle_timeout(None)
                .max_lifetime(None)
                // However it ends, also when nobody closes it. Only `close` allows it again.
                .after_connect(|db, _| Box::pin(set_checkpoint_on_close(db, false)))
        };
        let writer = pool()
            .max_connections(1)
            .connect_with(options.clone().create_if_missing(true))
            .await?;
        // An older release has to start on a newer database after a rollback, so migrations only add, and
        // ones this build does not know are fine.
        let mut migrator = sqlx::migrate!();
        migrator.set_ignore_missing(true);
        migrator.run(&writer).await?;
        let epoch = sqlx::query_scalar("select coalesce(max(epoch), 0) from recoveries")
            .fetch_one(&writer)
            .await?;
        let reader = pool()
            .max_connections(READERS)
            .connect_with(options.pragma("query_only", "ON"))
            .await?;
        let marker = file.with_file_name(SUSPECT);
        Ok(Self {
            writer,
            reader,
            epoch,
            damage: Arc::new(Damage {
                is_found: AtomicBool::new(false),
                marker,
            }),
        })
    }

    /// The newest migration of this build.
    pub(crate) fn schema() -> i64 {
        let migrator = sqlx::migrate!();
        migrator
            .iter()
            .map(|migration| migration.version)
            .max()
            .unwrap_or_default()
    }

    /// Whether SQLite found damage since the start. From then on nothing is written, so that the next start
    /// finds as much as possible of what is there.
    pub(crate) fn is_damaged(&self) -> bool {
        self.damage.is_found.load(Ordering::Relaxed)
    }

    /// Takes note when an error says that the file is damaged.
    pub(crate) fn note(&self, error: &sqlx::Error) {
        if is_damage(error) {
            self.note_damage();
        }
    }

    pub(crate) fn note_damage(&self) {
        if self.damage.is_found.swap(true, Ordering::Relaxed) {
            return;
        }
        tracing::error!(
            "the database is damaged, so ALM writes nothing more until it is restarted"
        );
        if let Err(error) = std::fs::write(&self.damage.marker, "") {
            let class = diagnostics::class(&error);
            tracing::error!(%error, error_class = class, "could not leave a note about the damage");
        }
    }

    /// Puts everything into the one file and lets go of it. Whoever is still reading or writing gets
    /// to finish first, so a caller sets a limit. Nothing is lost past it: the next start reads what
    /// is in the other two files.
    pub(crate) async fn close(&self) {
        self.reader.close().await;
        // The last one that can write. Whoever has it now finishes first.
        let last = self.writer.acquire().await;
        let last = last.map(PoolConnection::detach);
        self.writer.close().await;
        let tidied = match last {
            Ok(last) => self.tidy_up(last).await,
            Err(error) => Err(error),
        };
        if let Err(error) = tidied {
            self.note(&error);
            let class = diagnostics::class(&error);
            tracing::warn!(%error, error_class = class, "could not tidy up the database");
        }
    }

    /// Closes the last connection. Nothing is written to a damaged database, so there the other two files stay
    /// as they are.
    async fn tidy_up(&self, mut last: SqliteConnection) -> Result<(), sqlx::Error> {
        if self.is_damaged() {
            return last.close().await;
        }
        // It asks nobody to wait. Another process that has the lock keeps the other files going anyway.
        for pragma in ["pragma busy_timeout = 0", "pragma wal_checkpoint(truncate)"] {
            sqlx::query(pragma).execute(&mut last).await?;
        }
        set_checkpoint_on_close(&mut last, true).await?;
        last.close().await
    }

    /// The one way to write. It takes the write lock right away. A transaction that
    /// reads first and writes later could find that another process was faster, and fail.
    pub(crate) async fn begin(&self) -> Result<Transaction<'static, Sqlite>, sqlx::Error> {
        self.check_undamaged()?;
        let tx = self.writer.begin_with("begin immediate").await?;
        // Whoever wrote before may have found damage while this one waited for its turn.
        if let Err(error) = self.check_undamaged() {
            tx.rollback().await?;
            return Err(error);
        }
        Ok(tx)
    }

    fn check_undamaged(&self) -> Result<(), sqlx::Error> {
        if self.is_damaged() {
            return Err(sqlx::Error::Configuration(KnownDamage.into()));
        }
        Ok(())
    }
}

/// Whether SQLite puts the `-wal` file into the database when this connection closes and is the last. It does
/// that by itself, without a look at whether either is damaged, and `SQLx` has no call to stop it.
#[expect(
    unsafe_code,
    reason = "SQLite has this setting only in its C interface"
)]
pub(crate) async fn set_checkpoint_on_close(
    db: &mut SqliteConnection,
    is_on: bool,
) -> Result<(), sqlx::Error> {
    let is_off = c_int::from(!is_on);
    let mut now: c_int = -1;
    let mut db = db.lock_handle().await?;
    // SAFETY: the handle is open, and nobody else uses it while it is locked. This setting takes an `int` and
    // the address of another, which outlives the call.
    let code = unsafe {
        sqlite3_db_config(
            db.as_raw_handle().as_ptr(),
            SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE,
            is_off,
            &raw mut now,
        )
    };
    if (code, now) != (SQLITE_OK, is_off) {
        let why = format!("SQLite did not say what it does when it closes: {code}");
        return Err(sqlx::Error::Configuration(why.into()));
    }
    Ok(())
}

/// An id, stored as the 36 letters that JSON has too. So it can be compared with one inside JSON, and
/// `UUIDv7` ids sort by age.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Id(pub Uuid);

impl From<Id> for Uuid {
    fn from(id: Id) -> Self {
        id.0
    }
}

impl Type<Sqlite> for Id {
    fn type_info() -> SqliteTypeInfo {
        <str as Type<Sqlite>>::type_info()
    }

    fn compatible(ty: &SqliteTypeInfo) -> bool {
        <str as Type<Sqlite>>::compatible(ty)
    }
}

impl Encode<'_, Sqlite> for Id {
    fn encode_by_ref(&self, buf: &mut SqliteArgumentsBuffer) -> Result<IsNull, BoxDynError> {
        Encode::<Sqlite>::encode(self.0.to_string(), buf)
    }
}

impl<'r> Decode<'r, Sqlite> for Id {
    fn decode(value: SqliteValueRef<'r>) -> Result<Self, BoxDynError> {
        Ok(Self(<&str as Decode<Sqlite>>::decode(value)?.parse()?))
    }
}

/// Takes ids out of what a query returned.
pub(crate) fn uuids<T: FromIterator<Uuid>>(ids: Vec<Id>) -> T {
    ids.into_iter().map(Uuid::from).collect()
}

/// A time, stored as whole microseconds since 1970. What is finer is cut off.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct At(pub OffsetDateTime);

impl From<At> for OffsetDateTime {
    fn from(at: At) -> Self {
        at.0
    }
}

impl Type<Sqlite> for At {
    fn type_info() -> SqliteTypeInfo {
        <i64 as Type<Sqlite>>::type_info()
    }

    fn compatible(ty: &SqliteTypeInfo) -> bool {
        <i64 as Type<Sqlite>>::compatible(ty)
    }
}

impl Encode<'_, Sqlite> for At {
    fn encode_by_ref(&self, buf: &mut SqliteArgumentsBuffer) -> Result<IsNull, BoxDynError> {
        let micros = self.0.unix_timestamp_nanos().div_euclid(1000);
        Encode::<Sqlite>::encode(i64::try_from(micros)?, buf)
    }
}

impl<'r> Decode<'r, Sqlite> for At {
    fn decode(value: SqliteValueRef<'r>) -> Result<Self, BoxDynError> {
        let micros = <i64 as Decode<Sqlite>>::decode(value)?;
        let nanos = i128::from(micros) * 1000;
        Ok(Self(OffsetDateTime::from_unix_timestamp_nanos(nanos)?))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use sqlx::{ConnectOptions, Row};
    use time::Month;

    use super::*;

    async fn pragma(pool: &SqlitePool, name: &str) -> String {
        let sql = sqlx::AssertSqlSafe(format!("pragma {name}"));
        let row = sqlx::query(sql).fetch_one(pool).await.unwrap();
        let number = row.try_get::<i64, _>(0).map(|number| number.to_string());
        number.or_else(|_| row.try_get(0)).unwrap()
    }

    #[sqlx::test]
    async fn a_commit_is_on_the_disk_and_a_reader_never_writes() {
        let folder = tempfile::tempdir().unwrap();
        let db = Db::open(&folder.path().join("new")).await.unwrap();
        for pool in [&db.writer, &db.reader] {
            assert_eq!(pragma(pool, "journal_mode").await, "wal");
            assert_eq!(pragma(pool, "synchronous").await, "2");
            assert_eq!(pragma(pool, "foreign_keys").await, "1");
            assert_eq!(pragma(pool, "fullfsync").await, "1");
            assert_eq!(pragma(pool, "checkpoint_fullfsync").await, "1");
            assert_eq!(pragma(pool, "busy_timeout").await, "5000");
        }
        let write = "insert into settings default values";
        let refused = sqlx::query(write).execute(&db.reader).await.unwrap_err();
        assert!(refused.to_string().contains("readonly"), "{refused}");
        sqlx::query(write).execute(&db.writer).await.unwrap();
    }

    async fn count_one(db: &Db) {
        let mut tx = db.begin().await.unwrap();
        let bytes: i64 = sqlx::query_scalar("select bytes from memos")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        tokio::task::yield_now().await;
        sqlx::query("update memos set bytes = $1")
            .bind(bytes + 1)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }

    /// A transaction waits for the one before it, so it always sees what that one wrote.
    #[sqlx::test]
    async fn writers_take_turns_and_readers_do_not_wait() {
        let folder = tempfile::tempdir().unwrap();
        let (db, other) = (
            Db::open(folder.path()).await.unwrap(),
            Db::open(folder.path()).await.unwrap(),
        );
        sqlx::query("insert into memos (id, bytes, started_at) values ('one', 0, 0)")
            .execute(&db.writer)
            .await
            .unwrap();
        // `other` is what another process has.
        for _ in 0..25 {
            tokio::join!(count_one(&db), count_one(&other), count_one(&db));
        }
        let open = db.begin().await.unwrap();
        let bytes: i64 = sqlx::query_scalar("select bytes from memos")
            .fetch_one(&db.reader)
            .await
            .unwrap();
        assert_eq!(bytes, 75);
        drop(open);
    }

    /// It was let in before anybody knew, and its turn comes after.
    #[sqlx::test]
    async fn a_writer_that_waited_writes_nothing_once_there_is_damage() {
        let folder = tempfile::tempdir().unwrap();
        let db = Db::open(folder.path()).await.unwrap();
        let first = db.begin().await.unwrap();
        let mut second = std::pin::pin!(db.begin());
        let waits = tokio::time::timeout(Duration::from_millis(50), &mut second).await;
        assert!(waits.is_err(), "it didn't wait");
        db.note_damage();
        first.commit().await.unwrap();
        let error = second.await.unwrap_err();
        assert!(is_damage(&error), "{error}");
        // It let go of the lock, so somebody else can still have it.
        let other = db.writer.begin_with("begin immediate").await.unwrap();
        other.rollback().await.unwrap();
        assert!(is_damage(&db.begin().await.unwrap_err()));
    }

    /// What is in the `-wal` file goes into the database with a clean end, and stays where it is once there is
    /// damage.
    #[sqlx::test]
    async fn the_end_writes_nothing_to_a_damaged_database() {
        for is_damaged in [false, true] {
            let folder = tempfile::tempdir().unwrap();
            let db = Db::open(folder.path()).await.unwrap();
            let write = "insert into memos (id, bytes, started_at) values ('one', 0, 0)";
            sqlx::query(write).execute(&db.writer).await.unwrap();
            let read = || {
                let of = |name| std::fs::read(folder.path().join(name)).ok();
                (of("studio.db"), of("studio.db-wal"))
            };
            let before = read();
            if is_damaged {
                db.note_damage();
            }
            db.close().await;
            assert_eq!(read() == before, is_damaged);
            assert_eq!(read().1.is_some(), is_damaged);
        }
    }

    /// Not one byte of either file may change, or less can be read out of them later. Nobody can open this
    /// one any more, so no other connection can keep SQLite from writing at the end.
    #[sqlx::test]
    async fn a_database_that_nobody_can_open_stays_as_it_is_at_the_end() {
        use std::io::Write as _;

        for is_closed in [true, false] {
            let folder = tempfile::tempdir().unwrap();
            let file = folder.path().join(FILE);
            let db = Db::open(folder.path()).await.unwrap();
            // From here on the `-wal` file has only the memo, and so not the database's first page.
            let tidy = "pragma wal_checkpoint(truncate)";
            sqlx::query(tidy).execute(&db.writer).await.unwrap();
            let write = "insert into memos (id, bytes, started_at) values ('one', 0, 0)";
            sqlx::query(write).execute(&db.writer).await.unwrap();
            let mut disk = std::fs::File::options().write(true).open(&file).unwrap();
            disk.write_all(&[0xff; 100]).unwrap();
            drop(disk);

            let fresh = SqliteConnectOptions::new().filename(&file).read_only(true);
            let look = async {
                let mut fresh = fresh.connect().await?;
                let look = sqlx::query("select 1 from sqlite_master");
                look.execute(&mut fresh).await
            };
            let error = look.await.unwrap_err();
            assert!(is_damage(&error), "{error}");
            db.note(&error);

            let read = || {
                let of = |name| std::fs::read(folder.path().join(name)).unwrap();
                (of("studio.db"), of("studio.db-wal"))
            };
            let before = read();
            assert!(before.1.len() > 4096, "nothing waits in the `-wal` file");
            if is_closed {
                db.close().await;
            } else {
                // Its connections end on threads of their own.
                drop(db);
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            assert!(read() == before, "something was written");
        }
    }

    #[sqlx::test]
    async fn ids_and_times_come_back_as_they_were() {
        let folder = tempfile::tempdir().unwrap();
        let db = Db::open(folder.path()).await.unwrap();
        let id = Uuid::now_v7();
        for (year, nanos) in [(1816, 999_999_999), (2026, 123_456_789)] {
            let at = time::Date::from_calendar_date(year, Month::May, 5).unwrap();
            let at = at.with_hms_nano(1, 2, 3, nanos).unwrap().assume_utc();
            let back: (Id, At, String, Value) =
                sqlx::query_as("select $1, $2, typeof($2) || length($1), json_array($1)")
                    .bind(Id(id))
                    .bind(At(at))
                    .fetch_one(&db.reader)
                    .await
                    .unwrap();
            let whole = at.replace_nanosecond(nanos / 1000 * 1000).unwrap();
            assert_eq!(
                back,
                (Id(id), At(whole), "integer36".to_owned(), json!([id]))
            );
        }
    }

    /// Queries compare JSON as text. That works for as long as nothing turns on `preserve_order` in
    /// `serde_json`, which any crate in the build could.
    #[test]
    fn equal_json_is_equal_text() {
        let one: Value = serde_json::from_str(r#"{ "b": { "d": 1, "c": 2 }, "a": 3 }"#).unwrap();
        let text = serde_json::to_string(&one).unwrap();
        assert_eq!(text, r#"{"a":3,"b":{"c":2,"d":1}}"#);
    }
}
