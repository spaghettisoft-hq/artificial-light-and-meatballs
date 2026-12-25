use std::future::ready;

use alm_core::Author;
use alm_core::author::AuthorType;
use alm_core::data::Kind;
use alm_core::job::JobType;
use alm_protocol::Entity;
use axum::extract::{FromRequestParts, Request, State};
use axum::http::request::Parts;
use axum::http::uri::Authority;
use axum::http::{HeaderMap, header};
use axum::middleware::Next;
use axum::response::Response;
use serde_json::Value;

use crate::Shared;
use crate::diagnostics;
use crate::error::{ApiError, Damaged};
use crate::session::Who;

/// A page on another site can point its own name at this machine, and the browser then lets it read
/// every answer. Its requests still say that name, so only the names of this machine get in.
pub(crate) async fn check_host(request: Request, next: Next) -> Result<Response, ApiError> {
    let mut hosts = request.headers().get_all(header::HOST).iter();
    let host = match (hosts.next(), hosts.next()) {
        (Some(host), None) => host.to_str().ok(),
        _ => None,
    };
    let aimed_at = request.uri().authority().map(Authority::as_str);
    if !host.is_some_and(is_this_machine) || !aimed_at.is_none_or(is_this_machine) {
        return Err(ApiError::Forbidden(
            "ALM only answers to 127.0.0.1, localhost and [::1].",
        ));
    }
    Ok(next.run(request).await)
}

/// `127.0.0.1`, `localhost` or `[::1]`, with a port or without.
fn is_this_machine(host: &str) -> bool {
    host.parse::<Authority>().is_ok_and(|authority| {
        let name = authority.host().to_ascii_lowercase();
        !host.contains('@') && matches!(name.as_str(), "127.0.0.1" | "localhost" | "[::1]")
    })
}

/// Lets in whoever has one of this start's secrets, and says who that is.
///
/// Another program's page on this machine counts as the same site, whatever its port, so its requests
/// bring the director's cookie along. It can't add `X-ALM`, so it can't write.
pub(crate) async fn check(
    State(app): Shared,
    mut request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let headers = request.headers();
    let is_mcp = request.uri().path() == "/mcp";
    // An MCP client is never a web page, and a browser always says which page a request came from.
    if is_mcp && headers.contains_key(header::ORIGIN) {
        return Err(ApiError::Forbidden(
            "Web pages can't use ALM's agent tools.",
        ));
    }
    let who = app.session.who(headers);
    let who = who.filter(|who| !is_mcp || *who == Who::Agent);
    let who = who.ok_or(ApiError::Unauthorized)?;
    let has_mark = headers.get("x-alm").is_some_and(|mark| mark == "1");
    if !is_mcp && !request.method().is_safe() && !has_mark {
        return Err(ApiError::Forbidden("Writes need the X-ALM header."));
    }
    let is_write = !request.method().is_safe() && request.uri().path() != diagnostics::PATH;
    if is_write {
        if app.db.is_damaged() {
            return Err(ApiError::Damaged);
        }
        // A page's edits are about the copies it has. After a recovery those have to be looked at first.
        if headers.contains_key(EPOCH) && epoch_in(headers) != Some(app.db.epoch) {
            return Err(ApiError::OtherEpoch);
        }
    }
    let name = headers.get("x-alm-agent");
    let name = name.map(|name| name.to_str().unwrap_or(UNNAMED));
    let by_hand = who == Who::Owner && name.is_none();
    let author = if by_hand {
        Author::owner()
    } else {
        Author::agent(name.unwrap_or(UNNAMED))
    };
    request.extensions_mut().insert(author);
    if by_hand {
        request.extensions_mut().insert(ByHand);
    }
    let response = next.run(request).await;
    if response.extensions().get::<Damaged>().is_some() {
        app.db.note_damage();
    }
    Ok(response)
}

/// The epoch of the copies that a page has.
const EPOCH: &str = "x-alm-epoch";

pub(crate) fn epoch_in(headers: &HeaderMap) -> Option<i64> {
    headers.get(EPOCH)?.to_str().ok()?.parse().ok()
}

/// What an agent is called that doesn't say.
pub(crate) const UNNAMED: &str = "An agent";

/// The director is asking: with their own secret, and no agent's name. A handler that takes this can't
/// be used by an agent.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ByHand;

impl<S: Sync> FromRequestParts<S> for ByHand {
    type Rejection = ApiError;

    fn from_request_parts(
        parts: &mut Parts,
        _state: &S,
    ) -> impl Future<Output = Result<Self, ApiError>> {
        ready(
            parts
                .extensions
                .get::<Self>()
                .copied()
                .ok_or(ApiError::Forbidden(
                    "Only the director does this, in ALM itself.",
                )),
        )
    }
}

/// Whether an entity exists for whoever asks. The words of a memo don't for an agent: he is only
/// thinking aloud, and nobody has it until he sends it. Everything that answers
/// with entities asks here, and `no_door_gives_an_agent_his_words` walks all of it.
pub(crate) fn may_read(author: &Author, entity: &Entity) -> bool {
    let is_memo = entity.kind == Kind::Job
        && entity.data.get("type").and_then(Value::as_str) == Some(JobType::Transcribe.name());
    author.r#type != AuthorType::Agent || !is_memo
}

/// For a request that names entities. Its answer, its conflicts and its refusals all say what is in
/// them, so one that isn't there for him stops it.
pub(crate) fn check_read<'a>(
    author: &Author,
    entities: impl IntoIterator<Item = &'a Entity>,
) -> Result<(), ApiError> {
    let is_open = entities.into_iter().all(|entity| may_read(author, entity));
    is_open.then_some(()).ok_or(ApiError::NotFound)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_names_of_this_machine_pass() {
        for host in [
            "127.0.0.1",
            "127.0.0.1:4300",
            "localhost",
            "LocalHost:4300",
            "[::1]",
            "[::1]:4300",
        ] {
            assert!(is_this_machine(host), "{host}");
        }
        for host in [
            "",
            "evil.example",
            "evil.example:4300",
            "localhost.evil.example",
            "127.0.0.1.evil.example:4300",
            "localhost@evil.example",
            "evil.example@localhost",
            "0.0.0.0:4300",
            "192.0.2.6",
            "[2001:db8::1]:4300",
        ] {
            assert!(!is_this_machine(host), "{host}");
        }
    }
}
