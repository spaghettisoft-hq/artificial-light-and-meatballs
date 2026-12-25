//! Runs the worker, holds on to everything it starts, and starts it again when it breaks.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Deserialize;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Split};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::watch;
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
    mut told: watch::Receiver<Wish>,
) -> Ended {
    let mut crashes = Crashes::default();
    loop {
        // The app may have begun to quit before this got its turn.
        if *told.borrow() != Wish::Run {
            return Ended::Told;
        }
        let worked = match run(program, limits, &mut told).await {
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
    Hello { pid: i64 },
    Group { pid: i64, state: GroupState },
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
async fn run(program: &Program, limits: &Limits, told: &mut watch::Receiver<Wish>) -> End {
    let mut running = match Running::start(program, limits) {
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

struct Running {
    child: Child,
    /// Open for as long as the worker runs. To the worker, a closed one means that the app has gone.
    input: ChildStdin,
    output: Split<BufReader<ChildStdout>>,
    /// Nothing before it has said hello.
    hold: Option<Hold>,
    /// When it was told to start.
    started: Option<Instant>,
    is_stopping: bool,
    /// Its output has ended, so there is nothing more to listen to.
    is_silent: bool,
    /// When it has to have said hello, or to have finished. Nothing in between.
    deadline: Option<Instant>,
}

/// What `Running` waits for.
enum News {
    Said(Vec<u8>),
    /// The app wants the worker to finish.
    Told,
    /// It has ended or has to be ended, and why.
    Over(String),
}

impl Running {
    fn start(program: &Program, limits: &Limits) -> std::io::Result<Self> {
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
            output: BufReader::new(output).split(b'\n'),
            hold: None,
            started: None,
            is_stopping: false,
            is_silent: false,
            deadline: Some(Instant::now() + limits.hello),
        })
    }

    /// Listens until it has ended, or has to be ended.
    async fn follow(&mut self, limits: &Limits, told: &mut watch::Receiver<Wish>) -> End {
        let why = loop {
            let goes_on = match self.next(told).await {
                News::Said(line) => self.hear(&line).await,
                News::Told => self.finish(limits.drain).await,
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
            End::Crashed(self.started.map_or(Duration::ZERO, |at| at.elapsed()))
        }
    }

    async fn next(&mut self, told: &mut watch::Receiver<Wish>) -> News {
        loop {
            tokio::select! {
                line = self.output.next_segment(), if !self.is_silent => match line {
                    Ok(Some(line)) => return News::Said(line),
                    _ => self.is_silent = true,
                },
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
    async fn finish(&mut self, drain: Duration) -> Result<(), String> {
        self.is_stopping = true;
        if self.started.is_none() {
            return Err("it had not started, so there is nothing to finish".to_owned());
        }
        self.deadline = Some(Instant::now() + drain);
        // When it can't hear this, it is about to end anyway.
        drop(self.say(b"{\"type\":\"stop\"}\n").await);
        Ok(())
    }

    /// The error says why it has to be ended at once.
    async fn hear(&mut self, line: &[u8]) -> Result<(), String> {
        match serde_json::from_slice(line) {
            Ok(Message::Hello { pid }) => {
                let welcomed = self.welcome(pid).await;
                return welcomed.map_err(|error| error.to_string());
            }
            Ok(Message::Group { pid, state }) => self.keep_group(pid, state),
            Err(_) => tracing::warn!("The worker said something the app doesn't know."),
        }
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
    async fn welcome(&mut self, pid: i64) -> std::io::Result<()> {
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
        self.say(b"{\"type\":\"start\"}\n").await?;
        self.started = Some(Instant::now());
        self.deadline = None;
        Ok(())
    }

    async fn say(&mut self, line: &[u8]) -> std::io::Result<()> {
        self.input.write_all(line).await?;
        self.input.flush().await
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
