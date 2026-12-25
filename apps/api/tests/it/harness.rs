use std::path::{Path, PathBuf};
use std::time::Duration;

use alm_api::clock::Clock;
use alm_api::config::Config;
use alm_api::db::{Db, Id};
use alm_api::{COOKIE, Server};
use alm_protocol::{Entities, Entity};
use reqwest::header::{self, HeaderMap};
use reqwest::redirect::Policy;
use reqwest::{Method, RequestBuilder, Response, StatusCode};
use serde_json::{Value, json};
use tempfile::TempDir;
use uuid::Uuid;

/// A running server with its own database and media folder.
pub(crate) struct Alm {
    /// The director's browser. Every request has their cookie.
    pub(crate) http: reqwest::Client,
    pub(crate) origin: String,
    pub(crate) db: Db,
    pub(crate) server: Server,
    pub(crate) folder: TempDir,
}

/// Bare requests, with no secret and no redirect followed.
pub(crate) fn stranger() -> reqwest::Client {
    client(HeaderMap::new())
}

fn client(headers: HeaderMap) -> reqwest::Client {
    reqwest::Client::builder()
        .default_headers(headers)
        .redirect(Policy::none())
        .build()
        .unwrap()
}

impl Alm {
    pub(crate) async fn start() -> Self {
        Self::start_with(|_| {}).await
    }

    pub(crate) async fn start_with(adjust: impl FnOnce(&mut Config)) -> Self {
        Self::start_at(Clock::default(), adjust).await
    }

    /// The same with a clock that the test may set by hand.
    pub(crate) async fn start_at(clock: Clock, adjust: impl FnOnce(&mut Config)) -> Self {
        Self::start_in(tempfile::tempdir().unwrap(), clock, adjust).await
    }

    /// In a folder where something may be already.
    pub(crate) async fn start_in(
        folder: TempDir,
        clock: Clock,
        adjust: impl FnOnce(&mut Config),
    ) -> Self {
        let mut config = config_in(folder.path());
        adjust(&mut config);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = Server::start_at(config, listener, clock).await.unwrap();
        let db = server.db().clone();
        Self::with(folder, db, server)
    }

    /// Somebody in front of a server that is there already.
    pub(crate) fn with(folder: TempDir, db: Db, server: Server) -> Self {
        let cookie = format!("{COOKIE}={}", server.owner_token());
        let headers = HeaderMap::from_iter([(header::COOKIE, cookie.parse().unwrap())]);
        Self {
            http: client(headers),
            origin: server.origin().to_owned(),
            db,
            server,
            folder,
        }
    }

    pub(crate) fn session_file(&self) -> PathBuf {
        self.folder.path().join("data/session.json")
    }

    /// The secret that agents and the worker have.
    pub(crate) fn agent_token(&self) -> String {
        let file = std::fs::read(self.session_file()).unwrap();
        let file: Value = serde_json::from_slice(&file).unwrap();
        file["agent"].as_str().unwrap().to_owned()
    }

    /// The same from a program that has only the agents' secret.
    pub(crate) fn as_agent(&self, method: Method, path: &str) -> RequestBuilder {
        stranger()
            .request(method, format!("{}{path}", self.origin))
            .bearer_auth(self.agent_token())
            .header("X-ALM", "1")
    }

    pub(crate) fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.http
            .request(method, format!("{}{path}", self.origin))
            .header("X-ALM", "1")
    }

    pub(crate) async fn get(&self, path: &str) -> Response {
        self.request(Method::GET, path).send().await.unwrap()
    }

    pub(crate) async fn post(&self, path: &str, body: &Value) -> Response {
        self.request(Method::POST, path)
            .json(body)
            .send()
            .await
            .unwrap()
    }

    pub(crate) async fn try_change(&self, ops: Value) -> Response {
        let change = json!({ "id": Uuid::now_v7(), "label": "Test", "ops": ops });
        self.post("/api/changes", &change).await
    }

    pub(crate) async fn change(&self, ops: Value) -> Entities {
        ok(self.try_change(ops).await).await
    }

    /// Applies a change that has to be refused, and returns the code and sentence.
    pub(crate) async fn refused(&self, ops: Value) -> (String, String) {
        refusal(self.try_change(ops).await).await
    }

    /// The same request from an agent, through its header.
    pub(crate) async fn post_as(&self, agent: &str, path: &str, body: &Value) -> Response {
        let request = self.request(Method::POST, path).json(body);
        request.header("X-ALM-Agent", agent).send().await.unwrap()
    }

    /// An entity's data as the database has it now.
    pub(crate) async fn data(&self, id: Uuid) -> Value {
        sqlx::query_scalar("select data from entities where id = $1")
            .bind(Id(id))
            .fetch_one(&self.db.reader)
            .await
            .unwrap()
    }

    pub(crate) async fn shot(&self, story: Story) -> Uuid {
        let id = Uuid::now_v7();
        self.change(json!([create(
            "shot",
            id,
            Some(story.project),
            shot_data(story)
        )]))
        .await;
        id
    }

    pub(crate) async fn revert(&self, change: Uuid) -> Response {
        let body = json!({ "id": Uuid::now_v7() });
        self.post(&format!("/api/changes/{change}/revert"), &body)
            .await
    }

    pub(crate) async fn sync(&self, query: &str) -> Entities {
        ok(self.get(&format!("/api/sync?{query}")).await).await
    }

    /// One entity as a full project sync shows it.
    pub(crate) async fn read(&self, project: Uuid, id: Uuid) -> Option<Entity> {
        let all = self.sync(&format!("scope=project&project={project}")).await;
        all.entities.into_iter().find(|entity| entity.id == id)
    }

    pub(crate) async fn project(&self) -> Uuid {
        self.project_in("studio").await
    }

    pub(crate) async fn project_in(&self, workspace: &str) -> Uuid {
        let id = Uuid::now_v7();
        self.change(json!([create(
            "project",
            id,
            None,
            project_data(workspace)
        )]))
        .await;
        id
    }

    /// A project with one scene and one beat in it.
    pub(crate) async fn story(&self) -> Story {
        let project = self.project().await;
        let (scene, beat) = (Uuid::now_v7(), Uuid::now_v7());
        self.change(json!([
            create("scene", scene, Some(project), scene_data()),
            create(
                "beat",
                beat,
                Some(project),
                beat_data(scene, "It’s ten p.m.")
            ),
        ]))
        .await;
        Story {
            project,
            scene,
            beat,
        }
    }
}

pub(crate) fn config_in(folder: &Path) -> Config {
    let mut config = Config::new(folder.join("data"), folder.join("media"));
    config.media_cap_bytes = 64 * 1024 * 1024;
    // One look is enough, because a test asks after it queued something.
    config.claim_wait = Duration::from_millis(100);
    "test".clone_into(&mut config.revision);
    config
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Story {
    pub(crate) project: Uuid,
    pub(crate) scene: Uuid,
    pub(crate) beat: Uuid,
}

pub(crate) async fn ok<T: serde::de::DeserializeOwned>(response: Response) -> T {
    let status = response.status();
    let text = response.text().await.unwrap();
    assert!(status.is_success(), "{status}: {text}");
    serde_json::from_str(&text).unwrap()
}

pub(crate) async fn refusal(response: Response) -> (String, String) {
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value = response.json().await.unwrap();
    let text = |field: &str| body["error"][field].as_str().unwrap().to_owned();
    (text("code"), text("message"))
}

pub(crate) async fn conflicts(response: Response) -> Value {
    assert_eq!(response.status(), StatusCode::CONFLICT);
    response.json().await.unwrap()
}

pub(crate) fn create(kind: &str, id: Uuid, project: Option<Uuid>, data: Value) -> Value {
    json!({ "op": "create", "kind": kind, "id": id, "projectId": project, "data": data })
}

pub(crate) fn patch(id: Uuid, base_rev: i64, patch: Value) -> Value {
    json!({ "op": "patch", "id": id, "baseRev": base_rev, "patch": patch })
}

pub(crate) fn delete(id: Uuid, base_rev: i64) -> Value {
    json!({ "op": "delete", "id": id, "baseRev": base_rev })
}

pub(crate) fn project_data(workspace: &str) -> Value {
    json!({
        "type": "commercial", "title": "The Window", "stage": "writing", "workspace": workspace,
        "fps": 24, "aspect": "16:9", "archived": false
    })
}

pub(crate) fn scene_data() -> Value {
    json!({ "order": "a0", "title": "The tree", "status": "open", "action": "", "sound": "" })
}

pub(crate) fn beat_data(scene: Uuid, line: &str) -> Value {
    json!({
        "sceneId": scene, "order": "a0", "line": line, "action": "",
        "advance": { "type": "auto" }, "gapFrames": 0, "alternates": []
    })
}

pub(crate) fn shot_data(story: Story) -> Value {
    json!({
        "sceneId": story.scene, "order": "a0", "beatIds": [story.beat], "title": "Gail turns",
        "camera": "Close", "prompt": "Gail turns to the window.", "characterIds": [],
        "params": {}, "frames": 48
    })
}

pub(crate) fn character_data(name: &str, likeness: &str) -> Value {
    json!({
        "name": name, "description": "", "notes": [], "wardrobe": "", "mannerisms": "",
        "referenceAssetIds": [], "likeness": likeness
    })
}

pub(crate) fn note_data(state: &str, source: &str) -> Value {
    json!({ "body": "Hold longer.", "state": state, "source": source, "target": { "start": 12 } })
}
