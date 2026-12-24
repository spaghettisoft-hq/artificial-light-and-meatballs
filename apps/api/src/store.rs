//! The one way anything is written: a [`Write`] records whole changes, and there is one at a time.

use std::collections::BTreeMap;

use alm_core::change::Snapshot;
use alm_core::data::Kind;
use alm_core::{Author, Fields};
use alm_protocol::{ChangeEvent, Entities, Entity};
use serde_json::Value;
use sqlx::types::Json;
use sqlx::{FromRow, Sqlite, SqliteConnection, Transaction};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

use crate::App;
use crate::db::{At, Id};
use crate::looks::Looks;

/// Who is changing something, and what to call it.
#[derive(Debug)]
pub(crate) struct NewChange<'a> {
    pub(crate) id: Uuid,
    pub(crate) label: &'a str,
    pub(crate) author: &'a Author,
    /// A hash of the client's request. A change the server makes for itself has none.
    pub(crate) request: Option<Vec<u8>>,
    /// The turn of Splicey's that it belongs to.
    pub(crate) turn: Option<Uuid>,
}

impl<'a> NewChange<'a> {
    pub(crate) fn by_server(label: &'a str, author: &'a Author) -> Self {
        Self {
            id: Uuid::now_v7(),
            label,
            author,
            request: None,
            turn: None,
        }
    }
}

/// A transaction that holds the writer lock, so changes commit in `seq` order.
#[derive(Debug)]
pub(crate) struct Write<'a> {
    app: &'a App,
    pub(crate) tx: Transaction<'static, Sqlite>,
    queued_job: bool,
}

impl<'a> Write<'a> {
    pub(crate) async fn begin(app: &'a App) -> Result<Self, sqlx::Error> {
        Ok(Self {
            app,
            tx: app.db.begin().await?,
            queued_job: false,
        })
    }

    pub(crate) fn now(&self) -> OffsetDateTime {
        self.app.clock.now()
    }

    /// Stores one change and the revisions it makes.
    pub(crate) async fn record(
        &mut self,
        change: NewChange<'_>,
        snapshots: Vec<Snapshot>,
    ) -> Result<Entities, sqlx::Error> {
        let author = change.author;
        let (seq, at) = self.add(change, false, snapshots.len()).await?;
        let mut entities = Vec::with_capacity(snapshots.len());
        for snapshot in snapshots {
            self.queued_job |= snapshot.kind == Kind::Job
                && snapshot
                    .data
                    .get("status")
                    .is_some_and(|status| status == "queued");
            let seen_at = store(&mut self.tx, seq, at, author, &snapshot).await?;
            entities.push(
                EntityRow {
                    id: snapshot.id,
                    kind: snapshot.kind,
                    project_id: snapshot.project_id.map(Id),
                    rev: snapshot.rev,
                    data: snapshot.data,
                    deleted: snapshot.deleted,
                    updated_at: at,
                    updated_by: author.clone(),
                    seen_at: seen_at.map(At),
                }
                .into(),
            );
        }
        Ok(Entities { seq, entities })
    }

    /// Stores that the director saw these films. Each gets a revision, so that every device hears of it, but
    /// nobody edited it.
    pub(crate) async fn record_looks(
        &mut self,
        change: NewChange<'_>,
        looks: &Looks,
    ) -> Result<i64, sqlx::Error> {
        let (seq, _) = self.add(change, true, looks.len()).await?;
        for (film, at) in looks {
            sqlx::query("update entities set rev = rev + 1, seq = $2, seen_at = $3 where id = $1")
                .bind(Id(*film))
                .bind(seq)
                .bind(At(*at))
                .execute(&mut *self.tx)
                .await?;
            sqlx::query(
                "insert into revisions (entity_id, rev, seq, data, deleted)
                 select id, rev, seq, data, deleted from entities where id = $1",
            )
            .bind(Id(*film))
            .execute(&mut *self.tx)
            .await?;
        }
        Ok(seq)
    }

    /// `wrote` is how many revisions it is about to write.
    async fn add(
        &mut self,
        change: NewChange<'_>,
        is_look: bool,
        wrote: usize,
    ) -> Result<(i64, OffsetDateTime), sqlx::Error> {
        let at = self.now();
        let seq = sqlx::query_scalar(
            "insert into changes (seq, id, label, author, request, at, is_look, turn, wrote)
             select coalesce(max(seq), 0) + 1, $1, $2, $3, $4, $5, $6, $7, $8 from changes
             returning seq",
        )
        .bind(Id(change.id))
        .bind(change.label)
        .bind(Json(change.author))
        .bind(change.request)
        .bind(At(at))
        .bind(is_look)
        .bind(change.turn.map(Id))
        .bind(i64::try_from(wrote).map_err(|error| sqlx::Error::Encode(error.into()))?)
        .fetch_one(&mut *self.tx)
        .await?;
        Ok((seq, at))
    }

    /// Tells waiting workers to look again, even if no job changed.
    pub(crate) const fn wake_workers(&mut self) {
        self.queued_job = true;
    }

    pub(crate) async fn commit(self) -> Result<(), sqlx::Error> {
        self.tx.commit().await?;
        self.app.changed.notify_waiters();
        if self.queued_job {
            self.app.job_queued.notify_waiters();
        }
        Ok(())
    }
}

/// Says up to when the director has seen it, which an edit leaves alone.
async fn store(
    tx: &mut SqliteConnection,
    seq: i64,
    at: OffsetDateTime,
    author: &Author,
    snapshot: &Snapshot,
) -> Result<Option<OffsetDateTime>, sqlx::Error> {
    let seen_at: Option<At> = sqlx::query_scalar(
        "insert into entities
             (id, kind, project_id, rev, seq, data, deleted, updated_at, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         on conflict (id) do update set
             rev = excluded.rev, seq = excluded.seq, data = excluded.data,
             deleted = excluded.deleted, updated_at = excluded.updated_at,
             updated_by = excluded.updated_by
         returning seen_at",
    )
    .bind(Id(snapshot.id))
    .bind(snapshot.kind.name())
    .bind(snapshot.project_id.map(Id))
    .bind(snapshot.rev)
    .bind(seq)
    .bind(Json(&snapshot.data))
    .bind(snapshot.deleted)
    .bind(At(at))
    .bind(Json(author))
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "insert into revisions (entity_id, rev, seq, data, deleted) values ($1, $2, $3, $4, $5)",
    )
    .bind(Id(snapshot.id))
    .bind(snapshot.rev)
    .bind(seq)
    .bind(Json(&snapshot.data))
    .bind(snapshot.deleted)
    .execute(tx)
    .await?;
    Ok(seen_at.map(OffsetDateTime::from))
}

/// The one field of a film that is no edit. It has a column of its own, and is with the film's
/// fields only on the way out.
pub(crate) const SEEN_AT: &str = "seenAt";

/// An entity as a query returns it.
#[derive(Debug, FromRow)]
pub(crate) struct EntityRow {
    #[sqlx(try_from = "Id")]
    id: Uuid,
    #[sqlx(try_from = "String")]
    kind: Kind,
    project_id: Option<Id>,
    rev: i64,
    #[sqlx(json)]
    data: Fields,
    deleted: bool,
    #[sqlx(try_from = "At")]
    updated_at: OffsetDateTime,
    #[sqlx(json)]
    updated_by: Author,
    seen_at: Option<At>,
}

impl From<EntityRow> for Entity {
    fn from(mut row: EntityRow) -> Self {
        let seen_at = row.seen_at.and_then(|At(at)| at.format(&Rfc3339).ok());
        if let Some(at) = seen_at {
            row.data.insert(SEEN_AT.to_owned(), Value::String(at));
        }
        Self {
            id: row.id,
            kind: row.kind,
            project_id: row.project_id.map(Uuid::from),
            rev: row.rev,
            data: row.data,
            deleted: row.deleted,
            updated_at: row.updated_at,
            updated_by: row.updated_by,
        }
    }
}

/// What edits are checked against and stored as.
pub(crate) fn snapshot(mut entity: Entity) -> Snapshot {
    entity.data.remove(SEEN_AT);
    Snapshot {
        id: entity.id,
        kind: entity.kind,
        project_id: entity.project_id,
        rev: entity.rev,
        data: entity.data,
        deleted: entity.deleted,
    }
}

/// The latest revision of each entity that exists.
pub(crate) async fn load(
    db: &mut SqliteConnection,
    ids: &[Uuid],
) -> Result<BTreeMap<Uuid, Entity>, sqlx::Error> {
    let rows: Vec<EntityRow> = sqlx::query_as(
        "select * from entities
         where id in (select value from json_each($1)) and kind in (select value from json_each($2))",
    )
    .bind(Json(ids))
    .bind(Json(Kind::names()))
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(|row| (row.id, row.into())).collect())
}

pub(crate) async fn load_one(
    db: &mut SqliteConnection,
    id: Uuid,
) -> Result<Option<Entity>, sqlx::Error> {
    let row: Option<EntityRow> = sqlx::query_as(
        "select * from entities where id = $1 and kind in (select value from json_each($2))",
    )
    .bind(Id(id))
    .bind(Json(Kind::names()))
    .fetch_optional(db)
    .await?;
    Ok(row.map(Entity::from))
}

#[derive(Debug, FromRow)]
struct ChangeRow {
    seq: i64,
    #[sqlx(try_from = "Id")]
    id: Uuid,
    label: String,
    #[sqlx(json)]
    author: Author,
}

/// Changes after `seq`, oldest first, each with its entities as that change left them.
pub(crate) async fn changes_after(
    db: &mut SqliteConnection,
    seq: i64,
    limit: i64,
) -> Result<Vec<ChangeEvent>, sqlx::Error> {
    let changes: Vec<ChangeRow> = sqlx::query_as(
        "select seq, id, label, author from changes where seq > $1 order by seq limit $2",
    )
    .bind(seq)
    .bind(limit)
    .fetch_all(&mut *db)
    .await?;
    let mut events = Vec::with_capacity(changes.len());
    for change in changes {
        events.push(ChangeEvent {
            seq: change.seq,
            change_id: change.id,
            label: change.label,
            author: change.author,
            entities: revisions(&mut *db, change.seq, 0).await?,
        });
    }
    Ok(events)
}

/// The entities one change wrote, as it left them, or `back` revisions earlier. Each has the time
/// and the author of its last edit, which a look is not.
pub(crate) async fn revisions(
    db: &mut SqliteConnection,
    seq: i64,
    back: i64,
) -> Result<Vec<Entity>, sqlx::Error> {
    let rows: Vec<EntityRow> = sqlx::query_as(
        "select entities.id, kind, project_id, wanted.rev, wanted.data, wanted.deleted,
                edit.at as updated_at, edit.author as updated_by, seen_at
         from revisions as written
         join revisions as wanted
             on wanted.entity_id = written.entity_id and wanted.rev = written.rev - $2
         join entities on entities.id = written.entity_id
         join changes as edit on edit.seq = (
             select edited.seq from revisions as edited join changes using (seq)
             where edited.entity_id = wanted.entity_id and edited.rev <= wanted.rev
                 and not changes.is_look
             order by edited.rev desc limit 1)
         where written.seq = $1 and kind in (select value from json_each($3))
         order by entities.id",
    )
    .bind(seq)
    .bind(back)
    .bind(Json(Kind::names()))
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(Entity::from).collect())
}

/// How an entity was first written.
pub(crate) async fn first_revision(
    db: &mut SqliteConnection,
    id: Uuid,
) -> Result<Option<Fields>, sqlx::Error> {
    let first: Option<Json<Fields>> =
        sqlx::query_scalar("select data from revisions where entity_id = $1 and rev = 1")
            .bind(Id(id))
            .fetch_optional(db)
            .await?;
    Ok(first.map(|first| first.0))
}

pub(crate) async fn head(db: &mut SqliteConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("select coalesce(max(seq), 0) from changes")
        .fetch_one(db)
        .await
}
