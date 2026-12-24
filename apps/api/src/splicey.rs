//! What belongs to one turn of Splicey's: the pictures he may use in it, and what it changed.

use std::collections::BTreeSet;

use alm_core::Author;
use sqlx::PgConnection;
use sqlx::types::Json;
use uuid::Uuid;

use crate::error::ApiError;

/// A turn that is going on.
#[derive(Debug, Default)]
pub(crate) struct Turn {
    pub(crate) job: Uuid,
    /// What the director pasted in this turn, and in the earlier ones that are still in the conversation.
    pub(crate) pictures: BTreeSet<Uuid>,
}

/// The turn that a request is part of, by the lease it came with. Any other job has none. A turn that is
/// over or was stopped changes nothing any more, and neither does a worker that lost its job.
pub(crate) async fn turn_of(
    db: &mut PgConnection,
    lease: Option<Uuid>,
) -> Result<Option<Turn>, ApiError> {
    let Some(lease) = lease else { return Ok(None) };
    let found: Option<(Uuid, bool, bool)> = sqlx::query_as(
        "select job_id,
             coalesce(data ->> 'type' = 'crew' and data #>> '{input,context,ask}' = 'splicey', false),
             data ->> 'status' = 'running' and expires_at > clock_timestamp()
         from job_leases join entities on id = job_id where lease = $1",
    )
    .bind(lease)
    .fetch_optional(&mut *db)
    .await?;
    let (job, is_splicey, is_going) = found.ok_or(ApiError::LeaseLost)?;
    if !is_splicey {
        return Ok(None);
    }
    if !is_going {
        return Err(ApiError::LeaseLost);
    }
    let pictures: Vec<String> = sqlx::query_scalar(
        "with turns as (
             select id, data from entities
             where kind = 'job' and data ->> 'type' = 'crew'
                 and data #>> '{input,context,ask}' = 'splicey'
                 and data #>> '{input,context,step}' is distinct from 'open' and id <= $1
             order by id desc limit 21)
         select jsonb_array_elements_text(data #> '{input,context,pictures}') from turns
         where jsonb_typeof(data #> '{input,context,pictures}') = 'array'",
    )
    .bind(job)
    .fetch_all(db)
    .await?;
    let pictures = pictures.iter().filter_map(|id| id.parse().ok()).collect();
    Ok(Some(Turn { job, pictures }))
}

/// The changes of a turn and those that the page made for it, newest first, and who made each.
pub(crate) async fn changes_of(
    db: &mut PgConnection,
    turn: Uuid,
    by_page: &BTreeSet<Uuid>,
) -> Result<Vec<(i64, Author)>, ApiError> {
    let made: Vec<(i64, Uuid, Json<Author>)> = sqlx::query_as(
        "select seq, id, author from changes where turn = $1 or id = any($2) order by seq desc",
    )
    .bind(turn)
    .bind(Vec::from_iter(by_page.iter().copied()))
    .fetch_all(db)
    .await?;
    let known: BTreeSet<Uuid> = made.iter().map(|(_, id, _)| *id).collect();
    if !by_page.is_subset(&known) {
        return Err(ApiError::NotFound);
    }
    let made = made.into_iter().map(|(seq, _, author)| (seq, author.0));
    Ok(made.collect())
}
