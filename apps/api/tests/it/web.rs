use reqwest::{Method, StatusCode};
use sqlx::PgPool;

use crate::harness::Alm;

#[sqlx::test]
async fn the_web_app_is_served_and_cached_right(pool: PgPool) {
    let dist = tempfile::tempdir().unwrap();
    std::fs::create_dir(dist.path().join("assets")).unwrap();
    std::fs::write(dist.path().join("index.html"), "<title>ALM</title>").unwrap();
    std::fs::write(
        dist.path().join("assets/app-1a2b.js"),
        "let film = 1;\n".repeat(200),
    )
    .unwrap();
    let web_dir = dist.path().to_path_buf();
    let alm = Alm::start_with(pool, |config| config.web_dir = Some(web_dir)).await;

    for page in ["/", "/projects/x/scene/y?t=3"] {
        let response = alm.get(page).await;
        assert_eq!(response.headers()["cache-control"], "no-cache", "{page}");
        assert_eq!(response.text().await.unwrap(), "<title>ALM</title>");
    }
    let script = alm
        .request(Method::GET, "/assets/app-1a2b.js")
        .header("Accept-Encoding", "br, gzip");
    let script = script.send().await.unwrap();
    assert_eq!(script.headers()["content-encoding"], "br");
    assert_eq!(
        script.headers()["cache-control"],
        "private, max-age=31536000, immutable"
    );
    // An old page asking for a script that is gone must hear so, not get the app as JavaScript.
    assert_eq!(
        alm.get("/assets/old-9z.js").await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(alm.get("/api/nope").await.status(), StatusCode::NOT_FOUND);
}

/// A page elsewhere can give its own name this machine's address. The browser then takes the server
/// for that page's own, and only the `Host` it sends says otherwise.
#[sqlx::test]
async fn a_name_that_is_not_this_machines_is_refused(pool: PgPool) {
    let dist = tempfile::tempdir().unwrap();
    std::fs::write(dist.path().join("index.html"), "<title>ALM</title>").unwrap();
    let web_dir = dist.path().to_path_buf();
    let alm = Alm::start_with(pool, |config| config.web_dir = Some(web_dir)).await;
    let status = async |path: &str, hosts: &[&str]| {
        let request = hosts
            .iter()
            .fold(alm.request(Method::GET, path), |request, host| {
                request.header("Host", *host)
            });
        request.send().await.unwrap().status()
    };
    for path in ["/", "/api/health", "/api/sync?scope=studio"] {
        for host in ["127.0.0.1", "localhost:4300", "[::1]", "[::1]:4300"] {
            assert_eq!(status(path, &[host]).await, StatusCode::OK, "{path} {host}");
        }
        for hosts in [
            &["evil.example"][..],
            &["evil.example:4300"],
            &["localhost.evil.example"],
            &["localhost", "evil.example"],
        ] {
            let refused = status(path, hosts).await;
            assert_eq!(refused, StatusCode::FORBIDDEN, "{path} {hosts:?}");
        }
    }
    // Writes and the agents' tools are behind the same check.
    for path in ["/api/changes", "/mcp"] {
        let request = alm
            .request(Method::POST, path)
            .header("Host", "evil.example");
        let refused = request.body("{}").send().await.unwrap();
        assert_eq!(refused.status(), StatusCode::FORBIDDEN, "{path}");
    }
}
