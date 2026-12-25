//! Reads what the diagnostics are made of. Each file here is put together from numbers, states and names that are all in
//! ALM's own code, and never from a whole row or file. What isn't named here isn't in there.
//!
//! Nothing here changes the database or the keys, and nothing here can fail: whatever can't be read is `null`. That is
//! what somebody needs who has a damaged database. If a server runs on one and doesn't know yet, it is told, so that it
//! doesn't write to it any more either.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use alm_core::data::Kind;
use alm_core::data::spending::PaidState;
use alm_core::job::{JobStatus, JobType};
use alm_core::providers;
use alm_core::settings::{ModelState, WorkerStatus};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::types::Json;
use sqlx::{ConnectOptions, Connection, SqliteConnection};
use time::OffsetDateTime;
use tokio::task::spawn_blocking;

use super::redact::Counts;
use super::{journal, plain};
use crate::backup::Backups;
use crate::config::Config;
use crate::db::{self, At, BESIDE, Db, PATIENCE, SUSPECT};
use crate::integrity::{self, Halt};
use crate::secrets::Secrets;
use crate::tools::ToolsManager;

/// The log is never larger than this.
const MOST_LOG: usize = 2 * 1024 * 1024;
/// Looking through a very large database ends after this long, and the file says so.
const PATIENT: Duration = Duration::from_secs(20);
/// The system may ask somebody to unlock their keychain, and nobody has to.
const KEYCHAIN: Duration = Duration::from_secs(5);

/// The text at the front, for whoever opens the ZIP.
pub(super) const README: &str = include_str!("README.txt");

/// One file of the ZIP before it is text.
pub(super) enum Page {
    Text(&'static str),
    Json(Value),
    Lines(Vec<Value>),
}

pub(super) struct Asked {
    pub(super) config: Config,
    pub(super) secrets: Arc<Secrets>,
    /// The one that a server here has open.
    pub(super) db: Option<Db>,
    pub(super) now: OffsetDateTime,
}

/// Every file but the one about what was taken out, by its name.
pub(super) async fn all(asked: Asked, left_out: &mut Counts) -> Vec<(String, Page)> {
    let Asked {
        config,
        secrets,
        db,
        now,
    } = asked;
    let found = look(&config, db.as_ref(), now).await;
    let connected = on_disk(move || secrets.connected_readonly());
    let connected = tokio::time::timeout(KEYCHAIN, connected);
    let connected = connected.await.unwrap_or_default().unwrap_or_default();

    let system = system(&config);
    let tools_dir = config.tools_dir.clone();
    let tools = on_disk(move || tools(&ToolsManager::new(tools_dir).ok()?)).await;
    let data_dir = config.data_dir.clone();
    let log = on_disk(move || {
        let mut left_out = Counts::new();
        let log = journal::read(&data_dir, now, MOST_LOG, &mut left_out);
        (log, left_out)
    });
    let (log, dropped) = log.await.unwrap_or_default();
    for (rule, count) in dropped {
        *left_out.entry(rule).or_default() += count;
    }

    let providers = providers(&found, &connected);
    let mut pages = vec![
        ("README.txt".to_owned(), Page::Text(README)),
        ("system.json".to_owned(), Page::Json(system)),
        ("tools.json".to_owned(), Page::Json(json!(tools.flatten()))),
        ("database.json".to_owned(), Page::Json(found.database)),
        ("providers.json".to_owned(), Page::Json(providers)),
        ("jobs.json".to_owned(), Page::Json(json!(found.jobs))),
    ];
    let log = log
        .into_iter()
        .map(|(page, lines)| (format!("logs/{}", page.name()), Page::Lines(lines)));
    pages.extend(log);
    pages
}

async fn on_disk<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    spawn_blocking(work).await.ok()
}

fn system(config: &Config) -> Value {
    json!({
        "version": plain(&config.version),
        "revision": plain(&config.revision),
        // GitHub says which when it builds a release.
        "commit": option_env!("GITHUB_SHA").and_then(plain),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "package": plain(&config.package),
    })
}

/// A model that somebody added is only `custom`. Its id, its version and all else about it are words of their own.
fn tools(manager: &ToolsManager) -> Option<Value> {
    let state = serde_json::to_value(manager.state()).ok()?;
    let entries = state.get("entries")?.as_array()?.iter().map(|entry| {
        let installed = entry.get("installed") == Some(&Value::Bool(true));
        // One that doesn't say counts as theirs.
        if entry.get("custom") != Some(&Value::Bool(false)) {
            return json!({ "id": "custom", "installed": installed });
        }
        json!({ "id": entry.get("id"), "version": entry.get("version"), "installed": installed })
    });
    Some(entries.collect())
}

/// What the database says about everything.
pub(super) struct Found {
    database: Value,
    jobs: Option<Vec<Value>>,
    caps: Option<Vec<String>>,
    worker: Option<WorkerStatus>,
}

fn providers(found: &Found, connected: &BTreeMap<&'static str, bool>) -> Value {
    let all = providers::all().iter().map(|provider| {
        let models = found.worker.iter().flat_map(|worker| &worker.models);
        let theirs = models.filter(|model| model.vendor.id() == provider.id);
        let last = theirs.max_by_key(|model| model.checked_at);
        let mut about = json!({
            "id": provider.id,
            "state": last.map(|model| state_name(model.state)),
            "checkedAt": last.map(|model| rfc3339(model.checked_at)),
            "unit": provider.billing.unit,
            "hasCap": found.caps.as_ref().map(|caps| caps.contains(&provider.id)),
        });
        // One without a key has none that could be connected.
        if let (Some(slot), Some(about)) = (provider.auth.slot.as_deref(), about.as_object_mut()) {
            about.insert("connected".to_owned(), json!(connected.get(slot)));
        }
        about
    });
    all.collect()
}

const fn state_name(state: ModelState) -> &'static str {
    match state {
        ModelState::Ready => "ready",
        ModelState::Limit => "limit",
        ModelState::SignIn => "signIn",
        ModelState::Broken => "broken",
    }
}

fn rfc3339(at: OffsetDateTime) -> Option<String> {
    at.format(&time::format_description::well_known::Rfc3339)
        .ok()
}

/// What a kind is called in the diagnostics. How many of each there are says nothing about any of them.
///
/// It has every kind by name and no `_`, so one that is new doesn't compile until somebody has thought about whether
/// that is still true.
const fn kind_name(kind: Kind) -> &'static str {
    match kind {
        Kind::Project => "project",
        Kind::Pitch => "pitch",
        Kind::Reference => "reference",
        Kind::Scene => "scene",
        Kind::Beat => "beat",
        Kind::Shot => "shot",
        Kind::Take => "take",
        Kind::Cut => "cut",
        Kind::Note => "note",
        Kind::Character => "character",
        Kind::Set => "set",
        Kind::Brand => "brand",
        Kind::Campaign => "campaign",
        Kind::Asset => "asset",
        Kind::Job => "job",
        Kind::Approval => "approval",
    }
}

/// Reads the database that is there, whatever is left of it. `live` hears of damage as soon as this comes upon it.
pub(super) async fn look(config: &Config, live: Option<&Db>, now: OffsetDateTime) -> Found {
    let folder = &config.data_dir;
    let size = |beside: &str| {
        let file = folder.join(format!("{}{beside}", db::FILE));
        fs::metadata(file).map(|file| file.len()).ok()
    };
    let [wal, shm] = BESIDE;
    let mut database = json!({
        "bytes": { "db": size(""), "wal": size(wal), "shm": size(shm) },
        "newestMigration": Db::schema(),
        "backups": backups(config, now),
        "setAside": set_aside(&folder.join("quarantine")),
    });
    let mut put = |field: &str, value: Value| {
        if let Some(database) = database.as_object_mut() {
            database.insert(field.to_owned(), value);
        }
    };
    let mut found = Found {
        database: Value::Null,
        jobs: None,
        caps: None,
        worker: None,
    };
    if size("").is_none() {
        put("integrityCheck", json!("missing"));
        put("damageNoted", json!(is_noted(folder)));
        found.database = database;
        return found;
    }
    // Closing a connection that may write would put the `-wal` file into a database that may be damaged. Where there is
    // no such file, nobody has the database open, and one that only reads would still make an empty one unless it hears
    // that nothing changes. Where there is one it has to be read, because the newest changes are in it.
    let options = SqliteConnectOptions::new()
        .filename(folder.join(db::FILE))
        .read_only(true)
        .immutable(size(wal).is_none())
        .busy_timeout(PATIENCE);
    let tell = |error: &sqlx::Error| {
        if let Some(live) = live {
            live.note(error);
        }
    };
    let state = match options.connect().await {
        Err(error) => {
            tell(&error);
            wrong(&error)
        }
        Ok(mut db) => {
            let migrations = migrations(&mut db).await.inspect_err(tell);
            put("migrations", json!(migrations.ok()));
            let entities = entities(&mut db).await.inspect_err(tell);
            put("entities", json!(entities.ok()));
            let recovery = recovery(&mut db).await.inspect_err(tell);
            put("lastRecovery", recovery.unwrap_or_default());
            found.jobs = jobs(&mut db).await.inspect_err(tell).ok();
            let caps = sqlx::query_scalar("select provider from provider_caps")
                .fetch_all(&mut db)
                .await;
            found.caps = caps.inspect_err(tell).ok();
            let worker = worker(&mut db).await.inspect_err(tell);
            found.worker = worker.ok().flatten();
            // Last, because it may be stopped.
            let state = check(&mut db).await;
            // Before anything else is waited for, or the server's next write and its end would go into a file of
            // which every byte counts. Whoever asked may also leave while this closes.
            if state == DAMAGED
                && let Some(live) = live
            {
                live.note_damage();
            }
            drop(db.close().await);
            state
        }
    };
    put("integrityCheck", json!(state));
    put("damageNoted", json!(is_noted(folder)));
    found.database = database;
    found
}

const DAMAGED: &str = "damaged";

/// Whether the last start or this one came upon damage. Then the next one looks through all of the database.
fn is_noted(folder: &Path) -> bool {
    folder.join(SUSPECT).exists()
}

/// What SQLite says of the file, in one word. Its own words may have a row in them.
async fn check(db: &mut SqliteConnection) -> &'static str {
    let halt = Halt::default();
    if let Err(error) = halt.reach(db).await {
        return wrong(&error);
    }
    let bell = halt.clone();
    let timer = tokio::spawn(async move {
        tokio::time::sleep(PATIENT).await;
        bell.call();
    });
    let said = sqlx::query_scalar::<_, String>("pragma integrity_check(1)")
        .fetch_one(db)
        .await;
    timer.abort();
    match said {
        Ok(said) if said == "ok" => "ok",
        Ok(_) => DAMAGED,
        Err(_) if halt.is_called() => "unfinished",
        Err(error) => wrong(&error),
    }
}

fn wrong(error: &sqlx::Error) -> &'static str {
    if integrity::is_damage(error) {
        DAMAGED
    } else {
        "unreadable"
    }
}

async fn migrations(db: &mut SqliteConnection) -> Result<Vec<i64>, sqlx::Error> {
    sqlx::query_scalar("select version from _sqlx_migrations where success order by version")
        .fetch_all(db)
        .await
}

async fn entities(db: &mut SqliteConnection) -> Result<Value, sqlx::Error> {
    let rows: Vec<(String, i64, i64)> =
        sqlx::query_as("select kind, count(*), sum(deleted) from entities group by kind")
            .fetch_all(db)
            .await?;
    let none = Kind::ALL.iter().map(|kind| (kind_name(*kind), (0, 0)));
    let mut counts: BTreeMap<&str, (i64, i64)> = none.collect();
    for (kind, all, deleted) in rows {
        // A newer release may have left some that this one can't name.
        let name = Kind::try_from(kind).map_or("unknown", kind_name);
        let count = counts.entry(name).or_default();
        *count = (count.0 + all, count.1 + deleted);
    }
    let counts = counts.into_iter().map(|(kind, (all, deleted))| {
        let count = json!({ "live": all - deleted, "deleted": deleted });
        (kind.to_owned(), count)
    });
    Ok(Value::Object(counts.collect::<Map<_, _>>()))
}

async fn recovery(db: &mut SqliteConnection) -> Result<Value, sqlx::Error> {
    let last: Option<(i64, At, At, i64, bool)> = sqlx::query_as(
        "select epoch, at, backup_at, salvaged, acknowledged_at is not null from recoveries
         order by epoch desc limit 1",
    )
    .fetch_optional(db)
    .await?;
    Ok(
        last.map_or(Value::Null, |(epoch, at, backup, salvaged, is_seen)| {
            json!({
                "epoch": epoch, "at": rfc3339(at.0), "backupAt": rfc3339(backup.0),
                "salvaged": salvaged, "acknowledged": is_seen,
            })
        }),
    )
}

/// How many jobs of each type ended how. Nothing about any one of them.
async fn jobs(db: &mut SqliteConnection) -> Result<Vec<Value>, sqlx::Error> {
    type Row = (Option<String>, Option<String>, Option<String>, i64);
    let rows: Vec<Row> = sqlx::query_as(
        "select data ->> 'type', data ->> 'status', data ->> '$.paid.state', count(*) from entities
         where kind = 'job' and not deleted group by 1, 2, 3",
    )
    .fetch_all(db)
    .await?;
    let mut counts = BTreeMap::new();
    for (r#type, status, paid, count) in rows {
        let r#type = known::<JobType>(r#type);
        let (status, paid) = (known::<JobStatus>(status), paid.map(known_paid));
        *counts.entry((r#type, status, paid)).or_insert(0) += count;
    }
    let counts = counts.into_iter().map(|((r#type, status, paid), count)| {
        json!({ "type": r#type, "status": status, "paidState": paid, "count": count })
    });
    Ok(counts.collect())
}

fn known_paid(state: String) -> String {
    known::<PaidState>(Some(state))
}

/// The name of one that this release has, and `unknown` for whatever else is there.
fn known<T: DeserializeOwned>(name: Option<String>) -> String {
    let name = name.filter(|name| serde_json::from_value::<T>(json!(name)).is_ok());
    name.unwrap_or_else(|| "unknown".to_owned())
}

async fn worker(db: &mut SqliteConnection) -> Result<Option<WorkerStatus>, sqlx::Error> {
    let worker: Option<Option<Json<Value>>> = sqlx::query_scalar("select worker from settings")
        .fetch_optional(db)
        .await?;
    let worker = worker.flatten().map(|Json(worker)| worker);
    Ok(worker.and_then(|worker| serde_json::from_value(worker).ok()))
}

fn backups(config: &Config, now: OffsetDateTime) -> Value {
    let backups = Backups::new(&config.data_dir, &config.revision, config.fuse.clone());
    let Ok(all) = backups.list() else {
        return Value::Null;
    };
    let all = all.iter().map(|backup| {
        json!({
            "ageMinutes": (now - backup.manifest.at).whole_minutes(),
            "bytes": backup.manifest.size,
            "migration": backup.manifest.schema,
            "beforeMigration": backup.manifest.before_migration,
        })
    });
    let all: Vec<Value> = all.collect();
    json!({ "count": all.len(), "each": all })
}

/// How many damaged databases ALM has put aside, and for how many of them another one took their place.
fn set_aside(quarantine: &Path) -> Value {
    let folders = match fs::read_dir(quarantine) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(_unreadable) => return Value::Null,
        Ok(entries) => entries.flatten().map(|entry| entry.path()).collect(),
    };
    let is_replaced = |folder: &&std::path::PathBuf| folder.join("done").exists();
    json!({ "count": folders.len(), "replaced": folders.iter().filter(is_replaced).count() })
}
