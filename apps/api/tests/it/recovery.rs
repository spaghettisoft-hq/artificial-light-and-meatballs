//! What happens to the director's work and money when the database file is damaged.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use alm_api::clock::Clock;
use alm_api::config::Fuse;
use alm_api::db::Db;
use alm_api::grant::Grant;
use alm_api::{Server, Studio};
use alm_protocol::{Entities, Synced};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Connection;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use tempfile::TempDir;
use time::OffsetDateTime;
use tokio::net::TcpListener;
use uuid::Uuid;

use crate::events::Events;
use crate::harness::{Alm, Story, beat_data, config_in, create, ok, patch, refusal};
use crate::provider::{Dies, Mood, Provider, claim, report, work};
use crate::spending::{ask, decide, item, jobs, quote};

/// Nobody calls the ones that say this.
const NOWHERE: &str = "http://127.0.0.1:0";

const START: OffsetDateTime =
    OffsetDateTime::UNIX_EPOCH.saturating_add(time::Duration::days(20_000));

/// The whole studio as it really starts, with a clock that the test moves.
struct Machine {
    alm: Alm,
    studio: Arc<Studio>,
    clock: Clock,
}

impl Machine {
    async fn start(folder: TempDir, clock: Clock) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let studio = Studio::open(config_in(folder.path()), &origin, clock.clone());
        let studio = Arc::new(studio.await.unwrap());
        let server = Server::only_serve(Arc::clone(&studio), listener).unwrap();
        // For looking at what is stored, as another process would.
        let db = Db::open(&folder.path().join("data")).await.unwrap();
        Self {
            alm: Alm::with(folder, db, server),
            studio,
            clock,
        }
    }

    async fn new() -> Self {
        Self::start(tempfile::tempdir().unwrap(), Clock::by_hand(START)).await
    }

    /// Time goes on, and whatever is due is done.
    async fn wait(&self, minutes: i64) {
        self.clock
            .set(self.clock.now() + time::Duration::minutes(minutes));
        self.studio.tick().await.unwrap();
    }

    fn data(&self) -> PathBuf {
        self.alm.folder.path().join("data")
    }

    /// What is on the disk when the power goes: every file as it is, with the `-wal` file in use.
    fn kill(self) -> (TempDir, Clock) {
        (self.copy(), self.clock)
    }

    /// The same, while this one goes on.
    fn copy(&self) -> TempDir {
        let copy = tempfile::tempdir().unwrap();
        copy_folder(self.alm.folder.path(), copy.path());
        copy
    }

    async fn synced(&self, query: &str) -> Synced {
        ok(self.alm.get(&format!("/api/sync?{query}")).await).await
    }

    /// Writes this line over the last.
    async fn say(&self, story: Story, rev: i64, line: &str) {
        let ops = json!([patch(story.beat, rev, json!({ "line": line }))]);
        self.alm.change(ops).await;
    }

    async fn line(&self, story: Story) -> Value {
        self.alm.data(story.beat).await["line"].clone()
    }
}

fn copy_folder(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let to = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_folder(&entry.path(), &to);
        } else {
            fs::copy(entry.path(), to).unwrap();
        }
    }
}

fn files(folder: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries.map(|entry| entry.unwrap().path()).collect();
    files.sort();
    files
}

fn backups(data: &Path) -> Vec<(PathBuf, Value)> {
    let all = files(&data.join("backups")).into_iter();
    // The manifest is there first, and the copy only counts once it has its name.
    let manifests = all.filter(|file| {
        file.extension().is_some_and(|kind| kind == "json") && file.with_extension("db").exists()
    });
    manifests
        .map(|file| {
            let manifest = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
            (file.with_extension("db"), manifest)
        })
        .collect()
}

/// A hash of every file of a database that has something in it. Looking at one makes the others, empty.
fn database(folder: &Path) -> BTreeMap<String, String> {
    let names = ["studio.db", "studio.db-wal"].into_iter();
    names
        .filter_map(|name| Some((name.to_owned(), fs::read(folder.join(name)).ok()?)))
        .filter(|(_, bytes): &(_, Vec<u8>)| !bytes.is_empty())
        .map(|(name, bytes)| (name, format!("{:?}", Sha256::digest(bytes))))
        .collect()
}

/// Puts everything in the `-wal` file into the database and then breaks the page this table or index begins
/// with.
async fn break_page_of(data: &Path, name: &str) {
    let file = data.join("studio.db");
    let options = SqliteConnectOptions::new().filename(&file);
    let mut db = SqliteConnection::connect_with(&options).await.unwrap();
    let (page, size): (i64, i64) = sqlx::query_as(
        "select rootpage, page_size from sqlite_master, pragma_page_size where name = $1",
    )
    .bind(name)
    .fetch_one(&mut db)
    .await
    .unwrap();
    db.close().await.unwrap();
    let mut bytes = fs::read(&file).unwrap();
    let start = usize::try_from((page - 1) * size).unwrap();
    bytes[start..start + usize::try_from(size).unwrap()].fill(0xa5);
    fs::write(file, bytes).unwrap();
}

#[sqlx::test]
async fn a_clean_start_makes_a_backup_and_then_one_when_something_changed() {
    let machine = Machine::new().await;
    let data = machine.data();
    machine.wait(0).await;
    assert_eq!(backups(&data).len(), 1);
    machine.wait(60).await;
    assert_eq!(backups(&data).len(), 1, "nothing changed");

    let story = machine.alm.story().await;
    machine.wait(10).await;
    let made = backups(&data);
    assert_eq!(made.len(), 2);
    let (file, manifest) = &made[1];
    assert_eq!(
        (
            &manifest["seq"],
            &manifest["epoch"],
            &manifest["appRevision"],
            &manifest["schema"]
        ),
        (&json!(2), &json!(0), &json!("test"), &json!(4))
    );
    assert_eq!(manifest["size"], fs::metadata(file).unwrap().len());
    assert_eq!(manifest["sha256"].as_str().unwrap().len(), 64);
    let name = file.file_name().unwrap().to_str().unwrap();
    assert!(
        name.starts_with("studio-2024") && name.ends_with("-s2.db"),
        "{name}"
    );
    machine.say(story, 1, "Sooner").await;
    machine.wait(10).await;
    assert_eq!(backups(&data).len(), 2, "too soon");
    machine.wait(5).await;
    assert_eq!(backups(&data).len(), 3);

    let (folder, clock) = machine.kill();
    let machine = Machine::start(folder, clock).await;
    let synced = machine.synced("scope=studio").await;
    assert_eq!((synced.seq, synced.epoch, synced.recovery), (3, 0, None));
    assert_eq!(machine.line(story).await, "Sooner");
    assert!(!machine.data().join("quarantine").exists());
}

/// Takes at every stage of buying when the last backup was made.
struct Bought {
    story: Story,
    approval: Uuid,
    asked: Uuid,
    /// Approved after the backup, so it never knew.
    later: Uuid,
}

/// A film with money in it: one take is out, one waits, one is only asked for. After the last backup the first
/// arrives, the second goes out, and he goes on writing.
#[expect(clippy::cognitive_complexity, reason = "it is one story, in order")]
async fn a_day_of_work(machine: &Machine, provider: &Provider) -> Bought {
    let alm = &machine.alm;
    let story = alm.story().await;
    let mut shots = Vec::new();
    for _ in 0..5 {
        shots.push(alm.shot(story).await);
    }
    let two = [item(shots[0], "Turn"), item(shots[1], "Turn")];
    let first = quote(alm, story.project, &two, 400).await;
    let approval = ask(alm, first, 800).await;
    decide(alm, approval, 800).await;
    let other = quote(alm, story.project, &[item(shots[2], "Look")], 100).await;
    let asked = ask(alm, other, 100).await;
    let next = quote(alm, story.project, &[item(shots[3], "Go")], 100).await;
    machine.say(story, 1, "In the backup").await;
    machine.wait(15).await;

    work(alm, provider, Dies::Never).await.unwrap();
    work(alm, provider, Dies::AfterSending).await.unwrap();
    let later = ask(alm, next, 100).await;
    decide(alm, later, 100).await;
    machine.say(story, 2, "After it").await;
    let more = create(
        "beat",
        Uuid::now_v7(),
        Some(story.project),
        beat_data(story.scene, "New"),
    );
    alm.change(json!([more])).await;
    Bought {
        story,
        approval,
        asked,
        later,
    }
}

async fn states(alm: &Alm, approval: Uuid) -> Vec<Value> {
    let jobs = jobs(alm, approval).await;
    jobs.into_iter()
        .map(|(_, job)| json!([job["paid"]["state"], job["paid"]["reservedCenticredits"]]))
        .collect()
}

#[sqlx::test]
async fn a_damaged_database_comes_back_with_his_words_and_money_frozen() {
    let provider = Provider::with(&[Mood::Charge(300)]);
    let machine = Machine::new().await;
    let bought = a_day_of_work(&machine, &provider).await;
    let before = machine.synced("scope=studio").await.seq;
    let sent = provider.submissions();
    let (folder, clock) = machine.kill();
    let data = folder.path().join("data");
    let last = backups(&data).pop().unwrap();
    // The tables can still be read, so nothing is lost at all.
    break_page_of(&data, "entities_by_project").await;
    let damaged = database(&data);

    let machine = Machine::start(folder, clock).await;
    let alm = &machine.alm;
    let synced = machine.synced("scope=studio").await;
    let recovery = synced.recovery.unwrap();
    assert_eq!((synced.epoch, recovery.epoch), (1, 1));
    let from = last.1["seq"].as_i64().unwrap();
    assert_eq!(recovery.salvaged, before - from);
    assert_eq!(
        recovery.backup,
        last.0.file_name().unwrap().to_str().unwrap()
    );
    assert_eq!(recovery.backup_at, START + time::Duration::minutes(15));
    // The damaged files are as they were found, all together.
    let quarantine = PathBuf::from(&recovery.quarantine);
    assert!(quarantine.starts_with(data_of(alm).join("quarantine")));
    assert_eq!(database(&quarantine), damaged);
    assert_eq!(machine.line(bought.story).await, "After it");

    // One had arrived. The one that was out and everything that could have gone out is unclear, with its
    // credits set aside.
    let unknown = |price: u64| json!(["unknown", price]);
    assert_eq!(
        states(alm, bought.approval).await,
        [json!(["succeeded", 0]), unknown(400)]
    );
    assert_eq!(states(alm, bought.asked).await, [unknown(100)]);
    assert_eq!(states(alm, bought.later).await, [unknown(100)]);
    for approval in [bought.approval, bought.asked, bought.later] {
        assert_eq!(alm.data(approval).await["status"], "expired");
    }
    assert_eq!(alm.data(bought.approval).await["reservedCenticredits"], 400);
    machine.wait(1).await;
    assert!(work(alm, &provider, Dies::Never).await.is_none());
    assert_eq!(provider.submissions(), sent);

    nothing_is_bought_until_he_has_seen_it(&machine, bought.story).await;
}

/// A call that a backup doesn't know of may have been made all the same. So no cap from before allows another.
#[sqlx::test]
async fn a_monthly_cap_is_gone_after_a_recovery_and_no_call_is_forgotten() {
    let reserve = "/api/providers/openai/metered/reserve";
    let settle = "/api/providers/openai/metered/settle";
    let set_cap = async |alm: &Alm| {
        let request = alm.request(Method::PUT, "/api/providers/openai/cap");
        let request = request.json(&json!({ "capHundredths": 100 }));
        request.send().await.unwrap()
    };
    let machine = Machine::new().await;
    machine.alm.project().await;
    ok::<Value>(set_cap(&machine.alm).await).await;
    let [done, out, late] = [(); 3].map(|()| Uuid::now_v7());
    let call = |id: Uuid| json!({ "chargeId": id, "attempt": 1, "estimateHundredths": 20 });
    let charged = |id: Uuid| json!({ "chargeId": id, "attempt": 1, "outcome": "charged", "actualHundredths": 7 });
    ok::<Value>(machine.alm.post_as("mini", reserve, &call(done)).await).await;
    // This is in the backup, and the rest only in the file that breaks.
    machine.wait(15).await;
    let alm = &machine.alm;
    ok::<Value>(alm.post_as("mini", settle, &charged(done)).await).await;
    ok::<Value>(alm.post_as("mini", reserve, &call(out)).await).await;
    let (folder, clock) = machine.kill();
    break_page_of(&folder.path().join("data"), "entities_by_project").await;

    let machine = Machine::start(folder, clock).await;
    let alm = &machine.alm;
    let openai = async || {
        let caps: Value = ok(alm.get("/api/providers/caps").await).await;
        let cap = &caps["caps"][0];
        json!([
            cap["capHundredths"],
            cap["spentHundredths"],
            cap["reservedHundredths"]
        ])
    };
    assert_eq!(openai().await, json!([null, 7, 20]));
    let refused = alm.post_as("mini", reserve, &call(late)).await;
    assert_eq!(refusal(refused).await.0, "recovered");
    assert_eq!(refusal(set_cap(alm).await).await.0, "recovered");
    // The one that was out is unclear, and its worker can't talk it away.
    let refused = alm.post_as("mini", settle, &charged(out)).await;
    assert_eq!(refused.status(), StatusCode::CONFLICT);

    let seen = json!({ "epoch": 1 });
    ok::<Value>(alm.post("/api/recovery/acknowledge", &seen).await).await;
    let refused = alm.post_as("mini", reserve, &call(late)).await;
    assert_eq!(refused.status(), StatusCode::CONFLICT, "nobody set a cap");
    ok::<Value>(set_cap(alm).await).await;
    ok::<Value>(alm.post_as("mini", reserve, &call(late)).await).await;
    assert_eq!(openai().await, json!([100, 7, 40]));
}

/// It breaks before the update that counts tries, and this release is the first to see it.
#[sqlx::test]
async fn no_call_is_forgotten_in_a_file_from_before_tries_were_counted() {
    let machine = Machine::new().await;
    let alm = &machine.alm;
    alm.project().await;
    let cap = alm.request(Method::PUT, "/api/providers/openai/cap");
    let cap = cap.json(&json!({ "capHundredths": 100 })).send().await;
    ok::<Value>(cap.unwrap()).await;
    machine.wait(15).await;
    // Only the file that breaks has this one.
    let call = json!({ "chargeId": Uuid::now_v7(), "attempt": 1, "estimateHundredths": 20 });
    let path = "/api/providers/openai/metered/reserve";
    ok::<Value>(alm.post_as("mini", path, &call).await).await;
    let (folder, clock) = machine.kill();
    let data = folder.path().join("data");
    let options = SqliteConnectOptions::new().filename(data.join("studio.db"));
    let mut db = SqliteConnection::connect_with(&options).await.unwrap();
    for sql in [
        "alter table metered_charges drop column attempt",
        "delete from _sqlx_migrations where version = 4",
    ] {
        sqlx::query(sql).execute(&mut db).await.unwrap();
    }
    db.close().await.unwrap();
    break_page_of(&data, "entities_by_project").await;

    let machine = Machine::start(folder, clock).await;
    let kept: (String, i64, i64) =
        sqlx::query_as("select state, estimate, attempt from metered_charges")
            .fetch_one(&machine.alm.db.reader)
            .await
            .unwrap();
    assert_eq!(kept, ("unknown".to_owned(), 20, 1));
}

/// Caps and calls are no changes of the history, so a file from before them has the same `seq` as its backup.
#[sqlx::test]
async fn a_file_from_before_a_cap_was_taken_back_or_a_call_was_made_is_noticed() {
    let reserve = "/api/providers/openai/metered/reserve";
    let settle = "/api/providers/openai/metered/settle";
    let set_cap = async |alm: &Alm, cap: Value| {
        let request = alm.request(Method::PUT, "/api/providers/openai/cap");
        let request = request.json(&json!({ "capHundredths": cap }));
        request.send().await.unwrap()
    };
    let [open, late] = [(); 2].map(|()| Uuid::now_v7());
    let call = |id: Uuid| json!({ "chargeId": id, "attempt": 1, "estimateHundredths": 20 });
    for (what, after) in [
        ("the cap was taken back", json!([null, 0, 20])),
        ("a call went out", json!([null, 0, 40])),
        ("a call was charged", json!([null, 7, 0])),
    ] {
        let machine = Machine::new().await;
        let alm = &machine.alm;
        alm.project().await;
        ok::<Value>(set_cap(alm, json!(100)).await).await;
        ok::<Value>(alm.post_as("mini", reserve, &call(open)).await).await;
        machine.wait(0).await;
        let old = machine.copy();
        match what {
            "the cap was taken back" => {
                ok::<Value>(set_cap(alm, Value::Null).await).await;
            }
            "a call went out" => {
                ok::<Value>(alm.post_as("mini", reserve, &call(late)).await).await;
            }
            _ => {
                let body = json!({ "chargeId": open, "attempt": 1, "outcome": "charged", "actualHundredths": 7 });
                ok::<Value>(alm.post_as("mini", settle, &body).await).await;
            }
        }
        // Such a change is backed up long before the usual quarter of an hour is over.
        machine.wait(1).await;
        let made = backups(&machine.data());
        assert_eq!(made.len(), 2, "{what}");
        assert_eq!(made[0].1["seq"], made[1].1["seq"], "{what}");
        assert_eq!(made[1].1["meteredSeq"], 3, "{what}");

        let (folder, clock) = machine.kill();
        let data = folder.path().join("data");
        for name in ["studio.db", "studio.db-wal", "studio.db-shm"] {
            drop(fs::remove_file(data.join(name)));
            drop(fs::copy(
                old.path().join("data").join(name),
                data.join(name),
            ));
        }
        let machine = Machine::start(folder, clock).await;
        let alm = &machine.alm;
        let recovery = machine.synced("scope=studio").await.recovery;
        assert_eq!(recovery.unwrap().epoch, 1, "{what}");
        let caps: Value = ok(alm.get("/api/providers/caps").await).await;
        let cap = &caps["caps"][0];
        let now = json!([
            cap["capHundredths"],
            cap["spentHundredths"],
            cap["reservedHundredths"]
        ]);
        assert_eq!(now, after, "{what}");
        let states: Vec<String> = sqlx::query_scalar("select distinct state from metered_charges")
            .fetch_all(&alm.db.reader)
            .await
            .unwrap();
        let state = if what == "a call was charged" {
            "charged"
        } else {
            "unknown"
        };
        assert_eq!(states, [state], "{what}");
        let refused = alm.post_as("mini", reserve, &call(Uuid::now_v7())).await;
        assert_eq!(refusal(refused).await.0, "recovered", "{what}");
    }
}

/// The server looks every 20 seconds whether a backup is due, and at once when money moved.
#[sqlx::test]
async fn a_change_to_a_cap_wakes_whoever_makes_the_backups() {
    let clock = Clock::by_hand(START);
    let alm = Alm::start_at(clock.clone(), |_| {}).await;
    let data = data_of(&alm);
    let wait_for = async |many: usize| {
        let from = Instant::now();
        while backups(&data).len() < many {
            assert!(from.elapsed() < Duration::from_secs(10), "it makes none");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    wait_for(1).await;
    clock.set(START + time::Duration::minutes(1));
    let request = alm.request(Method::PUT, "/api/providers/openai/cap");
    let request = request.json(&json!({ "capHundredths": 100 }));
    ok::<Value>(request.send().await.unwrap()).await;
    wait_for(2).await;
}

fn data_of(alm: &Alm) -> PathBuf {
    alm.folder.path().join("data")
}

#[expect(clippy::cognitive_complexity, reason = "it is one story, in order")]
async fn nothing_is_bought_until_he_has_seen_it(machine: &Machine, story: Story) {
    let alm = &machine.alm;
    let shot = alm.shot(story).await;
    // A price is free.
    let priced = quote(alm, story.project, &[item(shot, "Turn")], 100).await;
    let id = Uuid::now_v7();
    let request =
        json!({ "id": id, "quoteId": priced, "capCenticredits": 100, "reason": "A face" });
    let refused = alm.post("/api/approvals", &request).await;
    assert_eq!(refusal(refused).await.0, "recovered");
    let yes = json!({ "decision": "approved" });
    let refused = alm.post(&format!("/api/approvals/{id}/decide"), &yes).await;
    assert_eq!(refusal(refused).await.0, "recovered");
    // Nor in a shell, once the server is gone.
    let error = budget().run(config_in(machine.copy().path())).await;
    let error = error.unwrap_err().to_string();
    assert!(error.contains("came back from a backup"), "{error}");

    // Only the director can say that he has seen it, and only the one he saw.
    let acknowledge = "/api/recovery/acknowledge";
    let by_agent = alm
        .post_as("scout", acknowledge, &json!({ "epoch": 1 }))
        .await;
    assert_eq!(by_agent.status(), StatusCode::FORBIDDEN);
    let agent = alm.request(Method::GET, "/api/sync?scope=studio");
    let agent = agent.header("X-ALM-Agent", "scout").send().await.unwrap();
    assert!(!agent.text().await.unwrap().contains("quarantine"));
    let earlier: Value = ok(alm.post(acknowledge, &json!({ "epoch": 0 })).await).await;
    assert_eq!(earlier["recovery"]["epoch"], 1);
    for _ in 0..2 {
        let done: Value = ok(alm.post(acknowledge, &json!({ "epoch": 1 })).await).await;
        assert_eq!(done, json!({ "epoch": 1, "recovery": null }));
    }
    let now: Value = ok(alm.get("/api/recovery").await).await;
    assert_eq!(now, json!({ "epoch": 1, "recovery": null }));
    assert_eq!(machine.synced("scope=studio").await.recovery, None);
    ok::<Value>(alm.post("/api/approvals", &request).await).await;
    decide(alm, id, 100).await;
    let folder = machine.copy();
    budget().run(config_in(folder.path())).await.unwrap();
}

/// What the director allowed by chat.
fn budget() -> Grant {
    let words = "--credits|7|--provider|fake|--note|By chat|--expires|2999-01-01";
    let words: Vec<String> = words.split('|').map(str::to_owned).collect();
    Grant::from_args(&words).unwrap()
}

#[sqlx::test]
async fn what_can_not_be_read_ends_what_is_added_to_the_backup() {
    for way in ["cut short", "emptied", "written over"] {
        let machine = Machine::new().await;
        let story = machine.alm.story().await;
        machine.say(story, 1, "In the backup").await;
        machine.wait(0).await;
        for rev in 2..60 {
            let line = format!("{rev} {}", "words ".repeat(200));
            machine.say(story, rev, &line).await;
        }
        let (folder, clock) = machine.kill();
        let data = folder.path().join("data");
        // Puts the `-wal` file into the database, so that what is damaged is all there is.
        break_page_of(&data, "entities_by_project").await;
        let mut bytes = fs::read(data.join("studio.db")).unwrap();
        match way {
            "cut short" => bytes.truncate(bytes.len() - 8 * 4096),
            "emptied" => bytes.clear(),
            _ => bytes[..100].fill(b'?'),
        }
        fs::write(data.join("studio.db"), &bytes).unwrap();
        let damaged = bytes;

        let machine = Machine::start(folder, clock).await;
        let synced = machine.synced("scope=studio").await;
        let recovery = synced.recovery.unwrap();
        // Only one of these still has anything after the backup that can be read, and not all of it.
        let is_some = (1..58).contains(&recovery.salvaged);
        assert_eq!(is_some, way == "cut short", "{way}: {}", recovery.salvaged);
        let line = machine.line(story).await;
        let line = line.as_str().unwrap();
        let last = recovery.salvaged + 1;
        let is_last = if is_some {
            line.starts_with(&format!("{last} "))
        } else {
            line == "In the backup"
        };
        assert!(is_last, "{way}: {line}");
        assert_eq!(synced.seq, 3 + recovery.salvaged, "{way}");
        let kept = fs::read(Path::new(&recovery.quarantine).join("studio.db"));
        assert!(kept.unwrap() == damaged, "{way}");
        // It goes on from here, with history whole.
        machine.say(story, recovery.salvaged + 2, "Again").await;
        machine.wait(0).await;
        assert_eq!(backups(&machine.data()).pop().unwrap().1["epoch"], 1);
    }
}

#[sqlx::test]
async fn a_database_that_is_gone_or_went_back_comes_back_too() {
    let machine = Machine::new().await;
    let story = machine.alm.story().await;
    let (early, clock) = machine.kill();
    let machine = Machine::start(early, clock).await;
    let old = tempfile::tempdir().unwrap();
    copy_folder(&machine.data(), old.path());
    machine.say(story, 1, "Later").await;
    machine.wait(0).await;
    let (folder, mut clock) = machine.kill();
    let mut folder = folder;
    for (epoch, puts_old_back) in [(1, false), (2, true)] {
        let data = folder.path().join("data");
        for name in ["studio.db", "studio.db-wal", "studio.db-shm"] {
            drop(fs::remove_file(data.join(name)));
            if puts_old_back {
                drop(fs::copy(old.path().join(name), data.join(name)));
            }
        }
        let machine = Machine::start(folder, clock).await;
        let synced = machine.synced("scope=studio").await;
        assert_eq!(
            (synced.epoch, synced.recovery.unwrap().epoch),
            (epoch, epoch)
        );
        assert_eq!(machine.line(story).await, "Later");
        (folder, clock) = machine.kill();
    }
}

#[cfg(unix)]
#[sqlx::test]
async fn a_file_that_may_not_be_read_or_a_full_disk_is_no_damage() {
    use std::os::unix::fs::PermissionsExt;

    let machine = Machine::new().await;
    let story = machine.alm.story().await;
    machine.wait(0).await;
    // The disk is full: SQLite can't make the file any larger.
    let full = "pragma max_page_count = 1";
    let writer = SqliteConnectOptions::new().filename(machine.data().join("studio.db"));
    let mut other = SqliteConnection::connect_with(&writer).await.unwrap();
    let pages: i64 = sqlx::query_scalar(full)
        .fetch_one(&mut other)
        .await
        .unwrap();
    let big = "x".repeat(64 * 1024);
    let grow = "insert into memos (id, started_at) values ($1, 0)";
    let error = sqlx::query(grow).bind(&big).execute(&mut other).await;
    let error = error.unwrap_err();
    let code = error.as_database_error().unwrap().code();
    assert_eq!(code.as_deref(), Some("13"), "{pages}");
    other.close().await.unwrap();
    machine.say(story, 1, "Still here").await;

    let (folder, clock) = machine.kill();
    let file = folder.path().join("data/studio.db");
    let before = database(file.parent().unwrap());
    let mode = |mode| fs::set_permissions(&file, fs::Permissions::from_mode(mode)).unwrap();
    mode(0o000);
    if fs::read(&file).is_err() {
        let refused = Studio::open(config_in(folder.path()), NOWHERE, clock.clone()).await;
        let error = refused.unwrap_err().to_string();
        assert!(error.contains("unable to open"), "{error}");
        assert!(files(&folder.path().join("data/quarantine")).is_empty());
    }
    mode(0o600);
    assert_eq!(database(file.parent().unwrap()), before);
    let machine = Machine::start(folder, clock).await;
    assert_eq!(machine.synced("scope=studio").await.epoch, 0);
    assert_eq!(machine.line(story).await, "Still here");
}

#[sqlx::test]
async fn without_a_whole_backup_nothing_is_touched() {
    let machine = Machine::new().await;
    machine.alm.story().await;
    machine.wait(0).await;
    let (folder, clock) = machine.kill();
    let data = folder.path().join("data");
    break_page_of(&data, "changes").await;
    let mut bytes = fs::read(data.join("studio.db")).unwrap();
    bytes[..100].fill(0);
    fs::write(data.join("studio.db"), bytes).unwrap();
    for (file, _) in backups(&data) {
        let mut bytes = fs::read(&file).unwrap();
        let middle = bytes.len() / 2;
        bytes[middle] ^= 1;
        fs::write(file, bytes).unwrap();
    }
    let before = database(&data);
    let refused = Studio::open(config_in(folder.path()), NOWHERE, clock).await;
    let error = refused.unwrap_err().to_string();
    assert!(error.contains("no whole backup"), "{error}");
    assert_eq!(database(&data), before);
    assert!(!data.join("quarantine").exists());
}

#[sqlx::test]
async fn a_crash_anywhere_in_a_recovery_only_starts_it_over() {
    let provider = Provider::with(&[Mood::Charge(300)]);
    let machine = Machine::new().await;
    let bought = a_day_of_work(&machine, &provider).await;
    let (damaged, clock) = machine.kill();
    break_page_of(&damaged.path().join("data"), "entities_by_project").await;
    let found = database(&damaged.path().join("data"));
    let mut salvaged = None;
    for steps in 1.. {
        let folder = tempfile::tempdir().unwrap();
        copy_folder(damaged.path(), folder.path());
        let mut config = config_in(folder.path());
        config.fuse = Fuse::lit(steps);
        let first = Studio::open(config.clone(), NOWHERE, clock.clone()).await;
        assert_eq!(first.is_err(), config.fuse.is_out(), "{steps}");
        drop(first);
        // Whatever it had done by then, the next start ends with the same studio.
        let machine = Machine::start(folder, clock.clone()).await;
        let synced = machine.synced("scope=studio").await;
        let recovery = synced.recovery.unwrap();
        assert_eq!((synced.epoch, recovery.epoch), (1, 1), "{steps}");
        assert_eq!(
            *salvaged.get_or_insert(recovery.salvaged),
            recovery.salvaged
        );
        assert_eq!(database(Path::new(&recovery.quarantine)), found, "{steps}");
        assert_eq!(
            files(&machine.data().join("quarantine")).len(),
            1,
            "{steps}"
        );
        assert_eq!(machine.line(bought.story).await, "After it", "{steps}");
        assert_eq!(states(&machine.alm, bought.later).await[0][0], "unknown");
        if !config.fuse.is_out() {
            assert!(steps > 7, "it was only stopped in {steps} places");
            return;
        }
    }
}

#[sqlx::test]
async fn a_crash_anywhere_in_a_backup_leaves_the_ones_before() {
    let machine = Machine::new().await;
    let story = machine.alm.story().await;
    machine.wait(0).await;
    machine.say(story, 1, "Later").await;
    let (first, clock) = machine.kill();
    for steps in 1.. {
        let folder = tempfile::tempdir().unwrap();
        copy_folder(first.path(), folder.path());
        let data = folder.path().join("data");
        let mut config = config_in(folder.path());
        config.fuse = Fuse::lit(steps);
        let studio = Studio::open(config.clone(), NOWHERE, clock.clone())
            .await
            .unwrap();
        assert_eq!(studio.tick().await.is_err(), config.fuse.is_out());
        drop(studio);
        let made = backups(&data);
        assert_eq!(made[0].1["seq"], 2);
        // One counts only from its manifest on, and with that it is whole.
        for (file, manifest) in &made {
            assert_eq!(manifest["size"], fs::metadata(file).unwrap().len());
        }
        let machine = Machine::start(folder, clock.clone()).await;
        machine.wait(0).await;
        let copies = files(&data.join("backups"));
        assert_eq!(copies.len(), backups(&data).len() * 2, "{copies:?}");
        if !config.fuse.is_out() {
            return;
        }
    }
}

#[sqlx::test]
async fn damage_found_while_it_runs_stops_all_writing_until_the_next_start() {
    let machine = Machine::new().await;
    let story = machine.alm.story().await;
    machine.say(story, 1, "Safe").await;
    machine.wait(0).await;
    let file = machine.data().join("studio.db");
    sqlx::query("pragma wal_checkpoint(truncate)")
        .execute(&machine.alm.db.writer)
        .await
        .unwrap();
    let mut bytes = fs::read(&file).unwrap();
    bytes[4096..].fill(0xa5);
    fs::write(&file, bytes).unwrap();
    // It has some pages in memory, so it may take a while to look at the file again.
    let mut last = StatusCode::OK;
    for _ in 0..200 {
        let story = json!([create(
            "project",
            Uuid::now_v7(),
            None,
            crate::harness::project_data("studio")
        )]);
        last = machine.alm.try_change(story).await.status();
        if last != StatusCode::OK {
            break;
        }
    }
    assert_eq!(last, StatusCode::SERVICE_UNAVAILABLE);
    let refused = machine.alm.try_change(json!([])).await;
    assert_eq!(refused.status(), StatusCode::SERVICE_UNAVAILABLE);
    let body: Value = refused.json().await.unwrap();
    assert_eq!(body["error"]["code"], "damaged");

    let (folder, clock) = machine.kill();
    let machine = Machine::start(folder, clock).await;
    assert_eq!(machine.synced("scope=studio").await.epoch, 1);
    assert_eq!(machine.line(story).await, "Safe");
    assert!(!machine.data().join("studio.suspect").exists());
}

#[sqlx::test]
async fn a_page_and_a_worker_from_before_are_told_and_can_compare() {
    let machine = Machine::new().await;
    let story = machine.alm.story().await;
    let project = story.project;
    let render =
        |id: Uuid| json!({ "id": id, "type": "render", "projectId": project, "input": {} });
    let job = Uuid::now_v7();
    ok::<Value>(machine.alm.post("/api/jobs", &render(job)).await).await;
    let held = claim(&machine.alm, "mini", &["render"]).await.unwrap();
    machine.wait(0).await;
    machine.say(story, 1, "Lost").await;
    let (folder, clock) = machine.kill();
    fs::write(folder.path().join("data/studio.db"), "gone").unwrap();
    fs::write(folder.path().join("data/studio.db-wal"), "gone").unwrap();
    let machine = Machine::start(folder, clock).await;
    let alm = &machine.alm;

    // The worker lost its job, and somebody else gets it.
    let done = json!({ "lease": held["lease"], "status": "succeeded" });
    let late = alm.post(&format!("/api/worker/jobs/{job}"), &done).await;
    assert_eq!(late.status(), StatusCode::CONFLICT);
    machine.wait(0).await;
    let again = claim(alm, "mini", &["render"]).await.unwrap();
    assert_eq!(again["job"]["id"], json!(job));
    assert_eq!(again["job"]["data"]["attempt"], 2);

    // Somebody else writes until there are as many changes as before.
    machine.say(story, 1, "Somebody else").await;
    let head = machine.synced("scope=studio").await.seq;
    let request = alm.http.get(format!("{}/api/events", alm.origin));
    let request = request
        .header("Last-Event-ID", head)
        .header("X-ALM-Epoch", 0);
    let reset = Events::read(request.send().await.unwrap()).next().await;
    assert_eq!(reset.name, "reset");
    let late = alm
        .request(Method::POST, "/api/changes")
        .header("X-ALM-Epoch", 0)
        .json(&json!({ "id": Uuid::now_v7(), "label": "Late", "ops": [] }));
    let late = late.send().await.unwrap();
    assert_eq!(late.status(), StatusCode::TOO_EARLY);

    // What it can compare its own copies with is from before anybody went on.
    let base = machine
        .synced(&format!("scope=project&project={project}&base=0"))
        .await;
    let beat = base
        .entities
        .iter()
        .find(|one| one.id == story.beat)
        .unwrap();
    assert_eq!((beat.rev, &beat.data["line"]), (1, &json!("It’s ten p.m.")));
    assert!(base.entities.iter().all(|one| one.id != job));
    let studio = machine.synced("scope=studio&base=0").await;
    assert_eq!(studio.entities.len(), 1);
    assert_eq!((studio.seq, base.seq), (base.seq, 4));
}

/// Somebody was away for two recoveries, and the second one started from a backup older than the first.
#[sqlx::test]
async fn an_earlier_recovery_is_not_forgotten() {
    let machine = Machine::new().await;
    let story = machine.alm.story().await;
    machine.wait(0).await;
    machine.say(story, 1, "Lost for good").await;
    let (folder, clock) = machine.kill();
    let data = folder.path().join("data");
    let old = backups(&data);
    fs::remove_file(data.join("studio.db")).unwrap();
    let machine = Machine::start(folder, clock).await;
    let first = machine.synced("scope=studio").await.seq;
    machine.say(story, 1, "In the second life").await;
    machine.wait(20).await;
    let (folder, clock) = machine.kill();
    let data = folder.path().join("data");
    for (file, _) in backups(&data) {
        if !old
            .iter()
            .any(|(known, _)| known.file_name() == file.file_name())
        {
            fs::remove_file(file).unwrap();
        }
    }
    break_page_of(&data, "entities_by_project").await;

    let machine = Machine::start(folder, clock).await;
    let now = machine.synced("scope=studio").await;
    assert_eq!(
        (now.epoch, machine.line(story).await),
        (2, json!("In the second life"))
    );
    let base = |epoch: i64| format!("scope=project&project={}&base={epoch}", story.project);
    let before_both = machine.synced(&base(0)).await;
    let line = |synced: &Synced| {
        let mut beats = synced.entities.iter();
        beats.find(|one| one.id == story.beat).unwrap().data["line"].clone()
    };
    assert_eq!(
        (before_both.seq, line(&before_both)),
        (first, json!("It’s ten p.m."))
    );
    assert_eq!(line(&machine.synced(&base(1)).await), "In the second life");
}

#[sqlx::test]
async fn a_second_server_never_opens_the_same_studio() {
    let machine = Machine::new().await;
    let config = config_in(machine.alm.folder.path());
    let second = Studio::open(config, NOWHERE, Clock::default()).await;
    let error = second.unwrap_err().to_string();
    assert!(error.contains("running already"), "{error}");
}

/// A paid job that a worker still holds goes nowhere either.
#[sqlx::test]
async fn a_worker_that_was_about_to_buy_is_stopped() {
    let machine = Machine::new().await;
    let alm = &machine.alm;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let priced = quote(alm, story.project, &[item(shot, "Turn")], 100).await;
    let approval = ask(alm, priced, 100).await;
    decide(alm, approval, 100).await;
    let held = claim(alm, "mini", &["generate"]).await.unwrap();
    machine.wait(0).await;
    let (folder, clock) = machine.kill();
    fs::remove_file(folder.path().join("data/studio.db")).unwrap();
    let machine = Machine::start(folder, clock).await;
    let asked = report(&machine.alm, &held, json!({ "type": "submitting" })).await;
    assert_eq!(asked.status(), StatusCode::CONFLICT);
    assert_eq!(
        states(&machine.alm, approval).await,
        [json!(["unknown", 100])]
    );
}

/// Found by the simulation: the crash comes after the new database took its place and before that was written
/// down, and then the file is damaged again.
#[sqlx::test]
async fn a_second_recovery_never_takes_up_the_first() {
    let machine = Machine::new().await;
    let story = machine.alm.story().await;
    machine.wait(0).await;
    let (damaged, clock) = machine.kill();
    let lose = |folder: &TempDir| {
        for name in ["studio.db", "studio.db-wal"] {
            drop(fs::remove_file(folder.path().join("data").join(name)));
        }
    };
    lose(&damaged);
    for steps in 1.. {
        let folder = tempfile::tempdir().unwrap();
        copy_folder(damaged.path(), folder.path());
        let mut config = config_in(folder.path());
        config.fuse = Fuse::lit(steps);
        let stopped = Studio::open(config, NOWHERE, clock.clone()).await;
        assert!(stopped.is_err(), "it was never in its place");
        drop(stopped);
        if !folder.path().join("data/studio.db").exists() {
            continue;
        }
        let machine = Machine::start(folder, clock).await;
        machine.wait(0).await;
        let (folder, clock) = machine.kill();
        lose(&folder);
        let machine = Machine::start(folder, clock).await;
        assert_eq!(machine.synced("scope=studio").await.epoch, 2);
        assert_eq!(files(&machine.data().join("quarantine")).len(), 2);
        assert_eq!(machine.line(story).await, "It’s ten p.m.");
        return;
    }
}

/// Changes something in a database that nobody has open, and leaves all of it in the one file.
async fn meddle(data: &Path, sql: &'static str) {
    let options = SqliteConnectOptions::new().filename(data.join("studio.db"));
    let mut db = SqliteConnection::connect_with(&options).await.unwrap();
    let done = sqlx::query(sql).execute(&mut db).await.unwrap();
    assert!(done.rows_affected() > 0, "{sql}");
    db.close().await.unwrap();
}

/// Its id would be known, and then a device that sends it again hears that it is there already.
#[sqlx::test]
async fn a_change_that_lost_some_of_what_it_wrote_is_not_added() {
    // How many revisions of the change with three are left, and which way they went.
    for (way, sql) in [
        (
            "the last is gone",
            "delete from revisions where rowid = (select max(rowid) from revisions where seq = 4)",
        ),
        (
            "one inside is gone",
            "delete from revisions where rowid = (select max(rowid) - 1 from revisions where seq = 4)",
        ),
        (
            "all of them are gone",
            "delete from revisions where seq = 4",
        ),
        (
            "everything from its middle on is gone",
            "delete from revisions where rowid > (select min(rowid) from revisions where seq = 4)",
        ),
        (
            "nobody can say how many there were",
            "update changes set wrote = null where seq = 4",
        ),
    ] {
        let machine = Machine::new().await;
        let story = machine.alm.story().await;
        machine.wait(0).await;
        machine.say(story, 1, "All there").await;
        let line = |line: &str| {
            let data = beat_data(story.scene, line);
            create("beat", Uuid::now_v7(), Some(story.project), data)
        };
        let ops = json!([
            patch(story.beat, 2, json!({ "line": "Half there" })),
            line("New"),
            line("Newer")
        ]);
        let change = json!({ "id": Uuid::now_v7(), "label": "Three things", "ops": ops });
        let first = machine.alm.post("/api/changes", &change).await;
        assert_eq!(ok::<Entities>(first).await.seq, 4);
        machine.alm.shot(story).await;
        let (folder, clock) = machine.kill();
        let data = folder.path().join("data");
        meddle(&data, sql).await;
        break_page_of(&data, "entities_by_project").await;

        let machine = Machine::start(folder, clock).await;
        let recovery = machine.synced("scope=studio").await.recovery.unwrap();
        assert_eq!(recovery.salvaged, 1, "{way}");
        assert_eq!(machine.line(story).await, "All there", "{way}");
        // The page still has it and sends it again, and now all of it is there.
        let again = machine.alm.post("/api/changes", &change).await;
        assert_eq!(ok::<Entities>(again).await.entities.len(), 3, "{way}");
        assert_eq!(machine.line(story).await, "Half there", "{way}");
        for op in &ops.as_array().unwrap()[1..] {
            let id = op["id"].as_str().unwrap().parse().unwrap();
            assert_eq!(machine.alm.data(id).await["line"], op["data"]["line"]);
        }
    }
}

/// A change can write nothing at all, and that is no reason to stop there.
#[sqlx::test]
async fn a_change_that_wrote_nothing_is_added_like_any_other() {
    let machine = Machine::new().await;
    let story = machine.alm.story().await;
    machine.wait(0).await;
    assert!(machine.alm.change(json!([])).await.entities.is_empty());
    machine.say(story, 1, "After it").await;
    let (folder, clock) = machine.kill();
    break_page_of(&folder.path().join("data"), "entities_by_project").await;
    let machine = Machine::start(folder, clock).await;
    let recovery = machine.synced("scope=studio").await.recovery.unwrap();
    assert_eq!(recovery.salvaged, 2);
    assert_eq!(machine.line(story).await, "After it");
}

#[sqlx::test]
async fn a_budget_is_only_recorded_where_nobody_else_is_and_nothing_is_lost() {
    let refused = async |folder: &TempDir, why: &str| {
        let before = database(&folder.path().join("data"));
        let error = budget().run(config_in(folder.path())).await;
        let error = error.unwrap_err().to_string();
        assert!(error.contains(why), "{error}");
        assert_eq!(database(&folder.path().join("data")), before);
    };
    refused(&tempfile::tempdir().unwrap(), "there is none yet").await;

    let machine = Machine::new().await;
    let story = machine.alm.story().await;
    refused(&machine.alm.folder, "is running").await;
    let early = machine.copy();
    machine.say(story, 1, "Later").await;
    machine.wait(0).await;
    let (folder, clock) = machine.kill();
    // Somebody put an older file back. With an approval in it, it would be as far as its backup.
    let data = folder.path().join("data");
    for name in ["studio.db", "studio.db-wal", "studio.db-shm"] {
        drop(fs::remove_file(data.join(name)));
        drop(fs::copy(
            early.path().join("data").join(name),
            data.join(name),
        ));
    }
    refused(&folder, "older than its own backup").await;
    fs::write(data.join("studio.db"), "?".repeat(8192)).unwrap();
    refused(&folder, "isn't ready").await;
    for name in ["studio.db", "studio.db-wal", "studio.db-shm"] {
        drop(fs::remove_file(data.join(name)));
    }
    refused(&folder, "the database is gone").await;

    // The server finds all of that by itself, and then money waits for the director.
    let machine = Machine::start(folder, clock).await;
    assert_eq!(machine.line(story).await, "Later");
    refused(&machine.copy(), "came back from a backup").await;
}

/// Every file in the backups, with what is in it.
fn kept(data: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let all = files(&data.join("backups")).into_iter();
    all.map(|file| (file.clone(), fs::read(file).unwrap()))
        .collect()
}

#[sqlx::test]
async fn a_studio_that_was_backed_up_is_never_taken_for_a_new_one() {
    for way in [
        "the manifest says nothing",
        "the manifest is gone",
        "only the manifest is left",
        "only half of one is left",
    ] {
        let machine = Machine::new().await;
        machine.alm.story().await;
        machine.wait(0).await;
        let (folder, clock) = machine.kill();
        let data = folder.path().join("data");
        let (file, _) = backups(&data).pop().unwrap();
        let manifest = file.with_extension("json");
        match way {
            "the manifest says nothing" => fs::write(manifest, "{ \"seq\": 2").unwrap(),
            "the manifest is gone" => fs::remove_file(manifest).unwrap(),
            "only the manifest is left" => fs::remove_file(file).unwrap(),
            _ => {
                fs::remove_file(file).unwrap();
                fs::rename(&manifest, manifest.with_extension("half")).unwrap();
            }
        }
        for name in ["studio.db", "studio.db-wal", "studio.db-shm"] {
            drop(fs::remove_file(data.join(name)));
        }
        let before = kept(&data);
        assert!(!before.is_empty());
        for _ in 0..2 {
            let refused = Studio::open(config_in(folder.path()), NOWHERE, clock.clone()).await;
            let error = refused.unwrap_err().to_string();
            let backups = data.join("backups");
            assert!(error.contains("no whole backup"), "{way}: {error}");
            assert!(error.contains(backups.to_str().unwrap()), "{way}: {error}");
            assert_eq!(kept(&data), before, "{way}");
            assert!(!data.join("studio.db").exists(), "{way}");
            assert!(!data.join("quarantine").exists(), "{way}");
        }
    }
    // Nothing was ever backed up here. Somebody only looked.
    let folder = tempfile::tempdir().unwrap();
    let backups = folder.path().join("data/backups");
    fs::create_dir_all(&backups).unwrap();
    fs::write(backups.join(".DS_Store"), "").unwrap();
    Studio::open(config_in(folder.path()), NOWHERE, Clock::by_hand(START))
        .await
        .unwrap();
}

/// It may be the only one that has the last day in it, so it is there for as long as nobody takes it away.
#[sqlx::test]
async fn a_backup_that_nobody_can_place_is_never_deleted() {
    for has_manifest in [true, false] {
        let machine = Machine::new().await;
        let story = machine.alm.story().await;
        machine.wait(0).await;
        machine.say(story, 1, "Only in the last one").await;
        machine.wait(20).await;
        let (folder, clock) = machine.kill();
        let data = folder.path().join("data");
        let (file, _) = backups(&data).pop().unwrap();
        if has_manifest {
            fs::write(file.with_extension("json"), "?").unwrap();
        } else {
            fs::remove_file(file.with_extension("json")).unwrap();
        }
        let last = fs::read(&file).unwrap();
        for name in ["studio.db", "studio.db-wal", "studio.db-shm"] {
            drop(fs::remove_file(data.join(name)));
        }
        let machine = Machine::start(folder, clock).await;
        assert_eq!(machine.line(story).await, "It’s ten p.m.");
        for rev in 1..10 {
            machine.say(story, rev, &format!("On and on {rev}")).await;
            machine.wait(60 * 24 * 40).await;
        }
        let file = machine
            .data()
            .join("backups")
            .join(file.file_name().unwrap());
        assert!(fs::read(file).unwrap() == last);
    }
}

#[sqlx::test]
async fn what_a_manifest_only_says_never_replaces_a_whole_database() {
    for way in ["its bytes are others", "it says too much"] {
        let machine = Machine::new().await;
        let story = machine.alm.story().await;
        machine.wait(0).await;
        machine.say(story, 1, "Newer than any backup").await;
        let (folder, clock) = machine.kill();
        let data = folder.path().join("data");
        let (file, mut manifest) = backups(&data).pop().unwrap();
        manifest["seq"] = json!(9_000);
        manifest["epoch"] = json!(7);
        fs::write(file.with_extension("json"), manifest.to_string()).unwrap();
        if way == "its bytes are others" {
            let mut bytes = fs::read(&file).unwrap();
            let middle = bytes.len() / 2;
            bytes[middle] ^= 1;
            fs::write(&file, bytes).unwrap();
        }
        let machine = Machine::start(folder, clock).await;
        let synced = machine.synced("scope=studio").await;
        assert_eq!((synced.epoch, synced.recovery), (0, None), "{way}");
        assert_eq!(machine.line(story).await, "Newer than any backup", "{way}");
        assert!(!machine.data().join("quarantine").exists(), "{way}");
    }
}

/// The page with the newest change is gone. Nothing else reads it when nobody does anything.
#[sqlx::test]
async fn damage_that_only_the_backup_finds_stops_all_writing_too() {
    let machine = Machine::new().await;
    machine.alm.story().await;
    let (folder, clock) = machine.kill();
    let data = folder.path().join("data");
    meddle(&data, "update changes set label = 'Whole'").await;
    let studio = Studio::open(config_in(folder.path()), NOWHERE, clock)
        .await
        .unwrap();
    break_page_of(&data, "changes").await;
    assert!(!data.join("studio.suspect").exists());
    let error = studio.tick().await.unwrap_err().to_string();
    assert!(error.contains("malformed"), "{error}");
    assert!(data.join("studio.suspect").exists());
}

/// A large studio takes a while to copy. Quitting doesn't wait for that, and still leaves nothing behind that
/// goes on in the folder.
#[sqlx::test]
async fn stopping_gives_up_a_backup_and_lets_go_of_the_folder() {
    let folder = tempfile::tempdir().unwrap();
    let data = folder.path().join("data");
    let start = async || {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let from = Instant::now();
        let server = Server::start(config_in(folder.path()), listener).await;
        (server.unwrap(), from.elapsed())
    };
    let (first, _) = start().await;
    let grow =
        "with recursive some (n) as (select 1 union all select n + 1 from some where n < 400000)
        insert into memos (id, bytes, started_at) select n || hex(randomblob(200)), 0, 0 from some";
    sqlx::query(grow).execute(&first.db().writer).await.unwrap();
    first.stop().await;
    let before = backups(&data);

    let (server, _) = start().await;
    let copy = data.join("backups/unfinished.tmp");
    let from = Instant::now();
    while !copy.exists() {
        assert!(from.elapsed() < Duration::from_secs(5), "it makes none");
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    let from = Instant::now();
    server.stop().await;
    let took = from.elapsed();
    assert!(took < Duration::from_secs(1), "{took:?}");
    assert!(copy.exists(), "it was done already, so this showed nothing");
    assert_eq!(backups(&data), before);
    assert!(!data.join("studio.db-wal").exists());

    // The first one is still there, and holds on to nothing. This one makes the backup.
    let (next, took) = start().await;
    assert!(took < Duration::from_secs(4), "it waited: {took:?}");
    let from = Instant::now();
    while backups(&data).len() == before.len() {
        assert!(from.elapsed() < Duration::from_secs(60), "it makes none");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    next.stop().await;
    assert_eq!(files(&data.join("backups")).len(), 2 * (before.len() + 1));
}
