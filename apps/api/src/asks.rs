//! Splicey asks the director's page to do what only the director can. The page presses it as the director, so no agent ever gets
//! that right. It takes a question before it does anything, so what was too late was never done.

use std::pin::pin;
use std::time::Duration;

use alm_core::job::SpliceyInput;
use alm_core::{Fields, Refusal};
use alm_protocol::{AnswerRequest, Answered, AskEvent, AskRequest, TakeRequest};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;
use sqlx::types::Json as Jsonb;
use sqlx::{FromRow, SqliteConnection};
use time::OffsetDateTime;
use tokio::time::Instant;
use uuid::Uuid;

use crate::access::ByHand;
use crate::db::{At, Id};
use crate::error::{ApiError, Body};
use crate::{App, Shared, jobs, policy, splicey};

/// How long the page has to take it, and then to do it.
const TO_TAKE: Duration = Duration::from_secs(8);
const TO_ANSWER: Duration = Duration::from_secs(60);
/// The worker gives up a moment later than the page, so the two never disagree.
const GRACE: Duration = Duration::from_secs(1);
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
    let mut stopped = pin!(app.stopped());
    loop {
        asked.mark_unchanged();
        let state = Question::load(&app, &request).await?;
        if let Some(answer) = state.answer {
            return Ok(Json(Answered { answer: answer.0 }).into_response());
        }
        if !state.is_going {
            return Err(ApiError::LeaseLost);
        }
        let left = state.until() - app.clock.now();
        if !left.is_positive() {
            let code = if state.taken_at.is_some() {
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
        let left = left.unsigned_abs().min(Duration::from_secs(1));
        let until = end.min(Instant::now() + left);
        tokio::select! {
            () = &mut stopped => return Ok(StatusCode::NO_CONTENT.into_response()),
            // Either way the next look says what to do.
            _ = tokio::time::timeout_at(until, asked.changed()) => {}
        }
    }
}

/// Writes down a new question. Says whether it is one.
async fn put(app: &App, job: Uuid, request: &AskRequest) -> Result<bool, ApiError> {
    check_size(&request.ask)?;
    let mut db = app.db.begin().await?;
    let now = app.clock.now();
    let turn = splicey::turn_of(&mut db, now, Some(request.lease)).await?;
    if turn.is_none_or(|turn| turn.job != job) {
        return Err(Refusal::invalid("Only Splicey asks the page something.").into());
    }
    jobs::renew(&mut db, now, job, request.lease).await?;
    let (_, turn) = jobs::load_job(&mut db, job).await?;
    let page = SpliceyInput::read(&turn.input, None)?.context.page;
    let added = sqlx::query(
        "insert into asks (id, job_id, page, ask, asked_at) values ($1, $2, $3, $4, $5)
         on conflict do nothing",
    )
    .bind(Id(request.id))
    .bind(Id(job))
    .bind(page)
    .bind(Jsonb(&request.ask))
    .bind(At(now))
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
    db: &mut SqliteConnection,
    job: Uuid,
    request: &AskRequest,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("select job_id = $2 and ask = $3 from asks where id = $1")
        .bind(Id(request.id))
        .bind(Id(job))
        .bind(Jsonb(&request.ask))
        .fetch_one(db)
        .await
}

#[derive(Debug, FromRow)]
struct Question {
    answer: Option<Jsonb<Fields>>,
    is_going: bool,
    #[sqlx(try_from = "At")]
    asked_at: OffsetDateTime,
    taken_at: Option<At>,
}

impl Question {
    async fn load(app: &App, request: &AskRequest) -> Result<Self, sqlx::Error> {
        sqlx::query_as(
            "select answer, asked_at, taken_at,
                 exists (select 1 from job_leases where job_leases.job_id = asks.job_id and lease = $2)
                     and data ->> 'status' = 'running' as is_going
             from asks join entities on entities.id = job_id where asks.id = $1",
        )
        .bind(Id(request.id))
        .bind(Id(request.lease))
        .fetch_one(&app.db.reader)
        .await
    }

    /// When the page is too late.
    fn until(&self) -> OffsetDateTime {
        match self.taken_at {
            Some(At(taken_at)) => taken_at + TO_ANSWER + GRACE,
            None => self.asked_at + TO_TAKE + GRACE,
        }
    }
}

/// The questions that a page may still take.
pub(crate) async fn open(app: &App) -> Result<Vec<AskEvent>, sqlx::Error> {
    let rows: Vec<(Id, Id, String, Jsonb<Fields>)> = sqlx::query_as(
        "select asks.id, job_id, page, ask from asks join entities on entities.id = job_id
         where taken_at is null and asked_at > $1
             and data ->> 'status' = 'running'
         order by asked_at",
    )
    .bind(At(app.clock.now() - TO_TAKE))
    .fetch_all(&app.db.reader)
    .await?;
    let events = rows
        .into_iter()
        .map(|(Id(id), Id(job_id), page, ask)| AskEvent {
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
    // The time counts from when it is this one's turn to write. By then the worker may have given up.
    let mut db = app.db.begin().await?;
    let now = app.clock.now();
    let taken = sqlx::query(
        "update asks set taken_at = $3
         where id = $1 and page = $2 and taken_at is null and asked_at > $4
             and exists (select 1 from entities
                 where entities.id = job_id and data ->> 'status' = 'running')",
    )
    .bind(Id(id))
    .bind(request.page)
    .bind(At(now))
    .bind(At(now - TO_TAKE))
    .execute(&mut *db)
    .await?;
    db.commit().await?;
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
    let mut db = app.db.begin().await?;
    let mut answer = request.answer;
    if let Some(map) = answer.get("map") {
        match policy::check_screen(&mut db, map).await {
            Ok(()) => {}
            // It was done, and Splicey hears that. He doesn't get to see where it led.
            Err(ApiError::Refused(refusal)) => {
                answer.retain(|field, _| field == "isDone");
                let says = format!("{} So you can't see that page.", refusal.message);
                answer.insert("says".to_owned(), json!(says));
            }
            Err(error) => return Err(error),
        }
    }
    let now = app.clock.now();
    let answered = sqlx::query(
        "update asks set answer = $3, words = $4, answered_at = coalesce(answered_at, $5)
         where id = $1 and page = $2 and taken_at is not null
             and (answer = $3 and words = $4 or answer is null and taken_at > $6)",
    )
    .bind(Id(id))
    .bind(request.page)
    .bind(Jsonb(answer))
    .bind(request.words)
    .bind(At(now))
    .bind(At(now - TO_ANSWER))
    .execute(&mut *db)
    .await?;
    db.commit().await?;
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
