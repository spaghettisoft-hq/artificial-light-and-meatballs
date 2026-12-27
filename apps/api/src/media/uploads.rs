use std::io;

use alm_core::author::AuthorType;
use alm_core::change::Snapshot;
use alm_core::data::library::{Asset, Derived, Media, Origin, Rights};
use alm_core::data::project::Workspace;
use alm_core::data::{Data, Kind};
use alm_core::{Author, Refusal};
use alm_protocol::{UploadRequest, UploadState};
use axum::body::Bytes;
use axum::extract::rejection::BytesRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue};
use axum::{Extension, Json};
use serde_json::json;
use sqlx::SqliteConnection;
use sqlx::types::Json as Jsonb;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use super::files::Append;
use crate::db::{At, Id};
use crate::error::{ApiError, Body};
use crate::store::{self, NewChange, Write};
use crate::{App, Shared, changes, jobs, policy};

/// `POST /api/uploads`
///
/// Asking twice for the same file gives the same upload, so a page that reloads picks up where it
/// stopped.
pub(crate) async fn start(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Body(request): Body<UploadRequest>,
) -> Result<Json<UploadState>, ApiError> {
    check(&request)?;
    let mut write = Write::begin(&app).await?;
    check_belongs(&mut write.tx, &request).await?;

    if is_stored(&app, &mut write.tx, &request).await? {
        // Somebody else's upload brought these bytes, so this one gives its room back.
        drop_half(&app, &mut write.tx, &request).await?;
        let state = settle(&mut write, &author, request).await?;
        write.commit().await?;
        return Ok(Json(state));
    }
    let known: Option<Id> = sqlx::query_scalar("select id from uploads where request = $1")
        .bind(Jsonb(&request))
        .fetch_optional(&mut *write.tx)
        .await?;
    if let Some(Id(upload_id)) = known {
        let offset = app.files.begin(upload_id).await?;
        return Ok(Json(UploadState::Started { upload_id, offset }));
    }
    let now = write.now();
    clear_abandoned(&app, &mut write.tx, now).await?;
    check_room(&mut write.tx, request.bytes, app.config.media_cap_bytes).await?;
    let upload_id = Uuid::now_v7();
    sqlx::query("insert into uploads (id, request, bytes, started_at) values ($1, $2, $3, $4)")
        .bind(Id(upload_id))
        .bind(Jsonb(&request))
        .bind(size(request.bytes)?)
        .bind(At(now))
        .execute(&mut *write.tx)
        .await?;
    let offset = app.files.begin(upload_id).await?;
    write.commit().await?;
    Ok(Json(UploadState::Started { upload_id, offset }))
}

/// `GET /api/uploads/{id}`
pub(crate) async fn offset(
    State(app): Shared,
    Path(id): Path<Uuid>,
) -> Result<Json<UploadState>, ApiError> {
    find(&app, id).await?;
    Ok(Json(UploadState::Partial {
        offset: app.files.arrived(id).await.map_err(finished)?,
    }))
}

/// `PATCH /api/uploads/{id}`
pub(crate) async fn append(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    part: Result<Bytes, BytesRejection>,
) -> Result<Json<UploadState>, ApiError> {
    let request = find(&app, id).await?;
    let offset = offset_in(&headers)?;
    // Say where to go on from before anything else, because that is what gets a client unstuck.
    let arrived = app.files.arrived(id).await.map_err(finished)?;
    if offset != arrived {
        return Err(ApiError::Offset(arrived));
    }
    let part = part.map_err(|_error| Refusal::invalid("A part can be up to 8 MiB."))?;
    if u64::try_from(part.len()).is_ok_and(|length| length > request.bytes.saturating_sub(arrived))
    {
        return Err(Refusal::invalid("That is more than the file you said you'd send.").into());
    }
    match app.files.append(id, offset, part).await.map_err(finished)? {
        Append::WrongOffset(offset) => return Err(ApiError::Offset(offset)),
        Append::Written(offset) if offset < request.bytes => {
            return Ok(Json(UploadState::Partial { offset }));
        }
        Append::Written(_) => {}
    }

    let whole = app
        .files
        .keep(id, &request.sha256)
        .await
        .map_err(finished)?;
    let mut write = Write::begin(&app).await?;
    sqlx::query("delete from uploads where id = $1")
        .bind(Id(id))
        .execute(&mut *write.tx)
        .await?;
    if !whole {
        write.commit().await?;
        app.files.discard(id).await?;
        return Err(Refusal::new(
            "bad_checksum",
            "The file got damaged on the way. Send it again.",
        )
        .into());
    }
    let now = write.now();
    sqlx::query(
        "insert into blobs (sha256, bytes, mime, stored_at) values ($1, $2, $3, $4)
         on conflict do nothing",
    )
    .bind(request.sha256.as_str())
    .bind(size(request.bytes)?)
    .bind(&request.mime)
    .bind(At(now))
    .execute(&mut *write.tx)
    .await?;
    let state = settle(&mut write, &author, request).await?;
    write.commit().await?;
    app.files.discard(id).await?;
    Ok(Json(state))
}

pub(super) fn offset_in(headers: &HeaderMap) -> Result<u64, Refusal> {
    headers
        .get("upload-offset")
        .and_then(|offset| offset.to_str().ok()?.parse().ok())
        .ok_or_else(|| Refusal::invalid("Say where this part starts with Upload-Offset."))
}

/// An upload without its file is over. Another request finished it a moment ago.
pub(super) fn finished(error: io::Error) -> ApiError {
    if error.kind() == io::ErrorKind::NotFound {
        ApiError::NotFound
    } else {
        error.into()
    }
}

fn check(request: &UploadRequest) -> Result<(), Refusal> {
    if request.bytes == 0 {
        return Err(Refusal::invalid("That file is empty."));
    }
    if !request.mime.contains('/') || HeaderValue::from_str(&request.mime).is_err() {
        return Err(Refusal::invalid(
            "ALM can't tell what type of file that is.",
        ));
    }
    Ok(())
}

/// The project and the file it is a copy of have to exist.
async fn check_belongs(db: &mut SqliteConnection, request: &UploadRequest) -> Result<(), ApiError> {
    if let Some(project) = request.project_id {
        jobs::live_project(db, project).await?;
    }
    if let Some(source) = request.derived_from {
        let source = store::load_one(db, source).await?;
        if source.is_none_or(|source| source.kind != Kind::Asset || source.deleted) {
            return Err(Refusal::new("bad_reference", "That file isn't in ALM any more.").into());
        }
    }
    Ok(())
}

/// The same bytes under a new name are still a clip without its sound. A
/// clip that never had any sound may be its own silent copy. A copy belongs to its file for good,
/// also after the file let go of it.
async fn check_bytes(db: &mut SqliteConnection, request: &UploadRequest) -> Result<(), ApiError> {
    let is_silent: bool = sqlx::query_scalar(
        "select
             coalesce(max(data -> 'silentOnly' = 'true' and data ->> 'sha256' = $1), false)
                 and not coalesce(max(id = $2 and data ->> 'sha256' = $1), false)
         from entities
         where kind = 'asset' and (data ->> 'sha256' = $1
             or exists (select 1 from revisions join json_each(revisions.data, '$.derived') as copy
                 where entity_id = entities.id and copy.value = $1))",
    )
    .bind(request.sha256.as_str())
    .bind(request.derived_from.map(Id))
    .fetch_one(db)
    .await?;
    if is_silent && !request.silent_only.unwrap_or(false) {
        let why = "That clip is stored without its sound, so it stays silent here too.";
        return Err(Refusal::new("silent_only", why).into());
    }
    Ok(())
}

/// A copy of a silent-only clip has to be made knowing that it is one. A worker that began before
/// the clip turned silent doesn't know.
async fn check_quiet(
    db: &mut SqliteConnection,
    source: Uuid,
    request: &UploadRequest,
) -> Result<(), ApiError> {
    let source = store::load_one(db, source).await?;
    let is_silent =
        source.is_some_and(|source| source.data.get("silentOnly") == Some(&json!(true)));
    if is_silent && !request.silent_only.unwrap_or(false) {
        let why = "That clip is silent now, and this copy was made before. Make it again.";
        return Err(Refusal::new("silent_only", why).into());
    }
    Ok(())
}

async fn is_stored(
    app: &App,
    db: &mut SqliteConnection,
    request: &UploadRequest,
) -> Result<bool, ApiError> {
    let known: bool = sqlx::query_scalar("select exists (select 1 from blobs where sha256 = $1)")
        .bind(request.sha256.as_str())
        .fetch_one(db)
        .await?;
    Ok(known && tokio::fs::try_exists(app.files.whole(&request.sha256)).await?)
}

/// Forgets what had arrived of an upload that isn't needed any more.
async fn drop_half(
    app: &App,
    db: &mut SqliteConnection,
    request: &UploadRequest,
) -> Result<(), ApiError> {
    let half: Vec<Id> = sqlx::query_scalar("delete from uploads where request = $1 returning id")
        .bind(Jsonb(request))
        .fetch_all(db)
        .await?;
    for Id(id) in half {
        app.files.discard(id).await?;
    }
    Ok(())
}

/// Half a file nobody came back for in a week gives its room back.
async fn clear_abandoned(
    app: &App,
    db: &mut SqliteConnection,
    now: OffsetDateTime,
) -> Result<(), ApiError> {
    let abandoned: Vec<Id> =
        sqlx::query_scalar("delete from uploads where started_at < $1 returning id")
            .bind(At(now - Duration::WEEK))
            .fetch_all(db)
            .await?;
    for Id(id) in abandoned {
        app.files.discard(id).await?;
    }
    Ok(())
}

/// Uploads count in full from the start, so two at once can't pass the cap together.
pub(super) async fn check_room(
    db: &mut SqliteConnection,
    bytes: u64,
    cap: u64,
) -> Result<(), ApiError> {
    let used: i64 = sqlx::query_scalar(
        "select coalesce((select sum(bytes) from blobs), 0)
               + coalesce((select sum(bytes) from uploads), 0)
               + coalesce((select sum(bytes) from memos), 0)",
    )
    .fetch_one(db)
    .await?;
    let used = u64::try_from(used).unwrap_or_default();
    if used.saturating_add(bytes) <= cap {
        return Ok(());
    }
    let message = format!(
        "There isn't room for this file. It needs {}, and {} of {} is used.",
        gigabytes(bytes),
        gigabytes(used),
        gigabytes(cap)
    );
    Err(Refusal::new("storage_full", message).into())
}

fn gigabytes(bytes: u64) -> String {
    let tenths = bytes.div_ceil(100_000_000);
    format!("{}.{} GB", tenths / 10, tenths % 10)
}

pub(super) fn size(bytes: u64) -> Result<i64, Refusal> {
    i64::try_from(bytes).map_err(|_error| Refusal::invalid("That file is too big."))
}

async fn find(app: &App, id: Uuid) -> Result<UploadRequest, ApiError> {
    let request: Option<Jsonb<UploadRequest>> =
        sqlx::query_scalar("select request from uploads where id = $1")
            .bind(Id(id))
            .fetch_optional(&app.db.reader)
            .await?;
    Ok(request.ok_or(ApiError::NotFound)?.0)
}

/// An agent can't clear a file by adding it again.
async fn rights_for(
    db: &mut SqliteConnection,
    author: &Author,
    request: &UploadRequest,
) -> Result<Rights, ApiError> {
    let asked = request.rights.unwrap_or(Rights::Unknown);
    if author.r#type != AuthorType::Agent {
        return Ok(asked);
    }
    let known: Vec<Jsonb<Rights>> = sqlx::query_scalar(
        "select data -> 'rights' from entities where kind = 'asset' and data ->> 'sha256' = $1",
    )
    .bind(request.sha256.as_str())
    .fetch_all(db)
    .await?;
    Ok(known.iter().fold(asked, |most, known| most.max(known.0)))
}

/// What these bytes are made from: what the uploader says, and what is known about them in compatible scope.
/// Private provenance never leaks into a Studio asset or across unrelated projects.
async fn sources_of(
    db: &mut SqliteConnection,
    request: &UploadRequest,
    is_private: bool,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let mut sources = request.made_from.clone().unwrap_or_default();
    let known: Vec<Jsonb<Vec<Uuid>>> = sqlx::query_scalar(
        "select data -> 'madeFrom' from entities
         where kind = 'asset' and data ->> 'sha256' = $1 and data -> 'madeFrom' is not null
           and (data ->> 'workspace' <> 'private' or $2)
           and (project_id is null or project_id = $3)
         order by id",
    )
    .bind(request.sha256.as_str())
    .bind(is_private)
    .bind(request.project_id.map(Id))
    .fetch_all(db)
    .await?;
    for source in known.into_iter().flat_map(|Jsonb(known)| known) {
        if !sources.contains(&source) {
            sources.push(source);
        }
    }
    Ok(sources)
}

/// The same bytes can come out of two cuts. Then the file answers for what is in both.
async fn add_sources(
    write: &mut Write<'_>,
    author: &Author,
    asset_id: Uuid,
    sources: Vec<Uuid>,
) -> Result<(), ApiError> {
    let entity = store::load_one(&mut write.tx, asset_id)
        .await?
        .ok_or(ApiError::NotFound)?;
    let Data::Asset(mut asset) = Data::parse(entity.kind, entity.data.clone())? else {
        return Err(ApiError::NotFound);
    };
    let known = asset.made_from.get_or_insert_default();
    let new: Vec<Uuid> = sources
        .into_iter()
        .filter(|source| !known.contains(source))
        .collect();
    if new.is_empty() {
        return Ok(());
    }
    known.extend(new);
    let label = format!("Noted what is in {}", asset.name);
    let next = Snapshot {
        rev: entity.rev + 1,
        data: Data::from(*asset).write_over(&entity.data)?,
        ..store::snapshot(entity)
    };
    write
        .record(NewChange::by_server(&label, author), vec![next])
        .await?;
    Ok(())
}

/// The asset that has these bytes already and can be the new file as well.
///
/// One that is silent-only wins. One that isn't can't stand in for one that is, and neither can one of the studio's for a
/// private one. What was made in a film has rules of its own, from what it was made of. So only a file of that very film
/// stands in for it, and none that everybody else has too gets those rules.
async fn stands_in(
    db: &mut SqliteConnection,
    request: &UploadRequest,
    is_private: bool,
) -> Result<Option<Uuid>, sqlx::Error> {
    let sources = request.made_from.as_deref().unwrap_or_default();
    let is_made = request.project_id.is_some() && !sources.is_empty();
    let found: Option<Id> = sqlx::query_scalar(
        "select id from entities
         where kind = 'asset' and not deleted and data ->> 'sha256' = $1
           and (project_id = $2 or project_id is null and not $5)
           and (data -> 'silentOnly' = 'true' or not $3)
           and (data ->> 'workspace' = 'private' or not $4)
         order by id limit 1",
    )
    .bind(request.sha256.as_str())
    .bind(request.project_id.map(Id))
    .bind(request.silent_only.unwrap_or(false))
    .bind(is_private)
    .bind(is_made)
    .fetch_optional(db)
    .await?;
    Ok(found.map(Uuid::from))
}

/// Gives stored bytes their asset: the one that already fits, or a new one with a derive job.
async fn settle(
    write: &mut Write<'_>,
    author: &Author,
    request: UploadRequest,
) -> Result<UploadState, ApiError> {
    if let Some(source) = request.derived_from {
        check_bytes(&mut write.tx, &request).await?;
        check_quiet(&mut write.tx, source, &request).await?;
        return Ok(UploadState::Derived {
            sha256: request.sha256,
        });
    }
    let silent_only = request.silent_only.unwrap_or(false);
    // A film of the Private workspace keeps to itself whatever comes into it.
    let is_private = request.workspace == Workspace::Private
        || policy::is_private(&mut write.tx, request.project_id).await?;
    let existing = stands_in(&mut write.tx, &request, is_private).await?;
    let sources = sources_of(&mut write.tx, &request, is_private).await?;
    if let Some(asset_id) = existing {
        add_sources(write, author, asset_id, sources).await?;
        return Ok(UploadState::Asset { asset_id });
    }

    check_bytes(&mut write.tx, &request).await?;

    let rights = rights_for(&mut write.tx, author, &request).await?;
    let is_photo = changes::is_photo(&mut write.tx, request.sha256.as_str()).await?;
    let asset_id = Uuid::now_v7();
    let label = format!("Added {}", request.name);
    let project_id = request.project_id;
    let asset = Asset {
        sha256: request.sha256,
        media: Media::from_mime(&request.mime),
        name: request.name,
        mime: request.mime,
        bytes: request.bytes,
        width: None,
        height: None,
        frames: None,
        fps: None,
        duration_ms: None,
        rights,
        rights_note: None,
        origin: request.origin.unwrap_or(Origin::Upload),
        source_url: None,
        silent_only,
        photo_of_person: is_photo.then_some(true),
        workspace: if is_private {
            Workspace::Private
        } else {
            request.workspace
        },
        tags: Vec::new(),
        derived: Derived::default(),
        made_from: (!sources.is_empty()).then_some(sources),
    };
    let snapshot = Snapshot {
        id: asset_id,
        kind: Kind::Asset,
        project_id,
        rev: 1,
        data: Data::from(asset).to_fields()?,
        deleted: false,
    };
    write
        .record(NewChange::by_server(&label, author), vec![snapshot])
        .await?;
    let derive = jobs::derive(asset_id, project_id);
    jobs::queue(write, &Author::system("ALM"), derive).await?;
    Ok(UploadState::Asset { asset_id })
}
