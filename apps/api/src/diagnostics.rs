//! A ZIP that somebody can attach to a public issue: how ALM is doing, and nothing about them or their films.
//!
//! Three things have to fail before anything private gets out. [`collect`] writes down only what is on its list. Then
//! [`redact`] takes out whatever looks private. Then it reads each finished file, and one that still has the name of
//! the person or their computer, a folder of theirs or a secret in it is left out as a whole.
//!
//! It also has to work when little else does, so it needs no server and no page, and no database that is whole.

mod collect;
mod journal;
mod redact;
mod zip;

use std::io;
use std::sync::Arc;

use axum::extract::State;
use axum::http::header;
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use time::{OffsetDateTime, UtcOffset};

use crate::access::ByHand;
use crate::clock::Clock;
use crate::config::Config;
use crate::db::Db;
use crate::error::ApiError;
use crate::secrets::Secrets;
use crate::session::SessionFile;
use crate::{Fatal, Server, Shared};
use collect::{Asked, Page};
use redact::{Counts, Redactor};

pub use journal::class;
pub(crate) use journal::{journal, keep_in};
pub use redact::Person;

/// It writes nothing to the studio, so it is also there when the database is damaged.
pub(crate) const PATH: &str = "/api/diagnostics";

const ABOUT: &str = "redaction.json";

/// The finished ZIP.
#[derive(Debug, Clone)]
pub struct Archive {
    /// Such as `alm-diagnostics-20261224-183000.zip`, in UTC.
    pub name: String,
    pub bytes: Vec<u8>,
}

/// Makes the ZIP for a studio in these folders. `server` is the one that runs there, if there is one.
pub async fn export(config: &Config, server: Option<&Server>) -> Result<Archive, Fatal> {
    let secrets = server.map_or_else(
        || Arc::new(Secrets::new(config.secrets.clone())),
        Server::secrets,
    );
    let owner = server.map(|server| server.owner_token().to_owned());
    let db = server.map(|server| server.db().clone());
    make(config.clone(), secrets, owner, db, Clock::default().now()).await
}

/// `POST /api/diagnostics`
pub(crate) async fn create(_: ByHand, State(app): Shared) -> Result<Response, ApiError> {
    let (secrets, owner) = (Arc::clone(&app.secrets), app.session.owner().to_owned());
    let (config, db) = (app.config.clone(), Some(app.db.clone()));
    let made = make(config, secrets, Some(owner), db, app.clock.now()).await;
    let Archive { name, bytes } =
        made.map_err(|error| ApiError::File(io::Error::other(error.to_string())))?;
    let headers = [
        (header::CONTENT_TYPE, "application/zip".to_owned()),
        (
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{name}\""),
        ),
        (header::CACHE_CONTROL, "no-store".to_owned()),
    ];
    Ok((headers, bytes).into_response())
}

/// `db` is the one of the server that runs there. It hears of any damage.
pub(crate) async fn make(
    config: Config,
    secrets: Arc<Secrets>,
    owner: Option<String>,
    db: Option<Db>,
    now: OffsetDateTime,
) -> Result<Archive, Fatal> {
    let person = config.person.clone().unwrap_or_else(Person::here);
    // The one for agents is only there. A server that died may have left its own.
    let session = std::fs::read(config.data_dir.join("session.json")).ok();
    let session = session.and_then(|text| serde_json::from_slice::<SessionFile>(&text).ok());
    let tokens: Vec<String> = owner
        .into_iter()
        .chain(session.map(|session| session.agent))
        .collect();
    let redactor = Redactor::new(&person, &tokens)?;
    let mut counts = Redactor::counts();
    let asked = Asked {
        config,
        secrets,
        db,
        now,
    };
    let pages = collect::all(asked, &mut counts).await;
    let bytes =
        tokio::task::spawn_blocking(move || zip::pack(&seal(pages, &redactor, counts), now));
    Ok(Archive {
        name: name(now),
        bytes: bytes.await??,
    })
}

fn name(now: OffsetDateTime) -> String {
    let now = now.to_offset(UtcOffset::UTC);
    let (year, month, day) = now.to_calendar_date();
    let (hour, minute, second) = now.to_hms();
    let month = u8::from(month);
    format!("alm-diagnostics-{year:04}{month:02}{day:02}-{hour:02}{minute:02}{second:02}.zip")
}

/// Takes out what is private, and leaves out each file in which something still is. The last file says so.
fn seal(
    pages: Vec<(String, Page)>,
    redactor: &Redactor,
    mut counts: Counts,
) -> Vec<(String, Vec<u8>)> {
    let (mut files, mut omitted) = (Vec::new(), Vec::new());
    for (name, page) in pages {
        let text = write(page, redactor, &mut counts);
        match redactor.finds(text.as_bytes()) {
            None => files.push((name, text.into_bytes())),
            Some(rule) => omitted.push(json!({ "file": name, "rule": rule })),
        }
    }
    let about = json!({ "redactions": counts, "omitted": omitted });
    let about = pretty(&about).into_bytes();
    // Somebody's name could be a word in this one too.
    if redactor.finds(&about).is_none() {
        files.push((ABOUT.to_owned(), about));
    }
    files
}

fn write(page: Page, redactor: &Redactor, counts: &mut Counts) -> String {
    match page {
        Page::Text(text) => redactor.clean(text, counts),
        Page::Json(value) => pretty(&clean(value, redactor, counts)),
        Page::Lines(lines) => lines
            .into_iter()
            .flat_map(|line| [clean(line, redactor, counts).to_string(), "\n".to_owned()])
            .collect(),
    }
}

fn pretty(value: &Value) -> String {
    format!("{value:#}\n")
}

/// Cleans each text by itself, so what is left is still JSON.
fn clean(value: Value, redactor: &Redactor, counts: &mut Counts) -> Value {
    match value {
        Value::String(text) => Value::String(redactor.clean(&text, counts)),
        Value::Array(all) => all
            .into_iter()
            .map(|each| clean(each, redactor, counts))
            .collect(),
        Value::Object(fields) => {
            let fields = fields.into_iter();
            Value::Object(
                fields
                    .map(|(name, each)| (name, clean(each, redactor, counts)))
                    .collect(),
            )
        }
        Value::Null | Value::Bool(_) | Value::Number(_) => value,
    }
}

/// A version or a commit. Whoever starts the server can write anything there, so anything else is left out.
fn plain(text: &str) -> Option<&str> {
    let is_plain = |b: u8| b.is_ascii_alphanumeric() || b".+-".contains(&b);
    (text.len() <= 64 && text.bytes().all(is_plain)).then_some(text)
}

#[cfg(test)]
mod tests;
