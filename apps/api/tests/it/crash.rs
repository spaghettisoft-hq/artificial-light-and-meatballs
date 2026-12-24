use std::process::Stdio;
use std::time::Duration;

use alm_protocol::Entities;
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use uuid::Uuid;

use crate::harness::{beat_data, create, patch, project_data, scene_data};

const EDITS: i64 = 80;

/// The real program, so that a kill is a real kill.
async fn start(pool: &PgPool, media: &std::path::Path) -> (Child, String) {
    let options = pool.connect_options();
    let socket = options.get_socket().map_or_else(
        || options.get_host().to_owned(),
        |socket| socket.display().to_string(),
    );
    let database = options.get_database().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_alm-api"))
        .env("ALM_BIND", "127.0.0.1:0")
        .env(
            "ALM_DATABASE_URL",
            format!("postgres://alm@localhost/{database}?host={socket}"),
        )
        .env("ALM_MEDIA_DIR", media)
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    loop {
        let line = lines
            .next_line()
            .await
            .unwrap()
            .expect("the server did not start");
        if let Some((_, address)) = line.split_once("listening on ") {
            return (child, address.to_owned());
        }
    }
}

/// Sends one change, or gives up when the server is gone, like a closed laptop would.
async fn send(http: &reqwest::Client, origin: &str, change: &Value) -> Option<Entities> {
    let request = http
        .post(format!("{origin}/api/changes"))
        .header("X-ALM", "1")
        .json(change);
    let response = request.send().await.ok()?;
    assert!(
        response.status().is_success(),
        "{}",
        response.text().await.unwrap()
    );
    response.json().await.ok()
}

/// The director types without a pause while the server is killed under him again and again. Every
/// keystroke lands exactly once, in order.
#[sqlx::test]
async fn typing_survives_a_server_that_keeps_dying(pool: PgPool) {
    let media = tempfile::tempdir().unwrap();
    let http = reqwest::Client::new();
    let (project, scene, beat) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let mut outbox = vec![json!({ "id": Uuid::now_v7(), "label": "New", "ops": [
        create("project", project, None, project_data("studio")),
        create("scene", scene, Some(project), scene_data()),
        create("beat", beat, Some(project), beat_data(scene, "")),
    ]})];
    outbox.extend((1..=EDITS).map(|rev| {
        let line = "x".repeat(usize::try_from(rev).unwrap());
        json!({ "id": Uuid::now_v7(), "label": "Typing", "ops": [patch(beat, rev, json!({ "line": line }))] })
    }));

    let mut sent = 0;
    let mut kills = 0;
    while sent < outbox.len() {
        let (mut server, origin) = start(&pool, media.path()).await;
        // A little longer each time, so the kill lands at a different point in a request.
        let life = Duration::from_micros(3_000 + 1_700 * kills);
        let typing = async {
            while sent < outbox.len() && send(&http, &origin, &outbox[sent]).await.is_some() {
                sent += 1;
            }
        };
        tokio::select! {
            () = typing => {}
            () = async {
                tokio::time::sleep(life).await;
                server.start_kill().unwrap();
                std::future::pending::<()>().await;
            } => {}
        }
        server.kill().await.unwrap();
        kills += 1;
    }
    assert!(kills > 2, "the server was never killed while typing");

    let lines: Vec<(i64, String)> = sqlx::query_as(
        "select rev, data ->> 'line' from revisions where entity_id = $1 order by rev",
    )
    .bind(beat)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(lines.len(), outbox.len());
    for (rev, line) in lines {
        assert_eq!(line.len(), usize::try_from(rev - 1).unwrap());
    }
}

/// After a rollback, the database holds a migration this release has never heard of.
#[sqlx::test]
async fn an_older_release_starts_on_a_newer_database(pool: PgPool) {
    sqlx::query(
        "insert into _sqlx_migrations (version, description, success, checksum, execution_time)
         values (9999, 'from the future', true, '', 0)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let media = tempfile::tempdir().unwrap();
    let (mut server, _origin) = start(&pool, media.path()).await;
    server.kill().await.unwrap();
}
