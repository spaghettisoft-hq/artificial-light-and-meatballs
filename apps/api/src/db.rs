//! The studio's database: one SQLite file, and how ALM's own types are stored in it.

use std::path::Path;
use std::time::Duration;

use sqlx::encode::IsNull;
use sqlx::error::BoxDynError;
use sqlx::sqlite::{
    SqliteArgumentsBuffer, SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions,
    SqliteSynchronous, SqliteTypeInfo, SqliteValueRef,
};
use sqlx::{Decode, Encode, Sqlite, SqlitePool, Transaction, Type};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::Fatal;

/// Its name in the data folder. SQLite keeps two more files beside it while it is open.
const FILE: &str = "studio.db";

/// The most that read at once. No reader waits for a writer or the other way around.
const READERS: u32 = 4;

/// How long to wait for a writer in another process, such as `alm-api grant`.
const PATIENCE: Duration = Duration::from_secs(5);

/// The open database.
///
/// Everything that writes goes through `writer`, which has one connection. So there is one writer at a
/// time, and a transaction on it sees everything that was committed before it.
#[derive(Debug, Clone)]
pub struct Db {
    pub writer: SqlitePool,
    /// It refuses to write. A transaction on it sees one moment, whatever is written meanwhile.
    pub reader: SqlitePool,
}

impl Db {
    /// Opens the database in this folder, and makes both if they aren't there.
    pub async fn open(folder: &Path) -> Result<Self, Fatal> {
        std::fs::create_dir_all(folder)?;
        // A commit is on the disk before anybody hears of it. A Mac needs `fullfsync` for that.
        let options = SqliteConnectOptions::new()
            .filename(folder.join(FILE))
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
        let reader = pool()
            .max_connections(READERS)
            .connect_with(options.pragma("query_only", "ON"))
            .await?;
        Ok(Self { writer, reader })
    }

    /// The one way to write. It takes the write lock right away. A transaction that
    /// reads first and writes later could find that another process was faster, and fail.
    pub(crate) async fn begin(&self) -> Result<Transaction<'static, Sqlite>, sqlx::Error> {
        self.writer.begin_with("begin immediate").await
    }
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
    use sqlx::Row;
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
