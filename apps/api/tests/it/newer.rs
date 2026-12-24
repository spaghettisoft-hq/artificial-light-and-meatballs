//! What a rollback finds: a newer release wrote fields that this one doesn't know. They stay, and
//! nothing they are on stops working.

use alm_api::db::Id;
use alm_protocol::Entities;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::events::Events;
use crate::harness::{Alm, beat_data, create, delete, ok, patch, refusal};
use crate::mcp::Agent;

/// Adds a field the way a newer release would have, to everything there is and all of its past.
async fn as_if_newer(alm: &Alm) {
    for table in ["entities", "revisions"] {
        let sql =
            format!("update {table} set data = json_set(data, '$.grain', json_object('iso', 400))");
        let sql = sqlx::AssertSqlSafe(sql);
        sqlx::query(sql).execute(&alm.db.writer).await.unwrap();
    }
}

async fn all_have_it(alm: &Alm, scope: &str) {
    let all = alm.sync(scope).await.entities;
    assert!(!all.is_empty());
    for one in all {
        assert_eq!(one.data["grain"], json!({ "iso": 400 }), "{:?}", one.kind);
    }
}

#[sqlx::test]
async fn a_film_from_a_newer_release_can_be_worked_on() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let film = story.project;
    let shot = alm.shot(story).await;
    as_if_newer(&alm).await;
    let whole = format!("scope=project&project={film}");

    // Every kind of edit lands, and new things can join what is there.
    let edited = Uuid::now_v7();
    let ops = json!([
        patch(film, 1, json!({ "title": "The Door" })),
        patch(story.scene, 1, json!({ "action": "Rain." })),
        patch(story.beat, 1, json!({ "line": "Ten." })),
        patch(shot, 1, json!({ "camera": "Wide" })),
    ]);
    let change = json!({ "id": edited, "label": "Edit", "ops": ops });
    ok::<Entities>(alm.post("/api/changes", &change).await).await;
    all_have_it(&alm, &whole).await;
    let undone: Entities = ok(alm.revert(edited).await).await;
    assert_eq!(undone.entities.len(), 4);
    all_have_it(&alm, &whole).await;
    let gone = Uuid::now_v7();
    let change = json!({ "id": gone, "label": "Cut", "ops": [delete(story.beat, 3)] });
    ok::<Entities>(alm.post("/api/changes", &change).await).await;
    ok::<Entities>(alm.revert(gone).await).await;
    all_have_it(&alm, &whole).await;
    let line = create(
        "beat",
        Uuid::now_v7(),
        Some(film),
        beat_data(story.scene, "Eleven."),
    );
    alm.change(json!([line])).await;

    // An agent reads and edits it too.
    let agent = Agent::connect(&alm, "scout").await;
    agent.ok("read_project", json!({ "projectId": film })).await;
    let history = agent.ok("history", json!({ "id": story.beat })).await;
    assert!(history.contains("Edit by Director"), "{history}");

    // Sending it back is fine, and changing it isn't. Neither is a mistake.
    let same = json!({ "title": "B", "grain": { "iso": 400 } });
    alm.change(json!([patch(film, 3, same)])).await;
    let ops = json!([patch(film, 4, json!({ "grain": { "iso": 800 } }))]);
    let (code, why) = alm.refused(ops).await;
    assert_eq!(code, "newer_field");
    assert!(why.contains("`grain`"), "{why}");
    let ops = json!([patch(film, 4, json!({ "grian": 1 }))]);
    assert!(alm.refused(ops).await.1.contains("unknown field `grian`"));
}

#[sqlx::test]
async fn a_job_from_a_newer_release_runs_to_its_end() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let (job, take, shot) = (Uuid::now_v7(), Uuid::now_v7(), alm.shot(story).await);
    let recipe = json!({
        "provider": "codex", "model": "m", "prompt": "", "params": {}, "referenceAssetIds": []
    });
    let mut asked = json!({
        "id": job, "type": "draw", "projectId": story.project,
        "input": { "shotId": shot, "takeId": take, "recipe": recipe }
    });
    asked["input"]["recipe"]["seed"] = json!(7);
    let refused = refusal(alm.post("/api/jobs", &asked).await).await;
    assert!(refused.1.contains("unknown field `seed`"), "{refused:?}");
    asked["input"]["recipe"] = recipe;
    ok::<Entities>(alm.post("/api/jobs", &asked).await).await;
    as_if_newer(&alm).await;
    sqlx::query(
        "update entities set data = json_set(data, '$.input.recipe.seed', 7) where id = $1",
    )
    .bind(Id(job))
    .execute(&alm.db.writer)
    .await
    .unwrap();

    let ask = json!({ "worker": "mini", "types": ["draw"] });
    let claim: Value = ok(alm.post("/api/worker/claim", &ask).await).await;
    assert_eq!(claim["job"]["id"], json!(job));
    let report = json!({ "lease": claim["lease"], "status": "failed", "error": "No paper." });
    let path = format!("/api/worker/jobs/{job}");
    ok::<Value>(alm.post(&path, &report).await).await;
    assert_eq!(alm.data(take).await["status"], "failed");
    assert_eq!(alm.data(job).await["input"]["recipe"]["seed"], 7);
    all_have_it(&alm, &format!("scope=project&project={}", story.project)).await;
}

#[sqlx::test]
async fn a_kind_and_a_job_from_a_newer_release_stand_in_nobodys_way() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let (film, run) = (story.project, Uuid::now_v7());
    let pitch = json!({ "id": Uuid::now_v7(), "type": "pitch", "projectId": film,
        "input": { "round": 1, "writers": [], "run": run } });
    ok::<Entities>(alm.post("/api/jobs", &pitch).await).await;
    // A newer release made something of its own, together with an edit, and was working on a job.
    let (thing, job) = (Uuid::now_v7(), Uuid::now_v7());
    let made = Uuid::now_v7();
    let named = json!({ "name": "Zanzibar" });
    let doing =
        json!({ "type": "conjure", "status": "running", "attempt": 1, "input": { "run": run } });
    for (id, kind, project, data) in [
        (thing, "spell", None, &named),
        (job, "job", Some(film), &doing),
    ] {
        sqlx::query(
            "insert into entities
                 select $1, $2, $3, 1, max(seq), $4, false, max(at), author, null from changes",
        )
        .bind(Id(id))
        .bind(kind)
        .bind(project.map(Id))
        .bind(data)
        .execute(&alm.db.writer)
        .await
        .unwrap();
        sqlx::query(
            "insert into revisions (entity_id, rev, seq, data, deleted)
                 select id, rev, seq, data, deleted from entities where id = $1",
        )
        .bind(Id(id))
        .execute(&alm.db.writer)
        .await
        .unwrap();
    }
    sqlx::query("insert into job_leases values ($1, $2, 'mini', 0)")
        .bind(Id(job))
        .bind(Id(Uuid::now_v7()))
        .execute(&alm.db.writer)
        .await
        .unwrap();

    let edit = json!({ "id": made, "label": "Edit", "ops": [patch(film, 1, json!({ "title": "Zanzibar" }))] });
    ok::<Entities>(alm.post("/api/changes", &edit).await).await;
    let studio = alm.sync("scope=studio").await;
    assert!(studio.entities.iter().any(|one| one.id == film));
    assert!(studio.entities.iter().all(|one| one.id != thing));
    alm.sync(&format!("scope=project&project={film}")).await;
    let mut events = Events::open(&alm, 1).await;
    while events.change().await.seq < studio.seq {}
    let found: Value = ok(alm.get("/api/search?q=zanzibar").await).await;
    assert_eq!(found["results"].as_array().unwrap().len(), 1);
    let agent = Agent::connect(&alm, "scout").await;
    agent.ok("history", json!({ "id": film })).await;

    // A newer worker asks for types that nobody here knows, and gets what there is.
    let ask = json!({ "worker": "mini", "types": ["conjure", "pitch"] });
    let claim: Value = ok(alm.post("/api/worker/claim", &ask).await).await;
    assert_eq!(claim["job"]["data"]["type"], "pitch");
    let stopped: Entities = ok(alm.post(&format!("/api/runs/{run}/stop"), &json!({})).await).await;
    assert!(stopped.entities.iter().all(|one| one.id != job));
    assert_eq!(alm.data(job).await, doing, "it waits for the newer release");
    ok::<Entities>(alm.revert(made).await).await;
}
