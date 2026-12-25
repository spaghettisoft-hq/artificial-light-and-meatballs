//! What providers that are paid by use may spend in a month.

use alm_api::clock::Clock;
use futures_util::future::join_all;
use reqwest::{Method, RequestBuilder, Response, StatusCode};
use serde_json::{Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

use crate::events::Events;
use crate::harness::{Alm, ok, refusal};
use crate::jobs::{expire, wait_for};

const RESERVE: &str = "/api/providers/openai/metered/reserve";
const SETTLE: &str = "/api/providers/openai/metered/settle";
const CAP: &str = "/api/providers/openai/cap";

fn at(text: &str) -> OffsetDateTime {
    OffsetDateTime::parse(text, &Rfc3339).unwrap()
}

async fn by_worker(alm: &Alm, path: &str, body: &Value) -> Response {
    let request = alm.as_agent(Method::POST, path).json(body);
    request.send().await.unwrap()
}

async fn reserve(alm: &Alm, id: Uuid, estimate: u64) -> Response {
    reserve_as(alm, (id, 1), estimate).await
}

/// By this try of its job.
async fn reserve_as(alm: &Alm, (id, attempt): (Uuid, u64), estimate: u64) -> Response {
    let body = json!({ "chargeId": id, "attempt": attempt, "estimateHundredths": estimate });
    by_worker(alm, RESERVE, &body).await
}

async fn settle(alm: &Alm, id: Uuid, how: Value) -> Response {
    settle_as(alm, (id, 1), how).await
}

async fn settle_as(alm: &Alm, (id, attempt): (Uuid, u64), how: Value) -> Response {
    let mut body = how;
    body["chargeId"] = json!(id);
    body["attempt"] = json!(attempt);
    by_worker(alm, SETTLE, &body).await
}

/// How far the metered changes are, which is how a backup knows that it is behind.
async fn progress(alm: &Alm) -> i64 {
    sqlx::query_scalar("select seq from metered_progress")
        .fetch_one(&alm.db.reader)
        .await
        .unwrap()
}

async fn stored(alm: &Alm, id: Uuid) -> (String, i64) {
    sqlx::query_as("select state, attempt from metered_charges where id = $1")
        .bind(id.to_string())
        .fetch_one(&alm.db.reader)
        .await
        .unwrap()
}

fn charged(hundredths: u64) -> Value {
    json!({ "outcome": "charged", "actualHundredths": hundredths })
}

async fn set_cap(alm: &Alm, cap: Value) -> Response {
    let request = alm.request(Method::PUT, CAP);
    let request = request.json(&json!({ "capHundredths": cap }));
    request.send().await.unwrap()
}

/// The code of a 409.
async fn not_now(response: Response) -> String {
    assert_eq!(response.status(), StatusCode::CONFLICT);
    let body: Value = response.json().await.unwrap();
    body["error"]["code"].as_str().unwrap().to_owned()
}

/// One provider's month: what is spent, set aside and left.
async fn month_of(alm: &Alm, provider: &str) -> (u64, u64, u64) {
    let all: Value = ok(alm.get("/api/providers/caps").await).await;
    let mut caps = all["caps"].as_array().unwrap().iter();
    let cap = caps.find(|cap| cap["provider"] == provider).unwrap();
    let field = |name: &str| cap[name].as_u64().unwrap();
    (
        field("spentHundredths"),
        field("reservedHundredths"),
        field("remainingHundredths"),
    )
}

async fn openai(alm: &Alm) -> (u64, u64, u64) {
    month_of(alm, "openai").await
}

#[sqlx::test]
async fn without_a_cap_nothing_is_called() {
    let alm = Alm::start_at(Clock::by_hand(at("2026-12-24T12:00:00Z")), |_| {}).await;
    let all: Value = ok(alm.get("/api/providers/caps").await).await;
    let named = |cap: &Value| cap["provider"].as_str().unwrap().to_owned();
    let caps = all["caps"].as_array().unwrap();
    let names: Vec<String> = caps.iter().map(named).collect();
    assert_eq!(
        names,
        ["openai", "anthropic", "gemini-api", "openrouter", "xai"]
    );
    assert_eq!(
        caps[0],
        json!({ "provider": "openai", "unit": "usd", "month": "2026-12", "capHundredths": null,
            "spentHundredths": 0, "reservedHundredths": 0, "remainingHundredths": 0 })
    );
    let refused = reserve(&alm, Uuid::now_v7(), 1).await;
    assert_eq!(not_now(refused).await, "needs_approval");
    ok::<Value>(set_cap(&alm, json!(0)).await).await;
    let refused = reserve(&alm, Uuid::now_v7(), 1).await;
    assert_eq!(not_now(refused).await, "needs_approval");
    // One for somebody else doesn't count.
    let other = alm.request(Method::PUT, "/api/providers/xai/cap");
    let other = other.json(&json!({ "capHundredths": 500 })).send().await;
    ok::<Value>(other.unwrap()).await;
    let refused = reserve(&alm, Uuid::now_v7(), 1).await;
    assert_eq!(not_now(refused).await, "needs_approval");
    // Taken back, it allows nothing any more.
    ok::<Value>(set_cap(&alm, json!(100)).await).await;
    ok::<Value>(reserve(&alm, Uuid::now_v7(), 10).await).await;
    ok::<Value>(set_cap(&alm, Value::Null).await).await;
    let refused = reserve(&alm, Uuid::now_v7(), 1).await;
    assert_eq!(not_now(refused).await, "needs_approval");
    assert_eq!(openai(&alm).await, (0, 10, 0));
}

#[sqlx::test]
async fn only_the_director_sets_a_cap_and_only_the_worker_spends_under_it() {
    let alm = Alm::start().await;
    alm.project().await;
    let mut page = Events::open(&alm, 0).await;
    page.change().await;
    let cap: Value = ok(set_cap(&alm, json!(1234)).await).await;
    assert_eq!(cap["remainingHundredths"], 1234);
    assert_eq!(page.next().await.name, "settings");

    let raise = json!({ "capHundredths": 9999 });
    let his = |path: &str| alm.request(Method::POST, path);
    let id = Uuid::now_v7();
    let one = json!({ "chargeId": id, "attempt": 1, "estimateHundredths": 1 });
    let end = json!({ "chargeId": id, "attempt": 1, "outcome": "notSent" });
    let refused: [RequestBuilder; 4] = [
        alm.as_agent(Method::PUT, CAP).json(&raise),
        alm.request(Method::PUT, CAP)
            .header("X-ALM-Agent", "Splicey")
            .json(&raise),
        his(RESERVE).json(&one),
        his(SETTLE).json(&end),
    ];
    for request in refused {
        let status = request.send().await.unwrap().status();
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    // Whoever doesn't say which try it is could be any, so nothing is set aside.
    for bad in [
        json!({ "chargeId": id, "estimateHundredths": 1 }),
        json!({ "chargeId": id, "attempt": 0, "estimateHundredths": 1 }),
        json!({ "chargeId": id, "attempt": -1, "estimateHundredths": 1 }),
    ] {
        let refused = by_worker(&alm, RESERVE, &bad).await;
        assert_eq!(refusal(refused).await.0, "invalid_data", "{bad}");
    }
    let bad = json!({ "chargeId": id, "outcome": "notSent" });
    let refused = by_worker(&alm, SETTLE, &bad).await;
    assert_eq!(refusal(refused).await.0, "invalid_data");
    assert_eq!(openai(&alm).await, (0, 0, 1234));
    let agents = alm.as_agent(Method::GET, "/api/providers/caps");
    assert_eq!(agents.send().await.unwrap().status(), StatusCode::OK);

    // Nobody else has one, and none is more than a mistake could be.
    for who in ["codex", "fal", "ollama", "nobody"] {
        let path = format!("/api/providers/{who}/cap");
        let refused = alm.request(Method::PUT, &path).json(&raise).send().await;
        assert_eq!(refusal(refused.unwrap()).await.0, "not_metered", "{who}");
        let path = format!("/api/providers/{who}/metered/reserve");
        let refused = by_worker(&alm, &path, &one).await;
        assert_eq!(refusal(refused).await.0, "not_metered", "{who}");
    }
    let most = 100_000_000;
    ok::<Value>(set_cap(&alm, json!(most)).await).await;
    for bad in [json!(most + 1), json!(-1), json!(1.5), json!("5")] {
        assert_eq!(refusal(set_cap(&alm, bad).await).await.0, "invalid_data");
    }
    for bad in [json!({}), json!({ "cap": 5 })] {
        let refused = alm.request(Method::PUT, CAP).json(&bad).send().await;
        assert_eq!(refusal(refused.unwrap()).await.0, "invalid_data");
    }
    assert_eq!(openai(&alm).await, (0, 0, most));
}

#[sqlx::test]
async fn twenty_at_once_never_pass_the_cap() {
    let alm = Alm::start().await;
    ok::<Value>(set_cap(&alm, json!(100)).await).await;
    let calls: Vec<Uuid> = (0..20).map(|_| Uuid::now_v7()).collect();
    let answers = join_all(calls.iter().map(|id| reserve(&alm, *id, 15))).await;
    let mut got = Vec::new();
    for (id, answer) in calls.iter().zip(answers) {
        if answer.status() == StatusCode::OK {
            got.push(*id);
        } else {
            assert_eq!(not_now(answer).await, "cap_reached");
        }
    }
    assert_eq!(got.len(), 6);
    assert_eq!(openai(&alm).await, (0, 90, 10));
    // To the last cent, and no further.
    let last = Uuid::now_v7();
    ok::<Value>(reserve(&alm, last, 10).await).await;
    assert_eq!(
        not_now(reserve(&alm, Uuid::now_v7(), 1).await).await,
        "cap_reached"
    );

    // Everybody settles at once, twice, and it counts once. What a call didn't use is free again.
    got.push(last);
    let all = got.iter().chain(&got);
    for answer in join_all(all.map(|id| settle(&alm, *id, charged(5)))).await {
        ok::<Value>(answer).await;
    }
    assert_eq!(openai(&alm).await, (35, 0, 65));
}

#[sqlx::test]
async fn a_call_counts_once_and_an_unclear_one_until_the_month_is_over() {
    let clock = Clock::by_hand(at("2026-12-31T23:59:00Z"));
    let alm = Alm::start_at(clock.clone(), |_| {}).await;
    ok::<Value>(set_cap(&alm, json!(100)).await).await;
    let [sent, lost, never] = [(); 3].map(|()| Uuid::now_v7());
    for id in [sent, lost, never] {
        let first: Value = ok(reserve(&alm, id, 20).await).await;
        assert_eq!(first["state"], "reserved");
        // The answer got lost.
        let again: Value = ok(reserve(&alm, id, 20).await).await;
        assert_eq!(again, first);
        let other = refusal(reserve(&alm, id, 21).await).await;
        assert_eq!(other.0, "id_reused");
    }
    assert_eq!(openai(&alm).await, (0, 60, 40));

    let ends = [
        (sent, charged(13)),
        (lost, json!({ "outcome": "unknown" })),
        (never, json!({ "outcome": "notSent" })),
    ];
    for (id, how) in &ends {
        let first: Value = ok(settle(&alm, *id, how.clone()).await).await;
        let again: Value = ok(settle(&alm, *id, how.clone()).await).await;
        assert_eq!(again, first);
        // None of them goes out again, and none becomes something else.
        let code = if *id == never {
            "already_settled"
        } else {
            "already_sent"
        };
        for attempt in [1, 2] {
            let refused = reserve_as(&alm, (*id, attempt), 20).await;
            assert_eq!(not_now(refused).await, code, "{how}, try {attempt}");
        }
        for (_, other) in ends.iter().filter(|(other, _)| other != id) {
            let refused = settle(&alm, *id, other.clone()).await;
            assert_eq!(not_now(refused).await, "already_settled", "{how} {other}");
        }
    }
    assert_eq!(openai(&alm).await, (13, 20, 67), "the unclear one stays");

    let nobodys = settle(&alm, Uuid::now_v7(), charged(1)).await;
    assert_eq!(nobodys.status(), StatusCode::NOT_FOUND);
    let body = json!({ "chargeId": sent, "attempt": 1, "outcome": "charged",
        "actualHundredths": 13 });
    let elsewhere = by_worker(&alm, "/api/providers/xai/metered/settle", &body).await;
    assert_eq!(elsewhere.status(), StatusCode::NOT_FOUND);
    for bad in [
        json!({ "outcome": "charged" }),
        json!({ "outcome": "notSent", "actualHundredths": 5 }),
        json!({ "outcome": "free" }),
    ] {
        assert_eq!(
            refusal(settle(&alm, sent, bad).await).await.0,
            "invalid_data"
        );
    }

    // A call belongs to the month it was allowed in, also when it ends in the next.
    let late = Uuid::now_v7();
    ok::<Value>(reserve(&alm, late, 60).await).await;
    clock.set(at("2027-01-01T00:00:00Z"));
    assert_eq!(openai(&alm).await, (0, 0, 100), "the cap goes on");
    let done: Value = ok(settle(&alm, late, charged(90)).await).await;
    assert_eq!(done["cap"]["month"], "2026-12");
    // It cost more than it was said to at most. That is written down as it is.
    assert_eq!(done["cap"]["spentHundredths"], 103);
    assert_eq!(done["cap"]["remainingHundredths"], 0);
    assert_eq!(openai(&alm).await, (0, 0, 100));
}

/// The first answer got lost, so the worker asks again. A yes from before the director changed their mind is none.
#[sqlx::test]
async fn asking_again_after_the_cap_was_taken_back_or_lowered_gets_a_no() {
    let alm = Alm::start().await;
    ok::<Value>(set_cap(&alm, json!(100)).await).await;
    let [first, second] = [(); 2].map(|()| Uuid::now_v7());
    for id in [first, second] {
        ok::<Value>(reserve(&alm, id, 30).await).await;
    }
    for (cap, code) in [
        (Value::Null, "needs_approval"),
        (json!(0), "needs_approval"),
        (json!(59), "cap_reached"),
    ] {
        ok::<Value>(set_cap(&alm, cap.clone()).await).await;
        for id in [first, second] {
            let refused = reserve(&alm, id, 30).await;
            assert_eq!(not_now(refused).await, code, "{cap}");
        }
        assert_eq!(openai(&alm).await, (0, 60, 0), "a no changes nothing");
    }
    // It fits to the last cent, because neither is counted twice.
    ok::<Value>(set_cap(&alm, json!(60)).await).await;
    let again: Value = ok(reserve(&alm, first, 30).await).await;
    assert_eq!(again["state"], "reserved");
    assert_eq!(openai(&alm).await, (0, 60, 0));

    // The worker that got the no never called, and says so. Then the other one fits again.
    ok::<Value>(set_cap(&alm, json!(30)).await).await;
    assert_eq!(not_now(reserve(&alm, first, 30).await).await, "cap_reached");
    let never = json!({ "outcome": "notSent" });
    ok::<Value>(settle(&alm, first, never).await).await;
    ok::<Value>(reserve(&alm, second, 30).await).await;
    assert_eq!(openai(&alm).await, (0, 30, 0));
}

/// The worker sends a question, and dies before anybody hears how it went. Its job is handed out again, and the next
/// one may not send it a second time.
#[sqlx::test]
async fn a_call_from_before_a_crash_is_never_sent_again() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    ok::<Value>(set_cap(&alm, json!(100)).await).await;
    let id = Uuid::now_v7();
    let job = json!({ "id": id, "type": "pitch", "projectId": project,
        "input": { "round": 1, "writers": [] } });
    ok::<Value>(alm.post("/api/jobs", &job).await).await;
    let claim = async || {
        let ask = json!({ "worker": "mini", "types": ["pitch"] });
        let claimed: Value = ok(alm.post_as("mini", "/api/worker/claim", &ask).await).await;
        assert_eq!(claimed["job"]["id"], json!(id));
        claimed["job"]["data"]["attempt"].as_u64().unwrap()
    };
    let call = Uuid::now_v7();
    let first = claim().await;
    ok::<Value>(reserve_as(&alm, (call, first), 30).await).await;
    let before = progress(&alm).await;

    expire(&alm).await;
    wait_for(&alm, id, "queued").await;
    let second = claim().await;
    assert_eq!((first, second), (1, 2));
    // It can't give back what the first one may have used, not even by mistake.
    let never = json!({ "outcome": "notSent" });
    let refused = settle_as(&alm, (call, second), never.clone()).await;
    assert_eq!(not_now(refused).await, "other_attempt");
    assert_eq!(stored(&alm, call).await, ("reserved".to_owned(), 1));
    assert_eq!(progress(&alm).await, before);

    // The film went on meanwhile, so the question is a longer one now. It is the same call all the same.
    let refused = reserve_as(&alm, (call, second), 45).await;
    assert_eq!(not_now(refused).await, "already_sent");
    assert_eq!(stored(&alm, call).await, ("unknown".to_owned(), 1));
    assert_eq!(progress(&alm).await, before + 1, "a backup is due");
    assert_eq!(openai(&alm).await, (0, 30, 70), "all of it stays set aside");

    // Nobody gets a yes from here on, whoever asks and however large the cap is.
    ok::<Value>(set_cap(&alm, json!(5000)).await).await;
    for attempt in [first, second, 3] {
        let refused = reserve_as(&alm, (call, attempt), 30).await;
        assert_eq!(not_now(refused).await, "already_sent", "try {attempt}");
    }
    assert_eq!(
        not_now(settle_as(&alm, (call, first), never).await).await,
        "already_settled"
    );
    assert_eq!(openai(&alm).await, (0, 30, 4970));
}

#[sqlx::test]
async fn dollars_say_that_they_are_dollars() {
    let alm = Alm::start().await;
    ok::<Value>(set_cap(&alm, json!(150)).await).await;
    let refused = reserve(&alm, Uuid::now_v7(), 151).await;
    let body: Value = refused.json().await.unwrap();
    let said = body["error"]["message"].as_str().unwrap();
    assert!(said.contains("$1.50") && said.contains("$1.51"), "{said}");
    assert!(!said.contains("credit"), "{said}");
}
