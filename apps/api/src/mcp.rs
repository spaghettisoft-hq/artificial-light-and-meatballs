//! Agent tools over MCP's streamable HTTP. Each request stands alone and gets one JSON answer.
//!
//! The current protocol carries its version in every request. Older clients shake hands first,
//! which costs one more method here, because this server keeps no session for them either.

mod desk;
mod read;
mod script;
mod tools;
mod write;

use alm_core::Author;
use alm_core::author::AuthorType;
use axum::Extension;
use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::Shared;
use crate::error::{ApiError, check_text};
use desk::Desk;

const CURRENT: &str = "2026-07-28";
/// Versions that start with `initialize`, newest first.
const OLDER: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];

const PARSE_ERROR: i64 = -32700;
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;
const HEADER_MISMATCH: i64 = -32020;
const UNSUPPORTED_VERSION: i64 = -32022;

/// What every agent should know before its first call.
const INSTRUCTIONS: &str = "ALM is the director's film studio. A project has scenes, scenes have beats \
(one line or one silent moment each), and shots are camera setups that cover beats. \
Start with list_projects or find, then read_project. Every item shows its id and rev. Pass both \
back when you change it, so ALM can tell if somebody changed it since. \
Edits show up in the app at once under your name, and undo takes one back. \
An approved scene is locked, and only the director unlocks it. \
You may add shots to one, and never take any away. \
Nothing here approves spending, a scene or a cut: ask with request_spending and the director decides. \
Frames are counted at the project's fps.";

#[derive(Debug, Deserialize)]
struct Message {
    jsonrpc: String,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

struct RpcError {
    status: StatusCode,
    code: i64,
    message: String,
    data: Option<Value>,
}

impl RpcError {
    fn bad(code: i64, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            code,
            message: message.into(),
            data: None,
        }
    }
}

/// `POST /mcp`
pub(crate) async fn answer(
    State(app): Shared,
    Extension(author): Extension<Author>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let message: Message = match serde_json::from_slice(&body) {
        Ok(message) => message,
        Err(error) => {
            return reply(
                &Value::Null,
                Err(RpcError::bad(PARSE_ERROR, error.to_string())),
            );
        }
    };
    // Nothing a client could tell this server changes anything here.
    let Some(id) = message.id.clone() else {
        return StatusCode::ACCEPTED.into_response();
    };
    let result = match check(&message, &headers) {
        Ok(is_current) => {
            let desk = Desk {
                app: &app,
                author: name(author, &message),
                origin: origin(&headers),
            };
            run(&desk, message, is_current).await
        }
        Err(error) => Err(error),
    };
    reply(&id, result)
}

/// Checks the envelope. Says whether the client speaks the current version.
fn check(message: &Message, headers: &HeaderMap) -> Result<bool, RpcError> {
    if message.jsonrpc != "2.0" {
        return Err(RpcError::bad(
            INVALID_REQUEST,
            "This server speaks JSON-RPC 2.0.",
        ));
    }
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let meta = |name: &str| message.params.get("_meta")?.get(name);
    let in_header = header("mcp-protocol-version");
    let in_body = meta("io.modelcontextprotocol/protocolVersion").and_then(Value::as_str);
    let Some(version) = in_body.or_else(|| in_header.filter(|version| !OLDER.contains(version)))
    else {
        return Ok(false);
    };
    if version != CURRENT {
        let mut supported = vec![CURRENT];
        supported.extend(OLDER);
        let mut error = RpcError::bad(UNSUPPORTED_VERSION, "Unsupported protocol version");
        error.data = Some(json!({ "supported": supported, "requested": version }));
        return Err(error);
    }
    let tool = message.params.get("name").and_then(Value::as_str);
    let named = message.method != "tools/call" || header("mcp-name") == tool;
    if in_header != Some(version) || header("mcp-method") != Some(&message.method) || !named {
        return Err(RpcError::bad(
            HEADER_MISMATCH,
            "MCP-Protocol-Version, Mcp-Method and Mcp-Name have to match the body.",
        ));
    }
    if in_body.is_none() || meta("io.modelcontextprotocol/clientCapabilities").is_none() {
        return Err(RpcError::bad(
            INVALID_PARAMS,
            "_meta needs the protocol version and the client's capabilities.",
        ));
    }
    Ok(true)
}

async fn run(desk: &Desk<'_>, message: Message, is_current: bool) -> Result<Value, RpcError> {
    let capabilities = json!({ "tools": {} });
    match message.method.as_str() {
        "server/discover" if is_current => Ok(json!({
            "supportedVersions": [CURRENT], "capabilities": capabilities,
            "instructions": INSTRUCTIONS, "ttlMs": 300_000, "cacheScope": "private"
        })),
        "initialize" if !is_current => {
            let wanted = message
                .params
                .get("protocolVersion")
                .and_then(Value::as_str);
            let version = OLDER.into_iter().find(|version| wanted == Some(version));
            Ok(json!({
                "protocolVersion": version.unwrap_or(OLDER[0]), "capabilities": capabilities,
                "serverInfo": server(), "instructions": INSTRUCTIONS
            }))
        }
        "ping" if !is_current => Ok(json!({})),
        "tools/list" => Ok(json!({
            "tools": tools::list(), "ttlMs": 300_000, "cacheScope": "private"
        })),
        "tools/call" => {
            let name = message.params.get("name").and_then(Value::as_str);
            let name = name.unwrap_or_default();
            let arguments = message.params.get("arguments").cloned();
            let arguments = arguments.unwrap_or_else(|| json!({}));
            let called = match check_text(&message.params) {
                Ok(()) => tools::call(desk, name, arguments).await,
                Err(refusal) => Some(Err(refusal.into())),
            };
            let Some(done) = called else {
                return Err(RpcError::bad(
                    INVALID_PARAMS,
                    format!("ALM has no tool called `{name}`."),
                ));
            };
            if let Err(ApiError::Database(error)) = &done {
                desk.app.db.note(error);
            }
            let is_error = done.is_err();
            let text = done.unwrap_or_else(|error| desk::explain(&error));
            Ok(json!({ "content": [{ "type": "text", "text": text }], "isError": is_error }))
        }
        method => Err(RpcError {
            // Clients from before this version take a 404 to mean there is no MCP here.
            status: if is_current {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::OK
            },
            code: METHOD_NOT_FOUND,
            message: format!("ALM doesn't have `{method}`."),
            data: None,
        }),
    }
}

fn server() -> Value {
    json!({ "name": "alm", "title": "Artificial Light and Meatballs", "version": env!("CARGO_PKG_VERSION") })
}

fn reply(id: &Value, result: Result<Value, RpcError>) -> Response {
    match result {
        Ok(mut result) => {
            if let Some(result) = result.as_object_mut() {
                result.insert("resultType".to_owned(), json!("complete"));
                let meta = json!({ "io.modelcontextprotocol/serverInfo": server() });
                result.insert("_meta".to_owned(), meta);
            }
            Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response()
        }
        Err(error) => {
            let mut detail = json!({ "code": error.code, "message": error.message });
            if let (Some(data), Some(detail)) = (error.data, detail.as_object_mut()) {
                detail.insert("data".to_owned(), data);
            }
            let body = json!({ "jsonrpc": "2.0", "id": id, "error": detail });
            (error.status, Json(body)).into_response()
        }
    }
}

/// Whoever comes in here is an agent, even if it doesn't say so.
fn name(author: Author, message: &Message) -> Author {
    if author.r#type == AuthorType::Agent {
        return author;
    }
    let client = message
        .params
        .get("_meta")
        .and_then(|meta| meta.get("io.modelcontextprotocol/clientInfo"))
        .and_then(|client| client.get("name"))
        .and_then(Value::as_str);
    Author::agent(client.unwrap_or("An agent"))
}

/// The address the director's own browser uses, for links.
fn origin(headers: &HeaderMap) -> String {
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let host = header("x-forwarded-host").or_else(|| header("host"));
    let scheme = header("x-forwarded-proto").unwrap_or("http");
    format!("{scheme}://{}", host.unwrap_or("localhost"))
}
