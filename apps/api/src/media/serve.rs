use alm_core::data::library::Sha256Hex;
use axum::body::Body;
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::Response;
use serde::Deserialize;
use tower::ServiceExt;
use tower_http::services::ServeFile;
use uuid::Uuid;

use crate::db::{At, Id};
use crate::error::ApiError;
use crate::{App, Shared};

#[derive(Debug, Deserialize)]
pub(crate) struct Download {
    name: Option<String>,
}

/// `GET /media/{sha256}`
pub(crate) async fn serve(
    State(app): Shared,
    Path(sha): Path<String>,
    Query(download): Query<Download>,
    request: Request,
) -> Result<Response, ApiError> {
    let sha = Sha256Hex::try_from(sha).map_err(|_error| ApiError::NotFound)?;
    let (mime, silent_only, is_old_copy): (String, bool, bool) = sqlx::query_as(
        // The second question looks at every file there is, so it only follows a yes to the first.
        "select mime, exists (
             select 1 from entities
             where kind = 'asset' and data ->> 'sha256' = $1 and data -> 'silentOnly' = 'true'
         ), case when exists (
             select 1 from entities as asset
                 join revisions on entity_id = asset.id
                 join json_each(revisions.data, '$.derived') as copy
             where kind = 'asset' and asset.data -> 'silentOnly' = 'true' and copy.value = $1
         ) then not exists (
             select 1 from entities
             where kind = 'asset' and (not deleted or data -> 'silentOnly' = 'true')
                 and (data ->> 'sha256' = $1
                     or $1 in (select value from json_each(data, '$.derived')))
         ) else false end
         from blobs where sha256 = $1",
    )
    .bind(sha.as_str())
    .fetch_optional(&app.db.reader)
    .await?
    .ok_or(ApiError::NotFound)?;
    let for_worker = silent_only && holds_derive_lease(&app, request.headers(), &sha).await?;
    if silent_only && !for_worker {
        return Err(ApiError::Forbidden(
            "This clip is silent-only, so its original stays put.",
        ));
    }

    if is_old_copy {
        return Err(ApiError::Forbidden(
            "This copy is from before its clip was silent-only, so it is gone.",
        ));
    }

    let served = match ServeFile::new(app.files.whole(&sha)).oneshot(request).await {
        Ok(response) => response,
        Err(never) => match never {},
    };
    let mut response = served.map(Body::new);
    if response.status().is_success() {
        let headers = response.headers_mut();
        headers.insert(header::CONTENT_TYPE, value(&mime));
        let caching = if for_worker {
            "no-store"
        } else {
            "private, max-age=31536000, immutable"
        };
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(caching));
        // An uploaded page or drawing must not run as part of ALM.
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("script-src 'none'"),
        );
        headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        if let Some(name) = download.name {
            let name = percent_encode(&name);
            let disposition = format!("attachment; filename*=UTF-8''{name}");
            headers.insert(header::CONTENT_DISPOSITION, value(&disposition));
        }
    }
    Ok(response)
}

/// The worker needs a silent-only original once, to make the silent copy.
async fn holds_derive_lease(
    app: &App,
    headers: &HeaderMap,
    sha: &Sha256Hex,
) -> Result<bool, sqlx::Error> {
    let lease = headers
        .get("x-alm-lease")
        .and_then(|lease| lease.to_str().ok());
    let Some(lease) = lease.and_then(|lease| Uuid::parse_str(lease).ok()) else {
        return Ok(false);
    };
    sqlx::query_scalar(
        "select exists (
             select 1 from job_leases
             join entities as job on job.id = job_id
             join entities as asset on asset.id = job.data ->> '$.input.assetId'
             where lease = $1 and expires_at > $3
               and job.data ->> 'type' = 'derive' and job.data ->> 'status' = 'running'
               and asset.kind = 'asset' and asset.data ->> 'sha256' = $2
         )",
    )
    .bind(Id(lease))
    .bind(sha.as_str())
    .bind(At(app.clock.now()))
    .fetch_one(&app.db.reader)
    .await
}

fn value(text: &str) -> HeaderValue {
    HeaderValue::from_str(text).unwrap_or(HeaderValue::from_static("application/octet-stream"))
}

pub(crate) fn percent_encode(name: &str) -> String {
    let mut encoded = String::with_capacity(name.len());
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_') {
            encoded.push(char::from(byte));
        } else {
            encoded.push('%');
            encoded.extend(
                [byte >> 4, byte & 15]
                    .map(|half| char::from_digit(half.into(), 16))
                    .iter()
                    .flatten(),
            );
        }
    }
    encoded
}
