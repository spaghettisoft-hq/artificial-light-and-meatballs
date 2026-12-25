//! The parts that decide what gets out, without a studio around them. `tests/it/diagnostics.rs` has the whole ZIP.

use std::future::poll_fn;
use std::path::Path;
use std::pin::pin;
use std::task::Poll;

use serde_json::{Map, Value, json};

use super::redact::{Counts, Person, Redactor};
use super::{Page, seal};
use crate::clock::Clock;
use crate::config::Config;
use crate::db::{Db, FILE};
use crate::diagnostics::collect::{README, look};

const TOKEN: &str = "5f1d0c7be2a94836d1407f9ae6b35c280d9e4f7a1b6c3582e7d09a4b1c6f3e85";

fn alice() -> Person {
    Person {
        account: "asmith".to_owned(),
        name: "Alice Q. Smith".to_owned(),
        host: "cutting-room.local".to_owned(),
        device: "Alice’s laptop".to_owned(),
        home: "/Users/alice smith".into(),
    }
}

fn redactor(person: &Person) -> Redactor {
    Redactor::new(person, &[TOKEN.to_owned()]).unwrap()
}

/// What is left of this, and the rules that took something out.
fn cleaned(text: &str) -> (String, Vec<&'static str>) {
    let mut counts = Counts::new();
    let text = redactor(&alice()).clean(text, &mut counts);
    (text, counts.into_keys().collect())
}

#[test]
fn each_rule_takes_out_what_it_is_for() {
    let key = |start: &str| format!("{start}{}", "a1B2c3D4e5F6g7H8");
    let mut cases = vec![
        (format!("with {TOKEN} in it"), "sessionToken"),
        ("0123456789abcdef".repeat(4), "sessionToken"),
        ("Authorization: Bearer abc.def-123456".to_owned(), "bearer"),
    ];
    for start in [
        "sk-",
        "sk-ant-",
        "sk-proj-",
        "sk_",
        "xai-",
        "AIza",
        "fal_",
        "hf_",
        "ghp_",
        "gho_",
        "github_pat_",
        "glpat-",
    ] {
        cases.push((key(start), "apiKey"));
        cases.push((format!("key={},", key(start)), "apiKey"));
    }
    let more = [
        ("https://example.com/a/b?sig=1&x=2", "url"),
        ("https://name:word@example.com/a", "url"),
        ("someone@example.com", "email"),
        ("someone%40example.com", "email"),
        ("192.0.2.17", "ipAddress"),
        ("192.0.2.17:4300", "ipAddress"),
        ("2001:db8::8a2e:370:7334", "ipAddress"),
        ("fe80::1%en0", "ipAddress"),
        ("from:2001:db8::1", "ipAddress"),
        ("CUTTING-ROOM.local", "hostName"),
        ("cutting-room", "hostName"),
        ("other-machine.lan", "hostName"),
        ("Alice’s laptop", "hostName"),
        ("ASmith", "accountName"),
        ("alice q. smith", "accountName"),
        ("/Users/alice smith/Films/one.mov", "homeFolder"),
        ("/users/ALICE%20Smith/x", "homeFolder"),
        ("/Users/you", "homeFolder"),
        ("/home/you/.local", "homeFolder"),
        (r"C:\Users\you two\AppData", "homeFolder"),
        (r"C:\\Users\\you\\AppData", "homeFolder"),
        ("C:/Users/you/AppData", "homeFolder"),
        ("file%3A%2F%2F%2FUsers%2Fyou%2Fa", "homeFolder"),
    ];
    cases.extend(more.map(|(text, rule)| (text.to_owned(), rule)));
    for (private, rule) in cases {
        let (left, rules) = cleaned(&format!("before ({private}) after"));
        assert!(rules.contains(&rule), "{private}: {rules:?}");
        // An address may have a bracket in it, so that goes too.
        let end = if rule == "url" { " after" } else { ") after" };
        assert!(
            left.starts_with("before (") && left.ends_with(end),
            "{left}"
        );
        for part in ["mith", "a1B2", "you", "two", "192.0", "db8", "example"] {
            assert!(!left.contains(part), "{private} left {left}");
        }
    }
}

#[test]
fn what_says_nothing_about_anybody_stays() {
    for fine in [
        "127.0.0.1",
        "http://127.0.0.1:4300/api/health",
        "[::1]:4300",
        "alm_api::backup",
        "alm_api::face::bed",
        "apps/api/src/backup.rs:412",
        "2026-12-24T18:30:05.123456Z",
        "20261224.1",
        "ALM made a backup",
        "kokoro-82m",
        "a task-force at risk-level 9",
        "",
    ] {
        assert_eq!(cleaned(fine), (fine.to_owned(), vec![]));
    }
}

/// The name of an account is often a word that is in the files too. One that is only part of a word doesn't count.
#[test]
fn a_usual_or_a_short_name_costs_nobody_their_files() {
    for name in [
        "root", "user", "admin", "runner", "ubuntu", "home", "mac", "al", "bo", "jim", "me", "pc",
        "test", "guest",
    ] {
        let person = Person {
            account: name.to_owned(),
            host: name.to_owned(),
            home: Path::new("/x").join(name),
            ..Person::default()
        };
        assert_eq!(redactor(&person).finds(README.as_bytes()), None, "{name}");
    }
    // By itself it does, and then it is gone.
    let person = Person {
        account: "bo".to_owned(),
        ..Person::default()
    };
    let redactor = redactor(&person);
    for there in ["from Bo.", "bo", "a/bo/c", "%2Fbo%2F", "Ym8=", "eC9iby95"] {
        assert_eq!(redactor.finds(there.as_bytes()), Some("accountName"));
    }
    assert_eq!(redactor.finds(b"a bold robot"), None);
}

/// Random numbers that are the same for the same seed.
struct Dice(u64);

impl Dice {
    fn roll(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mixed = (self.0 ^ self.0 >> 30).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        let mixed = (mixed ^ mixed >> 27).wrapping_mul(0x94d0_49bb_1331_11eb);
        mixed ^ mixed >> 31
    }

    fn below(&mut self, most: usize) -> usize {
        usize::try_from(self.roll() % u64::try_from(most).unwrap()).unwrap()
    }

    fn pick<T: Copy>(&mut self, from: &[T]) -> T {
        from[self.below(from.len())]
    }

    fn word(&mut self, letters: &str, length: usize) -> String {
        let letters: Vec<char> = letters.chars().collect();
        (0..length).map(|_| self.pick(&letters)).collect()
    }
}

const SMALL: &str = "abcdefghijklmnopqrstuvwxyz";

fn base64(bytes: &[u8], is_for_web: bool) -> String {
    let last = if is_for_web { "-_" } else { "+/" };
    let letters = format!("{}{SMALL}0123456789{last}", SMALL.to_uppercase());
    let letters = letters.as_bytes();
    let mut text = String::new();
    for three in bytes.chunks(3) {
        let whole = three
            .iter()
            .fold(0_usize, |all, b| all << 8 | usize::from(*b));
        let whole = whole << (8 * (3 - three.len()));
        for at in 0..=three.len() {
            text.push(char::from(letters[whole >> (18 - 6 * at) & 63]));
        }
    }
    text
}

/// A way to write something so that a search for it finds nothing.
fn hide(dice: &mut Dice, text: &str) -> String {
    let percent = |all: bool, dice: &mut Dice| -> String {
        let code = |b: u8| format!("%{b:02x}");
        text.bytes()
            .map(|b| {
                if all || !b.is_ascii_alphanumeric() || dice.below(3) == 0 {
                    code(b)
                } else {
                    char::from(b).to_string()
                }
            })
            .collect()
    };
    let units = |text: &str| {
        let codes = text.encode_utf16().map(|unit| format!("\\u{unit:04x}"));
        codes.collect::<Vec<_>>().concat()
    };
    match dice.below(8) {
        0 => percent(true, dice),
        1 => percent(false, dice).to_uppercase(),
        2 => units(text),
        3 => units(&units(text)),
        // Something else is in the same run before it, so it can begin anywhere in a letter.
        at => {
            let before = dice.word("ab c/{\"", at);
            let after = dice.word("ab c/{\"", 3);
            base64(format!("{before}{text}{after}").as_bytes(), at % 2 == 0)
        }
    }
}

fn somebody(dice: &mut Dice) -> Person {
    let account = dice.word(&format!("{SMALL}é"), 6);
    let host = dice.word(SMALL, 9);
    let folder = dice.pick(&["/Users/", "/home/", "C:\\Users\\", "/srv/people/"]);
    let named = format!("{} {}", dice.word(SMALL, 5), dice.word(SMALL, 6));
    Person {
        name: named.clone(),
        device: format!("The {} of {account}", dice.word(SMALL, 7)),
        home: format!("{folder}{named}").into(),
        host: format!("{host}.local"),
        account,
    }
}

/// Whatever somebody is called and wherever it is, either it is taken out or its file is gone. A file with nothing in it
/// is always there.
#[test]
fn nothing_private_ever_survives_into_a_file() {
    let bits = uuid::Uuid::new_v7(uuid::Timestamp::now(uuid::NoContext)).as_u128();
    #[expect(
        clippy::disallowed_methods,
        reason = "only to run a failed one again, and never outside a test"
    )]
    let asked = std::env::var("ALM_FUZZ_SEED").ok();
    let seed = asked.map_or_else(
        || u64::try_from(bits & u128::from(u64::MAX)).unwrap(),
        |seed| seed.parse().unwrap(),
    );
    println!("ALM_FUZZ_SEED={seed}");
    let mut dice = Dice(seed);
    let (mut omitted, mut kept) = (0, 0);
    for round in 0..400 {
        let person = somebody(&mut dice);
        let token = dice.word("0123456789abcdef", 64);
        let key = format!("sk-ant-{}", dice.word(SMALL, 24));
        let home = person.home.to_string_lossy().into_owned();
        let private = [
            token.clone(),
            person.account.clone(),
            person.name.clone(),
            person.host.clone(),
            person.device.clone(),
            home,
            key,
        ];
        let secret = private[dice.below(private.len())].clone();
        let is_hidden = dice.below(2) == 0;
        let shown = if is_hidden {
            hide(&mut dice, &secret)
        } else {
            secret.clone()
        };
        let edge = dice.pick(&["", " ", "/", "\"", "=", "(", "\n", "é", "x"]);
        let text = format!("{}{edge}{shown}{edge}", dice.pick(&["", "it said ", "x: "]));
        let page = match dice.below(4) {
            0 => Page::Json(json!({ "deep": [{ "er": text }] })),
            1 => Page::Lines(vec![json!({ "a": 1 }), json!({ "b": text })]),
            // A name of a field isn't cleaned, so there it has to be the file that goes.
            2 => Page::Json(Value::Object(Map::from_iter([(text, json!(1))]))),
            _ => Page::Json(json!([text, text, { "c": text }])),
        };
        let fine = Page::Json(json!({ "message": "ALM made a backup", "count": round }));
        let pages = vec![
            ("odd.json".to_owned(), page),
            ("fine.json".to_owned(), fine),
        ];
        let redactor = Redactor::new(&person, &[token]).unwrap();
        let files = seal(pages, &redactor, Redactor::counts());

        let about = files.iter().find(|(name, _)| name == "redaction.json");
        let about: Value = serde_json::from_slice(&about.unwrap().1).unwrap();
        let is_there = files.iter().any(|(name, _)| name == "odd.json");
        let named = about["omitted"].as_array().unwrap().iter();
        assert_eq!(
            named.filter(|each| each["file"] == "odd.json").count(),
            usize::from(!is_there),
            "seed {seed}, round {round}: {about}"
        );
        assert!(files.iter().any(|(name, _)| name == "fine.json"));
        omitted += usize::from(!is_there);
        kept += usize::from(is_there);
        for (name, bytes) in &files {
            let text = String::from_utf8(bytes.clone()).unwrap();
            for form in [shown.as_str(), secret.as_str(), shown.trim_end_matches('=')] {
                let escaped = json!(form).to_string();
                let escaped = escaped.trim_matches('"');
                assert!(
                    !text.contains(form) && !text.contains(escaped),
                    "seed {seed}, round {round}: {name} has {form}"
                );
            }
        }
    }
    println!("{omitted} files were left out and {kept} were cleaned");
    assert!(omitted > 50 && kept > 50, "{omitted} and {kept}");
}

/// The server hears of damage before the diagnostics wait for their own connection to close. Until then it could still
/// write, and whoever asked may leave.
#[sqlx::test]
async fn the_server_hears_of_damage_before_anything_closes() {
    // Once in a while the connection closes at once, and then there is nothing to see. That is no failure.
    for _ in 0..20 {
        if hears_while_it_closes().await {
            return;
        }
    }
    panic!("the server only heard of the damage after the close");
}

/// Whether the server knew while the look still waited for something, which can only be the close.
async fn hears_while_it_closes() -> bool {
    let folder = tempfile::tempdir().unwrap();
    let config = Config::new(folder.path().to_owned(), folder.path().join("media"));
    let db = Db::open(folder.path()).await.unwrap();
    let tidy = "pragma wal_checkpoint(truncate)";
    sqlx::query(tidy).execute(&db.writer).await.unwrap();
    // No query of the diagnostics reads this table, so only SQLite's look at the whole file finds it.
    let (page, size): (i64, i64) = sqlx::query_as(
        "select rootpage, page_size from sqlite_master, pragma_page_size where name = 'job_maps'",
    )
    .fetch_one(&db.reader)
    .await
    .unwrap();
    let size = usize::try_from(size).unwrap();
    let from = usize::try_from(page - 1).unwrap() * size;
    let file = folder.path().join(FILE);
    let mut bytes = std::fs::read(&file).unwrap();
    bytes[from..from + size].fill(0xa5);
    std::fs::write(&file, bytes).unwrap();

    let heard = {
        let mut looking = pin!(look(&config, Some(&db), Clock::default().now()));
        poll_fn(|context| match looking.as_mut().poll(context) {
            Poll::Ready(_) => Poll::Ready(false),
            Poll::Pending if db.is_damaged() => Poll::Ready(true),
            Poll::Pending => Poll::Pending,
        })
        .await
        // Whoever asked leaves here, in the middle of it.
    };
    assert!(db.is_damaged());
    assert!(db.begin().await.is_err());
    heard
}
