//! What is in the ZIP that somebody attaches to a public issue, and above all what isn't.
//!
//! Every place that somebody's own words can be in gets a word of its own that is nowhere else in the world. Then
//! nothing in the ZIP may have any of them, however it is written.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use alm_api::clock::Clock;
use alm_api::config::Config;
use alm_api::diagnostics::{self, Person};
use reqwest::{Method, Response, StatusCode};
use serde_json::{Value, json};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::harness::{
    Alm, beat_data, character_data, config_in, create, ok, project_data, scene_data, shot_data,
    stranger,
};

/// A word that is nowhere else. It has only small letters, so it could also be the name of a module.
fn canary() -> String {
    let id = Uuid::now_v7().simple().to_string();
    let letters = id.bytes().map(|b| match b {
        b'0'..=b'9' => char::from(b - b'0' + b'g'),
        _ => char::from(b),
    });
    format!("cnry{}", letters.collect::<String>())
}

/// What was planted, by where.
type Canaries = BTreeMap<&'static str, String>;

/// The files in a ZIP, read by its own list as every reader does it.
fn unzip(zip: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let number = |at: usize, bytes: usize| {
        let bytes = zip[at..at + bytes].iter().rev();
        bytes.fold(0_usize, |all, b| all << 8 | usize::from(*b))
    };
    let end = zip.len() - 22;
    assert_eq!(&zip[end..end + 4], b"PK\x05\x06");
    let mut files = BTreeMap::new();
    let mut at = number(end + 16, 4);
    for _ in 0..number(end + 10, 2) {
        assert_eq!(&zip[at..at + 4], b"PK\x01\x02");
        assert_eq!(number(at + 10, 2), 0, "it is stored as it is");
        let (size, name) = (number(at + 24, 4), number(at + 28, 2));
        let place = number(at + 42, 4);
        assert_eq!(&zip[place..place + 4], b"PK\x03\x04");
        let text = String::from_utf8(zip[at + 46..at + 46 + name].to_vec()).unwrap();
        let from = place + 30 + name;
        files.insert(text, zip[from..from + size].to_vec());
        at += 46 + name;
    }
    assert_eq!(at, end);
    files
}

fn base64(bytes: &[u8], last: &str) -> String {
    let small = "abcdefghijklmnopqrstuvwxyz";
    let letters = format!("{}{small}0123456789{last}", small.to_uppercase());
    let bits = bytes
        .iter()
        .flat_map(|b| (0..8).rev().map(move |at| b >> at & 1));
    let bits: Vec<u8> = bits.collect();
    let (sixes, _rest) = bits.as_chunks::<6>();
    let value = |six: &[u8; 6]| six.iter().fold(0, |all, bit| all << 1 | usize::from(*bit));
    sixes
        .iter()
        .map(|six| char::from(letters.as_bytes()[value(six)]))
        .collect()
}

/// Every way that something could be written in a file: as it is, in an address, in JSON and in base64. In base64 it
/// looks different by what is before it, and the letters at both ends are shared with that.
fn forms(text: &str) -> Vec<String> {
    let percent = |is_kept: fn(u8) -> bool| -> String {
        text.bytes()
            .map(|b| {
                if is_kept(b) {
                    char::from(b).to_string()
                } else {
                    format!("%{b:02x}")
                }
            })
            .collect()
    };
    let in_json = json!(text).to_string();
    let units = text.encode_utf16().map(|unit| format!("\\u{unit:04x}"));
    let units: Vec<String> = units.collect();
    let mut forms = vec![
        text.to_owned(),
        percent(|_| false),
        percent(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b)),
        percent(|b| b.is_ascii_alphanumeric() || b"-._~/".contains(&b)),
        text.replace(' ', "+"),
        in_json.trim_matches('"').to_owned(),
        text.replace('/', "\\/"),
        units.concat(),
    ];
    for last in ["+/", "-_"] {
        for before in 0..3 {
            let all = [vec![0; before], text.as_bytes().to_vec()].concat();
            let coded = base64(&all, last);
            forms.push(coded.split_at((before * 8).div_ceil(6)).1.to_owned());
        }
    }
    forms.into_iter().map(|form| form.to_lowercase()).collect()
}

/// Reads every byte of every file.
fn assert_clean(files: &BTreeMap<String, Vec<u8>>, canaries: &Canaries) {
    assert!(canaries.len() > 15);
    for (place, canary) in canaries {
        let forms = forms(canary);
        assert!(forms.len() == 14 && forms.iter().all(|form| form.len() > 20));
        for (name, bytes) in files {
            let text = String::from_utf8(bytes.clone()).unwrap().to_lowercase();
            for form in &forms {
                assert!(!text.contains(form), "{name} has {place} as {form}");
            }
        }
    }
}

fn read(files: &BTreeMap<String, Vec<u8>>, name: &str) -> Value {
    serde_json::from_slice(&files[name]).unwrap()
}

fn person(canaries: &mut Canaries) -> Person {
    let [account, name, host, device] = [(); 4].map(|()| canary());
    let person = Person {
        home: format!("/Users/{account} the second").into(),
        name: format!("{name} Smith"),
        host: format!("{host}.local"),
        device: format!("The laptop of {device}"),
        account: account.clone(),
    };
    canaries.insert("the account", account);
    canaries.insert("their name", name);
    canaries.insert("the host", host);
    canaries.insert("the device", device);
    canaries.insert("the home folder", person.home.to_str().unwrap().to_owned());
    person
}

/// A studio with a canary in every private field there is.
struct Planted {
    alm: Alm,
    config: Config,
    canaries: Canaries,
}

impl Planted {
    fn new_word(&mut self, place: &'static str) -> String {
        let word = canary();
        assert!(self.canaries.insert(place, word.clone()).is_none());
        word
    }

    async fn new() -> Self {
        let mut canaries = Canaries::new();
        let folder = tempfile::tempdir().unwrap();
        let mut config = config_in(folder.path());
        config.person = Some(person(&mut canaries));
        let same = config.clone();
        let alm = Alm::start_in(folder, Clock::default(), |config| *config = same).await;
        canaries.insert("the director's secret", alm.server.owner_token().to_owned());
        canaries.insert("the agents' secret", alm.agent_token());
        let mut planted = Self {
            alm,
            config,
            canaries,
        };
        planted.tell_a_story().await;
        planted.connect_somebody().await;
        planted.fill_tables().await;
        planted.add_a_model();
        planted.write_logs();
        planted
    }

    async fn tell_a_story(&mut self) {
        let story = self.alm.story().await;
        let mut project = project_data("studio");
        project["title"] = json!(self.new_word("a project's title"));
        let mut scene = scene_data();
        scene["title"] = json!(self.new_word("a scene's title"));
        let line = self.new_word("a spoken line");
        let mut shot = shot_data(story);
        shot["prompt"] = json!(self.new_word("a prompt"));
        let mut somebody = character_data(&self.new_word("a character's name"), "fictional");
        somebody["notes"] = json!([{ "id": "one", "text": self.new_word("a character's notes"),
            "author": { "type": "owner", "name": "Owner" }, "at": "2026-12-24T00:00:00Z" }]);
        let new = |kind: &str, project, data| create(kind, Uuid::now_v7(), project, data);
        let ops = json!([
            new("project", None, project),
            new("scene", Some(story.project), scene),
            new("beat", Some(story.project), beat_data(story.scene, &line)),
            new("shot", Some(story.project), shot),
            new("character", None, somebody),
        ]);
        self.alm.change(ops).await;
    }

    async fn connect_somebody(&mut self) {
        let key = self.new_word("an API key");
        let body = json!({ "value": format!("sk-{key}") });
        let request = self.alm.request(Method::PUT, "/api/secrets/openai");
        ok::<Value>(request.json(&body).send().await.unwrap()).await;
        let request = self.alm.request(Method::PUT, "/api/providers/openai/cap");
        let request = request.json(&json!({ "capHundredths": 4_321 }));
        ok::<Value>(request.send().await.unwrap()).await;
        let model = |vendor: &str, state: &str, says: String| {
            json!({ "vendor": vendor, "model": says, "state": state, "says": says, "until": null,
                "checkedAt": "2026-12-24T01:00:00Z" })
        };
        let status = json!({
            "models": [
                model("openai-api", "broken", self.new_word("what a provider said")),
                model("anthropic", "signIn", self.new_word("the account of a provider")),
            ],
            "chatgpt": null, "allowances": {}
        });
        let request = self.alm.as_agent(Method::PUT, "/api/worker/status");
        let answer = request.json(&status).send().await.unwrap();
        assert_eq!(answer.status(), StatusCode::NO_CONTENT);
    }

    /// What only a worker or an upload writes, and rows that no release of ALM would.
    async fn fill_tables(&mut self) {
        let job = |r#type: &str, status: &str, more: Value| {
            let mut job = json!({ "type": r#type, "input": {}, "status": status, "attempt": 1 });
            job.as_object_mut()
                .unwrap()
                .extend(more.as_object().unwrap().clone());
            job
        };
        let memo = self.new_word("a voice memo");
        let error = self.new_word("why a job failed");
        let odd = self.new_word("a type of job that nobody knows");
        let state = self.new_word("a paid state that nobody knows");
        let file = self.new_word("a file's name");
        let kind = self.new_word("a kind that nobody knows");
        let rows = [
            (
                "job",
                job(
                    "transcribe",
                    "succeeded",
                    json!({ "result": { "text": memo } }),
                ),
            ),
            ("job", job("crew", "failed", json!({ "error": error }))),
            (
                "job",
                job(
                    "generate",
                    "succeeded",
                    json!({ "paid": { "state": "succeeded" } }),
                ),
            ),
            (
                "job",
                job(
                    "generate",
                    "succeeded",
                    json!({ "paid": { "state": "succeeded" } }),
                ),
            ),
            (
                "job",
                job(&odd, &odd, json!({ "paid": { "state": state } })),
            ),
            ("asset", json!({ "name": file })),
            (kind.as_str(), json!({})),
        ];
        for (kind, data) in rows {
            sqlx::query(
                "insert into entities (id, kind, rev, seq, data, deleted, updated_at, updated_by)
                 values ($1, $2, 1, 1, $3, 0, 0, '{}')",
            )
            .bind(Uuid::now_v7().to_string())
            .bind(kind)
            .bind(data.to_string())
            .execute(&self.alm.db.writer)
            .await
            .unwrap();
        }
        let backup = self.new_word("the name of a backup");
        sqlx::query(
            "insert into recoveries (epoch, at, seq, backup, backup_at, salvaged, quarantine)
             values (3, 0, 1, $1, 0, 7, $1)",
        )
        .bind(backup)
        .execute(&self.alm.db.writer)
        .await
        .unwrap();
    }

    fn add_a_model(&mut self) {
        let word = self.new_word("a model of their own");
        let model = json!({ "kind": "stt", "adapter": "whisper", "id": word, "version": word, "name": word,
            "description": word, "files": [{ "path": "model.bin", "file": format!("/Users/{word}/model.bin") }] });
        let tools = self.alm.folder.path().join("tools");
        fs::create_dir_all(&tools).unwrap();
        let list = json!({ "version": 1, "models": [model] });
        fs::write(tools.join("custom-models.json"), list.to_string()).unwrap();
    }

    /// As a release with a mistake in it could have written them, or anybody else.
    fn write_logs(&mut self) {
        let word = self.new_word("a word in the log");
        let scene = self.new_word("a module that ALM doesn't have");
        let secrets: Vec<String> = self.canaries.values().cloned().collect();
        let now = Clock::default().now();
        let at = now
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
        let mut lines = vec![
            json!({ "time": at, "level": "info", "message": "a job started", "job": Uuid::now_v7(),
                "jobType": "draw", "attempt": 2, "target": "alm_api::jobs",
                "file": format!("/Users/{word}/apps/api/src/jobs.rs:7"), "said": word, "error": word }),
            json!({ "time": at, "level": "warn", "target": format!("alm_api::{scene}"),
                "file": format!("apps/api/src/{scene}.rs:1") }),
            json!({ "time": at, "level": word, "message": "a job started" }),
            json!({ "time": word, "level": "info" }),
            json!([word]),
        ];
        let forms = secrets.iter().flat_map(|secret| forms(secret));
        lines.extend(forms.map(|form| {
            let mut line = json!({
                "time": at, "level": "warn", "message": form, "job": form, "jobType": form, "attempt": form,
                "durationMs": form, "errorClass": form, "stack": form, "path": form, "title": form,
                "target": format!("alm_api::{form}"), "file": format!("apps/api/src/{form}.rs:1"),
            });
            line[form] = json!(1);
            line
        }));
        let logs = self.data().join("logs");
        fs::create_dir_all(&logs).unwrap();
        let lines: Vec<String> = lines.iter().map(Value::to_string).collect();
        let text = format!(
            "{}\npanicked at /Users/{word}/x.rs\n   {word}",
            lines.join("\n")
        );
        fs::write(logs.join(format!("api-{}.50.jsonl", day(now))), &text).unwrap();
        // None of these is ALM's log.
        fs::write(logs.join(format!("{word}.jsonl")), &text).unwrap();
        fs::write(logs.join("api-20200101.1.jsonl"), &text).unwrap();
        fs::write(self.data().join("worker.log"), &text).unwrap();
    }

    fn data(&self) -> PathBuf {
        self.alm.folder.path().join("data")
    }

    async fn download(&self) -> BTreeMap<String, Vec<u8>> {
        let answer = ask(&self.alm).await;
        assert_eq!(answer.status(), StatusCode::OK);
        unzip(&answer.bytes().await.unwrap())
    }
}

fn day(at: OffsetDateTime) -> String {
    at.date().to_string().replace('-', "")
}

async fn ask(alm: &Alm) -> Response {
    let request = alm.request(Method::POST, "/api/diagnostics");
    request.send().await.unwrap()
}

const ALWAYS: [&str; 7] = [
    "README.txt",
    "database.json",
    "jobs.json",
    "providers.json",
    "redaction.json",
    "system.json",
    "tools.json",
];

fn names(files: &BTreeMap<String, Vec<u8>>) -> Vec<&str> {
    let names = files.keys().map(String::as_str);
    names.filter(|name| !name.starts_with("logs/")).collect()
}

#[sqlx::test]
async fn it_says_how_alm_is_and_nothing_about_anybody() {
    let planted = Planted::new().await;
    let files = planted.download().await;
    assert_clean(&files, &planted.canaries);

    assert_eq!(names(&files), ALWAYS);
    let system = read(&files, "system.json");
    assert_eq!(system["os"], std::env::consts::OS);
    assert_eq!(system["arch"], std::env::consts::ARCH);
    assert_eq!(
        (&system["revision"], &system["package"]),
        (&json!("test"), &json!("server"))
    );

    let tools = read(&files, "tools.json");
    let tools = tools.as_array().unwrap();
    assert!(tools.contains(&json!({ "id": "kokoro-82m", "version": "1.0", "installed": false })));
    assert_eq!(
        tools.last().unwrap(),
        &json!({ "id": "custom", "installed": false })
    );

    let database = read(&files, "database.json");
    assert_eq!(database["integrityCheck"], "ok");
    assert_eq!(database["migrations"], json!([1, 2, 3, 4]));
    assert_eq!(
        database["entities"]["project"],
        json!({ "live": 2, "deleted": 0 })
    );
    assert_eq!(
        database["entities"]["brand"],
        json!({ "live": 0, "deleted": 0 })
    );
    assert_eq!(
        database["entities"]["unknown"],
        json!({ "live": 1, "deleted": 0 })
    );
    assert_eq!(database["lastRecovery"]["salvaged"], 7);
    assert_eq!(database["lastRecovery"]["acknowledged"], false);
    assert!(database["bytes"]["db"].as_u64().unwrap() > 0);

    let providers = read(&files, "providers.json");
    let provider = |id: &str| {
        let mut all = providers.as_array().unwrap().iter();
        all.find(|provider| provider["id"] == id).unwrap().clone()
    };
    let paid = json!({ "id": "openai", "state": "broken", "checkedAt": "2026-12-24T01:00:00Z", "unit": "usd",
        "hasCap": true, "connected": true });
    assert_eq!(provider("openai"), paid);
    // In the worker's report this one is called after its maker, and it has no key.
    let subscription = json!({ "id": "claude", "state": "signIn", "checkedAt": "2026-12-24T01:00:00Z",
        "unit": "none", "hasCap": false });
    assert_eq!(provider("claude"), subscription);
    assert_eq!(provider("anthropic")["connected"], false);
    let text = String::from_utf8(files["providers.json"].clone()).unwrap();
    assert!(!text.contains("4321") && !text.contains("43.21"), "{text}");

    let count = |r#type: &str, status: &str, paid: Value, count: u32| json!({ "type": r#type, "status": status, "paidState": paid, "count": count });
    let jobs = [
        count("crew", "failed", Value::Null, 1),
        count("generate", "succeeded", json!("succeeded"), 2),
        count("transcribe", "succeeded", Value::Null, 1),
        count("unknown", "unknown", json!("unknown"), 1),
    ];
    assert_eq!(read(&files, "jobs.json"), json!(jobs));

    let logs: Vec<&String> = files
        .keys()
        .filter(|name| name.starts_with("logs/"))
        .collect();
    assert_eq!(
        logs,
        [&format!(
            "logs/api-{}.50.jsonl",
            day(Clock::default().now())
        )]
    );
    let log = String::from_utf8(files[logs[0]].clone()).unwrap();
    let mut first: Value = serde_json::from_str(log.lines().next().unwrap()).unwrap();
    first.as_object_mut().unwrap().remove("time");
    assert_eq!(
        first,
        json!({ "level": "info", "message": "a job started", "job": "job-1", "jobType": "draw", "attempt": 2,
            "target": "alm_api::jobs", "file": "apps/api/src/jobs.rs:7" })
    );
    let about = read(&files, "redaction.json");
    assert_eq!(about["omitted"], json!([]));
    assert_eq!(about["redactions"]["jobId"], 1);
    assert!(
        about["redactions"]["logField"].as_u64().unwrap() > 1000,
        "{about}"
    );
    let readme = String::from_utf8(files["README.txt"].clone()).unwrap();
    assert!(
        readme.contains("Open and inspect these files before attaching them to a public issue.")
    );
}

const DB_FILES: [&str; 2] = ["studio.db", "studio.db-wal"];

/// The database and its `-wal` file as they are on the disk. One that is empty is still there.
fn on_disk(data: &Path) -> [Option<Vec<u8>>; 2] {
    DB_FILES.map(|name| {
        let file = data.join(name);
        file.exists().then(|| fs::read(file).unwrap())
    })
}

fn assert_same_on_disk(data: &Path, before: &[Option<Vec<u8>>; 2], when: &str) {
    for ((name, before), after) in DB_FILES.iter().zip(before).zip(on_disk(data)) {
        assert_eq!(after.is_some(), before.is_some(), "{name} is there {when}");
        assert!(after == *before, "{name} isn't as it was {when}");
    }
}

/// There is no server and no page then, and that is when somebody needs this the most.
#[sqlx::test]
async fn a_damaged_or_missing_database_still_gives_one_and_stays_as_it_is() {
    let planted = Planted::new().await;
    let data = planted.data();
    let Planted {
        alm,
        config,
        canaries,
    } = planted;
    let session = fs::read(alm.session_file()).unwrap();
    let [open, wal] = on_disk(&data);
    assert!(wal.is_some());
    alm.server.stop().await;
    // As a server that died leaves it.
    fs::write(data.join("session.json"), session).unwrap();
    let whole = fs::read(data.join("studio.db")).unwrap();
    let broken = |from: usize| {
        let mut bytes = whole.clone();
        bytes[from..].fill(0xa5);
        bytes
    };
    let damaged = |bytes| ("damaged", Some(bytes), None);
    let cases = [
        ("ok", Some(whole.clone()), None),
        // The power went while it ran, and much of it is only in the other file.
        ("ok", open, wal),
        // Its first page is still fine, so it opens.
        damaged(broken(4096)),
        damaged(broken(0)),
        // It ends in the middle.
        damaged(whole[..whole.len() / 2].to_vec()),
        damaged(canaries["a spoken line"].repeat(400).into_bytes()),
        ("damaged", Some(broken(4096)), Some(vec![0xa5; 9_000])),
        ("missing", None, None),
    ];
    for (state, db, wal) in cases {
        for name in ["studio.db", "studio.db-wal", "studio.db-shm"] {
            drop(fs::remove_file(data.join(name)));
        }
        for (name, bytes) in [("studio.db", &db), ("studio.db-wal", &wal)] {
            if let Some(bytes) = bytes {
                fs::write(data.join(name), bytes).unwrap();
            }
        }
        let before = on_disk(&data);
        let archive = diagnostics::export(&config, None).await.unwrap();
        let files = unzip(&archive.bytes);
        assert_clean(&files, &canaries);
        assert_eq!(names(&files), ALWAYS, "{state}");
        let database = read(&files, "database.json");
        assert_eq!(database["integrityCheck"], state);
        assert_eq!(database["backups"]["count"], 1);
        assert_eq!(database["newestMigration"], 4);
        assert_eq!(
            read(&files, "providers.json").as_array().unwrap().len(),
            alm_providers()
        );
        assert_same_on_disk(&data, &before, "after the export");
        assert_eq!(
            before.each_ref().map(Option::is_some),
            [db.is_some(), wal.is_some()]
        );
        // SQLite's index of the `-wal` file. Without the one there is no use for the other.
        assert!(wal.is_some() || !data.join("studio.db-shm").exists());
        assert!(!data.join("studio.suspect").exists(), "it left a note");
    }
}

fn alm_providers() -> usize {
    alm_core::providers::all().len()
}

/// The server writes nothing any more then, and this is no write.
#[sqlx::test]
async fn the_page_gets_one_from_a_server_that_found_damage() {
    let planted = Planted::new().await;
    let alm = &planted.alm;
    sqlx::query("pragma wal_checkpoint(truncate)")
        .execute(&alm.db.writer)
        .await
        .unwrap();
    let file = planted.data().join("studio.db");
    let mut bytes = fs::read(&file).unwrap();
    bytes[4096..].fill(0xa5);
    fs::write(&file, bytes).unwrap();
    // Or the writer goes on with the pages it has in memory, and never looks at the file again.
    sqlx::query("pragma shrink_memory")
        .execute(&alm.db.writer)
        .await
        .unwrap();
    let new = json!([create(
        "project",
        Uuid::now_v7(),
        None,
        project_data("studio")
    )]);
    let answer = alm.try_change(new).await;
    assert_eq!(answer.status(), StatusCode::SERVICE_UNAVAILABLE);
    let files = planted.download().await;
    assert_clean(&files, &planted.canaries);
    let database = read(&files, "database.json");
    assert_eq!(
        (&database["integrityCheck"], &database["damageNoted"]),
        (&json!("damaged"), &json!(true))
    );
}

/// Nobody has read or written the broken part yet, so this is how the server hears of it. A write after that would go
/// into the damage, and so would the `-wal` file at the end.
#[sqlx::test]
async fn a_server_that_hears_of_damage_from_this_writes_nothing_more() {
    // The diagnostics read the first themselves. Only SQLite's look at the whole file comes upon the second.
    for (table, is_read) in [("recoveries", true), ("job_maps", false)] {
        find_damage_in(table, is_read).await;
    }
}

/// Every one before SQLite's look at the whole file, but the one about the last recovery.
fn assert_other_queries_went_well(files: &BTreeMap<String, Vec<u8>>) {
    let database = read(files, "database.json");
    assert!(!database["migrations"].is_null() && !database["entities"].is_null());
    assert!(!read(files, "jobs.json").is_null());
    let providers = read(files, "providers.json");
    assert!(
        providers
            .as_array()
            .unwrap()
            .iter()
            .all(|one| !one["hasCap"].is_null())
    );
    let has_state = |one: &Value| one["id"] == "openai" && !one["state"].is_null();
    assert!(providers.as_array().unwrap().iter().any(has_state));
}

/// Writes over the first page of one table in the file.
pub(crate) async fn break_table(alm: &Alm, table: &str) {
    let file = alm.folder.path().join("data/studio.db");
    let mut bytes = fs::read(&file).unwrap();
    let page: i64 = sqlx::query_scalar("select rootpage from sqlite_master where name = $1")
        .bind(table)
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    let from = usize::try_from(page - 1).unwrap() * 4096;
    bytes[from..from + 4096].fill(0xa5);
    fs::write(&file, bytes).unwrap();
}

async fn find_damage_in(table: &str, is_read: bool) {
    let planted = Planted::new().await;
    let data = planted.data();
    let alm = &planted.alm;
    let new = || {
        json!([create(
            "project",
            Uuid::now_v7(),
            None,
            project_data("studio")
        )])
    };
    let tidy = "pragma wal_checkpoint(truncate)";
    sqlx::query(tidy).execute(&alm.db.writer).await.unwrap();
    // So that something waits in the `-wal` file.
    let write = "insert into memos (id, bytes, started_at) values ('one', 0, 0)";
    sqlx::query(write).execute(&alm.db.writer).await.unwrap();
    // The server has nothing to stumble over, because no change needs either table.
    break_table(alm, table).await;
    assert!(!data.join("studio.suspect").exists());
    let before = on_disk(&data);
    assert!(before[1].as_ref().unwrap().len() > 4096);

    let files = planted.download().await;
    assert_clean(&files, &planted.canaries);
    let database = read(&files, "database.json");
    assert_eq!(
        (&database["integrityCheck"], &database["damageNoted"]),
        (&json!("damaged"), &json!(true)),
        "{table}"
    );
    assert_eq!(database["lastRecovery"].is_null(), is_read, "{table}");
    assert_other_queries_went_well(&files);
    for _ in 0..2 {
        let refused = alm.try_change(new()).await;
        assert_eq!(refused.status(), StatusCode::SERVICE_UNAVAILABLE);
    }
    assert_same_on_disk(&data, &before, "after the refused writes");
    alm.server.stop().await;
    assert_same_on_disk(&data, &before, "after the end");
    assert!(data.join("studio.suspect").exists());
}

#[sqlx::test]
async fn only_the_director_gets_one() {
    let alm = Alm::start().await;
    let path = "/api/diagnostics";
    let bearer = alm.as_agent(Method::POST, path).send().await.unwrap();
    let named = alm.post_as("scout", path, &json!({})).await;
    for refused in [bearer, named] {
        assert_eq!(refused.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            refused.json::<Value>().await.unwrap()["error"]["code"],
            "forbidden"
        );
    }
    let nobody = stranger()
        .post(format!("{}{path}", alm.origin))
        .header("X-ALM", "1");
    assert_eq!(
        nobody.send().await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    // A page of another program has the cookie, and not the header.
    let elsewhere = alm
        .http
        .post(format!("{}{path}", alm.origin))
        .send()
        .await
        .unwrap();
    assert_eq!(elsewhere.status(), StatusCode::FORBIDDEN);
    // Following a link changes nothing and gives nothing away.
    assert_eq!(alm.get(path).await.status(), StatusCode::METHOD_NOT_ALLOWED);

    let answer = ask(&alm).await;
    assert_eq!(answer.status(), StatusCode::OK);
    let header = |name: &str| answer.headers()[name].to_str().unwrap().to_owned();
    assert_eq!(header("content-type"), "application/zip");
    assert_eq!(header("cache-control"), "no-store");
    let name = header("content-disposition");
    let stamp = name
        .strip_prefix("attachment; filename=\"alm-diagnostics-")
        .unwrap();
    let stamp = stamp.strip_suffix(".zip\"").unwrap();
    let shape: String = stamp
        .chars()
        .map(|c| if c.is_ascii_digit() { '0' } else { c })
        .collect();
    assert_eq!(shape, "00000000-000000");
    // This one is about whoever runs the tests.
    let files = unzip(&answer.bytes().await.unwrap());
    let home = std::env::home_dir().unwrap().to_str().unwrap().to_owned();
    for (file, bytes) in &files {
        assert!(!String::from_utf8_lossy(bytes).contains(&home), "{file}");
    }
    assert_eq!(names(&files).len(), ALWAYS.len(), "{:?}", names(&files));
}

/// A word of the log is on a list in the code, but the name of somebody may be one of them. Then the whole file goes,
/// and the one about it says which.
#[sqlx::test]
async fn a_file_that_still_names_somebody_is_left_out_as_a_whole() {
    let folder = tempfile::tempdir().unwrap();
    let person = Person {
        account: "generate".to_owned(),
        ..Person::default()
    };
    let alm = Alm::start_in(folder, Clock::default(), |config| {
        config.person = Some(person);
    })
    .await;
    let files = unzip(&ask(&alm).await.bytes().await.unwrap());
    assert_eq!(names(&files), ALWAYS);
    let job = json!({ "type": "generate", "status": "queued" });
    sqlx::query(
        "insert into entities (id, kind, rev, seq, data, deleted, updated_at, updated_by)
         values ('1', 'job', 1, 1, $1, 0, 0, '{}')",
    )
    .bind(job.to_string())
    .execute(&alm.db.writer)
    .await
    .unwrap();
    // As a value it is taken out.
    let files = unzip(&ask(&alm).await.bytes().await.unwrap());
    assert_eq!(read(&files, "jobs.json")[0]["type"], "[accountName]");
    assert_eq!(
        read(&files, "redaction.json")["redactions"]["accountName"],
        1
    );

    // As the name of a field it can't be, so nobody gets the file.
    let folder = tempfile::tempdir().unwrap();
    let person = Person {
        host: "campaign.local".to_owned(),
        ..Person::default()
    };
    let alm = Alm::start_in(folder, Clock::default(), |config| {
        config.person = Some(person);
    })
    .await;
    let files = unzip(&ask(&alm).await.bytes().await.unwrap());
    assert!(!files.contains_key("database.json"));
    let omitted = json!([{ "file": "database.json", "rule": "hostName" }]);
    assert_eq!(read(&files, "redaction.json")["omitted"], omitted);
}

/// What the real program writes down, from its start to a job that fails.
#[sqlx::test]
async fn the_log_has_what_happened_and_no_word_of_it() {
    let folder = tempfile::tempdir().unwrap();
    let (mut server, _origin, http) = crate::crash::start(folder.path()).await;
    let session = fs::read(folder.path().join("data/session.json")).unwrap();
    let session: Value = serde_json::from_slice(&session).unwrap();
    let origin = session["origin"].as_str().unwrap().to_owned();
    let word = canary();
    let job = Uuid::now_v7();
    let post = async |http: &reqwest::Client, path: &str, body: Value| {
        let request = http.post(format!("{origin}{path}")).header("X-ALM", "1");
        let agent = request.bearer_auth(session["agent"].as_str().unwrap());
        let answer = agent.json(&body).send().await.unwrap();
        assert!(answer.status().is_success(), "{path}: {}", answer.status());
        answer
    };
    let new = json!({ "id": job, "type": "pitch", "projectId": null, "input": { "idea": word } });
    post(&http, "/api/jobs", new).await;
    let claim = json!({ "worker": "mini", "types": ["pitch"] });
    let claimed: Value = post(&http, "/api/worker/claim", claim)
        .await
        .json()
        .await
        .unwrap();
    let failed = json!({ "lease": claimed["lease"], "status": "failed", "error": word });
    post(&http, &format!("/api/worker/jobs/{job}"), failed).await;

    let request = http
        .post(format!("{origin}/api/diagnostics"))
        .header("X-ALM", "1");
    let files = unzip(&request.send().await.unwrap().bytes().await.unwrap());
    server.kill().await.unwrap();

    let name = files.keys().find(|name| name.starts_with("logs/")).unwrap();
    let log = String::from_utf8(files[name].clone()).unwrap();
    let raw = folder.path().join("data").join(name);
    let raw = fs::read_to_string(raw).unwrap();
    // Not even on the disk, where only the director could look.
    for (secret, what) in [
        (word.as_str(), "word"),
        ("ticket", "ticket"),
        ("127.0.0.1", "address"),
    ] {
        assert!(
            !log.contains(secret) && !raw.contains(secret),
            "the {what} is in {raw}"
        );
    }
    let lines: Vec<Value> = log
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let find = |said: &str| {
        let found = lines.iter().find(|line| line["message"] == said);
        found.unwrap_or_else(|| panic!("{said} isn't in {log}"))
    };
    let open = find("the studio is open");
    assert_eq!(open["target"], "alm_api");
    let place = open["file"].as_str().unwrap();
    assert!(place.starts_with("apps/api/src/lib.rs:"), "{place}");
    for said in ["a job started", "a job failed"] {
        let line = find(said);
        assert_eq!(
            (&line["job"], &line["jobType"], &line["attempt"]),
            (&json!("job-1"), &json!("pitch"), &json!(1))
        );
    }
}
