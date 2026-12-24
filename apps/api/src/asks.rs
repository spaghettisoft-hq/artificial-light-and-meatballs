//! Splicey asks the director's page to do what only the director can. The page presses it as the director, so no agent ever gets
//! that right. It takes a question before it does anything, so what was too late was never done.

use std::time::Duration;

use alm_core::job::SpliceyInput;
use alm_core::{Fields, Refusal};
use alm_protocol::{AnswerRequest, Answered, AskEvent, AskRequest, TakeRequest};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use sqlx::types::Json as Jsonb;
use sqlx::{FromRow, PgConnection, PgPool};
use tokio::time::Instant;
use uuid::Uuid;

use crate::access::ByHand;
use crate::error::{ApiError, Body};
use crate::{App, Shared, jobs, splicey};

/// How long the page has to take it, and then to do it, in seconds.
const TO_TAKE: f64 = 8.0;
const TO_ANSWER: f64 = 60.0;
/// The worker gives up a moment later than the page, so the two never disagree.
const GRACE: f64 = 1.0;
/// The most a question or an answer may be, as JSON.
const MOST_BYTES: usize = 64 * 1024;

/// `POST /api/worker/jobs/{id}/ask`
///
/// Waits for the answer as long as a claim waits for a job, and 204 means "not yet". The same id again goes on
/// waiting.
pub(crate) async fn ask(
    State(app): Shared,
    Path(job): Path<Uuid>,
    Body(request): Body<AskRequest>,
) -> Result<Response, ApiError> {
    let mut asked = app.asked.subscribe();
    if put(&app, job, &request).await? {
        app.asked.send_replace(());
    }
    let end = Instant::now() + app.config.claim_wait;
    loop {
        asked.mark_unchanged();
        let state = Asked::load(&app.pool, &request).await?;
        if let Some(answer) = state.answer {
            return Ok(Json(Answered { answer: answer.0 }).into_response());
        }
        if !state.is_going {
            return Err(ApiError::LeaseLost);
        }
        if state.left <= 0.0 {
            let code = if state.is_taken {
                "unclear"
            } else {
                "nobody_there"
            };
            return Err(ApiError::Unanswered(code));
        }
        if Instant::now() >= end {
            return Ok(StatusCode::NO_CONTENT.into_response());
        }
        // A stopped turn wakes nobody here, so it looks again now and then.
        let left = Duration::from_secs_f64(state.left).min(Duration::from_secs(1));
        let until = end.min(Instant::now() + left);
        // Either way the next look says what to do.
        drop(tokio::time::timeout_at(until, asked.changed()).await);
    }
}

/// Writes down a new question. Says whether it is one.
async fn put(app: &App, job: Uuid, request: &AskRequest) -> Result<bool, ApiError> {
    check_size(&request.ask)?;
    let mut db = app.pool.begin().await?;
    let turn = splicey::turn_of(&mut db, Some(request.lease)).await?;
    if turn.is_none_or(|turn| turn.job != job) {
        return Err(Refusal::invalid("Only Splicey asks the page something.").into());
    }
    jobs::renew(&mut db, job, request.lease).await?;
    let (_, turn) = jobs::load_job(&mut db, job).await?;
    let page = SpliceyInput::read(&turn.input, None)?.context.page;
    let added = sqlx::query(
        "insert into asks (id, job_id, page, ask) values ($1, $2, $3, $4) on conflict do nothing",
    )
    .bind(request.id)
    .bind(job)
    .bind(page)
    .bind(Jsonb(&request.ask))
    .execute(&mut *db)
    .await?;
    let is_new = added.rows_affected() == 1;
    if !is_new && !is_same(&mut db, job, request).await? {
        let why = "That id already belongs to another question.";
        return Err(Refusal::new("id_reused", why).into());
    }
    db.commit().await?;
    Ok(is_new)
}

async fn is_same(
    db: &mut PgConnection,
    job: Uuid,
    request: &AskRequest,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("select job_id = $2 and ask = $3 from asks where id = $1")
        .bind(request.id)
        .bind(job)
        .bind(Jsonb(&request.ask))
        .fetch_one(db)
        .await
}

#[derive(Debug, FromRow)]
struct Asked {
    answer: Option<Jsonb<Fields>>,
    is_taken: bool,
    is_going: bool,
    /// Seconds until the page is too late.
    left: f64,
}

impl Asked {
    async fn load(pool: &PgPool, request: &AskRequest) -> Result<Self, sqlx::Error> {
        sqlx::query_as(
            "select answer, taken_at is not null as is_taken,
                 exists (select from job_leases where job_leases.job_id = asks.job_id and lease = $2)
                     and data ->> 'status' = 'running' as is_going,
                 extract(epoch from coalesce(taken_at + make_interval(secs => $4),
                     asked_at + make_interval(secs => $3)) - clock_timestamp())::float8 as left
             from asks join entities on entities.id = job_id where asks.id = $1",
        )
        .bind(request.id)
        .bind(request.lease)
        .bind(TO_TAKE + GRACE)
        .bind(TO_ANSWER + GRACE)
        .fetch_one(pool)
        .await
    }
}

/// The questions that a page may still take.
pub(crate) async fn open(pool: &PgPool) -> Result<Vec<AskEvent>, sqlx::Error> {
    let rows: Vec<(Uuid, Uuid, String, Jsonb<Fields>)> = sqlx::query_as(
        "select asks.id, job_id, page, ask from asks join entities on entities.id = job_id
         where taken_at is null and asked_at > clock_timestamp() - make_interval(secs => $1)
             and data ->> 'status' = 'running'
         order by asked_at",
    )
    .bind(TO_TAKE)
    .fetch_all(pool)
    .await?;
    let events = rows.into_iter().map(|(id, job_id, page, ask)| AskEvent {
        id,
        job_id,
        page,
        ask: ask.0,
    });
    Ok(events.collect())
}

/// `POST /api/asks/{id}/take`. After this the page does it. Without it, it leaves it.
pub(crate) async fn take(
    _: ByHand,
    State(app): Shared,
    Path(id): Path<Uuid>,
    Body(request): Body<TakeRequest>,
) -> Result<StatusCode, ApiError> {
    let taken = sqlx::query(
        "update asks set taken_at = clock_timestamp()
         where id = $1 and page = $2 and taken_at is null
             and asked_at > clock_timestamp() - make_interval(secs => $3)
             and exists (select from entities
                 where entities.id = job_id and data ->> 'status' = 'running')",
    )
    .bind(id)
    .bind(request.page)
    .bind(TO_TAKE)
    .execute(&app.pool)
    .await?;
    if taken.rows_affected() == 0 {
        return Err(ApiError::TooLate);
    }
    app.asked.send_replace(());
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/asks/{id}/answer`. It was done, so it is written down also when Splicey was stopped meanwhile.
pub(crate) async fn answer(
    _: ByHand,
    State(app): Shared,
    Path(id): Path<Uuid>,
    Body(request): Body<AnswerRequest>,
) -> Result<StatusCode, ApiError> {
    check_size(&request.answer)?;
    let answered = sqlx::query(
        "update asks set answer = $3, words = $4,
             answered_at = coalesce(answered_at, clock_timestamp())
         where id = $1 and page = $2 and taken_at is not null
             and (answer = $3 and words = $4
                 or answer is null and taken_at > clock_timestamp() - make_interval(secs => $5))",
    )
    .bind(id)
    .bind(request.page)
    .bind(Jsonb(request.answer))
    .bind(request.words)
    .bind(TO_ANSWER)
    .execute(&app.pool)
    .await?;
    if answered.rows_affected() == 0 {
        return Err(ApiError::TooLate);
    }
    app.asked.send_replace(());
    Ok(StatusCode::NO_CONTENT)
}

fn check_size(fields: &Fields) -> Result<(), Refusal> {
    let size = serde_json::to_vec(fields).map_or(usize::MAX, |json| json.len());
    if size > MOST_BYTES {
        return Err(Refusal::invalid("That is more than 64 KB."));
    }
    Ok(())
}
