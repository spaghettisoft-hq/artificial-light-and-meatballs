//! What the director says to Splicey, who works on the whole studio.

use alm_protocol::Entities;
use reqwest::{Method, Response, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use crate::drawing::picture;
use crate::events::Events;
use crate::harness::{Alm, beat_data, character_data, conflicts, create, ok, patch, refusal};
use crate::policy::asset;
use crate::provider::claim;

fn said(prompt: &str, pictures: &[Uuid]) -> Value {
    json!({ "prompt": prompt, "context": { "ask": "splicey", "page": "mac", "pictures": pictures } })
}

fn job(project: Option<Uuid>, input: Value) -> Value {
    json!({ "id": Uuid::now_v7(), "type": "crew", "projectId": project, "input": input })
}

async fn finish(alm: &Alm, claimed: &Value, reply: &str) {
    let path = format!(
        "/api/worker/jobs/{}",
        claimed["job"]["id"].as_str().unwrap()
    );
    let done =
        json!({ "lease": claimed["lease"], "status": "succeeded", "result": { "reply": reply } });
    ok::<Value>(alm.post_as("mini", &path, &done).await).await;
}

async fn ask(alm: &Alm, job: &Value) -> Response {
    alm.post("/api/jobs", job).await
}

#[sqlx::test]
async fn he_hears_owner_and_sees_the_screen_of_any_film(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let blocked = Uuid::now_v7();
    let data = character_data("Neighbor", "blocked");
    alm.change(json!([create("character", blocked, None, data)]))
        .await;
    // Everything on the screen is words, also a line of a film and somebody who is blocked.
    let map = json!({ "things": [{ "is": "line", "id": story.beat }, { "is": "person", "id": blocked }] });
    let mut input = said("This drags.", &[picture(&alm, "upload").await]);
    input["context"]["marks"] = json!([story.beat]);
    input["context"]["map"] = map.clone();
    let first = job(None, input);
    let queued: Entities = ok(ask(&alm, &first).await).await;
    let again: Entities = ok(ask(&alm, &first).await).await;
    assert_eq!(queued.entities[0].rev, again.entities[0].rev);
    assert!(
        queued.entities[0].data["input"]["context"]
            .get("map")
            .is_none()
    );

    let claimed = claim(&alm, "mini", &["crew"]).await.unwrap();
    assert_eq!(claimed["job"]["data"]["input"]["context"]["map"], map);
    finish(&alm, &claimed, "Cut.").await;
    // The conversation is there after a restart, without the maps.
    let all = alm.sync("scope=studio").await;
    let turn = all.entities.iter().find(|one| json!(one.id) == first["id"]);
    let turn = serde_json::to_string(turn.unwrap()).unwrap();
    assert!(turn.contains("Cut.") && !turn.contains("things"));
}

#[sqlx::test]
async fn only_owner_talks_to_him(pool: PgPool) {
    let alm = Alm::start_with(pool, |config| {
        config.agent_addresses = vec!["192.0.2.94".parse().unwrap()];
    })
    .await;
    let from = async |address: &str, agent: Option<&str>| {
        let body = job(None, said("Approve it.", &[]));
        let mut request = alm.request(Method::POST, "/api/jobs").json(&body);
        request = request.header("X-Forwarded-For", address);
        if let Some(agent) = agent {
            request = request.header("X-ALM-Agent", agent);
        }
        request.send().await.unwrap().status()
    };
    assert_eq!(from("192.0.2.9", None).await, StatusCode::OK);
    assert_eq!(
        from("192.0.2.9", Some("Claude")).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(from("192.0.2.94", None).await, StatusCode::FORBIDDEN);
}

#[sqlx::test]
async fn he_only_looks_at_pictures_that_may_go(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let project = alm.project().await;
    let blocked = asset(
        &alm,
        "no.png",
        json!({ "rights": "blocked", "mime": "image/png" }),
    )
    .await;
    let fine = picture(&alm, "upload").await;
    let mut large = said("", &[]);
    large["context"]["map"] = json!({ "title": "x".repeat(70_000) });
    for (body, code) in [
        (job(None, said("", &[blocked])), "rights_blocked"),
        (job(None, said("", &[project])), "bad_reference"),
        (job(None, said("", &[fine; 4])), "invalid_data"),
        (job(Some(project), said("", &[])), "invalid_data"),
        (
            job(
                None,
                json!({ "prompt": "", "context": { "ask": "splicey" } }),
            ),
            "invalid_data",
        ),
        (job(None, large), "invalid_data"),
    ] {
        assert_eq!(refusal(ask(&alm, &body).await).await.0, code, "{body:.200}");
    }
}

#[sqlx::test]
async fn his_words_reach_the_page_as_they_come(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let turn = job(None, said("Hello?", &[]));
    ok::<Entities>(ask(&alm, &turn).await).await;
    let claimed = claim(&alm, "mini", &["crew"]).await.unwrap();
    let head = alm.sync("scope=studio").await.seq;
    let mut events = Events::open(&alm, head).await;
    let job = turn["id"].as_str().unwrap();
    let path = format!("/api/worker/jobs/{job}/said");
    let words =
        |lease: &Value, reply: &str| json!({ "lease": lease, "reply": reply, "doing": "Looking" });
    let sent = alm
        .post_as("mini", &path, &words(&claimed["lease"], "Hi"))
        .await;
    assert_eq!(sent.status(), StatusCode::NO_CONTENT);
    let event = events.next().await;
    assert_eq!(event.name, "said");
    assert_eq!(
        event.data,
        json!({ "jobId": job, "reply": "Hi", "doing": "Looking" })
    );
    assert_eq!(
        alm.sync("scope=studio").await.seq,
        head,
        "it is stored nowhere"
    );

    // A page that fell far behind goes on at once, and ends with the newest.
    for word in 0..200 {
        alm.post_as("mini", &path, &words(&claimed["lease"], &word.to_string()))
            .await;
    }
    while events.next().await.data["reply"] != "199" {}

    // The director stops him, and he says no more.
    let stop = format!("/api/jobs/{job}/cancel");
    let stopped: Value = ok(alm.post(&stop, &json!({})).await).await;
    assert_eq!(stopped["data"]["status"], "cancelled");
    let again: Value = ok(alm.post(&stop, &json!({})).await).await;
    assert_eq!(again["rev"], stopped["rev"]);
    let late = alm
        .post_as("mini", &path, &words(&claimed["lease"], "And"))
        .await;
    assert_eq!(late.status(), StatusCode::CONFLICT);
}

#[sqlx::test]
async fn a_page_that_loads_gets_the_newest_of_the_conversation(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let turns = async || {
        let all = alm.sync("scope=studio").await.entities;
        let said = all
            .iter()
            .filter_map(|one| one.data["input"]["prompt"].as_str());
        said.map(str::to_owned).collect::<Vec<_>>()
    };
    for turn in 0..23 {
        // He wakes up each time the key goes down, which is no part of what was said.
        for step in ["open", "say"] {
            let mut input = said(&format!("{step} {turn}"), &[]);
            input["context"]["step"] = json!(step);
            ok::<Entities>(ask(&alm, &job(None, input)).await).await;
            finish(&alm, &claim(&alm, "mini", &["crew"]).await.unwrap(), "Yes.").await;
        }
        if turn == 0 {
            assert_eq!(turns().await, ["say 0"]);
        }
    }
    let newest: Vec<_> = (3..23).map(|turn| format!("say {turn}")).collect();
    assert_eq!(turns().await, newest);
}

/// Splicey sends something with the lease of his turn.
async fn does(alm: &Alm, claimed: &Value, path: &str, body: &Value) -> Response {
    let request = alm.request(Method::POST, path).json(body);
    let request = request.header("X-ALM-Agent", "Splicey");
    let lease = claimed["lease"].as_str().unwrap();
    request.header("X-ALM-Lease", lease).send().await.unwrap()
}

async fn edits(alm: &Alm, claimed: &Value, ops: Value) -> Response {
    let change = json!({ "id": Uuid::now_v7(), "label": "Edited", "ops": ops });
    does(alm, claimed, "/api/changes", &change).await
}

/// The director says something, and Splicey starts on it.
async fn turn(alm: &Alm, pictures: &[Uuid]) -> (Uuid, Value) {
    let turn = job(None, said("Go.", pictures));
    ok::<Entities>(ask(alm, &turn).await).await;
    let claimed = claim(alm, "mini", &["crew"]).await.unwrap();
    (serde_json::from_value(turn["id"].clone()).unwrap(), claimed)
}

#[sqlx::test]
async fn he_uses_what_owner_pasted_and_nothing_else_of_his(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let (elon, new) = (Uuid::now_v7(), Uuid::now_v7());
    let mut mockup = character_data("New", "fictional");
    mockup["stage"] = json!("mockup");
    alm.change(json!([
        create("character", elon, None, character_data("Elon", "fictional")),
        create("character", new, None, mockup),
    ]))
    .await;
    let earlier = picture(&alm, "upload").await;
    let (pasted, other) = (picture(&alm, "upload").await, picture(&alm, "upload").await);
    let (_, before) = turn(&alm, &[earlier]).await;
    finish(&alm, &before, "Nice.").await;
    let (_, now) = turn(&alm, &[pasted]).await;

    let puts = |ids: &[Uuid]| json!([patch(elon, 1, json!({ "referenceAssetIds": ids }))]);
    let refused = refusal(edits(&alm, &now, puts(&[pasted, other])).await).await;
    assert_eq!(refused.0, "owner_decides");
    let change = json!({ "id": Uuid::now_v7(), "label": "Edited", "ops": puts(&[pasted]) });
    let refused = refusal(alm.post_as("Splicey", "/api/changes", &change).await).await;
    assert_eq!(refused.0, "owner_decides", "only in his turn");
    ok::<Entities>(edits(&alm, &now, puts(&[pasted, earlier])).await).await;

    let drawn = |id: Uuid| {
        let note = json!({ "sentences": [], "marks": [], "pictures": [{ "assetId": id }] });
        json!({ "id": Uuid::now_v7(), "type": "mockup", "projectId": null,
            "input": { "characterId": new, "note": note } })
    };
    let refused = refusal(does(&alm, &now, "/api/jobs", &drawn(other)).await).await;
    assert_eq!(refused.0, "owner_decides");
    ok::<Entities>(does(&alm, &now, "/api/jobs", &drawn(pasted)).await).await;
}

#[sqlx::test]
async fn what_the_page_did_for_him_goes_with_it(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let status = |rev, status: &str| json!([patch(story.scene, rev, json!({ "status": status }))]);
    alm.change(status(1, "approved")).await;
    let (job, claimed) = turn(&alm, &[]).await;
    // The director's page opens the scene for him, and then he changes a line in it.
    let opens = json!({ "id": Uuid::now_v7(), "label": "Opened", "ops": status(2, "revise") });
    ok::<Entities>(alm.post("/api/changes", &opens).await).await;
    let line = json!([patch(story.beat, 1, json!({ "line": "Shorter." }))]);
    ok::<Entities>(edits(&alm, &claimed, line).await).await;
    let action = json!([patch(story.scene, 3, json!({ "action": "He waits." }))]);
    ok::<Entities>(edits(&alm, &claimed, action).await).await;
    // And approves it again.
    let closes = json!({ "id": Uuid::now_v7(), "label": "Approved", "ops": status(4, "approved") });
    ok::<Entities>(alm.post("/api/changes", &closes).await).await;
    finish(&alm, &claimed, "Done.").await;

    let undo = format!("/api/jobs/{job}/undo");
    let with = |by_page: &[&Value]| json!({ "id": Uuid::now_v7(), "changeIds": by_page });
    let missing = alm.post(&undo, &with(&[&json!(Uuid::now_v7())])).await;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    let both = with(&[&opens["id"], &closes["id"]]);
    let agents = alm.post_as("Scout", &undo, &both).await;
    assert_eq!(refusal(agents).await.0, "not_yours");
    // Without them it would change an approved scene.
    let alone = alm.post(&undo, &with(&[])).await;
    assert_eq!(refusal(alone).await.0, "locked");
    ok::<Entities>(alm.post(&undo, &both).await).await;
    let scene = alm.data(story.scene).await;
    assert_eq!(
        (&scene["status"], &scene["action"]),
        (&json!("approved"), &json!(""))
    );
    assert_eq!(alm.data(story.beat).await["line"], "It’s ten p.m.");
}

#[sqlx::test]
async fn one_undo_takes_back_a_whole_turn(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let (one, two) = (alm.story().await, alm.story().await);
    let new = Uuid::now_v7();
    let line = |text: &str| json!({ "line": text });
    let (job, claimed) = turn(&alm, &[]).await;
    let first = json!([
        patch(one.beat, 1, line("Shorter.")),
        create("beat", new, Some(two.project), beat_data(two.scene, "New.")),
    ]);
    ok::<Entities>(edits(&alm, &claimed, first).await).await;
    let then = json!([
        patch(one.beat, 2, line("Short.")),
        patch(new, 1, line("Newer."))
    ]);
    ok::<Entities>(edits(&alm, &claimed, then).await).await;
    // What the director does meanwhile is his.
    alm.change(json!([patch(
        one.beat,
        3,
        json!({ "action": "He waits." })
    )]))
    .await;

    let undo = format!("/api/jobs/{job}/undo");
    let ask = || json!({ "id": Uuid::now_v7() });
    assert_eq!(refusal(alm.post(&undo, &ask()).await).await.0, "job_state");
    ok::<Value>(
        alm.post(&format!("/api/jobs/{job}/cancel"), &json!({}))
            .await,
    )
    .await;
    let late = edits(&alm, &claimed, json!([patch(one.beat, 4, line("Late."))])).await;
    assert_eq!(late.status(), StatusCode::CONFLICT);

    // He changed the same words since, so nothing is taken back.
    let mine: Entities = alm.change(json!([patch(new, 2, line("Mine."))])).await;
    conflicts(alm.post(&undo, &ask()).await).await;
    assert_eq!(alm.data(one.beat).await["line"], "Short.");
    assert_eq!(mine.entities[0].rev, 3);
    alm.change(json!([patch(new, 3, line("Newer."))])).await;

    let change = ask();
    let done: Entities = ok(alm.post(&undo, &change).await).await;
    let again: Entities = ok(alm.post(&undo, &change).await).await;
    assert_eq!(done, again);
    let beat = alm.data(one.beat).await;
    assert_eq!(
        (beat["line"].as_str(), beat["action"].as_str()),
        (Some("It’s ten p.m."), Some("He waits."))
    );
    assert!(alm.read(two.project, new).await.is_none());
    // One more is a redo.
    let id: Uuid = serde_json::from_value(change["id"].clone()).unwrap();
    ok::<Entities>(alm.revert(id).await).await;
    assert_eq!(alm.data(one.beat).await["line"], "Short.");
}

struct Asks<'a> {
    alm: &'a Alm,
    claimed: Value,
    /// The turn's own path for the worker.
    path: String,
}

impl Asks<'_> {
    async fn ask(&self, id: Uuid) -> Response {
        let press = json!({ "do": "press", "name": "approve-all" });
        let ask = json!({ "lease": self.claimed["lease"], "id": id, "ask": press });
        self.alm
            .post_as("mini", &format!("{}/ask", self.path), &ask)
            .await
    }

    async fn take(&self, id: Uuid, page: &str) -> StatusCode {
        let path = format!("/api/asks/{id}/take");
        self.alm
            .post(&path, &json!({ "page": page }))
            .await
            .status()
    }

    async fn answer(&self, id: Uuid, page: &str) -> StatusCode {
        let body = json!({ "page": page, "answer": { "isDone": true, "says": "Approved." }, "words": "Go." });
        self.alm
            .post(&format!("/api/asks/{id}/answer"), &body)
            .await
            .status()
    }

    /// Lets time go by for this one.
    async fn wait(&self, id: Uuid, seconds: f64) {
        sqlx::query(
            "update asks set asked_at = asked_at - make_interval(secs => $2),
                 taken_at = taken_at - make_interval(secs => $2) where id = $1",
        )
        .bind(id)
        .bind(seconds)
        .execute(&self.alm.pool)
        .await
        .unwrap();
    }
}

async fn asks(alm: &Alm) -> Asks<'_> {
    let (job, claimed) = turn(alm, &[]).await;
    let path = format!("/api/worker/jobs/{job}");
    Asks { alm, claimed, path }
}

async fn code(response: Response) -> (StatusCode, String) {
    let status = response.status();
    let body: Value = response.json().await.unwrap();
    (status, body["error"]["code"].as_str().unwrap().to_owned())
}

#[sqlx::test]
async fn the_page_does_it_once_and_says_how_it_went(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let asks = asks(&alm).await;
    let head = alm.sync("scope=studio").await.seq;
    let mut events = Events::open(&alm, head).await;
    let id = Uuid::now_v7();
    assert_eq!(asks.ask(id).await.status(), StatusCode::NO_CONTENT);
    let heard = events.next().await;
    assert_eq!(heard.name, "ask");
    let press = json!({ "do": "press", "name": "approve-all" });
    let job = asks.claimed["job"]["id"].clone();
    assert_eq!(
        heard.data,
        json!({ "id": id, "jobId": job, "page": "mac", "ask": press })
    );
    // Asked again it only goes on waiting, and a page that comes back hears it once more.
    assert_eq!(asks.ask(id).await.status(), StatusCode::NO_CONTENT);
    let mut back = Events::open(&alm, head).await;
    assert_eq!(back.next().await.data["id"], json!(id));

    assert_eq!(
        asks.answer(id, "mac").await,
        StatusCode::CONFLICT,
        "nobody took it"
    );
    assert_eq!(asks.take(id, "phone").await, StatusCode::CONFLICT);
    assert_eq!(asks.take(id, "mac").await, StatusCode::NO_CONTENT);
    assert_eq!(
        asks.take(id, "mac").await,
        StatusCode::CONFLICT,
        "only once"
    );
    assert_eq!(asks.answer(id, "phone").await, StatusCode::CONFLICT);
    assert_eq!(asks.answer(id, "mac").await, StatusCode::NO_CONTENT);
    assert_eq!(
        asks.answer(id, "mac").await,
        StatusCode::NO_CONTENT,
        "its answer got lost"
    );
    let answer: Value = ok(asks.ask(id).await).await;
    assert_eq!(
        answer,
        json!({ "answer": { "isDone": true, "says": "Approved." } })
    );
    let words: String = sqlx::query_scalar("select words from asks where id = $1")
        .bind(id)
        .fetch_one(&alm.pool)
        .await
        .unwrap();
    assert_eq!(words, "Go.");
}

#[sqlx::test]
async fn a_page_that_is_too_late_does_nothing(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let asks = asks(&alm).await;
    let (away, slow, stopped) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    asks.ask(away).await;
    asks.wait(away, 8.0).await;
    assert_eq!(asks.take(away, "mac").await, StatusCode::CONFLICT);
    asks.wait(away, 1.0).await;
    let nobody = (StatusCode::REQUEST_TIMEOUT, "nobody_there".to_owned());
    assert_eq!(code(asks.ask(away).await).await, nobody);

    asks.ask(slow).await;
    assert_eq!(asks.take(slow, "mac").await, StatusCode::NO_CONTENT);
    asks.wait(slow, 61.0).await;
    let unclear = (StatusCode::REQUEST_TIMEOUT, "unclear".to_owned());
    assert_eq!(code(asks.ask(slow).await).await, unclear);
    assert_eq!(asks.answer(slow, "mac").await, StatusCode::CONFLICT);

    asks.ask(stopped).await;
    let job = asks.claimed["job"]["id"].as_str().unwrap();
    ok::<Value>(
        alm.post(&format!("/api/jobs/{job}/cancel"), &json!({}))
            .await,
    )
    .await;
    assert_eq!(asks.take(stopped, "mac").await, StatusCode::CONFLICT);
    assert_eq!(asks.ask(stopped).await.status(), StatusCode::CONFLICT);
}

#[sqlx::test]
async fn no_agent_presses_for_owner(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let asks = asks(&alm).await;
    let id = Uuid::now_v7();
    asks.ask(id).await;
    for (what, body) in [
        ("take", json!({ "page": "mac" })),
        (
            "answer",
            json!({ "page": "mac", "answer": {}, "words": "Go." }),
        ),
    ] {
        let path = format!("/api/asks/{id}/{what}");
        let refused = alm.post_as("Splicey", &path, &body).await;
        assert_eq!(refused.status(), StatusCode::FORBIDDEN, "{what}");
    }
}
