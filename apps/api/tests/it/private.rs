//! Nothing of a `private` workspace leaves this machine: not to a model, a provider, an agent or the public.

use alm_protocol::Entities;
use reqwest::Method;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::harness::{Alm, Story, beat_data, create, ok, patch, project_data, refusal, scene_data};
use crate::mcp::Agent;
use crate::policy::asset;
use crate::products::make;
use crate::provider::claim;

const SAYS: &str =
    "This film is in your Private workspace, so it can only use a local model on this computer.";

/// A film in the `private` workspace, with one line and one shot.
async fn film(alm: &Alm) -> (Story, Uuid) {
    let project = alm.project_in("private").await;
    let (scene, beat) = (Uuid::now_v7(), Uuid::now_v7());
    let line = beat_data(scene, "Nobody hears this.");
    alm.change(json!([
        create("scene", scene, Some(project), scene_data()),
        create("beat", beat, Some(project), line),
    ]))
    .await;
    let story = Story {
        project,
        scene,
        beat,
    };
    (story, alm.shot(story).await)
}

async fn choose(alm: &Alm, writers: &[&str], editor: &str) {
    let request = alm.request(Method::PATCH, "/api/settings");
    let request = request.json(&json!({ "writers": writers, "editor": editor }));
    ok::<Value>(request.send().await.unwrap()).await;
}

fn job(r#type: &str, project: Option<Uuid>, input: Value) -> Value {
    json!({ "id": Uuid::now_v7(), "type": r#type, "projectId": project, "input": input })
}

async fn queue(alm: &Alm, r#type: &str, project: Uuid, input: Value) -> Value {
    let job = job(r#type, Some(project), input);
    let made: Entities = ok(alm.post("/api/jobs", &job).await).await;
    json!(made.entities[0].data)
}

async fn refused(alm: &Alm, r#type: &str, project: Option<Uuid>, input: Value) -> (String, String) {
    refusal(
        alm.post("/api/jobs", &job(r#type, project, input.clone()))
            .await,
    )
    .await
}

async fn jobs(alm: &Alm) -> i64 {
    sqlx::query_scalar("select count(*) from entities where kind = 'job'")
        .fetch_one(&alm.db.reader)
        .await
        .unwrap()
}

fn recipe(provider: &str) -> Value {
    json!({ "provider": provider, "model": "m", "prompt": "A window at night", "params": {},
        "referenceAssetIds": [] })
}

fn crew() -> Value {
    json!({ "prompt": "Make it shorter", "context": {} })
}

/// Every job that a model does, and what it needs to be asked for. `writer` is who goes on with a film.
fn asked(writer: &str) -> [(&'static str, Value); 6] {
    [
        ("pitch", json!({ "round": 1, "writers": [] })),
        ("write", json!({ "from": "idea" })),
        (
            "write",
            json!({ "from": "film", "add": 2, "writer": writer }),
        ),
        ("crew", crew()),
        ("notes", json!({ "noteIds": [] })),
        ("panel", json!({})),
    ]
}

#[sqlx::test]
async fn no_provider_outside_gets_a_private_film() {
    let alm = Alm::start().await;
    let (story, shot) = film(&alm).await;
    let project = Some(story.project);
    let is_refused = async |r#type: &str, input: Value| {
        let (code, why) = refused(&alm, r#type, project, input).await;
        assert_eq!((&*code, &*why), ("private_workspace", SAYS), "{type}");
    };
    for (r#type, input) in asked("anthropic") {
        is_refused(r#type, input).await;
    }
    // A writer that is named goes before the settings.
    choose(&alm, &["ollama"], "ollama").await;
    for vendor in [
        "claude",
        "anthropic",
        "codex",
        "openai",
        "openai-api",
        "xai",
        "nobody",
    ] {
        let writers = json!([{ "vendor": vendor, "model": "m" }]);
        is_refused("pitch", json!({ "round": 1, "writers": writers })).await;
    }
    // Nobody on this machine draws or makes clips, whatever the settings say.
    let draw = json!({ "shotId": shot, "takeId": Uuid::now_v7(), "recipe": recipe("codex") });
    is_refused("draw", draw).await;
    for provider in ["higgsfield", "fal", "elevenlabs", "openai"] {
        for item in [
            json!({ "shotId": shot, "recipe": recipe(provider) }),
            json!({ "beatId": story.beat, "recipe": recipe(provider) }),
        ] {
            let quote = json!({ "id": Uuid::now_v7(), "projectId": project, "items": [item] });
            let (code, why) = refusal(alm.post("/api/quotes", &quote).await).await;
            assert_eq!((&*code, &*why), ("private_workspace", SAYS), "{provider}");
        }
    }
    let voice = json!({ "engine": "elevenlabs", "voiceId": "a", "speed": 1.0 });
    let spoken = json!({ "beatId": story.beat, "voice": voice });
    assert_eq!(
        refused(&alm, "voice", project, spoken).await.0,
        "needs_approval"
    );
    assert_eq!(jobs(&alm).await, 0, "nothing was queued");
}

#[sqlx::test]
async fn a_model_on_this_machine_does_the_work_of_a_private_film() {
    let alm = Alm::start().await;
    let (story, _) = film(&alm).await;
    // Claude goes on writing every other film.
    choose(&alm, &["anthropic", "ollama", "lmstudio"], "anthropic").await;
    // Whoever writes every other film gets nothing of this one, not even when somebody names them.
    let named = json!({ "from": "film", "add": 2, "writer": "anthropic" });
    let (code, _) = refused(&alm, "write", Some(story.project), named).await;
    assert_eq!(code, "other_writer");
    for (r#type, input) in asked("ollama") {
        let queued = queue(&alm, r#type, story.project, input).await;
        if matches!(r#type, "pitch" | "write") {
            let settings = &queued["input"]["settings"];
            assert_eq!(settings["writers"], json!(["ollama", "lmstudio"]));
            assert_eq!(settings["editor"], "ollama");
        }
        let claimed = claim(&alm, "mini", &[r#type]).await.expect(r#type);
        assert_eq!(claimed["local"], json!({ "provider": "ollama" }), "{type}");
    }
    let named = json!({ "round": 1, "writers": [{ "vendor": "lmstudio", "model": "m" }] });
    queue(&alm, "pitch", story.project, named).await;

    // What needs no model works as in any film, and may ask nobody all the same.
    let voice = json!({ "engine": "scratch", "voiceId": "a", "speed": 1.0 });
    let voice = json!({ "beatId": story.beat, "voice": voice });
    queue(&alm, "voice", story.project, voice).await;
    let claimed = claim(&alm, "mini", &["voice"]).await.unwrap();
    assert_eq!(claimed["local"], json!({}));
}

#[sqlx::test]
async fn every_other_film_is_as_it_was() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    for (r#type, input) in asked("anthropic") {
        queue(&alm, r#type, project, input).await;
        let claimed = claim(&alm, "mini", &[r#type]).await.expect(r#type);
        assert_eq!(claimed.get("local"), None, "{type}");
    }
    // Whoever chose only models on this machine is taken at their word. The crew was never a choice.
    choose(&alm, &["lmstudio"], "ollama").await;
    let here = Some("ollama");
    let wanted = [here, here, here, None, None, None];
    for ((r#type, input), wanted) in asked("ollama").into_iter().zip(wanted) {
        queue(&alm, r#type, project, input).await;
        let claimed = claim(&alm, "mini", &[r#type]).await.expect(r#type);
        assert_eq!(claimed["local"]["provider"].as_str(), wanted, "{type}");
    }
}

#[sqlx::test]
async fn a_film_that_turns_private_takes_its_waiting_jobs_along() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let input = json!({ "round": 1, "writers": [] });
    queue(&alm, "pitch", project, input).await;
    alm.change(json!([patch(
        project,
        1,
        json!({ "workspace": "private" })
    )]))
    .await;
    assert!(claim(&alm, "mini", &["pitch"]).await.is_none());
    let error: String =
        sqlx::query_scalar("select data ->> 'error' from entities where kind = 'job'")
            .fetch_one(&alm.db.reader)
            .await
            .unwrap();
    assert_eq!(error, SAYS);

    // An agent can't take it out again, or it could send it on.
    let out = json!({ "id": Uuid::now_v7(), "label": "Out",
        "ops": [patch(project, 2, json!({ "workspace": "studio" }))] });
    let (code, _) = refusal(alm.post_as("scout", "/api/changes", &out).await).await;
    assert_eq!(code, "owner_decides");
    ok::<Value>(alm.post("/api/changes", &out).await).await;
}

#[sqlx::test]
async fn a_private_kit_and_a_private_file_stay_wherever_they_are_used() {
    let alm = Alm::start().await;
    let kit = make(&alm, "Whistle-Stop", 1, json!({ "workspace": "private" })).await;
    for r#type in ["kit", "proof"] {
        let (code, why) = refused(&alm, r#type, None, json!({ "productId": kit })).await;
        assert_eq!(code, "private_workspace");
        assert!(why.starts_with("“Whistle-Stop” is in your Private workspace"));
    }
    // A film in the studio that is made with it has its words in every prompt.
    let mut data = project_data("studio");
    data["brandId"] = json!(kit);
    let project = Uuid::now_v7();
    alm.change(json!([create("project", project, None, data)]))
        .await;
    let pitch = json!({ "round": 1, "writers": [] });
    let refused_for_kit = refused(&alm, "pitch", Some(project), pitch).await;
    assert_eq!(refused_for_kit.0, "private_workspace");

    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let photo = asset(
        &alm,
        "me.png",
        json!({ "mime": "image/png", "workspace": "private" }),
    )
    .await;
    let mut with_photo = recipe("higgsfield");
    with_photo["referenceAssetIds"] = json!([photo]);
    let quote = json!({ "id": Uuid::now_v7(), "projectId": story.project,
        "items": [{ "shotId": shot, "recipe": with_photo }] });
    let (code, why) = refusal(alm.post("/api/quotes", &quote).await).await;
    assert_eq!(code, "private_workspace");
    assert!(
        why.starts_with("“me.png” is in your Private workspace"),
        "{why}"
    );
}

/// A price from before the film turned private buys nothing.
#[sqlx::test]
async fn a_quote_from_before_is_worth_nothing() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let id = Uuid::now_v7();
    let items = json!([{ "shotId": shot, "recipe": recipe("higgsfield") }]);
    let quote = json!({ "id": id, "projectId": story.project, "items": items });
    ok::<Value>(alm.post("/api/quotes", &quote).await).await;
    let claimed = claim(&alm, "mini", &["quote"]).await.unwrap();
    let done = json!({ "lease": claimed["lease"], "status": "succeeded",
        "result": { "centicredits": [1000] } });
    let path = format!("/api/worker/jobs/{id}");
    ok::<Value>(alm.post_as("mini", &path, &done).await).await;
    let approval = Uuid::now_v7();
    let ask = json!({ "id": approval, "quoteId": id, "capCenticredits": 1000, "reason": "One" });
    ok::<Value>(alm.post("/api/approvals", &ask).await).await;

    alm.change(json!([patch(
        story.project,
        1,
        json!({ "workspace": "private" })
    )]))
    .await;
    let yes = json!({ "decision": "approved" });
    let path = format!("/api/approvals/{approval}/decide");
    let (code, why) = refusal(alm.post(&path, &yes).await).await;
    assert_eq!((&*code, &*why), ("private_workspace", SAYS));
}

#[sqlx::test]
async fn it_is_exported_only_for_the_director() {
    let alm = Alm::start().await;
    let (story, _) = film(&alm).await;
    let cut = Uuid::now_v7();
    let data = crate::policy::cut_data(json!([]), json!({}));
    alm.change(json!([create("cut", cut, Some(story.project), data)]))
        .await;
    let check = async |audience: &str| {
        let body = json!({ "cutId": cut, "audience": audience });
        ok::<Value>(alm.post("/api/exports/check", &body).await).await
    };
    assert_eq!(check("private").await["problems"], json!([]));
    let public = check("public").await;
    assert_eq!(public["problems"][0]["code"], "private_workspace");
    assert_eq!(public["problems"][0]["id"], json!(story.project));
}

#[sqlx::test]
async fn no_agent_reads_it_through_its_tools() {
    let alm = Alm::start().await;
    let (story, _) = film(&alm).await;
    let agent = Agent::connect(&alm, "scout").await;
    assert_eq!(
        agent.ok("list_projects", json!({})).await.trim(),
        "There are no projects yet."
    );
    let read = agent.no("read_project", json!({ "projectId": story.project }));
    assert_eq!(read.await, SAYS);
    let read = agent.no("read_scene", json!({ "sceneId": story.scene }));
    assert_eq!(read.await, SAYS);
    let found = agent.ok("find", json!({ "query": "Nobody hears" })).await;
    assert!(!found.contains("hears this"), "{found}");
}

#[sqlx::test]
async fn splicey_never_sees_it_on_the_screen() {
    let alm = Alm::start().await;
    let (story, _) = film(&alm).await;
    let map = |page: String, things: Value| json!({ "page": page, "title": "", "things": things });
    let line = json!([{ "is": "line", "id": story.beat, "label": "Nobody hears this." }]);
    // A file of the studio's, made from one that was made from a scene of that film.
    let mut behind = story.scene;
    for name in ["first", "second"] {
        let made = json!({ "madeFrom": [behind], "origin": "render" });
        behind = asset(&alm, name, made).await;
    }
    let file = json!([{ "is": "asset", "id": behind, "label": "second" }]);
    let anywhere = Uuid::now_v7();
    for (screen, is_there) in [
        (
            map(format!("/p/{}?scene=1", story.project), json!([])),
            true,
        ),
        (map("/".to_owned(), line), true),
        (map("/library".to_owned(), file), true),
        (map(format!("/p/{anywhere}"), json!([])), false),
    ] {
        let context = json!({ "ask": "splicey", "page": "mac", "map": screen });
        let said = job(
            "crew",
            None,
            json!({ "prompt": "Cut it.", "context": context }),
        );
        let answer = alm.post("/api/jobs", &said).await;
        if is_there {
            assert_eq!(refusal(answer).await.0, "private_workspace");
        } else {
            ok::<Value>(answer).await;
        }
    }
}
