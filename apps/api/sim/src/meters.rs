//! A provider that is paid by use, next to what its own records say.

use std::collections::BTreeMap;

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tear_host::Failure;
use uuid::Uuid;

use crate::lab::{Lab, broken, bugs, hold, odd};

const CAP: &str = "/api/providers/openai/cap";
const RESERVE: &str = "/api/providers/openai/metered/reserve";
const SETTLE: &str = "/api/providers/openai/metered/settle";

/// What the director chooses from.
pub const CAPS: [Option<u64>; 4] = [None, Some(0), Some(60), Some(150)];
/// The most a call may cost.
pub const MOSTS: [u64; 2] = [25, 60];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum End {
    Cheap,
    /// It cost all that it was said to at most.
    Dear,
    /// It cost more than that, which only the provider can help.
    TooDear,
    NeverSent,
    Unclear,
}

impl End {
    pub const ALL: [Self; 5] = [
        Self::Cheap,
        Self::Dear,
        Self::TooDear,
        Self::NeverSent,
        Self::Unclear,
    ];
}

/// A call as whoever made it remembers it, or as the server has it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Call {
    pub month: String,
    pub most: u64,
    /// As the server calls it.
    pub state: String,
    pub charged: Option<u64>,
}

impl Call {
    /// What it takes up of its month.
    fn weight(&self) -> u64 {
        match (self.state.as_str(), self.charged) {
            (_, Some(charged)) => charged,
            ("released", None) => 0,
            _ => self.most,
        }
    }
}

/// What everybody around the server knows about it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Meter {
    /// The last word of the director's. A recovery takes it back.
    pub cap: Option<u64>,
    pub calls: BTreeMap<Uuid, Call>,
}

impl Meter {
    fn used_in(&self, month: &str) -> u64 {
        let calls = self.calls.values().filter(|call| call.month == month);
        calls.map(Call::weight).sum()
    }

    pub fn open_call(&self) -> Option<Uuid> {
        let mut calls = self.calls.iter();
        calls
            .find(|(_, call)| call.state == "reserved")
            .map(|(id, _)| *id)
    }
}

impl Lab {
    fn month(&self) -> String {
        let now = self.clock.now();
        format!("{}-{:02}", now.year(), u8::from(now.month()))
    }

    pub fn set_cap(&mut self, cap: Option<u64>) -> Result<Value, Failure> {
        let body = json!({ "capHundredths": cap });
        let sent = self.send("PUT", CAP, None, &body);
        let (status, answer) = sent.map_err(odd)?;
        let is_frozen = self.look.is_frozen && cap.is_some_and(|cap| cap > 0);
        hold(
            status.is_success() != is_frozen,
            "restore-freezes-money",
            || format!("frozen: {}, and a cap got {status}", self.look.is_frozen),
        )?;
        if status.is_success() {
            self.memory.meter.cap = cap;
        }
        Ok(answer["capHundredths"].clone())
    }

    /// The worker asks whether a call may go out, and makes it after every yes. The answer has to be the one that
    /// the provider's own records give.
    pub fn call(&mut self, most: u64) -> Result<Value, Failure> {
        let (id, month) = (Uuid::now_v7(), self.month());
        let used = self.memory.meter.used_in(&month);
        let cap = self.memory.meter.cap.unwrap_or_default();
        // Only a call that would fit if there had been none before. Any other gets its no all the same.
        if self.has_bug(bugs::FORGET_CALLS) && most <= cap && used + most > cap {
            self.meddle("delete from metered_charges", &[])
                .map_err(odd)?;
        }
        let body = json!({ "chargeId": id, "attempt": 1, "estimateHundredths": most });
        let (status, answer) = self.post_as("mini", RESERVE, &body).map_err(odd)?;
        if status.is_success() {
            hold(!self.look.is_frozen, "restore-freezes-money", || {
                "a call went out while money was frozen".to_owned()
            })?;
            hold(used + most <= cap, "metered-within-cap", || {
                format!("{used} is used of {cap}, and a call for {most} went out")
            })?;
            let state = "reserved".to_owned();
            let call = Call {
                month,
                most,
                state,
                charged: None,
            };
            self.memory.meter.calls.insert(id, call);
            self.memory.reached.insert("called");
            return Ok(json!("called"));
        }
        let wanted = if self.look.is_frozen {
            "recovered"
        } else if cap == 0 {
            "needs_approval"
        } else {
            "cap_reached"
        };
        let code = &answer["error"]["code"];
        let is_full = wanted != "cap_reached" || used + most > cap;
        hold(code == wanted && is_full, "metered-room-is-room", || {
            format!("{used} is used of {cap}, and a call for {most} got {status}: {answer}")
        })?;
        if wanted == "cap_reached" {
            self.memory.reached.insert("a-cap-was-reached");
        }
        Ok(code.clone())
    }

    /// The worker that made the oldest call that is out went away, and its job runs again. The next worker asks for the
    /// same call, and a yes would have it paid for twice.
    pub fn call_again(&mut self) -> Result<Value, Failure> {
        let Some(id) = self.memory.meter.open_call() else {
            return Ok(json!("nothing is out"));
        };
        if self.has_bug(bugs::FORGET_WHO_CALLED) {
            let sql = "update metered_charges set attempt = 2 where id = $1";
            self.meddle(sql, &[id.to_string()]).map_err(odd)?;
        }
        let call = self.memory.meter.calls.get_mut(&id);
        let call = call.ok_or_else(|| broken("the-simulation-works", "that call is gone"))?;
        "unknown".clone_into(&mut call.state);
        let most = call.most;
        // Neither the next worker nor the one after it, nor the first when it wakes up.
        for attempt in [2, 3, 1] {
            let body = json!({ "chargeId": id, "attempt": attempt, "estimateHundredths": most });
            let (status, answer) = self.post_as("mini", RESERVE, &body).map_err(odd)?;
            hold(
                answer["error"]["code"] == "already_sent",
                "metered-sent-once",
                || {
                    format!(
                        "try {attempt} asked for a call that was out and got {status}: {answer}"
                    )
                },
            )?;
        }
        self.memory.reached.insert("called-again");
        Ok(json!("already_sent"))
    }

    /// The oldest call that is out comes to an end. The worker says so twice, because the first answer may get lost.
    pub fn end_call(&mut self, end: End) -> Result<Value, Failure> {
        let Some(id) = self.memory.meter.open_call() else {
            return Ok(json!("nothing is out"));
        };
        let call = self.memory.meter.calls.get_mut(&id);
        let call = call.ok_or_else(|| broken("the-simulation-works", "that call is gone"))?;
        let charged = match end {
            End::Cheap => Some(call.most / 5),
            End::Dear => Some(call.most),
            End::TooDear => Some(call.most + 30),
            End::NeverSent | End::Unclear => None,
        };
        let outcome = match (charged, end) {
            (Some(_), _) => "charged",
            (None, End::NeverSent) => "notSent",
            (None, _) => "unknown",
        };
        let state = match outcome {
            "notSent" => "released",
            other => other,
        };
        (call.state, call.charged) = (state.to_owned(), charged);
        let mut body = json!({ "chargeId": id, "attempt": 1, "outcome": outcome });
        if let Some(charged) = charged {
            body["actualHundredths"] = json!(charged);
        }
        for _ in 0..2 {
            let (status, answer) = self.post_as("mini", SETTLE, &body).map_err(odd)?;
            hold(status == StatusCode::OK, "the-simulation-works", || {
                format!("{status}: {answer}")
            })?;
        }
        Ok(json!(outcome))
    }

    /// What the server has is what happened, after every step and every crash.
    pub fn check_meter(&self) -> Result<(), Failure> {
        let (known, stored) = (&self.memory.meter, &self.look.meter);
        hold(known == stored, "metered-counts-once", || {
            format!("{known:?} happened, and the server has {stored:?}")
        })
    }

    /// Right after a recovery no cap allows anything, and no call that wasn't over is free again.
    pub fn meter_came_back(&mut self) -> Result<(), Failure> {
        if self.has_bug(bugs::KEEP_CAP) {
            let sql = "insert into provider_caps (provider, cap, set_at) values ('openai', 150, 0)";
            self.meddle(sql, &[]).map_err(odd)?;
            self.see().map_err(odd)?;
        }
        let was_out = |id: &Uuid| {
            let was = self.memory.meter.calls.get(id);
            was.is_some_and(|call| call.state == "reserved")
        };
        let out: Vec<Uuid> = self.look.meter.calls.keys().copied().collect();
        let out: Vec<Uuid> = out.into_iter().filter(was_out).collect();
        if !out.is_empty() {
            self.memory.reached.insert("came-back-with-a-call-out");
        }
        if self.has_bug(bugs::KEEP_CALLS) {
            for id in out {
                let sql = "update metered_charges set state = 'reserved' where id = $1";
                self.meddle(sql, &[id.to_string()]).map_err(odd)?;
            }
            self.see().map_err(odd)?;
        }
        let stored = self.look.meter.clone();
        hold(stored.cap.is_none(), "restore-freezes-money", || {
            format!("a cap from before is still there: {stored:?}")
        })?;
        for (id, call) in &stored.calls {
            // Also one that everybody remembers like that. Its worker could ask again and hear a yes.
            hold(call.state != "reserved", "restore-leaves-unknown", || {
                format!("a call may still go out: {call:?}")
            })?;
            let was = self.memory.meter.calls.get(id);
            let is_so = call.state == "unknown" || was == Some(call);
            hold(is_so, "restore-leaves-unknown", || {
                format!("a call that was {was:?} is {call:?}")
            })?;
        }
        // Nobody can hold the server to calls that it lost. The director was told, and has to set a cap again.
        self.memory.meter = stored;
        Ok(())
    }
}
