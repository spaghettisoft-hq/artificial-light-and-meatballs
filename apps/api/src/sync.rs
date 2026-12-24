use alm_core::author::AuthorType;
use alm_core::data::Kind;
use alm_core::{Author, Fields, Refusal};
use alm_protocol::{Entity, HistoryEntry, Synced};
use axum::extract::{Path, Query, State};
use axum::{Extension, Json};
use serde::Deserialize;
use sqlx::types::Json as Jsonb;
use sqlx::{FromRow, SqliteConnection};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::db::{At, Id};
use crate::error::ApiError;
use crate::store::{self, EntityRow};
use crate::{App, Shared, access, recovery};

#[derive(Debug, Deserialize)]
pub(crate) struct SyncQuery {
    scope: Scope,
    project: Option<Uuid>,
    since: Option<i64>,
    /// Asks for everything as the first recovery after this epoch left it.
    base: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Scope {
    Studio,
    Project,
}

/// Everything in the studio. The part after `$1 = 0` keeps old notes and jobs out of a full sync,
/// while a partial one still says that a note or job just finished. A paid job that needs
/// the director is not old. Of the conversation with Splicey it has the 20 newest turns that are over,
/// and never one that only woke him.
const STUDIO: &str = "select * from entities
    where seq > $1 and kind in (select value from json_each($2))
      and ($1 > 0 or not deleted)
      and (project_id is null
           or kind in ('project', 'asset', 'approval')
           or (kind = 'job' and ($1 > 0 or data ->> 'status' in ('queued', 'running')
               or data ->> '$.paid.state' = 'unknown'
               or data -> '$.paid.stoppedProvider' = 'true'))
           or (kind = 'note' and ($1 > 0 or data ->> 'state' not in ('seen', 'superseded'))))
      and ($1 > 0 or id not in (
          select id from (
              select id, step, row_number() over (partition by step order by id desc) as place
              from (
                  select id, coalesce(data ->> '$.input.context.step', 'say') as step from entities
                  where kind = 'job' and data ->> 'type' = 'crew'
                      and data ->> '$.input.context.ask' = 'splicey'
                      and data ->> 'status' not in ('queued', 'running')))
          where step = 'open' or place > 20))
    order by seq, id";

const PROJECT: &str = "select * from entities
    where seq > $1 and kind in (select value from json_each($2)) and ($1 > 0 or not deleted)
      and (project_id = $3 or id = $3)
    order by seq, id";

/// What a client could have edited, at its last revision up to `$1`. It has deleted things too.
const BASE: &str =
    "select entities.id, kind, project_id, was.rev, was.data, was.deleted, updated_at,
        updated_by, null as seen_at
    from entities join revisions as was on was.entity_id = entities.id
        and was.rev = (select max(rev) from revisions where entity_id = entities.id and seq <= $1)
    where kind in (select value from json_each($2)) and kind not in ('job', 'approval')
        and case when $3 is null
            then project_id is null or kind in ('project', 'asset', 'note')
            else project_id = $3 or entities.id = $3 end
    order by entities.id";

/// Where the history that a client of this epoch knows ends. Without a recovery since, that is now.
async fn fork(db: &mut SqliteConnection, epoch: i64) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "select coalesce(
             (select seq from recoveries where epoch > $1 order by epoch limit 1),
             (select max(seq) from changes), 0)",
    )
    .bind(epoch)
    .fetch_one(db)
    .await
}

/// `GET /api/sync`
pub(crate) async fn sync(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Query(query): Query<SyncQuery>,
) -> Result<Json<Synced>, ApiError> {
    let since = query.since.unwrap_or(0).max(0);
    // One snapshot, so `seq` and the entities always describe the same moment.
    let mut db = app.db.reader.begin().await?;
    let seq = match query.base {
        Some(epoch) => fork(&mut db, epoch).await?,
        None => store::head(&mut db).await?,
    };
    if let Some(pause) = &app.config.sync_pause {
        pause.wait().await;
        pause.wait().await;
    }
    let rows: Vec<EntityRow> = match (query.scope, query.project) {
        (Scope::Project, None) => {
            return Err(Refusal::invalid("Say which project to sync.").into());
        }
        (scope, project) if query.base.is_some() => {
            let project = project.filter(|_| matches!(scope, Scope::Project));
            sqlx::query_as(BASE)
                .bind(seq)
                .bind(Jsonb(Kind::names()))
                .bind(project.map(Id))
                .fetch_all(&mut *db)
                .await?
        }
        (Scope::Studio, _) => {
            sqlx::query_as(STUDIO)
                .bind(since)
                .bind(Jsonb(Kind::names()))
                .fetch_all(&mut *db)
                .await?
        }
        (Scope::Project, Some(project)) => {
            sqlx::query_as(PROJECT)
                .bind(since)
                .bind(Jsonb(Kind::names()))
                .bind(Id(project))
                .fetch_all(&mut *db)
                .await?
        }
    };
    // It says where a folder is, which is nobody's business but the director's.
    let recovery = match author.r#type {
        AuthorType::Owner => recovery::pending(&app, &mut db).await?,
        AuthorType::Guest | AuthorType::Agent | AuthorType::System => None,
    };
    Ok(Json(Synced {
        seq,
        epoch: app.db.epoch,
        recovery,
        entities: rows
            .into_iter()
            .map(Entity::from)
            .filter(|entity| access::may_read(&author, entity))
            .collect(),
    }))
}

#[derive(Debug, FromRow)]
struct HistoryRow {
    seq: i64,
    #[sqlx(try_from = "Id")]
    change_id: Uuid,
    label: String,
    #[sqlx(json)]
    author: Author,
    #[sqlx(try_from = "At")]
    at: OffsetDateTime,
    #[sqlx(json(nullable))]
    before: Option<Fields>,
    #[sqlx(json(nullable))]
    after: Option<Fields>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct HistoryQuery {
    /// Leaves out what came after this `seq`.
    until: Option<i64>,
}

/// `GET /api/entities/{id}/history`
pub(crate) async fn history(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<Uuid>,
    Query(query): Query<HistoryQuery>,
) -> Result<Json<Vec<HistoryEntry>>, ApiError> {
    let entity = store::load_one(&mut *app.db.reader.acquire().await?, id).await?;
    access::check_read(&author, &entity)?;
    Ok(Json(history_of(&app, id, query.until, 500).await?))
}

/// The newest `limit` changes to one entity. That the director saw it is none.
pub(crate) async fn history_of(
    app: &App,
    id: Uuid,
    until: Option<i64>,
    limit: i64,
) -> Result<Vec<HistoryEntry>, ApiError> {
    let rows: Vec<HistoryRow> = sqlx::query_as(
        "select changes.seq, changes.id as change_id, label, author, at,
                case when not earlier.deleted then earlier.data end as before,
                case when not written.deleted then written.data end as after
         from revisions as written
         join changes using (seq)
         left join revisions as earlier
             on earlier.entity_id = written.entity_id and earlier.rev = written.rev - 1
         where written.entity_id = $1 and written.seq <= $2 and not is_look
         order by written.rev desc
         limit $3",
    )
    .bind(Id(id))
    .bind(until.unwrap_or(i64::MAX))
    .bind(limit)
    .fetch_all(&app.db.reader)
    .await?;
    if rows.is_empty() && until.is_none() {
        return Err(ApiError::NotFound);
    }
    let entries = rows.into_iter().map(|row| HistoryEntry {
        seq: row.seq,
        change_id: row.change_id,
        label: row.label,
        author: row.author,
        at: row.at,
        before: row.before,
        after: row.after,
    });
    Ok(entries.collect())
}
