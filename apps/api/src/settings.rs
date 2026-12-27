//! What the director sets once for every film, and what the worker says about its models. Neither is an
//! entity, because an older release can't read a new kind.

use std::collections::BTreeSet;
use std::time::Duration;

use alm_core::author::AuthorType;
use alm_core::job::JobType;
use alm_core::providers::{self, BillingKind};
use alm_core::settings::{ProviderId, Settings, UpdateChannel, WorkerStatus, choose};
use alm_core::{Author, Fields, Refusal};
use alm_protocol::Studio;
use axum::extract::State;
use axum::http::StatusCode;
use axum::{Extension, Json};
use serde_json::Value;
use sqlx::SqliteConnection;
use sqlx::types::Json as Jsonb;
use tokio::time::timeout;
use uuid::Uuid;

use crate::db::Id;
use crate::error::{ApiError, Body};
use crate::store::Write;
use crate::{App, Shared, metered, policy, secrets};

/// Where a job keeps the settings it started with.
const SETTINGS: &str = "settings";

/// How long the desktop app waits to hear which updates the director wants. It looks for none until then.
const CHANNEL_WITHIN: Duration = Duration::from_secs(2);

/// The jobs that follow the settings. No other may have any, or an agent could write its own into one
/// and point at that.
const FOLLOW: [JobType; 6] = [
    JobType::Pitch,
    JobType::Write,
    JobType::Draw,
    JobType::Place,
    JobType::Mockup,
    JobType::Develop,
];

/// `GET /api/settings`
pub(crate) async fn read(State(app): Shared) -> Result<Json<Studio>, ApiError> {
    let row = Row::load(&mut *app.db.reader.acquire().await?).await?;
    Ok(Json(row.studio()))
}

/// `PATCH /api/settings`
pub(crate) async fn change(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Body(new): Body<Fields>,
) -> Result<Json<Studio>, ApiError> {
    if author.r#type == AuthorType::Agent {
        let why = "Only the director changes the settings.";
        return Err(Refusal::new("owner_decides", why).into());
    }
    check_connected(&app, &new).await?;
    // There is one writer at a time, so two devices never lose each other's choice.
    let mut write = Write::begin(&app).await?;
    let mut row = Row::load(&mut write.tx).await?;
    let chosen = Value::Object(choose(&row.chosen, new)?);
    if chosen != row.chosen {
        row.chosen = chosen;
        row.store(&mut write.tx).await?;
        write.commit().await?;
        app.settings_changed.send_replace(());
    }
    Ok(Json(row.studio()))
}

/// The updates that the director wants. Without a database that can be read, and read soon, it is the tested ones,
/// because one of those may be what repairs it. Nothing in a damaged one is believed, so nobody looks.
pub(crate) async fn update_channel(app: &App) -> UpdateChannel {
    if app.db.is_damaged() {
        return UpdateChannel::Stable;
    }
    let row = async { Row::load(&mut *app.db.reader.acquire().await?).await };
    match timeout(CHANNEL_WITHIN, row).await {
        Ok(Ok(row)) => Settings::read(&row.chosen).update_channel,
        Ok(Err(_)) | Err(_) => UpdateChannel::Stable,
    }
}

/// Whether everybody new in here can be asked from now on. Whoever costs money with every use needs an API key and a
/// monthly cap first. One that lost either stays chosen, and then every call is refused before it goes out.
///
/// The keychain may ask the director to unlock it, so this is done before anybody else has to wait for the database.
async fn check_connected(app: &App, new: &Fields) -> Result<(), ApiError> {
    let mut db = app.db.reader.acquire().await?;
    let chosen = Row::load(&mut db).await?.chosen;
    let before = Settings::read(&chosen);
    let after = Settings::read(&Value::Object(choose(&chosen, new.clone())?));
    // Each part by itself. One that wrote before it lost its cap doesn't become the editor without one.
    let writers = after.writers.iter();
    let writers = writers.filter(|one| !before.writers.contains(one));
    let editor = Some(&after.editor).filter(|one| **one != before.editor);
    let added: BTreeSet<&str> = writers.chain(editor).map(ProviderId::id).collect();
    let added = added.into_iter().filter_map(providers::by_id);
    for provider in added.filter(|one| one.billing.kind == BillingKind::Metered) {
        let label = &provider.label;
        if let Some(slot) = provider.auth.slot.clone()
            && !secrets::is_connected(app, slot).await?
        {
            let why = format!("{label} needs an API key before it can write.");
            return Err(Refusal::new("needs_key", why).into());
        }
        if !metered::has_cap(&mut db, provider).await? {
            let why = format!("{label} needs a monthly cap before it can write.");
            return Err(Refusal::new("needs_cap", why).into());
        }
    }
    Ok(())
}

/// `PUT /api/worker/status`
pub(crate) async fn report(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Body(status): Body<WorkerStatus>,
) -> Result<StatusCode, ApiError> {
    if author.r#type != AuthorType::Agent {
        return Err(ApiError::Forbidden(
            "Only the worker says how its models are.",
        ));
    }
    status.check()?;
    let status = status.in_step();
    let mut write = Write::begin(&app).await?;
    let mut row = Row::load(&mut write.tx).await?;
    let is_news = !row.status().says_the_same(&status);
    row.worker = serde_json::to_value(status).map_err(std::io::Error::from)?;
    row.store(&mut write.tx).await?;
    write.commit().await?;
    if is_news {
        app.settings_changed.send_replace(());
    }
    Ok(StatusCode::NO_CONTENT)
}

/// The one row, as it is stored. It may be missing, or hold what only a newer release can read.
struct Row {
    chosen: Value,
    worker: Value,
}

impl Row {
    async fn load(db: &mut SqliteConnection) -> Result<Self, sqlx::Error> {
        let row: Option<(Jsonb<Value>, Option<Jsonb<Value>>)> =
            sqlx::query_as("select chosen, worker from settings")
                .fetch_optional(db)
                .await?;
        let (chosen, worker) = row.unzip();
        Ok(Self {
            chosen: chosen.map_or_else(|| Value::Object(Fields::new()), |Jsonb(chosen)| chosen),
            worker: worker.flatten().map_or(Value::Null, |Jsonb(worker)| worker),
        })
    }

    async fn store(&self, db: &mut SqliteConnection) -> Result<(), sqlx::Error> {
        sqlx::query(
            "insert into settings (chosen, worker) values ($1, $2)
             on conflict (only_one) do update set
                 chosen = excluded.chosen, worker = excluded.worker",
        )
        .bind(Jsonb(&self.chosen))
        .bind(Jsonb(&self.worker))
        .execute(db)
        .await?;
        Ok(())
    }

    fn status(&self) -> WorkerStatus {
        let status: WorkerStatus = serde_json::from_value(self.worker.clone()).unwrap_or_default();
        status.in_step()
    }

    fn studio(&self) -> Studio {
        let WorkerStatus {
            models,
            chatgpt,
            allowances,
        } = self.status();
        Studio {
            settings: Settings::read(&self.chosen),
            models,
            chatgpt,
            allowances,
        }
    }
}

/// The input of a job that may not leave this machine, with whoever does the work for it here. A job that follows the
/// settings says that itself, and goes by what it began with. The ALM Engine asks nobody whom the director chose, so
/// nothing in its input is put right here. For any other it is the director's choice of today.
pub(crate) async fn kept_here(
    db: &mut SqliteConnection,
    r#type: JobType,
    input: &Fields,
) -> Result<Fields, ApiError> {
    let mut input = input.clone();
    if FOLLOW.contains(&r#type) || r#type.is_engine() {
        return Ok(input);
    }
    input.remove(SETTINGS);
    let settings = Settings::read(&Row::load(db).await?.chosen);
    if let Some(here) = settings.only_local() {
        input.insert(SETTINGS.to_owned(), here.for_job()?);
    }
    Ok(input)
}

/// Writes today's settings into a new job that has none. It may bring some along only from another
/// job of its run, so a running film goes on as it began and nobody makes any up. For a `private` film they name only
/// the models on this machine, if the director chose any.
pub(crate) async fn keep(
    db: &mut SqliteConnection,
    r#type: JobType,
    project: Option<Uuid>,
    input: &mut Fields,
) -> Result<(), ApiError> {
    let follows = FOLLOW.contains(&r#type);
    let Some(settings) = input.get(SETTINGS) else {
        if !follows {
            return Ok(());
        }
        // A run begins with several jobs at once, and the director may choose somebody else between two of them.
        if let Some(theirs) = of_run(db, project, run_id(input)).await? {
            input.insert(SETTINGS.to_owned(), theirs);
            return Ok(());
        }
        let mut settings = Settings::read(&Row::load(db).await?.chosen);
        if policy::is_private(db, project).await?
            && let Some(here) = settings.only_local()
        {
            settings = here;
        }
        input.insert(SETTINGS.to_owned(), settings.for_job()?);
        return Ok(());
    };
    let is_known = match run_id(input) {
        Some(run) => {
            sqlx::query_scalar(
                "select exists (select 1 from entities
                     where kind = 'job' and project_id is not distinct from $1
                         and data ->> '$.input.run' = $2 and data -> '$.input.settings' = $3
                         and data ->> 'type' in (select value from json_each($4)))",
            )
            .bind(project.map(Id))
            .bind(run)
            .bind(Jsonb(settings))
            .bind(Jsonb(FOLLOW.map(JobType::name)))
            .fetch_one(db)
            .await?
        }
        None => false,
    };
    if follows && is_known {
        return Ok(());
    }
    Err(Refusal::invalid(
        "Only a pitch, a script and the jobs that draw for a film have `settings`, from ALM or from another of those in \
         the same `run`.",
    )
    .into())
}

/// The run UUID of a job, when it carries one. `null` or any other shape never shares settings.
fn run_id(input: &Fields) -> Option<&str> {
    input
        .get("run")
        .and_then(Value::as_str)
        .filter(|id| Uuid::parse_str(id).is_ok())
}

/// What a run in this project began with, if it has begun.
async fn of_run(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    run: Option<&str>,
) -> Result<Option<Value>, sqlx::Error> {
    let Some(run) = run else { return Ok(None) };
    let first: Option<Jsonb<Value>> = sqlx::query_scalar(
        "select data -> '$.input.settings' from entities
         where kind = 'job' and project_id is not distinct from $1
             and data ->> '$.input.run' = $2
             and data -> '$.input.settings' is not null
             and data ->> 'type' in (select value from json_each($3))
         order by id limit 1",
    )
    .bind(project.map(Id))
    .bind(run)
    .bind(Jsonb(FOLLOW.map(JobType::name)))
    .fetch_optional(db)
    .await?;
    Ok(first.map(|Jsonb(settings)| settings))
}

/// Whether this is the same job asked for again. The first time ALM may have added the settings, and
/// they may have changed since.
pub(crate) fn is_same_input(stored: &Fields, asked: &Fields) -> bool {
    let mut stored = stored.clone();
    if !asked.contains_key(SETTINGS) {
        stored.remove(SETTINGS);
    }
    stored == *asked
}
