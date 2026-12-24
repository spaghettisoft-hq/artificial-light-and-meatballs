//! What the director says into a microphone, as he says it. Nobody knows how long it will be, so it isn't
//! an upload, and it never becomes an asset: agents can read those, and this is his voice.

use alm_core::author::AuthorType;
use alm_core::job::{LONGEST_MEMO, SAMPLE_BYTES, TranscribeInput};
use alm_core::{Author, Refusal};
use alm_protocol::UploadState;
use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, header};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use sqlx::SqliteConnection;
use sqlx::types::Json as Jsonb;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use super::files::Append;
use super::uploads::{check_room, finished, offset_in, size};
use crate::db::{At, Id};
use crate::error::ApiError;
use crate::store::Write;
use crate::{App, Shared};

/// `PATCH /api/memos/{id}`
///
/// The first part starts the memo. Later ones go on where it stopped.
pub(crate) async fn append(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    part: Result<Bytes, BytesRejection>,
) -> Result<Json<UploadState>, ApiError> {
    only_owner(&author)?;
    let offset = offset_in(&headers)?;
    let part = part.map_err(|_error| Refusal::invalid("A part can be up to 8 MiB."))?;
    let length = u64::try_from(part.len()).unwrap_or(u64::MAX);
    if offset.saturating_add(length) > LONGEST_MEMO * SAMPLE_BYTES {
        let why = "That is an hour of talking, which is as long as one idea can be.";
        return Err(Refusal::new("too_long", why).into());
    }
    if offset == 0 {
        start(&app, id).await?;
    }
    reserve(&app, id, offset, length).await?;
    // Nobody counts anything between the sound and its number.
    let mut write = Write::begin(&app).await?;
    match app.memos.append(id, offset, part).await.map_err(finished)? {
        // Another part got here first, and what it counted stands.
        Append::WrongOffset(offset) => Err(ApiError::Offset(offset)),
        Append::Written(offset) => {
            count(&mut write.tx, id, offset).await?;
            write.commit().await?;
            Ok(Json(UploadState::Partial { offset }))
        }
    }
}

/// Counts a part before any of it is on the disk. A crash in between counts too much until the next
/// part, and never too little, so the disk can't fill up past the cap.
async fn reserve(app: &App, id: Uuid, offset: u64, length: u64) -> Result<(), ApiError> {
    let mut write = Write::begin(app).await?;
    let counted: Option<i64> = sqlx::query_scalar("select bytes from memos where id = $1")
        .bind(Id(id))
        .fetch_optional(&mut *write.tx)
        .await?;
    let counted = u64::try_from(counted.ok_or(ApiError::NotFound)?).unwrap_or_default();
    let arrived = app.memos.arrived(id).await.map_err(finished)?;
    if offset != arrived {
        return Err(ApiError::Offset(arrived));
    }
    let whole = offset.saturating_add(length);
    let growth = whole.saturating_sub(counted);
    check_room(&mut write.tx, growth, app.config.media_cap_bytes).await?;
    count(&mut write.tx, id, whole.max(counted)).await?;
    write.commit().await?;
    Ok(())
}

async fn count(db: &mut SqliteConnection, id: Uuid, bytes: u64) -> Result<(), ApiError> {
    sqlx::query("update memos set bytes = $2 where id = $1")
        .bind(Id(id))
        .bind(size(bytes)?)
        .execute(db)
        .await?;
    Ok(())
}

/// Writes down that there is a memo before there is any sound, so a crash never leaves a sound that
/// nobody deletes.
async fn start(app: &App, id: Uuid) -> Result<(), ApiError> {
    let mut write = Write::begin(app).await?;
    let now = write.now();
    clear_old(app, &mut write.tx, now).await?;
    sqlx::query("insert into memos (id, started_at) values ($1, $2) on conflict do nothing")
        .bind(Id(id))
        .bind(At(now))
        .execute(&mut *write.tx)
        .await?;
    write.commit().await?;
    app.memos.begin(id).await?;
    Ok(())
}

/// `GET /api/memos/{id}`
pub(crate) async fn offset(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<Uuid>,
) -> Result<Json<UploadState>, ApiError> {
    only_owner(&author)?;
    Ok(Json(UploadState::Partial {
        offset: app.memos.arrived(id).await.map_err(finished)?,
    }))
}

/// `GET /api/memos/{id}/sound`
///
/// Only the worker that is turning a phrase into text hears it, and only that phrase.
pub(crate) async fn sound(
    State(app): Shared,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let shut =
        ApiError::Forbidden("Nobody listens to what the director said, only to write it down.");
    let lease = headers
        .get("x-alm-lease")
        .and_then(|lease| Uuid::parse_str(lease.to_str().ok()?).ok());
    let phrase = phrase_of(&app, lease).await?;
    let phrase = phrase.filter(|phrase| phrase.memo_id == id).ok_or(shut)?;
    let bytes = app
        .memos
        .part(id, phrase.from * SAMPLE_BYTES, phrase.to * SAMPLE_BYTES)
        .await
        .map_err(finished)?;
    let headers = [
        (header::CONTENT_TYPE, "application/octet-stream"),
        (header::CACHE_CONTROL, "no-store"),
    ];
    Ok((headers, bytes).into_response())
}

/// He is only thinking aloud, and nobody has it until he sends it.
pub(crate) fn only_owner(author: &Author) -> Result<(), Refusal> {
    if author.r#type == AuthorType::Agent {
        return Err(Refusal::new(
            "owner_decides",
            "Only the director talks to ALM.",
        ));
    }
    Ok(())
}

/// A phrase can be written down once all of it is here.
pub(crate) async fn check_arrived(app: &App, phrase: &TranscribeInput) -> Result<(), ApiError> {
    let arrived = match app.memos.arrived(phrase.memo_id).await {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
        arrived => arrived?,
    };
    if phrase.to * SAMPLE_BYTES > arrived {
        let why = "ALM hasn't got all of that yet. Send the sound first.";
        return Err(Refusal::new("not_here_yet", why).into());
    }
    Ok(())
}

/// Lets go of the ones from more than a week ago.
async fn clear_old(
    app: &App,
    db: &mut SqliteConnection,
    now: OffsetDateTime,
) -> Result<(), ApiError> {
    let old: Vec<Id> = sqlx::query_scalar("delete from memos where started_at < $1 returning id")
        .bind(At(now - Duration::WEEK))
        .fetch_all(db)
        .await?;
    for Id(id) in old {
        app.memos.discard(id).await?;
    }
    Ok(())
}

/// What the holder of this lease is writing down.
async fn phrase_of(app: &App, lease: Option<Uuid>) -> Result<Option<TranscribeInput>, sqlx::Error> {
    let input: Option<Jsonb<TranscribeInput>> = sqlx::query_scalar(
        "select job.data -> 'input' from job_leases join entities as job on job.id = job_id
         where lease = $1 and expires_at > $2
             and job.data ->> 'type' = 'transcribe' and job.data ->> 'status' = 'running'",
    )
    .bind(lease.map(Id))
    .bind(At(app.clock.now()))
    .fetch_optional(&app.db.reader)
    .await?;
    Ok(input.map(|Jsonb(input)| input))
}
