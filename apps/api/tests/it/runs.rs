use alm_protocol::Entities;
use reqwest::StatusCode;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use crate::harness::{Alm, ok, refusal};
use crate::provider::claim;

fn job(id: Uuid, project: Uuid, run: Uuid) -> Value {
    json!({ "id": id, "type": "pitch", "projectId": project,
        "input": { "round": 1, "writers": [], "run": run } })
}

async fn later(alm: &Alm, claimed: &Value, until: &str) -> Value {
    let path = format!(
        "/api/worker/jobs/{}",
        claimed["job"]["id"].as_str().unwrap()
    );
    let wait = json!({ "lease": claimed["lease"], "status": "later", "until": until,
        "error": "Drawing waits until Saturday." });
    ok(alm.post(&path, &wait).await).await
}

#[sqlx::test]
async fn a_job_waits_until_there_is_room_and_goes_on_by_itself(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let project = alm.project().await;
    let id = Uuid::now_v7();
    ok::<Entities>(
        alm.post("/api/jobs", &job(id, project, Uuid::now_v7()))
            .await,
    )
    .await;
    let first = claim(&alm, "mini", &["pitch"]).await.unwrap();
    let waiting = later(&alm, &first, "2999-01-01T00:00:00Z").await;
    assert_eq!(waiting["data"]["status"], "queued");
    assert_eq!(waiting["data"]["attempt"], 0);
    assert_eq!(
        waiting["data"]["progress"]["message"],
        "Drawing waits until Saturday."
    );
    // The answer got lost, so it is told again.
    later(&alm, &first, "2999-01-01T00:00:00Z").await;
    assert!(claim(&alm, "mini", &["pitch"]).await.is_none());

    sqlx::query("update entities set data = jsonb_set(data, '{notBefore}', '\"2020-01-01T00:00:00Z\"') where id = $1")
        .bind(id)
        .execute(&alm.pool)
        .await
        .unwrap();
    let again = claim(&alm, "mini", &["pitch"]).await.unwrap();
    assert_eq!(again["job"]["id"], json!(id));
    assert!(again["job"]["data"].get("notBefore").is_none());
}

#[sqlx::test]
async fn a_stopped_run_starts_nothing_more_and_leaves_others_alone(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let project = alm.project().await;
    let (run, other) = (Uuid::now_v7(), Uuid::now_v7());
    let ids: Vec<Uuid> = (0..3).map(|_| Uuid::now_v7()).collect();
    for (id, run) in ids.iter().zip([run, run, other]) {
        ok::<Entities>(alm.post("/api/jobs", &job(*id, project, run)).await).await;
    }
    let running = claim(&alm, "mini", &["pitch"]).await.unwrap();
    let stop = format!("/api/runs/{run}/stop");
    let stopped: Entities = ok(alm.post(&stop, &json!({})).await).await;
    assert_eq!(stopped.entities.len(), 2);
    // Pressed twice.
    let again: Entities = ok(alm.post(&stop, &json!({})).await).await;
    assert!(again.entities.is_empty());

    // The worker that held one hears that it has gone, and can't bring in the next step.
    let path = format!("/api/worker/jobs/{}", ids[0]);
    let done = json!({ "lease": running["lease"], "status": "succeeded", "result": {} });
    assert_eq!(alm.post(&path, &done).await.status(), StatusCode::CONFLICT);
    let next = alm
        .post("/api/jobs", &job(Uuid::now_v7(), project, run))
        .await;
    assert_eq!(refusal(next).await.0, "run_stopped");
    let left = claim(&alm, "mini", &["pitch"]).await.unwrap();
    assert_eq!(left["job"]["id"], json!(ids[2]));
}

#[sqlx::test]
async fn a_draft_of_a_stopped_run_is_not_written_for_ever(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let project = alm.project().await;
    let run = Uuid::now_v7();
    ok::<Entities>(
        alm.post("/api/jobs", &job(Uuid::now_v7(), project, run))
            .await,
    )
    .await;
    let ids: Vec<Uuid> = (0..3).map(|_| Uuid::now_v7()).collect();
    let drafts = [(1, "writing"), (1, "ready"), (2, "writing")];
    let ops: Vec<Value> = ids
        .iter()
        .zip(drafts)
        .map(|(id, (round, status))| {
            json!({ "op": "create", "kind": "pitch", "id": id, "projectId": project, "data": {
                "round": round, "writer": { "vendor": "openai", "model": "gpt" }, "title": "",
                "premise": "", "lines": [], "why": "", "status": status } })
        })
        .collect();
    let change = json!({ "id": Uuid::now_v7(), "label": "Drafts", "ops": ops });
    ok::<Value>(alm.post("/api/changes", &change).await).await;

    let stop = format!("/api/runs/{run}/stop");
    let stopped: Entities = ok(alm.post(&stop, &json!({})).await).await;
    // The page has to know at once, or it still counts the draft as being written.
    assert!(stopped.entities.iter().any(|entity| entity.id == ids[0]));
    for (id, status) in ids.iter().zip(["failed", "ready", "writing"]) {
        let is: String = sqlx::query_scalar("select data ->> 'status' from entities where id = $1")
            .bind(id)
            .fetch_one(&alm.pool)
            .await
            .unwrap();
        assert_eq!(is, status);
    }
}
