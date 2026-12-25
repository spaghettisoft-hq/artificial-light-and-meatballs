//! What the director sets once for every film, and what the worker says about its models. Neither is an
//! entity, because an older release can't read a new kind.

use alm_core::author::AuthorType;
use alm_core::job::JobType;
use alm_core::settings::{Settings, WorkerStatus, choose};
use alm_core::{Author, Fields, Refusal};
use alm_protocol::Studio;
use axum::extract::State;
use axum::http::StatusCode;
use axum::{Extension, Json};
use serde_json::Value;
use sqlx::SqliteConnection;
use sqlx::types::Json as Jsonb;

use crate::Shared;
use crate::error::{ApiError, Body};
use crate::store::Write;

/// Where a job keeps the settings it started with.
const SETTINGS: &str = "settings";

/// The jobs that follow the settings. No other may have any, or an agent could write its own into one
/// and point at that.
const FOLLOW: [JobType; 5] = [
    JobType::Pitch,
    JobType::Write,
    JobType::Draw,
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

/// Writes today's settings into a new job that has none. It may bring some along only from another
/// job of its run, so a running film goes on as it began and nobody makes any up.
pub(crate) async fn keep(
    db: &mut SqliteConnection,
    r#type: JobType,
    input: &mut Fields,
) -> Result<(), ApiError> {
    let follows = FOLLOW.contains(&r#type);
    let Some(settings) = input.get(SETTINGS) else {
        if !follows {
            return Ok(());
        }
        let settings = Settings::read(&Row::load(db).await?.chosen);
        input.insert(SETTINGS.to_owned(), settings.for_job()?);
        return Ok(());
    };
    let is_known: bool = sqlx::query_scalar(
        "select exists (select 1 from entities
             where kind = 'job' and data -> '$.input.run' = $1 and data -> '$.input.settings' = $2
                 and data ->> 'type' in (select value from json_each($3)))",
    )
    .bind(input.get("run").map(Jsonb))
    .bind(Jsonb(settings))
    .bind(Jsonb(FOLLOW.map(JobType::name)))
    .fetch_one(db)
    .await?;
    if follows && is_known {
        return Ok(());
    }
    Err(Refusal::invalid(
        "Only a pitch, a script, a drawing and the jobs that make a character have `settings`, from ALM or from another of those in \
         the same `run`.",
    )
    .into())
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
