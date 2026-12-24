use std::path::Path;

use axum::Router;
use axum::http::{HeaderValue, header};
use axum::response::Response;
use tower::ServiceBuilder;
use tower_http::compression::CompressionLayer;
use tower_http::compression::predicate::{DefaultPredicate, NotForContentType, Predicate};
use tower_http::services::{ServeDir, ServeFile};

/// The built web app. Files under `/assets` have a hash in their name and never change. Every
/// other path is a file at the root or a place inside the app.
pub(crate) fn router(folder: &Path) -> Router {
    let assets = ServiceBuilder::new()
        .map_response(|response| cache(response, "private, max-age=31536000, immutable"))
        .service(ServeDir::new(folder.join("assets")));
    let pages = ServiceBuilder::new()
        .map_response(|response| cache(response, "no-cache"))
        .service(ServeDir::new(folder).fallback(ServeFile::new(folder.join("index.html"))));
    Router::new()
        .nest_service("/assets", assets)
        .fallback_service(pages)
        .layer(compression())
}

fn cache<B>(mut response: Response<B>, policy: &'static str) -> Response<B> {
    if response.status().is_success() {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static(policy));
    }
    // A rollback brings back an older file, and an old date would tell the browser to keep the
    // newer page it has.
    response.headers_mut().remove(header::LAST_MODIFIED);
    response
}

/// Shrinks text. Pictures, event streams and small answers pass through as they are.
pub(crate) fn compression() -> CompressionLayer<impl Predicate> {
    CompressionLayer::new().compress_when(
        DefaultPredicate::new()
            .and(NotForContentType::const_new("font/"))
            .and(NotForContentType::const_new("video/"))
            .and(NotForContentType::const_new("audio/")),
    )
}
