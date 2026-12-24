//! Drives `/mcp` with the official Rust client, which shares no code with the server.

use std::collections::HashMap;

use reqwest::header::{HeaderName, HeaderValue};
use reqwest::{Method, StatusCode};
use rmcp::model::{CallToolRequestParams, ProtocolVersion};
use rmcp::service::RunningService;
use rmcp::transport::StreamableHttpClientTransport;
use rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use rmcp::{ClientLifecycleMode, ClientServiceExt, RoleClient};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use crate::harness::{
    Alm, beat_data, character_data, create, note_data, ok, patch, project_data, scene_data,
    shot_data,
};
use crate::provider::{Dies, Provider, claim, work};

const CURRENT: &str = "2026-07-28";

pub(crate) struct Agent(RunningService<RoleClient, ()>);

impl Agent {
    /// Connects the current way, with no handshake.
    pub(crate) async fn connect(alm: &Alm, name: &'static str) -> Self {
        let lifecycle = ClientLifecycleMode::Discover {
            preferred_versions: vec![ProtocolVersion::V_2026_07_28],
        };
        Self::connect_as(alm, name, lifecycle).await
    }

    async fn connect_as(alm: &Alm, name: &'static str, lifecycle: ClientLifecycleMode) -> Self {
        let headers = HashMap::from([(
            HeaderName::from_static("x-alm-agent"),
            HeaderValue::from_static(name),
        )]);
        let url = format!("{}/mcp", alm.origin);
        let config = StreamableHttpClientTransportConfig::with_uri(url).custom_headers(headers);
        let transport = StreamableHttpClientTransport::from_config(config);
        Self(().serve_with_lifecycle(transport, lifecycle).await.unwrap())
    }

    async fn call(&self, tool: &'static str, arguments: Value) -> Result<String, String> {
        let arguments = arguments.as_object().unwrap().clone();
        let params = CallToolRequestParams::new(tool).with_arguments(arguments);
        let done = self.0.call_tool(params).await.unwrap();
        let text = done.content[0].as_text().unwrap().text.clone();
        if done.is_error == Some(true) {
            Err(text)
        } else {
            Ok(text)
        }
    }

    pub(crate) async fn ok(&self, tool: &'static str, arguments: Value) -> String {
        self.call(tool, arguments).await.expect(tool)
    }

    /// What it says, whether it did it or not.
    pub(crate) async fn any(&self, tool: &'static str, arguments: Value) -> String {
        self.call(tool, arguments).await.unwrap_or_else(|no| no)
    }

    pub(crate) async fn no(&self, tool: &'static str, arguments: Value) -> String {
        let done = self.call(tool, arguments).await;
        done.expect_err("that should have been refused")
    }
}

/// The first id written as `kind=<uuid>`, the way an agent finds it.
fn id(text: &str, kind: &str) -> Uuid {
    let mark = format!("{kind}=");
    let found = text.split(mark.as_str()).nth(1).expect(kind);
    let found: String = found.chars().take(36).collect();
    found.parse().unwrap()
}

#[sqlx::test]
async fn old_and_new_clients_see_the_same_tools_and_none_approves(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let current = Agent::connect(&alm, "new").await;
    let older = Agent::connect_as(&alm, "old", ClientLifecycleMode::Initialize).await;
    let tools = current.0.list_all_tools().await.unwrap();
    assert_eq!(tools, older.0.list_all_tools().await.unwrap());
    let names: Vec<&str> = tools.iter().map(|tool| &*tool.name).collect();
    assert_eq!(
        names,
        [
            "list_projects",
            "read_project",
            "read_scene",
            "find",
            "edit_script",
            "add_alternates",
            "list_notes",
            "update_note",
            "add_note",
            "list_characters",
            "add_character_note",
            "propose_shot",
            "list_takes",
            "start_job",
            "job_status",
            "request_spending",
            "list_cuts",
            "make_cut_version",
            "history",
            "undo"
        ]
    );
    for tool in &tools {
        assert_eq!(tool.input_schema["type"], "object", "{}", tool.name);
        assert!(tool.description.as_ref().unwrap().len() > 40);
    }
    let size = serde_json::to_string(&tools).unwrap().len();
    println!("the tool list is {size} bytes");
    assert_eq!(
        older.ok("list_projects", json!({})).await,
        "There are no projects yet."
    );
}

#[sqlx::test]
async fn an_agent_addresses_owners_note(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let note = Uuid::now_v7();
    let mut data = note_data("queued", "owner");
    data["target"] = json!({ "sceneId": story.scene, "beatId": story.beat });
    alm.change(json!([create("note", note, Some(story.project), data)]))
        .await;

    let agent = Agent::connect(&alm, "scout").await;
    let list = agent.ok("list_projects", json!({})).await;
    let project = id(&list, "project");
    let whole = agent
        .ok("read_project", json!({ "projectId": project }))
        .await;
    assert!(whole.contains("1 notes waiting"), "{whole}");
    let notes = agent
        .ok("list_notes", json!({ "projectId": project }))
        .await;
    assert_eq!(id(&notes, "note"), note);
    assert_eq!(id(&notes, "beat"), story.beat);
    agent
        .ok(
            "update_note",
            json!({ "noteId": note, "rev": 1, "state": "working" }),
        )
        .await;
    let edits = json!([{ "do": "changeBeat", "beatId": story.beat, "rev": 1, "frames": 72 }]);
    let done = agent
        .ok(
            "edit_script",
            json!({ "projectId": project, "label": "Held it", "edits": edits }),
        )
        .await;
    assert!(
        done.contains(&format!("/p/{project}?scene={}", story.scene)),
        "{done}"
    );
    let change = id(&done, "change");
    let silent = json!({ "noteId": note, "rev": 2, "state": "done" });
    assert!(agent.no("update_note", silent).await.contains("reply"));
    let finish = json!({
        "noteId": note, "rev": 2, "state": "done", "reply": "It holds for 3 s.", "changeId": change
    });
    agent.ok("update_note", finish).await;

    let answered = alm.read(project, note).await.unwrap();
    assert_eq!(answered.data["state"], "done");
    assert_eq!(answered.data["resultChangeId"], json!(change));
    let beat = alm.read(project, story.beat).await.unwrap();
    assert_eq!(
        beat.data["advance"],
        json!({ "type": "frames", "frames": 72 })
    );
    assert_eq!(beat.updated_by.name, "scout");
    assert_eq!(
        agent
            .ok("list_notes", json!({ "projectId": project }))
            .await,
        "No notes are waiting."
    );

    let history = agent.ok("history", json!({ "id": story.beat })).await;
    assert!(history.contains("Held it by scout"), "{history}");
    agent.ok("undo", json!({ "changeId": change })).await;
    let beat = alm.read(project, story.beat).await.unwrap();
    assert_eq!(beat.data["advance"], json!({ "type": "auto" }));
    let whole = agent.ok("history", json!({ "id": project })).await;
    assert!(
        whole.starts_with("Undo: Held it by scout, 1 items"),
        "{whole}"
    );
    assert!(whole.contains(&change.to_string()), "{whole}");
    // The director's own changes are his to undo, and his drafts are his to send.
    let theirs = agent.ok("history", json!({ "id": story.scene })).await;
    let undo = json!({ "changeId": id(&theirs, "change") });
    assert!(agent.no("undo", undo).await.contains("isn't yours"));
    let draft = Uuid::now_v7();
    let data = note_data("draft", "owner");
    alm.change(json!([create("note", draft, Some(project), data)]))
        .await;
    let early = json!({ "noteId": draft, "rev": 1, "state": "working" });
    assert!(
        agent
            .no("update_note", early)
            .await
            .contains("Only the director sends it")
    );
}

#[sqlx::test]
async fn a_script_edit_lands_whole_and_undoes_whole(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let agent = Agent::connect(&alm, "writer").await;
    let edit = async |edits: Value| {
        let args = json!({ "projectId": story.project, "label": "Rewrite", "edits": edits });
        agent.call("edit_script", args).await
    };
    let outline = async || {
        let text = agent
            .ok("read_project", json!({ "projectId": story.project }))
            .await;
        let lines = text.lines().skip_while(|line| !line.starts_with("1."));
        let short = lines.filter(|line| !line.is_empty()).map(|line| {
            let marks = [" [", " scene=", " beat="];
            let ends = marks.iter().filter_map(|mark| line.split(mark).next());
            ends.min_by_key(|start| start.len()).unwrap().to_owned()
        });
        short.collect::<Vec<_>>()
    };

    let made = edit(json!([
        { "do": "addScene", "title": "The street", "action": "Night.", "beats": [
            { "line": "Who's there?", "speaker": "Percy" }, { "line": "", "action": "Silence." },
            { "line": "Me.", "gapFrames": 24 }
        ]},
        { "do": "addBeat", "sceneId": story.scene, "after": "start", "beat": { "line": "First." } },
        { "do": "addScene", "title": "Cold open", "after": "start" },
    ]))
    .await
    .unwrap();
    let before = [
        "1. Cold open",
        "2. The tree",
        "- First.",
        "- It’s ten p.m.",
        "3. The street",
        "  Night.",
        "- Percy: Who's there?",
        "-  (Silence.)",
        "- Me. gap 24f",
    ];
    assert_eq!(outline().await, before);

    let all = alm
        .sync(&format!("scope=project&project={}", story.project))
        .await;
    let find = |field: &str, text: &str| {
        let mut entities = all.entities.iter();
        entities
            .find(|entity| entity.data.get(field) == Some(&json!(text)))
            .unwrap()
            .id
    };
    let (street, cold) = (find("title", "The street"), find("title", "Cold open"));
    let (silence, me) = (find("action", "Silence."), find("line", "Me."));
    let changed = edit(json!([
        { "do": "splitScene", "sceneId": street, "title": "Later",
          "beats": [{ "id": silence, "rev": 1 }, { "id": me, "rev": 1 }] },
        { "do": "moveBeat", "beatId": me, "rev": 1, "sceneId": story.scene, "after": story.beat },
        { "do": "changeScene", "sceneId": story.scene, "rev": 1, "sound": "Crickets" },
        { "do": "mergeScene", "sceneId": street, "rev": 1, "intoSceneId": story.scene, "intoRev": 1 },
        { "do": "moveScene", "sceneId": cold, "rev": 1 },
        { "do": "deleteBeat", "beatId": find("line", "First."), "rev": 1 },
    ]))
    .await
    .unwrap();
    let after = [
        "1. The tree",
        "  Night.",
        "- It’s ten p.m.",
        "- Me. gap 24f",
        "- Percy: Who's there?",
        "2. Later",
        "-  (Silence.)",
        "3. Cold open",
    ];
    assert_eq!(outline().await, after);
    agent
        .ok("undo", json!({ "changeId": id(&changed, "change") }))
        .await;
    assert_eq!(outline().await, before);

    // One bad edit stops the whole call and says which.
    let error = edit(json!([
        { "do": "changeBeat", "beatId": me, "rev": 3, "line": "You." },
        { "do": "deleteBeat", "beatId": Uuid::now_v7(), "rev": 1 }
    ]))
    .await
    .unwrap_err();
    assert!(
        error.starts_with("Edit 2:") && error.contains("Nothing changed"),
        "{error}"
    );
    // Words the director typed since win, and the agent sees them.
    alm.change(json!([patch(
        story.beat,
        1,
        json!({ "line": "It’s late." })
    )]))
    .await;
    let error = edit(json!([
        { "do": "changeBeat", "beatId": story.beat, "rev": 1, "line": "It’s midnight." }
    ]))
    .await
    .unwrap_err();
    assert!(
        error.contains("It’s late.") && error.contains("rev="),
        "{error}"
    );
    agent
        .ok("undo", json!({ "changeId": id(&made, "change") }))
        .await;
    assert_eq!(outline().await, ["1. The tree", "- It’s late."]);
}

#[sqlx::test]
async fn an_approved_scene_stays_as_it_is(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    alm.change(json!([patch(
        story.scene,
        1,
        json!({ "status": "approved" })
    )]))
    .await;
    let agent = Agent::connect(&alm, "writer").await;
    for edit in [
        json!({ "do": "changeScene", "sceneId": story.scene, "rev": 2, "title": "Mine" }),
        json!({ "do": "changeBeat", "beatId": story.beat, "rev": 1, "line": "Mine" }),
        json!({ "do": "deleteScene", "sceneId": story.scene, "rev": 2,
            "contents": [{ "id": story.beat, "rev": 1 }] }),
        json!({ "do": "addBeat", "sceneId": story.scene, "beat": { "line": "Mine" } }),
    ] {
        let args = json!({ "projectId": story.project, "label": "No", "edits": [edit] });
        assert!(agent.no("edit_script", args).await.contains("approved"));
    }
    let more = json!({ "beatId": story.beat, "alternates": [{ "text": "Mine" }] });
    assert!(agent.no("add_alternates", more).await.contains("approved"));
    // There is no way to say it, either.
    let status = json!({ "projectId": story.project, "label": "No", "edits": [
        { "do": "changeScene", "sceneId": story.scene, "rev": 2, "status": "open" }
    ]});
    assert!(agent.no("edit_script", status).await.contains("status"));

    // A shot may join it. Taking that back would take something away.
    let shot = json!({ "sceneId": story.scene, "beatIds": [story.beat], "title": "Gail",
        "camera": "Close", "prompt": "Gail turns.", "frames": 48 });
    let planned = agent.ok("propose_shot", shot).await;
    let undo = json!({ "changeId": id(&planned, "change") });
    assert!(agent.no("undo", undo).await.contains("the director's call"));
}

#[sqlx::test]
async fn an_agent_gets_a_price_and_owner_gets_the_question(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let agent = Agent::connect(&alm, "producer").await;
    let shot = json!({
        "sceneId": story.scene, "beatIds": [story.beat], "title": "Gail turns", "camera": "Close",
        "prompt": "Gail turns.", "frames": 48
    });
    let planned = agent.ok("propose_shot", shot.clone()).await;
    let shot_id = id(&planned, "shot");
    let mut again = shot;
    again["shotId"] = json!(shot_id);
    again["rev"] = json!(1);
    again["camera"] = json!("Wide");
    agent.ok("propose_shot", again).await;

    let quote = async |price: u64| {
        let recipe = json!({
            "provider": "fake", "model": "reel", "prompt": "Gail turns.", "params": {},
            "referenceAssetIds": []
        });
        let input = json!({ "items": [{ "shotId": shot_id, "recipe": recipe }] });
        let args = json!({ "projectId": story.project, "type": "quote", "input": input });
        let job = id(&agent.ok("start_job", args).await, "job");
        let early = json!({ "quoteId": job, "capCredits": 5, "reason": "A face" });
        assert!(
            agent
                .no("request_spending", early)
                .await
                .contains("isn't finished")
        );
        let claimed = claim(&alm, "mini", &["quote"]).await.unwrap();
        let done = json!({
            "lease": claimed["lease"], "status": "succeeded", "result": { "centicredits": [price] }
        });
        ok::<Value>(alm.post(&format!("/api/worker/jobs/{job}"), &done).await).await;
        job
    };
    let first = quote(450).await;
    let status = agent.ok("job_status", json!({ "jobId": first })).await;
    assert!(status.contains("total: 4.5 credits"), "{status}");
    let low = json!({ "quoteId": first, "capCredits": 4, "reason": "A face" });
    assert!(
        agent
            .no("request_spending", low)
            .await
            .contains("4.5 credits")
    );
    let args = json!({ "quoteId": first, "capCredits": 10, "reason": "A face for the ending" });
    let asked = agent.ok("request_spending", args).await;
    let approval = id(&asked, "approval");
    assert!(
        work(&alm, &Provider::default(), Dies::Never)
            .await
            .is_none()
    );

    let decide = json!({ "decision": "approved", "capCenticredits": 1000 });
    let path = format!("/api/approvals/{approval}/decide");
    ok::<Value>(alm.post(&path, &decide).await).await;
    work(&alm, &Provider::default(), Dies::Never).await.unwrap();
    let takes = agent
        .ok("list_takes", json!({ "projectId": story.project }))
        .await;
    assert!(takes.contains("Take 1 [ready]"), "{takes}");
    let whole = agent
        .ok("read_project", json!({ "projectId": story.project }))
        .await;
    assert!(whole.contains("5.5 credits left of 10 credits"), "{whole}");

    let second = quote(500).await;
    let args = json!({ "quoteId": second, "approvalId": approval });
    agent.ok("request_spending", args).await;
    work(&alm, &Provider::default(), Dies::Never).await.unwrap();
    assert_eq!(alm.data(approval).await["spentCenticredits"], 950);
}

#[sqlx::test]
async fn an_agent_works_with_people_cuts_and_words(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let (gail, cut) = (Uuid::now_v7(), Uuid::now_v7());
    let card = |id: &str| {
        json!({ "type": "card", "id": id, "frames": 24, "template": "title", "text": {},
            "sceneId": story.scene })
    };
    alm.change(json!([
        create("character", gail, None, character_data("Gail", "fictional")),
        create("cut", cut, Some(story.project), json!({
            "name": "Rough", "number": 1, "status": "approved", "sections": [card("a"), card("b")],
            "mix": { "tracks": [], "scores": [], "duckDb": -12, "targetLufs": -16 },
            "captions": [{ "id": "k", "at": 24, "frames": 24, "text": "Hi" }],
            "soundCheck": { "at": "2026-12-22T10:00:00Z" },
            "format": { "width": 1920, "height": 1080, "fps": 24 }, "basis": {}
        })),
    ]))
    .await;
    let agent = Agent::connect(&alm, "editor").await;

    let args = json!({ "characterId": gail, "text": "Never looks at the phone" });
    agent.ok("add_character_note", args).await;
    let people = agent
        .ok("list_characters", json!({ "projectId": story.project }))
        .await;
    assert!(
        people.contains("Never looks at the phone [editor]"),
        "{people}"
    );

    let more = json!({ "beatId": story.beat, "alternates": [
        { "text": "It’s past ten.", "why": "Softer" }, { "text": "Ten. P.M." }
    ]});
    agent.ok("add_alternates", more).await;
    let scene = agent
        .ok("read_scene", json!({ "sceneId": story.scene }))
        .await;
    assert!(
        scene.contains("or: It’s past ten. [editor] Softer"),
        "{scene}"
    );
    assert!(scene.contains("- It’s ten p.m."), "{scene}");
    let found = agent.ok("find", json!({ "query": "past ten" })).await;
    assert_eq!(id(&found, "beat"), story.beat);

    let args = json!({ "projectId": story.project, "body": "Too dark?", "beatId": story.beat });
    let note = id(&agent.ok("add_note", args).await, "note");
    let note = alm.read(story.project, note).await.unwrap();
    assert_eq!(
        (&note.data["state"], &note.data["source"]),
        (&json!("draft"), &json!("agent"))
    );

    let listed = agent
        .ok("list_cuts", json!({ "projectId": story.project }))
        .await;
    assert_eq!(id(&listed, "cut"), cut);
    assert!(listed.contains("48f"), "{listed}");
    let args = json!({ "projectId": story.project, "cutId": cut });
    let mut parts: Value = serde_json::from_str(&agent.ok("list_cuts", args).await).unwrap();
    parts["sections"].as_array_mut().unwrap().pop();
    assert_eq!(parts["captions"][0]["text"], "Hi");
    let cards = &parts["sections"];
    let long = json!({ "cutId": cut, "sections": cards, "mix": parts["mix"] });
    assert!(
        agent
            .no("make_cut_version", long)
            .await
            .contains("end of the film")
    );
    let args = json!({ "cutId": cut, "sections": cards, "mix": parts["mix"], "captions": [] });
    let made = agent.ok("make_cut_version", args).await;
    let new = alm.read(story.project, id(&made, "cut")).await.unwrap();
    assert_eq!(new.data["number"], 2);
    assert_eq!(new.data["parentId"], json!(cut));
    assert_eq!(new.data["status"], "draft");
    assert!(!new.data.contains_key("soundCheck"));
    assert_eq!(new.data["sections"].as_array().unwrap().len(), 1);
    assert_eq!(new.data["basis"], json!({ story.scene.to_string(): 1 }));
    assert_eq!(alm.read(story.project, cut).await.unwrap().rev, 1);
}

/// 15 scenes with 4 lines each, at the length of a real script.
#[sqlx::test]
async fn a_fifteen_scene_project_reads_in_under_8000_tokens(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let project = Uuid::now_v7();
    let mut ops = vec![create("project", project, None, project_data("studio"))];
    let words = "She checks the window again and nobody has moved since the last time she looked";
    for scene in 0..15 {
        let id = Uuid::now_v7();
        let mut data = scene_data();
        data["order"] = json!(format!("a{scene:x}"));
        data["title"] = json!(format!("The window, part {scene}"));
        data["action"] = json!(format!("{words}. {words}."));
        ops.push(create("scene", id, Some(project), data));
        for beat in 0..4 {
            let mut data = beat_data(id, words);
            data["order"] = json!(format!("a{beat}"));
            data["speaker"] = json!("Percy");
            data["action"] = json!("Looks up slowly");
            ops.push(create("beat", Uuid::now_v7(), Some(project), data));
        }
    }
    alm.change(json!(ops)).await;
    let agent = Agent::connect(&alm, "reader").await;
    let text = agent
        .ok("read_project", json!({ "projectId": project }))
        .await;
    assert_eq!(text.matches("Percy: She checks").count(), 60);
    println!("a 15-scene project reads as {} bytes", text.len());
    // It was 13,160 bytes and 4,286 tokens with OpenAI's o200k tokenizer, so this leaves room.
    assert!(text.len() < 17_000, "{}", text.len());
}

#[sqlx::test]
async fn the_envelope_is_checked(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let send = async |body: Value, headers: Vec<(&'static str, &'static str)>| {
        let mut request = alm
            .http
            .request(Method::POST, format!("{}/mcp", alm.origin))
            .json(&body);
        for (name, value) in headers {
            request = request.header(name, value);
        }
        let response = request.send().await.unwrap();
        let status = response.status();
        (status, response.json::<Value>().await.unwrap_or_default())
    };
    let ask = |method: &str, version: &str| {
        json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": { "_meta": {
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientCapabilities": {}
        }}})
    };
    let version = ("MCP-Protocol-Version", CURRENT);
    let list = ("Mcp-Method", "tools/list");
    let (status, body) = send(ask("tools/list", CURRENT), vec![version, list]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["result"]["resultType"], "complete");
    assert_eq!(body["id"], 7);

    let (status, body) = send(ask("tools/list", CURRENT), vec![version]).await;
    assert_eq!(
        (status, &body["error"]["code"]),
        (StatusCode::BAD_REQUEST, &json!(-32020))
    );
    let old = vec![("MCP-Protocol-Version", "1900-01-01"), list];
    let (status, body) = send(ask("tools/list", "1900-01-01"), old).await;
    assert_eq!(
        (status, &body["error"]["code"]),
        (StatusCode::BAD_REQUEST, &json!(-32022))
    );
    assert_eq!(body["error"]["data"]["supported"][0], CURRENT);
    let other = vec![version, ("Mcp-Method", "resources/list")];
    let (status, body) = send(ask("resources/list", CURRENT), other).await;
    assert_eq!(
        (status, &body["error"]["code"]),
        (StatusCode::NOT_FOUND, &json!(-32601))
    );
    let news = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
    assert_eq!(send(news, vec![]).await.0, StatusCode::ACCEPTED);
    // A web page can't reach the tools, even on the director's own machine.
    let page = vec![version, list, ("Origin", "https://example.com")];
    assert_eq!(
        send(ask("tools/list", CURRENT), page).await.0,
        StatusCode::FORBIDDEN
    );
    let get = alm
        .http
        .get(format!("{}/mcp", alm.origin))
        .send()
        .await
        .unwrap();
    assert_eq!(get.status(), StatusCode::METHOD_NOT_ALLOWED);
}

#[sqlx::test]
async fn changing_a_shot_keeps_what_was_not_said(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let (hero, set, late, early) = (
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
    );
    let mut shot = shot_data(story);
    shot["characterIds"] = json!([hero]);
    shot["setId"] = json!(set);
    shot["params"] = json!({ "seed": 42 });
    shot["order"] = json!("a5");
    let mut first = shot_data(story);
    first["title"] = json!("Goes first");
    alm.change(json!([
        create("character", hero, None, character_data("Hero", "blocked")),
        create(
            "set",
            set,
            None,
            json!({ "name": "Kitchen", "category": "location",
            "description": "", "notes": "", "referenceAssetIds": [] })
        ),
        create("shot", late, Some(story.project), shot),
        create("shot", early, Some(story.project), first),
    ]))
    .await;
    let agent = Agent::connect(&alm, "producer").await;
    let scene = agent
        .ok("read_scene", json!({ "sceneId": story.scene }))
        .await;
    for part in [hero.to_string(), set.to_string(), "\"seed\":42".to_owned()] {
        assert!(scene.contains(&part), "no {part} in {scene}");
    }
    assert!(scene.find("Goes first") < scene.find("Gail turns"));
    let args = json!({
        "sceneId": story.scene, "beatIds": [story.beat], "title": "Gail turns", "camera": "Wide",
        "prompt": "Gail turns to the window.", "frames": 48, "shotId": late, "rev": 1
    });
    agent.ok("propose_shot", args).await;
    let after = alm.data(late).await;
    assert_eq!(after["camera"], "Wide");
    assert_eq!(after["characterIds"], json!([hero]));
    assert_eq!(after["setId"], json!(set));
    assert_eq!(after["params"], json!({ "seed": 42 }));
    let unknown = json!({ "projectId": story.project, "shotId": Uuid::now_v7() });
    agent.no("list_takes", unknown).await;
}

#[sqlx::test]
async fn an_agent_never_discards_or_moves_lines_it_has_not_read(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let agent = Agent::connect(&alm, "writer").await;
    let edit = async |edits: Value| {
        let args = json!({ "projectId": story.project, "label": "Cut", "edits": edits });
        agent.call("edit_script", args).await
    };
    let remove = |items: Value| json!([{ "do": "deleteScene", "sceneId": story.scene, "rev": 1, "contents": items }]);
    let new = Uuid::now_v7();
    let mut data = beat_data(story.scene, "The director just wrote this");
    data["order"] = json!("a1");
    alm.change(json!([
        patch(story.beat, 1, json!({ "line": "And changed this" })),
        create("beat", new, Some(story.project), data),
    ]))
    .await;
    let old = json!({ "id": story.beat, "rev": 1 });
    let error = edit(remove(json!([old]))).await.unwrap_err();
    assert!(error.contains(&new.to_string()), "{error}");
    let both = json!([old, { "id": new, "rev": 1 }]);
    let error = edit(remove(both)).await.unwrap_err();
    assert!(error.contains("And changed this"), "{error}");
    let split = |beats: Value| json!([{ "do": "splitScene", "sceneId": story.scene, "title": "Later", "beats": beats }]);
    let unseen = split(json!([{ "id": story.beat, "rev": 2 }]));
    assert!(edit(unseen).await.is_err());
    edit(split(json!([{ "id": new, "rev": 1 }]))).await.unwrap();
    edit(remove(json!([{ "id": story.beat, "rev": 2 }])))
        .await
        .unwrap();
    assert!(alm.read(story.project, story.beat).await.is_none());
    assert!(edit(json!([])).await.is_err());
}

#[sqlx::test]
async fn edits_in_one_call_build_on_each_other(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let (second, hero) = (Uuid::now_v7(), Uuid::now_v7());
    let mut data = scene_data();
    data["order"] = json!("a1");
    data["action"] = json!("Second.");
    alm.change(json!([
        create("scene", second, Some(story.project), data),
        create("character", hero, None, character_data("Hero", "fictional")),
        patch(story.beat, 1, json!({ "characterId": hero })),
    ]))
    .await;
    let agent = Agent::connect(&alm, "writer").await;
    let read = agent
        .ok("read_scene", json!({ "sceneId": story.scene }))
        .await;
    assert!(read.contains(&hero.to_string()), "{read}");
    let edits = json!([
        { "do": "changeScene", "sceneId": story.scene, "rev": 1, "action": "New." },
        { "do": "mergeScene", "sceneId": second, "rev": 1, "intoSceneId": story.scene, "intoRev": 1 },
        { "do": "changeBeat", "beatId": story.beat, "rev": 2, "characterId": "", "frames": 24 },
    ]);
    let args = json!({ "projectId": story.project, "label": "Join", "edits": edits });
    agent.ok("edit_script", args).await;
    assert_eq!(alm.data(story.scene).await["action"], "New.\nSecond.");
    let beat = alm.data(story.beat).await;
    assert!(beat.get("characterId").is_none(), "{beat}");
}

#[sqlx::test]
async fn a_note_and_an_undo_are_one_step_each(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let note = Uuid::now_v7();
    let data = note_data("queued", "owner");
    alm.change(json!([create("note", note, Some(story.project), data)]))
        .await;
    let agent = Agent::connect(&alm, "scout").await;
    let done = json!({ "noteId": note, "rev": 1, "state": "done", "reply": "Held it." });
    let change = id(&agent.ok("update_note", done).await, "change");
    assert_eq!(alm.data(note).await["state"], "done");
    agent.ok("undo", json!({ "changeId": change })).await;
    assert_eq!(alm.data(note).await["state"], "queued");
    let again = agent.ok("undo", json!({ "changeId": change })).await;
    assert!(
        again.contains("already") && !again.contains("change="),
        "{again}"
    );
    let working = json!({ "noteId": note, "rev": 3, "state": "working" });
    agent.ok("update_note", working).await;
    let still = json!({ "noteId": note, "rev": 4, "state": "working" });
    assert!(agent.ok("update_note", still).await.contains("already"));
}

#[sqlx::test]
async fn an_agent_hears_that_a_provider_is_stopped(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let agent = Agent::connect(&alm, "producer").await;
    let recipe = json!({ "provider": "fake", "model": "m", "prompt": "", "params": {},
        "referenceAssetIds": [] });
    let quote = Uuid::now_v7();
    let items = json!([{ "shotId": shot, "recipe": recipe }, { "shotId": shot, "recipe": recipe }]);
    let body = json!({ "id": quote, "projectId": story.project, "items": items });
    ok::<Value>(alm.post("/api/quotes", &body).await).await;
    let claimed = claim(&alm, "mini", &["quote"]).await.unwrap();
    let done = json!({ "lease": claimed["lease"], "status": "succeeded",
        "result": { "centicredits": [100, 100] } });
    ok::<Value>(alm.post(&format!("/api/worker/jobs/{quote}"), &done).await).await;
    let args = json!({ "quoteId": quote, "capCredits": 9, "reason": "x" });
    let approval = id(&agent.ok("request_spending", args).await, "approval");
    let yes = json!({ "decision": "approved" });
    ok::<Value>(
        alm.post(&format!("/api/approvals/{approval}/decide"), &yes)
            .await,
    )
    .await;
    let provider = Provider::with(&[crate::provider::Mood::Charge(300)]);
    let job = work(&alm, &provider, Dies::Never).await.unwrap();
    let status = agent.ok("job_status", json!({ "jobId": job })).await;
    assert!(status.contains("until the director looks"), "{status}");
    let whole = agent
        .ok("read_project", json!({ "projectId": story.project }))
        .await;
    assert!(whole.contains("until the director looks"), "{whole}");

    // A file outside any project has jobs too, and they are none of an agent's business.
    let plan = crate::media::file(b"plan");
    crate::media::upload(&alm, &plan, b"plan").await;
    let derive = claim(&alm, "mini", &["derive"]).await;
    let mut derive = derive.unwrap();
    while derive["job"]["projectId"] != Value::Null || derive["job"]["data"]["attempt"] != 1 {
        derive = claim(&alm, "mini", &["derive"]).await.unwrap();
    }
    let hidden = &derive["job"]["id"];
    agent.no("job_status", json!({ "jobId": hidden })).await;
    agent.no("history", json!({ "id": hidden })).await;
}

#[sqlx::test]
async fn an_agent_never_buys_again_while_a_take_is_unclear(pool: PgPool) {
    const WHY: &str = "“The window” has a paid take that fake may have charged for.";
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let (window, street) = (alm.shot(story).await, alm.shot(story).await);
    let title = json!([patch(window, 1, json!({ "title": "The window" }))]);
    alm.change(title).await;
    let agent = Agent::connect(&alm, "producer").await;
    let item = |shot: Uuid| {
        json!({ "shotId": shot, "recipe": { "provider": "fake", "model": "m", "prompt": "",
            "params": {}, "referenceAssetIds": [] } })
    };
    let quote = async |shots: &[Uuid]| {
        let items: Vec<Value> = shots.iter().map(|shot| item(*shot)).collect();
        let input =
            json!({ "projectId": story.project, "type": "quote", "input": { "items": items } });
        let job = id(&agent.ok("start_job", input).await, "job");
        let claimed = claim(&alm, "mini", &["quote"]).await.unwrap();
        let prices = vec![100; items.len()];
        let done = json!({ "lease": claimed["lease"], "status": "succeeded",
            "result": { "centicredits": prices } });
        ok::<Value>(alm.post(&format!("/api/worker/jobs/{job}"), &done).await).await;
        job
    };
    let ask = |quote: Uuid| json!({ "quoteId": quote, "capCredits": 9, "reason": "x" });
    let first = quote(&[window]).await;
    let both = quote(&[window, street]).await;
    let alone = quote(&[window]).await;
    let approval = id(&agent.ok("request_spending", ask(first)).await, "approval");
    let path = format!("/api/approvals/{approval}/decide");
    ok::<Value>(alm.post(&path, &json!({ "decision": "approved" })).await).await;
    let provider = Provider::with(&[crate::provider::Mood::LoseReply]);
    work(&alm, &provider, Dies::Never).await.unwrap();

    let again = json!({ "projectId": story.project, "type": "quote",
        "input": { "items": [item(street), item(window)] } });
    assert!(agent.no("start_job", again).await.contains(WHY));
    assert!(agent.no("request_spending", ask(alone)).await.contains(WHY));
    let added = json!({ "quoteId": alone, "approvalId": approval });
    assert!(agent.no("request_spending", added).await.contains(WHY));
    // The other shot is still asked for, and the agent hears which one was left out.
    let asked = agent.ok("request_spending", ask(both)).await;
    assert!(asked.contains(WHY), "{asked}");
    assert_eq!(asked.matches("job=").count(), 1, "{asked}");
}
