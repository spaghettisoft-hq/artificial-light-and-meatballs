//! Who may talk to the server.
//!
//! Each start makes two secrets, and they end with it. The director's app has one in a cookie. Agents and
//! the worker read the other from a file that only this user can open. The two are never interchangeable,
//! so whoever has the agents' secret can't act as the director.

use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use axum::extract::rejection::QueryRejection;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use time::{Duration, OffsetDateTime};

use crate::{Fatal, Shared, backup, small_file};

/// The cookie with the director's secret.
pub const COOKIE: &str = "alm_session";

/// Its name in the data folder.
const FILE: &str = "session.json";

/// Long enough for a browser that has to start first.
const TICKET_LASTS: Duration = Duration::seconds(30);

/// 256 random bits, as 64 letters.
pub(crate) struct Secret(String);

impl Secret {
    fn new() -> Result<Self, Fatal> {
        let mut bits = [0_u8; 32];
        getrandom::fill(&mut bits)?;
        let halves = bits.iter().flat_map(|byte| [byte >> 4, byte & 15]);
        Ok(Self(
            halves
                .filter_map(|half| char::from_digit(half.into(), 16))
                .collect(),
        ))
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret")
    }
}

/// What is kept to compare with. All are equally long, so comparing them takes equally long too.
#[derive(Debug, Clone, Copy)]
struct Print([u8; 32]);

impl Print {
    fn of(text: &str) -> Self {
        Self(Sha256::digest(text.as_bytes()).into())
    }

    fn is_of(self, text: &str) -> bool {
        self.0.ct_eq(&Self::of(text).0).into()
    }
}

/// Whose secret a request has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Who {
    Owner,
    Agent,
}

#[derive(Debug)]
struct Ticket {
    print: Print,
    until: OffsetDateTime,
}

#[derive(Debug)]
pub(crate) struct Session {
    owner: Secret,
    owner_print: Print,
    agent_print: Print,
    tickets: Mutex<Vec<Ticket>>,
}

/// `session.json`: how a program on this machine finds the server and gets in as an agent.
#[derive(Serialize, Deserialize)]
pub(crate) struct SessionFile {
    pub(crate) origin: String,
    pub(crate) pid: u32,
    pub(crate) agent: String,
}

impl fmt::Debug for SessionFile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "SessionFile({})", self.origin)
    }
}

impl Session {
    /// New secrets that nobody has.
    pub(crate) fn closed() -> Result<Self, Fatal> {
        Ok(Self::new()?.0)
    }

    /// Makes new secrets. The agents' one is beside it, for [`publish`].
    pub(crate) fn new() -> Result<(Self, Secret), Fatal> {
        let (owner, agent) = (Secret::new()?, Secret::new()?);
        let session = Self {
            owner_print: Print::of(&owner.0),
            agent_print: Print::of(&agent.0),
            owner,
            tickets: Mutex::default(),
        };
        Ok((session, agent))
    }

    pub(crate) fn owner(&self) -> &str {
        &self.owner.0
    }

    /// An `Authorization` header says all there is to say. Whoever sends one means it, so a cookie
    /// beside it doesn't count.
    pub(crate) fn who(&self, headers: &HeaderMap) -> Option<Who> {
        if headers.contains_key(header::AUTHORIZATION) {
            return self.has_agents(headers).then_some(Who::Agent);
        }
        headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|cookies| cookies.to_str().ok())
            .flat_map(|cookies| cookies.split(';'))
            .filter_map(|cookie| cookie.trim().split_once('='))
            .any(|(name, value)| name == COOKIE && self.owner_print.is_of(value))
            .then_some(Who::Owner)
    }

    fn has_agents(&self, headers: &HeaderMap) -> bool {
        let mut sent = headers.get_all(header::AUTHORIZATION).iter();
        let (Some(sent), None) = (sent.next(), sent.next()) else {
            return false;
        };
        sent.to_str()
            .ok()
            .and_then(|sent| sent.split_once(' '))
            .is_some_and(|(scheme, secret)| {
                scheme.eq_ignore_ascii_case("bearer") && self.agent_print.is_of(secret)
            })
    }

    /// Lets one browser in, once and soon.
    pub(crate) fn ticket(&self, now: OffsetDateTime) -> Result<String, Fatal> {
        let secret = Secret::new()?;
        let mut tickets = self.tickets.lock().unwrap_or_else(PoisonError::into_inner);
        tickets.retain(|ticket| ticket.until > now);
        tickets.push(Ticket {
            print: Print::of(&secret.0),
            until: now + TICKET_LASTS,
        });
        Ok(secret.0)
    }

    /// Whether this ticket is good. It isn't any more after this.
    fn redeem(&self, ticket: &str, now: OffsetDateTime) -> bool {
        let mut tickets = self.tickets.lock().unwrap_or_else(PoisonError::into_inner);
        let found = tickets.iter().position(|each| each.print.is_of(ticket));
        found.is_some_and(|at| tickets.swap_remove(at).until > now)
    }
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE)
}

/// Tells agents where the server is and how they get in. By then it has to be there.
pub(crate) fn publish(data_dir: &Path, origin: &str, agent: Secret) -> Result<(), Fatal> {
    let file = SessionFile {
        origin: origin.to_owned(),
        pid: std::process::id(),
        agent: agent.0,
    };
    small_file::write(&path(data_dir), &serde_json::to_string(&file)?)?;
    Ok(())
}

/// Takes away what a server that died left behind. Only whoever has the studio's lock knows that it did.
pub(crate) fn clear(data_dir: &Path) -> io::Result<()> {
    backup::remove(&path(data_dir))
}

/// Takes the file away when the server ends, unless another server has put its own there.
pub(crate) fn forget(data_dir: &Path) {
    let path = path(data_dir);
    let file = std::fs::read_to_string(&path).ok();
    let file: Option<SessionFile> = file.and_then(|text| serde_json::from_str(&text).ok());
    if file.is_some_and(|file| file.pid == std::process::id()) {
        drop(std::fs::remove_file(path));
    }
}

/// Whether this can only lead to a place inside ALM. A browser reads `//elsewhere` and `/\elsewhere` as
/// another machine, and drops tabs and line breaks before it looks.
pub(crate) fn is_inside(to: &str) -> bool {
    to.starts_with('/')
        && !to.starts_with("//")
        && to
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b'\\')
}

#[derive(Debug, Deserialize)]
pub(crate) struct Enter {
    ticket: String,
    to: String,
}

/// `GET /enter?ticket=<ticket>&to=<path>`
///
/// Swaps a ticket for the director's cookie. A person sees what this answers, so it is a plain sentence.
pub(crate) async fn enter(
    State(app): Shared,
    query: Result<Query<Enter>, QueryRejection>,
) -> Response {
    let no_store = [
        (header::CACHE_CONTROL, "no-store"),
        (header::REFERRER_POLICY, "no-referrer"),
    ];
    let Some(Query(Enter { ticket, to })) = query.ok().filter(|query| is_inside(&query.to)) else {
        let sorry = "This link leads nowhere in ALM.";
        return (StatusCode::BAD_REQUEST, no_store, sorry).into_response();
    };
    if !app.session.redeem(&ticket, app.clock.now()) {
        let sorry = "This link worked once, or it is too old. Choose Open in Browser in ALM again.";
        return (StatusCode::UNAUTHORIZED, no_store, sorry).into_response();
    }
    // Without a `Domain` it goes back to the host the browser came to, also `localhost` and `[::1]`.
    let cookie = format!(
        "{COOKIE}={}; Path=/; HttpOnly; SameSite=Strict",
        app.session.owner()
    );
    let go = [(header::LOCATION, to), (header::SET_COOKIE, cookie)];
    (StatusCode::SEE_OTHER, no_store, go).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ticket_leads_only_into_alm() {
        for inside in ["/", "/p/1/board?scene=2&f=3", "/a%20b", "/x?to=//elsewhere"] {
            assert!(is_inside(inside), "{inside}");
        }
        for outside in [
            "",
            "p/1",
            "//evil.example",
            "/\\evil.example",
            "\\\\evil.example",
            "/\t/evil.example",
            "/\n/evil.example",
            " //evil.example",
            "https://evil.example",
            "javascript:alert(1)",
            "/é",
        ] {
            assert!(!is_inside(outside), "{outside:?}");
        }
    }

    #[test]
    fn secrets_are_long_new_and_never_printed() {
        let (one, other) = (Secret::new().unwrap(), Secret::new().unwrap());
        assert_eq!(one.0.len(), 64);
        assert_ne!(one.0, other.0);
        assert_eq!(format!("{one:?}"), "Secret");
        assert!(Print::of(&one.0).is_of(&one.0));
        assert!(!Print::of(&one.0).is_of(&other.0));
        assert!(!Print::of(&one.0).is_of(""));
    }
}
