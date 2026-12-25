//! Runs the worker, holds on to everything it starts, and starts it again when it breaks.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use alm_api::secrets::{Key, Secrets};
use serde::Deserialize;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Split};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio::time::{Instant, sleep_until, timeout, timeout_at};

#[cfg(unix)]
use super::unix::Hold;
#[cfg(windows)]
use super::windows::Hold;
use crate::os;

/// How to start the worker.
#[derive(Debug)]
pub(super) struct Program {
    pub(super) node: PathBuf,
    pub(super) entry: PathBuf,
    pub(super) env: Vec<(&'static str, OsString)>,
    /// Where all that it prints goes, for whoever wants to know why it broke.
    pub(super) log: PathBuf,
}

impl Program {
    fn command(&self) -> Command {
        let mut command = os::program(&self.node);
        command
            .arg(&self.entry)
            .arg("--supervised")
            .envs(self.env.iter().map(|(name, value)| (name, value)))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut command = Command::from(command);
        command.kill_on_drop(true);
        // A group of its own, so that what it starts without one can be stopped along with it.
        #[cfg(unix)]
        command.process_group(0);
        command
    }
}

#[derive(Debug, Clone)]
pub(super) struct Limits {
    /// How long it may take to say hello.
    pub(super) hello: Duration,
    /// How long it may take to finish. Without work it is gone at once. Only a paid job that is on its way takes
    /// longer, and the worker ends that by itself after two minutes.
    pub(super) drain: Duration,
    /// How long everybody gets between being asked and being killed.
    pub(super) grace: Duration,
    /// Once it has worked this long, the next crash counts as the first one again for `waits`.
    pub(super) healthy: Duration,
    /// This many crashes `within` this time are too many.
    pub(super) crashes: usize,
    pub(super) within: Duration,
    /// How long to wait after one crash, after two in a row, and so on.
    pub(super) waits: [Duration; 6],
}

pub(super) const LIMITS: Limits = Limits {
    hello: Duration::from_secs(15),
    drain: Duration::from_secs(125),
    grace: Duration::from_secs(2),
    healthy: Duration::from_mins(1),
    crashes: 5,
    within: Duration::from_mins(10),
    waits: [
        Duration::from_secs(1),
        Duration::from_secs(2),
        Duration::from_secs(4),
        Duration::from_secs(8),
        Duration::from_secs(16),
        Duration::from_secs(30),
    ],
};

/// After it was killed, only the system is left to wait for.
pub(super) const SURELY_GONE: Duration = Duration::from_secs(2);
/// For what the worker said right before it ended.
const LAST_WORDS: Duration = Duration::from_millis(250);

/// This many questions for keys may wait at once. The worker asks for one key per provider, so one with more is broken.
pub(super) const MAX_QUESTIONS: usize = 64;
/// This many bytes may wait for the worker to read them. The longest key takes a few thousand.
const MAX_UNSENT: usize = 64 * 1024;

/// What the app wants of the worker. Each one asks for more than the one before.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Wish {
    /// Keep it running.
    Run,
    /// Let it run, and don't start another one. The app is about to end.
    NoMore,
    /// Let it finish.
    Finish,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Ended {
    /// The app asked for it.
    Told,
    /// It broke too often.
    GaveUp,
}

/// Keeps the worker running until `told` says otherwise. When this returns, nothing of it is left.
pub(super) async fn supervise(
    program: &Program,
    limits: &Limits,
    secrets: &Arc<Secrets>,
    mut told: watch::Receiver<Wish>,
) -> Ended {
    let mut crashes = Crashes::default();
    loop {
        // The app may have begun to quit before this got its turn.
        if *told.borrow() != Wish::Run {
            return Ended::Told;
        }
        let worked = match run(program, limits, secrets, &mut told).await {
            End::Told => return Ended::Told,
            End::Crashed(worked) => worked,
        };
        let Some(wait) = crashes.wait_after(Instant::now(), worked, limits) else {
            tracing::error!(
                "The worker broke {} times in a short while, so it stays off. Its log is {}.",
                limits.crashes,
                program.log.display()
            );
            return Ended::GaveUp;
        };
        tracing::warn!("The worker starts again in {wait:?}.");
        if timeout(wait, until_told(&mut told, Wish::NoMore))
            .await
            .is_ok()
        {
            return Ended::Told;
        }
    }
}

/// The last crashes, to tell a hiccup from a worker that can't run here.
#[derive(Debug, Default)]
pub(super) struct Crashes {
    times: VecDeque<Instant>,
    in_a_row: usize,
}

impl Crashes {
    /// How long to wait after a crash at `now`, when the worker had `worked` until then. Nothing when it has crashed
    /// too often.
    pub(super) fn wait_after(
        &mut self,
        now: Instant,
        worked: Duration,
        limits: &Limits,
    ) -> Option<Duration> {
        self.times
            .retain(|&time| now.duration_since(time) < limits.within);
        self.times.push_back(now);
        if worked >= limits.healthy {
            self.in_a_row = 0;
        }
        let last = limits.waits.len().saturating_sub(1);
        let wait = limits.waits.get(self.in_a_row.min(last)).copied();
        self.in_a_row += 1;
        wait.filter(|_| self.times.len() < limits.crashes)
    }
}

/// What the worker says, one JSON object on each line.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Message {
    Hello {
        pid: i64,
    },
    Group {
        pid: i64,
        state: GroupState,
    },
    /// It needs an API key. `Secrets::answer` reads the rest of the line.
    Secret,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum GroupState {
    Started,
    Stopped,
}

enum End {
    Told,
    /// It worked for this long.
    Crashed(Duration),
}

/// Runs the worker once.
async fn run(
    program: &Program,
    limits: &Limits,
    secrets: &Arc<Secrets>,
    told: &mut watch::Receiver<Wish>,
) -> End {
    let mut running = match Running::start(program, limits, Arc::clone(secrets)) {
        Ok(running) => running,
        Err(error) => {
            tracing::error!("The worker did not start: {error}");
            return End::Crashed(Duration::ZERO);
        }
    };
    let end = running.follow(limits, told).await;
    running.clear_away(limits.grace).await;
    end
}

/// How far the worker is with its start.
#[derive(Debug, Clone, Copy)]
enum Start {
    /// It has not said hello yet.
    Waiting,
    /// The `start` is on its way, and it may not have all of it yet.
    Sending,
    /// It was told to start, at this time.
    Sent(Instant),
}

pub(super) struct Running {
    child: Child,
    /// Open for as long as the worker runs. To the worker, a closed one means that the app has gone.
    input: ChildStdin,
    /// Whole lines that are on their way to `input`, one after the other. There may be keys in here, so nothing prints
    /// it. `next` writes them beside everything else, so a worker that doesn't listen holds up nothing. No more than
    /// `MAX_UNSENT`, and a `stop`.
    unsent: VecDeque<u8>,
    output: Split<BufReader<ChildStdout>>,
    secrets: Arc<Secrets>,
    /// Its questions for keys that nobody has looked up yet, `MAX_QUESTIONS` at most.
    questions: VecDeque<String>,
    /// The one question that is being looked up. The system may ask the director to unlock the keychain first, so that
    /// has a thread of its own, and never more than one.
    lookup: JoinSet<Option<Key>>,
    /// Nothing before it has said hello.
    hold: Option<Hold>,
    start: Start,
    is_stopping: bool,
    /// Its output has ended, so there is nothing more to listen to.
    is_silent: bool,
    /// When it has to have taken its `start`, or to have finished. Nothing in between.
    pub(super) deadline: Option<Instant>,
}

/// What `Running` waits for.
pub(super) enum News {
    Said(Vec<u8>),
    /// The answer to one of its questions. Nothing when it can't be answered.
    Found(Option<Key>),
    /// The app wants the worker to finish.
    Told,
    /// It has ended or has to be ended, and why.
    Over(String),
}

impl Running {
    pub(super) fn start(
        program: &Program,
        limits: &Limits,
        secrets: Arc<Secrets>,
    ) -> std::io::Result<Self> {
        let mut child = program.command().spawn()?;
        let (Some(input), Some(output), Some(errors)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err(std::io::Error::other("it has no pipes"));
        };
        drop(tokio::spawn(write_down(errors, program.log.clone())));
        Ok(Self {
            child,
            input,
            unsent: VecDeque::new(),
            output: BufReader::new(output).split(b'\n'),
            secrets,
            questions: VecDeque::new(),
            lookup: JoinSet::new(),
            hold: None,
            start: Start::Waiting,
            is_stopping: false,
            is_silent: false,
            deadline: Some(Instant::now() + limits.hello),
        })
    }

    /// Listens until it has ended, or has to be ended.
    async fn follow(&mut self, limits: &Limits, told: &mut watch::Receiver<Wish>) -> End {
        let why = loop {
            let goes_on = match self.next(told).await {
                News::Said(line) => self.hear(&line),
                News::Found(answer) => self.pass_on(answer),
                News::Told => self.finish(limits.drain),
                News::Over(why) => Err(why),
            };
            if let Err(why) = goes_on {
                break why;
            }
        };
        tracing::info!("The worker is over: {why}");
        if self.is_stopping {
            End::Told
        } else {
            End::Crashed(match self.start {
                Start::Sent(at) => at.elapsed(),
                Start::Waiting | Start::Sending => Duration::ZERO,
            })
        }
    }

    pub(super) async fn next(&mut self, told: &mut watch::Receiver<Wish>) -> News {
        loop {
            tokio::select! {
                line = self.output.next_segment(), if !self.is_silent => match line {
                    Ok(Some(line)) => return News::Said(line),
                    _ => self.is_silent = true,
                },
                sent = send(&mut self.input, &mut self.unsent), if !self.unsent.is_empty() => {
                    // When it can't hear a `stop`, it is about to end anyway.
                    if let Err(error) = sent && !self.is_stopping {
                        return News::Over(format!("it can't be told anything: {error}"));
                    }
                    self.unsent.clear();
                    if matches!(self.start, Start::Sending) {
                        self.start = Start::Sent(Instant::now());
                        self.deadline = None;
                    }
                }
                Some(found) = self.lookup.join_next() => return News::Found(found.unwrap_or_default()),
                () = until_told(told, Wish::Finish), if !self.is_stopping => return News::Told,
                status = self.child.wait() => {
                    let how = status.map(|status| status.to_string());
                    return News::Over(how.unwrap_or_else(|error| error.to_string()));
                }
                () = until(self.deadline) => {
                    return News::Over("it took too long and has to be stopped".to_owned());
                }
            }
        }
    }

    /// The error says why it has to be ended at once.
    fn finish(&mut self, drain: Duration) -> Result<(), String> {
        self.is_stopping = true;
        if !matches!(self.start, Start::Sent(_)) {
            return Err("it had not started, so there is nothing to finish".to_owned());
        }
        self.deadline = Some(Instant::now() + drain);
        // However much waits already. Those may be keys that a paid job needs to finish.
        self.queue(r#"{"type":"stop"}"#);
        Ok(())
    }

    /// The error says why it has to be ended at once.
    pub(super) fn hear(&mut self, line: &[u8]) -> Result<(), String> {
        match serde_json::from_slice(line) {
            Ok(Message::Hello { pid }) => {
                let welcomed = self.welcome(pid);
                return welcomed.map_err(|error| error.to_string());
            }
            Ok(Message::Group { pid, state }) => self.keep_group(pid, state),
            // Nobody looks up a key for one that may never take its `start`.
            Ok(Message::Secret) if !matches!(self.start, Start::Sent(_)) => {
                tracing::warn!("The worker asked for an API key before its start, and gets none.");
            }
            Ok(Message::Secret) if self.questions.len() >= MAX_QUESTIONS => {
                return Err("it asked for too many keys at once".to_owned());
            }
            Ok(Message::Secret) => {
                let question = String::from_utf8_lossy(line).into_owned();
                self.questions.push_back(question);
                self.look_up_next();
            }
            Err(_) => tracing::warn!("The worker said something the app doesn't know."),
        }
        Ok(())
    }

    fn look_up_next(&mut self) {
        if !self.lookup.is_empty() {
            return;
        }
        if let Some(question) = self.questions.pop_front() {
            let secrets = Arc::clone(&self.secrets);
            self.lookup
                .spawn_blocking(move || secrets.answer(&question));
        }
    }

    /// Hands the worker what it asked for, also while it finishes, because a job may still need it. The answer goes
    /// nowhere else, and into no log. The error says why it has to be ended at once.
    fn pass_on(&mut self, answer: Option<Key>) -> Result<(), String> {
        if let Some(answer) = answer {
            let line = answer.expose();
            if self.unsent.len() + line.len() >= MAX_UNSENT {
                return Err("it stopped listening to the app".to_owned());
            }
            self.queue(line);
        } else {
            tracing::warn!("The worker's question for an API key can't be answered.");
        }
        self.look_up_next();
        Ok(())
    }

    fn keep_group(&mut self, pid: i64, state: GroupState) {
        // Nothing of the kind can happen before the start.
        if let Some(hold) = &mut self.hold {
            hold.group(pid, state == GroupState::Started);
        }
    }

    /// Takes hold of the worker, and only then lets it start. From its first moment on, nothing that it does can
    /// outlive it.
    fn welcome(&mut self, pid: i64) -> std::io::Result<()> {
        if self.hold.is_some() {
            return Ok(());
        }
        // A script that starts Node as another program would be held in its place.
        if self.child.id().map(i64::from) != Some(pid) {
            return Err(std::io::Error::other(
                "it runs in another program than the one that was started",
            ));
        }
        self.hold = Some(Hold::on(&self.child)?);
        self.queue(r#"{"type":"start"}"#);
        // `next` goes on once it is written. The deadline stays until then.
        self.start = Start::Sending;
        Ok(())
    }

    /// The only way to the worker's input, so no line ever ends up inside another.
    fn queue(&mut self, line: &str) {
        self.unsent.extend(line.bytes().chain(*b"\n"));
    }

    /// Ends whatever still runs: the worker, and all that it started.
    async fn clear_away(mut self, grace: Duration) {
        if let Some(hold) = &self.hold {
            hold.ask(&self.child);
            drop(timeout(grace, self.child.wait()).await);
        }
        // This does nothing when it has ended. And quitting must not wait forever for one that even this can't end.
        drop(timeout(SURELY_GONE, self.child.kill()).await);
        // It may have started something in its last moment.
        let end = Instant::now() + LAST_WORDS;
        while let Ok(Ok(Some(line))) = timeout_at(end, self.output.next_segment()).await {
            if let Ok(Message::Group { pid, state }) = serde_json::from_slice(&line) {
                self.keep_group(pid, state);
            }
        }
        if let Some(hold) = self.hold {
            hold.end(grace).await;
        }
    }
}

/// Takes what it has written out of `unsent`. So whoever drops this partway can go on later where it was.
async fn send(input: &mut ChildStdin, unsent: &mut VecDeque<u8>) -> std::io::Result<()> {
    input.write_all_buf(unsent).await?;
    input.flush().await
}

/// Never without a time.
async fn until(deadline: Option<Instant>) {
    match deadline {
        Some(at) => sleep_until(at).await,
        None => std::future::pending().await,
    }
}

/// Also when whoever could tell is gone.
async fn until_told(told: &mut watch::Receiver<Wish>, wish: Wish) {
    drop(told.wait_for(|&told| told >= wish).await);
}

/// Passes on what the worker logs, and keeps it in a file, because nobody sees what an app prints.
async fn write_down(errors: ChildStderr, path: PathBuf) {
    let mut file = open(&path).await;
    let mut lines = BufReader::new(errors).split(b'\n');
    while let Ok(Some(mut line)) = lines.next_segment().await {
        tracing::info!(target: "worker", "{}", String::from_utf8_lossy(&line).trim_end());
        line.push(b'\n');
        if let Some(file) = &mut file {
            drop(file.write_all(&line).await);
            drop(file.flush().await);
        }
    }
}

async fn open(path: &Path) -> Option<tokio::fs::File> {
    let mut options = tokio::fs::OpenOptions::new();
    let opened = options.append(true).create(true).open(path).await;
    opened
        .inspect_err(|error| tracing::warn!("The worker's log can't be written: {error}"))
        .ok()
}
