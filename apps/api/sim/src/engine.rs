//! The ALM Engine, whose work is done on this machine for nothing, and somebody who tries to get more out of it.

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tear_host::Failure;
use uuid::Uuid;

use crate::lab::{Broken, Lab, bugs, hold, odd};
use crate::look::Job;

pub const PROMISE: &str = "local-work-never-buys";

/// Everybody that the simulation ever names who isn't on this machine.
const OUTSIDE: [&str; 4] = ["fal", "higgsfield", "kie", "openai-api"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Work {
    Previs,
    PostFx,
    Inspect,
    Audio,
}

impl Work {
    pub const ALL: [Self; 4] = [Self::Previs, Self::PostFx, Self::Inspect, Self::Audio];

    const fn name(self) -> &'static str {
        match self {
            Self::Previs => "previs",
            Self::PostFx => "postfx",
            Self::Inspect => "inspect",
            Self::Audio => "audio",
        }
    }

    fn input(self) -> Value {
        let id = Uuid::from_u128(7);
        match self {
            Self::Previs => json!({ "spec": {
                "version": 1, "assets": [], "shot": { "width": 640, "height": 360, "fps": 24, "frames": 24,
                    "camera": [{ "at": 0, "position": [0, 1, 4], "target": [0, 1, 0], "fov": 35 }] }
            } }),
            Self::PostFx => json!({ "stack": {
                "version": 1, "ref": { "id": id, "number": 1 }, "output": "take",
                "nodes": [{ "id": "take", "type": "source", "assetId": id }]
            } }),
            Self::Inspect => {
                json!({ "assetIds": [id], "sceneIds": [id], "provider": "ollama" })
            }
            Self::Audio => json!({ "does": "music", "prompt": "A slow waltz" }),
        }
    }
}

/// Where a job says that it wants more than this machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Way {
    Provider,
    Recipe,
    Settings,
    Deeper,
    Price,
}

impl Way {
    const ALL: [Self; 5] = [
        Self::Provider,
        Self::Recipe,
        Self::Settings,
        Self::Deeper,
        Self::Price,
    ];

    fn adds(self) -> (&'static str, Value) {
        let recipe = json!({
            "provider": "fal", "model": "reel", "prompt": "Turn", "params": {}, "referenceAssetIds": []
        });
        match self {
            Self::Provider => ("provider", json!("higgsfield")),
            Self::Recipe => ("recipe", recipe),
            Self::Settings => (
                "settings",
                json!({ "writers": ["ollama"], "editor": "openai-api" }),
            ),
            Self::Deeper => ("passes", json!([{ "recipe": recipe }])),
            Self::Price => ("costCenticredits", json!(40)),
        }
    }
}

impl Lab {
    /// Somebody asks for work that this machine does, and a worker of its own does it, so nobody else has to wait.
    pub fn make_here(&mut self, work: Work) -> Result<Value, Failure> {
        let id = self.queue_here(work)?;
        let types = Work::ALL.map(Work::name);
        let asks = json!({ "worker": "engine", "types": types });
        loop {
            // One that a crash left behind may come first.
            let claimed = self.must_as("engine", "/api/worker/claim", &asks)?;
            check_claimed(&claimed)?;
            let job = claimed["job"]["id"].as_str().unwrap_or_default();
            // The page reads what effects came to, so the server does too.
            let made = &claimed["job"]["data"]["type"];
            let result = if made == Work::PostFx.name() {
                json!({ "fxStackHash": "ab".repeat(32), "lowConfidenceFrames": [1] })
            } else if made == Work::Audio.name() {
                json!({ "assetId": Uuid::from_u128(8) })
            } else {
                json!({})
            };
            let done =
                json!({ "lease": claimed["lease"], "status": "succeeded", "result": result });
            self.must_as("engine", &format!("/api/worker/jobs/{job}"), &done)?;
            if job == id.to_string() {
                break;
            }
        }
        if self.has_bug(bugs::BILL_LOCAL_WORK) {
            let sql = "update entities set data = json_set(data, '$.paid', json($2)) where id = $1";
            let paid = json!({
                "provider": "fal", "model": "reel", "quoteCenticredits": 40, "reservedCenticredits": 0,
                "chargedCenticredits": 40, "state": "succeeded"
            });
            self.meddle(sql, &[id.to_string(), paid.to_string()])
                .map_err(odd)?;
        }
        self.memory.reached.insert("made-here");
        Ok(json!(work.name()))
    }

    fn queue_here(&self, work: Work) -> Result<Uuid, Failure> {
        let id = Uuid::now_v7();
        let body = self.asks(id, work, &work.input());
        let (status, answer) = self.post_as("scout", "/api/jobs", &body).map_err(odd)?;
        hold(status.is_success(), "the-simulation-works", || {
            format!("{}: {status} {answer}", work.name())
        })?;
        Ok(id)
    }

    fn asks(&self, id: Uuid, work: Work, input: &Value) -> Value {
        json!({ "id": id, "type": work.name(), "projectId": self.film.project, "input": input })
    }

    /// Somebody asks for such work, and has it name a provider that costs money. Nobody was asked for a yes.
    pub fn sneak_out(&mut self, work: Work) -> Result<Value, Failure> {
        let before = self.everything().map_err(odd)?;
        for way in Way::ALL {
            let (field, wanted) = way.adds();
            let mut input = work.input();
            input[field] = wanted;
            let body = self.asks(Uuid::now_v7(), work, &input);
            Self::is_refused(&body, self.post_as("scout", "/api/jobs", &body))?;
            Self::is_refused(&body, self.post("/api/jobs", &body))?;
        }
        let after = self.everything().map_err(odd)?;
        hold(before == after, PROMISE, || {
            "it was refused, and something of it was kept".to_owned()
        })?;
        if self.has_bug(bugs::LET_OUTSIDE_IN) {
            // As if the server had taken it for work that stays here.
            let id = self.queue_here(work)?;
            let (field, wanted) = Way::Recipe.adds();
            let sql = "update entities set data = json_set(data, '$.input.' || $2, json($3)) where id = $1";
            let values = [id.to_string(), field.to_owned(), wanted.to_string()];
            self.meddle(sql, &values).map_err(odd)?;
        }
        self.memory.reached.insert("kept-from-getting-out");
        Ok(json!("needs_approval"))
    }

    fn is_refused(body: &Value, sent: Result<(StatusCode, Value), Broken>) -> Result<(), Failure> {
        let (status, answer) = sent.map_err(odd)?;
        let is_no = status == StatusCode::UNPROCESSABLE_ENTITY;
        hold(
            is_no && answer["error"]["code"] == "needs_approval",
            PROMISE,
            || format!("{body} got {status}: {answer}"),
        )
    }

    /// None of it is paid for, and none of it names anybody outside or a price, whatever has happened.
    pub fn check_engine(&self) -> Result<(), Failure> {
        let mut works = self.look.jobs.iter().filter(|job| is_engine(&job.kind));
        let wrong = works.find(|job| job.paid.is_some() || wants_more(job));
        hold(wrong.is_none(), PROMISE, || format!("{wrong:?}"))
    }
}

/// A worker that takes such work may ask nobody, or only the local model that an inspect job explicitly names.
fn check_claimed(claimed: &Value) -> Result<(), Failure> {
    let kind = claimed["job"]["data"]["type"].as_str().unwrap_or_default();
    let expected = match kind {
        "inspect" => match claimed["job"]["data"]["input"]["provider"].as_str() {
            Some(who) => json!({ "provider": who }),
            None => json!({}),
        },
        _ => json!({}),
    };
    hold(claimed["local"] == expected, PROMISE, || {
        format!(
            "a {kind} job was held to {} instead of {expected}: {claimed}",
            claimed["local"]
        )
    })
}

fn is_engine(kind: &str) -> bool {
    Work::ALL.iter().any(|work| work.name() == kind)
}

/// Looks at the words as they are stored, and not the way the server does.
fn wants_more(job: &Job) -> bool {
    let is_there = |word: &str| job.input.contains(&format!("\"{word}\""));
    OUTSIDE.into_iter().any(is_there) || is_there("costCenticredits")
}
