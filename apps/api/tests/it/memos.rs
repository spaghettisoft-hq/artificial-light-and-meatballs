use alm_api::clock::Clock;
use alm_api::db::Id;
use reqwest::{Method, Response, StatusCode};
use serde_json::{Value, json};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::harness::{Alm, ok, refusal};
use crate::mcp::Agent;
use crate::media::file;

async fn say(alm: &Alm, memo: Uuid, offset: usize, sound: &[u8]) -> Response {
    alm.request(Method::PATCH, &format!("/api/memos/{memo}"))
        .header("Upload-Offset", offset)
        .body(sound.to_vec())
        .send()
        .await
        .unwrap()
}

fn phrase(memo: Uuid, from: u64, to: u64) -> Value {
    json!({
        "id": Uuid::now_v7(), "type": "transcribe", "projectId": null,
        "input": { "memoId": memo, "from": from, "to": to }
    })
}

async fn listen(alm: &Alm, memo: Uuid, lease: Option<&Value>) -> Response {
    let request = alm.request(Method::GET, &format!("/api/memos/{memo}/sound"));
    let request = match lease {
        Some(lease) => request.header("X-ALM-Lease", lease.as_str().unwrap()),
        None => request,
    };
    request.send().await.unwrap()
}

async fn claim(alm: &Alm) -> Value {
    let request = json!({ "worker": "mini", "types": ["transcribe"] });
    ok(alm.post("/api/worker/claim", &request).await).await
}

#[sqlx::test]
async fn a_memo_grows_while_he_talks_and_carries_on_after_a_break() {
    let alm = Alm::start().await;
    let memo = Uuid::now_v7();
    let path = format!("/api/memos/{memo}");
    assert_eq!(alm.get(&path).await.status(), StatusCode::NOT_FOUND);

    let first: Value = ok(say(&alm, memo, 0, &[1; 4000]).await).await;
    assert_eq!(first, json!({ "offset": 4000 }));
    // The answer got lost, so the page sends it again and hears where to go on.
    let again = say(&alm, memo, 0, &[1; 4000]).await;
    assert_eq!(again.status(), StatusCode::CONFLICT);
    assert_eq!(again.json::<Value>().await.unwrap()["offset"], 4000);
    let more: Value = ok(say(&alm, memo, 4000, &[2; 1000]).await).await;
    assert_eq!(more, json!({ "offset": 5000 }));
    assert_eq!(
        ok::<Value>(alm.get(&path).await).await,
        json!({ "offset": 5000 })
    );
}

#[sqlx::test]
async fn a_phrase_is_written_down_once_all_of_it_is_here() {
    let alm = Alm::start().await;
    let memo = Uuid::now_v7();
    ok::<Value>(say(&alm, memo, 0, &vec![0; 64_000]).await).await;

    let early = alm.post("/api/jobs", &phrase(memo, 0, 32_001)).await;
    assert_eq!(refusal(early).await.0, "not_here_yet");
    let unknown = phrase(Uuid::now_v7(), 0, 10);
    let unknown = alm.post("/api/jobs", &unknown).await;
    assert_eq!(refusal(unknown).await.0, "not_here_yet");
    for (from, to) in [
        (10, 10),
        (20, 10),
        (0, 60 * 16_000 + 1),
        (u64::MAX - 9, u64::MAX),
    ] {
        let wrong = alm.post("/api/jobs", &phrase(memo, from, to)).await;
        assert_eq!(refusal(wrong).await.0, "invalid_data");
    }
    ok::<Value>(alm.post("/api/jobs", &phrase(memo, 0, 32_000)).await).await;
}

#[sqlx::test]
async fn only_the_worker_that_writes_it_down_hears_it_and_only_that_phrase() {
    let alm = Alm::start().await;
    let memo = Uuid::now_v7();
    let sound: Vec<u8> = (0..=255).cycle().take(2000).collect();
    ok::<Value>(say(&alm, memo, 0, &sound).await).await;
    assert_eq!(
        listen(&alm, memo, None).await.status(),
        StatusCode::FORBIDDEN
    );

    ok::<Value>(alm.post("/api/jobs", &phrase(memo, 100, 300)).await).await;
    let held = claim(&alm).await;
    let heard = listen(&alm, memo, Some(&held["lease"])).await;
    assert_eq!(heard.status(), StatusCode::OK);
    assert_eq!(heard.headers()["cache-control"], "no-store");
    assert_eq!(heard.bytes().await.unwrap(), sound[200..600]);
    let other = listen(&alm, Uuid::now_v7(), Some(&held["lease"])).await;
    assert_eq!(other.status(), StatusCode::FORBIDDEN);

    let job = held["job"]["id"].as_str().unwrap();
    let done =
        json!({ "lease": held["lease"], "status": "succeeded", "result": { "text": "Over." } });
    ok::<Value>(alm.post(&format!("/api/worker/jobs/{job}"), &done).await).await;
    let late = listen(&alm, memo, Some(&held["lease"])).await;
    assert_eq!(late.status(), StatusCode::FORBIDDEN);
}

/// A phrase that the worker has written down. Returns the memo and the job.
async fn said(alm: &Alm, words: &str) -> (Uuid, Value) {
    let memo = Uuid::now_v7();
    ok::<Value>(say(alm, memo, 0, &[7; 400]).await).await;
    let asked = phrase(memo, 0, 100);
    ok::<Value>(alm.post("/api/jobs", &asked).await).await;
    let held = claim(alm).await;
    let path = format!("/api/worker/jobs/{}", asked["id"].as_str().unwrap());
    let done =
        json!({ "lease": held["lease"], "status": "succeeded", "result": { "text": words } });
    ok::<Value>(alm.post_as("The worker", &path, &done).await).await;
    (memo, asked)
}

/// Everything over HTTP that answers with entities, changes or a memo, asked by an agent. A new
/// one belongs in this list.
#[sqlx::test]
async fn no_door_gives_an_agent_his_words() {
    const WORDS: &str = "The kettle is a spy";
    let alm = Alm::start().await;
    let project = alm.project().await;
    let (memo, asked) = said(&alm, WORDS).await;
    let job = asked["id"].as_str().unwrap();
    // The director has them, or this would prove nothing.
    let all = alm.get("/api/sync?scope=studio&since=1").await;
    assert!(all.text().await.unwrap().contains(WORDS));

    let agent = |method, path: &str| alm.request(method, path).header("X-ALM-Agent", "A helper");
    let mut doors = vec![
        ("sync", agent(Method::GET, "/api/sync?scope=studio")),
        (
            "a later sync",
            agent(Method::GET, "/api/sync?scope=studio&since=1"),
        ),
        (
            "a project",
            agent(
                Method::GET,
                &format!("/api/sync?scope=project&project={project}&since=1"),
            ),
        ),
        (
            "history",
            agent(Method::GET, &format!("/api/entities/{job}/history")),
        ),
        (
            "old history",
            agent(
                Method::GET,
                &format!("/api/entities/{job}/history?until=9999"),
            ),
        ),
        ("search", agent(Method::GET, "/api/search?q=kettle")),
        (
            "the same job",
            agent(Method::POST, "/api/jobs").json(&asked),
        ),
        (
            "the memo",
            agent(Method::GET, &format!("/api/memos/{memo}")),
        ),
        (
            "its sound",
            agent(Method::GET, &format!("/api/memos/{memo}/sound")),
        ),
        (
            "more sound",
            agent(Method::PATCH, &format!("/api/memos/{memo}")).header("Upload-Offset", 0),
        ),
    ];
    for op in [
        json!({ "op": "patch", "id": job, "baseRev": 1, "patch": { "status": "queued" } }),
        json!({ "op": "delete", "id": job, "baseRev": 1 }),
        json!({ "op": "create", "kind": "job", "id": job, "projectId": null, "data": {} }),
    ] {
        let change = json!({ "id": Uuid::now_v7(), "label": "Look", "ops": [op] });
        doors.push(("an edit", agent(Method::POST, "/api/changes").json(&change)));
    }
    // The worker is an agent too, so an agent may take back what it did.
    let changes: Vec<Id> = sqlx::query_scalar("select id from changes")
        .fetch_all(&alm.db.reader)
        .await
        .unwrap();
    let changes: Vec<Uuid> = changes.into_iter().map(Uuid::from).collect();
    for change in &changes {
        let undo = agent(Method::POST, &format!("/api/changes/{change}/revert"));
        doors.push(("undo", undo.json(&json!({ "id": Uuid::now_v7() }))));
    }
    for (door, request) in doors {
        let answer = request.send().await.unwrap().text().await.unwrap();
        for secret in [WORDS, &memo.to_string()] {
            assert!(!answer.contains(secret), "{door}: {answer}");
        }
    }

    let events = agent(Method::GET, "/api/events").header("Last-Event-ID", 0);
    let mut events = events.send().await.unwrap();
    let mut heard = String::new();
    while !heard.contains("Finished a job") {
        let chunk = events.chunk().await.unwrap().expect("the stream ended");
        heard.push_str(std::str::from_utf8(&chunk).unwrap());
    }
    assert!(!heard.contains(WORDS), "{heard}");
    assert!(!heard.contains(&memo.to_string()), "{heard}");

    let agent = Agent::connect(&alm, "A helper").await;
    let mut tools = vec![
        ("job_status", json!({ "jobId": job })),
        ("history", json!({ "id": job })),
    ];
    tools.extend(changes.iter().map(|id| ("undo", json!({ "changeId": id }))));
    for (tool, arguments) in tools {
        let answer = agent.any(tool, arguments).await;
        assert!(!answer.contains(WORDS), "{tool}: {answer}");
    }
    let still: Value = sqlx::query_scalar("select data from entities where id = $1")
        .bind(job)
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    assert_eq!(still["result"]["text"], WORDS);
}

#[sqlx::test]
async fn only_owner_talks_to_alm() {
    let alm = Alm::start().await;
    let memo = Uuid::now_v7();
    ok::<Value>(say(&alm, memo, 0, &[0; 400]).await).await;
    let path = format!("/api/memos/{memo}");
    let agent = |method| alm.request(method, &path).header("X-ALM-Agent", "A helper");
    let more = agent(Method::PATCH)
        .header("Upload-Offset", 400)
        .body("words");
    for request in [agent(Method::GET), more] {
        let refused = refusal(request.send().await.unwrap()).await;
        assert_eq!(refused.0, "owner_decides");
    }
    let ask = alm
        .post_as("A helper", "/api/jobs", &phrase(memo, 0, 100))
        .await;
    assert_eq!(refusal(ask).await.0, "owner_decides");
}

#[sqlx::test]
async fn what_he_said_is_gone_after_a_week() {
    let start = OffsetDateTime::UNIX_EPOCH + Duration::weeks(3000);
    let clock = Clock::by_hand(start);
    let alm = Alm::start_at(clock.clone(), |_| {}).await;
    let old = Uuid::now_v7();
    ok::<Value>(say(&alm, old, 0, &[0; 100]).await).await;
    let asked = phrase(old, 0, 50);
    let job: Value = ok(alm.post("/api/jobs", &asked).await).await;
    clock.set(start + Duration::days(6));
    ok::<Value>(say(&alm, Uuid::now_v7(), 0, &[0; 100]).await).await;
    ok::<Value>(alm.get(&format!("/api/memos/{old}")).await).await;
    clock.set(start + Duration::days(8));
    let new = Uuid::now_v7();
    ok::<Value>(say(&alm, new, 0, &[0; 100]).await).await;
    let gone = alm.get(&format!("/api/memos/{old}")).await;
    assert_eq!(gone.status(), StatusCode::NOT_FOUND);
    ok::<Value>(alm.get(&format!("/api/memos/{new}")).await).await;
    // The words outlive it. A page that asks again under the same id still gets the job.
    let again: Value = ok(alm.post("/api/jobs", &asked).await).await;
    assert_eq!(again["entities"], job["entities"]);
}

#[sqlx::test]
async fn a_memo_takes_its_room_on_the_disk_for_as_long_as_it_grows() {
    let alm = Alm::start_with(|config| config.media_cap_bytes = 1000).await;
    let memo = Uuid::now_v7();
    ok::<Value>(say(&alm, memo, 0, &[0; 600]).await).await;
    let more = say(&alm, memo, 600, &[0; 600]).await;
    assert_eq!(refusal(more).await.0, "storage_full");
    // Uploads count it too, and it goes on from where it was.
    let file = alm.post("/api/uploads", &file(&[1; 600])).await;
    assert_eq!(refusal(file).await.0, "storage_full");
    let rest: Value = ok(say(&alm, memo, 600, &[0; 400]).await).await;
    assert_eq!(rest, json!({ "offset": 1000 }));
}

#[sqlx::test]
async fn a_memo_is_counted_once_whatever_was_sent_twice_or_cut_off() {
    let alm = Alm::start_with(|config| config.media_cap_bytes = 1000).await;
    let memo = Uuid::now_v7();
    let early = say(&alm, memo, 100, &[0; 100]).await;
    assert_eq!(early.status(), StatusCode::NOT_FOUND);
    let bytes = async || -> i64 {
        let bytes = sqlx::query_scalar("select bytes from memos where id = $1");
        bytes
            .bind(Id(memo))
            .fetch_one(&alm.db.reader)
            .await
            .unwrap()
    };
    ok::<Value>(say(&alm, memo, 0, &[0; 600]).await).await;
    // Its answer got lost. There is no room for another 600, and none is needed.
    let again = say(&alm, memo, 0, &[0; 600]).await;
    assert_eq!(again.status(), StatusCode::CONFLICT);
    assert_eq!(bytes().await, 600);

    // The server stopped after the sound was on the disk and before it was counted.
    sqlx::query("update memos set bytes = 0")
        .execute(&alm.db.writer)
        .await
        .unwrap();
    let more = say(&alm, memo, 600, &[0; 500]).await;
    assert_eq!(refusal(more).await.0, "storage_full");
    ok::<Value>(say(&alm, memo, 600, &[0; 400]).await).await;
    assert_eq!(bytes().await, 1000);

    // Two parts at once: one lands, and the count is what is on the disk.
    let other = Uuid::now_v7();
    sqlx::query("update memos set bytes = 0")
        .execute(&alm.db.writer)
        .await
        .unwrap();
    ok::<Value>(say(&alm, other, 0, &[0; 100]).await).await;
    let both = tokio::join!(
        say(&alm, other, 100, &[0; 50]),
        say(&alm, other, 100, &[0; 70])
    );
    let landed = [both.0.status(), both.1.status()];
    assert!(landed.contains(&StatusCode::OK) && landed.contains(&StatusCode::CONFLICT));
    let whole: Value = ok(alm.get(&format!("/api/memos/{other}")).await).await;
    let counted: i64 = sqlx::query_scalar("select bytes from memos where id = $1")
        .bind(Id(other))
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    assert_eq!(whole["offset"], counted);
}

#[sqlx::test]
async fn a_memo_from_last_week_makes_room_for_a_new_one() {
    let alm = Alm::start_with(|config| config.media_cap_bytes = 1000).await;
    ok::<Value>(say(&alm, Uuid::now_v7(), 0, &[0; 900]).await).await;
    let full = say(&alm, Uuid::now_v7(), 0, &[0; 900]).await;
    assert_eq!(refusal(full).await.0, "storage_full");
    sqlx::query("update memos set started_at = started_at - 8 * 86400 * 1000000")
        .execute(&alm.db.writer)
        .await
        .unwrap();
    ok::<Value>(say(&alm, Uuid::now_v7(), 0, &[0; 900]).await).await;
}

/// A disk that fails, or a server that stops, between counting a part and writing it.
#[sqlx::test]
async fn a_part_is_counted_before_it_is_on_the_disk() {
    let alm = Alm::start().await;
    let memo = Uuid::now_v7();
    ok::<Value>(say(&alm, memo, 0, &[0; 100]).await).await;
    let bytes = async || -> i64 {
        let bytes = sqlx::query_scalar("select bytes from memos where id = $1");
        bytes
            .bind(Id(memo))
            .fetch_one(&alm.db.reader)
            .await
            .unwrap()
    };
    let path = alm.folder.path().join(format!("media/memos/{memo}"));
    let as_it_was = std::fs::metadata(&path).unwrap().permissions();
    let mut shut = as_it_was.clone();
    shut.set_readonly(true);
    std::fs::set_permissions(&path, shut).unwrap();
    let failed = say(&alm, memo, 100, &[0; 50]).await;
    assert_eq!(failed.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(bytes().await, 150);

    std::fs::set_permissions(&path, as_it_was).unwrap();
    ok::<Value>(say(&alm, memo, 100, &[0; 20]).await).await;
    assert_eq!(bytes().await, 120);
}
