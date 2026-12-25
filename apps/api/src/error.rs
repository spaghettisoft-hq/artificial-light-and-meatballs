use std::io;

use alm_core::Refusal;
use alm_core::newer::read_strictly;
use alm_protocol::{ConflictBody, ErrorBody, ErrorDetail};
use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{FromRequest, Request};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::diagnostics;
use crate::integrity::is_damage;

/// Every way a request can fail.
#[derive(Debug, thiserror::Error)]
pub(crate) enum ApiError {
    #[error(transparent)]
    Refused(#[from] Refusal),
    /// It could be asked for, and isn't allowed as things are now. The director can change that.
    #[error("{0}")]
    NotNow(Refusal),
    #[error("two people changed the same thing")]
    Conflict(ConflictBody),
    #[error("the upload is at {0}")]
    Offset(u64),
    #[error("the lease has gone to another worker")]
    LeaseLost,
    #[error("the page was too late")]
    TooLate,
    /// How asking the page ended without an answer.
    #[error("the page didn't answer: {0}")]
    Unanswered(&'static str),
    /// No secret, or none of this start's.
    #[error("nobody knows who is asking")]
    Unauthorized,
    #[error("{0}")]
    Forbidden(&'static str),
    #[error("not found")]
    NotFound,
    /// An id of a tool or model that isn't in this computer's catalog.
    #[error("{0}")]
    UnknownTool(String),
    #[error("the studio came back from a backup since")]
    OtherEpoch,
    /// It came after the server let go of its folder, or was about to.
    #[error("the server is stopping")]
    Stopping,
    #[error("the database is damaged")]
    Damaged,
    #[error("the database failed: {0}")]
    Database(#[from] sqlx::Error),
    #[error("a file failed: {0}")]
    File(io::Error),
}

/// On an answer that found the database damaged, so that whoever passes it on can stop all writing.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Damaged;

impl From<io::Error> for ApiError {
    fn from(error: io::Error) -> Self {
        if error.kind() == io::ErrorKind::StorageFull {
            return Refusal::new(
                "storage_full",
                "The studio's disk is full. Free some space first.",
            )
            .into();
        }
        Self::File(error)
    }
}

impl From<JsonRejection> for ApiError {
    fn from(rejection: JsonRejection) -> Self {
        Refusal::invalid(format!(
            "ALM can't read that request: {}.",
            rejection.body_text()
        ))
        .into()
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Conflict(body) => return (StatusCode::CONFLICT, Json(body)).into_response(),
            Self::Offset(offset) => {
                let error = detail("offset", "That part starts in the wrong place.");
                let body = json!({ "error": error, "offset": offset });
                return (StatusCode::CONFLICT, Json(body)).into_response();
            }
            Self::Refused(Refusal { code, message }) => {
                (StatusCode::UNPROCESSABLE_ENTITY, code, message.into_owned())
            }
            Self::NotNow(Refusal { code, message }) => {
                (StatusCode::CONFLICT, code, message.into_owned())
            }
            Self::LeaseLost => (
                StatusCode::CONFLICT,
                "lease_lost",
                "This job has moved on, so stop working on it.".to_owned(),
            ),
            Self::TooLate => (
                StatusCode::CONFLICT,
                "too_late",
                "Splicey isn't waiting for this any more, so leave it.".to_owned(),
            ),
            Self::Unanswered(code) => (
                StatusCode::REQUEST_TIMEOUT,
                code,
                "The director's page didn't answer.".to_owned(),
            ),
            Self::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                "unauthorized",
                "ALM has started again since, or this isn't its own window. Open it from ALM."
                    .to_owned(),
            ),
            Self::Forbidden(message) => (StatusCode::FORBIDDEN, "forbidden", message.to_owned()),
            Self::NotFound => (
                StatusCode::NOT_FOUND,
                "not_found",
                "ALM doesn't have that.".to_owned(),
            ),
            Self::UnknownTool(message) => (StatusCode::BAD_REQUEST, "unknown_tool", message),
            // A page keeps what it could not send, and sends it again after this.
            Self::OtherEpoch => (
                StatusCode::TOO_EARLY,
                "other_epoch",
                "ALM came back from a backup. Read everything again before you send this."
                    .to_owned(),
            ),
            Self::Stopping => (
                StatusCode::SERVICE_UNAVAILABLE,
                "stopping",
                "ALM is closing. Try again once it is open.".to_owned(),
            ),
            Self::Database(error) if is_damage(&error) => {
                let class = diagnostics::class(&error);
                tracing::error!(%error, error_class = class, "a request failed");
                return Self::Damaged.into_response();
            }
            Self::Damaged => return damaged(),
            Self::Database(_) | Self::File(_) => {
                let class = diagnostics::class(&self);
                tracing::error!(error = %self, error_class = class, "a request failed");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "server",
                    "Something broke on the ALM server. Try again in a moment.".to_owned(),
                )
            }
        };
        (
            status,
            Json(ErrorBody {
                error: detail(code, &message),
            }),
        )
            .into_response()
    }
}

fn damaged() -> Response {
    let message = "The studio's database is damaged. Start ALM again, and it comes back from its last backup. \
                   What you do until then stays on this device.";
    let error = detail("damaged", message);
    let mut response = (StatusCode::SERVICE_UNAVAILABLE, Json(ErrorBody { error })).into_response();
    response.extensions_mut().insert(Damaged);
    response
}

fn detail(code: &str, message: &str) -> ErrorDetail {
    ErrorDetail {
        code: code.to_owned(),
        message: message.to_owned(),
    }
}

/// A JSON body whose errors look like every other error. It has no field that ALM doesn't know.
#[derive(Debug)]
pub(crate) struct Body<T>(pub(crate) T);

impl<S: Send + Sync, T: DeserializeOwned + Serialize> FromRequest<S> for Body<T> {
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, ApiError> {
        let Json(sent) = Json::<Value>::from_request(req, state).await?;
        let read = read_strictly(&sent)
            .map_err(|error| Refusal::invalid(format!("ALM can't read that request: {error}.")))?;
        check_text(&sent)?;
        Ok(Self(read))
    }
}

/// Refuses U+0000 in any text or name. SQLite keeps it, but its functions stop reading there, and so does
/// much of what the text goes to later.
pub(crate) fn check_text(sent: &Value) -> Result<(), Refusal> {
    let is_fine = match sent {
        Value::String(text) => !text.contains('\0'),
        Value::Array(values) => return values.iter().try_for_each(check_text),
        Value::Object(fields) => {
            fields.values().try_for_each(check_text)?;
            !fields.keys().any(|name| name.contains('\0'))
        }
        Value::Null | Value::Bool(_) | Value::Number(_) => true,
    };
    if is_fine {
        return Ok(());
    }
    Err(Refusal::invalid(
        "That text has a hidden character ALM can't store.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hidden_character_is_found_however_deep_it_is() {
        for bad in [
            json!("a\0b"),
            json!([1, { "a": ["\0"] }]),
            json!({ "a": { "b\0": null } }),
        ] {
            assert!(check_text(&bad).is_err(), "{bad}");
        }
        assert!(check_text(&json!({ "a": ["b\n\u{1}", true, null] })).is_ok());
    }
}
