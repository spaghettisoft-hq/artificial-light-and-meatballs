//! The server's log on the disk, one JSON object on each line, for whoever sends their diagnostics.
//!
//! A line says when and where something happened and what kind of thing it was, in words and names that are all in
//! the code. What an error said, whom a job was about and where a file is are only on the standard output. So nothing
//! private gets into the file, and [`Line::read`] takes nothing else out of it either.

use std::collections::BTreeMap;
use std::error::Error;
use std::fmt;
use std::fs::{self, File};
use std::io::{self, ErrorKind, Read as _, Seek as _, SeekFrom, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use alm_core::job::JobType;
use serde::Serialize;
use serde_json::{Map, Value, json};
use time::format_description::well_known::Rfc3339;
use time::{Date, Duration, Month, OffsetDateTime, UtcOffset};
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::Layer;
use tracing_subscriber::layer::Context;
use uuid::Uuid;

use super::redact::Counts;
use crate::clock::Clock;
use crate::error::ApiError;
use crate::{integrity, recovery};

/// Its folder in the data folder.
pub(super) const FOLDER: &str = "logs";
/// A file that is as large as this is followed by another one, also on the same day.
const LARGEST: u64 = 512 * 1024;
/// So many files stay, and none for longer than so many days.
const FILES: usize = 8;
const DAYS: i64 = 7;
/// The most that is read of one file, from its end. ALM's own never have that much.
const MOST_READ: u64 = 4 * 1024 * 1024;

/// Every sentence that a log may say. Anything else stays out of the file, and a test looks for what is missing here.
/// The place in the code is on the line in any case.
const SENTENCES: &[&str] = &[
    "a call cost more than the most it should have",
    "a job can't go out",
    "a job failed",
    "a job started",
    "a job succeeded",
    "a job waits",
    "a provider charged more than it quoted, so ALM sends it nothing",
    "a request failed",
    "a backup isn't whole",
    "an agent's request failed",
    "an event stream stopped",
    "ALM came back from a backup, and money is frozen",
    "ALM made a backup",
    "could not check on jobs and approvals",
    "could not leave a note about the damage",
    "could not make a backup",
    "could not tidy up the database",
    "some requests were cut off",
    "Something that the worker started can't be stopped.",
    "The worker said something the app doesn't know.",
    "the database can't be used, so ALM comes back from a backup",
    "the database is damaged, so ALM writes nothing more until it is restarted",
    "the diagnostics could not be saved",
    "the server did not start",
    "the server ended",
    "the studio is closed",
    "the studio is open",
    "the studio is still in use, so its folder stays locked until it isn't",
    "the studio may stay locked for a moment",
    "the studio's folder can't be used",
    "the worker asked for a key and gets none",
    "this system has no keychain that works",
];

/// Every module of ALM that logs, and the file it is in. A name that isn't here stays out of the file, whatever it looks
/// like, and a test looks for what is missing.
const PLACES: &[(&str, &str)] = &[
    ("alm::studio", "apps/desktop/src-tauri/src/studio.rs"),
    ("alm::worker", "apps/desktop/src-tauri/src/worker.rs"),
    (
        "alm::worker::supervisor",
        "apps/desktop/src-tauri/src/worker/supervisor.rs",
    ),
    (
        "alm::worker::unix",
        "apps/desktop/src-tauri/src/worker/unix.rs",
    ),
    ("alm_api", "apps/api/src/lib.rs"),
    ("alm_api", "apps/api/src/main.rs"),
    ("alm_api::backup", "apps/api/src/backup.rs"),
    ("alm_api::db", "apps/api/src/db.rs"),
    ("alm_api::error", "apps/api/src/error.rs"),
    ("alm_api::events", "apps/api/src/events.rs"),
    ("alm_api::jobs", "apps/api/src/jobs.rs"),
    ("alm_api::mcp::desk", "apps/api/src/mcp/desk.rs"),
    ("alm_api::metered", "apps/api/src/metered.rs"),
    ("alm_api::recovery", "apps/api/src/recovery.rs"),
    ("alm_api::secrets", "apps/api/src/secrets.rs"),
    ("alm_api::server", "apps/api/src/server.rs"),
    ("alm_api::spending", "apps/api/src/spending.rs"),
];

/// Every kind of error that [`class`] knows.
const CLASSES: &[&str] = &[
    "databaseBusy",
    "databaseClosed",
    "databaseDamaged",
    "databaseFull",
    "databaseOther",
    "databaseRefused",
    "diskFull",
    "fileDenied",
    "fileMissing",
    "fileOther",
    "folderTaken",
    "noBackup",
    "other",
    "timedOut",
];

/// What kind of error this is, for the log. It looks at what went wrong, and why, and why that. None of the words that
/// an error has are in it, because those may name a file or repeat what somebody wrote.
pub fn class(error: &(dyn Error + 'static)) -> &'static str {
    std::iter::successors(Some(error), |&error| error.source())
        .find_map(class_of_one)
        .unwrap_or("other")
}

fn class_of_one(error: &(dyn Error + 'static)) -> Option<&'static str> {
    if error.is::<recovery::NoWayBack>() {
        return Some("noBackup");
    }
    if error.is::<recovery::Taken>() {
        return Some("folderTaken");
    }
    if let Some(ApiError::File(error)) = error.downcast_ref() {
        return Some(class_of_file(error));
    }
    if let Some(error) = error.downcast_ref::<sqlx::Error>() {
        if integrity::is_damage(error) {
            return Some("databaseDamaged");
        }
        return Some(match (integrity::code(error), error) {
            (Some(5 | 6), _) => "databaseBusy",
            // Forbidden, read-only, a failed read or write, and a file that can't be opened.
            (Some(3 | 8 | 10 | 14), _) => "databaseClosed",
            (Some(13), _) => "databaseFull",
            // It broke a rule of a table.
            (Some(19), _) => "databaseRefused",
            (None, sqlx::Error::PoolTimedOut) => "timedOut",
            (None, sqlx::Error::Io(error)) => class_of_file(error),
            _ => "databaseOther",
        });
    }
    error.downcast_ref::<io::Error>().map(class_of_file)
}

fn class_of_file(error: &io::Error) -> &'static str {
    const KINDS: [(ErrorKind, &str); 5] = [
        (ErrorKind::StorageFull, "diskFull"),
        (ErrorKind::PermissionDenied, "fileDenied"),
        (ErrorKind::ReadOnlyFilesystem, "fileDenied"),
        (ErrorKind::NotFound, "fileMissing"),
        (ErrorKind::TimedOut, "timedOut"),
    ];
    let known = KINDS.iter().find(|(kind, _)| *kind == error.kind());
    known.map_or("fileOther", |(_, class)| class)
}

/// One line. Whatever has words in it has them from a list in the code, and the rest is a number, a time or a place in
/// the code. So there is nowhere for anything private to be.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Line {
    #[serde(with = "time::serde::rfc3339")]
    time: OffsetDateTime,
    level: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'static str>,
    /// The job's own id. Diagnostics say `job-1` in its place.
    #[serde(skip_serializing_if = "Option::is_none")]
    job: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    job_type: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attempt: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_class: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<&'static str>,
    /// The file in this repository and the line in it.
    #[serde(skip_serializing_if = "Option::is_none")]
    file: Option<String>,
}

impl Line {
    /// Takes only what may be there, and counts what else there was. `None` when it isn't a line of the log at all.
    fn read(said: &Map<String, Value>, left_out: &mut Counts) -> Option<Self> {
        let text = |field: &str| said.get(field).and_then(Value::as_str);
        let number = |field: &str| said.get(field).and_then(Value::as_u64);
        let one_of = |field: &str, known: &[&'static str]| {
            let text = text(field)?;
            known.iter().copied().find(|each| *each == text)
        };
        let types: Vec<&'static str> = JobType::ALL.iter().map(|each| each.name()).collect();
        let line = Self {
            time: OffsetDateTime::parse(text("time")?, &Rfc3339).ok()?,
            level: one_of("level", &["error", "warn", "info"])?,
            message: one_of("message", SENTENCES),
            job: text("job").and_then(|id| Uuid::parse_str(id).ok()),
            job_type: one_of("jobType", &types),
            attempt: number("attempt"),
            duration_ms: number("durationMs"),
            error_class: one_of("errorClass", CLASSES),
            target: text("target").and_then(module),
            file: text("file").and_then(place_in_code),
        };
        let kept = serde_json::to_value(&line).ok()?;
        let dropped = said.keys().filter(|field| kept.get(field).is_none());
        let dropped = u64::try_from(dropped.count()).unwrap_or(u64::MAX);
        *left_out.entry(LOG_FIELD).or_default() += dropped;
        Some(line)
    }
}

pub(super) const LOG_FIELD: &str = "logField";
pub(super) const LOG_LINE: &str = "logLine";
pub(super) const JOB_ID: &str = "jobId";

/// Whether ALM's own code said it, and not a library. Only [`module`] says what its name may be in the file.
fn is_ours(target: &str) -> bool {
    let name = target.split("::").next();
    matches!(name, Some("alm" | "alm_api" | "alm_core" | "alm_protocol"))
}

/// The module by this name, out of the list.
fn module(target: &str) -> Option<&'static str> {
    let mut known = PLACES.iter().map(|(module, _)| *module);
    known.find(|module| *module == target)
}

/// Where in the repository a place in the code is, with the file out of the list. The compiler may have written it down
/// with the folder that ALM was built in ahead of it.
fn place_in_code(place: &str) -> Option<String> {
    let place = place.replace('\\', "/");
    let (path, line) = place.rsplit_once(':')?;
    let line: u32 = line.parse().ok()?;
    let is_it = |file: &str| {
        let ahead = path.strip_suffix(file);
        // The desktop app is built in its own folder.
        ahead.is_some_and(|ahead| ahead.is_empty() || ahead.ends_with('/'))
            || path.starts_with("src/")
                && file.strip_prefix("apps/desktop/src-tauri/") == Some(path)
    };
    let (_, file) = PLACES.iter().find(|(_, file)| is_it(file))?;
    Some(format!("{file}:{line}"))
}

// -------------------------------------------------------------------------------------------------
// Writing
// -------------------------------------------------------------------------------------------------

/// The log of this program, once it has a data folder. A program has one studio.
static BOOK: Mutex<Option<Book>> = Mutex::new(None);

/// From now on what happens is written down in this data folder. Until then it is only on the standard output.
pub(crate) fn keep_in(data_dir: &Path) {
    let folder = data_dir.join(FOLDER);
    let mut book = BOOK.lock().unwrap_or_else(PoisonError::into_inner);
    *book = Some(Book { folder, open: None });
}

/// Writes what ALM's own code logs into the book.
#[derive(Debug)]
pub(crate) struct Journal(&'static Mutex<Option<Book>>);

pub(crate) const fn journal() -> Journal {
    Journal(&BOOK)
}

impl<S: Subscriber> Layer<S> for Journal {
    fn on_event(&self, event: &Event<'_>, _: Context<'_, S>) {
        let about = event.metadata();
        let level = match *about.level() {
            Level::ERROR => "error",
            Level::WARN => "warn",
            Level::INFO => "info",
            _ => return,
        };
        if !is_ours(about.target()) {
            return;
        }
        let now = Clock::default().now();
        let mut said = Said(Map::new());
        event.record(&mut said);
        let Said(mut said) = said;
        let place = about.file().zip(about.line());
        said.insert("time".to_owned(), json!(now.format(&Rfc3339).ok()));
        said.insert("level".to_owned(), json!(level));
        said.insert("target".to_owned(), json!(about.target()));
        let place = place.map(|(file, line)| format!("{file}:{line}"));
        said.insert("file".to_owned(), json!(place));
        let line = Line::read(&said, &mut Counts::new());
        let Some(Ok(text)) = line.map(|line| serde_json::to_string(&line)) else {
            return;
        };
        let mut book = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(book) = book.as_mut() {
            // Nobody can be told here. The same is on the standard output.
            drop(book.write(now, &format!("{text}\n")));
        }
    }
}

/// What an event says, by the names that a line has.
struct Said(Map<String, Value>);

impl Said {
    fn put(&mut self, field: &Field, value: Value) {
        let name = match field.name() {
            "job_type" => "jobType",
            "duration_ms" => "durationMs",
            "error_class" => "errorClass",
            name => name,
        };
        self.0.insert(name.to_owned(), value);
    }
}

impl Visit for Said {
    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        self.put(field, json!(format!("{value:?}")));
    }
    fn record_str(&mut self, field: &Field, value: &str) {
        self.put(field, json!(value));
    }
    fn record_u64(&mut self, field: &Field, value: u64) {
        self.put(field, json!(value));
    }
}

#[derive(Debug)]
struct Book {
    folder: PathBuf,
    open: Option<Open>,
}

#[derive(Debug)]
struct Open {
    day: Date,
    file: File,
    size: u64,
}

impl Book {
    fn write(&mut self, now: OffsetDateTime, line: &str) -> io::Result<()> {
        let length = u64::try_from(line.len()).map_err(io::Error::other)?;
        let day = now.date();
        let has_room = |size: u64| size.saturating_add(length) <= LARGEST;
        let is_open = self
            .open
            .as_ref()
            .is_some_and(|open| open.day == day && has_room(open.size));
        if !is_open {
            self.open = None;
            self.open = Some(self.turn(day, has_room)?);
        }
        if let Some(open) = &mut self.open {
            open.file.write_all(line.as_bytes())?;
            open.size += length;
        }
        Ok(())
    }

    /// Goes on in the last file of today, or begins the next one, and lets go of the oldest.
    fn turn(&self, day: Date, has_room: impl Fn(u64) -> bool) -> io::Result<Open> {
        // Not the folder around it. Once that is gone, so is the studio.
        match fs::create_dir(&self.folder) {
            Err(error) if error.kind() != ErrorKind::AlreadyExists => return Err(error),
            _ => {}
        }
        let mut pages = pages(&self.folder);
        let last = pages.last().filter(|page| page.day == day);
        let number = match last {
            Some(last) if has_room(fs::metadata(last.path(&self.folder))?.len()) => last.number,
            Some(last) => last.number.saturating_add(1),
            None => 1,
        };
        let page = Page { day, number };
        let mut options = File::options();
        options.create(true).append(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let file = options.open(page.path(&self.folder))?;
        let size = file.metadata()?.len();

        pages.retain(|old| *old != page);
        let spare = (pages.len() + 1).saturating_sub(FILES);
        for (index, old) in pages.iter().enumerate() {
            if index < spare || old.is_older_than(day) {
                // One that somebody has open on Windows goes the next time.
                drop(fs::remove_file(old.path(&self.folder)));
            }
        }
        Ok(Open { day, file, size })
    }
}

/// A file of the log, by the day and the number in its name. So they sort by age.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Page {
    day: Date,
    number: u32,
}

impl Page {
    pub(super) fn name(self) -> String {
        let (year, month, day) = self.day.to_calendar_date();
        let month = u8::from(month);
        format!("api-{year:04}{month:02}{day:02}.{}.jsonl", self.number)
    }

    /// Only a name that ALM would give one.
    fn of(name: &str) -> Option<Self> {
        let name = name.strip_prefix("api-")?.strip_suffix(".jsonl")?;
        let (day, number) = name.split_once('.')?;
        let part = |from: usize, to: usize| day.get(from..to)?.parse::<u16>().ok();
        let month = Month::try_from(u8::try_from(part(4, 6)?).ok()?).ok()?;
        let at =
            Date::from_calendar_date(part(0, 4)?.into(), month, u8::try_from(part(6, 8)?).ok()?);
        let page = Self {
            day: at.ok()?,
            number: number.parse().ok()?,
        };
        (day.len() == 8).then_some(page)
    }

    fn path(self, folder: &Path) -> PathBuf {
        folder.join(self.name())
    }

    fn is_older_than(self, today: Date) -> bool {
        self.day <= today.saturating_sub(Duration::days(DAYS))
    }
}

/// The files of the log, the oldest first.
fn pages(folder: &Path) -> Vec<Page> {
    let entries = fs::read_dir(folder).into_iter().flatten().flatten();
    let mut pages: Vec<Page> = entries
        .filter_map(|entry| Page::of(entry.file_name().to_str()?))
        .collect();
    pages.sort_unstable();
    pages
}

// -------------------------------------------------------------------------------------------------
// Reading
// -------------------------------------------------------------------------------------------------

/// The log of the last days, the oldest file first, with no more than so many bytes in all. The newest lines are the
/// ones that stay. Jobs are called `job-1` and so on, and each has the same name everywhere.
pub(super) fn read(
    data_dir: &Path,
    now: OffsetDateTime,
    most: usize,
    left_out: &mut Counts,
) -> Vec<(Page, Vec<Value>)> {
    let folder = data_dir.join(FOLDER);
    let today = now.to_offset(UtcOffset::UTC).date();
    let mut room = most;
    let mut all = Vec::new();
    for page in pages(&folder).into_iter().rev() {
        if page.is_older_than(today) || room == 0 {
            continue;
        }
        // One that can't be read is as good as none.
        let text = end_of(&page.path(&folder)).unwrap_or_default();
        let mut lines = lines_in(&text, &mut room, left_out);
        lines.reverse();
        all.push((page, lines));
    }
    all.reverse();
    let mut names = BTreeMap::new();
    let mut shown = |line: Line| {
        let mut said = serde_json::to_value(&line).unwrap_or_default();
        if let (Some(job), Some(said)) = (line.job, said.as_object_mut()) {
            let next = names.len() + 1;
            let number = *names.entry(job).or_insert(next);
            said.insert("job".to_owned(), json!(format!("job-{number}")));
            *left_out.entry(JOB_ID).or_default() += 1;
        }
        said
    };
    all.into_iter()
        .map(|(page, lines)| (page, lines.into_iter().map(&mut shown).collect()))
        .collect()
}

/// The lines of one file for as long as there is room, the newest first.
fn lines_in(text: &str, room: &mut usize, left_out: &mut Counts) -> Vec<Line> {
    let mut lines = Vec::new();
    for text in text.lines().rev().filter(|line| !line.is_empty()) {
        let said = serde_json::from_str::<Value>(text).ok();
        let said = said.as_ref().and_then(Value::as_object);
        let Some(line) = said.and_then(|said| Line::read(said, left_out)) else {
            *left_out.entry(LOG_LINE).or_default() += 1;
            continue;
        };
        // A job's own id is longer than what takes its place, so this is the most that it can be.
        let length = serde_json::to_string(&line).map_or(0, |line| line.len() + 1);
        let Some(left) = room.checked_sub(length) else {
            *room = 0;
            break;
        };
        *room = left;
        lines.push(line);
    }
    lines
}

fn end_of(file: &Path) -> io::Result<String> {
    let mut file = File::open(file)?;
    let size = file.metadata()?.len();
    file.seek(SeekFrom::Start(size.saturating_sub(MOST_READ)))?;
    let mut bytes = Vec::new();
    file.take(MOST_READ).read_to_end(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use regex::Regex;
    use tracing_subscriber::layer::SubscriberExt as _;

    use super::*;

    const NOW: OffsetDateTime = OffsetDateTime::UNIX_EPOCH.saturating_add(Duration::days(20_811));

    fn files(folder: &Path, into: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                files(&path, into);
            } else if path.extension().is_some_and(|kind| kind == "rs") {
                into.push(path);
            }
        }
    }

    /// A sentence with something of the moment in it, or one that isn't on the list, would be missing from every log.
    #[test]
    fn every_sentence_that_the_server_logs_is_on_the_list() {
        // The desktop app has a server and logs what becomes of it.
        let studio = "../desktop/src-tauri/src/studio.rs";
        let mut all = vec![Path::new(env!("CARGO_MANIFEST_DIR")).join(studio)];
        files(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut all);
        let call = Regex::new(r"(?s)tracing::(?:error|warn|info)!\((.*?)\);?\n").unwrap();
        let text = Regex::new(r#""((?:[^"\\]|\\.)*)""#).unwrap();
        let log_job = Regex::new(r#"log_job\([^"\n]*"([^"]*)""#).unwrap();
        let (mut found, mut calls) = (Vec::new(), 0);
        for file in all {
            // What starts and ends a program is for a person at a terminal, or it is a command that has no studio.
            if ["main.rs", "import.rs", "journal.rs"]
                .iter()
                .any(|name| file.ends_with(name))
            {
                continue;
            }
            let code = fs::read_to_string(&file).unwrap();
            for hit in call.captures_iter(&code) {
                calls += 1;
                let said = text.captures_iter(&hit[1]).last();
                let said = said.unwrap_or_else(|| panic!("{}: {}", file.display(), &hit[1]));
                found.push(said[1].to_owned());
            }
            found.extend(log_job.captures_iter(&code).map(|hit| hit[1].to_owned()));
        }
        assert!(calls > 15, "{calls}");
        // The jobs' own, which come with the calls of `log_job`.
        found.retain(|said| said != "{happened}");
        for said in &found {
            assert!(
                SENTENCES.contains(&said.as_str()),
                "not on the list: {said}"
            );
        }
        assert!(found.iter().any(|said| said == "a job started"));
    }

    /// A place that isn't on the list would be missing from every line, and one that is gone has no reason to be there.
    #[test]
    fn every_place_that_logs_is_on_the_list() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let call = Regex::new("tracing::(?:error|warn|info)!").unwrap();
        let mut found = Vec::new();
        for (name, folder) in [
            ("alm", "apps/desktop/src-tauri/src"),
            ("alm_api", "apps/api/src"),
            ("alm_core", "crates/core/src"),
            ("alm_protocol", "crates/protocol/src"),
        ] {
            let folder = root.join(folder);
            let mut all = Vec::new();
            files(&folder, &mut all);
            // This one logs only in its tests.
            all.retain(|file| {
                call.is_match(&fs::read_to_string(file).unwrap())
                    && !file.ends_with("diagnostics/journal.rs")
            });
            for file in all {
                let inside = file.strip_prefix(&folder).unwrap().with_extension("");
                let parts = inside.iter().map(|part| part.to_str().unwrap());
                let parts = parts.filter(|part| !["lib", "main"].contains(part));
                let module: Vec<&str> = [name].into_iter().chain(parts).collect();
                let file = file.strip_prefix(&root).unwrap().to_str().unwrap();
                found.push((module.join("::"), file.replace('\\', "/")));
            }
        }
        found.sort();
        let known = PLACES.iter();
        let known: Vec<_> = known
            .map(|(module, file)| ((*module).to_owned(), (*file).to_owned()))
            .collect();
        assert_eq!(known, found);
    }

    /// Letters that could be a module's are no reason to believe that they are one.
    #[test]
    fn a_word_that_only_looks_like_a_place_is_left_out() {
        let line = |target: &str, file: &str| {
            let said = json!({ "time": "2026-12-24T00:00:00Z", "level": "info", "message": "ALM made a backup",
                "target": target, "file": file });
            let mut left_out = Counts::new();
            let line = Line::read(said.as_object().unwrap(), &mut left_out).unwrap();
            (serde_json::to_value(&line).unwrap(), left_out[LOG_FIELD])
        };
        for target in [
            "alm_api::secret_scene",
            "alm_api::jobs::secret_scene",
            "alm_api::secret_scene::jobs",
            "alm_core::secret_scene",
            "alm::secret_scene",
            "secret_scene",
        ] {
            let (line, left_out) = line(target, "apps/api/src/secret_scene.rs:7");
            assert_eq!(left_out, 2, "{line}");
            assert_eq!(
                line,
                json!({ "time": "2026-12-24T00:00:00Z", "level": "info", "message": "ALM made a backup" })
            );
        }
        let (line, left_out) = line("alm_api::jobs", "apps/api/src/jobs.rs:7");
        assert_eq!(left_out, 0);
        assert_eq!(line["target"], "alm_api::jobs");
        assert_eq!(line["file"], "apps/api/src/jobs.rs:7");
    }

    /// What the file says after all of this was logged.
    fn logged(folder: &Path, events: impl FnOnce()) -> Vec<Value> {
        let book = Book {
            folder: folder.to_owned(),
            open: None,
        };
        let book = Box::leak(Box::new(Mutex::new(Some(book))));
        let log = tracing_subscriber::registry().with(Journal(book));
        tracing::subscriber::with_default(log, events);
        let pages = pages(folder);
        assert_eq!(pages.len(), 1);
        let text = fs::read_to_string(pages[0].path(folder)).unwrap();
        let lines = text.lines().map(serde_json::from_str);
        lines.collect::<Result<_, _>>().unwrap()
    }

    #[test]
    fn only_words_and_places_from_the_code_get_into_the_file() {
        let folder = tempfile::tempdir().unwrap();
        let logs = folder.path().join(FOLDER);
        let job = Uuid::now_v7();
        let error = io::Error::new(ErrorKind::PermissionDenied, "/Users/you/The Window");
        let class = class(&error);
        let mut lines = logged(&logs, || {
            // Nothing but this test logs from here, so there is no place on the lines.
            tracing::error!(target: "alm_api::backup", %error, error_class = class, "could not make a backup");
            log_a_job(job);
            log_what_nobody_may();
            tracing::debug!("ALM made a backup");
        });
        for line in &mut lines {
            let line = line.as_object_mut().unwrap();
            assert!(line.remove("time").is_some());
        }
        let failed = json!({ "level": "error", "message": "could not make a backup", "errorClass": "fileDenied",
            "target": "alm_api::backup" });
        let started = json!({ "level": "info", "message": "a job started", "job": job, "jobType": "draw", "attempt": 2 });
        assert_eq!(lines, [failed, started, json!({ "level": "info" })]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let file = pages(&logs)[0].path(&logs);
            let mode = fs::metadata(file).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    fn log_a_job(job: Uuid) {
        let title = "Gail";
        tracing::info!(job = %job, job_type = "draw", attempt = 2_u32, title, "a job started");
    }

    /// Only that there was something, and where, gets into the file of the first.
    fn log_what_nobody_may() {
        let gail = "Gail";
        tracing::info!(
            job = gail,
            job_type = gail,
            error_class = gail,
            "{gail} said this"
        );
        tracing::warn!(target: "sqlx::query", "select 'Gail'");
    }

    #[test]
    fn the_log_never_grows_past_its_room_or_its_days() {
        let folder = tempfile::tempdir().unwrap();
        let logs = folder.path().join(FOLDER);
        fs::create_dir(&logs).unwrap();
        fs::write(logs.join("api-notes.jsonl"), "mine").unwrap();
        let open = || Book {
            folder: logs.clone(),
            open: None,
        };
        let line = format!("{}\n", "x".repeat(200_000));
        for day in 0..10 {
            let mut book = open();
            book.write(NOW + Duration::days(day), "one\n").unwrap();
        }
        let days: Vec<i64> = pages(&logs)
            .iter()
            .map(|page| (page.day - NOW.date()).whole_days())
            .collect();
        assert_eq!(days, [3, 4, 5, 6, 7, 8, 9]);
        // A start on the same day goes on in the same file, until it is full.
        let now = NOW + Duration::days(9);
        for _ in 0..30 {
            open().write(now, &line).unwrap();
        }
        let pages = pages(&logs);
        assert_eq!(pages.len(), FILES);
        assert_eq!(pages.last().unwrap().number, 15);
        for page in pages {
            assert!(fs::metadata(page.path(&logs)).unwrap().len() <= LARGEST);
        }
        assert!(logs.join("api-notes.jsonl").exists(), "it isn't ALM's");
        // Nobody makes the folder again of a studio that is gone.
        drop(fs::remove_dir_all(folder.path()));
        assert!(open().write(now, "one\n").is_err());
        assert!(!folder.path().exists());
    }

    /// A reason that isn't on the list would be missing from every file.
    #[test]
    fn an_error_is_only_its_kind() {
        let file = |kind| io::Error::new(kind, "/Users/you/The Window");
        let cases: [(Box<dyn Error>, &str); 7] = [
            (Box::new(recovery::Taken), "folderTaken"),
            (
                Box::new(ApiError::File(file(ErrorKind::StorageFull))),
                "diskFull",
            ),
            (
                Box::new(sqlx::Error::Io(file(ErrorKind::NotFound))),
                "fileMissing",
            ),
            (Box::new(ApiError::Damaged), "other"),
            (Box::new(sqlx::Error::PoolTimedOut), "timedOut"),
            (Box::new(sqlx::Error::RowNotFound), "databaseOther"),
            ("The Window".into(), "other"),
        ];
        for (error, kind) in cases {
            assert_eq!(class(&*error), kind, "{error}");
            assert!(CLASSES.contains(&kind));
        }
    }

    #[test]
    fn a_place_in_the_code_has_no_folder_of_the_one_who_built_it() {
        for (place, shown) in [
            (
                "apps/api/src/mcp/desk.rs:7",
                Some("apps/api/src/mcp/desk.rs:7"),
            ),
            (
                "/Users/you/alm/apps/api/src/db.rs:9",
                Some("apps/api/src/db.rs:9"),
            ),
            (
                r"D:\a\alm\apps\api\src\db.rs:9",
                Some("apps/api/src/db.rs:9"),
            ),
            (
                "src/studio.rs:3",
                Some("apps/desktop/src-tauri/src/studio.rs:3"),
            ),
            ("/Users/you/.cargo/registry/src/x/lib.rs:3", None),
            ("apps/api/src/The Window.rs:3", None),
            ("apps/api/src/secret_scene.rs:3", None),
            ("apps/api/src/secret_scene/db.rs:3", None),
            ("apps/api/src/x_db.rs:3", None),
            ("secret_scene_apps/api/src/db.rs:3", None),
            ("src/secret_scene.rs:3", None),
            ("src/db.rs:3", None),
            ("apps/api/src/../x.rs:3", None),
            ("apps/api/src/db.rs", None),
            ("apps/api/src/db.rs:x", None),
        ] {
            assert_eq!(place_in_code(place).as_deref(), shown, "{place}");
        }
    }

    #[test]
    fn the_newest_lines_stay_and_a_job_has_one_name_everywhere() {
        let folder = tempfile::tempdir().unwrap();
        let logs = folder.path().join(FOLDER);
        let (one, other) = (Uuid::now_v7(), Uuid::now_v7());
        let line = |day: i64, job: Uuid| {
            let at = (NOW + Duration::days(day)).format(&Rfc3339).unwrap();
            let line = json!({ "time": at, "level": "info", "message": "a job started", "job": job, "said": "x" });
            format!("{line}\n")
        };
        for (day, job) in [(-8, one), (-1, other), (0, one), (0, other)] {
            let mut book = Book {
                folder: logs.clone(),
                open: None,
            };
            book.write(NOW + Duration::days(day), &line(day, job))
                .unwrap();
        }
        fs::write(logs.join("api-20261224.99.jsonl"), "half a li").unwrap();
        let jobs = |most: usize| {
            let mut left_out = Counts::new();
            let all = read(folder.path(), NOW, most, &mut left_out);
            let jobs = all.into_iter().flat_map(|(_, lines)| lines);
            let jobs: Vec<Value> = jobs.map(|line| line["job"].clone()).collect();
            (jobs, left_out)
        };
        let (all, left_out) = jobs(10_000);
        assert_eq!(all, ["job-1", "job-2", "job-1"]);
        assert_eq!(left_out.get(LOG_FIELD), Some(&3));
        assert_eq!(jobs(300).0, ["job-1", "job-2"]);
        assert!(jobs(10).0.is_empty());
    }
}
