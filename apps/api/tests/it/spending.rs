use std::time::{Duration, Instant};

use alm_api::clock::Clock;
use alm_api::db::Id;
use alm_api::grant::Grant;
use futures_util::future::join_all;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::harness::{Alm, Story, character_data, config_in, create, delete, ok, patch, refusal};
use crate::media::{file, upload};
use crate::provider::{Dies, Mood, Provider, claim, report, work};

fn recipe(prompt: &str) -> Value {
    json!({
        "provider": "fake", "model": "reel", "prompt": prompt, "params": {},
        "referenceAssetIds": []
    })
}

pub(crate) fn item(shot: Uuid, prompt: &str) -> Value {
    json!({ "shotId": shot, "recipe": recipe(prompt) })
}

/// A finished quote for these takes, all at one price.
pub(crate) async fn quote(alm: &Alm, project: Uuid, items: &[Value], price: u64) -> Uuid {
    let id = Uuid::now_v7();
    let request = json!({ "id": id, "projectId": project, "items": items });
    ok::<Value>(alm.post("/api/quotes", &request).await).await;
    let claimed = claim(alm, "mini", &["quote"]).await.unwrap();
    assert_eq!(claimed["job"]["id"], json!(id));
    let result = json!({ "centicredits": vec![price; items.len()] });
    let done = json!({ "lease": claimed["lease"], "status": "succeeded", "result": result });
    ok::<Value>(alm.post(&format!("/api/worker/jobs/{id}"), &done).await).await;
    id
}

pub(crate) async fn ask(alm: &Alm, quote: Uuid, cap: u64) -> Uuid {
    let id = Uuid::now_v7();
    let request = json!({
        "id": id, "quoteId": quote, "capCenticredits": cap, "reason": "The Window needs a face"
    });
    ok::<Value>(alm.post_as("scout", "/api/approvals", &request).await).await;
    id
}

pub(crate) async fn decide(alm: &Alm, approval: Uuid, cap: u64) -> Value {
    let body = json!({ "decision": "approved", "capCenticredits": cap });
    ok(alm
        .post(&format!("/api/approvals/{approval}/decide"), &body)
        .await)
    .await
}

/// An approval the director gave for this many identical takes at 4 credits each.
async fn approved(alm: &Alm, takes: usize, cap: u64) -> (Story, Uuid, Uuid) {
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let quote = quote(alm, story.project, &vec![item(shot, "Turn"); takes], 400).await;
    let approval = ask(alm, quote, cap).await;
    decide(alm, approval, cap).await;
    (story, shot, approval)
}

async fn expire_leases(alm: &Alm) {
    sqlx::query("update job_leases set expires_at = 0")
        .execute(&alm.db.writer)
        .await
        .unwrap();
}

async fn wait_until(alm: &Alm, id: Uuid, pointer: &str, value: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let data = alm.data(id).await;
        if data.pointer(pointer) == Some(&json!(value)) {
            return data;
        }
        assert!(Instant::now() < deadline, "still {data}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

pub(crate) async fn jobs(alm: &Alm, approval: Uuid) -> Vec<(Uuid, Value)> {
    let jobs: Vec<(Id, Value)> = sqlx::query_as(
        "select id, data from entities
         where kind = 'job' and data ->> '$.paid.approvalId' = $1 order by id",
    )
    .bind(Id(approval))
    .fetch_all(&alm.db.reader)
    .await
    .unwrap();
    jobs.into_iter().map(|(Id(id), data)| (id, data)).collect()
}

async fn takes(alm: &Alm, shot: Uuid) -> Vec<Value> {
    sqlx::query_scalar(
        "select data from entities where kind = 'take' and data ->> 'shotId' = $1
         order by data ->> 'number'",
    )
    .bind(Id(shot))
    .fetch_all(&alm.db.reader)
    .await
    .unwrap()
}

#[sqlx::test]
async fn owner_approves_once_and_takes_land_in_place() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let items = [item(shot, "Turn"), item(shot, "Turn slowly")];
    let quote = quote(&alm, story.project, &items, 400).await;
    let approval = ask(&alm, quote, 1000).await;
    let provider = Provider::default();

    // Nothing runs and no take exists until he says yes.
    assert!(work(&alm, &provider, Dies::Never).await.is_none());
    assert!(takes(&alm, shot).await.is_empty());
    let decided = decide(&alm, approval, 900).await;
    decide(&alm, approval, 900).await;
    assert_eq!(takes(&alm, shot).await.len(), 2);
    assert!(decided["entities"].as_array().unwrap().len() >= 5);
    // The same yes has somebody see it through, once.
    let follows: Vec<Value> = sqlx::query_scalar(
        "select data -> 'input' from entities where data ->> 'type' = 'produce'",
    )
    .fetch_all(&alm.db.reader)
    .await
    .unwrap();
    assert_eq!(
        follows,
        [json!({ "approvalId": approval, "quoteId": quote })]
    );
    assert_eq!(alm.data(approval).await["reservedCenticredits"], 400);

    // One at a time.
    let first = claim(&alm, "mini", &["generate"]).await.unwrap();
    assert!(claim(&alm, "other", &["generate"]).await.is_none());
    let error = json!({ "type": "unsent", "error": "No disk space." });
    ok::<Value>(report(&alm, &first, error).await).await;
    assert!(work(&alm, &provider, Dies::Never).await.is_some());
    assert!(work(&alm, &provider, Dies::Never).await.is_none());

    let money = alm.data(approval).await;
    assert_eq!(
        (&money["reservedCenticredits"], &money["spentCenticredits"]),
        (&json!(0), &json!(400))
    );
    let takes = takes(&alm, shot).await;
    assert_eq!(takes[0]["status"], "failed");
    assert_eq!(takes[0]["reason"], "No disk space.");
    assert_eq!(takes[1]["status"], "ready");
    assert!(takes[1]["assetId"].is_string());
    assert_eq!(takes[1]["number"], 2);
}

#[sqlx::test]
async fn a_new_recipe_shares_the_cap_and_a_new_shot_needs_a_new_yes() {
    let alm = Alm::start().await;
    let (story, shot, approval) = approved(&alm, 1, 1000).await;
    let path = format!("/api/approvals/{approval}/jobs");
    let again = quote(&alm, story.project, &[item(shot, "Slower")], 500).await;
    for _ in 0..2 {
        ok::<Value>(alm.post(&path, &json!({ "quoteId": again })).await).await;
    }
    assert_eq!(jobs(&alm, approval).await.len(), 2);

    let third = quote(&alm, story.project, &[item(shot, "Slowest")], 200).await;
    let refused = alm.post(&path, &json!({ "quoteId": third })).await;
    assert_eq!(refusal(refused).await.0, "over_cap");
    let other = alm.shot(story).await;
    let wider = quote(&alm, story.project, &[item(other, "Turn")], 50).await;
    let refused = alm.post(&path, &json!({ "quoteId": wider })).await;
    assert_eq!(refusal(refused).await.0, "needs_approval");
    // A quote starts its takes once, even through another approval.
    let twice = json!({
        "id": Uuid::now_v7(), "quoteId": again, "capCenticredits": 900, "reason": "Again"
    });
    let refused = alm.post("/api/approvals", &twice).await;
    assert_eq!(refusal(refused).await.0, "quote_used");
}

#[sqlx::test]
async fn only_owner_decides() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let quote = quote(&alm, story.project, &[item(shot, "Turn")], 400).await;
    let approval = ask(&alm, quote, 400).await;
    let decision =
        json!({ "decision": "approved", "capCenticredits": 400, "words": "Yes, send them." });
    let decide = format!("/api/approvals/{approval}/decide");
    for path in [
        decide.clone(),
        format!("/api/jobs/{approval}/settle"),
        "/api/providers/fake/resume".to_owned(),
    ] {
        // An agent of the director's own page, one with a name, and one that keeps quiet about it.
        for request in [
            alm.request(Method::POST, &path)
                .header("X-ALM-Agent", "scout"),
            alm.as_agent(Method::POST, &path)
                .header("X-ALM-Agent", "scout"),
            alm.as_agent(Method::POST, &path),
        ] {
            let refused = request.json(&decision).send().await.unwrap();
            assert_eq!(refused.status(), StatusCode::FORBIDDEN, "{path}");
        }
    }
    assert_eq!(alm.data(approval).await["status"], "requested");
    let decided = alm.post(&decide, &decision).await;
    assert_eq!(decided.status(), StatusCode::OK);
    assert_eq!(alm.data(approval).await["words"], "Yes, send them.");
    // Nor through the way everything else is edited, and not by undoing.
    let raise = json!([patch(approval, 2, json!({ "capCenticredits": 90_000 }))]);
    assert_eq!(alm.refused(raise).await.0, "read_only");
    let Id(change) = sqlx::query_scalar("select id from changes order by seq desc limit 1")
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    assert_eq!(refusal(alm.revert(change).await).await.0, "read_only");
}

#[sqlx::test]
async fn a_lost_reply_leaves_one_unclear_take_that_keeps_its_credits() {
    let alm = Alm::start().await;
    let (_, shot, approval) = approved(&alm, 2, 800).await;
    let provider = Provider::with(&[Mood::LoseReply]);
    let lost = work(&alm, &provider, Dies::Never).await.unwrap();
    // The second take is of the same shot, so it waits.
    assert!(work(&alm, &provider, Dies::Never).await.is_none());
    assert_eq!(provider.submissions(), 1);

    let unclear = alm.data(lost).await;
    assert_eq!(unclear["paid"]["state"], "unknown");
    let money = alm.data(approval).await;
    assert_eq!(money["reservedCenticredits"], 400);
    assert_eq!(money["spentCenticredits"], 0);
    // It shows on Home until he settles it, and the take says nothing it can't know.
    let studio = alm.sync("scope=studio").await;
    assert!(studio.entities.iter().any(|entity| entity.id == lost));
    assert_eq!(takes(&alm, shot).await[0]["status"], "waiting");

    let settle = format!("/api/jobs/{lost}/settle");
    let body = json!({ "chargedCenticredits": 400 });
    let refused = alm.post_as("scout", &settle, &body).await;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    ok::<Value>(alm.post(&settle, &body).await).await;
    work(&alm, &provider, Dies::Never).await.unwrap();
    let money = alm.data(approval).await;
    assert_eq!(money["status"], "spent");
    assert_eq!(money["spentCenticredits"], 800);
    assert_eq!(takes(&alm, shot).await[0]["status"], "failed");
}

#[sqlx::test]
async fn an_overcharge_stops_the_provider_everywhere_until_owner_looks() {
    let alm = Alm::start().await;
    let (_, _, first) = approved(&alm, 2, 1000).await;
    let (_, _, second) = approved(&alm, 1, 1000).await;
    let provider = Provider::with(&[Mood::Charge(450)]);
    let ours = jobs(&alm, first).await[0].0;
    let over = work(&alm, &provider, Dies::Never).await.unwrap();
    assert_eq!(over, ours);
    assert_eq!(alm.data(over).await["paid"]["stoppedProvider"], true);
    assert_eq!(alm.data(first).await["spentCenticredits"], 450);

    assert!(work(&alm, &provider, Dies::Never).await.is_none());
    let resume = "/api/providers/fake/resume";
    ok::<Value>(alm.post(resume, &json!({})).await).await;
    for _ in 0..2 {
        assert!(work(&alm, &provider, Dies::Never).await.is_some());
    }
    assert_eq!(alm.data(first).await["spentCenticredits"], 850);
    assert_eq!(alm.data(second).await["spentCenticredits"], 400);
}

#[sqlx::test]
async fn refunds_and_refusals_are_normal_endings() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shots = [
        alm.shot(story).await,
        alm.shot(story).await,
        alm.shot(story).await,
    ];
    // Each of a shot of its own, because a filter's no is about all takes of one.
    let items = shots.map(|shot| item(shot, "Turn"));
    let quote = quote(&alm, story.project, &items, 400).await;
    let approval = ask(&alm, quote, 1200).await;
    decide(&alm, approval, 1200).await;
    let provider = Provider::with(&[Mood::RefuseContent, Mood::Refund, Mood::Charge(350)]);
    for _ in 0..3 {
        assert!(work(&alm, &provider, Dies::Never).await.is_some());
    }
    let states: Vec<Value> = jobs(&alm, approval)
        .await
        .into_iter()
        .map(|(_, job)| job["paid"]["state"].clone())
        .collect();
    assert_eq!(states, ["failed", "refunded", "succeeded"]);
    let money = alm.data(approval).await;
    assert_eq!(money["spentCenticredits"], 350);
    assert_eq!(money["reservedCenticredits"], 0);
    assert_eq!(
        takes(&alm, shots[0]).await[0]["reason"],
        "The provider won't make this one."
    );
}

#[sqlx::test]
async fn a_filters_no_to_one_take_of_a_shot_ends_the_others_before_they_go() {
    let alm = Alm::start().await;
    for mood in [Mood::RefuseContent, Mood::TurnDown] {
        let (_, shot, approval) = approved(&alm, 3, 1200).await;
        let provider = Provider::with(&[mood]);
        work(&alm, &provider, Dies::Never).await.unwrap();
        let sent = provider.submissions();
        assert!(work(&alm, &provider, Dies::Never).await.is_none());
        assert_eq!(provider.submissions(), sent, "nothing more went out");
        let jobs = jobs(&alm, approval).await;
        let ends = jobs.iter().map(|(_, job)| job["status"].clone());
        assert_eq!(
            ends.collect::<Vec<_>>(),
            ["failed", "cancelled", "cancelled"]
        );
        for (_, job) in &jobs[1..] {
            assert_eq!(job["paid"]["chargedCenticredits"], 0);
            assert_eq!(job["paid"].get("moderation"), None);
        }
        let takes = takes(&alm, shot).await;
        assert!(takes.iter().all(|take| take["status"] == "failed"));
        let why = takes[1]["reason"].as_str().unwrap();
        assert!(why.contains("needs a new yes"), "{why}");
        assert_eq!(alm.data(approval).await["reservedCenticredits"], 0);
    }
}

#[sqlx::test]
async fn a_take_that_waited_under_another_yes_never_goes_out_after_a_filters_no() {
    let alm = Alm::start().await;
    alm.server.stop().await;
    let folder = alm.folder;
    let line = "--credits|20|--provider|fake|--note|By chat|--expires|2999-01-01";
    let args: Vec<String> = line.split('|').map(str::to_owned).collect();
    let grant = Grant::from_args(&args).unwrap();
    grant.run(config_in(folder.path())).await.unwrap();
    let alm = Alm::start_in(folder, Clock::default(), |_| {}).await;
    let studio = alm.sync("scope=studio").await;
    let mut all = studio.entities.iter();
    let standing = all.find(|one| one.data.get("standing") == Some(&json!(true)));
    let standing = standing.unwrap().id;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let first = quote(&alm, story.project, &[item(shot, "Turn")], 400).await;
    let approval = ask(&alm, first, 400).await;
    decide(&alm, approval, 400).await;
    // It is in line already, behind the first one, on a yes that is older than the no.
    let second = quote(&alm, story.project, &[item(shot, "Turn")], 400).await;
    let path = format!("/api/approvals/{standing}/jobs");
    ok::<Value>(
        alm.post_as("scout", &path, &json!({ "quoteId": second }))
            .await,
    )
    .await;

    let provider = Provider::with(&[Mood::TurnDown]);
    work(&alm, &provider, Dies::Never).await.unwrap();
    assert_eq!(provider.submissions(), 1);
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    let answer = report(&alm, &claimed, json!({ "type": "submitting" })).await;
    assert_eq!(refusal(answer).await.0, "turned_down");
    // The worker says that it never sent it, as after any no.
    let never = json!({ "type": "unsent", "error": "No." });
    ok::<Value>(report(&alm, &claimed, never).await).await;
    let (_, waited) = jobs(&alm, standing).await.remove(0);
    assert_eq!(waited["status"], "cancelled");
    assert_eq!(waited["paid"]["chargedCenticredits"], 0);
    let money = alm.data(standing).await;
    assert_eq!(money["reservedCenticredits"], 0);
    assert_eq!(money["spentCenticredits"], 0);
    assert!(work(&alm, &provider, Dies::Never).await.is_none());
    assert_eq!(provider.submissions(), 1);

    // A yes from after it is for something the director has seen.
    let third = quote(&alm, story.project, &[item(shot, "Turn back")], 400).await;
    let approval = ask(&alm, third, 400).await;
    decide(&alm, approval, 400).await;
    assert!(work(&alm, &provider, Dies::Never).await.is_some());
    assert_eq!(provider.submissions(), 2);
}

#[sqlx::test]
async fn a_worker_killed_at_any_step_never_pays_twice() {
    let alm = Alm::start().await;
    for (dies, then, sent) in [
        (Dies::BeforeAsking, "reserved", 0),
        (Dies::AfterAsking, "unknown", 0),
        (Dies::AfterSending, "unknown", 1),
        (Dies::AfterItsId, "submitted", 1),
        (Dies::AfterUploading, "submitted", 1),
    ] {
        let (_, _, approval) = approved(&alm, 1, 400).await;
        let provider = Provider::default();
        let job = work(&alm, &provider, dies).await.unwrap();
        expire_leases(&alm).await;
        let status = if then == "unknown" {
            "failed"
        } else {
            "queued"
        };
        let data = wait_until(&alm, job, "/status", status).await;
        assert_eq!(data["paid"]["state"], then, "{dies:?}");
        assert_eq!(provider.submissions(), sent);
        assert_eq!(alm.data(approval).await["reservedCenticredits"], 400);

        let next = work(&alm, &provider, Dies::Never).await;
        assert_eq!(next.is_some(), then != "unknown", "{dies:?}");
        assert!(provider.submissions() <= 1);
        if next.is_some() {
            assert_eq!(alm.data(job).await["paid"]["state"], "succeeded");
        }
    }
}

#[sqlx::test]
async fn an_approval_that_runs_out_stops_what_was_not_sent() {
    let alm = Alm::start().await;
    let (_, shot, approval) = approved(&alm, 3, 1200).await;
    let provider = Provider::default();
    let sent = work(&alm, &provider, Dies::AfterItsId).await.unwrap();
    sqlx::query(
        "update entities set data = json_set(data, '$.expiresAt', '2020-01-01T00:00:00Z')
         where id = $1",
    )
    .bind(Id(approval))
    .execute(&alm.db.writer)
    .await
    .unwrap();
    wait_until(&alm, approval, "/status", "expired").await;
    let statuses: Vec<Value> = jobs(&alm, approval)
        .await
        .into_iter()
        .map(|(_, job)| job["status"].clone())
        .collect();
    assert_eq!(statuses, ["running", "cancelled", "cancelled"]);
    // The one the provider has still arrives and is paid for.
    expire_leases(&alm).await;
    wait_until(&alm, sent, "/status", "queued").await;
    assert_eq!(work(&alm, &provider, Dies::Never).await, Some(sent));
    assert_eq!(alm.data(approval).await["spentCenticredits"], 400);
    assert_eq!(takes(&alm, shot).await[1]["status"], "failed");
}

#[sqlx::test]
async fn the_rules_are_checked_again_right_before_sending() {
    let alm = Alm::start().await;
    let (story, shot, approval) = approved(&alm, 2, 800).await;
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    let gail = Uuid::now_v7();
    alm.change(json!([
        create(
            "character",
            gail,
            Some(story.project),
            character_data("Gail", "blocked")
        ),
        patch(shot, 1, json!({ "characterIds": [gail] })),
    ]))
    .await;
    let refused = report(&alm, &claimed, json!({ "type": "submitting" })).await;
    assert_eq!(refusal(refused).await.0, "likeness_blocked");
    // The one behind it never reaches a worker.
    assert!(claim(&alm, "mini", &["generate"]).await.is_none());
    for (_, job) in jobs(&alm, approval).await {
        assert_eq!(job["paid"]["state"], "failed");
        assert!(job["error"].as_str().unwrap().contains("Gail"));
    }
    assert_eq!(alm.data(approval).await["reservedCenticredits"], 0);
}

#[sqlx::test]
async fn a_grant_is_a_budget_agents_can_use_and_nobody_can_widen() {
    let alm = Alm::start().await;
    alm.server.stop().await;
    let folder = alm.folder;
    let config = config_in(folder.path());
    let args = |credits: &str| {
        let line = format!(
            "--credits|{credits}|--provider|fake|--note|The director, by chat|--expires|2999-01-01"
        );
        line.split('|').map(str::to_owned).collect::<Vec<_>>()
    };
    let grant = Grant::from_args(&args("7")).unwrap();
    grant.clone().run(config.clone()).await.unwrap();
    // Running it twice by accident does not double the budget.
    assert!(grant.run(config).await.is_err());

    let alm = Alm::start_in(folder, Clock::default(), |_| {}).await;
    let studio = alm.sync("scope=studio").await;
    let budget = studio
        .entities
        .iter()
        .find(|entity| entity.data.get("standing") == Some(&json!(true)))
        .unwrap();
    assert_eq!(budget.data["reason"], "The director, by chat");
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let path = format!("/api/approvals/{}/jobs", budget.id);
    let small = quote(&alm, story.project, &[item(shot, "Turn")], 600).await;
    let body = json!({ "quoteId": small });
    ok::<Value>(alm.post_as("scout", &path, &body).await).await;
    work(&alm, &Provider::default(), Dies::Never).await.unwrap();
    assert_eq!(alm.data(budget.id).await["spentCenticredits"], 600);
    let big = quote(&alm, story.project, &[item(shot, "Turn")], 200).await;
    let refused = alm
        .post_as("scout", &path, &json!({ "quoteId": big }))
        .await;
    assert_eq!(refusal(refused).await.0, "over_cap");
}

#[sqlx::test]
async fn a_paid_job_has_one_way_to_end() {
    let alm = Alm::start().await;
    approved(&alm, 1, 400).await;
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    let job = claimed["job"]["id"].as_str().unwrap();
    let path = format!("/api/worker/jobs/{job}");
    let lease = &claimed["lease"];
    for status in ["succeeded", "failed"] {
        let refused = alm
            .post(&path, &json!({ "lease": lease, "status": status }))
            .await;
        assert_eq!(refusal(refused).await.0, "paid_job");
    }
    let progress = json!({ "lease": lease, "status": "running", "progress": { "fraction": 0.1 } });
    ok::<Value>(alm.post(&path, &progress).await).await;
    // Permission to send is given once, whoever asks.
    let submitting = json!({ "type": "submitting" });
    ok::<Value>(report(&alm, &claimed, submitting.clone()).await).await;
    let again = report(&alm, &claimed, submitting).await;
    assert_eq!(refusal(again).await.0, "already_submitted");
    let no_file = json!({
        "type": "settled", "outcome": "succeeded", "chargedCenticredits": 400,
        "result": { "assetId": Uuid::now_v7() }
    });
    assert_eq!(
        refusal(report(&alm, &claimed, no_file).await).await.0,
        "invalid_data"
    );
    let stranger = json!({ "job": claimed["job"], "lease": Uuid::now_v7() });
    let late = report(&alm, &stranger, json!({ "type": "unclear", "error": "?" })).await;
    assert_eq!(late.status(), StatusCode::CONFLICT);
}

/// Two workers that die at random and a provider in every mood, against the real server.
#[sqlx::test]
async fn two_careless_workers_never_pay_twice_or_pass_the_cap() {
    const CAP: u64 = 4000;
    let alm = Alm::start().await;
    let (_, _, approval) = approved(&alm, 10, CAP).await;
    let moods = [
        Mood::Charge(300),
        Mood::LoseReply,
        Mood::Charge(400),
        Mood::Refund,
        Mood::RefuseContent,
        Mood::Charge(100),
    ];
    let provider = Provider::with(&moods);
    let worker = async |deaths: &[Dies]| {
        for dies in deaths.iter().cycle().take(14) {
            work(&alm, &provider, *dies).await;
            let money = alm.data(approval).await;
            let held = money["reservedCenticredits"].as_u64().unwrap();
            let spent = money["spentCenticredits"].as_u64().unwrap();
            assert!(held + spent <= CAP);
            if *dies != Dies::Never {
                expire_leases(&alm).await;
                tokio::time::sleep(Duration::from_millis(1100)).await;
            }
        }
    };
    tokio::join!(
        worker(&[Dies::Never, Dies::AfterItsId, Dies::BeforeAsking]),
        worker(&[Dies::AfterUploading, Dies::Never, Dies::AfterSending]),
    );
    let mut sent = provider.submissions.lock().unwrap().clone();
    let all = sent.len();
    sent.sort_unstable();
    sent.dedup();
    assert_eq!(sent.len(), all, "a job was sent twice");
    let jobs = jobs(&alm, approval).await;
    assert_eq!(jobs.len(), 10);
    let total = |field: &str| -> u64 {
        let amounts = jobs.iter().map(|(_, job)| job["paid"][field].as_u64());
        amounts.map(Option::unwrap_or_default).sum()
    };
    let money = alm.data(approval).await;
    assert_eq!(money["spentCenticredits"], total("chargedCenticredits"));
    assert_eq!(money["reservedCenticredits"], total("reservedCenticredits"));
}

#[sqlx::test]
async fn amounts_have_a_sane_limit() {
    const MOST: u64 = 100_000_000;
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let id = Uuid::now_v7();
    let items = [item(shot, "Turn"), item(shot, "Turn")];
    let request = json!({ "id": id, "projectId": story.project, "items": items });
    ok::<Value>(alm.post("/api/quotes", &request).await).await;
    let claimed = claim(&alm, "mini", &["quote"]).await.unwrap();
    for prices in [[u64::MAX, 100], [MOST + 1, 0]] {
        let result = json!({ "centicredits": prices });
        let done = json!({ "lease": claimed["lease"], "status": "succeeded", "result": result });
        let refused = alm.post(&format!("/api/worker/jobs/{id}"), &done).await;
        assert_eq!(refusal(refused).await.0, "invalid_data");
    }
    let done = json!({ "lease": claimed["lease"], "status": "succeeded",
        "result": { "centicredits": [400, 400] } });
    ok::<Value>(alm.post(&format!("/api/worker/jobs/{id}"), &done).await).await;
    let much = json!({ "id": Uuid::now_v7(), "quoteId": id, "reason": "x",
        "capCenticredits": MOST + 1 });
    let refused = alm.post("/api/approvals", &much).await;
    assert_eq!(refusal(refused).await.0, "invalid_data");
    let approval = ask(&alm, id, 1000).await;
    let path = format!("/api/approvals/{approval}/decide");
    let body = json!({ "decision": "approved", "capCenticredits": MOST + 1 });
    assert_eq!(
        refusal(alm.post(&path, &body).await).await.0,
        "invalid_data"
    );
    decide(&alm, approval, MOST).await;
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    ok::<Value>(report(&alm, &claimed, json!({ "type": "submitting" })).await).await;
    let huge = json!({ "type": "settled", "outcome": "failed", "chargedCenticredits": MOST + 1 });
    let refused = report(&alm, &claimed, huge).await;
    assert_eq!(refusal(refused).await.0, "invalid_data");
}

#[sqlx::test]
async fn letting_a_provider_go_on_wakes_a_waiting_worker() {
    let wait = Duration::from_secs(60);
    let alm = Alm::start_with(|config| config.claim_wait = wait).await;
    approved(&alm, 1, 1000).await;
    approved(&alm, 1, 1000).await;
    work(&alm, &Provider::with(&[Mood::Charge(500)]), Dies::Never)
        .await
        .unwrap();
    let body = json!({ "worker": "mini", "types": ["generate"] });
    let worker = async {
        let claimed = alm.post("/api/worker/claim", &body).await;
        (claimed.status(), Instant::now())
    };
    let owner = async {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let done: Value = ok(alm.post("/api/providers/fake/resume", &json!({})).await).await;
        (done, Instant::now())
    };
    let ((status, woke), (done, resumed)) = tokio::join!(worker, owner);
    assert_eq!(status, StatusCode::OK);
    // It was woken, and didn't only look again when its wait was over.
    assert!(woke.saturating_duration_since(resumed) < wait / 2);
    // Only the job that overcharged is different. The next one had its credits set aside when that
    // one was taken, and couldn't leave.
    let changed = done["entities"].as_array().unwrap();
    assert_eq!(changed.len(), 1);
    assert!(changed[0]["data"]["paid"]["stoppedProvider"].is_null());
}

#[sqlx::test]
async fn an_approval_id_means_one_request() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let quote = quote(&alm, story.project, &[item(shot, "Turn")], 400).await;
    let first = json!({
        "id": Uuid::now_v7(), "quoteId": quote, "capCenticredits": 400, "reason": "A face"
    });
    ok::<Value>(alm.post("/api/approvals", &first).await).await;
    let id: Uuid = serde_json::from_value(first["id"].clone()).unwrap();
    // The director raising the cap doesn't make the same request a different one.
    decide(&alm, id, 900).await;
    ok::<Value>(alm.post("/api/approvals", &first).await).await;
    for (field, value) in [
        ("capCenticredits", json!(999_900)),
        ("reason", json!("Another")),
        ("id", json!(story.scene)),
    ] {
        let mut other = first.clone();
        other[field] = value;
        let refused = alm.post("/api/approvals", &other).await;
        assert_eq!(refusal(refused).await.0, "id_reused", "{field}");
    }
}

#[sqlx::test]
async fn more_takes_wait_for_the_first_yes() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let first = quote(&alm, story.project, &[item(shot, "Turn")], 400).await;
    let approval = ask(&alm, first, 1000).await;
    let second = quote(&alm, story.project, &[item(shot, "Slower")], 400).await;
    let path = format!("/api/approvals/{approval}/jobs");
    let refused = alm.post(&path, &json!({ "quoteId": second })).await;
    assert_eq!(refusal(refused).await.0, "needs_approval");
}

#[sqlx::test]
async fn a_failed_quote_says_so() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let id = Uuid::now_v7();
    let items = [item(shot, "Turn")];
    let request = json!({ "id": id, "projectId": story.project, "items": items });
    ok::<Value>(alm.post("/api/quotes", &request).await).await;
    let claimed = claim(&alm, "mini", &["quote"]).await.unwrap();
    let body = json!({ "lease": claimed["lease"], "status": "failed", "error": "No such model." });
    ok::<Value>(alm.post(&format!("/api/worker/jobs/{id}"), &body).await).await;
    let ask = json!({
        "id": Uuid::now_v7(), "quoteId": id, "capCenticredits": 400, "reason": "A face"
    });
    let (code, message) = refusal(alm.post("/api/approvals", &ask).await).await;
    assert_eq!(code, "quote_failed");
    assert!(message.contains("No such model."), "{message}");
}

fn say(beat: Uuid, words: &str) -> Value {
    json!({ "beatId": beat, "recipe": recipe(words) })
}

/// A voice the director paid for, claimed by a worker, with what it reports when it is done.
async fn voiced(alm: &Alm, story: Story) -> (Uuid, Value) {
    let line = alm.data(story.beat).await["line"]
        .as_str()
        .unwrap()
        .to_owned();
    let quote = quote(alm, story.project, &[say(story.beat, &line)], 50).await;
    let approval = ask(alm, quote, 50).await;
    let asked = alm.data(approval).await;
    assert_eq!(asked["beatIds"], json!([story.beat]));
    assert_eq!(asked["shotIds"], json!([]));
    decide(alm, approval, 50).await;
    let claimed = claim(alm, "mini", &["generate"]).await.unwrap();
    let input = &claimed["job"]["data"]["input"];
    assert_eq!(input["beatId"], json!(story.beat));
    assert_eq!(input["line"], json!(line));
    assert!(input.get("takeId").is_none());
    ok::<Value>(report(alm, &claimed, json!({ "type": "submitting" })).await).await;
    (approval, claimed)
}

/// Settles it, twice in case the answer got lost, and returns the sound's id and the job's result.
async fn arrive(alm: &Alm, claimed: &Value) -> (Value, Value) {
    let job = claimed["job"]["id"].as_str().unwrap();
    let mut sound = file(job.as_bytes());
    sound["origin"] = json!("generated");
    let stored = upload(alm, &sound, job.as_bytes()).await;
    let step = json!({
        "type": "settled", "outcome": "succeeded", "chargedCenticredits": 50,
        "result": { "assetId": stored["assetId"] }
    });
    let first: Value = ok(report(alm, claimed, step.clone()).await).await;
    let again: Value = ok(report(alm, claimed, step).await).await;
    assert_eq!(first, again);
    (stored["assetId"].clone(), first["data"]["result"].clone())
}

#[sqlx::test]
async fn a_paid_voice_lands_on_its_line() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let (approval, claimed) = voiced(&alm, story).await;
    let elsewhere = alm.project().await;
    let mut foreign = file(b"somebody else's");
    foreign["projectId"] = json!(elsewhere);
    let foreign = upload(&alm, &foreign, b"somebody else's").await;
    let step = json!({
        "type": "settled", "outcome": "succeeded", "chargedCenticredits": 50,
        "result": { "assetId": foreign["assetId"] }
    });
    let refused = report(&alm, &claimed, step).await;
    assert_eq!(refusal(refused).await.0, "invalid_data");
    // What else happens to the line doesn't matter.
    alm.change(json!([patch(story.beat, 1, json!({ "gapFrames": 12 }))]))
        .await;
    let (sound, result) = arrive(&alm, &claimed).await;
    assert_eq!(result, json!({ "assetId": sound }));
    let beat = alm.read(story.project, story.beat).await.unwrap();
    assert_eq!(beat.data["voiceAssetId"], sound);
    assert_eq!((beat.rev, &beat.data["gapFrames"]), (3, &json!(12)));
    assert_eq!(alm.data(approval).await["spentCenticredits"], 50);
    // Placing it is a step of its own, so the director can take that back and keep the money straight.
    let Id(change) = sqlx::query_scalar("select id from changes order by seq desc limit 1")
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    ok::<Value>(alm.revert(change).await).await;
    assert!(alm.data(story.beat).await.get("voiceAssetId").is_none());
    assert_eq!(alm.data(approval).await["spentCenticredits"], 50);
}

#[sqlx::test]
async fn a_paid_voice_never_replaces_one_chosen_since() {
    const NEWER: &str = "A newer voice is already there.";
    let alm = Alm::start().await;
    let chosen = upload(&alm, &file(b"his pick"), b"his pick").await["assetId"].clone();
    let mut scratch = file(b"scratch");
    scratch["origin"] = json!("scratch");
    let scratch = upload(&alm, &scratch, b"scratch").await["assetId"].clone();

    // The director picked another one while it was made.
    let story = alm.story().await;
    let (_, claimed) = voiced(&alm, story).await;
    let pick = json!([patch(story.beat, 1, json!({ "voiceAssetId": chosen }))]);
    alm.change(pick).await;
    let (sound, result) = arrive(&alm, &claimed).await;
    assert_eq!(result, json!({ "assetId": sound, "skipped": NEWER }));
    assert_eq!(alm.data(story.beat).await["voiceAssetId"], chosen);
    // One asked for after that may replace it, because he had heard it.
    let (_, claimed) = voiced(&alm, story).await;
    let (sound, _) = arrive(&alm, &claimed).await;
    assert_eq!(alm.data(story.beat).await["voiceAssetId"], sound);

    // A scratch voice only holds the place.
    let story = alm.story().await;
    let (_, claimed) = voiced(&alm, story).await;
    let stand_in = json!([patch(story.beat, 1, json!({ "voiceAssetId": scratch }))]);
    alm.change(stand_in).await;
    let (sound, _) = arrive(&alm, &claimed).await;
    assert_eq!(alm.data(story.beat).await["voiceAssetId"], sound);
}

#[sqlx::test]
async fn settling_an_old_voice_never_replaces_a_newer_one() {
    let alm = Alm::start().await;
    let chosen = upload(&alm, &file(b"his pick"), b"his pick").await["assetId"].clone();
    let story = alm.story().await;
    let (_, claimed) = voiced(&alm, story).await;
    let early = upload(&alm, &file(b"early"), b"early").await["assetId"].clone();
    let unclear = json!({ "type": "unclear", "error": "No charge in its records.",
        "result": { "assetId": early } });
    ok::<Value>(report(&alm, &claimed, unclear).await).await;
    let pick = json!([patch(story.beat, 1, json!({ "voiceAssetId": chosen }))]);
    alm.change(pick).await;
    let path = format!(
        "/api/jobs/{}/settle",
        claimed["job"]["id"].as_str().unwrap()
    );
    ok::<Value>(alm.post(&path, &json!({ "chargedCenticredits": 50 })).await).await;
    assert_eq!(alm.data(story.beat).await["voiceAssetId"], chosen);

    // In the usual order the second replaces the first.
    let story = alm.story().await;
    let words = [say(story.beat, "It’s ten p.m.")];
    let mut sounds = Vec::new();
    let (first, second) = (
        quote(&alm, story.project, &words, 50).await,
        quote(&alm, story.project, &words, 50).await,
    );
    for quote in [first, second] {
        let approval = ask(&alm, quote, 50).await;
        decide(&alm, approval, 50).await;
        let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
        ok::<Value>(report(&alm, &claimed, json!({ "type": "submitting" })).await).await;
        sounds.push(arrive(&alm, &claimed).await.0);
    }
    assert_eq!(alm.data(story.beat).await["voiceAssetId"], sounds[1]);
}

#[sqlx::test]
async fn a_paid_voice_never_goes_on_other_words() {
    let alm = Alm::start().await;
    for (change, why) in [
        (json!({ "line": "It’s eleven." }), "The line changed first."),
        (json!({ "speaker": "Percy" }), "The line changed first."),
        (Value::Null, "The line is gone."),
    ] {
        let story = alm.story().await;
        let (approval, claimed) = voiced(&alm, story).await;
        let op = if change.is_null() {
            delete(story.beat, 1)
        } else {
            patch(story.beat, 1, change)
        };
        alm.change(json!([op])).await;
        let before = alm.data(story.beat).await;
        let (sound, result) = arrive(&alm, &claimed).await;
        assert_eq!(result, json!({ "assetId": sound, "skipped": why }));
        assert_eq!(alm.data(story.beat).await, before);
        assert_eq!(alm.data(approval).await["spentCenticredits"], 50);
    }
    // An approved scene doesn't change, whatever was paid for it.
    let story = alm.story().await;
    let (_, claimed) = voiced(&alm, story).await;
    let approve = json!([patch(story.scene, 1, json!({ "status": "approved" }))]);
    alm.change(approve).await;
    let (sound, result) = arrive(&alm, &claimed).await;
    let why = "The scene is approved, so its line stays as it is.";
    assert_eq!(result, json!({ "assetId": sound, "skipped": why }));
    assert!(alm.data(story.beat).await.get("voiceAssetId").is_none());
}

#[sqlx::test]
async fn words_changed_since_the_quote_count_too() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let words = [say(story.beat, "It’s ten p.m.")];
    let quote = quote(&alm, story.project, &words, 50).await;
    // Before the director says yes, or anybody even asks him.
    alm.change(json!([patch(story.beat, 1, json!({ "line": "Later." }))]))
        .await;
    let approval = ask(&alm, quote, 50).await;
    decide(&alm, approval, 50).await;
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    assert_eq!(claimed["job"]["data"]["input"]["line"], "It’s ten p.m.");
    ok::<Value>(report(&alm, &claimed, json!({ "type": "submitting" })).await).await;
    let (_, result) = arrive(&alm, &claimed).await;
    assert_eq!(result["skipped"], "The line changed first.");
}

#[sqlx::test]
async fn voices_and_takes_share_one_approval() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let both = [item(shot, "Turn"), say(story.beat, "It’s ten p.m.")];
    let first = quote(&alm, story.project, &both, 100).await;
    let approval = ask(&alm, first, 400).await;
    decide(&alm, approval, 400).await;
    let provider = Provider::with(&[Mood::Charge(100), Mood::LoseReply]);
    for _ in 0..2 {
        work(&alm, &provider, Dies::Never).await.unwrap();
    }
    assert_eq!(takes(&alm, shot).await.len(), 1);
    let money = alm.data(approval).await;
    assert_eq!(money["spentCenticredits"], 100);
    // The voice whose reply was lost keeps its credits like any take.
    assert_eq!(money["reservedCenticredits"], 100);
    let (lost, _) = jobs(&alm, approval).await.remove(1);
    let settle = format!("/api/jobs/{lost}/settle");
    ok::<Value>(
        alm.post(&settle, &json!({ "chargedCenticredits": 0 }))
            .await,
    )
    .await;
    let again = quote(&alm, story.project, &[say(story.beat, "Ten.")], 100).await;
    let path = format!("/api/approvals/{approval}/jobs");
    ok::<Value>(alm.post(&path, &json!({ "quoteId": again })).await).await;

    for (item, code) in [
        (json!({ "recipe": recipe("x") }), "invalid_data"),
        (
            json!({ "shotId": shot, "beatId": story.beat, "recipe": recipe("x") }),
            "invalid_data",
        ),
        (say(shot, "x"), "bad_reference"),
        (say(Uuid::now_v7(), "x"), "bad_reference"),
    ] {
        let request = json!({ "id": Uuid::now_v7(), "projectId": story.project, "items": [item] });
        let refused = alm.post("/api/quotes", &request).await;
        assert_eq!(refusal(refused).await.0, code, "{item}");
    }
}

#[sqlx::test]
async fn a_voice_follows_the_same_rules_before_it_goes_out() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let gail = Uuid::now_v7();
    let ask_for = async |words: &str| {
        let quote = quote(&alm, story.project, &[say(story.beat, words)], 50).await;
        let approval = ask(&alm, quote, 50).await;
        decide(&alm, approval, 50).await;
        claim(&alm, "mini", &["generate"]).await.unwrap()
    };
    let claimed = ask_for("One").await;
    let person = character_data("Gail", "blocked");
    alm.change(json!([
        create("character", gail, Some(story.project), person),
        patch(story.beat, 1, json!({ "characterId": gail })),
    ]))
    .await;
    let refused = report(&alm, &claimed, json!({ "type": "submitting" })).await;
    assert_eq!(refusal(refused).await.0, "likeness_blocked");
    alm.change(json!([patch(
        story.beat,
        2,
        json!({ "characterId": null })
    )]))
    .await;
    let claimed = ask_for("Two").await;
    alm.change(json!([delete(story.beat, 3)])).await;
    let refused = report(&alm, &claimed, json!({ "type": "submitting" })).await;
    assert_eq!(refusal(refused).await.0, "bad_reference");
}

#[sqlx::test]
async fn a_provider_has_one_job_at_a_time_across_approvals() {
    let alm = Alm::start().await;
    let (story, shot, first) = approved(&alm, 2, 800).await;
    let (_, _, second) = approved(&alm, 1, 400).await;
    let held = async || {
        let mut reserved = Vec::new();
        for approval in [first, second] {
            reserved.push(alm.data(approval).await["reservedCenticredits"].clone());
        }
        reserved
    };
    assert_eq!(held().await, [400, 0]);
    let one = claim(&alm, "mini", &["generate"]).await.unwrap();
    assert!(claim(&alm, "other", &["generate"]).await.is_none());

    // Another provider isn't held up by this one.
    let mut other = item(shot, "Turn");
    other["recipe"]["provider"] = json!("else");
    let elsewhere = quote(&alm, story.project, &[other], 400).await;
    let elsewhere = ask(&alm, elsewhere, 400).await;
    decide(&alm, elsewhere, 400).await;
    let two = claim(&alm, "other", &["generate"]).await.unwrap();
    assert_eq!(two["job"]["data"]["paid"]["provider"], "else");

    // The moment one is over, a worker that keeps asking gets the oldest that is left.
    let error = json!({ "type": "unsent", "error": "No." });
    for next in [first, second] {
        let waiting = async {
            loop {
                if let Some(claimed) = claim(&alm, "mini", &["generate"]).await {
                    break claimed;
                }
            }
        };
        let over = async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if next == first {
                report(&alm, &one, error.clone()).await
            } else {
                let running = &jobs(&alm, first).await[1];
                let path = format!("/api/approvals/{first}/decide");
                assert_eq!(running.1["status"], "running");
                alm.post(&path, &json!({ "decision": "declined" })).await
            }
        };
        let (claimed, over) = tokio::time::timeout(Duration::from_secs(60), async {
            tokio::join!(waiting, over)
        })
        .await
        .unwrap();
        ok::<Value>(over).await;
        assert_eq!(claimed["job"]["data"]["paid"]["approvalId"], json!(next));
    }
}

#[sqlx::test]
async fn one_take_of_a_shot_is_out_however_many_ask_at_once() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let mut approvals = Vec::new();
    for _ in 0..4 {
        let quote = quote(&alm, story.project, &[item(shot, "Turn")], 400).await;
        approvals.push(ask(&alm, quote, 400).await);
    }
    join_all(approvals.iter().map(|id| decide(&alm, *id, 400))).await;
    let four_claims = async || {
        let claims = ["a", "b", "c", "d"].map(|worker| claim(&alm, worker, &["generate"]));
        Vec::from_iter(join_all(claims).await.into_iter().flatten())
    };
    for take in 0..4 {
        let claimed = four_claims().await;
        assert_eq!(claimed.len(), 1, "take {take}");
        ok::<Value>(report(&alm, &claimed[0], json!({ "type": "submitting" })).await).await;
        let named = json!({ "type": "accepted", "providerJobId": format!("p{take}") });
        ok::<Value>(report(&alm, &claimed[0], named).await).await;
        // The provider has it, so another shot could go now. This one has to wait.
        assert!(four_claims().await.is_empty(), "take {take}");
        let end = json!({ "type": "settled", "outcome": "failed", "chargedCenticredits": 400,
            "error": "No." });
        ok::<Value>(report(&alm, &claimed[0], end).await).await;
    }
    assert!(four_claims().await.is_empty());
}

#[sqlx::test]
async fn a_finished_file_is_kept_when_its_cost_is_unclear() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let both = [item(shot, "Turn"), say(story.beat, "It’s ten p.m.")];
    let quote = quote(&alm, story.project, &both, 100).await;
    let approval = ask(&alm, quote, 200).await;
    decide(&alm, approval, 200).await;
    let mut made = Vec::new();
    for name in [&b"a take"[..], &b"a voice"[..]] {
        let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
        ok::<Value>(report(&alm, &claimed, json!({ "type": "submitting" })).await).await;
        let unclear = |asset: Value| {
            json!({ "type": "unclear", "error": "No charge in its records.",
                "result": { "assetId": asset } })
        };
        let missing = report(&alm, &claimed, unclear(json!(Uuid::now_v7()))).await;
        assert_eq!(refusal(missing).await.0, "invalid_data");
        let stored = upload(&alm, &file(name), name).await;
        for _ in 0..2 {
            let step = unclear(stored["assetId"].clone());
            let job: Value = ok(report(&alm, &claimed, step).await).await;
            assert_eq!(job["data"]["paid"]["state"], "unknown");
        }
        let id: Uuid = serde_json::from_value(claimed["job"]["id"].clone()).unwrap();
        made.push((id, stored["assetId"].clone()));
    }
    assert_eq!(takes(&alm, shot).await[0]["status"], "waiting");
    assert!(alm.data(story.beat).await.get("voiceAssetId").is_none());
    assert_eq!(alm.data(approval).await["reservedCenticredits"], 200);

    for (id, _) in &made {
        for _ in 0..2 {
            let body = json!({ "chargedCenticredits": 90 });
            ok::<Value>(alm.post(&format!("/api/jobs/{id}/settle"), &body).await).await;
        }
        assert_eq!(alm.data(*id).await["paid"]["state"], "succeeded");
    }
    let take = &takes(&alm, shot).await[0];
    assert_eq!(
        (&take["status"], &take["assetId"]),
        (&json!("ready"), &made[0].1)
    );
    let beat = alm.read(story.project, story.beat).await.unwrap();
    assert_eq!((beat.rev, &beat.data["voiceAssetId"]), (2, &made[1].1));
    assert_eq!(alm.data(approval).await["spentCenticredits"], 180);
}

// Ways a blocked or unsigned person could get past the likeness check. Each one ends at the fake
// provider or the public export check.

/// Quotes one item through a paid take. The credits the provider took, or the refusal.
async fn attack(alm: &Alm, project: Uuid, item: Value) -> Result<usize, String> {
    let id = Uuid::now_v7();
    let request = json!({ "id": id, "projectId": project, "items": [item] });
    let response = alm.post("/api/quotes", &request).await;
    if !response.status().is_success() {
        return Err(refusal(response).await.0);
    }
    let claimed = claim(alm, "mini", &["quote"])
        .await
        .ok_or("quote refused at claim")?;
    let done = json!({ "lease": claimed["lease"], "status": "succeeded", "result": { "centicredits": [400] } });
    ok::<Value>(alm.post(&format!("/api/worker/jobs/{id}"), &done).await).await;
    let approval = ask(alm, id, 400).await;
    decide(alm, approval, 400).await;
    let provider = Provider::default();
    work(alm, &provider, Dies::Never).await;
    Ok(provider.submissions())
}

#[sqlx::test]
async fn a_line_linked_to_somebody_blocked_is_refused() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let gail = Uuid::now_v7();
    alm.change(json!([
        create("character", gail, None, character_data("Gail", "blocked")),
        patch(
            story.beat,
            1,
            json!({ "speaker": "Gail", "characterId": gail })
        ),
    ]))
    .await;
    assert_eq!(
        attack(&alm, story.project, say(story.beat, "Hello")).await,
        Err("likeness_blocked".into())
    );
}

#[sqlx::test]
async fn a_voice_for_somebody_blocked_is_refused_by_name() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    alm.change(json!([
        create(
            "character",
            Uuid::now_v7(),
            None,
            character_data("Gail", "blocked")
        ),
        patch(story.beat, 1, json!({ "speaker": "Gail" })),
    ]))
    .await;
    assert_eq!(
        attack(&alm, story.project, say(story.beat, "Hello")).await,
        Err("likeness_blocked".into())
    );
}

#[sqlx::test]
async fn a_shot_somebody_blocked_speaks_in_is_refused_by_name() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    alm.change(json!([
        create(
            "character",
            Uuid::now_v7(),
            None,
            character_data("Gail", "blocked")
        ),
        patch(story.beat, 1, json!({ "speaker": "Gail" })),
    ]))
    .await;
    assert_eq!(
        attack(&alm, story.project, item(shot, "Gail says: Hello")).await,
        Err("likeness_blocked".into())
    );
}

#[sqlx::test]
async fn somebody_blocked_who_was_left_out_of_the_picture_is_still_refused() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let gail = Uuid::now_v7();
    alm.change(json!([
        create("character", gail, None, character_data("Gail", "blocked")),
        patch(story.beat, 1, json!({ "speaker": "Gail" })),
        patch(shot, 1, json!({ "leftOutIds": [gail] })),
    ]))
    .await;
    assert_eq!(
        attack(
            &alm,
            story.project,
            item(shot, "Gail, off camera, says: Hello")
        )
        .await,
        Err("likeness_blocked".into())
    );
}

#[sqlx::test]
async fn an_agent_cannot_spend_an_old_approval_on_somebody_blocked() {
    let alm = Alm::start().await;
    let (story, shot, approval) = approved(&alm, 1, 1600).await;
    let provider = Provider::default();
    assert!(work(&alm, &provider, Dies::Never).await.is_some());
    alm.change(json!([
        create(
            "character",
            Uuid::now_v7(),
            None,
            character_data("Gail", "blocked")
        ),
        patch(story.beat, 1, json!({ "speaker": "Gail" })),
    ]))
    .await;
    let id = Uuid::now_v7();
    let request =
        json!({ "id": id, "projectId": story.project, "items": [item(shot, "Gail says: Hello")] });
    let quoted = alm.post_as("crew", "/api/quotes", &request).await;
    if quoted.status().is_success() {
        let claimed = claim(&alm, "mini", &["quote"]).await.unwrap();
        let done = json!({ "lease": claimed["lease"], "status": "succeeded", "result": { "centicredits": [400] } });
        ok::<Value>(alm.post(&format!("/api/worker/jobs/{id}"), &done).await).await;
        let added = alm
            .post_as(
                "crew",
                &format!("/api/approvals/{approval}/jobs"),
                &json!({ "quoteId": id }),
            )
            .await;
        assert!(added.status().is_success() || added.status() == StatusCode::UNPROCESSABLE_ENTITY);
        work(&alm, &provider, Dies::Never).await;
    }
    assert_eq!(provider.submissions(), 1, "a second take went out");
}

#[sqlx::test]
async fn a_quote_remembers_who_was_in_the_shot() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let gail = Uuid::now_v7();
    alm.change(json!([
        create("character", gail, None, character_data("Gail", "fictional")),
        patch(shot, 1, json!({ "characterIds": [gail] })),
    ]))
    .await;
    let quote = quote(
        &alm,
        story.project,
        &[item(shot, "Gail has a mustache")],
        400,
    )
    .await;
    alm.change(json!([
        patch(shot, 2, json!({ "characterIds": [] })),
        patch(gail, 1, json!({ "likeness": "blocked" })),
    ]))
    .await;
    let approval = ask(&alm, quote, 400).await;
    // It may be refused here or later. What counts is that it never goes out.
    let yes = json!({ "decision": "approved", "capCenticredits": 400 });
    alm.post(&format!("/api/approvals/{approval}/decide"), &yes)
        .await;
    let provider = Provider::default();
    work(&alm, &provider, Dies::Never).await;
    assert_eq!(provider.submissions(), 0, "the frozen prompt went out");
}

#[sqlx::test]
async fn somebody_blocked_after_the_yes_stays_here() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let gail = Uuid::now_v7();
    alm.change(json!([
        create("character", gail, None, character_data("Gail", "fictional")),
        patch(shot, 1, json!({ "characterIds": [gail] })),
    ]))
    .await;
    let quote = quote(
        &alm,
        story.project,
        &[item(shot, "Gail has a mustache")],
        400,
    )
    .await;
    let approval = ask(&alm, quote, 400).await;
    decide(&alm, approval, 400).await;
    alm.change(json!([patch(gail, 1, json!({ "likeness": "blocked" }))]))
        .await;
    let provider = Provider::default();
    work(&alm, &provider, Dies::Never).await;
    assert_eq!(provider.submissions(), 0);
}

#[sqlx::test]
async fn a_public_export_allows_an_unsigned_parody_and_still_blocks_a_blocked_speaker() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let (mayor, cut) = (Uuid::now_v7(), Uuid::now_v7());
    let mut line = crate::harness::beat_data(story.scene, "Vote for me.");
    line["speaker"] = json!("The Mayor");
    let sections = json!([{ "id": "a", "sceneId": story.scene, "frames": 48, "type": "card", "template": "title", "text": {} }]);
    alm.change(json!([
        create(
            "character",
            mayor,
            None,
            character_data("The Mayor", "parodyPending")
        ),
        create("beat", Uuid::now_v7(), Some(story.project), line),
        create(
            "cut",
            cut,
            Some(story.project),
            crate::policy::cut_data(sections, json!({ "tracks": [], "scores": [] }))
        ),
    ]))
    .await;
    let found: Value = ok(alm
        .post(
            "/api/exports/check",
            &json!({ "cutId": cut, "audience": "public" }),
        )
        .await)
    .await;
    assert_eq!(found, json!({ "problems": [] }));

    alm.change(json!([patch(mayor, 1, json!({ "likeness": "blocked" }))]))
        .await;
    let found: Value = ok(alm
        .post(
            "/api/exports/check",
            &json!({ "cutId": cut, "audience": "public" }),
        )
        .await)
    .await;
    let mut problems = found["problems"].as_array().unwrap().iter();
    assert!(
        problems.any(|problem| problem["code"] == "likeness_blocked"),
        "{found}"
    );
}

/// Every way a script may write somebody, and names that are somebody else.
#[sqlx::test]
async fn however_a_script_spells_somebody_blocked_they_stay_here() {
    const THEM: &[(&str, &[&str])] = &[
        (
            "Gail",
            &[
                "Gail",
                "GAIL (V.O.)",
                "Gail and Percy",
                "Percy AND Gail",
                "GAIL & PERCY",
                "GAIL/PERCY",
                "Percy + Gail",
                "Gail, Percy",
                "GAIL V.O.",
                "GAIL V/O",
                "GAIL O.S.",
                "GAIL O.C.",
                "GAIL CONT'D",
                "GAIL CONT’D",
                "GAIL - whispering",
                "GAIL—whispering",
                "Gail [whispering]",
                "GAIL #2",
            ],
        ),
        (
            "Gail Weathers",
            &[
                "GAIL",
                "WEATHERS",
                "Weathers, Gail",
                "GAIL V.O.",
                "GAIL - whispering",
                "GAIL - whispering and PERCY",
                "Gail (to Percy (again))",
                "Percy & Gail",
            ],
        ),
        ("The Mayor", &["MAYOR", "The Mayor", "MAYOR & GAIL"]),
        ("Mayor", &["The Mayor", "THE MAYOR (O.S.)"]),
        ("José", &["Jose", "JOSÉ", "Jose\u{301}"]),
        ("Jose\u{301}", &["José", "jose"]),
        ("Jean-Luc", &["JEAN-LUC", "Jean Luc", "LUC"]),
        ("Os", &["OS"]),
    ];
    const OTHERS: &[(&str, &[&str])] = &[
        (
            "Gail",
            &[
                "Percy",
                "Abigail",
                "Percy (to Gail)",
                "Percy - to Gail",
                "",
                "V.O.",
                "On screen",
            ],
        ),
        ("Gail Weathers", &["Gail Smith"]),
        ("The Mayor", &["The Director", "The"]),
    ];
    let alm = Alm::start().await;
    let story = alm.story().await;
    let blocked = Uuid::now_v7();
    let person = character_data("Gail", "blocked");
    alm.change(json!([create("character", blocked, None, person)]))
        .await;
    let mut rev = 1;
    let mut refused = async |name: &str, speaker: &str| {
        let ops = json!([
            patch(
                blocked,
                rev,
                json!({ "name": name, "wardrobe": rev.to_string() })
            ),
            patch(
                story.beat,
                rev,
                json!({ "speaker": speaker, "action": rev.to_string() })
            ),
        ]);
        alm.change(ops).await;
        rev += 1;
        let quote = json!({ "id": Uuid::now_v7(), "projectId": story.project,
            "items": [say(story.beat, "Hello")] });
        let response = alm.post("/api/quotes", &quote).await;
        if response.status().is_success() {
            return false;
        }
        assert_eq!(refusal(response).await.0, "likeness_blocked");
        true
    };
    let mut wrong = Vec::new();
    for (table, expected) in [(THEM, true), (OTHERS, false)] {
        for (name, spellings) in table {
            for speaker in *spellings {
                if refused(name, speaker).await != expected {
                    wrong.push(format!(
                        "“{speaker}” for {name} should be refused: {expected}"
                    ));
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[sqlx::test]
async fn a_line_that_only_names_somebody_blocked_says_how_to_fix_it() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let elsewhere = alm.project().await;
    let (percy, gail) = (Uuid::now_v7(), Uuid::now_v7());
    let stranger = character_data("Percy", "blocked");
    // Whose photo it is doesn't matter to a line that only has their name.
    let photo = upload(&alm, &file(b"face"), b"face").await["assetId"].clone();
    alm.change(json!([patch(
        serde_json::from_value(photo.clone()).unwrap(),
        1,
        json!({ "rights": "blocked" })
    )]))
    .await;
    let mut person = character_data("Gail", "blocked");
    person["referenceAssetIds"] = json!([photo]);
    alm.change(json!([
        create(
            "character",
            percy,
            None,
            character_data("Percy", "fictional")
        ),
        create("character", gail, Some(story.project), person),
        // Somebody in another film isn't in this one.
        create("character", Uuid::now_v7(), Some(elsewhere), stranger),
        patch(
            story.beat,
            1,
            json!({ "speaker": "GAIL", "characterId": percy })
        ),
    ]))
    .await;
    let fix = "The line “It’s ten p.m.” says GAIL, and Gail is blocked. Change the speaker's name \
               if it is somebody else.";
    let request =
        |item: Value| json!({ "id": Uuid::now_v7(), "projectId": story.project, "items": [item] });
    for item in [say(story.beat, "Hello"), item(shot, "She says: Hello")] {
        let refused = alm.post("/api/quotes", &request(item)).await;
        assert_eq!(
            refusal(refused).await,
            ("likeness_blocked".to_owned(), fix.to_owned())
        );
    }
    // A wrong match is put right by the name alone.
    alm.change(json!([patch(story.beat, 2, json!({ "speaker": "PERCY" }))]))
        .await;
    let fixed = alm
        .post("/api/quotes", &request(say(story.beat, "Hello")))
        .await;
    ok::<Value>(fixed).await;
}

#[sqlx::test]
async fn whoever_was_in_a_quote_is_checked_when_owner_says_yes() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let (shot, other) = (alm.shot(story).await, alm.shot(story).await);
    let gail = Uuid::now_v7();
    alm.change(json!([
        create(
            "character",
            gail,
            None,
            character_data("Gail", "parodyPending")
        ),
        patch(story.beat, 1, json!({ "speaker": "Gail" })),
        patch(other, 1, json!({ "beatIds": [] })),
    ]))
    .await;
    // An unsigned parody may be in a draft.
    let items = [item(shot, "Gail says: Hello")];
    let first = quote(&alm, story.project, &items, 400).await;
    let approval = ask(&alm, first, 400).await;
    let without = quote(&alm, story.project, &[item(other, "A window")], 400).await;
    let second = ask(&alm, without, 1600).await;
    alm.change(json!([patch(other, 2, json!({ "characterIds": [gail] }))]))
        .await;
    let late = quote(&alm, story.project, &[item(other, "Gail")], 400).await;
    alm.change(json!([
        patch(other, 3, json!({ "characterIds": [] })),
        patch(story.beat, 2, json!({ "speaker": "Somebody else" })),
        patch(gail, 1, json!({ "likeness": "blocked", "name": "G." })),
    ]))
    .await;

    let path = format!("/api/approvals/{approval}/decide");
    let yes = json!({ "decision": "approved", "capCenticredits": 400 });
    let (code, _) = refusal(alm.post(&path, &yes).await).await;
    assert_eq!(code, "likeness_blocked");
    assert_eq!(alm.data(approval).await["status"], "requested");
    let no = json!({ "decision": "declined" });
    ok::<Value>(alm.post(&path, &no).await).await;

    // Shots without her go on, and an agent can't add her to them.
    decide(&alm, second, 1600).await;
    let more = format!("/api/approvals/{second}/jobs");
    let added = alm
        .post_as("crew", &more, &json!({ "quoteId": late }))
        .await;
    assert_eq!(refusal(added).await.0, "likeness_blocked");
    let provider = Provider::default();
    work(&alm, &provider, Dies::Never).await;
    assert_eq!(provider.submissions(), 1);
}

// Nothing is bought again while a shot's or a line's last job may have been charged.

/// A project with two shots, "The window" and "The street", and an unclear take of the first.
struct Unclear {
    story: Story,
    window: Uuid,
    street: Uuid,
    job: Uuid,
}

const SAID: &str = "“The window” has a paid take that fake may have charged for. The director settles that \
                    in Production first, with what fake’s history says. Then it can be bought again.";

impl Unclear {
    async fn start(alm: &Alm) -> Self {
        let story = alm.story().await;
        let (window, street) = (alm.shot(story).await, alm.shot(story).await);
        alm.change(json!([
            patch(window, 1, json!({ "title": "The window" })),
            patch(street, 1, json!({ "title": "The street" })),
        ]))
        .await;
        Self {
            story,
            window,
            street,
            job: Uuid::nil(),
        }
    }

    /// Buys a take of the window and loses the answer.
    async fn lose(&mut self, alm: &Alm) {
        let quote = quote(alm, self.story.project, &[item(self.window, "Turn")], 100).await;
        let approval = ask(alm, quote, 100).await;
        decide(alm, approval, 100).await;
        let claimed = claim(alm, "mini", &["generate"]).await.unwrap();
        lose(alm, &claimed).await;
        self.job = serde_json::from_value(claimed["job"]["id"].clone()).unwrap();
    }

    async fn settle(&self, alm: &Alm) {
        let path = format!("/api/jobs/{}/settle", self.job);
        let body = json!({ "chargedCenticredits": 100 });
        ok::<Value>(alm.post(&path, &body).await).await;
    }
}

async fn lose(alm: &Alm, claimed: &Value) {
    for step in [
        json!({ "type": "submitting" }),
        json!({ "type": "unclear", "error": "The answer got lost." }),
    ] {
        ok::<Value>(report(alm, claimed, step).await).await;
    }
}

fn unsettled() -> (String, String) {
    ("unsettled".to_owned(), SAID.to_owned())
}

#[sqlx::test]
async fn a_shot_with_an_unclear_take_gets_no_price() {
    let alm = Alm::start().await;
    let mut shots = Unclear::start(&alm).await;
    shots.lose(&alm).await;
    let project = shots.story.project;
    let of =
        |items: &[Value]| json!({ "id": Uuid::now_v7(), "projectId": project, "items": items });
    let (window, street) = (item(shots.window, "Again"), item(shots.street, "Walk"));
    for items in [vec![window.clone()], vec![street.clone(), window.clone()]] {
        let owner = alm.post("/api/quotes", &of(&items)).await;
        assert_eq!(refusal(owner).await, unsettled());
        let agent = alm.post_as("scout", "/api/quotes", &of(&items)).await;
        assert_eq!(refusal(agent).await, unsettled());
        let job = json!({ "id": Uuid::now_v7(), "type": "quote", "projectId": project,
            "input": { "items": items } });
        let plain = alm.post_as("scout", "/api/jobs", &job).await;
        assert_eq!(refusal(plain).await, unsettled());
    }
    ok::<Value>(alm.post("/api/quotes", &of(&[street])).await).await;
    shots.settle(&alm).await;
    ok::<Value>(alm.post("/api/quotes", &of(&[window])).await).await;
}

#[sqlx::test]
async fn a_line_with_an_unclear_voice_gets_no_price() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let (_, claimed) = voiced(&alm, story).await;
    let step = json!({ "type": "unclear", "error": "The answer got lost." });
    ok::<Value>(report(&alm, &claimed, step).await).await;
    let again = json!({ "id": Uuid::now_v7(), "projectId": story.project, "items": [say(story.beat, "Hi")] });
    let (code, message) = refusal(alm.post("/api/quotes", &again).await).await;
    assert_eq!(code, "unsettled");
    assert!(
        message.starts_with("“It’s ten p.m.” has a paid voice that fake may"),
        "{message}"
    );
}

/// The jobs of an approval by shot: the state of the money, and what went wrong.
async fn standing(alm: &Alm, approval: Uuid, shot: Uuid) -> (Value, Value) {
    let jobs = jobs(alm, approval).await;
    let mut ours = jobs.iter();
    let (_, job) = ours
        .find(|(_, job)| job["input"]["shotId"] == json!(shot))
        .unwrap();
    (job["status"].clone(), job["error"].clone())
}

#[sqlx::test]
async fn asking_leaves_out_a_shot_with_an_unclear_take() {
    let alm = Alm::start().await;
    let mut shots = Unclear::start(&alm).await;
    let project = shots.story.project;
    let (window, street) = (item(shots.window, "Again"), item(shots.street, "Walk"));
    let both = quote(&alm, project, &[window.clone(), street.clone()], 100).await;
    let more = quote(&alm, project, &[street.clone(), window.clone()], 100).await;
    let alone = quote(&alm, project, std::slice::from_ref(&window), 100).await;
    let last = quote(&alm, project, &[window], 100).await;
    shots.lose(&alm).await;

    let approval = ask(&alm, both, 400).await;
    let refused = (json!("cancelled"), json!(SAID));
    assert_eq!(standing(&alm, approval, shots.window).await, refused);
    assert_eq!(standing(&alm, approval, shots.street).await.0, "queued");
    let request = json!({ "id": Uuid::now_v7(), "quoteId": alone, "capCenticredits": 100, "reason": "Again" });
    let nothing = alm.post_as("scout", "/api/approvals", &request).await;
    assert_eq!(refusal(nothing).await, unsettled());

    // The same when an agent adds to a budget he gave.
    decide(&alm, approval, 400).await;
    let path = format!("/api/approvals/{approval}/jobs");
    let add = async |quote: Uuid| {
        alm.post_as("scout", &path, &json!({ "quoteId": quote }))
            .await
    };
    ok::<Value>(add(more).await).await;
    let all = jobs(&alm, approval).await;
    let statuses: Vec<_> = all.iter().map(|(_, job)| job["status"].clone()).collect();
    assert_eq!(statuses, ["cancelled", "queued", "queued", "cancelled"]);
    assert_eq!(refusal(add(alone).await).await, unsettled());
    shots.settle(&alm).await;
    ok::<Value>(add(last).await).await;
}

#[sqlx::test]
async fn a_yes_leaves_out_a_shot_with_an_unclear_take() {
    let alm = Alm::start().await;
    let mut shots = Unclear::start(&alm).await;
    let project = shots.story.project;
    let (window, street) = (item(shots.window, "Again"), item(shots.street, "Walk"));
    let both = quote(&alm, project, &[window.clone(), street], 100).await;
    let both = ask(&alm, both, 200).await;
    let alone = quote(&alm, project, &[window], 100).await;
    let alone = ask(&alm, alone, 100).await;
    shots.lose(&alm).await;

    decide(&alm, both, 200).await;
    let refused = (json!("cancelled"), json!(SAID));
    assert_eq!(standing(&alm, both, shots.window).await, refused);
    assert_eq!(standing(&alm, both, shots.street).await.0, "queued");
    let yes = json!({ "decision": "approved", "capCenticredits": 100 });
    let path = format!("/api/approvals/{alone}/decide");
    assert_eq!(refusal(alm.post(&path, &yes).await).await, unsettled());
    assert_eq!(alm.data(alone).await["status"], "requested");
    shots.settle(&alm).await;
    ok::<Value>(alm.post(&path, &yes).await).await;
}

#[sqlx::test]
async fn a_second_take_waits_until_the_first_ones_cost_is_settled() {
    let alm = Alm::start().await;
    let mut shots = Unclear::start(&alm).await;
    let project = shots.story.project;
    let takes = [
        item(shots.window, "Turn"),
        item(shots.window, "Turn"),
        item(shots.street, "Walk"),
    ];
    let approval = quote(&alm, project, &takes, 100).await;
    let approval = ask(&alm, approval, 300).await;
    decide(&alm, approval, 300).await;
    let first = claim(&alm, "mini", &["generate"]).await.unwrap();
    lose(&alm, &first).await;
    // The street goes before the second take of the window.
    let provider = Provider::default();
    work(&alm, &provider, Dies::Never).await.unwrap();
    assert!(work(&alm, &provider, Dies::Never).await.is_none());
    assert_eq!(jobs(&alm, approval).await[1].1["paid"]["state"], "approved");
    shots.job = serde_json::from_value(first["job"]["id"].clone()).unwrap();
    shots.settle(&alm).await;
    work(&alm, &provider, Dies::Never).await.unwrap();
    assert_eq!(provider.submissions(), 2);
}

#[sqlx::test]
async fn a_take_at_another_provider_is_not_sent_either() {
    let alm = Alm::start().await;
    let mut shots = Unclear::start(&alm).await;
    let project = shots.story.project;
    let mut elsewhere = item(shots.window, "Turn");
    elsewhere["recipe"]["provider"] = json!("other");
    let approve = async |item: Value| {
        let quote = quote(&alm, project, &[item], 100).await;
        let approval = ask(&alm, quote, 100).await;
        decide(&alm, approval, 100).await;
    };
    approve(item(shots.window, "Turn")).await;
    approve(elsewhere).await;
    // Both are with a worker when the first one loses its answer.
    let first = claim(&alm, "mini", &["generate"]).await.unwrap();
    let second = claim(&alm, "mini", &["generate"]).await.unwrap();
    lose(&alm, &first).await;
    let send = json!({ "type": "submitting" });
    let refused = report(&alm, &second, send.clone()).await;
    assert_eq!(refusal(refused).await, unsettled());
    let job: Uuid = serde_json::from_value(second["job"]["id"].clone()).unwrap();
    assert_eq!(alm.data(job).await["paid"]["state"], "approved");
    assert!(claim(&alm, "mini", &["generate"]).await.is_none());

    shots.job = serde_json::from_value(first["job"]["id"].clone()).unwrap();
    shots.settle(&alm).await;
    let again = claim(&alm, "mini", &["generate"]).await.unwrap();
    assert_eq!(again["job"]["id"], second["job"]["id"]);
    ok::<Value>(report(&alm, &again, send).await).await;
}

/// Found by the simulation: ALM was off for longer than an approval lasts, with two takes at the provider's.
#[sqlx::test]
async fn takes_whose_approval_ran_out_while_alm_was_off_are_let_go_of() {
    let clock = Clock::by_hand(OffsetDateTime::UNIX_EPOCH);
    let alm = Alm::start_at(clock.clone(), |_| {}).await;
    let story = alm.story().await;
    let (one, two) = (alm.shot(story).await, alm.shot(story).await);
    let mut approvals = Vec::new();
    for shot in [one, two] {
        let quote = quote(&alm, story.project, &[item(shot, "Turn")], 400).await;
        let approval = ask(&alm, quote, 400).await;
        decide(&alm, approval, 400).await;
        approvals.push(approval);
    }
    let out = claim(&alm, "mini", &["generate"]).await.unwrap();
    ok::<Value>(report(&alm, &out, json!({ "type": "submitting" })).await).await;
    let named = json!({ "type": "accepted", "providerJobId": "p1" });
    ok::<Value>(report(&alm, &out, named).await).await;
    claim(&alm, "mini", &["generate"]).await.unwrap();

    clock.set(OffsetDateTime::UNIX_EPOCH + time::Duration::days(8));
    // The one that the provider has is followed up, and the other never went out.
    let (first, second) = (
        jobs(&alm, approvals[0]).await,
        jobs(&alm, approvals[1]).await,
    );
    wait_until(&alm, first[0].0, "/status", "queued").await;
    let second = wait_until(&alm, second[0].0, "/status", "cancelled").await;
    assert_eq!(second["paid"]["chargedCenticredits"], 0);
}

/// A file in the library, for something to send.
async fn asset(alm: &Alm, project: Uuid, bytes: &[u8]) -> Uuid {
    let mut request = file(bytes);
    request["projectId"] = json!(project);
    request["rights"] = json!("cleared");
    upload(alm, &request, bytes).await["assetId"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap()
}

#[sqlx::test]
async fn a_take_goes_out_with_the_files_it_was_priced_with() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let clip = asset(&alm, story.project, b"a clip").await;
    let hash = "0a".repeat(32);
    let mut with_file = item(shot, "Turn");
    with_file["recipe"]["referenceAssetIds"] = json!([clip]);
    let line = json!({ "beatId": story.beat, "recipe": recipe("Hello") });
    let id = Uuid::now_v7();
    let request = json!({ "id": id, "projectId": story.project, "items": [with_file, item(shot, "Go"), line] });
    ok::<Value>(alm.post("/api/quotes", &request).await).await;
    let claimed = claim(&alm, "mini", &["quote"]).await.unwrap();
    let path = format!("/api/worker/jobs/{id}");
    let done = |hashes: Value| {
        json!({ "lease": claimed["lease"], "status": "succeeded",
            "result": { "centicredits": [400, 400, 400], "referenceHashes": hashes } })
    };
    let wrong = [
        json!([]),
        json!([{}, {}, {}]),
        json!([{ clip.to_string(): hash }, {}]),
        json!([{ clip.to_string(): hash }, { clip.to_string(): hash }, {}]),
        json!([{ clip.to_string(): hash.to_uppercase() }, {}, {}]),
        json!([{ clip.to_string(): "0a" }, {}, {}]),
        json!([{ "pot.mp4": hash }, {}, {}]),
    ];
    for hashes in wrong {
        let refused = alm.post(&path, &done(hashes)).await;
        assert_eq!(refusal(refused).await.0, "invalid_data");
    }
    let right = done(json!([{ clip.to_string(): hash }, {}, {}]));
    ok::<Value>(alm.post(&path, &right).await).await;

    let approval = ask(&alm, id, 1200).await;
    decide(&alm, approval, 1200).await;
    let jobs = jobs(&alm, approval).await;
    let hashes: Vec<Option<&Value>> = jobs
        .iter()
        .map(|(_, job)| job["input"].get("referenceHashes"))
        .collect();
    assert_eq!(
        hashes,
        [Some(&json!({ clip.to_string(): hash })), None, None]
    );
    // The worker reads them where it gets the job.
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    assert_eq!(
        claimed["job"]["data"]["input"]["referenceHashes"],
        json!({ clip.to_string(): hash })
    );
}

#[sqlx::test]
async fn a_shot_follows_clips_that_are_there_and_a_take_brings_only_what_it_used() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let clip = asset(&alm, story.project, b"how she walks").await;
    let elsewhere = asset(&alm, alm.project().await, b"another film").await;
    for wrong in [elsewhere, story.beat, Uuid::now_v7()] {
        let ops = json!([patch(shot, 1, json!({ "videoReferenceAssetIds": [wrong] }))]);
        assert_eq!(alm.refused(ops).await.0, "bad_reference");
    }
    alm.change(json!([patch(
        shot,
        1,
        json!({ "videoReferenceAssetIds": [clip] })
    )]))
    .await;
    assert_eq!(
        alm.data(shot).await["videoReferenceAssetIds"],
        json!([clip])
    );

    // Blocked, it stops the take that would send it, and none that doesn't.
    alm.change(json!([patch(clip, 1, json!({ "rights": "blocked" }))]))
        .await;
    quote(&alm, story.project, &[item(shot, "Turn")], 400).await;
    let mut follows = item(shot, "Turn");
    follows["recipe"]["referenceAssetIds"] = json!([clip]);
    let request = json!({ "id": Uuid::now_v7(), "projectId": story.project, "items": [follows] });
    let refused = alm.post("/api/quotes", &request).await;
    assert_eq!(refusal(refused).await.0, "rights_blocked");

    alm.change(json!([patch(
        shot,
        2,
        json!({ "videoReferenceAssetIds": null })
    )]))
    .await;
    assert_eq!(alm.data(shot).await.get("videoReferenceAssetIds"), None);
}

/// The approval of a take that follows a clip in the library, priced with the file that `hashes` names for it.
async fn follows(alm: &Alm, clip: Uuid, story: Story, hashes: Value) -> Uuid {
    let mut with_file = item(alm.shot(story).await, "Turn");
    with_file["recipe"]["referenceAssetIds"] = json!([clip]);
    with_file["recipe"]["params"] = json!({ "roles": { clip.to_string(): "video_references" } });
    let id = Uuid::now_v7();
    let request = json!({ "id": id, "projectId": story.project, "items": [with_file] });
    ok::<Value>(alm.post("/api/quotes", &request).await).await;
    let claimed = claim(alm, "mini", &["quote"]).await.unwrap();
    let result = json!({ "centicredits": [400], "referenceHashes": [hashes] });
    let done = json!({ "lease": claimed["lease"], "status": "succeeded", "result": result });
    ok::<Value>(alm.post(&format!("/api/worker/jobs/{id}"), &done).await).await;
    let approval = ask(alm, id, 400).await;
    decide(alm, approval, 400).await;
    approval
}

#[sqlx::test]
async fn a_clip_that_turns_silent_after_the_worker_has_it_never_goes_out() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let (original, small, silent) = ("0a".repeat(32), "0b".repeat(32), "0c".repeat(32));
    let mut take = 0_u8;
    let mut clip = async || {
        take += 1;
        asset(&alm, story.project, &[take; 9]).await
    };
    let submitting = json!({ "type": "submitting" });
    let refused = async |clip: Uuid, hashes: Value, change: Vec<Value>| {
        let approval = follows(&alm, clip, story, hashes).await;
        let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
        for (rev, fields) in (1..).zip(change) {
            alm.change(json!([patch(clip, rev, fields)])).await;
        }
        let answer = report(&alm, &claimed, submitting.clone()).await;
        assert_eq!(refusal(answer).await.0, "reference_changed");
        let (_, job) = jobs(&alm, approval).await.remove(0);
        assert_eq!(job["status"], "failed");
        assert_eq!(job["paid"]["state"], "failed");
        assert_eq!(job["paid"]["chargedCenticredits"], 0);
        assert_eq!(job["paid"]["referenceChanged"], true);
        assert_eq!(alm.data(approval).await["reservedCenticredits"], 0);
    };
    let turn = json!({ "silentOnly": true });
    let copied = json!({ "derived": { "proxy": silent } });

    // Its copy without sound isn't there yet, and then it is. The yes was to the one with sound.
    let of = |clip: Uuid, hash: &str| json!({ clip.to_string(): hash });
    let one = clip().await;
    refused(one, of(one, &original), vec![turn.clone()]).await;
    let one = clip().await;
    refused(one, of(one, &original), vec![turn.clone(), copied.clone()]).await;

    // One that is gone never goes either.
    let one = clip().await;
    let approval = follows(&alm, one, story, of(one, &small)).await;
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    alm.change(json!([delete(one, 1)])).await;
    let answer = report(&alm, &claimed, submitting.clone()).await;
    assert_eq!(refusal(answer).await.0, "reference_changed");
    let (_, job) = jobs(&alm, approval).await.remove(0);
    assert_eq!(job["paid"]["state"], "failed");
    assert_eq!(job["paid"]["referenceChanged"], true);

    // Priced as the copy without sound, it goes. So does one that has its sound.
    let one = clip().await;
    alm.change(json!([patch(one, 1, turn)])).await;
    alm.change(json!([patch(one, 2, copied)])).await;
    let approval = follows(&alm, one, story, of(one, &silent)).await;
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    ok::<Value>(report(&alm, &claimed, submitting.clone()).await).await;
    let error = json!({ "type": "unsent", "error": "No." });
    ok::<Value>(report(&alm, &claimed, error).await).await;
    let (_, job) = jobs(&alm, approval).await.remove(0);
    assert_eq!(job["paid"].get("referenceChanged"), None);
    let one = clip().await;
    let own = alm.data(one).await["sha256"].as_str().unwrap().to_owned();
    follows(&alm, one, story, of(one, &own)).await;
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    ok::<Value>(report(&alm, &claimed, submitting).await).await;
}

#[sqlx::test]
async fn a_take_whose_files_nobody_wrote_down_is_neither_priced_nor_sent() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let clip = asset(&alm, story.project, b"a clip").await;
    let mut with_file = item(alm.shot(story).await, "Turn");
    with_file["recipe"]["referenceAssetIds"] = json!([clip]);
    let id = Uuid::now_v7();
    let request = json!({ "id": id, "projectId": story.project, "items": [with_file] });
    ok::<Value>(alm.post("/api/quotes", &request).await).await;
    let claimed = claim(&alm, "mini", &["quote"]).await.unwrap();
    let done = json!({ "lease": claimed["lease"], "status": "succeeded", "result": { "centicredits": [400] } });
    let refused = alm.post(&format!("/api/worker/jobs/{id}"), &done).await;
    assert_eq!(refusal(refused).await.0, "invalid_data");

    // One that was approved before that was a rule: neither its quote nor its job says which file it is.
    let own = alm.data(clip).await["sha256"].clone();
    let result = json!({ "centicredits": [400], "referenceHashes": [{ clip.to_string(): own }] });
    let done = json!({ "lease": claimed["lease"], "status": "succeeded", "result": result });
    ok::<Value>(alm.post(&format!("/api/worker/jobs/{id}"), &done).await).await;
    let approval = ask(&alm, id, 400).await;
    decide(&alm, approval, 400).await;
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    for (what, from) in [
        ("$.input.referenceHashes", jobs(&alm, approval).await[0].0),
        ("$.result.referenceHashes", id),
    ] {
        sqlx::query("update entities set data = json_remove(data, $2) where id = $1")
            .bind(Id(from))
            .bind(what)
            .execute(&alm.db.writer)
            .await
            .unwrap();
    }
    let answer = report(&alm, &claimed, json!({ "type": "submitting" })).await;
    assert_eq!(refusal(answer).await.0, "reference_changed");
    let (_, job) = jobs(&alm, approval).await.remove(0);
    assert_eq!(job["paid"]["referenceChanged"], true);
    assert_eq!(job["paid"]["chargedCenticredits"], 0);
}

#[sqlx::test]
async fn a_prompt_is_priced_the_way_it_goes_out() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let line = json!({ "beatId": story.beat, "recipe": recipe(" - Hello ") });
    let id = Uuid::now_v7();
    let request = json!({ "id": id, "projectId": story.project, "items": [item(shot, "  @image1 turns \n"), line] });
    // Asking again with the same words is the same question.
    for _ in 0..2 {
        ok::<Value>(alm.post("/api/quotes", &request).await).await;
    }
    let data = alm.data(id).await;
    let prompt = |at: usize| data["input"]["items"][at]["recipe"]["prompt"].clone();
    assert_eq!(
        [prompt(0), prompt(1)],
        [json!("Shot: @image1 turns"), json!("Hello")]
    );
}

#[sqlx::test]
async fn what_a_filter_turned_down_is_only_tried_again_with_a_new_yes() {
    let alm = Alm::start().await;
    for (mood, word) in [
        (Mood::RefuseContent, "content_policy"),
        (Mood::TurnDown, "nsfw"),
    ] {
        let (story, shot, approval) = approved(&alm, 1, 2000).await;
        let provider = Provider::with(&[mood]);
        let job = work(&alm, &provider, Dies::Never).await.unwrap();
        let paid = alm.data(job).await["paid"].clone();
        assert_eq!(paid["moderation"], word);
        assert_eq!(paid["chargedCenticredits"], 0);
        assert_eq!(alm.data(approval).await["spentCenticredits"], 0);
        assert_eq!(takes(&alm, shot).await[0]["status"], "failed");

        // There is room for the same thing, for other words and for another model, and none of them goes on that yes.
        let path = format!("/api/approvals/{approval}/jobs");
        let mut elsewhere = item(shot, "Turn");
        elsewhere["recipe"]["model"] = json!("another reel");
        for again in [item(shot, "Turn"), item(shot, "Turn around"), elsewhere] {
            let more = quote(&alm, story.project, std::slice::from_ref(&again), 100).await;
            let body = json!({ "quoteId": more });
            for refused in [
                alm.post_as("scout", &path, &body).await,
                alm.post(&path, &body).await,
            ] {
                assert_eq!(refusal(refused).await.0, "needs_approval");
            }
            // Asking the director is the way.
            let asked = ask(&alm, more, 100).await;
            assert!(work(&alm, &provider, Dies::Never).await.is_none());
            let no = json!({ "decision": "declined" });
            ok::<Value>(
                alm.post(&format!("/api/approvals/{asked}/decide"), &no)
                    .await,
            )
            .await;
        }
        // Another shot of the same yes isn't held up by it.
        let more = quote(&alm, story.project, &[item(shot, "Turn slowly")], 100).await;
        let asked = ask(&alm, more, 500).await;
        decide(&alm, asked, 500).await;
        assert!(work(&alm, &provider, Dies::Never).await.is_some());
        // That yes came after the no, so it also pays for one more.
        let more = quote(&alm, story.project, &[item(shot, "Turn back")], 100).await;
        let path = format!("/api/approvals/{asked}/jobs");
        ok::<Value>(alm.post(&path, &json!({ "quoteId": more })).await).await;
        assert!(work(&alm, &provider, Dies::Never).await.is_some());
    }
}

#[sqlx::test]
async fn only_what_was_priced_goes_out_word_for_word_and_file_by_file() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let submitting = json!({ "type": "submitting" });
    let (small, again) = ("0b".repeat(32), "0d".repeat(32));

    // Its small copy was made again after the yes, so another file would go.
    let clip = asset(&alm, story.project, b"a clip with a copy").await;
    let copied = |hash: &str| json!({ "derived": { "proxy": hash } });
    alm.change(json!([patch(clip, 1, copied(&small))])).await;
    let approval = follows(&alm, clip, story, json!({ clip.to_string(): small })).await;
    let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
    alm.change(json!([patch(clip, 2, copied(&again))])).await;
    let answer = report(&alm, &claimed, submitting.clone()).await;
    assert_eq!(refusal(answer).await.0, "reference_changed");
    let (_, job) = jobs(&alm, approval).await.remove(0);
    assert_eq!(job["paid"]["chargedCenticredits"], 0);
    assert_eq!(job["paid"]["referenceChanged"], true);

    // Nothing from outside can change a job. If something in ALM ever did, it still wouldn't be sent.
    for (what, value) in [
        ("$.input.recipe.prompt", "Turn into somebody else"),
        ("$.input.recipe.model", "a dearer reel"),
        ("$.input.recipe.params.duration", "30"),
        ("$.input.referenceHashes.x", "0a"),
    ] {
        let (_, _, approval) = approved(&alm, 1, 400).await;
        let claimed = claim(&alm, "mini", &["generate"]).await.unwrap();
        let (id, _) = jobs(&alm, approval).await.remove(0);
        let what = what.replace(".x", &format!(".{:?}", clip.to_string()));
        sqlx::query("update entities set data = json_insert(json_remove(data, $2), '$.input.referenceHashes', json('{}')) where id = $1")
            .bind(Id(id))
            .bind(&what)
            .execute(&alm.db.writer)
            .await
            .unwrap();
        sqlx::query("update entities set data = json_set(data, $2, $3) where id = $1")
            .bind(Id(id))
            .bind(&what)
            .bind(value)
            .execute(&alm.db.writer)
            .await
            .unwrap();
        let answer = report(&alm, &claimed, submitting.clone()).await;
        assert_eq!(refusal(answer).await.0, "reference_changed", "{what}");
        assert_eq!(alm.data(id).await["paid"]["state"], "failed");
    }
}
