use std::time::{Duration, Instant};

use alm_api::db::Id;
use reqwest::{Method, Response, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::harness::{Alm, ok, refusal};

async fn queue(alm: &Alm, r#type: &str, project: Option<Uuid>) -> (Uuid, Response) {
    let id = Uuid::now_v7();
    let job = json!({ "id": id, "type": r#type, "projectId": project, "input": {} });
    (id, alm.post("/api/jobs", &job).await)
}

async fn claim(alm: &Alm, r#type: &str) -> Value {
    ok(alm
        .post(
            "/api/worker/claim",
            &json!({ "worker": "mini", "types": [r#type] }),
        )
        .await)
    .await
}

async fn report(alm: &Alm, job: Uuid, body: Value) -> Response {
    alm.post(&format!("/api/worker/jobs/{job}"), &body).await
}

pub(crate) async fn expire(alm: &Alm) {
    sqlx::query("update job_leases set expires_at = 0")
        .execute(&alm.db.writer)
        .await
        .unwrap();
}

pub(crate) async fn wait_for(alm: &Alm, job: Uuid, status: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let data: Value = sqlx::query_scalar("select data from entities where id = $1")
            .bind(Id(job))
            .fetch_one(&alm.db.reader)
            .await
            .unwrap();
        if data["status"] == status {
            return data;
        }
        assert!(Instant::now() < deadline, "still {data}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[sqlx::test]
async fn a_claim_looks_once_however_short_its_wait() {
    let alm = Alm::start_with(|config| config.claim_wait = Duration::ZERO).await;
    let project = alm.project().await;
    for _ in 0..20 {
        let (job, _) = queue(&alm, "render", Some(project)).await;
        // Running out of time never gives a job away without saying so.
        assert_eq!(claim(&alm, "render").await["job"]["id"], json!(job));
    }
}

#[sqlx::test]
async fn a_waiting_worker_hears_about_a_job_at_once() {
    let wait = Duration::from_secs(60);
    let alm = Alm::start_with(|config| config.claim_wait = wait).await;
    let project = alm.project().await;
    let worker = async { (claim(&alm, "render").await, Instant::now()) };
    let client = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        // Not for this worker, so it keeps waiting.
        queue(&alm, "export", Some(project)).await;
        (queue(&alm, "render", Some(project)).await, Instant::now())
    };
    let ((claimed, heard), ((job, response), queued)) = tokio::join!(worker, client);
    ok::<Value>(response).await;
    assert_eq!(claimed["job"]["id"], json!(job));
    assert_eq!(claimed["job"]["data"]["attempt"], 1);
    // It was woken, and didn't only look again when its wait was over.
    assert!(heard.saturating_duration_since(queued) < wait / 2);
}

#[sqlx::test]
async fn a_waiting_worker_gets_a_job_that_was_put_off_once_its_time_has_come() {
    let wait = Duration::from_secs(60);
    let alm = Alm::start_with(|config| config.claim_wait = wait).await;
    let project = alm.project().await;
    let (job, _) = queue(&alm, "render", Some(project)).await;
    sqlx::query(
        "update entities set data = json_set(data, '$.notBefore',
             strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 second')) where id = $1",
    )
    .bind(Id(job))
    .execute(&alm.db.writer)
    .await
    .unwrap();
    let asked = Instant::now();
    assert_eq!(claim(&alm, "render").await["job"]["id"], json!(job));
    // Neither before its time nor only when the worker asks again.
    assert!(asked.elapsed() > Duration::from_millis(500) && asked.elapsed() < wait / 2);
}

#[sqlx::test]
async fn a_job_runs_reports_and_finishes_once() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let (job, _) = queue(&alm, "render", Some(project)).await;
    let again = json!({ "id": job, "type": "render", "projectId": project, "input": {} });
    ok::<Value>(alm.post("/api/jobs", &again).await).await;
    let lease = claim(&alm, "render").await["lease"].clone();

    let progress = json!({ "lease": lease, "status": "running", "progress": { "fraction": 0.5 } });
    let running: Value = ok(report(&alm, job, progress).await).await;
    assert_eq!(running["data"]["progress"], json!({ "fraction": 0.5 }));
    // A bare renewal is not news.
    let renewed: Value =
        ok(report(&alm, job, json!({ "lease": lease, "status": "running" })).await).await;
    assert_eq!(renewed["rev"], running["rev"]);

    let done = json!({ "lease": lease, "status": "succeeded", "result": { "assetId": "x" } });
    for _ in 0..2 {
        let finished: Value = ok(report(&alm, job, done.clone()).await).await;
        assert_eq!(finished["data"]["result"], json!({ "assetId": "x" }));
        assert_eq!(finished["rev"], 4);
    }
    let late = report(&alm, job, json!({ "lease": lease, "status": "failed" })).await;
    assert_eq!(late.status(), StatusCode::CONFLICT);
}

#[sqlx::test]
async fn a_lost_worker_gives_its_job_back_three_times() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let (job, _) = queue(&alm, "render", Some(project)).await;
    for attempt in 1..=3 {
        let claimed = claim(&alm, "render").await;
        assert_eq!(claimed["job"]["data"]["attempt"], attempt);
        expire(&alm).await;
        wait_for(&alm, job, if attempt < 3 { "queued" } else { "failed" }).await;
        // The first worker wakes up too late.
        let late = json!({ "lease": claimed["lease"], "status": "succeeded" });
        assert_eq!(report(&alm, job, late).await.status(), StatusCode::CONFLICT);
    }
    let failed = wait_for(&alm, job, "failed").await;
    assert_eq!(
        failed["error"],
        "The worker stopped partway, three times in a row."
    );
}

#[sqlx::test]
async fn two_workers_never_share_a_job() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let (first, _) = queue(&alm, "render", Some(project)).await;
    let (second, _) = queue(&alm, "render", Some(project)).await;
    let (a, b) = tokio::join!(claim(&alm, "render"), claim(&alm, "render"));
    let mut claimed = [a["job"]["id"].clone(), b["job"]["id"].clone()];
    claimed.sort_by_key(ToString::to_string);
    assert_eq!(claimed, [json!(first), json!(second)]);
}

#[sqlx::test]
async fn paid_work_is_refused() {
    let alm = Alm::start().await;
    let ours = alm.project().await;
    assert_eq!(
        refusal(queue(&alm, "generate", Some(ours)).await.1).await.0,
        "needs_approval"
    );
    let (job, _) = queue(&alm, "render", Some(ours)).await;
    let patch =
        json!([{ "op": "patch", "id": job, "baseRev": 1, "patch": { "status": "succeeded" } }]);
    assert_eq!(alm.refused(patch).await.0, "read_only");
}

#[sqlx::test]
async fn a_reused_job_id_never_swallows_a_different_job() {
    let alm = Alm::start().await;
    let (project, other) = (alm.project().await, alm.project().await);
    let id = Uuid::now_v7();
    let send = async |r#type: &str, project: Uuid, preset: Value| {
        let input = json!({ "preset": preset });
        let job = json!({ "id": id, "type": r#type, "projectId": project, "input": input });
        alm.post("/api/jobs", &job).await
    };
    ok::<Value>(send("render", project, json!(1.5)).await).await;
    ok::<Value>(send("render", project, json!(1.5)).await).await;
    for different in [
        send("render", project, json!("web")).await,
        send("export", project, json!(1.5)).await,
        send("render", other, json!(1.5)).await,
    ] {
        assert_eq!(refusal(different).await.0, "id_reused");
    }
}

#[sqlx::test]
async fn a_film_gets_two_more_scenes_or_none() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let ask = async |id: Uuid, input: Value| {
        let job = json!({ "id": id, "type": "write", "projectId": project, "input": input });
        alm.post("/api/jobs", &job).await
    };
    for add in [json!(1), json!(3), json!("2"), Value::Null] {
        let input = json!({ "from": "film", "add": add, "writer": "anthropic" });
        let asked = ask(Uuid::now_v7(), input).await;
        assert_eq!(refusal(asked).await.0, "invalid_data", "{add}");
    }
    // Two windows that ask at once ask for one job, whatever ALM put in it since.
    let id = Uuid::now_v7();
    let film = |writer: Value| json!({ "from": "film", "add": 2, "writer": writer, "run": Uuid::now_v7() });
    let input = film(json!("anthropic"));
    for _ in 0..2 {
        ok::<Value>(ask(id, input.clone()).await).await;
    }
    let jobs: i64 = sqlx::query_scalar("select count(*) from entities where kind = 'job'")
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    assert_eq!(jobs, 1);
    // Nobody is named, ALM doesn't know them, or they don't write.
    for writer in [Value::Null, json!("nobody"), json!("higgsfield")] {
        let asked = ask(Uuid::now_v7(), film(writer.clone())).await;
        assert_eq!(refusal(asked).await.0, "invalid_data", "{writer}");
    }
    // Another window chose somebody else, and this one's press comes in late.
    let request = alm.request(Method::PATCH, "/api/settings");
    let request = request.json(&json!({ "editor": "google" }));
    ok::<Value>(request.send().await.unwrap()).await;
    let late = ask(Uuid::now_v7(), film(json!("anthropic"))).await;
    assert_eq!(refusal(late).await.0, "other_writer");
    // One that ALM has already is the same job, whoever writes by now.
    ok::<Value>(ask(id, input).await).await;
    ok::<Value>(ask(Uuid::now_v7(), film(json!("google"))).await).await;
}

#[sqlx::test]
async fn a_voice_can_be_heard_before_it_is_picked() {
    let alm = Alm::start().await;
    let voice = json!({ "engine": "scratch", "voiceId": "af_heart", "speed": 1 });
    let project = alm.story().await;
    let ours = Some(project.project);
    let ask = async |project: Option<Uuid>, text: Value| {
        let input = json!({ "text": text, "voice": voice });
        let job =
            json!({ "id": Uuid::now_v7(), "type": "voice", "projectId": project, "input": input });
        alm.post("/api/jobs", &job).await
    };
    for (project, most) in [(None, 300), (ours, 2000)] {
        ok::<Value>(ask(project, json!("Hello from the kitchen.")).await).await;
        ok::<Value>(ask(project, json!("é".repeat(most))).await).await;
        for bad in [json!("x".repeat(most + 1)), json!("  "), json!(7)] {
            assert_eq!(refusal(ask(project, bad).await).await.0, "invalid_data");
        }
    }
    // A line of a script has no limit here.
    let input = json!({ "beatId": project.beat, "text": "x".repeat(2001), "voice": voice });
    let job = json!({
        "id": Uuid::now_v7(), "type": "voice", "projectId": project.project, "input": input
    });
    ok::<Value>(alm.post("/api/jobs", &job).await).await;
}

/// They are on this machine and cost nothing, and still they only write.
#[sqlx::test]
async fn somebody_local_who_can_not_speak_gets_no_voice_job() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    for (engine, code) in [
        ("ollama", "invalid_data"),
        ("lmstudio", "invalid_data"),
        ("elevenlabs", "needs_approval"),
        ("nobody", "needs_approval"),
    ] {
        let voice = json!({ "engine": engine, "voiceId": "a", "speed": 1 });
        for beat in [Value::Null, json!(story.beat)] {
            let mut input = json!({ "text": "It is ten p.m.", "voice": voice });
            if !beat.is_null() {
                input["beatId"] = beat;
            }
            let job = json!({
                "id": Uuid::now_v7(), "type": "voice", "projectId": story.project, "input": input
            });
            let (refused, why) = refusal(alm.post("/api/jobs", &job).await).await;
            assert_eq!(refused, code, "{engine}: {why}");
            assert!(
                code != "invalid_data" || why.contains("can't speak"),
                "{why}"
            );
        }
    }
}

/// The film finds a voice by its words among these jobs, so they have to stay.
#[sqlx::test]
async fn a_projects_finished_voices_stay_in_its_sync() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let voice = json!({ "engine": "scratch", "voiceId": "af_heart", "speed": 1 });
    let input = json!({ "text": "It is ten p.m.", "voice": voice });
    let id = Uuid::now_v7();
    let job = json!({ "id": id, "type": "voice", "projectId": project, "input": input });
    ok::<Value>(alm.post("/api/jobs", &job).await).await;
    let lease = claim(&alm, "voice").await["lease"].clone();
    let result = json!({ "assetId": Uuid::now_v7() });
    let done = json!({ "lease": lease, "status": "succeeded", "result": result });
    ok::<Value>(report(&alm, id, done).await).await;
    sqlx::query("update entities set updated_at = 0 where id = $1")
        .bind(Id(id))
        .execute(&alm.db.writer)
        .await
        .unwrap();
    // The server's own housekeeping runs every second.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let kept = alm.read(project, id).await.unwrap();
    assert_eq!(kept.data["status"], "succeeded");
    assert_eq!(
        (&kept.data["input"], &kept.data["result"]),
        (&input, &result)
    );
    let studio = alm.sync("scope=studio").await;
    assert!(studio.entities.iter().all(|entity| entity.id != id));
}
