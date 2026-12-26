//! A provider that costs nothing and misbehaves on request, and a worker that drives it through
//! the same endpoints as the real one.

use std::collections::VecDeque;
use std::sync::Mutex;

use reqwest::{Response, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::harness::{Alm, ok};
use crate::media::{file, upload};

/// What the provider does with one job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mood {
    /// Makes the take and charges this much.
    Charge(u64),
    /// Takes the job, and its answer never reaches the worker.
    LoseReply,
    /// Says no before it takes the job.
    RefuseContent,
    /// Takes the job, fails, and gives the credits back.
    Refund,
    /// Takes the job, and its filter turns down what came of it.
    TurnDown,
}

/// Where a worker dies. `Never` finishes the job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Dies {
    BeforeAsking,
    AfterAsking,
    AfterSending,
    AfterItsId,
    AfterUploading,
    Never,
}

/// What a worker hears back from a submission.
enum Reply {
    No(&'static str),
    Nothing,
    Took(String, Mood),
}

#[derive(Debug, Default)]
pub(crate) struct Provider {
    /// What it does with the next jobs. When this runs out it charges what it quoted.
    pub(crate) moods: Mutex<VecDeque<Mood>>,
    /// The ALM job behind each submission it got.
    pub(crate) submissions: Mutex<Vec<Uuid>>,
}

impl Provider {
    pub(crate) fn with(moods: &[Mood]) -> Self {
        Self {
            moods: Mutex::new(moods.iter().copied().collect()),
            submissions: Mutex::default(),
        }
    }

    pub(crate) fn submissions(&self) -> usize {
        self.submissions.lock().unwrap().len()
    }

    /// The call that costs money.
    fn submit(&self, job: Uuid, quote: u64) -> Reply {
        let mood = self.moods.lock().unwrap().pop_front();
        let mood = mood.unwrap_or(Mood::Charge(quote));
        if mood == Mood::RefuseContent {
            return Reply::No("The provider won't make this one.");
        }
        self.submissions.lock().unwrap().push(job);
        if mood == Mood::LoseReply {
            return Reply::Nothing;
        }
        Reply::Took(format!("fake-{job}"), mood)
    }
}

/// Asks for a job. The server says when there is none, so `None` never means that it was slow.
pub(crate) async fn claim(alm: &Alm, worker: &str, types: &[&str]) -> Option<Value> {
    let body = json!({ "worker": worker, "types": types });
    let response = alm.post("/api/worker/claim", &body).await;
    if response.status() == StatusCode::NO_CONTENT {
        return None;
    }
    Some(ok(response).await)
}

pub(crate) async fn report(alm: &Alm, claimed: &Value, step: Value) -> Response {
    let job = claimed["job"]["id"].as_str().unwrap();
    let body = json!({ "lease": claimed["lease"], "step": step });
    alm.post_as("mini", &format!("/api/worker/jobs/{job}/paid"), &body)
        .await
}

/// Claims one paid job and works on it until it is over or the worker dies. Returns the job's id,
/// or nothing when there was no job to take.
pub(crate) async fn work(alm: &Alm, provider: &Provider, dies: Dies) -> Option<Uuid> {
    let claimed = claim(alm, "mini", &["generate"]).await?;
    let paid = &claimed["job"]["data"]["paid"];
    let job: Uuid = serde_json::from_value(claimed["job"]["id"].clone()).unwrap();
    if dies == Dies::BeforeAsking {
        return Some(job);
    }
    let quote = paid["quoteCenticredits"].as_u64().unwrap();
    let mood = if paid["state"] == "submitted" {
        // Another worker sent it and died, so only follow up.
        assert_eq!(paid["providerJobId"], format!("fake-{job}"));
        Mood::Charge(quote)
    } else {
        let asked = report(alm, &claimed, json!({ "type": "submitting" })).await;
        if asked.status() != StatusCode::OK || dies == Dies::AfterAsking {
            return Some(job);
        }
        match provider.submit(job, quote) {
            Reply::No(why) => {
                let step =
                    json!({ "type": "unsent", "error": why, "moderation": "content_policy" });
                ok::<Value>(report(alm, &claimed, step).await).await;
                return Some(job);
            }
            Reply::Nothing => {
                let step = json!({ "type": "unclear", "error": "The provider never answered." });
                ok::<Value>(report(alm, &claimed, step).await).await;
                return Some(job);
            }
            Reply::Took(id, mood) => {
                if dies == Dies::AfterSending {
                    return Some(job);
                }
                let step = json!({ "type": "accepted", "providerJobId": id });
                if report(alm, &claimed, step).await.status() != StatusCode::OK {
                    return Some(job);
                }
                mood
            }
        }
    };
    if dies == Dies::AfterItsId {
        return Some(job);
    }
    finish(alm, &claimed, (job, mood), dies).await;
    Some(job)
}

async fn finish(alm: &Alm, claimed: &Value, (job, mood): (Uuid, Mood), dies: Dies) {
    let step = match mood {
        Mood::Charge(charged) => {
            let bytes = job.to_string();
            let take = upload(alm, &file(bytes.as_bytes()), bytes.as_bytes()).await;
            if dies == Dies::AfterUploading {
                return;
            }
            json!({
                "type": "settled", "outcome": "succeeded", "chargedCenticredits": charged,
                "result": { "assetId": take["assetId"] }
            })
        }
        Mood::TurnDown => json!({
            "type": "settled", "outcome": "refunded", "chargedCenticredits": 0,
            "error": "The provider's filter turned this one down.", "moderation": "nsfw"
        }),
        Mood::Refund | Mood::LoseReply | Mood::RefuseContent => json!({
            "type": "settled", "outcome": "refunded", "chargedCenticredits": 0,
            "error": "The provider failed and gave the credits back."
        }),
    };
    // The answer gets lost now and then, so a worker reports twice.
    for _ in 0..2 {
        let status = report(alm, claimed, step.clone()).await.status();
        assert!(
            status == StatusCode::OK || status == StatusCode::CONFLICT,
            "{status}"
        );
    }
}
