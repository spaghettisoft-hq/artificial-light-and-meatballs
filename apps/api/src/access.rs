use std::future::ready;
use std::net::IpAddr;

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
use crate::config::Config;
use crate::error::{ApiError, Damaged};

/// A page on another site can point its own name at this machine, and the browser then lets it read
/// every answer. Its requests still say that name, so only the names of this machine get in. A
/// proxy in front has to call the server by one of them.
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

/// With a login set, a proxy in front vouches for who is calling. A page on another site can't add
/// `X-ALM`, so it can't write.
pub(crate) async fn check(
    State(app): Shared,
    mut request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let headers = request.headers();
    if app.config.login.is_some() && text(headers, "x-alm-user") != app.config.login.as_deref() {
        return Err(ApiError::Forbidden("ALM only opens for its owner's login."));
    }
    if request.uri().path() == "/mcp" {
        // MCP clients can't all add a header. None of them is a web page, and a browser always
        // says which page a request came from.
        if headers.contains_key("origin") {
            return Err(ApiError::Forbidden(
                "Web pages can't use ALM's agent tools.",
            ));
        }
    } else if !request.method().is_safe() && text(headers, "x-alm") != Some("1") {
        return Err(ApiError::Forbidden("Writes need the X-ALM header."));
    }
    if !request.method().is_safe() {
        if app.db.is_damaged() {
            return Err(ApiError::Damaged);
        }
        // A page's edits are about the copies it has. After a recovery those have to be looked at first.
        if headers.contains_key(EPOCH) && epoch_in(headers) != Some(app.db.epoch) {
            return Err(ApiError::OtherEpoch);
        }
    }
    let author = match headers.get("x-alm-agent") {
        Some(name) => Author::agent(name.to_str().unwrap_or("An agent")),
        None => Author::owner(),
    };
    let by_hand = !headers.contains_key("x-alm-agent") && !from_agent_machine(&app.config, headers);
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
    text(headers, EPOCH)?.parse().ok()
}

/// The director is asking, as far as ALM can tell. A handler that takes this can't be used by an
/// agent.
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
                    "Only the director does this, in ALM on one of their own devices.",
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

/// The proxy in front has to replace whatever `X-Forwarded-For` a client sends with the address it
/// really called from. A request without one never came through it, so it can't be trusted either.
fn from_agent_machine(config: &Config, headers: &HeaderMap) -> bool {
    if config.agent_addresses.is_empty() {
        return false;
    }
    let mut addresses = headers.get_all("x-forwarded-for").iter();
    let address = match (addresses.next(), addresses.next()) {
        (Some(address), None) => address.to_str().ok().and_then(|text| text.parse().ok()),
        _ => None,
    };
    address.is_none_or(|address: IpAddr| config.agent_addresses.contains(&address.to_canonical()))
}

fn text<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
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
