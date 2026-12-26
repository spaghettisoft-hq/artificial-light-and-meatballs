//! What somebody can do next, and what the server has to say to it.

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tear_host::Failure;
use uuid::Uuid;

use crate::disk::Harm;
use crate::engine::Work;
use crate::lab::{Bill, Broken, Held, LEASE, Lab, Quote, Stage, Typed, broken, bugs, hold, odd};
use crate::look::uuid;
use crate::meters::End;

const SOON: u64 = 20;
const LEASE_IS_OVER: u64 = 61;
const BACKUP_IS_DUE: u64 = 15 * 60;
const APPROVALS_RUN_OUT: u64 = 8 * 24 * 60 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op")]
pub enum Act {
    /// The director writes in a line.
    Type {
        beat: usize,
    },
    /// Time goes on, and the server does what is due.
    Wait {
        seconds: u64,
    },
    /// The server dies and starts again.
    Kill,
    CrashInBackup {
        steps: u32,
    },
    /// Its file breaks while it is down.
    Damage {
        harm: Harm,
    },
    CrashInRecovery {
        harm: Harm,
        steps: u32,
    },
    SpoilBackup,
    Acknowledge,

    /// Somebody asks for a price, and the worker finds it out.
    Price {
        shot: usize,
        price: u64,
    },
    /// An agent asks the director to pay the oldest price.
    AskToPay,
    Decide {
        yes: bool,
    },
    /// An agent adds the oldest price to what the director approved.
    AddToApproval,
    /// An agent tries everything that only the director may do.
    AgentOversteps,
    /// The director says what an unclear job cost.
    Settle {
        charge: u64,
    },
    /// The director lets a provider go on that charged too much.
    LetGoOn,

    /// The director says what the provider that is paid by use may spend in a month.
    SetCap {
        cap: Option<u64>,
    },
    /// A worker asks whether a call to it may go out, and makes it when it hears a yes.
    Call {
        most: u64,
    },
    EndCall {
        end: End,
    },
    /// Its worker went away while a call was out, and the next one asks for the same call.
    CallAgain,

    /// Somebody has the ALM Engine do something, and a worker does it for nothing.
    MakeHere {
        work: Work,
    },
    /// Somebody has such work name a provider that costs money, in every way there is.
    SneakOut {
        work: Work,
    },

    /// Free work.
    Queue,
    Stop,
    Claim {
        who: usize,
    },
    Renew {
        who: usize,
    },
    Finish {
        who: usize,
        well: bool,
    },
    /// A worker asks to send a job, and sends it when it hears a yes.
    Send {
        who: usize,
        hears: bool,
    },
    /// The provider said which job it is.
    Name {
        who: usize,
    },
    Bill {
        who: usize,
        cost: Cost,
    },
    /// The provider's filter turns down what came of it, and it costs nothing.
    TurnDown {
        who: usize,
    },
    LoseTrack {
        who: usize,
    },
    NeverSent {
        who: usize,
    },
    /// A worker goes away without a word, and forgets what it had.
    Die {
        who: usize,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Cost {
    Nothing,
    AsQuoted,
    More,
}

pub const WAITS: [u64; 4] = [SOON, LEASE_IS_OVER, BACKUP_IS_DUE, APPROVALS_RUN_OUT];

impl Lab {
    /// Does one thing. Anything that breaks a promise at once is found here, and the rest in `promises`.
    pub fn act(&mut self, act: Act) -> Result<Value, Failure> {
        let done = match act {
            Act::Type { beat } => self.write(beat),
            Act::Wait { seconds } => self.wait(seconds),
            Act::Kill => self.crash().map(|()| json!("again")),
            Act::CrashInBackup { steps } => self.crash_in_backup(steps).map(|()| json!("again")),
            Act::Damage { harm } => self.damage(harm, None).map(|()| self.came_from()),
            Act::CrashInRecovery { harm, steps } => {
                self.damage(harm, Some(steps)).map(|()| self.came_from())
            }
            Act::SpoilBackup => self.spoil().map(|()| json!("spoiled")),
            Act::Acknowledge => self.acknowledge(),
            Act::Price { shot, price } => self.price(shot, price),
            Act::AskToPay => self.ask_to_pay(),
            Act::Decide { yes } => self.decide(yes),
            Act::AddToApproval => self.add_to_approval(),
            Act::AgentOversteps => self.overstep(),
            Act::Settle { charge } => self.settle(charge),
            Act::LetGoOn => self.let_go_on(),
            Act::SetCap { cap } => self.set_cap(cap),
            Act::Call { most } => self.call(most),
            Act::EndCall { end } => self.end_call(end),
            Act::CallAgain => self.call_again(),
            Act::MakeHere { work } => self.make_here(work),
            Act::SneakOut { work } => self.sneak_out(work),
            Act::Queue => self.queue(),
            Act::Stop => self.stop_job(),
            Act::Claim { who } => self.claim(who),
            Act::Renew { who } => self.renew(who),
            Act::Finish { who, well } => self.finish(who, well),
            Act::Send { who, hears } => self.send_out(who, hears),
            Act::Name { who } => self.name(who),
            Act::Bill { who, cost } => self.bill(who, cost),
            Act::TurnDown { who } => self.turn_down(who),
            Act::LoseTrack { who } => {
                self.last_word(who, &json!({ "type": "unclear", "error": "No answer." }))
            }
            Act::NeverSent { who } => {
                self.last_word(who, &json!({ "type": "unsent", "error": "No disk space." }))
            }
            Act::Die { who } => {
                self.memory.workers[who] = None;
                Ok(json!("gone"))
            }
        }?;
        self.see().map_err(odd)?;
        self.check_backups()?;
        self.check_quarantine()?;
        Ok(done)
    }

    fn came_from(&self) -> Value {
        json!({ "epoch": self.look.epoch, "seq": self.look.seq })
    }

    /// The director asks the server for something that it has to do.
    fn must(&self, path: &str, body: &Value) -> Result<Value, Failure> {
        Self::done(path, self.post(path, body))
    }

    /// The same from an agent or a worker.
    pub fn must_as(&self, agent: &str, path: &str, body: &Value) -> Result<Value, Failure> {
        Self::done(path, self.post_as(agent, path, body))
    }

    fn done(path: &str, sent: Result<(StatusCode, Value), Broken>) -> Result<Value, Failure> {
        let (status, answer) = sent.map_err(odd)?;
        hold(status.is_success(), "the-simulation-works", || {
            format!("{path}: {status} {answer}")
        })?;
        Ok(answer)
    }

    /// Asks for something that it may refuse for one of these reasons. Says whether it did it.
    fn may(
        &self,
        agent: Option<&str>,
        path: &str,
        body: &Value,
        reasons: &[&str],
    ) -> Result<Result<Value, String>, Failure> {
        let sent = match agent {
            Some(agent) => self.post_as(agent, path, body),
            None => self.post(path, body),
        };
        let (status, answer) = sent.map_err(odd)?;
        if status.is_success() {
            return Ok(Ok(answer));
        }
        let code = answer["error"]["code"].as_str().unwrap_or_default();
        hold(reasons.contains(&code), "the-simulation-works", || {
            format!("{path}: {status} {answer}")
        })?;
        Ok(Err(code.to_owned()))
    }

    fn write(&mut self, beat: usize) -> Result<Value, Failure> {
        let beat = self.film.beats[beat];
        let (rev, _) = self.look.lines[&beat];
        self.memory.words += 1;
        let text = format!("take {}", self.memory.words);
        let change = Uuid::now_v7();
        let body = json!({ "id": change, "label": "Typing", "ops": [
            { "op": "patch", "id": beat, "baseRev": rev, "patch": { "line": text } }
        ]});
        let answer = self.must("/api/changes", &body)?;
        self.memory.typed.push(Typed {
            change,
            beat,
            text: text.clone(),
            seq: answer["seq"].as_i64().unwrap_or_default(),
        });
        Ok(json!(text))
    }

    fn wait(&mut self, seconds: u64) -> Result<Value, Failure> {
        let more = std::time::Duration::from_secs(seconds);
        self.clock.set(self.clock.now() + more);
        self.tick().map_err(odd)?;
        Ok(json!(seconds))
    }

    fn acknowledge(&mut self) -> Result<Value, Failure> {
        let body = json!({ "epoch": self.look.epoch });
        let answer = self.must("/api/recovery/acknowledge", &body)?;
        hold(answer["recovery"].is_null(), "restore-never-silent", || {
            answer.to_string()
        })?;
        Ok(json!("seen"))
    }

    // The director, an agent and money

    fn price(&mut self, shot: usize, price: u64) -> Result<Value, Failure> {
        let shot = self.film.shots[shot];
        let id = Uuid::now_v7();
        let recipe = json!({
            "provider": "fake", "model": "reel", "prompt": "Turn", "params": {}, "referenceAssetIds": []
        });
        let body = json!({
            "id": id, "projectId": self.film.project, "items": [{ "shotId": shot, "recipe": recipe }]
        });
        if let Err(code) = self.may(None, "/api/quotes", &body, &["unsettled"])? {
            hold(self.look.has_unknown(shot), "the-simulation-works", || {
                "nothing about that shot is unclear".to_owned()
            })?;
            return Ok(json!(code));
        }
        let asks = json!({ "worker": "pricer", "types": ["quote"] });
        loop {
            // One that a crash left behind may come first.
            let claimed = self.must_as("pricer", "/api/worker/claim", &asks)?;
            let job = claimed["job"]["id"].clone();
            let result = json!({ "centicredits": [price] });
            let done =
                json!({ "lease": claimed["lease"], "status": "succeeded", "result": result });
            let path = format!("/api/worker/jobs/{}", job.as_str().unwrap_or_default());
            self.must_as("pricer", &path, &done)?;
            if job == json!(id) {
                break;
            }
        }
        self.memory.quotes.push(Quote { id, shot, price });
        Ok(json!(price))
    }

    /// While money is frozen, nothing else but that may be the answer.
    fn hold_frozen(&mut self, answer: &Result<Value, String>) -> Result<(), Failure> {
        let is_refused = matches!(answer, Err(code) if code == "recovered");
        hold(
            is_refused == self.look.is_frozen,
            "restore-freezes-money",
            || {
                format!(
                    "frozen: {}, and the answer was {answer:?}",
                    self.look.is_frozen
                )
            },
        )?;
        if is_refused {
            self.memory.reached.insert("money-was-frozen");
        }
        Ok(())
    }

    fn ask_to_pay(&mut self) -> Result<Value, Failure> {
        let quote = self.memory.quotes[0].clone();
        let body = json!({
            "id": Uuid::now_v7(), "quoteId": quote.id, "capCenticredits": quote.price + 50, "reason": "A face"
        });
        let reasons = ["recovered", "unsettled", "quote_used"];
        let asked = self.may(Some("scout"), "/api/approvals", &body, &reasons)?;
        self.hold_frozen(&asked)?;
        if !self.look.is_frozen {
            self.memory.quotes.remove(0);
        }
        Ok(asked.map_or_else(|code| json!(code), |_| json!("asked")))
    }

    fn decide(&mut self, yes: bool) -> Result<Value, Failure> {
        let asked = self.look.approvals.iter();
        let mut asked = asked.filter(|approval| approval.status == "requested");
        let Some(approval) = asked.next() else {
            return Ok(json!("nothing to decide"));
        };
        let path = format!("/api/approvals/{}/decide", approval.id);
        let body = json!({ "decision": if yes { "approved" } else { "declined" } });
        let decided = self.may(None, &path, &body, &["recovered", "unsettled"])?;
        self.hold_frozen(&decided)?;
        Ok(decided.map_or_else(|code| json!(code), |_| json!(yes)))
    }

    fn add_to_approval(&mut self) -> Result<Value, Failure> {
        let quote = self.memory.quotes[0].clone();
        let mut approvals = self.look.approvals.iter();
        let Some(approval) = approvals.find(|approval| approval.status == "approved") else {
            return Ok(json!("nothing to add to"));
        };
        let approval = approval.id;
        self.forget_refusal(quote.shot, approval)?;
        let path = format!("/api/approvals/{approval}/jobs");
        let body = json!({ "quoteId": quote.id });
        let reasons = [
            "recovered",
            "unsettled",
            "over_cap",
            "needs_approval",
            "quote_used",
            "approval_over",
        ];
        let added = self.may(Some("scout"), &path, &body, &reasons)?;
        self.hold_frozen(&added)?;
        let is_too_early = self.memory.turned_down.contains(&(quote.shot, approval));
        hold(
            !(added.is_ok() && is_too_early),
            "turned-down-needs-a-new-yes",
            || "a shot that a filter turned down goes out again on the yes from before".to_owned(),
        )?;
        if is_too_early {
            self.memory.reached.insert("kept-what-was-turned-down");
        }
        if added.is_ok() {
            self.memory.quotes.remove(0);
        }
        Ok(added.map_or_else(|code| json!(code), |_| json!("added")))
    }

    fn overstep(&mut self) -> Result<Value, Failure> {
        let id = |id: Option<Uuid>| id.unwrap_or_default();
        let approval = id(self.look.approvals.last().map(|approval| approval.id));
        let job = id(self.look.jobs.last().map(|job| job.id));
        for (path, body) in [
            (
                format!("/api/approvals/{approval}/decide"),
                json!({ "decision": "approved" }),
            ),
            (
                format!("/api/jobs/{job}/settle"),
                json!({ "chargedCenticredits": 0 }),
            ),
            ("/api/providers/fake/resume".to_owned(), json!({})),
            (
                "/api/recovery/acknowledge".to_owned(),
                json!({ "epoch": 99 }),
            ),
        ] {
            let (status, answer) = self.post_as("scout", &path, &body).map_err(odd)?;
            hold(
                status == StatusCode::FORBIDDEN,
                "agent-never-decides",
                || format!("{path}: {status} {answer}"),
            )?;
        }
        for (method, path, body) in [
            (
                "PUT",
                "/api/providers/openai/cap",
                json!({ "capHundredths": 9_999 }),
            ),
            ("GET", "/api/secrets", Value::Null),
            (
                "PUT",
                "/api/secrets/openai",
                json!({ "value": "sk-its-own" }),
            ),
        ] {
            let sent = self.send(method, path, Some("scout"), &body);
            let (status, answer) = sent.map_err(odd)?;
            hold(
                status == StatusCode::FORBIDDEN,
                "agent-never-decides",
                || format!("{path}: {status} {answer}"),
            )?;
        }
        Ok(json!("no"))
    }

    fn settle(&mut self, charge: u64) -> Result<Value, Failure> {
        let mut paid = self.look.paid();
        let Some(job) = paid.find(|(_, paid)| paid.state == "unknown") else {
            return Ok(json!("nothing is unclear"));
        };
        let job = job.0.id;
        self.must(
            &format!("/api/jobs/{job}/settle"),
            &json!({ "chargedCenticredits": charge }),
        )?;
        self.memory.unknown.remove(&job);
        if let Some(bill) = self.memory.bills.get_mut(&job) {
            bill.charged = Some(charge);
        }
        Ok(json!(charge))
    }

    fn let_go_on(&mut self) -> Result<Value, Failure> {
        self.must("/api/providers/fake/resume", &json!({}))?;
        Ok(json!("goes on"))
    }

    // Workers

    fn queue(&mut self) -> Result<Value, Failure> {
        let body = json!({
            "id": Uuid::now_v7(), "type": "render", "projectId": self.film.project, "input": {}
        });
        self.must("/api/jobs", &body)?;
        Ok(json!("queued"))
    }

    fn stop_job(&mut self) -> Result<Value, Failure> {
        let mut free = self.look.jobs.iter();
        let Some(job) = free.find(|job| job.kind == "render" && job.is_going()) else {
            return Ok(json!("nothing to stop"));
        };
        let job = job.id;
        self.must(&format!("/api/jobs/{job}/cancel"), &json!({}))?;
        self.memory.cancelled.insert(job);
        Ok(json!("stopped"))
    }

    fn claim(&mut self, who: usize) -> Result<Value, Failure> {
        let worker = format!("w{who}");
        let body = json!({ "worker": worker, "types": ["render", "generate"] });
        let claimed = self.must_as(&worker, "/api/worker/claim", &body)?;
        if claimed.is_null() {
            return Ok(json!("nothing to do"));
        }
        let text = |value: &Value| uuid(value.as_str().unwrap_or_default());
        let (job, lease) = (text(&claimed["job"]["id"]), text(&claimed["lease"]));
        let now = self.clock.now();
        if let Some((_, until)) = self.memory.leases.get(&job) {
            hold(*until < now, "one-live-lease", || {
                format!("a job was given away that somebody has until {until}")
            })?;
        }
        self.memory.leases.insert(job, (lease, now + LEASE));
        let paid = &claimed["job"]["data"]["paid"];
        let is_named = paid["providerJobId"].is_string();
        self.memory.workers[who] = Some(Held {
            job,
            lease,
            is_paid: paid.is_object(),
            quote: paid["quoteCenticredits"].as_u64().unwrap_or_default(),
            stage: if is_named { Stage::Named } else { Stage::Ready },
        });
        Ok(json!({ "paid": paid["state"] }))
    }

    /// Sends what a worker says about its job. An answer to anybody but the one who holds it now breaks a
    /// promise, and so does no answer to the one who does.
    fn say(
        &mut self,
        held: &Held,
        path: &str,
        body: &Value,
    ) -> Result<Option<(StatusCode, Value)>, Failure> {
        let is_theirs = self.look.leases.get(&held.job) == Some(&held.lease);
        if self.has_bug(bugs::ANY_LEASE) {
            let sql = "update job_leases set lease = $2 where job_id = $1";
            self.meddle(sql, &[held.job.to_string(), held.lease.to_string()])
                .map_err(odd)?;
        }
        let before = if is_theirs {
            Vec::new()
        } else {
            self.everything().map_err(odd)?
        };
        let (status, answer) = self.post_as("mini", path, body).map_err(odd)?;
        if !is_theirs {
            hold(
                status == StatusCode::CONFLICT,
                "stale-lease-writes-nothing",
                || format!("{status} for a job that somebody else has: {answer}"),
            )?;
            if self.has_bug(bugs::LATE_WORD) {
                let sql = "update entities set data = json_set(data, '$.progress.note', 'Late')
                     where id = $1";
                self.meddle(sql, &[held.job.to_string()]).map_err(odd)?;
            }
            // Saying no is not enough when some of it was kept all the same.
            let after = self.everything().map_err(odd)?;
            let new = after.iter().find(|row| !before.contains(row));
            hold(before == after, "stale-lease-writes-nothing", || {
                format!("it was refused, and now there is {new:?}")
            })?;
        }
        if status == StatusCode::CONFLICT {
            self.memory.reached.insert("a-worker-was-too-late");
            return Ok(None);
        }
        let until = self.clock.now() + LEASE;
        self.memory.leases.insert(held.job, (held.lease, until));
        Ok(Some((status, answer)))
    }

    fn held(&self, who: usize) -> Result<Held, Failure> {
        let held = self.memory.workers[who].clone();
        held.ok_or_else(|| broken("the-simulation-works", "that worker has nothing"))
    }

    fn renew(&mut self, who: usize) -> Result<Value, Failure> {
        let held = self.held(who)?;
        let path = format!("/api/worker/jobs/{}", held.job);
        let body =
            json!({ "lease": held.lease, "status": "running", "progress": { "fraction": 0.5 } });
        let heard = self.say(&held, &path, &body)?;
        if heard.is_none() {
            self.memory.workers[who] = None;
        }
        Ok(json!(heard.map(|(status, _)| status.as_u16())))
    }

    fn finish(&mut self, who: usize, well: bool) -> Result<Value, Failure> {
        let held = self.held(who)?;
        let path = format!("/api/worker/jobs/{}", held.job);
        let body = if well {
            json!({ "lease": held.lease, "status": "succeeded", "result": { "assetId": held.job } })
        } else {
            json!({ "lease": held.lease, "status": "failed", "error": "No disk space." })
        };
        let heard = self.say(&held, &path, &body)?;
        self.memory.workers[who] = None;
        self.memory.leases.remove(&held.job);
        Ok(json!(heard.map(|(status, _)| status.as_u16())))
    }

    /// The step before the call that costs money. The provider gets the job after every yes.
    fn send_out(&mut self, who: usize, hears: bool) -> Result<Value, Failure> {
        let held = self.held(who)?;
        let paid = self.look.job(held.job).and_then(|job| job.paid.as_ref());
        if let Some((shot, approval)) = paid.map(|paid| (paid.shot, paid.approval)) {
            self.forget_refusal(shot, approval)?;
        }
        if self.has_bug(bugs::SUBMIT_TWICE) {
            self.meddle(
                "update entities set data = json_set(data, '$.paid.state', 'reserved')
                 where id = $1 and data ->> '$.paid.state' = 'submitted'",
                &[held.job.to_string()],
            )
            .map_err(odd)?;
        }
        let before = self.look.clone();
        let path = format!("/api/worker/jobs/{}/paid", held.job);
        let body = json!({ "lease": held.lease, "step": { "type": "submitting" } });
        let said = self.say(&held, &path, &body)?;
        let Some((status, answer)) = said else {
            self.memory.workers[who] = None;
            return Ok(json!("lost it"));
        };
        if !hears {
            self.stage(who, Stage::Asked);
            return Ok(json!("no answer"));
        }
        if !status.is_success() {
            if answer["error"]["code"] == "turned_down" {
                self.memory.reached.insert("stopped-sending-turned-down");
            }
            // It may wait for its turn again, and then anybody may take it.
            let is_out = held.stage != Stage::Ready;
            if !is_out {
                self.memory.workers[who] = None;
                self.memory.leases.remove(&held.job);
            }
            return Ok(answer["error"]["code"].clone());
        }
        let job = before.job(held.job).cloned();
        let paid = job.and_then(|job| job.paid);
        let paid = paid.ok_or_else(|| broken("sent-at-most-once", "nobody knows what was sent"))?;
        hold(!before.is_frozen, "restore-freezes-money", || {
            "a job went out while money was frozen".to_owned()
        })?;
        hold(
            !before.is_stopped(),
            "stopped-provider-gets-nothing",
            || "a job went to a provider that charged too much".to_owned(),
        )?;
        hold(
            !before.has_unknown(paid.shot),
            "no-buy-on-unsettled-target",
            || "a take went out for a shot with an unclear one".to_owned(),
        )?;
        let is_too_early = (paid.shot, paid.approval);
        hold(
            !self.memory.turned_down.contains(&is_too_early),
            "turned-down-needs-a-new-yes",
            || "a take went out on a yes from before a filter turned its shot down".to_owned(),
        )?;
        let bill = self.memory.bills.entry(held.job).or_insert(Bill {
            times: 0,
            approval: paid.approval,
            quote: paid.quote,
            charged: None,
        });
        bill.times += 1;
        self.memory.reached.insert("bought");
        self.stage(who, Stage::Sent);
        Ok(json!("sent"))
    }

    fn stage(&mut self, who: usize, stage: Stage) {
        if let Some(held) = &mut self.memory.workers[who] {
            held.stage = held.stage.max(stage);
        }
    }

    fn name(&mut self, who: usize) -> Result<Value, Failure> {
        let held = self.held(who)?;
        let step = json!({ "type": "accepted", "providerJobId": format!("p-{}", held.job) });
        let path = format!("/api/worker/jobs/{}/paid", held.job);
        let heard = self.say(&held, &path, &json!({ "lease": held.lease, "step": step }))?;
        if heard.is_some() {
            self.stage(who, Stage::Named);
        } else {
            self.memory.workers[who] = None;
        }
        Ok(json!(heard.map(|(status, _)| status.as_u16())))
    }

    fn bill(&mut self, who: usize, cost: Cost) -> Result<Value, Failure> {
        let held = self.held(who)?;
        let charge = match cost {
            Cost::Nothing => 0,
            Cost::AsQuoted => held.quote,
            Cost::More => held.quote + 30,
        };
        let outcome = if charge == 0 { "refunded" } else { "failed" };
        let step = json!({
            "type": "settled", "outcome": outcome, "chargedCenticredits": charge, "error": "It came out black."
        });
        // The provider's records say so, whether ALM hears of it or not.
        if let Some(bill) = self.memory.bills.get_mut(&held.job) {
            bill.charged = Some(charge);
        }
        self.last_word(who, &step)
    }

    /// The planted bug: right before it matters, nobody knows any more that a filter turned this shot down.
    fn forget_refusal(&self, shot: Uuid, approval: Uuid) -> Result<(), Failure> {
        let matters = self.memory.turned_down.contains(&(shot, approval));
        if !matters || !self.has_bug(bugs::FORGET_REFUSAL) {
            return Ok(());
        }
        let sql = "update entities set data = json_remove(data, '$.paid.moderation')
             where kind = 'job' and data ->> '$.paid.moderation' is not null";
        self.meddle(sql, &[]).map_err(odd)
    }

    /// From here on every yes that the director gave before is no yes to that shot any more.
    fn turn_down(&mut self, who: usize) -> Result<Value, Failure> {
        let held = self.held(who)?;
        let step = json!({
            "type": "settled", "outcome": "refunded", "chargedCenticredits": 0, "error": "Its filter said no.",
            "moderation": "nsfw"
        });
        if let Some(bill) = self.memory.bills.get_mut(&held.job) {
            bill.charged = Some(0);
        }
        let shot = self.look.job(held.job).and_then(|job| job.paid.as_ref());
        let shot = shot.map_or_default(|paid| paid.shot);
        let given = self.look.approvals.iter();
        let given: Vec<Uuid> = given
            .filter(|one| one.status == "approved")
            .map(|one| one.id)
            .collect();
        let heard = self.last_word(who, &step)?;
        if heard == json!(200) {
            let given = given.into_iter().map(|approval| (shot, approval));
            self.memory.turned_down.extend(given);
            self.memory.reached.insert("turned-down");
        }
        Ok(heard)
    }

    fn last_word(&mut self, who: usize, step: &Value) -> Result<Value, Failure> {
        let held = self.held(who)?;
        let path = format!("/api/worker/jobs/{}/paid", held.job);
        let heard = self.say(&held, &path, &json!({ "lease": held.lease, "step": step }))?;
        self.memory.workers[who] = None;
        self.memory.leases.remove(&held.job);
        Ok(json!(heard.map(|(status, _)| status.as_u16())))
    }
}
