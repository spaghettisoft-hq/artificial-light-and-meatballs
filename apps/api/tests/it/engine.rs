//! The ALM Engine works on this machine for nothing, and nothing gets out or costs money under its name.

use alm_api::db::Id;
use alm_protocol::Entities;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::harness::{Alm, ok, refusal};
use crate::jobs::wait_for;
use crate::provider::claim;

const GOOD: &str = include_str!("../../../../fixtures/engine/good.json");
const TYPES: [&str; 3] = ["previs", "postfx", "inspect"];

/// One whole input of each type.
fn whole(r#type: &str) -> Value {
    let good: Value = serde_json::from_str(GOOD).unwrap();
    let jobs = good["jobs"].as_array().unwrap();
    let job = jobs.iter().rev().find(|job| job["type"] == r#type);
    job.unwrap()["input"].clone()
}

fn job(r#type: &str, project: Uuid, input: &Value) -> Value {
    json!({ "id": Uuid::now_v7(), "type": r#type, "projectId": project, "input": input })
}

async fn count(alm: &Alm, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql)
        .fetch_one(&alm.db.reader)
        .await
        .unwrap()
}

async fn jobs(alm: &Alm) -> i64 {
    count(alm, "select count(*) from entities where kind = 'job'").await
}

#[sqlx::test]
async fn its_work_is_done_here_for_nothing_whatever_film_it_is_for() {
    let alm = Alm::start().await;
    for workspace in ["studio", "private"] {
        let project = alm.project_in(workspace).await;
        for r#type in TYPES {
            let asked = job(r#type, project, &whole(r#type));
            let made: Entities = ok(alm.post("/api/jobs", &asked).await).await;
            let id = made.entities[0].id;
            let claimed = claim(&alm, "mini", &[r#type]).await.expect(r#type);
            assert_eq!(claimed["job"]["id"], json!(id));
            // Nobody may be asked, except for the model here that the job names.
            let local = match r#type {
                "inspect" => json!({ "provider": "ollama" }),
                _ => json!({}),
            };
            assert_eq!(claimed["local"], local, "{type} in {workspace}");
            let done = json!({ "lease": claimed["lease"], "status": "succeeded", "result": {} });
            let path = format!("/api/worker/jobs/{id}");
            ok::<Value>(alm.post_as("mini", &path, &done).await).await;
            assert_eq!(wait_for(&alm, id, "succeeded").await.get("paid"), None);
        }
    }
}

#[sqlx::test]
async fn nothing_outside_and_nothing_paid_starts_as_its_work() {
    let alm = Alm::start().await;
    let films = [
        alm.project_in("studio").await,
        alm.project_in("private").await,
    ];
    let recipe = |provider: &str| json!({ "provider": provider, "model": "m", "prompt": "", "params": {}, "referenceAssetIds": [] });
    let sneaky = [
        json!({ "recipe": recipe("fal") }),
        json!({ "recipe": recipe("codex") }),
        json!({ "recipe": {} }),
        json!({ "provider": "higgsfield" }),
        json!({ "provider": "nobody" }),
        json!({ "provider": null }),
        json!({ "settings": { "writers": ["anthropic-api"], "editor": "openai-api" } }),
        json!({ "settings": {} }),
        json!({ "deeper": [{ "recipe": recipe("fal") }] }),
        json!({ "costCenticredits": 1 }),
        json!({ "costCenticredits": "0" }),
        json!({ "costCenticredits": null }),
        json!({ "deeper": [{ "costCenticredits": null }] }),
    ];
    for project in films {
        for r#type in TYPES {
            for more in &sneaky {
                let mut input = whole(r#type);
                let fields = input.as_object_mut().unwrap();
                fields.extend(more.as_object().unwrap().clone());
                let asked = job(r#type, project, &input);
                let by_him = refusal(alm.post("/api/jobs", &asked).await).await;
                let by_agent = refusal(alm.post_as("scout", "/api/jobs", &asked).await).await;
                assert_eq!(
                    by_him.0, "needs_approval",
                    "{type} with {more}: {}",
                    by_him.1
                );
                assert_eq!(by_agent.0, "needs_approval", "{type} with {more}");
            }
            // Settings that stay here are still no part of it, and neither is half an input.
            let local = json!({ "settings": { "writers": ["ollama"], "editor": "ollama" } });
            for input in [local, json!({})] {
                let asked = job(r#type, project, &input);
                let (code, why) = refusal(alm.post("/api/jobs", &asked).await).await;
                assert_eq!(code, "invalid_data", "{why}");
            }
        }
    }
    assert_eq!(jobs(&alm).await, 0, "nothing was queued");
    assert_eq!(count(&alm, "select count(*) from metered_charges").await, 0);
}

/// Such as one that a broken release let in. The worker never gets to see it.
#[sqlx::test]
async fn a_waiting_job_that_names_somebody_outside_never_goes_out() {
    let alm = Alm::start().await;
    // Where the settings of a private film would have been put right for any other job.
    for (workspace, names) in [
        ("studio", json!({ "recipe": { "provider": "fal" } })),
        ("studio", json!({ "costCenticredits": 40 })),
        ("private", json!({ "settings": { "editor": "openai-api" } })),
    ] {
        let project = alm.project_in(workspace).await;
        let asked = job("previs", project, &whole("previs"));
        let made: Entities = ok(alm.post("/api/jobs", &asked).await).await;
        let id = made.entities[0].id;
        sqlx::query(
            "update entities set data = json_set(data, '$.input', json_patch(data -> 'input', $2))
             where id = $1",
        )
        .bind(Id(id))
        .bind(names.to_string())
        .execute(&alm.db.writer)
        .await
        .unwrap();
        assert!(claim(&alm, "mini", &["previs"]).await.is_none(), "{names}");
        let failed = wait_for(&alm, id, "failed").await;
        let error = failed["error"].as_str().unwrap();
        assert!(error.starts_with("A previs job"), "{error}");
    }
}

/// Even if a corrupted row carries payment state, a local engine job is never handed out and its payment state stays intact.
#[sqlx::test]
async fn a_waiting_engine_job_with_payment_state_is_never_claimed() {
    let alm = Alm::start().await;
    let project = alm.project_in("studio").await;
    for state in ["reserved", "submitted"] {
        let asked = job("previs", project, &whole("previs"));
        let made: Entities = ok(alm.post("/api/jobs", &asked).await).await;
        let id = made.entities[0].id;
        let paid = json!({
            "approvalId": Uuid::now_v7(),
            "provider": "fal",
            "model": "reel",
            "quoteCenticredits": 40,
            "reservedCenticredits": 40,
            "state": state
        });
        sqlx::query("update entities set data = json_set(data, '$.paid', json($2)) where id = $1")
            .bind(Id(id))
            .bind(paid.to_string())
            .execute(&alm.db.writer)
            .await
            .unwrap();
        assert!(claim(&alm, "mini", &["previs"]).await.is_none(), "{state}");
        let stored: String = sqlx::query_scalar("select data from entities where id = $1")
            .bind(Id(id))
            .fetch_one(&alm.db.reader)
            .await
            .unwrap();
        let stored: Value = serde_json::from_str(&stored).unwrap();
        assert_eq!(stored["status"], json!("queued"), "{state}");
        assert_eq!(stored["paid"]["state"], json!(state), "{state}");
    }
}
