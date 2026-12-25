//! Who gets in, as whom, and how it ends.

use std::time::{Duration, Instant};

use alm_api::clock::Clock;
use alm_api::{COOKIE, Server};
use reqwest::{Method, RequestBuilder, StatusCode, Url, header};
use serde_json::{Value, json};
use time::OffsetDateTime;
use tokio::net::TcpListener;
use uuid::Uuid;

use crate::harness::{Alm, config_in, create, ok, project_data, stranger};

const TOOLS: &str = r#"{ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }"#;

async fn status(request: RequestBuilder) -> StatusCode {
    request.send().await.unwrap().status()
}

fn cookie(token: &str) -> String {
    format!("theme=dark; {COOKIE}={token}")
}

#[sqlx::test]
async fn nobody_reads_or_writes_without_a_secret_of_this_start() {
    let web = tempfile::tempdir().unwrap();
    std::fs::write(web.path().join("index.html"), "<title>ALM</title>").unwrap();
    let web_dir = web.path().to_path_buf();
    let alm = Alm::start_with(|config| config.web_dir = Some(web_dir)).await;
    let (owner, agent) = (alm.server.owner_token().to_owned(), alm.agent_token());
    let http = stranger();
    let (most, last) = owner.split_at(63);
    let near = format!("{most}{}", if last == "0" { "1" } else { "0" });
    let refused: [(&str, Option<(&str, String)>); 9] = [
        ("nothing", None),
        ("a wrong cookie", Some(("cookie", cookie(&"0".repeat(64))))),
        ("an empty cookie", Some(("cookie", cookie("")))),
        ("nearly the cookie", Some(("cookie", cookie(&near)))),
        (
            "the agents' secret as a cookie",
            Some(("cookie", cookie(&agent))),
        ),
        (
            "the cookie as a bearer",
            Some(("authorization", format!("Bearer {owner}"))),
        ),
        (
            "another scheme",
            Some(("authorization", format!("Basic {agent}"))),
        ),
        ("no scheme", Some(("authorization", agent.clone()))),
        (
            "who used to be the owner",
            Some(("x-alm-user", "director@example.com".to_owned())),
        ),
    ];
    let media = format!("/media/{}", "a".repeat(64));
    for (what, header) in &refused {
        for (method, path) in [
            (Method::GET, "/api/sync?scope=studio"),
            (Method::GET, "/api/events"),
            (Method::GET, "/api/nothing"),
            (Method::GET, media.as_str()),
            (Method::POST, "/api/changes"),
            (Method::POST, "/api/worker/claim"),
            (Method::POST, "/mcp"),
            (Method::GET, "/mcp"),
        ] {
            let mut request = http.request(method, format!("{}{path}", alm.origin));
            request = request.header("X-ALM", "1").body(TOOLS);
            if let Some((name, value)) = header {
                request = request.header(*name, value);
            }
            let answer = request.send().await.unwrap();
            assert_eq!(answer.status(), StatusCode::UNAUTHORIZED, "{what}: {path}");
            let body: Value = answer.json().await.unwrap();
            assert_eq!(body["error"]["code"], "unauthorized");
        }
    }
    // A wrong `Authorization` isn't made good by a cookie, and two of them are none.
    let both = alm.request(Method::GET, "/api/settings").bearer_auth("no");
    assert_eq!(status(both).await, StatusCode::UNAUTHORIZED);
    let twice = alm.as_agent(Method::GET, "/api/settings").bearer_auth("no");
    assert_eq!(status(twice).await, StatusCode::UNAUTHORIZED);

    // These have nothing of the director's in them.
    for open in ["/", "/p/1/board", "/api/health"] {
        let open = http.get(format!("{}{open}", alm.origin));
        assert_eq!(status(open).await, StatusCode::OK);
    }
    assert_eq!(alm.get("/api/settings").await.status(), StatusCode::OK);
    let agent = alm.as_agent(Method::GET, "/api/settings");
    assert_eq!(status(agent).await, StatusCode::OK);
}

#[sqlx::test]
async fn each_start_has_secrets_of_its_own_and_only_its_user_can_read_them() {
    let alm = Alm::start().await;
    let (cookie, old) = (cookie(alm.server.owner_token()), alm.agent_token());
    let file: Value = serde_json::from_slice(&std::fs::read(alm.session_file()).unwrap()).unwrap();
    assert_eq!(file["origin"], alm.origin);
    assert_eq!(file["pid"], std::process::id());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(alm.session_file()).unwrap();
        assert_eq!(mode.permissions().mode() & 0o777, 0o600);
    }
    alm.server.stop().await;
    assert!(!alm.session_file().exists());

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let next = Server::start(config_in(alm.folder.path()), listener).await;
    let next = next.unwrap();
    assert_ne!(alm.agent_token(), old);
    let url = format!("{}/api/settings", next.origin());
    let owner = stranger().get(&url).header("cookie", cookie);
    assert_eq!(status(owner).await, StatusCode::UNAUTHORIZED);
    let agent = stranger().get(&url).bearer_auth(old);
    assert_eq!(status(agent).await, StatusCode::UNAUTHORIZED);
    let agent = stranger().get(&url).bearer_auth(alm.agent_token());
    assert_eq!(status(agent).await, StatusCode::OK);
}

#[sqlx::test]
async fn a_write_needs_its_mark_and_an_agent_signs_its_work() {
    let alm = Alm::start().await;
    let change = |id: Uuid| {
        let ops = [create("project", id, None, project_data("studio"))];
        json!({ "id": Uuid::now_v7(), "label": "New", "ops": ops })
    };
    // What a page on another port of this machine can send with the cookie.
    let url = format!("{}/api/changes", alm.origin);
    let bare = alm.http.post(&url).json(&change(Uuid::now_v7()));
    assert_eq!(status(bare).await, StatusCode::FORBIDDEN);
    let bare = stranger().post(&url).bearer_auth(alm.agent_token());
    let bare = bare.json(&change(Uuid::now_v7()));
    assert_eq!(status(bare).await, StatusCode::FORBIDDEN);

    let owner = json!({ "type": "owner", "name": "Director" });
    let agent = |name: &str| json!({ "type": "agent", "name": name });
    let as_owner = || alm.request(Method::POST, "/api/changes");
    let as_agent = || alm.as_agent(Method::POST, "/api/changes");
    for (request, author) in [
        (as_owner(), owner),
        (as_owner().header("X-ALM-Agent", "writer"), agent("writer")),
        (as_agent().header("X-ALM-Agent", "writer"), agent("writer")),
        (as_agent(), agent("An agent")),
    ] {
        let done = request.json(&change(Uuid::now_v7())).send().await.unwrap();
        let done: Value = ok(done).await;
        assert_eq!(done["entities"][0]["updatedBy"], author);
    }
}

/// Whatever an agent says about itself, it can't do what only the director's own hand does.
#[sqlx::test]
async fn an_agent_never_passes_for_the_director() {
    let alm = Alm::start().await;
    let resume = "/api/providers/fake/resume";
    let owner = alm.request(Method::POST, resume).json(&json!({}));
    assert_eq!(status(owner).await, StatusCode::OK);
    let agent = || alm.as_agent(Method::POST, resume);
    for request in [
        agent(),
        agent().header("X-ALM-Agent", ""),
        agent().header("X-ALM-Agent", "owner"),
        agent().header("X-ALM-User", "director@example.com"),
        agent().header("X-Forwarded-For", "127.0.0.1"),
        // Even one that got hold of the cookie and sends both.
        agent().header("cookie", cookie(alm.server.owner_token())),
        // The director's own page, when it works for an agent.
        alm.request(Method::POST, resume)
            .header("X-ALM-Agent", "Splicey"),
    ] {
        let refused = status(request.json(&json!({}))).await;
        assert_eq!(refused, StatusCode::FORBIDDEN);
    }
}

#[sqlx::test]
async fn the_agents_tools_take_only_the_agents_secret_and_no_web_page() {
    let alm = Alm::start().await;
    let with_cookie = alm.request(Method::POST, "/mcp").body(TOOLS);
    assert_eq!(status(with_cookie).await, StatusCode::UNAUTHORIZED);
    let agent = || alm.as_agent(Method::POST, "/mcp").body(TOOLS);
    assert_eq!(status(agent()).await, StatusCode::OK);
    for origin in [alm.origin.as_str(), "https://example.com", "null"] {
        let page = agent().header("Origin", origin);
        assert_eq!(status(page).await, StatusCode::FORBIDDEN, "{origin}");
    }
}

#[sqlx::test]
async fn a_ticket_lets_in_one_browser_once_and_soon() {
    let start = OffsetDateTime::from_unix_timestamp(1_800_000_000).unwrap();
    let clock = Clock::by_hand(start);
    let alm = Alm::start_at(clock.clone(), |_| {}).await;
    let http = stranger();
    let place = "/p/1/board?scene=2&f=3";
    let door = alm.server.ticket(place).unwrap();
    assert!(!door.contains(alm.server.owner_token()));

    let entered = http.get(&door).send().await.unwrap();
    assert_eq!(entered.status(), StatusCode::SEE_OTHER);
    assert_eq!(entered.headers()[header::LOCATION], place);
    assert_eq!(entered.headers()[header::CACHE_CONTROL], "no-store");
    let cookie = entered.headers()[header::SET_COOKIE].to_str().unwrap();
    let (pair, rules) = cookie.split_once("; ").unwrap();
    assert_eq!(pair, format!("{COOKIE}={}", alm.server.owner_token()));
    // `Secure` would keep it from coming back over plain HTTP.
    // A `Domain` would make a browser at `localhost` or `[::1]` throw it away.
    assert_eq!(rules, "Path=/; HttpOnly; SameSite=Strict");
    let settings = http.get(format!("{}/api/settings", alm.origin));
    let settings = settings.header(header::COOKIE, pair);
    assert_eq!(status(settings).await, StatusCode::OK);

    let again = http.get(&door).send().await.unwrap();
    assert_eq!(again.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(again.headers()[header::CACHE_CONTROL], "no-store");
    assert!(!again.headers().contains_key(header::SET_COOKIE));

    let (soon, late) = (alm.server.ticket("/"), alm.server.ticket("/"));
    clock.set(start + time::Duration::seconds(29));
    assert_eq!(status(http.get(soon.unwrap())).await, StatusCode::SEE_OTHER);
    clock.set(start + time::Duration::seconds(30));
    assert_eq!(
        status(http.get(late.unwrap())).await,
        StatusCode::UNAUTHORIZED
    );
}

#[sqlx::test]
async fn a_ticket_never_leads_out_of_alm() {
    let alm = Alm::start().await;
    let http = stranger();
    for outside in [
        "https://evil.example/",
        "//evil.example",
        "/\\evil.example",
        "/\t/evil.example",
        "evil.example",
        "",
    ] {
        assert!(alm.server.ticket(outside).is_err(), "{outside:?}");
        // The link is good, and somebody changed where it goes.
        let door = alm.server.ticket("/").unwrap();
        let door = door.split_once("&to=").unwrap().0.to_owned();
        let changed = Url::parse_with_params(&door, [("to", outside)]).unwrap();
        let answer = http.get(changed).send().await.unwrap();
        assert_eq!(answer.status(), StatusCode::BAD_REQUEST, "{outside:?}");
        assert!(!answer.headers().contains_key(header::LOCATION));
        assert!(!answer.headers().contains_key(header::SET_COOKIE));
        assert_eq!(status(http.get(door)).await, StatusCode::BAD_REQUEST);
    }
    let made_up = format!("{}/enter?ticket={}&to=/", alm.origin, "0".repeat(64));
    assert_eq!(status(http.get(made_up)).await, StatusCode::UNAUTHORIZED);
}

/// An open page and an idle worker would each keep the server from ever ending.
#[sqlx::test]
async fn stopping_ends_streams_and_waiting_workers_within_a_second() {
    let alm = Alm::start_with(|config| config.claim_wait = Duration::from_secs(25)).await;
    let project = alm.project().await;
    let mut streams = Vec::new();
    for _ in 0..3 {
        streams.push(alm.get("/api/events").await);
    }
    let claim = alm.as_agent(Method::POST, "/api/worker/claim");
    let claim = claim.json(&json!({ "worker": "mini", "types": ["render"] }));
    let claim = tokio::spawn(claim.send());
    // Until it waits. It has nothing else to do by then.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!claim.is_finished());

    let from = Instant::now();
    alm.server.stop().await;
    let took = from.elapsed();
    println!("stopped in {took:?}");
    assert!(took < Duration::from_secs(1), "{took:?}");
    let claim = claim.await.unwrap().unwrap();
    assert_eq!(claim.status(), StatusCode::NO_CONTENT);
    for mut stream in streams {
        // A clean end, and not a line that broke.
        while stream.chunk().await.unwrap().is_some() {}
    }
    let gone = stranger().get(format!("{}/api/health", alm.origin));
    assert!(gone.send().await.unwrap_err().is_connect());

    // Everything is in the one file.
    let data = alm.folder.path().join("data");
    let mut left: Vec<_> = std::fs::read_dir(&data)
        .unwrap()
        .map(|file| file.unwrap().file_name())
        .collect();
    left.sort();
    assert_eq!(left, ["backups", "studio.db", "studio.lock"]);
    // Twice is as good as once.
    alm.server.stop().await;
    let db = alm_api::db::Db::open(&data).await.unwrap();
    let kept: i64 = sqlx::query_scalar("select count(*) from entities where id = $1")
        .bind(alm_api::db::Id(project))
        .fetch_one(&db.reader)
        .await
        .unwrap();
    assert_eq!(kept, 1);
}

/// Somebody who sends half a request and then nothing can't hold the app open.
#[sqlx::test]
async fn a_stuck_request_holds_the_end_up_only_for_a_moment() {
    use tokio::io::AsyncWriteExt;

    let alm = Alm::start().await;
    let address = alm.origin.trim_start_matches("http://");
    let mut line = tokio::net::TcpStream::connect(address).await.unwrap();
    let half = format!(
        "POST /api/changes HTTP/1.1\r\nHost: {address}\r\nCookie: {}\r\nX-ALM: 1\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{{",
        cookie(alm.server.owner_token())
    );
    line.write_all(half.as_bytes()).await.unwrap();
    // It has to arrive first.
    tokio::time::sleep(Duration::from_millis(200)).await;
    let from = Instant::now();
    alm.server.stop().await;
    let took = from.elapsed();
    assert!(took >= Duration::from_millis(900), "nothing was stuck");
    assert!(took < Duration::from_millis(2500), "{took:?}");
}

/// Whether another server could have the studio right now.
fn is_free(folder: &std::path::Path) -> bool {
    let lock = std::fs::File::options()
        .write(true)
        .open(folder.join("data/studio.lock"))
        .unwrap();
    // Closing it isn't enough while another test starts a program.
    lock.try_lock().is_ok_and(|()| lock.unlock().is_ok())
}

async fn start_in(folder: &std::path::Path) -> Result<Server, alm_api::StartError> {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    Server::start(config_in(folder), listener).await
}

#[sqlx::test]
async fn the_studio_is_free_as_soon_as_the_server_has_stopped() {
    let alm = Alm::start().await;
    for _ in 0..5 {
        // Its connection stays open for more.
        assert_eq!(alm.get("/api/settings").await.status(), StatusCode::OK);
    }
    assert!(!is_free(alm.folder.path()));
    alm.server.stop().await;
    assert!(is_free(alm.folder.path()));
    let next = start_in(alm.folder.path()).await.unwrap();
    next.stop().await;
    assert!(is_free(alm.folder.path()));
}

/// It could still write a file, so no other server may have the folder before it is over.
#[sqlx::test]
async fn an_upload_that_outlives_the_server_keeps_the_studio_locked() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let alm = Alm::start().await;
    let upload = json!({
        "name": "window.mp4", "sha256": "a".repeat(64), "bytes": 8, "mime": "video/mp4",
        "workspace": "studio"
    });
    let upload: Value = ok(alm.post("/api/uploads", &upload).await).await;
    let id = upload["uploadId"].as_str().unwrap();
    let address = alm.origin.trim_start_matches("http://");
    let mut line = tokio::net::TcpStream::connect(address).await.unwrap();
    let half = format!(
        "PATCH /api/uploads/{id} HTTP/1.1\r\nHost: {address}\r\nCookie: {}\r\nX-ALM: 1\r\nUpload-Offset: 0\r\nConnection: close\r\nContent-Length: 8\r\n\r\nhalf",
        cookie(alm.server.owner_token())
    );
    line.write_all(half.as_bytes()).await.unwrap();
    // It has to arrive first.
    tokio::time::sleep(Duration::from_millis(200)).await;
    alm.server.stop().await;
    assert!(!is_free(alm.folder.path()), "the upload is still there");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!is_free(alm.folder.path()), "the upload is still there");

    line.write_all(b"half").await.unwrap();
    let mut answer = String::new();
    line.read_to_string(&mut answer).await.unwrap();
    // Its database is closed by now.
    assert!(answer.starts_with("HTTP/1.1 500"), "{answer}");
    let next = start_in(alm.folder.path()).await.unwrap();
    next.stop().await;
}

/// Agents would look for a server that isn't there.
#[sqlx::test]
async fn a_server_that_cannot_start_leaves_no_session_behind() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("data/session.json");
    let media = folder.path().join("media");
    std::fs::write(&media, "in the way").unwrap();
    // The second time there is one from a server that died.
    for _ in 0..2 {
        start_in(folder.path()).await.unwrap_err();
        assert!(!file.exists());
        assert!(is_free(folder.path()));
        std::fs::write(&file, "{}").unwrap();
    }
    std::fs::remove_file(&media).unwrap();
    let server = start_in(folder.path()).await.unwrap();
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.contains(server.origin()));
    server.stop().await;
}

#[cfg(unix)]
#[sqlx::test]
async fn a_second_server_leaves_the_socket_of_the_first_alone() {
    async fn answers(path: &std::path::Path) -> bool {
        let client = reqwest::Client::builder().unix_socket(path).build();
        let health = client.unwrap().get("http://localhost/api/health");
        health
            .send()
            .await
            .is_ok_and(|answer| answer.status() == StatusCode::OK)
    }
    let (folder, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let path = folder.path().join("alm.sock");
    let start =
        async |folder: &std::path::Path| Server::start_on_socket(config_in(folder), &path).await;
    let first = start(folder.path()).await.unwrap();
    assert!(answers(&path).await);
    let session = std::fs::read(folder.path().join("data/session.json")).unwrap();

    let taken = start(folder.path()).await.unwrap_err();
    assert!(taken.to_string().contains("Another program is using"));
    let why = std::error::Error::source(&taken).unwrap().to_string();
    assert!(why.contains("running already"), "{why}");
    assert!(answers(&path).await);
    let kept = std::fs::read(folder.path().join("data/session.json")).unwrap();
    assert_eq!(kept, session);
    // Nor does one with a studio of its own.
    let taken = start(other.path()).await.unwrap_err();
    assert!(taken.to_string().contains("ALM's socket"), "{taken}");
    assert!(!other.path().join("data/session.json").exists());
    assert!(answers(&path).await);

    // What a server left behind makes room, and a file that is no socket doesn't.
    first.stop().await;
    assert!(path.exists() && !answers(&path).await);
    let next = start(folder.path()).await.unwrap();
    assert!(answers(&path).await);
    next.stop().await;
    std::fs::remove_file(&path).unwrap();
    std::fs::write(&path, "a film").unwrap();
    start(folder.path()).await.unwrap_err();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "a film");
}

#[sqlx::test]
async fn a_server_that_cannot_start_says_why_and_changes_nothing() {
    async fn why(folder: &std::path::Path, web: Option<&str>) -> String {
        let mut config = config_in(folder);
        config.web_dir = web.map(|web| folder.join(web));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let error = Server::start(config, listener).await.unwrap_err();
        error.to_string()
    }
    let folder = tempfile::tempdir().unwrap();
    let data = folder.path().join("data");
    std::fs::create_dir(&data).unwrap();
    let damaged = "This was a film once. ".repeat(500);
    std::fs::write(data.join("studio.db"), &damaged).unwrap();
    let said = why(folder.path(), None).await;
    assert!(said.contains("is damaged"), "{said}");
    let kept = std::fs::read_to_string(data.join("studio.db")).unwrap();
    assert_eq!(kept, damaged);
    let said = why(folder.path(), Some("web")).await;
    assert!(said.contains("Install ALM again"), "{said}");

    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("data"), "in the way").unwrap();
    let said = why(folder.path(), None).await;
    assert!(said.contains("can't write to its own folder"), "{said}");
}

/// The real program, which is how contributors and the dev stack get in.
#[cfg(unix)]
#[sqlx::test]
async fn the_program_opens_a_door_and_writes_no_secret_down() {
    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::process::Command;

    let folder = tempfile::tempdir().unwrap();
    let mut program = Command::new(env!("CARGO_BIN_EXE_alm-api"))
        .env("ALM_BIND", "127.0.0.1:0")
        .env("ALM_DATA_DIR", folder.path().join("data"))
        .env("ALM_MEDIA_DIR", folder.path().join("media"))
        .stdout(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(program.stdout.take().unwrap()).lines();
    let mut said = String::new();
    let door = loop {
        let line = lines.next_line().await.unwrap().expect("it stopped");
        said.push_str(&line);
        if let Some((_, door)) = line.split_once("to be the director: ") {
            break door.to_owned();
        }
    };
    let entered = stranger().get(door).send().await.unwrap();
    let cookie = entered.headers()[header::SET_COOKIE].to_str().unwrap();
    let owner = cookie.split(['=', ';']).nth(1).unwrap().to_owned();
    let file = std::fs::read(folder.path().join("data/session.json")).unwrap();
    let file: Value = serde_json::from_slice(&file).unwrap();
    let settings = format!("{}/api/settings", file["origin"].as_str().unwrap());
    let agent = file["agent"].as_str().unwrap();
    let request = stranger().get(settings).bearer_auth(agent);
    assert_eq!(status(request).await, StatusCode::OK);

    let pid = program.id().unwrap().to_string();
    let told = Command::new("kill").arg(pid).status().await.unwrap();
    assert!(told.success());
    while let Some(line) = lines.next_line().await.unwrap() {
        said.push_str(&line);
    }
    assert!(program.wait().await.unwrap().success());
    assert_eq!(owner.len(), 64);
    assert!(!said.contains(&owner) && !said.contains(agent), "{said}");
}

/// Whoever waits for `session.json` finds the server a little earlier than whoever reads its output.
#[cfg(unix)]
#[sqlx::test]
async fn the_program_ends_well_when_it_is_told_to_as_soon_as_its_file_is_there() {
    use tokio::process::Command;

    for signal in ["TERM", "INT"].repeat(5) {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("data/session.json");
        let mut program = Command::new(env!("CARGO_BIN_EXE_alm-api"))
            .env("ALM_BIND", "127.0.0.1:0")
            .env("ALM_DATA_DIR", folder.path().join("data"))
            .env("ALM_MEDIA_DIR", folder.path().join("media"))
            .stdout(std::process::Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        while !file.exists() {
            assert!(program.try_wait().unwrap().is_none(), "it stopped");
            tokio::task::yield_now().await;
        }
        let pid = program.id().unwrap().to_string();
        let told = Command::new("kill").args(["-s", signal, &pid]).status();
        assert!(told.await.unwrap().success());
        let ended = program.wait().await.unwrap();
        assert!(ended.success(), "{signal}: {ended}");
        assert!(!file.exists(), "it left its file behind");
    }
}
