//! Money over HTTP. `alm_core::spending` decides every move. This loads an account, asks it, and
//! stores what changed with the takes it touches, all in one change.

use std::collections::{BTreeMap, BTreeSet};

use alm_core::author::AuthorType;
use alm_core::change::Snapshot;
use alm_core::data::spending::{Approval, ApprovalStatus, PaidState};
use alm_core::data::{
    Asset, Beat, Data, Kind, Recipe, Take, library::Sha256Hex, production::TakeStatus,
};
use alm_core::job::{Job, JobStatus, JobType};
use alm_core::spending::{
    Account, Decision, GenerateInput, Money, QuoteInput, QuoteItem, QuoteResult, Settlement, Step,
    Subject, TURNED_DOWN, canonical_prompt, check_amount, release, target,
};
use alm_core::{Author, Fields, Refusal, newer};
use alm_protocol::{
    ApprovalRequest, DecideRequest, Entities, Entity, JobRequest, MoreJobs, PaidReport,
    QuoteRequest, SettleRequest,
};
use axum::extract::{Path, State};
use axum::{Extension, Json};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sqlx::SqliteConnection;
use sqlx::types::Json as Jsonb;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::access::ByHand;
use crate::clock::Clock;
use crate::db::{At, Id, uuids};
use crate::error::{ApiError, Body, check_text};
use crate::store::{self, EntityRow, NewChange, Write};
use crate::{App, Shared, jobs, policy, recovery};

/// How long a request stands when nobody says.
const LASTS: Duration = Duration::days(7);

/// A file isn't the one that the director said yes to. It is for the job's `referenceChanged` too.
const REFERENCE_CHANGED: &str = "reference_changed";

/// A filter turned the shot or the line down after the yes that would pay for this.
const NEEDS_NEW_YES: &str = "turned_down";

/// `POST /api/quotes`
pub(crate) async fn quote(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Body(request): Body<QuoteRequest>,
) -> Result<Json<Entities>, ApiError> {
    let job = JobRequest {
        id: request.id,
        r#type: JobType::Quote,
        project_id: Some(request.project_id),
        input: fields(json!({ "items": request.items }))?,
    };
    Ok(Json(jobs::start(&app, &author, job, None).await?))
}

/// `POST /api/approvals`
pub(crate) async fn request(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Body(request): Body<ApprovalRequest>,
) -> Result<Json<Entities>, ApiError> {
    Ok(Json(ask(&app, &author, request).await?))
}

/// Turns a finished quote into a request that waits for the director.
pub(crate) async fn ask(
    app: &App,
    author: &Author,
    request: ApprovalRequest,
) -> Result<Entities, ApiError> {
    let mut write = Write::begin(app).await?;
    let quote = Quote::load(&mut write.tx, request.quote_id).await?;
    if let Some(first) = store::first_revision(&mut write.tx, request.id).await? {
        let is_same = quote.used_by(&mut write.tx).await? == Some(request.id)
            && first.get("capCenticredits") == Some(&json!(request.cap_centicredits))
            && first.get("reason") == Some(&json!(request.reason));
        if !is_same {
            return Err(Refusal::new(
                "id_reused",
                "That id already belongs to something else, so nothing was asked for.",
            )
            .into());
        }
        let open = Open::load(&mut write.tx, request.id).await?;
        return open.unchanged(&mut write.tx).await;
    }
    recovery::check_thawed(&mut write.tx).await?;
    if quote.used_by(&mut write.tx).await?.is_some() {
        return Err(quote_used());
    }
    check_amount(request.cap_centicredits)?;
    let provider = quote.provider()?;
    let total = quote.prices.total(&provider)?;
    if request.cap_centicredits < total.hundredths() {
        let message = format!("The cap has to cover the quote, which is {total}.");
        return Err(Refusal::new("over_cap", message).into());
    }
    let now = write.now();
    let expires_at = request.expires_at.unwrap_or(now + LASTS);
    if expires_at <= now {
        return Err(
            Refusal::invalid("The approval would run out before the director sees it.").into(),
        );
    }
    let label = format!(
        "Asked for up to {} on {provider}",
        Money::at(&provider, request.cap_centicredits)
    );
    let (shot_ids, beat_ids) = quote.subjects();
    let basis = match request.basis {
        Some(basis) => basis,
        None => format!(
            "The board as of change {}",
            store::head(&mut write.tx).await?
        ),
    };
    let approval = Approval {
        provider,
        shot_ids: shot_ids.into_iter().collect(),
        beat_ids: beat_ids.into_iter().collect(),
        standing: false,
        cap_centicredits: request.cap_centicredits,
        basis,
        status: ApprovalStatus::Requested,
        expires_at,
        reserved_centicredits: 0,
        spent_centicredits: 0,
        reason: request.reason,
        words: None,
    };
    let mut open = Open::new(request.id, Some(quote.project), approval);
    open.add(&mut write.tx, &quote).await?;
    let entities = open.store(&mut write, &label, author).await?;
    write.commit().await?;
    Ok(entities)
}

/// `POST /api/approvals/{id}/jobs`
pub(crate) async fn more(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<Uuid>,
    Body(request): Body<MoreJobs>,
) -> Result<Json<Entities>, ApiError> {
    Ok(Json(add_quote(&app, &author, id, request.quote_id).await?))
}

/// Starts a fresh quote's takes with what is left of an approval.
pub(crate) async fn add_quote(
    app: &App,
    author: &Author,
    approval: Uuid,
    quote: Uuid,
) -> Result<Entities, ApiError> {
    let mut write = Write::begin(app).await?;
    let mut open = Open::load(&mut write.tx, approval).await?;
    let quote = Quote::load(&mut write.tx, quote).await?;
    match quote.used_by(&mut write.tx).await? {
        Some(used) if used == approval => return open.unchanged(&mut write.tx).await,
        Some(_) => return Err(quote_used()),
        None => {}
    }
    recovery::check_thawed(&mut write.tx).await?;
    open.account.expire(write.now());
    if open.account.approval.status == ApprovalStatus::Requested {
        let why = "The director hasn't said yes to that approval yet.";
        return Err(Refusal::new("needs_approval", why).into());
    }
    let targets: Vec<Uuid> = quote.items.iter().map(|item| item.subject.id()).collect();
    if is_turned_down(&mut write.tx, approval, &targets).await? {
        return Err(Refusal::new("needs_approval", TURNED_DOWN).into());
    }
    open.add(&mut write.tx, &quote).await?;
    open.check_people(&mut write.tx, Some(quote.project))
        .await?;
    let mut entities = open.store(&mut write, "Queued more takes", author).await?;
    // An agent that adds one follows it up itself.
    if author.r#type == AuthorType::Owner {
        see_through(
            &mut write,
            &open,
            (quote.id, quote.project),
            author,
            &mut entities,
        )
        .await?;
    }
    write.commit().await?;
    Ok(entities)
}

/// Whether a provider's filter has turned one of these shots or lines down since the director said yes to this approval.
/// Sending the same again gets the same answer, and another model or other words are something they haven't seen yet.
async fn is_turned_down(
    db: &mut SqliteConnection,
    approval: Uuid,
    targets: &[Uuid],
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "select exists (
             select 1 from entities job
             where job.kind = 'job' and job.data ->> '$.paid.moderation' is not null
                 and coalesce(job.data ->> '$.input.shotId', job.data ->> '$.input.beatId')
                     in (select value from json_each($1))
                 and (select min(seq) from revisions
                      where entity_id = job.id and data ->> '$.paid.moderation' is not null)
                     > (select min(seq) from revisions
                        where entity_id = $2 and data ->> 'status' = 'approved'))",
    )
    .bind(Jsonb(targets))
    .bind(Id(approval))
    .fetch_one(db)
    .await
}

/// Writes each prompt of a quote the way it is going to be sent, before anybody sees it or puts a price on it.
pub(crate) fn tidy_prompts(r#type: JobType, input: &mut Fields) {
    let items = (r#type == JobType::Quote).then_some(input);
    let items = items.and_then(|input| input.get_mut("items")?.as_array_mut());
    for item in items.into_iter().flatten() {
        let is_spoken = item.get("beatId").is_some_and(|beat| !beat.is_null());
        if let Some(Value::String(prompt)) = item.pointer_mut("/recipe/prompt") {
            *prompt = canonical_prompt(prompt, is_spoken);
        }
    }
}

/// Has the worker wait for the takes of a quote, look at them and make the first cut. It starts in
/// the same transaction as the takes, so nobody has to keep a page open for it.
async fn see_through(
    write: &mut Write<'_>,
    open: &Open,
    (quote, project): (Uuid, Uuid),
    author: &Author,
    entities: &mut Entities,
) -> Result<(), ApiError> {
    let is_take = |job: &Job| {
        job.input.get("quoteId") == Some(&json!(quote)) && job.input.contains_key("shotId")
    };
    if !open.account.jobs.values().any(is_take) {
        return Ok(());
    }
    let input = fields(json!({ "approvalId": open.id, "quoteId": quote }))?;
    let job = Data::from(Job::queued(JobType::Produce, input));
    let snapshot = Snapshot {
        id: Uuid::now_v7(),
        kind: Kind::Job,
        project_id: Some(project),
        rev: 1,
        data: job.to_fields()?,
        deleted: false,
    };
    let change = NewChange::by_server("Queued a produce job", author);
    let started = write.record(change, vec![snapshot]).await?;
    entities.seq = started.seq;
    entities.entities.extend(started.entities);
    Ok(())
}

/// `POST /api/approvals/{id}/decide`
pub(crate) async fn decide(
    _: ByHand,
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<Uuid>,
    Body(request): Body<DecideRequest>,
) -> Result<Json<Entities>, ApiError> {
    let mut write = Write::begin(&app).await?;
    recovery::check_thawed(&mut write.tx).await?;
    let mut open = Open::load(&mut write.tx, id).await?;
    open.account.expire(write.now());
    let is_new = open.account.approval.status == ApprovalStatus::Requested;
    open.account
        .decide(request.decision, request.cap_centicredits)?;
    if is_new {
        open.account.approval.words = request.words;
    }
    if is_new && request.decision == Decision::Approved {
        open.refuse_unsettled(&mut write.tx).await?;
    }
    if request.decision == Decision::Approved {
        let project = open.project;
        open.check_people(&mut write.tx, project).await?;
    }
    let approval = &open.account.approval;
    let label = match request.decision {
        Decision::Approved => format!(
            "Approved up to {} on {}",
            Money::at(&approval.provider, approval.cap_centicredits),
            approval.provider
        ),
        Decision::Declined => format!("Declined spending on {}", approval.provider),
    };
    let mut entities = open.store(&mut write, &label, &author).await?;
    // A request has the takes of one quote, and belongs to its project.
    let quote = open
        .account
        .jobs
        .values()
        .find_map(|job| job.input.get("quoteId")?.as_str()?.parse().ok());
    if let (Some(quote), Some(project)) = (quote, open.project)
        && is_new
        && request.decision == Decision::Approved
    {
        see_through(&mut write, &open, (quote, project), &author, &mut entities).await?;
    }
    write.commit().await?;
    Ok(Json(entities))
}

/// `POST /api/jobs/{id}/settle`
pub(crate) async fn settle(
    _: ByHand,
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<Uuid>,
    Body(request): Body<SettleRequest>,
) -> Result<Json<Entities>, ApiError> {
    let mut write = Write::begin(&app).await?;
    let mut open = Open::of_job(&mut write.tx, id).await?;
    let charged = request.charged_centicredits;
    let was_unknown = open.state(id) == Some(PaidState::Unknown);
    open.account.settle_unknown(id, charged)?;
    let voiced = if was_unknown {
        open.place_voice(&mut write.tx, id).await?
    } else {
        None
    };
    let cost = Money::at(&open.account.approval.provider, charged);
    let label = format!("Settled an unclear take at {cost}");
    let target = open.account.jobs.get(&id).and_then(target);
    let mut entities = open.store(&mut write, &label, &author).await?;
    if let Some(target) = target {
        let freed = let_go_on(&mut write, target, &label, &author).await?;
        entities.entities.extend(freed);
        entities.seq = store::head(&mut write.tx).await?;
    }
    if let Some(beat) = voiced {
        let voiced = record_voice(&mut write, &author, beat).await?;
        entities.seq = voiced.seq;
        entities.entities.extend(voiced.entities);
    }
    write.commit().await?;
    Ok(Json(entities))
}

/// Gives every take that waited for this shot or line its turn, whoever its provider is.
async fn let_go_on(
    write: &mut Write<'_>,
    target: Uuid,
    label: &str,
    author: &Author,
) -> Result<Vec<Entity>, ApiError> {
    let approvals: Vec<Id> = sqlx::query_scalar(
        "select distinct data ->> '$.paid.approvalId' from entities
         where kind = 'job' and data ->> '$.paid.state' = 'approved'
             and coalesce(data ->> '$.input.shotId', data ->> '$.input.beatId') = $1",
    )
    .bind(Id(target))
    .fetch_all(&mut *write.tx)
    .await?;
    let mut done = Vec::new();
    for Id(approval) in approvals {
        let mut open = Open::load(&mut write.tx, approval).await?;
        let saved = open.save(write, label, author).await?;
        done.extend(saved.map_or_default(|saved| saved.entities));
    }
    Ok(done)
}

/// `POST /api/providers/{provider}/resume`
pub(crate) async fn resume(
    _: ByHand,
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(provider): Path<String>,
) -> Result<Json<Entities>, ApiError> {
    check_text(&json!(provider))?;
    let mut write = Write::begin(&app).await?;
    let approvals: Vec<Id> = sqlx::query_scalar(
        "select id from entities
         where kind = 'approval' and data ->> 'provider' = $1 and id in (
             select data ->> '$.paid.approvalId' from entities
             where kind = 'job' and data -> '$.paid.stoppedProvider' = 'true')
         order by id",
    )
    .bind(&provider)
    .fetch_all(&mut *write.tx)
    .await?;
    let label = format!("Let {provider} go on");
    let mut done = BTreeMap::new();
    // The last stop to go lets the next job out.
    for Id(approval) in approvals {
        let mut open = Open::load(&mut write.tx, approval).await?;
        open.account.resume();
        let entities = open.save(&mut write, &label, &author).await?;
        let entities = entities.map_or_default(|done| done.entities);
        done.extend(entities.into_iter().map(|entity| (entity.id, entity)));
    }
    // A job that was ready before the stop hasn't changed, and a worker may be waiting for it.
    write.wake_workers();
    let seq = store::head(&mut write.tx).await?;
    write.commit().await?;
    let entities = done.into_values().collect();
    Ok(Json(Entities { seq, entities }))
}

/// `POST /api/worker/jobs/{id}/paid`
pub(crate) async fn report(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<Uuid>,
    Body(PaidReport { lease, step }): Body<PaidReport>,
) -> Result<Json<Entity>, ApiError> {
    let mut write = Write::begin(&app).await?;
    let now = write.now();
    jobs::renew(&mut write.tx, now, id, lease).await?;
    let mut open = Open::of_job(&mut write.tx, id).await?;
    let (step, refused) = open.look_over(&mut write.tx, id, step).await?;
    let input = open.account.jobs.get(&id).map(|job| &job.input);
    let is_voice = input.is_some_and(|input| input.contains_key("beatId"));
    let label = label(&step, if is_voice { "voice" } else { "take" });
    let was_running = open.is_running(id);
    if refused.as_ref().is_some_and(|no| no.code == NEEDS_NEW_YES) {
        open.account.turn_away(id);
    }
    let verdict = open.step(&mut write.tx, &app.clock, id, step).await?;
    let voiced = if was_running {
        open.place_voice(&mut write.tx, id).await?
    } else {
        None
    };
    open.store(&mut write, &label, &author).await?;
    if let Some(beat) = voiced {
        record_voice(&mut write, &author, beat).await?;
    }
    let job = store::load_one(&mut write.tx, id).await?;
    write.commit().await?;
    let job = job.ok_or(ApiError::NotFound)?;
    refused.map_or(verdict, Err).map_err(|refusal| {
        if refusal.code == "job_state" {
            ApiError::LeaseLost
        } else {
            refusal.into()
        }
    })?;
    Ok(Json(job))
}

/// A step of its own, so the director can take it back. Money can't be undone.
async fn record_voice(
    write: &mut Write<'_>,
    author: &Author,
    beat: Snapshot,
) -> Result<Entities, sqlx::Error> {
    let change = NewChange::by_server("Voiced a line", author);
    write.record(change, vec![beat]).await
}

fn label(step: &Step, what: &str) -> String {
    match step {
        Step::Submitting {} => format!("Sending a {what} to its provider"),
        Step::Accepted { .. } => "The provider took a job".to_owned(),
        Step::Settled {
            outcome: Settlement::Succeeded,
            ..
        } => format!("A {what} arrived"),
        Step::Settled { .. } | Step::Unsent { .. } => format!("A {what} failed"),
        Step::Unclear { .. } => format!("Lost track of a {what}"),
    }
}

/// Refuses when what would go out isn't what the director saw the price of, word for word and file by file. Nothing
/// changes a quote or a job from outside, so this only finds a mistake of ours, and before it costs anything.
async fn check_priced(db: &mut SqliteConnection, input: &GenerateInput) -> Result<(), ApiError> {
    let (_, quote) = jobs::load_job(db, input.quote_id()).await?;
    let QuoteInput { items } = read(quote.input)?;
    let QuoteResult {
        reference_hashes, ..
    } = read(quote.result.unwrap_or_default())?;
    let recipe = Recipe {
        cost_centicredits: None,
        ..input.recipe().clone()
    };
    let is_priced = items.iter().enumerate().any(|(index, item)| {
        let hashes = reference_hashes.as_ref().and_then(|all| all.get(index));
        let is_same_recipe = Recipe {
            cost_centicredits: None,
            ..item.recipe.clone()
        } == recipe;
        // One from before that was written down is for no files that anybody could name.
        let has_files = !item.recipe.reference_asset_ids.is_empty();
        let is_same_files = hashes.map_or_else(
            || !has_files && input.reference_hashes().is_empty(),
            |hashes| hashes == input.reference_hashes(),
        );
        item.subject == input.subject() && is_same_recipe && is_same_files
    });
    if is_priced {
        return Ok(());
    }
    let why = "This take isn't what was priced any more, so nothing was sent. Ask for a new price.";
    Err(Refusal::new(REFERENCE_CHANGED, why).into())
}

/// Refuses when a file that a job would send is gone, is another one than was priced, or turned silent since. The
/// worker looks too, and has the files by then. A clip can turn silent in between, and the one with sound on the
/// worker's disk must not go.
async fn check_files(db: &mut SqliteConnection, input: &GenerateInput) -> Result<(), ApiError> {
    let ids = &input.recipe().reference_asset_ids;
    let found = store::load(db, ids).await?;
    for id in ids {
        let Some(asset) = found
            .get(id)
            .filter(|entity| entity.kind == Kind::Asset && !entity.deleted)
        else {
            let why = "A file this take uses isn't in the library any more, so nothing was sent.";
            return Err(Refusal::new(REFERENCE_CHANGED, why).into());
        };
        let asset: Asset = read(asset.data.clone())?;
        let priced = input.reference_hashes().get(id).map(String::as_str);
        let copy = asset.derived.proxy.as_ref().map(Sha256Hex::as_str);
        // Nobody could say whether this is what the director said yes to.
        if priced.is_none() {
            let why = "Nobody wrote down which file this take was priced with, so nothing was sent. Ask for a new price.";
            return Err(Refusal::new(REFERENCE_CHANGED, why).into());
        }
        // Only its copy without sound may go, and only if that is what was priced.
        let is_silenced = asset.silent_only && (copy.is_none() || priced != copy);
        // A copy that was made again since is another file, however alike the two look.
        let is_another = priced != copy && priced != Some(asset.sha256.as_str());
        if is_silenced || is_another {
            let why = "A file this take uses changed after it was priced, so nothing was sent. Ask for a new price.";
            return Err(Refusal::new(REFERENCE_CHANGED, why).into());
        }
    }
    Ok(())
}

/// One provider job can't pay for two takes.
async fn check_unclaimed(
    db: &mut SqliteConnection,
    (job, provider): (Uuid, &str),
    provider_job_id: &str,
) -> Result<(), ApiError> {
    let taken: bool = sqlx::query_scalar(
        "select exists (
             select 1 from entities
             where kind = 'job' and id <> $1 and data ->> '$.paid.provider' = $2
                 and data ->> '$.paid.providerJobId' = $3)",
    )
    .bind(Id(job))
    .bind(provider)
    .bind(provider_job_id)
    .fetch_one(db)
    .await?;
    if taken {
        return Err(Refusal::new(
            "provider_job",
            "Another take already has that provider job, so this one's is unclear.",
        )
        .into());
    }
    Ok(())
}

/// A take or a voice isn't done until its file is here, in its own project or the studio.
async fn check_arrived(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    result: Option<&Fields>,
) -> Result<(), ApiError> {
    let asset = match asset_in(result) {
        Some(id) => store::load_one(db, id).await?,
        None => None,
    };
    let is_here = asset.is_some_and(|asset| {
        let is_ours = asset.project_id.is_none() || asset.project_id == project;
        asset.kind == Kind::Asset && !asset.deleted && is_ours
    });
    if is_here {
        return Ok(());
    }
    Err(Refusal::invalid("Upload the file to this project first, then report its assetId.").into())
}

pub(crate) fn asset_in(result: Option<&Fields>) -> Option<Uuid> {
    result?.get("assetId")?.as_str()?.parse().ok()
}

/// Puts a paid job whose worker went quiet where it is safe.
pub(crate) async fn lose_worker(
    write: &mut Write<'_>,
    job: Uuid,
    author: &Author,
) -> Result<(), ApiError> {
    let mut open = Open::of_job(&mut write.tx, job).await?;
    open.account.lose_worker(job)?;
    open.store(write, "A worker went quiet", author).await?;
    Ok(())
}

/// Ends a claimed job that turns out not to be allowed out.
pub(crate) async fn refuse(
    write: &mut Write<'_>,
    job: Uuid,
    author: &Author,
    error: String,
) -> Result<(), ApiError> {
    let mut open = Open::of_job(&mut write.tx, job).await?;
    let step = Step::Unsent {
        error,
        reference_changed: false,
        moderation: None,
    };
    open.account.report(job, step, true)?;
    open.store(write, "A take can't go out", author).await?;
    Ok(())
}

/// The database came back from a backup. Nothing that was allowed before may still go out, and any job that
/// wasn't over may have been sent and charged since.
pub(crate) async fn freeze(app: &App) -> Result<(), ApiError> {
    let mut write = Write::begin(app).await?;
    let approvals: Vec<Id> =
        sqlx::query_scalar("select id from entities where kind = 'approval' order by id")
            .fetch_all(&mut *write.tx)
            .await?;
    let (mut changed, mut takes) = (Vec::new(), Takes::default());
    for Id(id) in approvals {
        let mut open = Open::load(&mut write.tx, id).await?;
        open.account.after_restore();
        changed.extend(open.changes(&mut write.tx, &mut takes).await?);
    }
    if !changed.is_empty() {
        let author = Author::system("ALM");
        let change = NewChange::by_server("Came back from a backup", &author);
        write.record(change, changed).await?;
    }
    write.commit().await?;
    Ok(())
}

/// Ends approvals whose time is up.
pub(crate) async fn expire(app: &App) -> Result<(), ApiError> {
    const DUE: &str = "select id from entities
        where kind = 'approval' and data ->> 'status' in ('requested', 'approved')
            and unixepoch(data ->> 'expiresAt', 'subsec') * 1e6 <= $1";
    let due: Vec<Id> = sqlx::query_scalar(DUE)
        .bind(At(app.clock.now()))
        .fetch_all(&app.db.reader)
        .await?;
    if due.is_empty() {
        return Ok(());
    }
    let mut write = Write::begin(app).await?;
    let due: Vec<Id> = sqlx::query_scalar(DUE)
        .bind(At(write.now()))
        .fetch_all(&mut *write.tx)
        .await?;
    for Id(id) in due {
        let mut open = Open::load(&mut write.tx, id).await?;
        open.store(&mut write, "An approval ran out", &Author::system("ALM"))
            .await?;
    }
    write.commit().await?;
    Ok(())
}

/// What a quote has to be before a worker prices it: one provider, and things that exist.
pub(crate) async fn check_quote(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    input: &Fields,
) -> Result<(), ApiError> {
    if project.is_none() {
        return Err(Refusal::invalid("A quote has to belong to a project.").into());
    }
    let QuoteInput { items } = read_strictly(input.clone())?;
    let mut providers: Vec<&str> = items.iter().map(|item| &*item.recipe.provider).collect();
    providers.dedup();
    if !matches!(*providers, [provider] if !provider.trim().is_empty()) {
        return Err(
            Refusal::invalid("A quote needs at least one take, all on one provider.").into(),
        );
    }
    let wanted: Vec<(Kind, Uuid)> = items
        .iter()
        .flat_map(|item| {
            let subject = match item.subject {
                Subject::Shot(shot) => (Kind::Shot, shot),
                Subject::Beat(beat) => (Kind::Beat, beat),
            };
            let files = item.recipe.reference_asset_ids.iter();
            files.map(|id| (Kind::Asset, *id)).chain([subject])
        })
        .collect();
    let ids: Vec<Uuid> = wanted.iter().map(|(_, id)| *id).collect();
    let found = store::load(db, &ids).await?;
    let unsettled = unsettled(db, &ids).await?;
    if !unsettled.is_empty() {
        return Err(not_settled(&unsettled).into());
    }
    for (kind, id) in wanted {
        if !found
            .get(&id)
            .is_some_and(|entity| entity.kind == kind && !entity.deleted)
        {
            let message = format!("That {kind} isn't in ALM any more.");
            return Err(Refusal::new("bad_reference", message).into());
        }
    }
    Ok(())
}

/// Which of these shots and lines have a paid job that may have been charged while nobody knows, and
/// a sentence for each. Nothing more is bought for one until the director settles it.
async fn unsettled(
    db: &mut SqliteConnection,
    targets: &[Uuid],
) -> Result<BTreeMap<Uuid, String>, sqlx::Error> {
    let unclear: Vec<(Id, String)> = sqlx::query_as(
        "select coalesce(data ->> '$.input.shotId', data ->> '$.input.beatId') as target,
             min(data ->> '$.paid.provider')
         from entities
         where kind = 'job' and data ->> '$.paid.state' = 'unknown'
             and target in (select value from json_each($1))
         group by target",
    )
    .bind(Jsonb(targets))
    .fetch_all(&mut *db)
    .await?;
    let ids: Vec<Uuid> = unclear.iter().map(|(Id(target), _)| *target).collect();
    let found = store::load(db, &ids).await?;
    let sentences = unclear.into_iter().map(|(Id(target), provider)| {
        let (what, name) = match found.get(&target) {
            Some(beat) if beat.kind == Kind::Beat => ("voice", short(beat, "line", "A line")),
            Some(shot) => ("take", short(shot, "title", "A shot")),
            None => ("take", "A shot".to_owned()),
        };
        let why = format!(
            "{name} has a paid {what} that {provider} may have charged for. The director settles that in \
             Production first, with what {provider}’s history says. Then it can be bought again."
        );
        (target, why)
    });
    Ok(sentences.collect())
}

/// The shots and lines with an unclear job under any approval but these.
async fn unsettled_elsewhere(
    db: &mut SqliteConnection,
    approvals: &[Uuid],
) -> Result<BTreeSet<Uuid>, sqlx::Error> {
    let targets = sqlx::query_scalar(
        "select coalesce(data ->> '$.input.shotId', data ->> '$.input.beatId') from entities
         where kind = 'job' and data ->> '$.paid.state' = 'unknown'
             and data ->> '$.paid.approvalId' not in (select value from json_each($1))",
    )
    .bind(Jsonb(approvals))
    .fetch_all(db)
    .await?;
    Ok(uuids(targets))
}

/// The start of a field in quotes, or something to call it by.
fn short(entity: &Entity, field: &str, nameless: &str) -> String {
    let text = entity.data.get(field).and_then(Value::as_str);
    let text = text.unwrap_or_default().trim();
    let start: String = text.chars().take(40).collect();
    let more = if start.len() < text.len() { "…" } else { "" };
    if text.is_empty() {
        nameless.to_owned()
    } else {
        format!("“{start}{more}”")
    }
}

fn not_settled(sentences: &BTreeMap<Uuid, String>) -> Refusal {
    let all: Vec<&str> = sentences.values().map(String::as_str).collect();
    Refusal::new("unsettled", all.join(" "))
}

/// Who each shot or line of a new quote is about, by its id.
pub(crate) async fn people_in(
    db: &mut SqliteConnection,
    project: Uuid,
    input: &Fields,
) -> Result<BTreeMap<Uuid, BTreeSet<Uuid>>, ApiError> {
    let QuoteInput { items } = read(input.clone())?;
    let subjects: Vec<Uuid> = items.iter().map(|item| item.subject.id()).collect();
    Ok(policy::people_in(db, project, &subjects).await?.by_subject)
}

/// A quote's answer has one price for each item it was asked about, and may say which files it was for.
pub(crate) fn check_prices(input: &Fields, result: Option<&Fields>) -> Result<(), Refusal> {
    let QuoteInput { items } = read(input.clone())?;
    let prices: QuoteResult = read_strictly(result.cloned().unwrap_or_default())?;
    if prices.centicredits.len() != items.len() {
        let why = "A quote's result needs one price in `centicredits` for each item.";
        return Err(Refusal::invalid(why));
    }
    prices.check_references(&items)?;
    let provider = items.first().map_or("", |item| &item.recipe.provider);
    prices.total(provider).map(|_total| ())
}

/// Whether a line got another voice since this one was asked for. One that an older job brought is
/// not newer, whenever it landed, and a scratch voice only holds the place for a real one.
async fn chose_another(
    db: &mut SqliteConnection,
    beat: &Beat,
    beat_id: Uuid,
    (job, quote): (Uuid, Uuid),
) -> Result<bool, sqlx::Error> {
    let Some(voice) = beat.voice_asset_id else {
        return Ok(false);
    };
    sqlx::query_scalar(
        "select $1 is distinct from (
                 select data ->> 'voiceAssetId' from revisions
                 where entity_id = $2
                     and seq <= (select seq from revisions where entity_id = $3 and rev = 1)
                 order by rev desc limit 1)
             and exists (
                 select 1 from entities where id = $1 and not deleted
                     and data ->> 'origin' <> 'scratch')
             and not exists (
                 select 1 from entities where kind = 'job' and id < $4
                     and data ->> 'type' = 'generate' and data ->> '$.result.assetId' = $1)",
    )
    .bind(Id(voice))
    .bind(Id(beat_id))
    .bind(Id(quote))
    .bind(Id(job))
    .fetch_one(db)
    .await
}

/// Records an approval that the director gave somewhere else. Returns its id.
pub(crate) async fn record_grant(
    app: &App,
    (provider, cap): (&str, u64),
    note: &str,
    expires_at: OffsetDateTime,
) -> Result<Uuid, ApiError> {
    check_amount(cap)?;
    let mut write = Write::begin(app).await?;
    recovery::check_thawed(&mut write.tx).await?;
    if expires_at <= write.now() {
        return Err(Refusal::invalid("That date has already passed.").into());
    }
    let same: bool = sqlx::query_scalar(
        "select exists (
             select 1 from entities
             where kind = 'approval' and data -> 'standing' = 'true'
                 and data ->> 'status' = 'approved' and data ->> 'provider' = $1
                 and data ->> 'reason' = $2)",
    )
    .bind(provider)
    .bind(note)
    .fetch_one(&mut *write.tx)
    .await?;
    if same {
        return Err(Refusal::new(
            "exists",
            "That grant is already recorded and still running. Give a new one its own note.",
        )
        .into());
    }
    let approval = Approval {
        provider: provider.to_owned(),
        shot_ids: Vec::new(),
        beat_ids: Vec::new(),
        standing: true,
        cap_centicredits: cap,
        basis: "Recorded on the server with `alm-api grant`".to_owned(),
        status: ApprovalStatus::Approved,
        expires_at,
        reserved_centicredits: 0,
        spent_centicredits: 0,
        reason: note.to_owned(),
        words: None,
    };
    let label = format!(
        "Recorded a budget of {} on {provider}",
        Money::at(provider, cap)
    );
    let id = Uuid::now_v7();
    Open::new(id, None, approval)
        .store(&mut write, &label, &Author::system("alm-api grant"))
        .await?;
    write.commit().await?;
    Ok(id)
}

fn quote_used() -> ApiError {
    Refusal::new(
        "quote_used",
        "That quote already started its takes. Ask for a new quote to make more.",
    )
    .into()
}

/// A finished quote.
struct Quote {
    id: Uuid,
    project: Uuid,
    items: Vec<QuoteItem>,
    prices: QuoteResult,
    people: BTreeMap<Uuid, BTreeSet<Uuid>>,
    /// Each line as it was when the quote was asked for.
    lines: BTreeMap<Uuid, Beat>,
}

impl Quote {
    async fn load(db: &mut SqliteConnection, id: Uuid) -> Result<Self, ApiError> {
        let (entity, job) = jobs::load_job(db, id).await?;
        let (JobType::Quote, Some(project)) = (job.r#type, entity.project_id) else {
            return Err(ApiError::NotFound);
        };
        if job.status == JobStatus::Failed {
            let why = job.error.unwrap_or_default();
            let message = format!("That quote failed, so there is no price. {why}");
            return Err(Refusal::new("quote_failed", message).into());
        }
        let Some(result) = job.result else {
            return Err(Refusal::new("quote_pending", "That quote isn't finished yet.").into());
        };
        let QuoteInput { items } = read(job.input)?;
        Ok(Self {
            id,
            project,
            lines: Self::lines(db, id, &items).await?,
            items,
            people: job.people.ok_or_else(|| {
                let why = "That quote is from before ALM kept who is in it. Ask for a new one.";
                Refusal::new("quote_failed", why)
            })?,
            prices: read(result)?,
        })
    }

    async fn lines(
        db: &mut SqliteConnection,
        quote: Uuid,
        items: &[QuoteItem],
    ) -> Result<BTreeMap<Uuid, Beat>, ApiError> {
        let beats = items.iter().filter_map(|item| match item.subject {
            Subject::Beat(beat) => Some(beat),
            Subject::Shot(_) => None,
        });
        let rows: Vec<(Id, Jsonb<Fields>)> = sqlx::query_as(
            "select entity_id, data from (
                 select entity_id, data,
                     row_number() over (partition by entity_id order by rev desc) as place
                 from revisions
                 where entity_id in (select value from json_each($1))
                     and seq <= (select seq from revisions where entity_id = $2 and rev = 1))
             where place = 1",
        )
        .bind(Jsonb(beats.collect::<Vec<_>>()))
        .bind(Id(quote))
        .fetch_all(db)
        .await?;
        let lines = rows
            .into_iter()
            .map(|(Id(id), data)| Ok((id, read(data.0)?)));
        lines.collect()
    }

    /// The shots and the lines it is for.
    fn subjects(&self) -> (BTreeSet<Uuid>, BTreeSet<Uuid>) {
        let (mut shot_ids, mut beat_ids) = (BTreeSet::new(), BTreeSet::new());
        for item in &self.items {
            match item.subject {
                Subject::Shot(shot) => shot_ids.insert(shot),
                Subject::Beat(beat) => beat_ids.insert(beat),
            };
        }
        (shot_ids, beat_ids)
    }

    fn provider(&self) -> Result<String, Refusal> {
        let first = self.items.first();
        first
            .map(|item| item.recipe.provider.clone())
            .ok_or_else(|| Refusal::invalid("That quote is empty."))
    }

    /// The approval this quote already started takes under.
    async fn used_by(&self, db: &mut SqliteConnection) -> Result<Option<Uuid>, sqlx::Error> {
        let approval: Option<Id> = sqlx::query_scalar(
            "select data ->> '$.paid.approvalId' from entities
             where kind = 'job' and data -> 'paid' is not null
                 and data -> 'input' ->> 'quoteId' = $1
             limit 1",
        )
        .bind(Id(self.id))
        .fetch_optional(db)
        .await?;
        Ok(approval.map(Uuid::from))
    }
}

/// An account in memory, next to what the database has.
struct Open {
    id: Uuid,
    account: Account,
    stored: BTreeMap<Uuid, Entity>,
    project: Option<Uuid>,
    /// The project of each job added here.
    added: BTreeMap<Uuid, Uuid>,
}

impl Open {
    fn new(id: Uuid, project: Option<Uuid>, approval: Approval) -> Self {
        Self {
            id,
            account: Account {
                approval,
                jobs: BTreeMap::new(),
            },
            stored: BTreeMap::new(),
            project,
            added: BTreeMap::new(),
        }
    }

    async fn load(db: &mut SqliteConnection, id: Uuid) -> Result<Self, ApiError> {
        let entity = store::load_one(db, id).await?.ok_or(ApiError::NotFound)?;
        let Data::Approval(approval) = Data::parse(entity.kind, entity.data.clone())? else {
            return Err(ApiError::NotFound);
        };
        let mut open = Self::new(id, entity.project_id, *approval);
        open.stored.insert(id, entity);
        let jobs: Vec<EntityRow> = sqlx::query_as(
            "select * from entities
             where kind = 'job' and data -> 'paid' is not null
                 and data -> 'paid' ->> 'approvalId' = $1",
        )
        .bind(Id(id))
        .fetch_all(db)
        .await?;
        for entity in jobs.into_iter().map(Entity::from) {
            if let Data::Job(job) = Data::parse(entity.kind, entity.data.clone())? {
                open.account.jobs.insert(entity.id, *job);
                open.stored.insert(entity.id, entity);
            }
        }
        Ok(open)
    }

    async fn of_job(db: &mut SqliteConnection, id: Uuid) -> Result<Self, ApiError> {
        let (_, job) = jobs::load_job(db, id).await?;
        let approval = job.paid.and_then(|paid| paid.approval_id);
        Self::load(db, approval.ok_or(ApiError::NotFound)?).await
    }

    /// Adds a quote's takes, except for a shot or a line that has an unclear one.
    async fn add(&mut self, db: &mut SqliteConnection, quote: &Quote) -> Result<(), ApiError> {
        self.add_all(quote)?;
        self.refuse_unsettled(db).await
    }

    fn add_all(&mut self, quote: &Quote) -> Result<(), Refusal> {
        let priced = quote.items.iter().zip(&quote.prices.centicredits);
        for (index, (item, price)) in priced.enumerate() {
            // The yes is to these very files. One that changes afterwards isn't sent.
            let hashes = quote.prices.reference_hashes.as_ref();
            let reference_hashes = hashes.and_then(|all| all.get(index));
            let reference_hashes = reference_hashes.cloned().unwrap_or_default();
            let mut recipe = item.recipe.clone();
            recipe.cost_centicredits = Some(*price);
            let quote_id = quote.id;
            let people = quote.people.get(&item.subject.id());
            let people = people.cloned().unwrap_or_default();
            let input = match item.subject {
                Subject::Shot(shot_id) => GenerateInput::Take {
                    quote_id,
                    shot_id,
                    take_id: Uuid::now_v7(),
                    recipe,
                    people,
                    reference_hashes,
                },
                Subject::Beat(beat_id) => {
                    let gone = || Refusal::new("bad_reference", "That line isn't in ALM any more.");
                    let beat = quote.lines.get(&beat_id).ok_or_else(gone)?;
                    GenerateInput::Voice {
                        quote_id,
                        beat_id,
                        line: beat.line.clone(),
                        speaker: beat.speaker.clone(),
                        recipe,
                        people,
                        reference_hashes,
                    }
                }
            };
            let id = Uuid::now_v7();
            self.account.add(id, self.id, &input, *price)?;
            self.added.insert(id, quote.project);
        }
        Ok(())
    }

    /// Ends the new jobs for a shot or a line that has an unclear one, and lets the others go on.
    /// Refuses when that leaves none.
    async fn refuse_unsettled(&mut self, db: &mut SqliteConnection) -> Result<(), ApiError> {
        let is_new = |id: &Uuid| self.added.is_empty() || self.added.contains_key(id);
        let jobs = self.account.jobs.iter().filter(|(id, _)| is_new(id));
        let new: Vec<(Uuid, Uuid)> = jobs
            .filter_map(|(id, job)| Some((*id, target(job)?)))
            .collect();
        let targets: Vec<Uuid> = new.iter().map(|(_, target)| *target).collect();
        let unsettled = unsettled(db, &targets).await?;
        if new.iter().all(|(_, target)| unsettled.contains_key(target)) && !new.is_empty() {
            return Err(not_settled(&unsettled).into());
        }
        for (id, target) in new {
            if let Some(why) = unsettled.get(&target) {
                self.account.refuse(id, why);
            }
        }
        Ok(())
    }

    /// Takes a worker's step. A job whose shot or line got an unclear one while it waited isn't
    /// sent, and waits again.
    async fn step(
        &mut self,
        db: &mut SqliteConnection,
        clock: &Clock,
        id: Uuid,
        step: Step,
    ) -> Result<Result<(), Refusal>, sqlx::Error> {
        let is_leaving = matches!(step, Step::Submitting {});
        if is_leaving && self.state(id) == Some(PaidState::Reserved) {
            let target = self.account.jobs.get(&id).and_then(target);
            let unsettled = unsettled(db, target.as_slice()).await?;
            if !unsettled.is_empty() {
                self.account.hold_back(id);
                return Ok(Err(not_settled(&unsettled)));
            }
        }
        let provider_open = self.provider_open(db).await?;
        if is_leaving {
            // Everything before this took time, and an approval that ran out meanwhile pays for nothing.
            self.account.expire(clock.now());
        }
        Ok(self.account.report(id, step, provider_open))
    }

    /// Refuses if anybody in the jobs that weren't sent yet may not go to the provider: whoever was
    /// there when it was priced, and whoever is there now.
    async fn check_people(
        &self,
        db: &mut SqliteConnection,
        project: Option<Uuid>,
    ) -> Result<(), ApiError> {
        let is_waiting = |job: &&Job| {
            let state = job.paid.as_ref().map(|paid| paid.state);
            matches!(state, Some(PaidState::Quoted | PaidState::Approved))
        };
        let (mut people, mut subjects) = (BTreeSet::new(), Vec::new());
        // Adding to an approval is only about what is added.
        let is_new = |id: &Uuid| self.added.is_empty() || self.added.contains_key(id);
        let jobs = self.account.jobs.iter().filter(|(id, _)| is_new(id));
        for job in jobs.map(|(_, job)| job).filter(is_waiting) {
            let input: GenerateInput = read(job.input.clone())?;
            people.extend(input.people());
            subjects.push(input.subject().id());
        }
        let now = match project {
            Some(project) => policy::people_in(db, project, &subjects).await?,
            None => policy::People::default(),
        };
        policy::check_people(db, project, now, people, &self.account.approval.provider).await
    }

    fn project_of(&self, job: Uuid) -> Option<Uuid> {
        self.stored.get(&job).and_then(|job| job.project_id)
    }

    fn state(&self, job: Uuid) -> Option<PaidState> {
        let paid = self.account.jobs.get(&job)?.paid.as_ref()?;
        Some(paid.state)
    }

    fn is_running(&self, id: Uuid) -> bool {
        let job = self.account.jobs.get(&id);
        job.is_some_and(|job| job.status == JobStatus::Running)
    }

    /// Puts a voice that just arrived on its line, or says in the job why it isn't there. The
    /// sound is paid for, so it stays either way.
    async fn place_voice(
        &mut self,
        db: &mut SqliteConnection,
        id: Uuid,
    ) -> Result<Option<Snapshot>, ApiError> {
        let Some(job) = self.account.jobs.get_mut(&id) else {
            return Ok(None);
        };
        let arrived = job
            .result
            .as_mut()
            .filter(|_| job.status == JobStatus::Succeeded);
        let (
            Some(result),
            GenerateInput::Voice {
                quote_id,
                beat_id,
                line,
                speaker,
                ..
            },
        ) = (arrived, read(job.input.clone())?)
        else {
            return Ok(None);
        };
        let why = match store::load_one(db, beat_id).await? {
            Some(entity) if !entity.deleted => {
                let mut beat: Beat = read(entity.data.clone())?;
                let scene = store::load_one(db, beat.scene_id).await?;
                let is_locked = scene.is_some_and(|scene| {
                    !scene.deleted && scene.data.get("status") == Some(&json!("approved"))
                });
                if beat.line != line || beat.speaker != speaker {
                    "The line changed first."
                } else if is_locked {
                    "The scene is approved, so its line stays as it is."
                } else if chose_another(db, &beat, beat_id, (id, quote_id)).await? {
                    "A newer voice is already there."
                } else {
                    beat.voice_asset_id = asset_in(Some(result));
                    return Ok(Some(Snapshot {
                        rev: entity.rev + 1,
                        data: Data::from(beat).write_over(&entity.data)?,
                        ..store::snapshot(entity)
                    }));
                }
            }
            _ => "The line is gone.",
        };
        result.insert("skipped".to_owned(), json!(why));
        Ok(None)
    }

    /// Checks a worker's step against everything outside the account. A take that may not go out
    /// ends here, and the worker hears why.
    async fn look_over(
        &self,
        db: &mut SqliteConnection,
        id: Uuid,
        step: Step,
    ) -> Result<(Step, Option<Refusal>), ApiError> {
        match &step {
            Step::Submitting {} => {
                if let Err(refusal) = self.may_send(db, id).await? {
                    let step = Step::Unsent {
                        error: refusal.message.clone().into_owned(),
                        reference_changed: refusal.code == REFERENCE_CHANGED,
                        moderation: None,
                    };
                    return Ok((step, Some(refusal)));
                }
            }
            Step::Accepted { provider_job_id } => {
                let provider = &self.account.approval.provider;
                check_unclaimed(db, (id, provider), provider_job_id).await?;
            }
            Step::Settled {
                outcome: Settlement::Succeeded,
                result,
                ..
            } => check_arrived(db, self.project_of(id), result.as_ref()).await?,
            Step::Unclear {
                result: Some(result),
                ..
            } => check_arrived(db, self.project_of(id), Some(result)).await?,
            Step::Settled { .. } | Step::Unsent { .. } | Step::Unclear { result: None, .. } => {}
        }
        Ok((step, None))
    }

    /// The last look before a take goes out.
    async fn may_send(
        &self,
        db: &mut SqliteConnection,
        id: Uuid,
    ) -> Result<Result<(), Refusal>, ApiError> {
        // Only a job that is still set to go is worth a look. The account refuses any other.
        let ready = |job: &&Job| {
            job.status == JobStatus::Running
                && job
                    .paid
                    .as_ref()
                    .is_some_and(|paid| paid.state == PaidState::Reserved)
        };
        let Some(job) = self.account.jobs.get(&id).filter(ready) else {
            return Ok(Ok(()));
        };
        // It may have waited since before the no, under another approval or a standing one.
        if is_turned_down(db, self.id, target(job).as_slice()).await? {
            return Ok(Err(Refusal::new(NEEDS_NEW_YES, TURNED_DOWN)));
        }
        let input: GenerateInput = read(job.input.clone())?;
        let checked = match check_priced(db, &input).await {
            Ok(()) => check_files(db, &input).await,
            refused => refused,
        };
        let allowed = match checked {
            Ok(()) => policy::check(db, self.project_of(id), job.r#type, &job.input).await,
            refused => refused,
        };
        match allowed {
            Ok(()) => Ok(Ok(())),
            Err(ApiError::Refused(refusal)) => Ok(Err(refusal)),
            Err(error) => Err(error),
        }
    }

    /// No overcharge anywhere holds this provider.
    async fn provider_open(&self, db: &mut SqliteConnection) -> Result<bool, sqlx::Error> {
        let stopped: bool = sqlx::query_scalar(
            "select exists (
                 select 1 from entities
                 where kind = 'job' and data -> 'paid' is not null
                     and data -> '$.paid.stoppedProvider' = 'true'
                     and data ->> '$.paid.provider' = $1
                     and data ->> '$.paid.approvalId' <> $2)",
        )
        .bind(&self.account.approval.provider)
        .bind(Id(self.id))
        .fetch_one(db)
        .await?;
        Ok(!stopped && !self.account.stops_provider())
    }

    async fn unchanged(&self, db: &mut SqliteConnection) -> Result<Entities, ApiError> {
        Ok(Entities {
            seq: store::head(db).await?,
            entities: self.stored.values().cloned().collect(),
        })
    }

    /// Saves the account. Returns the approval and its jobs when nothing changed.
    async fn store(
        &mut self,
        write: &mut Write<'_>,
        label: &str,
        author: &Author,
    ) -> Result<Entities, ApiError> {
        match self.save(write, label, author).await? {
            Some(done) => Ok(done),
            None => self.unchanged(&mut write.tx).await,
        }
    }

    /// Every other approval with a job that waits for this provider, is out with it or stops it.
    async fn others(&self, db: &mut SqliteConnection) -> Result<Vec<Self>, ApiError> {
        let ids: Vec<Id> = sqlx::query_scalar(
            "select distinct data ->> '$.paid.approvalId' from entities
             where kind = 'job' and data -> 'paid' is not null
                 and data ->> '$.paid.provider' = $1
                 and data ->> '$.paid.approvalId' <> $2
                 and (data ->> '$.paid.state' in ('approved', 'reserved', 'submitted')
                     or data -> '$.paid.stoppedProvider' = 'true')",
        )
        .bind(&self.account.approval.provider)
        .bind(Id(self.id))
        .fetch_all(&mut *db)
        .await?;
        let mut others = Vec::with_capacity(ids.len());
        for Id(id) in ids {
            others.push(Self::load(db, id).await?);
        }
        Ok(others)
    }

    /// Lets the provider's next job go if it may, then stores what changed as one change. That job
    /// may belong to another approval.
    async fn save(
        &mut self,
        write: &mut Write<'_>,
        label: &str,
        author: &Author,
    ) -> Result<Option<Entities>, ApiError> {
        let now = write.now();
        let mut others = self.others(&mut write.tx).await?;
        let here: Vec<Uuid> = others.iter().map(|open| open.id).chain([self.id]).collect();
        let unsettled = unsettled_elsewhere(&mut write.tx, &here).await?;
        let mut accounts = vec![&mut self.account];
        accounts.extend(others.iter_mut().map(|open| &mut open.account));
        for account in &mut accounts {
            account.expire(now);
        }
        release(accounts, unsettled);
        if self.account.stops_provider() {
            let provider = &self.account.approval.provider;
            tracing::warn!(
                provider,
                "a provider charged more than it quoted, so ALM sends it nothing"
            );
        }

        let mut changed = Vec::new();
        let mut takes = Takes::default();
        for open in others.iter().chain([&*self]) {
            changed.extend(open.changes(&mut write.tx, &mut takes).await?);
        }
        if changed.is_empty() {
            return Ok(None);
        }
        let change = NewChange::by_server(label, author);
        Ok(Some(write.record(change, changed).await?))
    }

    /// What is different from the database: the approval, its jobs and their takes.
    async fn changes(
        &self,
        db: &mut SqliteConnection,
        takes: &mut Takes,
    ) -> Result<Vec<Snapshot>, ApiError> {
        let mut changed = Vec::new();
        let approval = Data::from(self.account.approval.clone());
        changed.extend(self.changed(self.id, self.project, &approval)?);
        for (id, job) in &self.account.jobs {
            let project = self.added.get(id).copied();
            let Some(next) = self.changed(*id, project, &Data::from(job.clone()))? else {
                continue;
            };
            changed.extend(takes.follow(db, &next, job).await?);
            changed.push(next);
        }
        Ok(changed)
    }

    fn changed(
        &self,
        id: Uuid,
        project_id: Option<Uuid>,
        data: &Data,
    ) -> Result<Option<Snapshot>, Refusal> {
        let stored = self.stored.get(&id);
        let fields =
            stored.map_or_else(|| data.to_fields(), |stored| data.write_over(&stored.data))?;
        Ok(match stored {
            Some(stored) if stored.data == fields => None,
            Some(stored) => Some(Snapshot {
                rev: stored.rev + 1,
                data: fields,
                ..store::snapshot(stored.clone())
            }),
            None => Some(Snapshot {
                id,
                kind: data.kind(),
                project_id,
                rev: 1,
                data: fields,
                deleted: false,
            }),
        })
    }
}

/// Keeps each take in step with its job, so a finished take lands in its shot by itself.
#[derive(Default)]
struct Takes {
    /// The highest take number of each shot so far.
    numbers: BTreeMap<Uuid, u32>,
}

impl Takes {
    async fn follow(
        &mut self,
        db: &mut SqliteConnection,
        entity: &Snapshot,
        job: &Job,
    ) -> Result<Option<Snapshot>, ApiError> {
        let (
            Some(state),
            GenerateInput::Take {
                shot_id,
                take_id,
                recipe,
                ..
            },
        ) = (
            job.paid.as_ref().map(|paid| paid.state),
            read(job.input.clone())?,
        )
        else {
            return Ok(None);
        };
        let Some(stored) = store::load_one(db, take_id).await? else {
            if !matches!(state, PaidState::Approved | PaidState::Reserved) {
                return Ok(None);
            }
            let take = Take {
                shot_id,
                number: self.next_number(db, shot_id).await?,
                asset_id: None,
                job_id: Some(entity.id),
                recipe,
                status: TakeStatus::Waiting,
                reason: None,
                critic: None,
            };
            return Ok(Some(Snapshot {
                id: take_id,
                kind: Kind::Take,
                project_id: entity.project_id,
                rev: 1,
                data: Data::from(take).to_fields()?,
                deleted: false,
            }));
        };
        let Data::Take(mut take) = Data::parse(stored.kind, stored.data.clone())? else {
            return Ok(None);
        };
        let is_over = matches!(
            job.status,
            JobStatus::Succeeded | JobStatus::Failed | JobStatus::Cancelled
        ) && state != PaidState::Unknown;
        if stored.deleted || take.status != TakeStatus::Waiting || !is_over {
            return Ok(None);
        }
        if job.status == JobStatus::Succeeded {
            take.status = TakeStatus::Ready;
            take.asset_id = asset_in(job.result.as_ref());
        } else {
            take.status = TakeStatus::Failed;
            take.reason.clone_from(&job.error);
        }
        Ok(Some(Snapshot {
            rev: stored.rev + 1,
            data: Data::from(*take).write_over(&stored.data)?,
            ..store::snapshot(stored)
        }))
    }

    async fn next_number(
        &mut self,
        db: &mut SqliteConnection,
        shot: Uuid,
    ) -> Result<u32, sqlx::Error> {
        let highest = if let Some(number) = self.numbers.get(&shot) {
            *number
        } else {
            highest_take(db, shot).await?
        };
        let number = highest.saturating_add(1);
        self.numbers.insert(shot, number);
        Ok(number)
    }
}

pub(crate) async fn highest_take(
    db: &mut SqliteConnection,
    shot: Uuid,
) -> Result<u32, sqlx::Error> {
    let number: i64 = sqlx::query_scalar(
        "select coalesce(max(cast(data ->> 'number' as integer)), 0) from entities
         where kind = 'take' and data ->> 'shotId' = $1",
    )
    .bind(Id(shot))
    .fetch_one(db)
    .await?;
    Ok(u32::try_from(number).unwrap_or(u32::MAX))
}

fn fields(value: Value) -> Result<Fields, Refusal> {
    read_value(value)
}

fn read<T: DeserializeOwned>(fields: Fields) -> Result<T, Refusal> {
    read_value(Value::Object(fields))
}

/// Reads what a client or a worker sends.
fn read_strictly<T: DeserializeOwned + Serialize>(fields: Fields) -> Result<T, Refusal> {
    newer::read_strictly(&Value::Object(fields))
        .map_err(|error| Refusal::invalid(format!("ALM can't read that: {error}.")))
}

fn read_value<T: DeserializeOwned>(value: Value) -> Result<T, Refusal> {
    serde_json::from_value(value)
        .map_err(|error| Refusal::invalid(format!("ALM can't read that: {error}.")))
}

/// Providers that charged more than they quoted and that the director hasn't let go on.
pub(crate) async fn stopped_providers(
    db: &mut SqliteConnection,
) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar(
        "select distinct data ->> '$.paid.provider' from entities
         where kind = 'job' and data -> 'paid' is not null
             and data -> '$.paid.stoppedProvider' = 'true'",
    )
    .fetch_all(db)
    .await
}

#[cfg(test)]
mod tests {
    use alm_core::data::spending::Paid;

    use super::*;
    use crate::db::Db;

    #[sqlx::test]
    async fn an_approval_that_runs_out_after_the_account_was_loaded_sends_nothing() {
        let folder = tempfile::tempdir().unwrap();
        let db = Db::open(folder.path()).await.unwrap();
        let mut tx = db.begin().await.unwrap();
        let start = OffsetDateTime::UNIX_EPOCH;
        let ends = start + Duration::minutes(1);
        for (at, state) in [
            (ends - Duration::microseconds(1), PaidState::Submitted),
            (ends, PaidState::Failed),
        ] {
            let clock = Clock::by_hand(start);
            let (approval, id) = (Uuid::now_v7(), Uuid::now_v7());
            let mut open = Open::new(
                approval,
                None,
                read(fields(json!({
                    "provider": "fake", "standing": true, "capCenticredits": 400, "basis": "Cut 1",
                    "shotIds": [], "status": "approved", "expiresAt": "1970-01-01T00:01:00Z",
                    "reservedCenticredits": 400, "spentCenticredits": 0, "reason": "A take",
                })).unwrap())
                .unwrap(),
            );
            let mut job = Job::queued(JobType::Generate, Fields::new());
            job.status = JobStatus::Running;
            job.paid = Some(Paid {
                provider: "fake".to_owned(),
                model: "reel".to_owned(),
                approval_id: Some(approval),
                quote_centicredits: 400,
                reserved_centicredits: 400,
                charged_centicredits: None,
                provider_job_id: None,
                state: PaidState::Reserved,
                stopped_provider: false,
                reference_changed: false,
                moderation: None,
            });
            open.account.jobs.insert(id, job);
            clock.set(at);
            let sent = open.step(&mut tx, &clock, id, Step::Submitting {}).await;
            assert_eq!(sent.unwrap().is_ok(), state == PaidState::Submitted);
            assert_eq!(open.state(id), Some(state));
        }
    }
}
