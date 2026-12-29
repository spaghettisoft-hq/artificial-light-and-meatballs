//! What is set once for every film, and what a running one keeps of it.

use std::time::Duration;

use alm_api::UpdateChannel;
use alm_protocol::Entities;
use futures_util::future::join_all;
use reqwest::{Method, Response, StatusCode};
use serde_json::{Value, json};
use tokio::time::timeout;
use uuid::Uuid;

use crate::diagnostics::break_table;
use crate::events::Events;
use crate::harness::{Alm, ok, refusal};
use crate::mcp::Agent;

fn defaults() -> Value {
    json!({
        "writers": ["anthropic", "openai", "google"], "editor": "anthropic", "imagesBy": "codex",
        "drawingsAtOnce": 4, "roughVoices": "own", "talkKey": "alt", "goAllTheWay": false,
        "onboarding": null, "updateChannel": "stable"
    })
}

/// What a job keeps.
fn kept(mut settings: Value) -> Value {
    let fields = settings.as_object_mut().unwrap();
    fields.remove("talkKey");
    fields.remove("onboarding");
    fields.remove("updateChannel");
    settings
}

async fn now(alm: &Alm) -> Value {
    ok(alm.get("/api/settings").await).await
}

async fn set(alm: &Alm, new: Value) -> Response {
    let request = alm.request(Method::PATCH, "/api/settings");
    request.json(&new).send().await.unwrap()
}

async fn report(alm: &Alm, status: &Value) -> Response {
    let request = alm.request(Method::PUT, "/api/worker/status");
    let request = request.header("X-ALM-Agent", "mini").json(status);
    request.send().await.unwrap()
}

fn status(says: &str, at: &str) -> Value {
    json!({
        "models": [{ "vendor": "openai", "model": "gpt", "state": "limit", "says": says,
            "until": "2026-12-23T08:00:00Z", "checkedAt": at }],
        "chatgpt": { "windows": [{ "usedPercent": 41.5, "resetsAt": null, "minutes": 300 }],
            "drawUntil": 80.0, "checkedAt": at }
    })
}

#[sqlx::test]
async fn two_devices_set_different_things_and_both_stay() {
    let alm = Alm::start().await;
    let first = json!({ "settings": defaults(), "models": [], "chatgpt": null, "allowances": {} });
    assert_eq!(now(&alm).await, first);

    let news = [
        json!({ "editor": "google" }),
        json!({ "drawingsAtOnce": 4 }),
        json!({ "imagesBy": "google" }),
        json!({ "goAllTheWay": true, "talkKey": "meta-right" }),
        json!({ "writers": ["openai"] }),
    ];
    for answer in join_all(news.map(|new| set(&alm, new))).await {
        assert_eq!(answer.status(), StatusCode::OK);
    }
    let all = json!({
        "writers": ["openai"], "editor": "google", "imagesBy": "google", "drawingsAtOnce": 4, "roughVoices": "own",
        "talkKey": "meta-right", "goAllTheWay": true, "onboarding": null,
        "updateChannel": "stable"
    });
    assert_eq!(now(&alm).await["settings"], all);
    let answer: Value = ok(set(&alm, json!({ "editor": null })).await).await;
    assert_eq!(answer["settings"]["editor"], "anthropic");

    for bad in [
        json!({ "editor": "google", "drawingsAtOnce": 9 }),
        json!({ "roughVoices": "elevenlabs" }),
        json!({ "imagesBy": "fal" }),
        json!({ "volume": 11 }),
    ] {
        assert_eq!(refusal(set(&alm, bad).await).await.0, "invalid_data");
    }
    let request = alm.request(Method::PATCH, "/api/settings");
    let request = request.header("X-ALM-Agent", "scout");
    let request = request.json(&json!({ "goAllTheWay": false }));
    let agents = request.send().await.unwrap();
    assert_eq!(refusal(agents).await.0, "owner_decides");
    assert_eq!(now(&alm).await, answer, "a refusal changes nothing");
}

#[sqlx::test]
async fn only_the_director_moves_through_the_first_steps_and_no_job_sees_them() {
    let alm = Alm::start().await;
    let steps = |status: &str, at: &str| {
        json!({ "onboarding": { "version": 1, "status": status, "at": at,
            "projectId": Uuid::nil(), "passed": ["writer"] } })
    };
    // The film doesn't have to be there yet. Where they are is written down first.
    let open = steps("open", "change");
    let answer: Value = ok(set(&alm, open.clone()).await).await;
    assert_eq!(answer["settings"]["onboarding"], open["onboarding"]);
    assert_eq!(answer["settings"]["editor"], "anthropic");

    let request = alm.request(Method::PATCH, "/api/settings");
    let request = request.header("X-ALM-Agent", "scout");
    let agents = request.json(&steps("done", "shoot")).send().await.unwrap();
    assert_eq!(agents.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(refusal(agents).await.0, "owner_decides");
    for (field, bad) in [
        ("version", json!(2)),
        ("status", json!("paused")),
        ("at", json!("tools")),
        ("projectId", json!("p1")),
        ("passed", json!(["picture"])),
    ] {
        let mut new = steps("open", "change");
        new["onboarding"][field] = bad;
        let refused = refusal(set(&alm, new).await).await;
        assert_eq!(refused.0, "invalid_data", "{field}");
    }
    assert_eq!(now(&alm).await, answer, "a refusal changes nothing");

    let project = alm.project().await;
    let made: Entities = ok(alm.post("/api/jobs", &pitch(project, None)).await).await;
    let input = &made.entities[0].data["input"];
    assert_eq!(input["settings"], kept(defaults()));

    let over: Value = ok(set(&alm, json!({ "onboarding": null })).await).await;
    assert_eq!(over["settings"], defaults());
}

/// The desktop app has the server in it, so it asks without a request.
#[sqlx::test]
async fn the_app_around_the_server_hears_which_updates_the_director_wants() {
    let alm = Alm::start().await;
    let mut news = alm.server.subscribe_settings();
    assert_eq!(alm.server.update_channel().await, UpdateChannel::Stable);
    assert_eq!(now(&alm).await["settings"]["updateChannel"], "stable");

    let nightly = json!({ "updateChannel": "nightly" });
    let answer: Value = ok(set(&alm, nightly.clone()).await).await;
    assert_eq!(answer["settings"]["updateChannel"], "nightly");
    assert!(news.has_changed().unwrap());
    news.mark_unchanged();
    assert_eq!(alm.server.update_channel().await, UpdateChannel::Nightly);

    for bad in [json!("beta"), json!("Stable"), json!(""), json!(1)] {
        let refused = set(&alm, json!({ "updateChannel": bad })).await;
        assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(refusal(refused).await.0, "invalid_data", "{bad}");
    }
    // Neither with the agents' own secret nor in the director's name.
    let stable = json!({ "updateChannel": "stable" });
    let own = alm.as_agent(Method::PATCH, "/api/settings");
    let named = alm.request(Method::PATCH, "/api/settings");
    for agent in [own, named] {
        let request = agent.header("X-ALM-Agent", "scout").json(&stable);
        let refused = request.send().await.unwrap();
        assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(refusal(refused).await.0, "owner_decides");
    }
    assert_eq!(alm.server.update_channel().await, UpdateChannel::Nightly);
    assert!(
        !news.has_changed().unwrap(),
        "a refusal is no news to anybody"
    );

    // The worker reads what is in a job, and there is nothing of it there.
    let project = alm.project().await;
    let made: Entities = ok(alm.post("/api/jobs", &pitch(project, None)).await).await;
    let input = &made.entities[0].data["input"];
    assert_eq!(input["settings"], kept(defaults()));
    assert_eq!(input["settings"].get("updateChannel"), None);

    ok::<Value>(set(&alm, stable).await).await;
    assert_eq!(alm.server.update_channel().await, UpdateChannel::Stable);
    assert!(news.has_changed().unwrap());

    // What a newer release wrote there, and then no database at all.
    ok::<Value>(set(&alm, nightly).await).await;
    sqlx::query("update settings set chosen = $1")
        .bind(json!({ "updateChannel": "hourly" }))
        .execute(&alm.db.writer)
        .await
        .unwrap();
    assert_eq!(alm.server.update_channel().await, UpdateChannel::Stable);
    alm.server.stop().await;
    assert_eq!(alm.server.update_channel().await, UpdateChannel::Stable);
}

/// The app around the server must never wait long for this, or it would look for no updates at all.
#[sqlx::test]
async fn the_app_hears_stable_when_the_database_is_busy_or_damaged() {
    let alm = Alm::start().await;
    let nightly = json!({ "updateChannel": "nightly" });
    ok::<Value>(set(&alm, nightly).await).await;
    assert_eq!(alm.server.update_channel().await, UpdateChannel::Nightly);

    let mut busy = Vec::new();
    while let Ok(Ok(reader)) = timeout(Duration::from_millis(200), alm.db.reader.acquire()).await {
        busy.push(reader);
    }
    assert!(!busy.is_empty());
    let asked = timeout(Duration::from_secs(5), alm.server.update_channel()).await;
    assert_eq!(asked, Ok(UpdateChannel::Stable), "nobody can read it now");
    drop(busy);
    assert_eq!(alm.server.update_channel().await, UpdateChannel::Nightly);

    // Another table is damaged, and SQLite's look at the whole file tells the server.
    sqlx::query("pragma wal_checkpoint(truncate)")
        .execute(&alm.db.writer)
        .await
        .unwrap();
    break_table(&alm, "job_maps").await;
    assert_eq!(alm.server.update_channel().await, UpdateChannel::Nightly);
    let found = alm.post("/api/diagnostics", &json!({})).await;
    assert_eq!(found.status(), StatusCode::OK);
    let refused = alm.try_change(json!([])).await;
    assert_eq!(refused.status(), StatusCode::SERVICE_UNAVAILABLE);

    // The choice itself can still be read, and nobody asks for it.
    let chosen: Value = sqlx::query_scalar("select chosen from settings")
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    assert_eq!(chosen["updateChannel"], "nightly");
    let mut busy = Vec::new();
    while let Ok(Ok(reader)) = timeout(Duration::from_millis(200), alm.db.reader.acquire()).await {
        busy.push(reader);
    }
    let asked = timeout(Duration::from_millis(500), alm.server.update_channel()).await;
    assert_eq!(asked, Ok(UpdateChannel::Stable), "it does not even look");
}

#[sqlx::test]
async fn a_row_that_cannot_be_read_means_the_defaults() {
    let alm = Alm::start().await;
    for (chosen, worker) in [
        ("5", "\"what\""),
        ("null", "null"),
        (
            r#"{ "editor": "mistral", "writers": "all", "sparkle": true }"#,
            r#"{ "models": [{ "vendor": "mistral" }] }"#,
        ),
    ] {
        sqlx::query(
            "insert into settings (chosen, worker) values ($1, $2)
             on conflict (only_one) do update set chosen = $1, worker = $2",
        )
        .bind(chosen)
        .bind(worker)
        .execute(&alm.db.writer)
        .await
        .unwrap();
        let read =
            json!({ "settings": defaults(), "models": [], "chatgpt": null, "allowances": {} });
        assert_eq!(now(&alm).await, read, "{chosen}");
        let project = alm.project().await;
        let job = pitch(project, None);
        let made: Entities = ok(alm.post("/api/jobs", &job).await).await;
        let input = &made.entities[0].data["input"];
        assert_eq!(input["settings"], kept(defaults()));
    }
    // A choice can still be made, and what a newer release wrote stays for it.
    ok::<Value>(set(&alm, json!({ "editor": "openai" })).await).await;
    let chosen: Value = sqlx::query_scalar("select chosen from settings")
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    let wanted = json!({ "editor": "openai", "writers": "all", "sparkle": true });
    assert_eq!(chosen, wanted);
}

#[sqlx::test]
async fn other_devices_hear_of_it_once() {
    let alm = Alm::start().await;
    alm.project().await;
    let mut device = Events::open(&alm, 0).await;
    device.change().await;
    let heard = |event: &crate::events::Event| {
        assert_eq!((&*event.name, &*event.id), ("settings", ""));
        assert_eq!(event.data, json!({}));
    };
    ok::<Value>(set(&alm, json!({ "editor": "google" })).await).await;
    heard(&device.next().await);

    let first = status("GPT is used up until Wed 8 AM.", "2026-12-23T01:00:00Z");
    assert_eq!(report(&alm, &first).await.status(), StatusCode::NO_CONTENT);
    heard(&device.next().await);
    let shown = now(&alm).await;
    assert_eq!(shown["models"], first["models"]);
    assert_eq!(shown["chatgpt"], first["chatgpt"]);
    assert_eq!(shown["allowances"], json!({ "codex": first["chatgpt"] }));
    assert_eq!(shown["settings"]["editor"], "google");

    // Neither the same choice again nor another look with the same answer is news.
    ok::<Value>(set(&alm, json!({ "editor": "google" })).await).await;
    let later = status("GPT is used up until Wed 8 AM.", "2026-12-23T01:05:00Z");
    report(&alm, &later).await;
    assert_eq!(now(&alm).await["models"], later["models"]);
    alm.project().await;
    device.change().await;

    let long = "x".repeat(201);
    for bad in ["two\nlines", long.as_str()] {
        let bad = status(bad, "2026-12-23T01:00:00Z");
        assert_eq!(refusal(report(&alm, &bad).await).await.0, "invalid_data");
    }
    let request = alm.request(Method::PUT, "/api/worker/status").json(&first);
    let his = request.send().await.unwrap();
    assert_eq!(his.status(), StatusCode::FORBIDDEN);
}

/// A studio from before the registry has `anthropic` and `openai` in its row, and they were never the APIs.
#[sqlx::test]
async fn an_old_studio_keeps_its_choices_and_never_ends_up_on_a_paid_api() {
    let alm = Alm::start().await;
    sqlx::query("insert into settings (chosen) values ($1)")
        .bind(json!({ "writers": ["openai", "anthropic"], "editor": "openai" }))
        .execute(&alm.db.writer)
        .await
        .unwrap();
    let old = now(&alm).await["settings"].clone();
    assert_eq!(old["writers"], json!(["openai", "anthropic"]));
    assert_eq!(old["editor"], "openai");
    // The registry's names for the same two are understood, and come back as the old ones.
    let same = json!({ "writers": ["codex", "claude"], "editor": "codex" });
    let answer: Value = ok(set(&alm, same).await).await;
    assert_eq!(answer["settings"], old);
    for (paid, code) in [
        ("openai-api", "needs_key"),
        ("anthropic-api", "needs_key"),
        ("xai", "needs_key"),
        ("fal", "invalid_data"),
        ("nobody", "invalid_data"),
    ] {
        let refused = refusal(set(&alm, json!({ "editor": paid })).await).await;
        assert_eq!(refused.0, code, "{paid}");
    }
    assert_eq!(now(&alm).await["settings"], old);
}

/// Whoever costs money with every use is chosen only once it has a key and a cap, and in any order.
#[sqlx::test]
async fn a_paid_api_writes_only_with_a_key_and_a_cap() {
    let alm = Alm::start().await;
    let put = async |path: &str, body: Value| {
        let request = alm.request(Method::PUT, path).json(&body);
        ok::<Value>(request.send().await.unwrap()).await
    };
    let choose = async || set(&alm, json!({ "writers": ["openai-api", "ollama"] })).await;
    put(
        "/api/providers/openai/cap",
        json!({ "capHundredths": 2000 }),
    )
    .await;
    assert_eq!(refusal(choose().await).await.0, "needs_key");
    put("/api/secrets/openai", json!({ "value": "sk-made-up" })).await;
    for none in [json!(0), Value::Null] {
        put(
            "/api/providers/openai/cap",
            json!({ "capHundredths": none }),
        )
        .await;
        let (code, why) = refusal(choose().await).await;
        assert_eq!(code, "needs_cap");
        assert_eq!(why, "OpenAI API needs a monthly cap before it can write.");
    }
    put(
        "/api/providers/openai/cap",
        json!({ "capHundredths": 2000 }),
    )
    .await;
    let answer: Value = ok(choose().await).await;
    let writers = json!(["openai-api", "ollama"]);
    assert_eq!(answer["settings"]["writers"], writers);

    // Without its cap it stays chosen, so that everything else can still be set. The next call is refused.
    put(
        "/api/providers/openai/cap",
        json!({ "capHundredths": null }),
    )
    .await;
    let answer: Value = ok(set(&alm, json!({ "drawingsAtOnce": 2 })).await).await;
    assert_eq!(answer["settings"]["writers"], writers);
    let another = set(&alm, json!({ "editor": "anthropic-api" })).await;
    assert_eq!(refusal(another).await.0, "needs_key");
    // Being a writer from before is no way to become the editor, and the other way round.
    let set_cap = async |cap: Value| {
        let body = json!({ "capHundredths": cap });
        put("/api/providers/openai/cap", body).await;
    };
    let promote = async || set(&alm, json!({ "editor": "openai-api" })).await;
    for both in [
        json!({ "editor": "openai-api" }),
        json!({ "editor": "openai-api", "writers": ["openai-api"] }),
        json!({ "editor": "openai-api", "writers": ["ollama"] }),
    ] {
        assert_eq!(refusal(set(&alm, both).await).await.0, "needs_cap");
    }
    let now = now(&alm).await["settings"].clone();
    assert_eq!(
        (&now["writers"], &now["editor"]),
        (&writers, &json!("anthropic"))
    );
    set_cap(json!(2000)).await;
    ok::<Value>(promote().await).await;
    set_cap(Value::Null).await;
    // Who stays in their part stays, and anybody can go.
    for fine in [
        json!({ "editor": "openai-api", "writers": ["openai-api", "ollama"] }),
        json!({ "writers": ["ollama"] }),
    ] {
        ok::<Value>(set(&alm, fine).await).await;
    }
    let back = set(&alm, json!({ "writers": ["openai-api"] })).await;
    assert_eq!(refusal(back).await.0, "needs_cap");
    ok::<Value>(set(&alm, json!({ "editor": "anthropic" })).await).await;
    assert_eq!(refusal(promote().await).await.0, "needs_cap");
}

#[sqlx::test]
async fn the_worker_may_report_anybody_in_the_registry_and_beyond() {
    let alm = Alm::start().await;
    let at = "2026-12-24T01:00:00Z";
    let model = |vendor: &str| {
        json!({ "vendor": vendor, "model": "m", "state": "ready", "says": null, "until": null,
            "checkedAt": at })
    };
    let usage = json!({ "windows": [], "drawUntil": 80.0, "checkedAt": at });
    let models = ["anthropic", "openai-api", "ollama", "from-tomorrow"].map(model);
    let status = json!({
        "models": models,
        "chatgpt": null, "allowances": { "codex": usage, "claude": usage }
    });
    assert_eq!(report(&alm, &status).await.status(), StatusCode::NO_CONTENT);
    let shown = now(&alm).await;
    assert_eq!(shown["models"], status["models"]);
    assert_eq!(shown["allowances"], status["allowances"]);
    assert_eq!(shown["chatgpt"], usage, "for a page from before allowances");
}

fn pitch(project: Uuid, run: Option<Uuid>) -> Value {
    let mut input = json!({ "round": 1, "writers": [] });
    if let Some(run) = run {
        input["run"] = json!(run);
    }
    json!({ "id": Uuid::now_v7(), "type": "pitch", "projectId": project, "input": input })
}

#[sqlx::test]
async fn a_running_film_goes_on_as_it_began() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let (project, shot) = (story.project, alm.shot(story).await);
    let run = Uuid::now_v7();
    let first = pitch(project, Some(run));
    let settings = |made: &Entities| made.entities[0].data["input"]["settings"].clone();
    let made: Entities = ok(alm.post("/api/jobs", &first).await).await;
    let began = settings(&made);
    assert_eq!(began, kept(defaults()));

    let new = json!({ "drawingsAtOnce": 1, "goAllTheWay": true });
    let new: Value = ok(set(&alm, new).await).await;
    // Asked again after the answer got lost, it is still the first job.
    let again: Entities = ok(alm.post("/api/jobs", &first).await).await;
    assert_eq!(again.entities, made.entities);

    // The worker hands them on.
    let recipe = json!({
        "provider": "codex", "model": "m", "prompt": "", "params": {}, "referenceAssetIds": []
    });
    let mut draw = json!({
        "id": Uuid::now_v7(), "type": "draw", "projectId": project,
        "input": { "shotId": shot, "takeId": Uuid::now_v7(), "recipe": recipe, "run": run,
            "settings": began }
    });
    let made: Entities = ok(alm.post_as("mini", "/api/jobs", &draw).await).await;
    assert_eq!(settings(&made), began);

    // Nobody makes any up, or takes them from another run.
    for (run, up) in [
        (Some(run), new["settings"].clone()),
        (Some(run), json!("mine")),
        (Some(Uuid::now_v7()), began.clone()),
        (None, began.clone()),
    ] {
        let mut job = pitch(project, run);
        job["input"]["settings"] = up;
        let refused = refusal(alm.post("/api/jobs", &job).await).await;
        assert!(refused.1.contains("`settings`"), "{refused:?}");
    }

    // What he starts with a press gets today's, and so does what an agent starts.
    draw["id"] = json!(Uuid::now_v7());
    draw["input"]["takeId"] = json!(Uuid::now_v7());
    let input = draw["input"].as_object_mut().unwrap();
    input.remove("settings");
    input.remove("run");
    let made: Entities = ok(alm.post("/api/jobs", &draw).await).await;
    assert_eq!(settings(&made), kept(new["settings"].clone()));
    let agent = Agent::connect(&alm, "scout").await;
    let input = json!({ "round": 2, "writers": [] });
    let ask = json!({ "projectId": project, "type": "pitch", "input": input });
    agent.ok("start_job", ask).await;
    let theirs: Value = sqlx::query_scalar(
        "select data -> '$.input.settings' from entities
         where kind = 'job' and data ->> '$.input.round' = 2",
    )
    .fetch_one(&alm.db.reader)
    .await
    .unwrap();
    assert_eq!(theirs, kept(new["settings"].clone()));

    // So does a place, and one that is drawn ahead for a run keeps what the run has.
    let place = |more: Value| {
        let mut input = json!({ "setId": Uuid::now_v7() });
        let fields = input.as_object_mut().unwrap();
        fields.extend(more.as_object().unwrap().clone());
        json!({ "id": Uuid::now_v7(), "type": "place", "projectId": project, "input": input })
    };
    let made: Entities = ok(alm.post("/api/jobs", &place(json!({}))).await).await;
    assert_eq!(settings(&made), kept(new["settings"].clone()));
    let ahead = place(json!({ "run": run, "settings": began }));
    let made: Entities = ok(alm.post_as("mini", "/api/jobs", &ahead).await).await;
    assert_eq!(settings(&made), began);

    // The page starts a run with several at once. They choose somebody else between two of them.
    let run = Uuid::now_v7();
    let first: Entities = ok(alm.post("/api/jobs", &place(json!({ "run": run }))).await).await;
    let first_null: Entities =
        ok(alm.post("/api/jobs", &place(json!({ "run": null }))).await).await;
    assert_eq!(settings(&first_null)["imagesBy"], "codex");
    ok::<Value>(set(&alm, json!({ "imagesBy": "google" })).await).await;
    let second: Entities = ok(alm.post("/api/jobs", &place(json!({ "run": run }))).await).await;
    assert_eq!(settings(&second), settings(&first));
    let other: Entities = ok(alm.post("/api/jobs", &place(json!({}))).await).await;
    assert_eq!(settings(&other)["imagesBy"], "google");
    // Explicit `run: null` never shares settings with an earlier `run: null`, and another film never inherits this run.
    let second_null: Entities =
        ok(alm.post("/api/jobs", &place(json!({ "run": null }))).await).await;
    assert_eq!(settings(&second_null)["imagesBy"], "google");
    let film_b = alm.project().await;
    let cross_film = json!({
        "id": Uuid::now_v7(), "type": "place", "projectId": film_b,
        "input": { "setId": Uuid::now_v7(), "run": run }
    });
    let made: Entities = ok(alm.post("/api/jobs", &cross_film).await).await;
    assert_eq!(settings(&made)["imagesBy"], "google");
    let forged = json!({
        "id": Uuid::now_v7(), "type": "place", "projectId": film_b,
        "input": { "setId": Uuid::now_v7(), "run": run, "settings": settings(&first) }
    });
    let refused = refusal(alm.post("/api/jobs", &forged).await).await;
    assert!(refused.1.contains("`settings`"), "{refused:?}");

    // Another job has nothing to do with them.
    let job = json!({ "id": Uuid::now_v7(), "type": "crew", "projectId": project,
        "input": { "prompt": "Hi", "context": {} } });
    let made: Entities = ok(alm.post("/api/jobs", &job).await).await;
    assert_eq!(settings(&made), Value::Null);
}

#[sqlx::test]
async fn no_other_job_vouches_for_made_up_settings() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let run = Uuid::now_v7();
    let mut made_up = kept(defaults());
    made_up["goAllTheWay"] = json!(true);
    // An agent has them in a job that never looks at them, and then points at that one.
    let mut crew = json!({ "id": Uuid::now_v7(), "type": "crew", "projectId": project,
        "input": { "prompt": "Hi", "context": {}, "run": run, "settings": made_up } });
    let refused = refusal(alm.post_as("scout", "/api/jobs", &crew).await).await;
    assert!(refused.1.contains("`settings`"), "{refused:?}");

    // One from before this was refused is no proof either.
    crew["input"].as_object_mut().unwrap().remove("settings");
    ok::<Entities>(alm.post_as("scout", "/api/jobs", &crew).await).await;
    sqlx::query(
        "update entities set data = json_set(data, '$.input.settings', json($1))
         where data ->> 'type' = 'crew'",
    )
    .bind(&made_up)
    .execute(&alm.db.writer)
    .await
    .unwrap();
    let mut job = pitch(project, Some(run));
    job["input"]["settings"] = made_up;
    let refused = refusal(alm.post_as("scout", "/api/jobs", &job).await).await;
    assert!(refused.1.contains("`settings`"), "{refused:?}");
}
