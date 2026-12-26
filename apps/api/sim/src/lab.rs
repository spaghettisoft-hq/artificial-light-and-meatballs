//! One studio with everybody around it: the director, an agent, two workers and a paid provider.
//!
//! It drives the real server without a socket. Everybody but the server goes on when it dies, so what they
//! remember is what the server is held against.

use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use alm_api::clock::Clock;
use alm_api::config::{Config, Fuse};
use alm_api::{COOKIE, Studio};
use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode};
use serde_json::{Value, json};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection, SqliteConnection};
use tear_host::Failure;
use tempfile::TempDir;
use time::OffsetDateTime;
use tokio::runtime::Runtime;
use tower::ServiceExt;
use uuid::Uuid;

use crate::disk::{self, Backup, Harm};
use crate::look::{self, Look};
use crate::meters::Meter;

pub type Broken = Box<dyn Error + Send + Sync>;

const START: OffsetDateTime = match OffsetDateTime::from_unix_timestamp(1_800_000_000) {
    Ok(at) => at,
    Err(_) => OffsetDateTime::UNIX_EPOCH,
};
/// How long a worker keeps a job without a word.
pub const LEASE: time::Duration = time::Duration::seconds(60);

/// What goes wrong on purpose, to see that a broken promise is found.
pub mod bugs {
    /// The last changes are not on the disk when the server dies.
    pub const DROP_WAL: &str = "drop-wal";
    /// Money goes on after a recovery as if nothing had happened.
    pub const SKIP_FREEZE: &str = "skip-freeze";
    /// `submitting` is allowed again, as if the first answer had been no permission.
    pub const SUBMIT_TWICE: &str = "submit-twice";
    /// Any lease will do.
    pub const ANY_LEASE: &str = "any-lease";
    /// A worker that lost its job is told so, and what it said is kept all the same.
    pub const LATE_WORD: &str = "late-word";
    /// A job that was out when the studio came back waits as if it had never been sent.
    pub const FORGET_SENT: &str = "forget-sent";
    /// What a metered provider was asked for is forgotten right before the next call.
    pub const FORGET_CALLS: &str = "forget-calls";
    /// A monthly cap goes on after a recovery.
    pub const KEEP_CAP: &str = "keep-cap";
    /// A metered call that was out when the studio came back waits as if nothing had happened.
    pub const KEEP_CALLS: &str = "keep-calls";
    /// Nobody knows any more which try of a job made a metered call.
    pub const FORGET_WHO_CALLED: &str = "forget-who-called";
    /// Backups don't say how far the metered calls are.
    pub const FORGET_METERED: &str = "forget-metered";
    /// Work of the ALM Engine that names a provider outside is taken for work that stays here.
    pub const LET_OUTSIDE_IN: &str = "let-outside-in";
    /// Work of the ALM Engine has money set aside for it.
    pub const BILL_LOCAL_WORK: &str = "bill-local-work";
    /// Nobody knows any more that a provider's filter turned something down.
    pub const FORGET_REFUSAL: &str = "forget-refusal";
}

#[derive(Debug, Clone, Default)]
pub struct Film {
    pub project: Uuid,
    pub beats: Vec<Uuid>,
    pub shots: Vec<Uuid>,
}

/// An edit that the server said yes to.
#[derive(Debug, Clone)]
pub struct Typed {
    pub change: Uuid,
    pub beat: Uuid,
    pub text: String,
    pub seq: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Stage {
    /// Nobody has sent it.
    Ready,
    /// This worker asked to send it, and the answer never came.
    Asked,
    /// The provider has it.
    Sent,
    /// And said which one it is.
    Named,
}

/// A job as the worker that took it remembers it.
#[derive(Debug, Clone)]
pub struct Held {
    pub job: Uuid,
    pub lease: Uuid,
    pub is_paid: bool,
    pub quote: u64,
    pub stage: Stage,
}

/// What the provider's own records say.
#[derive(Debug, Clone, Default)]
pub struct Bill {
    pub times: u32,
    pub approval: Uuid,
    pub quote: u64,
    pub charged: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct Quote {
    pub id: Uuid,
    pub shot: Uuid,
    pub price: u64,
}

/// What everybody around the server remembers.
#[derive(Debug, Default)]
pub struct Memory {
    pub typed: Vec<Typed>,
    pub words: u32,
    pub workers: [Option<Held>; 2],
    /// When each job's lease runs out, as far as whoever has it was told.
    pub leases: BTreeMap<Uuid, (Uuid, OffsetDateTime)>,
    pub bills: BTreeMap<Uuid, Bill>,
    pub quotes: Vec<Quote>,
    pub cancelled: BTreeSet<Uuid>,
    pub unknown: BTreeSet<Uuid>,
    /// A shot that a filter turned down, with each approval that was there before that.
    pub turned_down: BTreeSet<(Uuid, Uuid)>,
    /// The provider that is paid by use, by its own records.
    pub meter: Meter,
    pub quarantine: BTreeMap<String, BTreeMap<String, String>>,
    /// Backups that are whole, and those that an old disk broke.
    pub whole: Vec<Backup>,
    pub spoiled: BTreeSet<String>,
    /// What this trial got to, to know that the simulation gets there at all.
    pub reached: BTreeSet<&'static str>,
}

pub struct Lab {
    // The order matters. What uses the runtime goes first.
    eyes: Option<SqliteConnection>,
    studio: Option<Studio>,
    /// What agents and workers found in this start's `session.json`.
    agents_secret: String,
    pub rt: Runtime,
    root: TempDir,
    runs: u32,
    pub clock: Clock,
    pub bug: Option<String>,
    pub film: Film,
    pub memory: Memory,
    pub look: Look,
}

pub fn broken(name: &str, why: impl Into<String>) -> Failure {
    Failure::assert(name, why)
}

/// Something that has nothing to do with a promise, such as a query with a typo.
#[expect(clippy::needless_pass_by_value, reason = "for `map_err`")]
pub fn odd(error: Broken) -> Failure {
    broken("the-simulation-works", error.to_string())
}

/// Fails with this promise unless something is so.
pub fn hold(is_so: bool, promise: &str, why: impl FnOnce() -> String) -> Result<(), Failure> {
    if is_so {
        Ok(())
    } else {
        Err(broken(promise, why()))
    }
}

fn config(data: &Path, fuse: Fuse) -> Config {
    let mut config = Config::new(data.to_owned(), data.with_file_name("media"));
    config.claim_wait = Duration::ZERO;
    config.fuse = fuse;
    "sim".clone_into(&mut config.revision);
    config
}

/// Every trial starts from a copy of the same studio, because making one takes a while.
struct Template {
    folder: TempDir,
    film: Film,
}

static TEMPLATE: OnceLock<Template> = OnceLock::new();

fn template() -> Result<&'static Template, Broken> {
    if let Some(template) = TEMPLATE.get() {
        return Ok(template);
    }
    let folder = tempfile::tempdir()?;
    let mut lab = Lab::with(None)?;
    lab.start(Fuse::default())?;
    let film = lab.shoot()?;
    disk::copy(&lab.data(), folder.path())?;
    Ok(TEMPLATE.get_or_init(|| Template { folder, film }))
}

impl Lab {
    fn with(bug: Option<String>) -> Result<Self, Broken> {
        Ok(Self {
            eyes: None,
            studio: None,
            agents_secret: String::new(),
            rt: tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()?,
            root: tempfile::tempdir()?,
            runs: 0,
            clock: Clock::by_hand(START),
            bug,
            film: Film::default(),
            memory: Memory::default(),
            look: Look::default(),
        })
    }

    pub fn open(bug: Option<String>) -> Result<Self, Broken> {
        let template = template()?;
        let mut lab = Self::with(bug)?;
        lab.film = template.film.clone();
        disk::copy(template.folder.path(), &lab.data())?;
        lab.start(Fuse::default())?;
        lab.tick()?;
        lab.see()?;
        Ok(lab)
    }

    pub fn has_bug(&self, name: &str) -> bool {
        self.bug.as_deref() == Some(name)
    }

    /// Whether a filter turned this shot down, and a yes from before that is still there.
    pub fn was_turned_down(&self, shot: Uuid) -> bool {
        let mut open = self.look.approvals.iter();
        open.any(|one| {
            one.status == "approved" && self.memory.turned_down.contains(&(shot, one.id))
        })
    }

    /// Whether the oldest price is for such a shot.
    pub fn may_try_again(&self) -> bool {
        let oldest = self.memory.quotes.first();
        oldest.is_some_and(|quote| self.was_turned_down(quote.shot))
    }

    pub fn data(&self) -> PathBuf {
        self.root.path().join(self.runs.to_string()).join("data")
    }

    fn start(&mut self, fuse: Fuse) -> Result<(), Broken> {
        let config = config(&self.data(), fuse);
        let opened = Studio::open(config, "http://127.0.0.1", self.clock.clone());
        let studio = self.rt.block_on(opened)?;
        let session: Value = serde_json::from_slice(&fs::read(self.data().join("session.json"))?)?;
        let secret = session["agent"].as_str().ok_or("agents can't get in")?;
        secret.clone_into(&mut self.agents_secret);
        self.studio = Some(studio);
        self.eyes = Some(
            self.rt
                .block_on(look::open(&self.data().join("studio.db")))?,
        );
        Ok(())
    }

    /// Kills the server. What is on the disk right then is all that the next one gets.
    fn kill(&mut self) -> Result<(), Broken> {
        let before = self.data();
        self.runs += 1;
        disk::copy(&before, &self.data())?;
        self.stop();
        if self.has_bug(bugs::DROP_WAL) {
            disk::drop_wal(&self.data());
        }
        Ok(())
    }

    fn stop(&mut self) {
        // Their connections close on this runtime.
        let _inside = self.rt.enter();
        self.eyes = None;
        self.studio = None;
    }

    pub fn tick(&self) -> Result<(), Broken> {
        let studio = self.studio.as_ref().ok_or("the server is down")?;
        self.rt.block_on(studio.tick())
    }

    /// Reads everything again.
    pub fn see(&mut self) -> Result<(), Broken> {
        let eyes = self.eyes.as_mut().ok_or("the server is down")?;
        self.look = self.rt.block_on(Look::read(eyes))?;
        Ok(())
    }

    /// Every row that a worker's word can change, as it is on the disk.
    pub fn everything(&mut self) -> Result<Vec<String>, Broken> {
        let eyes = self.eyes.as_mut().ok_or("the server is down")?;
        Ok(self.rt.block_on(look::everything(eyes))?)
    }

    /// Changes something behind the server's back, which only a planted bug does.
    pub fn meddle(&self, sql: &'static str, values: &[String]) -> Result<(), Broken> {
        let options = SqliteConnectOptions::new().filename(self.data().join("studio.db"));
        self.rt.block_on(async {
            let mut db = options.connect().await?;
            let mut query = sqlx::query(sql);
            for value in values {
                query = query.bind(value);
            }
            query.execute(&mut db).await?;
            db.close().await?;
            Ok(())
        })
    }

    /// The director does it, in ALM's own window.
    pub fn post(&self, path: &str, body: &Value) -> Result<(StatusCode, Value), Broken> {
        self.send("POST", path, None, body)
    }

    /// An agent or a worker does it, with the secret that they have.
    pub fn post_as(
        &self,
        agent: &str,
        path: &str,
        body: &Value,
    ) -> Result<(StatusCode, Value), Broken> {
        self.send("POST", path, Some(agent), body)
    }

    pub fn send(
        &self,
        method: &str,
        path: &str,
        agent: Option<&str>,
        body: &Value,
    ) -> Result<(StatusCode, Value), Broken> {
        let studio = self.studio.as_ref().ok_or("the server is down")?;
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header("Host", "127.0.0.1")
            .header("X-ALM", "1")
            .header("Content-Type", "application/json");
        request = match agent {
            Some(agent) => request
                .header("Authorization", format!("Bearer {}", self.agents_secret))
                .header("X-ALM-Agent", agent),
            None => request.header("Cookie", format!("{COOKIE}={}", studio.owner_token())),
        };
        let request = request.body(Body::from(body.to_string()))?;
        self.rt.block_on(async {
            let response = studio.router().oneshot(request).await?;
            let status = response.status();
            let bytes = to_bytes(response.into_body(), usize::MAX).await?;
            Ok((status, serde_json::from_slice(&bytes).unwrap_or_default()))
        })
    }

    /// The film that every trial starts with.
    fn shoot(&self) -> Result<Film, Broken> {
        let (project, scene) = (Uuid::now_v7(), Uuid::now_v7());
        let film = Film {
            project,
            beats: vec![Uuid::now_v7(), Uuid::now_v7()],
            shots: vec![Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7()],
        };
        let create = |kind: &str, id: Uuid, data: Value| {
            let project = (kind != "project").then_some(project);
            json!({ "op": "create", "kind": kind, "id": id, "projectId": project, "data": data })
        };
        let mut ops = vec![
            create(
                "project",
                project,
                json!({
                    "type": "commercial", "title": "The Window", "stage": "writing", "workspace": "studio",
                    "fps": 24, "aspect": "16:9", "archived": false
                }),
            ),
            create(
                "scene",
                scene,
                json!({ "order": "a0", "title": "The tree", "status": "open", "action": "", "sound": "" }),
            ),
        ];
        ops.extend(film.beats.iter().map(|beat| {
            let data = json!({
                "sceneId": scene, "order": "a0", "line": "", "action": "", "advance": { "type": "auto" },
                "gapFrames": 0, "alternates": []
            });
            create("beat", *beat, data)
        }));
        ops.extend(film.shots.iter().map(|shot| {
            let data = json!({
                "sceneId": scene, "order": "a0", "beatIds": [], "title": "Gail turns", "camera": "Close",
                "prompt": "", "characterIds": [], "params": {}, "frames": 48
            });
            create("shot", *shot, data)
        }));
        let change = json!({ "id": Uuid::now_v7(), "label": "New", "ops": ops });
        match self.post("/api/changes", &change)? {
            (StatusCode::OK, _) => Ok(film),
            (status, answer) => Err(format!("{status}: {answer}").into()),
        }
    }

    // Dying and coming back

    /// The server dies and starts again. A crash loses nothing that anybody was told of.
    pub fn crash(&mut self) -> Result<(), Failure> {
        self.kill().map_err(odd)?;
        self.start(Fuse::default()).map_err(odd)?;
        self.tick().map_err(odd)?;
        let epoch = self.look.epoch;
        self.see().map_err(odd)?;
        let lost = self.lost();
        hold(lost.is_empty(), "acked-survives-kill", || {
            format!("the director was told that {lost:?} were kept, and they are gone")
        })?;
        hold(
            self.look.epoch == epoch,
            "a-whole-file-is-never-replaced",
            || "nothing was damaged, and it came back from a backup".to_owned(),
        )
    }

    /// The server dies while it makes a backup, after this many steps.
    pub fn crash_in_backup(&mut self, steps: u32) -> Result<(), Failure> {
        self.kill().map_err(odd)?;
        let fuse = Fuse::lit(steps);
        self.start(fuse.clone()).map_err(odd)?;
        let made = self.tick();
        hold(
            made.is_err() == fuse.is_out(),
            "the-simulation-works",
            || format!("{made:?}"),
        )?;
        self.crash()
    }

    /// The file breaks while the server is down. With `steps`, it dies once more while it comes back.
    pub fn damage(&mut self, harm: Harm, steps: Option<u32>) -> Result<(), Failure> {
        self.kill().map_err(odd)?;
        let data = self.data();
        let older = self.older_file().cloned();
        let harmed = disk::harm(&data, harm, older.as_ref());
        self.rt.block_on(harmed).map_err(odd)?;
        if self.has_bug(bugs::FORGET_METERED) {
            for backup in &self.memory.whole {
                backup.forget_metered(&data).map_err(odd)?;
            }
        }
        let found = disk::hashes(&data);
        if let Some(steps) = steps {
            // It may be done before that, or have nothing to come back from.
            drop(self.start(Fuse::lit(steps)));
            self.stop();
        }
        self.start(Fuse::default()).map_err(odd)?;
        let (before, epoch) = (self.look.clone(), self.look.epoch);
        self.see().map_err(odd)?;
        let has_come_back = self.look.epoch > epoch;
        hold(
            harm != Harm::PutBack || has_come_back,
            "an-older-file-is-noticed",
            || format!("{older:?} took its place, and nobody says so"),
        )?;
        if has_come_back {
            self.came_back(&before, &found)?;
        }
        if harm == Harm::PutBack {
            self.memory.reached.insert("an-older-file");
        }
        let lost = self.lost();
        hold(
            lost.is_empty() || self.says_so()?,
            "restore-never-silent",
            || format!("{lost:?} are gone, and nobody says so"),
        )?;
        self.forget_what_is_gone();
        self.tick().map_err(odd)?;
        self.see().map_err(odd)
    }

    /// A whole file from before the newest backup, which somebody could put back. One with the same history is the
    /// hardest to notice, because only metered calls have moved since.
    pub fn older_file(&self) -> Option<&Backup> {
        let newest = self.memory.whole.last()?;
        let older = self.memory.whole.iter().rev();
        older
            .filter(|backup| backup.place() < newest.place())
            .max_by_key(|backup| (backup.epoch, backup.seq) == (newest.epoch, newest.seq))
    }

    /// Whether a page that reads everything again hears of it.
    fn says_so(&self) -> Result<bool, Failure> {
        let sync = self.send("GET", "/api/sync?scope=studio", None, &Value::Null);
        let (_, answer) = sync.map_err(odd)?;
        let recovery = &answer["recovery"];
        Ok(answer["epoch"] == self.look.epoch
            && recovery["epoch"] == self.look.epoch
            && recovery["backupAt"].is_string()
            && recovery["salvaged"].is_i64()
            && Path::new(recovery["quarantine"].as_str().unwrap_or_default()).is_dir())
    }

    fn lost(&self) -> Vec<String> {
        let typed = self.memory.typed.iter();
        let lost = typed.filter(|typed| !self.look.changes.contains(&typed.change));
        lost.map(|typed| typed.text.clone()).collect()
    }

    /// What has to be so right after a recovery.
    fn came_back(
        &mut self,
        before: &Look,
        found: &BTreeMap<String, String>,
    ) -> Result<(), Failure> {
        let Some(recovery) = self.look.recovery.clone() else {
            return Err(broken("restore-never-silent", "it isn't written down"));
        };
        // The damaged file is kept as it was.
        let folder = self.data().join(&recovery.quarantine);
        let kept = disk::hashes(&folder);
        hold(kept == *found, "quarantine-kept", || {
            format!("{found:?} was damaged, and {kept:?} was kept")
        })?;
        self.memory.quarantine.insert(recovery.quarantine, kept);
        // Nothing older was taken than what was there.
        let best = self.memory.whole.last();
        hold(
            best.is_some_and(|best| best.name == recovery.backup),
            "backup-is-verified",
            || {
                format!(
                    "{best:?} is whole, and it came back from {}",
                    recovery.backup
                )
            },
        )?;
        let from = best.map_or(0, |best| best.seq);
        self.memory.reached.insert("came-back");
        if recovery.salvaged > 0 {
            self.memory.reached.insert("salvaged");
        }
        if !self.lost().is_empty() {
            self.memory.reached.insert("lost-an-edit");
        }
        if before.paid().any(|(_, paid)| paid.state == "submitted") {
            self.memory.reached.insert("came-back-with-a-job-out");
        }
        let early = self.memory.typed.iter();
        let mut early = early.filter(|typed| typed.seq <= from + recovery.salvaged);
        let gone = early.find(|typed| !self.look.changes.contains(&typed.change));
        hold(gone.is_none(), "acked-survives-kill", || {
            format!("{gone:?} was in the backup or could be read")
        })?;
        if self.has_bug(bugs::SKIP_FREEZE) {
            self.thaw().map_err(odd)?;
        }
        if self.has_bug(bugs::FORGET_SENT) {
            self.forget_sent().map_err(odd)?;
        }
        // Whatever was open before may have gone out.
        for (job, paid) in before.paid() {
            let now = self.look.job(job.id);
            let is_over = matches!(paid.state.as_str(), "succeeded" | "failed" | "refunded");
            let is_safe = now.is_none_or(|now| !now.is_going());
            hold(is_over || is_safe, "restore-freezes-money", || {
                format!("a job that was {} may go out again", paid.state)
            })?;
        }
        self.check_restored(before)?;
        self.meter_came_back()?;
        // From here on they stay that way, like any other.
        self.memory.unknown.clear();
        self.remember_unknown();
        Ok(())
    }

    /// Nobody sees that these went out. They wait for nothing, so no worker takes them, and their credits are free.
    fn forget_sent(&mut self) -> Result<(), Broken> {
        self.meddle(
            "update entities set data = json_set(data, '$.paid.state', 'reserved')
             where kind = 'job' and data ->> '$.paid.state' = 'unknown'",
            &[],
        )?;
        self.see()
    }

    /// Takes back what the freeze did to approvals and jobs, as if nobody had thought of it.
    fn thaw(&mut self) -> Result<(), Broken> {
        self.meddle(
            "update revisions set data = (
                 select data from revisions as was
                 where was.entity_id = revisions.entity_id and was.rev = revisions.rev - 1)
             where seq = (select max(seq) from changes where label = 'Came back from a backup')",
            &[],
        )?;
        self.meddle(
            "update entities set data = (
                 select data from revisions where entity_id = id and revisions.rev = entities.rev)",
            &[],
        )?;
        self.see()
    }

    /// Nobody can hold the server to what it said it lost.
    fn forget_what_is_gone(&mut self) {
        let look = &self.look;
        let memory = &mut self.memory;
        memory
            .typed
            .retain(|typed| look.changes.contains(&typed.change));
        let status = |id: &Uuid| look.job(*id).map(|job| job.status.as_str());
        memory
            .quotes
            .retain(|quote| status(&quote.id) == Some("succeeded"));
        memory
            .cancelled
            .retain(|job| status(job) == Some("cancelled"));
        memory.leases.clear();
    }

    /// One byte of the newest backup changes. The one before is still whole.
    pub fn spoil(&mut self) -> Result<(), Failure> {
        if let Some(newest) = self.memory.whole.pop() {
            newest.spoil().map_err(|error| odd(error.into()))?;
            self.memory.spoiled.insert(newest.name);
        }
        Ok(())
    }

    /// Looks at every backup that wasn't there before.
    pub fn check_backups(&mut self) -> Result<(), Failure> {
        let now = disk::backups(&self.data()).map_err(|error| odd(error.into()))?;
        let is_new = |backup: &&Backup| {
            !self.memory.whole.contains(backup) && !self.memory.spoiled.contains(&backup.name)
        };
        for backup in now.iter().filter(is_new) {
            let wrong = self.rt.block_on(backup.what_is_wrong());
            hold(wrong.is_none(), "backup-is-verified", || {
                format!("{} counts, and {wrong:?}", backup.name)
            })?;
        }
        // While the clock stands still, a new one can get the name of one that is gone.
        self.memory
            .spoiled
            .retain(|name| now.iter().any(|backup| backup.name == *name));
        let before = std::mem::take(&mut self.memory.whole);
        let went = before.iter().any(|backup| !now.contains(backup));
        let is_whole = |backup: &Backup| !self.memory.spoiled.contains(&backup.name);
        self.memory.whole = now.into_iter().filter(is_whole).collect();
        let left = self.memory.whole.len();
        hold(!went || left >= 3, "three-backups-stay", || {
            format!("a whole backup went, and {left} are left")
        })
    }

    /// Nothing in quarantine ever changes or goes away.
    pub fn check_quarantine(&self) -> Result<(), Failure> {
        for (folder, files) in &self.memory.quarantine {
            let now = disk::hashes(&self.data().join(folder));
            hold(now == *files, "quarantine-kept", || {
                format!("{folder} had {files:?} and has {now:?}")
            })?;
        }
        Ok(())
    }
}

impl Drop for Lab {
    fn drop(&mut self) {
        self.stop();
    }
}
