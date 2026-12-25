//! These run a real Node with a pretend worker, `tests/fake-worker.mjs`.

use std::fs;
use std::sync::Arc;
use std::time::Duration;

use alm_api::secrets::{Key, SecretBackend, Secrets};
use tempfile::TempDir;
use tokio::time::Instant;

use super::supervisor::{Crashes, Limits, MAX_QUESTIONS, News, Running, supervise};
use super::*;

/// As `LIMITS`, for a test that has no minute to spare.
const QUICK: Limits = Limits {
    hello: Duration::from_secs(10),
    drain: Duration::from_secs(10),
    grace: Duration::from_millis(200),
    waits: [Duration::from_millis(5); 6],
    ..LIMITS
};

struct Fake {
    folder: TempDir,
    program: Program,
    secrets: Arc<Secrets>,
}

impl Fake {
    fn new(behaves: &str) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let script = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/worker/tests/fake-worker.mjs"
        );
        let program = Program {
            node: NODE.into(),
            entry: script.into(),
            env: vec![
                ("FAKE", behaves.into()),
                ("NOTES", folder.path().join("notes").into()),
                ("BEATS", folder.path().join("beats").into()),
            ],
            log: folder.path().join("worker.log"),
        };
        // Never the keychain, which is the director's own.
        let secrets = SecretBackend::File(folder.path().join("secrets.json"));
        let secrets = Arc::new(Secrets::new(secrets));
        Self {
            folder,
            program,
            secrets,
        }
    }

    /// One that says `asks` to the app, word for word.
    fn asking(behaves: &str, asks: &[String]) -> Self {
        let mut fake = Self::new(behaves);
        fake.program.env.push(("ASKS", asks.join("\n").into()));
        fake
    }

    fn keep(&self, slot: &str, key: &str) {
        let key = Key::new(key.to_owned()).unwrap();
        self.secrets.set(slot, &key).unwrap();
    }

    async fn supervise(&self, limits: &Limits, told: watch::Receiver<Wish>) -> Ended {
        supervise(&self.program, limits, &self.secrets, told).await
    }

    fn read(&self, file: &str) -> String {
        fs::read_to_string(self.folder.path().join(file)).unwrap_or_default()
    }

    fn notes(&self) -> Vec<String> {
        self.read("notes").lines().map(str::to_owned).collect()
    }

    async fn until_noted(&self, what: &str) {
        until(what, || self.notes().iter().any(|note| note == what)).await;
    }

    /// The answers that the worker got, word for word.
    fn answers(&self) -> Vec<String> {
        let mut notes = self.notes();
        notes.retain(|note| note.starts_with('{'));
        notes
    }

    /// Whether the child that the worker started still writes to its file.
    async fn child_lives(&self) -> bool {
        let before = self.read("beats").len();
        tokio::time::sleep(Duration::from_millis(300)).await;
        self.read("beats").len() > before
    }
}

async fn until(what: &str, is_so: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(10);
    while !is_so() {
        assert!(Instant::now() < end, "waited too long for: {what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn it_starts_after_hello_and_gets_the_time_to_finish() {
    let fake = Fake::new("works");
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted("start").await;
        let asked = Instant::now();
        stop.send_replace(Wish::Finish);
        stop.closed().await;
        assert!(asked.elapsed() >= Duration::from_millis(400));
    };
    let (ended, ()) = tokio::join!(fake.supervise(&QUICK, told), app);
    assert_eq!(ended, Ended::Told);
    assert_eq!(
        fake.notes(),
        [
            "arguments --supervised",
            "hello",
            "start",
            "stop",
            "finished"
        ],
        "nothing before hello, and its input stayed open"
    );
    until("the log", || {
        fake.read("worker.log") == "a line for the log\n"
    })
    .await;
}

#[tokio::test]
async fn it_never_starts_a_program_that_it_has_no_hold_of() {
    let fake = Fake::new("is another program");
    let once = Limits {
        crashes: 1,
        ..QUICK
    };
    let (_stop, told) = watch::channel(Wish::Run);
    assert_eq!(fake.supervise(&once, told).await, Ended::GaveUp);
    assert!(!fake.notes().contains(&"start".to_owned()));
}

#[tokio::test]
async fn one_that_says_nothing_is_stopped() {
    let fake = Fake::new("says nothing");
    let once = Limits {
        hello: Duration::from_millis(50),
        crashes: 1,
        ..QUICK
    };
    let (_stop, told) = watch::channel(Wish::Run);
    let ended = fake.supervise(&once, told);
    let ended = tokio::time::timeout(Duration::from_secs(5), ended).await;
    assert_eq!(ended.unwrap(), Ended::GaveUp);
}

#[tokio::test]
async fn quitting_does_not_wait_for_one_that_has_not_started() {
    let fake = Fake::new("says nothing");
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted("hello").await;
        stop.send_replace(Wish::Finish);
    };
    let began = Instant::now();
    let (ended, ()) = tokio::join!(fake.supervise(&QUICK, told), app);
    assert_eq!(ended, Ended::Told);
    assert!(began.elapsed() < QUICK.hello);
}

/// The child ignores a SIGTERM, so on Unix this also takes the SIGKILL.
#[tokio::test]
async fn a_crash_takes_along_what_the_worker_started() {
    let fake = Fake::new("crash with a child");
    let once = Limits {
        crashes: 1,
        ..QUICK
    };
    let (_stop, told) = watch::channel(Wish::Run);
    assert_eq!(fake.supervise(&once, told).await, Ended::GaveUp);
    assert!(!fake.read("beats").is_empty(), "there was a child");
    assert!(!fake.child_lives().await);
}

#[tokio::test]
async fn one_that_never_ends_is_stopped_with_all_it_started() {
    let fake = Fake::new("never ends");
    let short = Limits {
        drain: Duration::from_millis(200),
        ..QUICK
    };
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        until("the child", || !fake.read("beats").is_empty()).await;
        assert!(fake.child_lives().await);
        stop.send_replace(Wish::Finish);
    };
    let (ended, ()) = tokio::join!(fake.supervise(&short, told), app);
    assert_eq!(ended, Ended::Told);
    assert!(!fake.child_lives().await);
    let notes = fake.notes();
    assert!(notes.contains(&"stop".to_owned()));
    assert_eq!(notes.contains(&"asked to end".to_owned()), cfg!(unix));
}

#[tokio::test]
async fn it_gives_up_after_five_crashes() {
    let fake = Fake::new("crash");
    let (stop, told) = watch::channel(Wish::Run);
    let ended = fake.supervise(&QUICK, told).await;
    assert_eq!(ended, Ended::GaveUp);
    let starts = fake.notes().iter().filter(|note| *note == "start").count();
    assert_eq!(starts, 5);
    assert!(stop.is_closed(), "so it can be started again");
}

#[tokio::test]
async fn quitting_does_not_wait_for_the_next_try() {
    let fake = Fake::new("crash");
    let slow = Limits {
        waits: [Duration::from_hours(1); 6],
        ..QUICK
    };
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted("start").await;
        stop.send_replace(Wish::Finish);
        stop.closed().await;
    };
    let both = async { tokio::join!(fake.supervise(&slow, told), app) };
    let (ended, ()) = tokio::time::timeout(Duration::from_secs(10), both)
        .await
        .unwrap();
    assert_eq!(ended, Ended::Told);
}

/// The page may still be saving then, for two seconds, and the wait would be over before that.
#[tokio::test]
async fn once_the_app_is_leaving_no_worker_starts_after_a_crash() {
    let fake = Fake::new("crash");
    let slow = Limits {
        waits: [Duration::from_secs(1); 6],
        ..QUICK
    };
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted("start").await;
        // It is over by then, and the next one is not due.
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(!stop.is_closed(), "it waits to start another one");
        stop.send_replace(Wish::NoMore);
    };
    let (ended, ()) = tokio::join!(fake.supervise(&slow, told), app);
    assert_eq!(ended, Ended::Told);
    let starts = fake.notes().iter().filter(|note| *note == "start").count();
    assert_eq!(starts, 1);
}

#[tokio::test]
async fn once_the_app_is_leaving_not_even_the_first_worker_starts() {
    let fake = Fake::new("works");
    let (_stop, told) = watch::channel(Wish::NoMore);
    let ended = fake.supervise(&QUICK, told);
    let ended = tokio::time::timeout(Duration::from_secs(5), ended).await;
    assert_eq!(ended.unwrap(), Ended::Told);
    assert!(fake.notes().is_empty());
}

#[tokio::test]
async fn a_worker_that_runs_goes_on_until_it_is_told_to_finish() {
    let fake = Fake::new("works");
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted("start").await;
        stop.send_replace(Wish::NoMore);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!stop.is_closed());
        assert!(!fake.notes().contains(&"stop".to_owned()));
        stop.send_replace(Wish::Finish);
    };
    let (ended, ()) = tokio::join!(fake.supervise(&QUICK, told), app);
    assert_eq!(ended, Ended::Told);
    assert_eq!(fake.notes().last().unwrap(), "finished");
}

const KEY: &str = "sk-planted-in-a-test";

fn question(id: &str, slot: &str) -> String {
    serde_json::json!({ "type": "secret", "id": id, "slot": slot }).to_string()
}

fn answer(id: &str, key: Option<&str>) -> String {
    serde_json::json!({ "type": "secret", "id": id, "value": key }).to_string()
}

/// Puts all that the app itself logs from here on into a file, from every thread and down to the last detail. A log for
/// one thread would miss lines while other tests run.
fn log_to(path: &Path) {
    let all = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::TRACE)
        .with_writer(Mutex::new(fs::File::create(path).unwrap()));
    tracing::subscriber::set_global_default(all.finish()).unwrap();
}

#[tokio::test]
async fn it_gets_the_keys_it_asks_for_and_no_log_has_them() {
    let asks = [
        question("1", "openai"),
        question("2", "xai"),
        question("3", "nobody"),
        // None of these can be answered, and the next one still is.
        r#"{"type":"secret","slot":"openai"}"#.to_owned(),
        r#"{"type":"secret","id":4,"slot":"openai"}"#.to_owned(),
        r#"{"type":"secret","id":"5"}"#.to_owned(),
        r#"{"type":"secret","id":"6","slot":"openai""#.to_owned(),
        r#"{"type":"secrets","id":"7","slot":"openai"}"#.to_owned(),
        question("8", "openai"),
    ];
    let fake = Fake::asking("asks", &asks);
    fake.keep("openai", KEY);
    log_to(&fake.folder.path().join("app.log"));
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted(&answer("8", Some(KEY))).await;
        stop.send_replace(Wish::Finish);
    };
    let (ended, ()) = tokio::join!(fake.supervise(&QUICK, told), app);
    assert_eq!(ended, Ended::Told);
    assert_eq!(
        fake.answers(),
        [
            answer("1", Some(KEY)),
            answer("2", None),
            answer("3", None),
            answer("8", Some(KEY)),
        ]
    );
    assert_eq!(fake.notes().last().unwrap(), "finished");
    until("the log", || !fake.read("worker.log").is_empty()).await;
    let logs = [fake.read("worker.log"), fake.read("app.log")];
    assert!(logs[1].contains("can't be answered"), "it has the app's");
    for log in logs {
        assert!(!log.contains(KEY), "{log}");
    }
}

#[tokio::test]
async fn it_gets_no_key_before_it_has_started() {
    let fake = Fake::asking("asks too early", &[question("1", "openai")]);
    fake.keep("openai", KEY);
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted("start").await;
        // It would have come by the time that the worker has finished.
        stop.send_replace(Wish::Finish);
    };
    let (ended, ()) = tokio::join!(fake.supervise(&QUICK, told), app);
    assert_eq!(ended, Ended::Told);
    assert_eq!(fake.notes().last().unwrap(), "finished");
    assert!(fake.answers().is_empty(), "{:?}", fake.answers());
}

/// The worker's own question comes after its `start`. The one before it is heard while the `start` still waits to be
/// written, which no worker can bring about each time.
#[tokio::test]
async fn it_gets_no_key_while_its_start_is_on_the_way() {
    let fake = Fake::asking("asks", &[question("late", "openai")]);
    fake.keep("openai", KEY);
    let (_stop, mut told) = watch::channel(Wish::Run);
    let mut running = Running::start(&fake.program, &QUICK, Arc::clone(&fake.secrets)).unwrap();
    let first = loop {
        let news = tokio::time::timeout(Duration::from_secs(5), running.next(&mut told)).await;
        let line = match news.unwrap() {
            News::Said(line) => line,
            News::Found(found) => break found.unwrap(),
            News::Told => panic!("nobody told it"),
            News::Over(why) => panic!("{why}"),
        };
        running.hear(&line).unwrap();
        if String::from_utf8_lossy(&line).contains("hello") {
            let early = question("early", "openai");
            running.hear(early.as_bytes()).unwrap();
            assert!(running.deadline.is_some(), "it has yet to take its start");
        }
    };
    assert_eq!(first.expose(), answer("late", Some(KEY)));
    assert!(
        running.deadline.is_none(),
        "it may work as long as it likes"
    );
}

/// So many answers of 2 KB are more than a pipe takes at once, and what is left is less than the app keeps for it.
const MANY: usize = 38;

/// The worker ends at the first line that is not whole, and then it has not finished.
#[tokio::test]
async fn a_stop_among_many_answers_cuts_none_of_them() {
    let ids: Vec<_> = (0..MANY).map(|id| id.to_string()).collect();
    let asks: Vec<_> = ids.iter().map(|id| question(id, "openai")).collect();
    let fake = Fake::asking("asks", &asks);
    let long = KEY.repeat(100);
    fake.keep("openai", &long);
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted(&answer("3", Some(&long))).await;
        stop.send_replace(Wish::Finish);
    };
    let (ended, ()) = tokio::join!(fake.supervise(&QUICK, told), app);
    assert_eq!(ended, Ended::Told);
    let notes = fake.notes();
    assert!(notes.contains(&"stop".to_owned()));
    assert_eq!(notes.last().unwrap(), "finished");
    let answers = fake.answers();
    let expected: Vec<_> = ids.iter().map(|id| answer(id, Some(&long))).collect();
    assert_eq!(answers, expected[..answers.len()]);
}

/// Its input fills up, so not even the `stop` gets through.
#[tokio::test]
async fn one_that_asks_and_never_listens_holds_up_nothing() {
    let asks: Vec<_> = (0..MANY)
        .map(|id| question(&id.to_string(), "openai"))
        .collect();
    let fake = Fake::asking("asks and never listens", &asks);
    fake.keep("openai", &KEY.repeat(100));
    let short = Limits {
        drain: Duration::from_millis(300),
        ..QUICK
    };
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted("start").await;
        // Long enough for the input to fill up.
        tokio::time::sleep(Duration::from_millis(500)).await;
        stop.send_replace(Wish::Finish);
        let asked = Instant::now();
        stop.closed().await;
        assert!(asked.elapsed() >= short.drain, "it had its time");
    };
    let both = async { tokio::join!(fake.supervise(&short, told), app) };
    let (ended, ()) = tokio::time::timeout(Duration::from_secs(10), both)
        .await
        .unwrap();
    assert_eq!(ended, Ended::Told);
    assert_eq!(fake.notes(), ["arguments --supervised", "hello", "start"]);
}

#[tokio::test]
async fn one_that_never_listens_and_goes_on_asking_is_stopped() {
    let asks: Vec<_> = (0..MAX_QUESTIONS)
        .map(|id| question(&id.to_string(), "openai"))
        .collect();
    let fake = Fake::asking("asks and never listens", &asks);
    // 256 KB in all: twice what the pipe and the app keep together.
    fake.keep("openai", &KEY.repeat(200));
    let once = Limits {
        crashes: 1,
        ..QUICK
    };
    let (_stop, told) = watch::channel(Wish::Run);
    let ended = fake.supervise(&once, told);
    let ended = tokio::time::timeout(Duration::from_secs(5), ended).await;
    assert_eq!(ended.unwrap(), Ended::GaveUp);
}

/// Unlocks it when dropped, also when a test fails, because the thread that waits would keep the test from ending.
#[cfg(unix)]
struct Locked(PathBuf);

/// Reading a pipe waits for somebody to write, as a locked keychain waits for the director.
#[cfg(unix)]
fn lock(fake: &Fake) -> Locked {
    let path = fake.folder.path().join("secrets.json");
    let made = std::process::Command::new("mkfifo").arg(&path).status();
    assert!(made.unwrap().success());
    Locked(path)
}

#[cfg(unix)]
impl Drop for Locked {
    /// Writing waits for a reader, and there may be none. So it has a thread that nobody has to wait for.
    #[expect(
        clippy::disallowed_methods,
        reason = "the thread that sleeps is its own, and nothing async runs on it"
    )]
    fn drop(&mut self) {
        let path = std::mem::take(&mut self.0);
        let keys = serde_json::json!({ "keys": { "openai": KEY } }).to_string();
        let (done, is_done) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            // The keys are read twice for one answer: once to see where they are, and once to take one.
            for _ in 0..2 {
                drop(fs::write(&path, &keys));
                // Until the reader has seen the end.
                std::thread::sleep(Duration::from_millis(100));
            }
            let _gone = done.send(());
        });
        let _late = is_done.recv_timeout(Duration::from_secs(2));
    }
}

#[cfg(unix)]
#[tokio::test]
async fn quitting_does_not_wait_for_a_locked_keychain() {
    let fake = Fake::asking("asks", &[question("1", "openai")]);
    let _locked = lock(&fake);
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted("start").await;
        // By then the app has the question.
        tokio::time::sleep(Duration::from_millis(200)).await;
        stop.send_replace(Wish::Finish);
    };
    let both = async { tokio::join!(fake.supervise(&QUICK, told), app) };
    let ended = tokio::time::timeout(Duration::from_secs(5), both).await;
    assert_eq!(ended.unwrap().0, Ended::Told);
    assert_eq!(fake.notes().last().unwrap(), "finished");
    assert!(fake.answers().is_empty());
}

/// One question is being looked up, and the others wait for it.
#[cfg(unix)]
#[tokio::test]
async fn one_that_asks_for_too_many_keys_at_once_is_stopped() {
    let once = Limits {
        crashes: 1,
        ..QUICK
    };
    for (count, is_too_many) in [(MAX_QUESTIONS + 1, false), (MAX_QUESTIONS + 2, true)] {
        let asks: Vec<_> = (0..count)
            .map(|id| question(&id.to_string(), "openai"))
            .collect();
        let fake = Fake::asking("asks", &asks);
        let _locked = lock(&fake);
        let (stop, told) = watch::channel(Wish::Run);
        let app = async {
            fake.until_noted("start").await;
            tokio::time::sleep(Duration::from_millis(500)).await;
            stop.send_replace(Wish::Finish);
        };
        let both = async { tokio::join!(fake.supervise(&once, told), app) };
        let ended = tokio::time::timeout(Duration::from_secs(5), both).await;
        let expected = if is_too_many {
            Ended::GaveUp
        } else {
            Ended::Told
        };
        assert_eq!(ended.unwrap().0, expected, "{count}");
        assert!(fake.answers().is_empty());
    }
}

/// The job that is being paid for may need it to finish.
#[cfg(unix)]
#[tokio::test]
async fn a_key_that_takes_long_still_comes_after_the_stop() {
    let fake = Fake::asking("asks and waits", &[question("1", "openai")]);
    let locked = lock(&fake);
    let (stop, told) = watch::channel(Wish::Run);
    let app = async {
        fake.until_noted("start").await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        stop.send_replace(Wish::Finish);
        fake.until_noted("stop").await;
        drop(locked);
    };
    let (ended, ()) = tokio::join!(fake.supervise(&QUICK, told), app);
    assert_eq!(ended, Ended::Told);
    let key = answer("1", Some(KEY));
    let notes = fake.notes();
    assert_eq!(notes[3..], ["stop", &key, "finished"]);
}

#[test]
fn it_waits_longer_after_each_crash_in_a_row() {
    let start = Instant::now();
    let patient = Limits {
        crashes: usize::MAX,
        ..LIMITS
    };
    let mut crashes = Crashes::default();
    let mut wait = |worked| crashes.wait_after(start, Duration::from_secs(worked), &patient);
    for expected in [1, 2, 4, 8, 16, 30, 30] {
        assert_eq!(wait(59), Some(Duration::from_secs(expected)));
    }
    assert_eq!(wait(60), Some(Duration::from_secs(1)), "it was well again");
    assert_eq!(wait(0), Some(Duration::from_secs(2)));
}

#[test]
fn only_crashes_of_the_last_ten_minutes_count() {
    let start = Instant::now();
    let after = |crashes: &mut Crashes, minutes| {
        let now = start + Duration::from_mins(minutes);
        crashes.wait_after(now, Duration::ZERO, &LIMITS).is_some()
    };
    let mut often = Crashes::default();
    let goes_on: Vec<_> = [0, 2, 4, 6, 9]
        .map(|minutes| after(&mut often, minutes))
        .into();
    assert_eq!(goes_on, [true, true, true, true, false]);
    let mut seldom = Crashes::default();
    let goes_on: Vec<_> = [0, 2, 4, 6, 10, 12, 14]
        .map(|minutes| after(&mut seldom, minutes))
        .into();
    assert_eq!(goes_on, [true; 7]);
}

/// A signal to one of these would end the app, or everything the director has open.
#[cfg(unix)]
#[tokio::test]
async fn it_holds_no_group_that_is_not_the_workers() {
    let mut child = tokio::process::Command::new("sleep")
        .arg("60")
        .kill_on_drop(true)
        .process_group(0)
        .spawn()
        .unwrap();
    let worker = i64::from(child.id().unwrap());
    let app = i64::from(rustix::process::getpgrp().as_raw_nonzero().get());
    let mut hold = unix::Hold::on(&child).unwrap();
    let numbers = |hold: &unix::Hold| -> Vec<i64> {
        hold.all()
            .map(|pid| pid.as_raw_nonzero().get().into())
            .collect()
    };
    for never in [0, -1, 1, -2, i64::MIN, i64::MAX, 1 << 32, app] {
        hold.group(never, true);
        assert_eq!(numbers(&hold), [worker], "{never}");
    }
    hold.group(worker, false);
    assert_eq!(numbers(&hold), [worker], "its own stays");
    hold.group(4242, true);
    assert_eq!(numbers(&hold), [worker, 4242]);
    hold.group(4242, false);
    assert_eq!(numbers(&hold), [worker]);
    child.kill().await.unwrap();
}

fn touch(path: &Path) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, "").unwrap();
}

#[test]
fn it_runs_the_worker_that_comes_with_the_app() {
    let folder = tempfile::tempdir().unwrap();
    let resources = folder.path().join("Ann O'Neil's app");
    let films = folder.path().join("films");
    let choose = |named| choose(&resources, named, &films);
    assert!(choose(Named::default()).is_err(), "a build without one");

    let main = resources.join("worker").join("main.js");
    touch(&main);
    // On Linux the app lies in `/usr/bin`, where a Node may be that is none of ours.
    for elsewhere in ["", "worker", "bin"] {
        touch(&resources.join(elsewhere).join(NODE));
    }
    assert!(choose(Named::default()).is_err(), "and one without Node");
    let node = resources.join("runtime").join(NODE);
    touch(&node);
    let program = choose(Named::default()).unwrap();
    assert_eq!((program.node, program.entry), (node, main));
    let env = |name: &str| {
        let found = program.env.iter().find(|(each, _)| *each == name);
        PathBuf::from(&found.unwrap().1)
    };
    assert_eq!(env("ALM_SESSION_FILE"), films.join("data/session.json"));
    assert_eq!(env("ALM_WORK_DIR"), films.join("work"));
    assert_eq!(env("ALM_TOOLS_DIR"), films.join("tools"));
    assert_eq!(env("ALM_MODEL_DIR"), films.join("tools"));
    assert_eq!(env("ALM_CRASH_LOG"), program.log);
    assert_eq!(env("ALM_AGENTS_DIR"), resources.join("worker/agents"));
    assert_eq!(env("ALM_STAGE_DIR"), resources.join("worker/stage"));
    let drain = env("ALM_DRAIN_SECONDS").to_str().unwrap().parse().unwrap();
    assert!(Duration::from_secs(drain) < LIMITS.drain);
}

#[test]
fn a_setting_can_name_another_worker() {
    let folder = tempfile::tempdir().unwrap();
    let entry = folder.path().join("main.ts");
    let named = || Named {
        node: None,
        entry: Some(entry.clone()),
    };
    assert!(
        choose(folder.path(), named(), folder.path()).is_err(),
        "it isn't there"
    );
    touch(&entry);
    let program = choose(folder.path(), named(), folder.path()).unwrap();
    assert_eq!((program.node, program.entry), (NODE.into(), entry.clone()));
    let own = program
        .env
        .iter()
        .any(|(name, _)| *name == "ALM_AGENTS_DIR");
    assert!(!own, "its prompts lie beside it");
    let node = Some(PathBuf::from("/opt/node"));
    let program = choose(folder.path(), Named { node, ..named() }, folder.path()).unwrap();
    assert_eq!(program.node, Path::new("/opt/node"));

    let node = folder.path().join("runtime").join(NODE);
    touch(&node);
    let program = choose(folder.path(), named(), folder.path()).unwrap();
    assert_eq!(program.node, node, "the app's own comes before any other");
}

/// The app's side of `apps/desktop/scripts/smoke-package.mjs`: a package's own Node and worker, beside a real server.
/// A line on its input is the director who quits. When the worker breaks, it isn't started again.
#[tokio::test]
#[ignore = "smoke-package.mjs runs it, with a package and a server"]
async fn a_package_runs_until_it_is_told_to_stop() {
    let folder = |name| setting(name).unwrap();
    let films = folder("ALM_SMOKE_FILMS");
    let program = choose(&folder("ALM_SMOKE_RESOURCES"), Named::default(), &films).unwrap();
    let once = Limits {
        crashes: 1,
        ..LIMITS
    };
    let (stop, told) = watch::channel(Wish::Run);
    std::thread::spawn(move || {
        std::io::stdin().read_line(&mut String::new()).unwrap();
        stop.send_replace(Wish::Finish);
    });
    let secrets = SecretBackend::file(&films.join("data"));
    let secrets = Arc::new(Secrets::new(secrets));
    let ended = supervise(&program, &once, &secrets, told).await;
    fs::write(films.join("ended"), format!("{ended:?}")).unwrap();
}
