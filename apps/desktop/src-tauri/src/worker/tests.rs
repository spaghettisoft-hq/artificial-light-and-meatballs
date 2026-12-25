//! These run a real Node with a pretend worker, `tests/fake-worker.mjs`.

use std::fs;
use std::time::Duration;

use tempfile::TempDir;
use tokio::time::Instant;

use super::supervisor::{Crashes, Limits, supervise};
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
        Self { folder, program }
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
    let (ended, ()) = tokio::join!(supervise(&fake.program, &QUICK, told), app);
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
    assert_eq!(supervise(&fake.program, &once, told).await, Ended::GaveUp);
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
    let ended = supervise(&fake.program, &once, told);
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
    let (ended, ()) = tokio::join!(supervise(&fake.program, &QUICK, told), app);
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
    assert_eq!(supervise(&fake.program, &once, told).await, Ended::GaveUp);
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
    let (ended, ()) = tokio::join!(supervise(&fake.program, &short, told), app);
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
    let ended = supervise(&fake.program, &QUICK, told).await;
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
    let both = async { tokio::join!(supervise(&fake.program, &slow, told), app) };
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
    let (ended, ()) = tokio::join!(supervise(&fake.program, &slow, told), app);
    assert_eq!(ended, Ended::Told);
    let starts = fake.notes().iter().filter(|note| *note == "start").count();
    assert_eq!(starts, 1);
}

#[tokio::test]
async fn once_the_app_is_leaving_not_even_the_first_worker_starts() {
    let fake = Fake::new("works");
    let (_stop, told) = watch::channel(Wish::NoMore);
    let ended = supervise(&fake.program, &QUICK, told);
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
    let (ended, ()) = tokio::join!(supervise(&fake.program, &QUICK, told), app);
    assert_eq!(ended, Ended::Told);
    assert_eq!(fake.notes().last().unwrap(), "finished");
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
    let ended = supervise(&program, &once, told).await;
    fs::write(films.join("ended"), format!("{ended:?}")).unwrap();
}
