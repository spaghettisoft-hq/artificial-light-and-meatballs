use std::collections::BTreeSet;
use std::iter;
use std::pin::pin;
use std::sync::{Arc, Weak};
use std::time::Duration;

use alm_core::audio::{self, Takes};
use alm_core::author::AuthorType;
use alm_core::change::Snapshot;
use alm_core::data::library::Asset;
use alm_core::data::project::{PitchStatus, Workspace};
use alm_core::data::spending::PaidState;
use alm_core::data::{Data, Kind};
use alm_core::engine;
use alm_core::job::{
    IconInput, Job, JobStatus, JobType, MoreScenesInput, Outcome, SpliceyInput, TranscribeInput,
    check_voice,
};
use alm_core::policy::Destination;
use alm_core::{Author, Fields, Refusal};
use alm_protocol::{
    Claim, ClaimRequest, Entities, Entity, JobReport, JobRequest, Pictures, PicturesRequest,
    ReportStatus, Said, SaidRequest,
};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde_json::{Value, json};
use sqlx::SqliteConnection;
use sqlx::types::Json as Jsonb;
use time::OffsetDateTime;
use tokio::time::Instant;
use uuid::Uuid;

use crate::access::ByHand;
use crate::db::{At, Id, uuids};
use crate::diagnostics;
use crate::error::{ApiError, Body};
use crate::store::{self, NewChange, Write};
use crate::{
    App, Shared, access, changes, drawing, making, media, pause, policy, settings, spending,
    splicey,
};

const LEASE: Duration = Duration::from_secs(60);

/// `POST /api/jobs`
pub(crate) async fn create(
    State(app): Shared,
    Extension(author): Extension<Author>,
    by_hand: Option<Extension<ByHand>>,
    headers: HeaderMap,
    Body(request): Body<JobRequest>,
) -> Result<Json<Entities>, ApiError> {
    if by_hand.is_none() && SpliceyInput::is_for(request.r#type, &request.input) {
        // He may have the director's page press something, because the director said so there.
        return Err(ApiError::Forbidden(
            "Only the director talks to Splicey, in ALM on one of their own devices.",
        ));
    }
    Ok(Json(
        start(&app, &author, request, changes::lease(&headers)).await?,
    ))
}

/// Queues a job if its rules allow it. Nothing that costs money starts here.
pub(crate) async fn start(
    app: &App,
    author: &Author,
    mut request: JobRequest,
    lease: Option<Uuid>,
) -> Result<Entities, ApiError> {
    check_free(&request)?;
    audio::check_who_says_yes(author.r#type, request.r#type, &request.input)?;
    spending::tidy_prompts(request.r#type, &mut request.input);
    let map = take_map(&mut request)?;
    let mut write = Write::begin(app).await?;
    if let Some(entity) = store::load_one(&mut write.tx, request.id).await? {
        check_same(author, &entity, &request)?;
        let seq = store::head(&mut write.tx).await?;
        return Ok(Entities {
            seq,
            entities: vec![entity],
        });
    }
    // First of all, because who is asked is in them, and that decides whether anything leaves.
    settle(&mut write.tx, &mut request).await?;
    check(app, &mut write.tx, author, (&request, map.as_ref(), lease)).await?;
    let name = request.r#type.name();
    let a = if name.starts_with(['e', 'i']) {
        "an"
    } else {
        "a"
    };
    let label = format!("Queued {a} {name} job");
    let mut job = Job::queued(request.r#type, request.input);
    if let (JobType::Quote, Some(project)) = (job.r#type, request.project_id) {
        job.people = Some(spending::people_in(&mut write.tx, project, &job.input).await?);
    }
    let mut made = Vec::new();
    if job.r#type == JobType::Draw {
        let input = drawing::read(&job.input)?;
        // Its words are about them, whoever is in the scene when it goes out.
        let people = policy::everybody(&mut write.tx, request.project_id, job.r#type, &job.input);
        job.people = Some([(input.shot_id, people.await?)].into());
        made.push(
            drawing::waiting_take(&mut write.tx, request.id, request.project_id, input).await?,
        );
    }
    made.insert(0, snapshot(request.id, request.project_id, job)?);
    let entities = write
        .record(NewChange::by_server(&label, author), made)
        .await?;
    keep_map(&mut write.tx, request.id, map).await?;
    write.commit().await?;
    Ok(entities)
}

/// Gives a new job its settings, and holds it to them.
async fn settle(db: &mut SqliteConnection, request: &mut JobRequest) -> Result<(), ApiError> {
    settings::keep(db, request.r#type, request.project_id, &mut request.input).await?;
    if request.r#type == JobType::Draw {
        drawing::settle_drawer(&mut request.input);
    }
    Ok(check_writer(request)?)
}

/// Keeps the map of his screen for the worker, and lets go of those from long ago.
async fn keep_map(
    db: &mut SqliteConnection,
    job: Uuid,
    map: Option<Value>,
) -> Result<(), sqlx::Error> {
    let Some(map) = map else { return Ok(()) };
    sqlx::query("insert into job_maps (job_id, map) values ($1, $2)")
        .bind(Id(job))
        .bind(Jsonb(map))
        .execute(&mut *db)
        .await?;
    sqlx::query(
        "delete from job_maps where job_id not in (
             select job_id from job_maps order by job_id desc limit 20)",
    )
    .execute(db)
    .await?;
    Ok(())
}

/// The answer to a job that is there already. An id that now carries something else is refused.
fn check_same(author: &Author, entity: &Entity, request: &JobRequest) -> Result<(), ApiError> {
    access::check_read(author, [entity])?;
    let asked_like = |job: &Job| {
        if request.r#type == JobType::Draw {
            return drawing::with_drawer_of(&request.input, &job.input);
        }
        request.input.clone()
    };
    let is_same = matches!(
        Data::parse(entity.kind, entity.data.clone())?,
        Data::Job(job) if job.r#type == request.r#type
            && settings::is_same_input(&job.input, &asked_like(&job))
            && entity.project_id == request.project_id
    );
    if is_same {
        return Ok(());
    }
    Err(Refusal::new(
        "id_reused",
        "That id already belongs to something else, so this job wasn't started.",
    )
    .into())
}

/// Refuses what costs money, a voice with nothing to say, work of the ALM Engine that nobody can read, and more scenes
/// that name no writer or any other number.
fn check_free(request: &JobRequest) -> Result<(), Refusal> {
    if request.r#type == JobType::Generate {
        let why = "A paid take starts from an approval.";
        return Err(Refusal::new("needs_approval", why));
    }
    if request.r#type == JobType::Draw {
        return drawing::read_new(&request.input)?.check_free();
    }
    check_engine(request.r#type, &request.input)?;
    audio::check_consent(request.r#type, &request.input)?;
    engine::check(request.r#type, &request.input)?;
    if MoreScenesInput::is_for(request.r#type, &request.input) {
        MoreScenesInput::read(&request.input)?;
    }
    if request.r#type == JobType::Voice {
        let to = alm_core::policy::destination(request.r#type, &request.input);
        if let Destination::Outside(who) = to {
            let why = format!(
                "A voice from {who} may cost money, so quote the line first and the director decides."
            );
            return Err(Refusal::new("needs_approval", why));
        }
        check_voice(&request.input, request.project_id.is_some())?;
    }
    Ok(())
}

/// The ALM Engine works on this machine for nothing, so whatever names somebody outside or a price is no job for it.
/// It is asked when a job is made and again when a worker takes it.
fn check_engine(r#type: JobType, input: &Fields) -> Result<(), Refusal> {
    if !r#type.is_engine() {
        return Ok(());
    }
    let name = r#type.name();
    let to = alm_core::policy::destination(r#type, input);
    if to != Destination::Inside {
        let who = match to {
            Destination::Outside(who) => who,
            Destination::Inside | Destination::Public => "everybody".to_owned(),
        };
        let why = format!(
            "A {name} job is done on this computer, and this one names {who}. Quote a take instead, and the director decides."
        );
        return Err(Refusal::new("needs_approval", why));
    }
    if engine::says_it_costs(input) {
        let why = format!("A {name} job costs nothing, and this one names a price.");
        return Err(Refusal::new("needs_approval", why));
    }
    Ok(())
}

/// Refuses to go on with a film for another writer than the job's own settings have.
fn check_writer(request: &JobRequest) -> Result<(), Refusal> {
    if MoreScenesInput::is_for(request.r#type, &request.input) {
        MoreScenesInput::read(&request.input)?.check_writer()?;
    }
    Ok(())
}

/// `POST /api/runs/{run}/stop`. What was made stays, and nothing else of this run starts afterwards.
pub(crate) async fn stop_run(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(run): Path<Uuid>,
) -> Result<Json<Entities>, ApiError> {
    let mut write = Write::begin(&app).await?;
    let going: Vec<Id> = sqlx::query_scalar(
        "select id from entities
         where kind = 'job' and data ->> '$.input.run' = $1
             and data ->> 'status' in ('queued', 'running') and data -> 'paid' is null
             and data ->> 'type' in (select value from json_each($2))
         order by id",
    )
    .bind(Id(run))
    .bind(Jsonb(JobType::names()))
    .fetch_all(&mut *write.tx)
    .await?;
    let mut entities = Vec::with_capacity(going.len());
    for Id(id) in going {
        entities.extend(step_all(&mut write, id, "Stopped a job", &author, Job::cancel).await?);
    }
    let seq = store::head(&mut write.tx).await?;
    write.commit().await?;
    Ok(Json(Entities { seq, entities }))
}

/// `POST /api/jobs/{id}/cancel`. What was done stays. A job that is over is the answer as it is.
pub(crate) async fn cancel(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<Uuid>,
) -> Result<Json<Entity>, ApiError> {
    let mut write = Write::begin(&app).await?;
    let (entity, job) = load_job(&mut write.tx, id).await?;
    access::check_read(&author, [&entity])?;
    if !matches!(job.status, JobStatus::Queued | JobStatus::Running) {
        return Ok(Json(entity));
    }
    let entity = step(&mut write, id, "Stopped a job", &author, Job::cancel).await?;
    write.commit().await?;
    Ok(Json(entity))
}

/// A job that ended as stopped is what says that its run is over.
async fn check_run(db: &mut SqliteConnection, input: &Fields) -> Result<(), ApiError> {
    let Some(run) = input.get("run") else {
        return Ok(());
    };
    let is_stopped: bool = sqlx::query_scalar(
        "select exists (select 1 from entities
             where kind = 'job' and data -> '$.input.run' = $1
                 and data ->> 'status' = 'cancelled')",
    )
    .bind(Jsonb(run))
    .fetch_one(db)
    .await?;
    if is_stopped {
        return Err(Refusal::new("run_stopped", "The director stopped this one.").into());
    }
    Ok(())
}

/// Whether this job may start now.
async fn check(
    app: &App,
    db: &mut SqliteConnection,
    author: &Author,
    (request, map, lease): (&JobRequest, Option<&Value>, Option<Uuid>),
) -> Result<(), ApiError> {
    let turn = splicey::turn_of(db, app.clock.now(), lease)
        .await?
        .unwrap_or_default();
    if SpliceyInput::is_for(request.r#type, &request.input) {
        check_shown(db, &request.input, map).await?;
    }
    if request.r#type == JobType::Quote {
        spending::check_quote(db, request.project_id, &request.input).await?;
    } else if request.r#type == JobType::Icon {
        check_icon(db, author, request).await?;
    } else if request.r#type == JobType::Transcribe {
        media::memos::only_owner(author)?;
        check_phrase(app, request).await?;
    }
    if author.r#type == AuthorType::Agent
        && !making::shown_by_him(request.r#type, &request.input).is_subset(&turn.pictures)
    {
        let why = "Only the director puts a picture of their own with what they ask for.";
        return Err(Refusal::new("owner_decides", why).into());
    }
    making::check(db, author, request).await?;
    check_run(db, &request.input).await?;
    policy::check(db, request.project_id, request.r#type, &request.input).await?;
    check_heard(db, request.project_id, request.r#type, &request.input).await
}

/// Whether the recordings and the clips that a job for sound works on may be used for that, whoever asks. Like every rule
/// it holds when the job is made and again when a worker takes it, because somebody may have changed their mind since.
async fn check_heard(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    r#type: JobType,
    input: &Fields,
) -> Result<(), ApiError> {
    if !matches!(r#type, JobType::Voice | JobType::Audio) {
        return Ok(());
    }
    audio::check_consent(r#type, input)?;
    let is_private = policy::is_private(db, project).await?;
    let film = if is_private {
        Workspace::Private
    } else {
        Workspace::Studio
    };
    let moves_lips =
        r#type == JobType::Audio && input.get("does").and_then(Value::as_str) == Some("lipsync");
    let needs_yes = moves_lips && !audio::has_consent(input);
    for (id, takes) in audio::sources_in(r#type, input) {
        let gone = || Refusal::new("bad_reference", "A file in this isn't in ALM any more.");
        let id = id.as_str().and_then(|id| id.parse::<Uuid>().ok());
        let (source, behind) = traced(db, id.ok_or_else(gone)?).await?.ok_or_else(gone)?;
        audio::check_source(&source, takes, film)?;
        for one in &behind {
            audio::check_behind(one, film)?;
        }
        if needs_yes && takes == Takes::Picture && shows_somebody(&source, &behind) {
            let why = "Moving a real person's lips takes your word that they agreed to it.";
            return Err(Refusal::new("needs_consent", why).into());
        }
    }
    Ok(())
}

fn shows_somebody(source: &Asset, behind: &[Asset]) -> bool {
    let mut all = iter::once(source).chain(behind);
    all.any(|one| one.photo_of_person == Some(true))
}

/// A file that is there, with everything it was made from, however far back, and every blocked file with the same bytes.
async fn traced(
    db: &mut SqliteConnection,
    id: Uuid,
) -> Result<Option<(Asset, Vec<Asset>)>, ApiError> {
    let as_file = |entity: Entity| -> Result<Option<Asset>, ApiError> {
        if entity.deleted {
            return Ok(None);
        }
        let Data::Asset(file) = Data::parse(entity.kind, entity.data)? else {
            return Ok(None);
        };
        Ok(Some(*file))
    };
    let Some(file) = store::load_one(db, id).await? else {
        return Ok(None);
    };
    let Some(file) = as_file(file)? else {
        return Ok(None);
    };
    let behind: Vec<Id> = sqlx::query_scalar(
        "with recursive back (id) as (
             select $1
             union
             select made.value from back
                 join entities as file on file.id = back.id
                 join json_each(file.data, '$.madeFrom') as made
         )
         select id from back where id <> $1
         union
         select copy.id from back
             join entities as file on file.id = back.id
             join entities as copy on copy.kind = 'asset'
                 and copy.data ->> 'sha256' = file.data ->> 'sha256'
         where copy.id <> $1 and copy.data ->> 'rights' = 'blocked'",
    )
    .bind(Id(id))
    .fetch_all(&mut *db)
    .await?;
    let mut all = Vec::new();
    for mut entity in store::load(db, &uuids::<Vec<_>>(behind))
        .await?
        .into_values()
    {
        // One that was deleted since still has the same person in it.
        entity.deleted = false;
        all.extend(as_file(entity)?);
    }
    Ok(Some((file, all)))
}

/// Takes the map of the screen out of what he says to Splicey, which is about the whole studio.
fn take_map(request: &mut JobRequest) -> Result<Option<Value>, Refusal> {
    if !SpliceyInput::is_for(request.r#type, &request.input) {
        return Ok(None);
    }
    if request.project_id.is_some() {
        let why = "Splicey is in no project, so leave out the project.";
        return Err(Refusal::invalid(why));
    }
    let map = SpliceyInput::take_map(&mut request.input);
    SpliceyInput::read(&request.input, map.as_ref())?;
    Ok(map)
}

/// What he shows Splicey has to be a picture that is there, and nothing private may be on his screen.
async fn check_shown(
    db: &mut SqliteConnection,
    input: &Fields,
    map: Option<&Value>,
) -> Result<(), ApiError> {
    if let Some(map) = map {
        policy::check_screen(db, map).await?;
    }
    let said = SpliceyInput::read(input, None)?;
    let shown = store::load(db, &said.context.pictures).await?;
    let is_picture = |id| {
        shown.get(id).is_some_and(|one| {
            one.kind == Kind::Asset
                && !one.deleted
                && one.data.get("media") == Some(&json!("image"))
        })
    };
    if !said.context.pictures.iter().all(is_picture) {
        return Err(Refusal::new("bad_reference", "That picture isn't in ALM any more.").into());
    }
    Ok(())
}

/// What he said belongs to no project yet, so no agent can read it.
async fn check_phrase(app: &App, request: &JobRequest) -> Result<(), ApiError> {
    if request.project_id.is_some() {
        return Err(Refusal::invalid("A memo is in no project, so leave out the project.").into());
    }
    let phrase = TranscribeInput::read(&request.input)?;
    media::memos::check_arrived(app, &phrase).await
}

/// Only the director says where to look, because an agent may repeat an address that a page told it. The
/// kit has to be there, in no other project than the job.
async fn check_icon(
    db: &mut SqliteConnection,
    author: &Author,
    request: &JobRequest,
) -> Result<(), ApiError> {
    if author.r#type == AuthorType::Agent {
        let why = "Only the director sends ALM to look for an icon.";
        return Err(Refusal::new("owner_decides", why).into());
    }
    let input = IconInput::read(&request.input)?;
    let kit = store::load_one(db, input.brand_id).await?;
    let kit = kit.filter(|kit| kit.kind == Kind::Brand && !kit.deleted);
    let gone = || Refusal::new("bad_reference", "That brand isn't in ALM any more.");
    if kit.ok_or_else(gone)?.project_id != request.project_id {
        return Err(Refusal::invalid("An icon is for a kit, so leave out the project.").into());
    }
    Ok(())
}

pub(crate) async fn live_project(
    db: &mut SqliteConnection,
    id: Uuid,
) -> Result<alm_core::data::Project, ApiError> {
    let gone = || Refusal::new("bad_reference", "That project isn't in ALM any more.");
    let entity = store::load_one(db, id)
        .await?
        .filter(|entity| !entity.deleted)
        .ok_or_else(gone)?;
    let Data::Project(project) = Data::parse(entity.kind, entity.data)? else {
        return Err(gone().into());
    };
    Ok(*project)
}

/// The job that learns what a stored file is and makes its copies.
pub(crate) fn derive(asset: Uuid, project_id: Option<Uuid>) -> JobRequest {
    JobRequest {
        id: Uuid::now_v7(),
        r#type: JobType::Derive,
        project_id,
        input: Fields::from_iter([("assetId".to_owned(), json!(asset))]),
    }
}

/// A new job, ready to store in somebody's change.
pub(crate) fn queued(request: JobRequest) -> Result<Snapshot, Refusal> {
    let job = Job::queued(request.r#type, request.input);
    snapshot(request.id, request.project_id, job)
}

fn snapshot(id: Uuid, project_id: Option<Uuid>, job: Job) -> Result<Snapshot, Refusal> {
    Ok(Snapshot {
        id,
        kind: Kind::Job,
        project_id,
        rev: 1,
        data: Data::from(job).to_fields()?,
        deleted: false,
    })
}

/// Adds a job inside a larger write.
pub(crate) async fn queue(
    write: &mut Write<'_>,
    author: &Author,
    request: JobRequest,
) -> Result<Entities, ApiError> {
    let label = format!("Queued a {} job", request.r#type.name());
    let snapshot = queued(request)?;
    Ok(write
        .record(NewChange::by_server(&label, author), vec![snapshot])
        .await?)
}

/// `POST /api/worker/claim`
pub(crate) async fn claim(
    State(app): Shared,
    Body(request): Body<ClaimRequest>,
) -> Result<Response, ApiError> {
    // Only the waiting is cut short. A look that is under way may be giving a job away.
    let end = Instant::now() + app.config.claim_wait;
    let mut stopped = pin!(app.stopped());
    loop {
        // Listen before looking, so a job queued in between still wakes this worker.
        let mut queued = pin!(app.job_queued.notified());
        queued.as_mut().enable();
        if let Some(claim) = try_claim(&app, &request).await? {
            return Ok(Json(claim).into_response());
        }
        // Nobody says so when the time of one that waits has come, and by then somebody may be waiting for it.
        let ready = match next_ready(&app, &request.types).await? {
            Some(wait) => end.min(Instant::now() + wait),
            None => end,
        };
        let is_over = tokio::select! {
            () = &mut stopped => true,
            () = queued => false,
            () = tokio::time::sleep_until(ready) => Instant::now() >= end,
        };
        if is_over {
            return Ok(StatusCode::NO_CONTENT.into_response());
        }
    }
}

/// How long until the next of these jobs may start that has been put off.
async fn next_ready(app: &App, types: &[JobType]) -> Result<Option<Duration>, sqlx::Error> {
    let types: Vec<&str> = types.iter().map(|wanted| wanted.name()).collect();
    let seconds: Option<f64> = sqlx::query_scalar(
        "select min(unixepoch(data ->> 'notBefore', 'subsec')) - $2 / 1e6 from entities
         where kind = 'job' and not deleted and data ->> 'status' = 'queued'
             and data ->> 'type' in (select value from json_each($1))
             and unixepoch(data ->> 'notBefore', 'subsec') * 1e6 > $2",
    )
    .bind(Jsonb(types))
    .bind(At(app.clock.now()))
    .fetch_one(&app.db.reader)
    .await?;
    // A moment more, so that it is ready when it is looked for.
    Ok(
        seconds
            .map(|seconds| Duration::from_secs_f64(seconds.max(0.0)) + Duration::from_millis(20)),
    )
}

/// Takes the oldest job that may go. `UUIDv7` ids sort by age.
///
/// Rules can change while a job waits, so one that may not go out any more fails here instead.
async fn try_claim(app: &App, request: &ClaimRequest) -> Result<Option<Claim>, ApiError> {
    let mut write = Write::begin(app).await?;
    let worker = Author::agent(&request.worker);
    let claim = loop {
        let now = write.now();
        let Some(id) = next_job(&mut write.tx, now, &request.types).await? else {
            break None;
        };
        let (entity, job) = load_job(&mut write.tx, id).await?;
        let allowed = may_go(&mut write.tx, entity.project_id, &job).await;
        let started = step(&mut write, id, "Started a job", &worker, Job::start).await?;
        match allowed {
            Ok(()) => {
                // The jobs that were refused first take nothing from this one's time.
                let now = write.now();
                let lease = lend(&mut write.tx, now, id, &request.worker).await?;
                let local =
                    policy::local(&mut write.tx, entity.project_id, job.r#type, &job.input).await?;
                let mut job = started;
                put_map_back(&mut write.tx, &mut job).await?;
                break Some(Claim { lease, job, local });
            }
            Err(ApiError::Refused(refusal)) => refuse(&mut write, id, &job, refusal).await?,
            Err(error) => return Err(error),
        }
    };
    write.commit().await?;
    if let Some(Claim { job, .. }) = &claim {
        log_job(job, "a job started");
    }
    Ok(claim)
}

/// Leaves out what a job is about, and what went wrong with it.
fn log_job(job: &Entity, happened: &'static str) {
    let job_type = job.data.get("type").and_then(Value::as_str);
    let attempt = job.data.get("attempt").and_then(Value::as_u64);
    tracing::info!(job = %job.id, job_type, attempt, "{happened}");
}

/// Gives the worker the map where the page had put it.
async fn put_map_back(db: &mut SqliteConnection, job: &mut Entity) -> Result<(), sqlx::Error> {
    let map: Option<Jsonb<Value>> =
        sqlx::query_scalar("select map from job_maps where job_id = $1")
            .bind(Id(job.id))
            .fetch_optional(db)
            .await?;
    let context = job.data.get_mut("input");
    let context = context.and_then(|input| input.get_mut("context")?.as_object_mut());
    if let (Some(map), Some(context)) = (map, context) {
        context.insert("map".to_owned(), map.0);
    }
    Ok(())
}

/// Whether a job may still go out. One that is out already has to be followed up, whatever the rules say.
async fn may_go(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    job: &Job,
) -> Result<(), ApiError> {
    check_engine(job.r#type, &job.input)?;
    if job.r#type.is_engine() && job.paid.is_some() {
        let name = job.r#type.name();
        let why = format!("A {name} job costs nothing, so it never goes out as a paid job.");
        return Err(Refusal::new("needs_approval", why).into());
    }
    let paid = job.paid.as_ref();
    if paid.is_some_and(|paid| paid.state == PaidState::Submitted) {
        return Ok(());
    }
    policy::check(db, project, job.r#type, &job.input).await?;
    check_heard(db, project, job.r#type, &job.input).await?;
    if job.r#type != JobType::Draw {
        return Ok(());
    }
    let provider = drawing::read(&job.input)?.recipe.provider;
    let then = job.people.iter().flat_map(|people| people.values());
    let then = then.flatten().copied().collect();
    policy::check_people(db, project, policy::People::default(), then, &provider).await
}

/// A paid job is ready once its credits are set aside, or when the provider has it already and
/// somebody has to follow up.
async fn next_job(
    db: &mut SqliteConnection,
    now: OffsetDateTime,
    types: &[JobType],
) -> Result<Option<Uuid>, sqlx::Error> {
    let types: Vec<&str> = types.iter().map(|wanted| wanted.name()).collect();
    let next: Option<Id> = sqlx::query_scalar(
        "select id from entities as job
         where kind = 'job' and data ->> 'status' = 'queued'
             and data ->> 'type' in (select value from json_each($1))
             and coalesce(unixepoch(data ->> 'notBefore', 'subsec') * 1e6 <= $2, true)
             and (data -> 'paid' is null
                 or data ->> 'type' not in ('previs', 'postfx', 'inspect', 'audio')
                     and (data ->> '$.paid.state' = 'submitted'
                         or data ->> '$.paid.state' = 'reserved' and not exists (
                             select 1 from entities as other
                             where other.kind = 'job' and other.data -> 'paid' is not null
                                 and other.data -> '$.paid.stoppedProvider' = 'true'
                                 and other.data ->> '$.paid.provider' = job.data ->> '$.paid.provider')))
         order by id limit 1",
    )
    .bind(Jsonb(types))
    .bind(At(now))
    .fetch_optional(db)
    .await?;
    Ok(next.map(Uuid::from))
}

/// Ends a job that the rules stopped after it was queued.
async fn refuse(
    write: &mut Write<'_>,
    id: Uuid,
    job: &Job,
    refusal: Refusal,
) -> Result<(), ApiError> {
    let author = Author::system("ALM");
    let error = refusal.message.into_owned();
    let (job_type, attempt) = (job.r#type.name(), job.attempt);
    tracing::warn!(job = %id, job_type, attempt, "a job can't go out");
    if job.paid.is_some() {
        return spending::refuse(write, id, &author, error).await;
    }
    step(write, id, "A job can't go out", &author, |job| {
        job.report(Outcome::Failed(error))
    })
    .await?;
    Ok(())
}

async fn lend(
    db: &mut SqliteConnection,
    now: OffsetDateTime,
    id: Uuid,
    worker: &str,
) -> Result<Uuid, sqlx::Error> {
    let lease = Uuid::now_v7();
    sqlx::query(
        "insert into job_leases (job_id, lease, worker, expires_at)
         values ($1, $2, $3, $4)
         on conflict (job_id) do update set
             lease = excluded.lease, worker = excluded.worker, expires_at = excluded.expires_at",
    )
    .bind(Id(id))
    .bind(Id(lease))
    .bind(worker)
    .bind(At(now + LEASE))
    .execute(db)
    .await?;
    Ok(lease)
}

/// Keeps a job with the worker that holds it, or says that it has gone.
pub(crate) async fn renew(
    db: &mut SqliteConnection,
    now: OffsetDateTime,
    id: Uuid,
    lease: Uuid,
) -> Result<(), ApiError> {
    let renewed =
        sqlx::query("update job_leases set expires_at = $3 where job_id = $1 and lease = $2")
            .bind(Id(id))
            .bind(Id(lease))
            .bind(At(now + LEASE))
            .execute(db)
            .await?;
    if renewed.rows_affected() == 0 {
        return Err(ApiError::LeaseLost);
    }
    Ok(())
}

/// `POST /api/worker/jobs/{id}`
pub(crate) async fn report(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<Uuid>,
    Body(report): Body<JobReport>,
) -> Result<Json<Entity>, ApiError> {
    let mut write = Write::begin(&app).await?;
    let now = write.now();
    renew(&mut write.tx, now, id, report.lease).await?;
    let (entity, job) = load_job(&mut write.tx, id).await?;
    check_report(&job, &report)?;
    let outcome = match report.status {
        ReportStatus::Running => Outcome::Running(report.progress),
        ReportStatus::Succeeded => Outcome::Succeeded(report.result),
        ReportStatus::Failed => Outcome::Failed(
            report
                .error
                .unwrap_or_else(|| "The worker didn't say what went wrong.".to_owned()),
        ),
        ReportStatus::Later => {
            let (Some(until), Some(why)) = (report.until, report.error) else {
                let why = "A job that waits needs `until`, and an `error` that says for what.";
                return Err(Refusal::invalid(why).into());
            };
            Outcome::Later(until, why)
        }
    };
    if job.status != JobStatus::Running {
        // The answer to the last report got lost, so the worker sent it again.
        return if job.status == outcome.status() {
            Ok(Json(entity))
        } else {
            Err(ApiError::LeaseLost)
        };
    }
    if matches!(outcome, Outcome::Running(None)) {
        write.commit().await?;
        return Ok(Json(entity));
    }
    let label = match report.status {
        ReportStatus::Running => "Job progress",
        ReportStatus::Succeeded => "Finished a job",
        ReportStatus::Failed => "A job failed",
        ReportStatus::Later => "A job waits",
    };
    let entity = step(&mut write, id, label, &author, |job| job.report(outcome)).await?;
    write.commit().await?;
    match report.status {
        ReportStatus::Running => {}
        ReportStatus::Succeeded => log_job(&entity, "a job succeeded"),
        ReportStatus::Failed => log_job(&entity, "a job failed"),
        ReportStatus::Later => log_job(&entity, "a job waits"),
    }
    Ok(Json(entity))
}

/// `POST /api/worker/jobs/{id}/said`
///
/// Goes to the pages that listen right now and is stored nowhere. The answer itself is the job's result.
pub(crate) async fn said(
    State(app): Shared,
    Path(id): Path<Uuid>,
    Body(request): Body<SaidRequest>,
) -> Result<StatusCode, ApiError> {
    let is_theirs: bool = sqlx::query_scalar(
        "select exists (select 1 from job_leases join entities on id = job_id
             where job_id = $1 and lease = $2 and expires_at > $3
                 and data ->> 'status' = 'running')",
    )
    .bind(Id(id))
    .bind(Id(request.lease))
    .bind(At(app.clock.now()))
    .fetch_one(&app.db.reader)
    .await?;
    if !is_theirs {
        return Err(ApiError::LeaseLost);
    }
    let SaidRequest { reply, doing, .. } = request;
    // It fails when no page is listening, and then nobody misses it.
    drop(app.said.send(Said {
        job_id: id,
        reply,
        doing,
    }));
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /api/worker/jobs/{id}/pictures`
///
/// A drawing can use pictures that weren't there when it was checked, such as the empty set or the
/// frame before. Each passes the same rules as one in its recipe, right before it goes out. If the
/// drawing itself may not go any more, that is the answer.
pub(crate) async fn pictures(
    State(app): Shared,
    Path(id): Path<Uuid>,
    Body(request): Body<PicturesRequest>,
) -> Result<Json<Pictures>, ApiError> {
    let mut db = app.db.begin().await?;
    renew(&mut db, app.clock.now(), id, request.lease).await?;
    let (entity, job) = load_job(&mut db, id).await?;
    let makes = matches!(
        job.r#type,
        JobType::Mockup | JobType::Develop | JobType::Proof
    );
    let draws = makes || matches!(job.r#type, JobType::Draw | JobType::Place);
    if !draws || job.status != JobStatus::Running {
        return Err(
            Refusal::invalid("Only a drawing that is under way takes pictures along.").into(),
        );
    }
    may_go(&mut db, entity.project_id, &job).await?;
    let known = store::load(&mut db, &request.asset_ids).await?;
    let theirs = if makes {
        making::pictures(&mut db, entity.project_id, &job.input, &request.asset_ids).await?
    } else {
        BTreeSet::new()
    };
    let mut asset_ids = Vec::new();
    for picture in request.asset_ids {
        let is_there = known.get(&picture).is_some_and(|asset| {
            asset.kind == Kind::Asset && !asset.deleted && (!makes || theirs.contains(&picture))
        });
        if !is_there {
            continue;
        }
        match may_go_along(&mut db, entity.project_id, &job, picture).await {
            Ok(()) => asset_ids.push(picture),
            Err(ApiError::Refused(_)) => {}
            Err(error) => return Err(error),
        }
    }
    db.commit().await?;
    Ok(Json(Pictures { asset_ids }))
}

/// Whether a picture may leave with a job, as if the job had named it from the start.
async fn may_go_along(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    job: &Job,
    picture: Uuid,
) -> Result<(), ApiError> {
    let mut with_it = job.clone();
    if job.r#type == JobType::Draw {
        let mut input = drawing::read(&job.input)?;
        input.recipe.reference_asset_ids.push(picture);
        with_it.input = drawing::to_fields(&input)?;
    } else {
        with_it.input.insert("picture".to_owned(), json!(picture));
        // For the jobs about somebody or a kit, the list of what they may take says it already.
        if job.r#type == JobType::Place {
            drawing::check_references(db, project, &[picture]).await?;
        }
    }
    may_go(db, project, &with_it).await
}

fn check_report(job: &Job, report: &JobReport) -> Result<(), Refusal> {
    if job.paid.is_some() && report.status != ReportStatus::Running {
        return Err(Refusal::new(
            "paid_job",
            "Report how a paid job ended to its `paid` endpoint, with what it cost.",
        ));
    }
    if job.r#type == JobType::Quote && report.status == ReportStatus::Succeeded {
        return spending::check_prices(&job.input, report.result.as_ref());
    }
    if report.status == ReportStatus::Succeeded {
        return engine::check_result(job.r#type, report.result.as_ref());
    }
    Ok(())
}

/// Takes jobs back from workers that went quiet, once a second until the server stops.
pub(crate) async fn reclaim_lost(app: Weak<App>) {
    loop {
        pause(&app, Duration::from_secs(1)).await;
        let Some(app) = app.upgrade().filter(|app| !app.is_stopping()) else {
            return;
        };
        if app.db.is_damaged() {
            continue;
        }
        if let Err(error) = look_after(&app).await {
            let class = diagnostics::class(&error);
            tracing::error!(%error, error_class = class, "could not check on jobs and approvals");
        }
    }
}

/// Takes jobs back from workers that went quiet, and ends approvals whose time is up.
pub(crate) async fn look_after(app: &Arc<App>) -> Result<(), ApiError> {
    let checked = async {
        reclaim(app).await?;
        spending::expire(app).await
    };
    checked.await.inspect_err(|error| {
        if let ApiError::Database(error) = error {
            app.db.note(error);
        }
    })
}

async fn reclaim(app: &Arc<App>) -> Result<(), ApiError> {
    const LOST: &str = "select id from entities join job_leases on job_id = id
        where kind = 'job' and data ->> 'status' = 'running' and expires_at < $2
            and data ->> 'type' in (select value from json_each($1))";
    // Look without the lock first, because there is nearly always nothing to do.
    let lost: Vec<Id> = sqlx::query_scalar(LOST)
        .bind(Jsonb(JobType::names()))
        .bind(At(app.clock.now()))
        .fetch_all(&app.db.reader)
        .await?;
    if lost.is_empty() {
        return Ok(());
    }
    let mut write = Write::begin(app).await?;
    let lost: Vec<Id> = sqlx::query_scalar(LOST)
        .bind(Jsonb(JobType::names()))
        .bind(At(write.now()))
        .fetch_all(&mut *write.tx)
        .await?;
    for Id(id) in lost {
        sqlx::query("delete from job_leases where job_id = $1")
            .bind(Id(id))
            .execute(&mut *write.tx)
            .await?;
        let system = Author::system("ALM");
        let (_, job) = load_job(&mut write.tx, id).await?;
        // The one before may have ended an approval whose time was up, and this one with it.
        if job.status != JobStatus::Running {
            continue;
        }
        if job.paid.is_some() {
            spending::lose_worker(&mut write, id, &system).await?;
            continue;
        }
        step(
            &mut write,
            id,
            "A worker went quiet",
            &system,
            Job::lose_worker,
        )
        .await?;
    }
    write.commit().await?;
    Ok(())
}

pub(crate) async fn load_job(
    db: &mut SqliteConnection,
    id: Uuid,
) -> Result<(Entity, Job), ApiError> {
    let entity = store::load_one(db, id).await?.ok_or(ApiError::NotFound)?;
    let Data::Job(job) = Data::parse(entity.kind, entity.data.clone())? else {
        return Err(ApiError::NotFound);
    };
    Ok((entity, *job))
}

/// Moves a job one step and records it like any other change.
async fn step(
    write: &mut Write<'_>,
    id: Uuid,
    label: &str,
    author: &Author,
    change: impl FnOnce(&mut Job) -> Result<(), Refusal>,
) -> Result<Entity, ApiError> {
    step_all(write, id, label, author, change)
        .await?
        .into_iter()
        .find(|entity| entity.id == id)
        .ok_or(ApiError::NotFound)
}

/// The job after its step, and the takes and drafts that ended with it.
async fn step_all(
    write: &mut Write<'_>,
    id: Uuid,
    label: &str,
    author: &Author,
    change: impl FnOnce(&mut Job) -> Result<(), Refusal>,
) -> Result<Vec<Entity>, ApiError> {
    let (entity, mut job) = load_job(&mut write.tx, id).await?;
    change(&mut job)?;
    let take = drawing::ended_take(&mut write.tx, &job).await?;
    let drafts = stopped_drafts(&mut write.tx, entity.project_id, &job).await?;
    let data: Fields = Data::from(job).write_over(&entity.data)?;
    let next = Snapshot {
        rev: entity.rev + 1,
        data,
        ..store::snapshot(entity)
    };
    let written = write
        .record(
            NewChange::by_server(label, author),
            [next].into_iter().chain(take).chain(drafts).collect(),
        )
        .await?;
    Ok(written.entities)
}

/// The drafts, or the script, nobody goes on with after their job was stopped. Otherwise they look like they are
/// still being written, for ever.
async fn stopped_drafts(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    job: &Job,
) -> Result<Vec<Snapshot>, ApiError> {
    if !matches!(job.r#type, JobType::Pitch | JobType::Write) || job.status != JobStatus::Cancelled
    {
        return Ok(Vec::new());
    }
    let ids = sqlx::query_scalar(
        "select id from entities
         where kind = 'pitch' and project_id = $1 and not deleted
             and data -> 'round' = $2 and data ->> 'status' = 'writing'",
    )
    .bind(project.map(Id))
    .bind(job.input.get("round").map(Jsonb))
    .fetch_all(&mut *db)
    .await?;
    let ids: Vec<Uuid> = uuids(ids);
    let mut stopped = Vec::with_capacity(ids.len());
    for stored in store::load(db, &ids).await?.into_values() {
        let Data::Pitch(mut pitch) = Data::parse(stored.kind, stored.data.clone())? else {
            continue;
        };
        pitch.status = PitchStatus::Failed;
        "Stopped before it was done.".clone_into(&mut pitch.why);
        stopped.push(Snapshot {
            rev: stored.rev + 1,
            data: Data::from(*pitch).write_over(&stored.data)?,
            ..store::snapshot(stored)
        });
    }
    Ok(stopped)
}
