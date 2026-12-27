//! Work for the worker, as clients see it. Leases are the API's business.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::audio::check_direction;
use crate::data::library::{Feeling, View, Voice, VoiceEngine};
use crate::data::spending::Paid;
use crate::newer::read_strictly;
use crate::providers::{self, Capability};
use crate::settings::{ProviderId, Settings};
use crate::{Fields, Refusal};

/// How many times a job may start before it counts as failed.
pub(crate) const MAX_ATTEMPTS: u32 = 3;

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub r#type: JobType,
    pub input: Fields,
    pub status: JobStatus,
    pub progress: Option<Progress>,
    pub result: Option<Fields>,
    pub error: Option<String>,
    /// How many times a worker has started it.
    pub attempt: u32,
    pub paid: Option<Paid>,
    /// Who was in each shot or line of a quote when it was asked for. Its prompts may be about
    /// them, whoever is there later.
    pub people: Option<BTreeMap<Uuid, BTreeSet<Uuid>>>,
    /// It waits until then, for something that is used up. `progress` says for what.
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub not_before: Option<OffsetDateTime>,
}

macro_rules! job_types {
    ($($(#[$about:meta])* $type:ident = $name:literal),* $(,)?) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        pub enum JobType { $($(#[$about])* #[serde(rename = $name)] $type),* }

        impl JobType {
            pub const ALL: &'static [Self] = &[$(Self::$type),*];

            pub const fn name(self) -> &'static str {
                match self { $(Self::$type => $name),* }
            }
        }
    };
}

job_types! {
    Derive = "derive",
    Voice = "voice",
    Pitch = "pitch",
    Write = "write",
    Crew = "crew",
    Notes = "notes",
    Panel = "panel",
    Quote = "quote",
    Draw = "draw",
    /// Draws a place of a film with nobody in it.
    Place = "place",
    /// Plans the shoot of a film, and takes an approved one to its first cut.
    Produce = "produce",
    /// Draws somebody new from the front, so that he can say who they are.
    Mockup = "mockup",
    /// Makes the whole sheet of somebody he approved.
    Develop = "develop",
    /// Drafts what a workspace or a campaign doesn't say yet.
    Kit = "kit",
    /// Draws three test pictures in the look of a workspace or a campaign.
    Proof = "proof",
    Generate = "generate",
    Render = "render",
    Export = "export",
    /// Finds a picture for a product at an address the director typed.
    Icon = "icon",
    /// Writes down one phrase of what the director is saying.
    Transcribe = "transcribe",
    /// Plays a shot in rough 3D, before anybody pays for it.
    Previs = "previs",
    /// Puts effects over a picture or a clip.
    PostFx = "postfx",
    /// Looks at pictures, and says what is wrong with them.
    Inspect = "inspect",
    /// Makes music, sounds and moving lips, and finds the beat in any music.
    Audio = "audio",
}

impl JobType {
    /// The types this release knows. After a rollback the database may hold others.
    pub fn names() -> Vec<&'static str> {
        Self::ALL.iter().map(|known| known.name()).collect()
    }

    /// The work of the ALM Engine. It is done on this machine for nothing, or not at all.
    pub const fn is_engine(self) -> bool {
        matches!(
            self,
            Self::Previs | Self::PostFx | Self::Inspect | Self::Audio
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum JobStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub fraction: Option<f64>,
    pub message: Option<String>,
}

/// What a worker says about a job it holds.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    Running(Option<Progress>),
    Succeeded(Option<Fields>),
    Failed(String),
    /// It can't be done yet. The message says why, and until when.
    Later(OffsetDateTime, String),
}

impl Outcome {
    pub const fn status(&self) -> JobStatus {
        match self {
            Self::Running(_) => JobStatus::Running,
            Self::Succeeded(_) => JobStatus::Succeeded,
            Self::Failed(_) => JobStatus::Failed,
            Self::Later(..) => JobStatus::Queued,
        }
    }
}

/// The most a voice says without a beat, in characters.
const LONGEST_SAMPLE: usize = 300;
const LONGEST_IN_PROJECT: usize = 2000;

/// A `voice` job without a beat is a sample to hear before picking a voice, or words a project's
/// film finds by what they say. Being on this machine makes nobody a voice, so whoever says it has to be able to.
pub fn check_voice(input: &Fields, in_project: bool) -> Result<(), Refusal> {
    let voice = input.get("voice").cloned().map(serde_json::from_value);
    if let Some(Ok(Voice {
        engine: VoiceEngine::Provider(who),
        ..
    })) = voice
        && !providers::has_capability(&who, Capability::Tts)
    {
        let who = providers::label_of(&who);
        let why = format!("{who} can't speak. Pick a voice from somebody who can.");
        return Err(Refusal::invalid(why));
    }
    check_direction(input)?;
    if input.contains_key("beatId") {
        return Ok(());
    }
    let most = if in_project {
        LONGEST_IN_PROJECT
    } else {
        LONGEST_SAMPLE
    };
    let text = input.get("text").and_then(serde_json::Value::as_str);
    let says_something = text.is_some_and(|text| !text.trim().is_empty());
    if says_something && text.is_some_and(|text| text.chars().count() <= most) {
        return Ok(());
    }
    let message = format!("A voice without a beat needs 1 to {most} characters of `text` here.");
    Err(Refusal::invalid(message))
}

/// How many scenes a `write` job adds to a film that is there. No other number is allowed.
pub const SCENES_ADDED: u64 = 2;

/// The input of a `write` job that goes on with a film, and leaves what is in it alone.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoreScenesInput {
    pub from: String,
    pub add: u64,
    /// Who the director chose, by the name that settings have for them. Nobody else hears of the film.
    pub writer: ProviderId,
    pub run: Option<Uuid>,
    pub settings: Option<Fields>,
}

impl MoreScenesInput {
    /// Whether a job goes on with the scenes that are there. Every other `write` makes a script of its own.
    pub fn is_for(r#type: JobType, input: &Fields) -> bool {
        r#type == JobType::Write && input.get("from").is_some_and(|from| from == "film")
    }

    /// Reads what somebody asks for.
    pub fn read(input: &Fields) -> Result<Self, Refusal> {
        let read = read_strictly::<Self>(&serde_json::Value::Object(input.clone()));
        let input = read.map_err(|error| {
            Refusal::invalid(format!(
                "Going on with a film needs `add` and `writer`: {error}."
            ))
        })?;
        if input.add != SCENES_ADDED {
            return Err(Refusal::invalid(format!(
                "The writers add exactly {SCENES_ADDED} scenes to a film, so `add` is {SCENES_ADDED}."
            )));
        }
        input.writer.check_writes()?;
        Ok(input)
    }

    /// Refuses a writer who isn't the one in the job's own settings. Somebody chose another one since the director
    /// was told who gets the film, and that one was never named to them.
    pub fn check_writer(&self) -> Result<(), Refusal> {
        let settings = self.settings.clone().map(serde_json::Value::Object);
        let editor = settings.map(|settings| Settings::read(&settings).editor);
        if editor.as_ref() == Some(&self.writer) {
            return Ok(());
        }
        let asked = providers::label_of(self.writer.id());
        Err(Refusal::new(
            "other_writer",
            format!(
                "{asked} isn't who writes in Settings any more, so nothing was sent to anybody. \
                 Choose who writes, and ask again."
            ),
        ))
    }
}

/// The input of an `icon` job: a kit, and the page to look for its picture on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IconInput {
    pub brand_id: Uuid,
    pub url: String,
}

impl IconInput {
    /// Reads what somebody asks for.
    pub fn read(input: &Fields) -> Result<Self, Refusal> {
        let read = read_strictly::<Self>(&serde_json::Value::Object(input.clone()));
        let input = read.map_err(|error| {
            Refusal::invalid(format!("An icon needs a `brandId` and a `url`: {error}."))
        })?;
        if !is_web_address(&input.url) {
            return Err(Refusal::invalid(
                "Type a whole web address, such as https://example.com.",
            ));
        }
        Ok(input)
    }
}

/// The input of a `mockup` job. The film it is for is the job's own project, also for somebody of the
/// studio.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockupInput {
    pub character_id: Uuid,
    /// How many to draw, 1 to 3. Without one it draws three.
    pub count: Option<u8>,
    /// The words for each, when somebody has thought of them already.
    pub versions: Option<Vec<Version>>,
    /// The picture he wants another one of.
    pub over: Option<Uuid>,
    /// What he said and drew about it, as the page writes it.
    pub note: Option<Fields>,
    /// The same in a sentence.
    pub change: Option<String>,
    /// Whose look it gets when there is no film.
    pub product_id: Option<Uuid>,
    pub run: Option<Uuid>,
    pub settings: Option<Fields>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Version {
    pub description: String,
    pub wardrobe: String,
}

/// The input of a `develop` job. It leaves alone every place that has a picture.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevelopInput {
    pub character_id: Uuid,
    pub look_id: Option<String>,
    /// Only this place, and again if it has pictures.
    pub only: Option<OnePlace>,
    pub run: Option<Uuid>,
    pub settings: Option<Fields>,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnePlace {
    pub place: View,
    pub feeling: Option<Feeling>,
    pub outfit_id: Option<String>,
    pub over: Option<Uuid>,
    pub note: Option<Fields>,
    /// How many to draw, 1 to 3, to choose from.
    pub count: Option<u8>,
    /// What should be different, in a sentence.
    pub change: Option<String>,
}

/// The input of a `kit` or a `proof` job.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitInput {
    /// The workspace: the first version of a product.
    pub product_id: Uuid,
    pub campaign_id: Option<Uuid>,
    /// What the director wrote about the brand elsewhere, for a `kit` to draft from. Without the space
    /// around it, and never empty.
    pub brief: Option<String>,
}

/// The longest brief, in letters. That is about ten pages.
const LONGEST_BRIEF: usize = 24_000;

impl KitInput {
    /// Reads what somebody asks for.
    pub fn read(input: &Fields) -> Result<Self, Refusal> {
        let mut input = read_strictly::<Self>(&serde_json::Value::Object(input.clone()))
            .map_err(|error| Refusal::invalid(format!("That needs a `productId`: {error}.")))?;
        let brief = input.brief.take().map(|brief| brief.trim().to_owned());
        input.brief = brief.filter(|brief| !brief.is_empty());
        let letters = input
            .brief
            .as_ref()
            .map_or(0, |brief| brief.chars().count());
        if letters > LONGEST_BRIEF {
            return Err(Refusal::invalid(
                "ALM reads a brief of up to 24,000 letters. Send the part that says most about the brand.",
            ));
        }
        Ok(input)
    }
}

impl MockupInput {
    /// Reads what somebody asks for.
    pub fn read(input: &Fields) -> Result<Self, Refusal> {
        let read = read_strictly::<Self>(&serde_json::Value::Object(input.clone()));
        let input = read.map_err(|error| {
            Refusal::invalid(format!("A mockup needs a `characterId`: {error}."))
        })?;
        let versions = input.versions.as_ref().map(Vec::len);
        if input.count.is_some_and(|count| !(1..=3).contains(&count))
            || versions.is_some_and(|versions| !(1..=3).contains(&versions))
        {
            return Err(Refusal::invalid("ALM draws 1 to 3 mockups at once."));
        }
        Ok(input)
    }
}

impl DevelopInput {
    /// Reads what somebody asks for.
    pub fn read(input: &Fields) -> Result<Self, Refusal> {
        let read = read_strictly::<Self>(&serde_json::Value::Object(input.clone()));
        let input = read.map_err(|error| {
            Refusal::invalid(format!(
                "Making a character needs a `characterId`: {error}."
            ))
        })?;
        let count = input.only.as_ref().and_then(|only| only.count);
        if count.is_some_and(|count| !(1..=3).contains(&count)) {
            return Err(Refusal::invalid("ALM draws 1 to 3 of one place at once."));
        }
        Ok(input)
    }
}

/// The input of a `crew` job for Splicey, who works on the whole studio. What else is in it is words to ALM,
/// also an id: he may talk about anything that is on the screen.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct SpliceyInput {
    pub prompt: String,
    pub context: SpliceyContext,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct SpliceyContext {
    /// The open page he said it on. Only that one does what Splicey asks it to.
    pub page: String,
    /// What he pasted or dropped, for Splicey to see.
    #[serde(default)]
    pub pictures: Vec<Uuid>,
}

/// The most pictures that go along with one thing he says.
const MOST_PICTURES: usize = 3;
/// The most a map may be, and everything beside it, as JSON.
const MOST_BYTES: usize = 64 * 1024;

impl SpliceyInput {
    pub fn is_for(r#type: JobType, input: &Fields) -> bool {
        let ask = input.get("context").and_then(|context| context.get("ask"));
        r#type == JobType::Crew && ask.is_some_and(|ask| ask == "splicey")
    }

    /// Takes the map of the screen out of the input. It is large, and only the worker needs it.
    pub fn take_map(input: &mut Fields) -> Option<serde_json::Value> {
        input.get_mut("context")?.as_object_mut()?.remove("map")
    }

    /// Reads what he said, with the map of what was on his screen.
    pub fn read(input: &Fields, map: Option<&serde_json::Value>) -> Result<Self, Refusal> {
        let read = serde_json::from_value::<Self>(serde_json::Value::Object(input.clone()));
        let said = read.map_err(|error| {
            Refusal::invalid(format!(
                "Splicey needs a `prompt` and the `page` it was said on: {error}."
            ))
        })?;
        if said.context.pictures.len() > MOST_PICTURES {
            return Err(Refusal::invalid(
                "Splicey looks at up to 3 pictures at once.",
            ));
        }
        let input = serde_json::to_vec(input).map_or(usize::MAX, |json| json.len());
        let map = map.map_or(0, |map| map.to_string().len());
        if input.max(map) > MOST_BYTES {
            return Err(Refusal::invalid(
                "That is more than Splicey can take in at once.",
            ));
        }
        Ok(said)
    }
}

/// How a memo is stored: one channel of whole numbers, 16 bits each.
pub const SAMPLES_A_SECOND: u64 = 16_000;
pub const SAMPLE_BYTES: u64 = 2;
/// An hour, in samples. Somebody who forgot to stop doesn't fill the disk.
pub const LONGEST_MEMO: u64 = 60 * 60 * SAMPLES_A_SECOND;
/// The most one job writes down. The page cuts long before, wherever he pauses.
const LONGEST_PHRASE: u64 = 60 * SAMPLES_A_SECOND;

/// The input of a `transcribe` job: a phrase of a memo that may still be going on, in samples.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeInput {
    pub memo_id: Uuid,
    pub from: u64,
    pub to: u64,
}

impl TranscribeInput {
    /// Reads what somebody asks for.
    pub fn read(input: &Fields) -> Result<Self, Refusal> {
        let read = read_strictly::<Self>(&serde_json::Value::Object(input.clone()));
        let input = read.map_err(|error| {
            Refusal::invalid(format!(
                "Writing down a phrase needs a `memoId`, `from` and `to`: {error}."
            ))
        })?;
        let length = input.to.saturating_sub(input.from);
        if length == 0 || length > LONGEST_PHRASE || input.to > LONGEST_MEMO {
            return Err(Refusal::invalid(
                "A phrase is up to a minute long in a memo of up to an hour, and `to` comes after `from`.",
            ));
        }
        Ok(input)
    }
}

fn is_web_address(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"));
    let has_host = rest.is_some_and(|rest| rest.starts_with(|first: char| first.is_alphanumeric()));
    has_host && !url.contains(|letter: char| letter.is_whitespace() || letter.is_control())
}

impl Job {
    pub const fn queued(r#type: JobType, input: Fields) -> Self {
        Self {
            r#type,
            input,
            status: JobStatus::Queued,
            progress: None,
            result: None,
            error: None,
            attempt: 0,
            paid: None,
            people: None,
            not_before: None,
        }
    }

    pub fn start(&mut self) -> Result<(), Refusal> {
        self.expect(JobStatus::Queued)?;
        self.status = JobStatus::Running;
        self.attempt += 1;
        self.not_before = None;
        Ok(())
    }

    pub fn report(&mut self, outcome: Outcome) -> Result<(), Refusal> {
        self.expect(JobStatus::Running)?;
        self.status = outcome.status();
        match outcome {
            Outcome::Running(progress) => {
                if progress.is_some() {
                    self.progress = progress;
                }
            }
            Outcome::Succeeded(result) => {
                self.progress = None;
                self.result = result;
            }
            Outcome::Failed(error) => {
                self.progress = None;
                self.error = Some(error);
            }
            Outcome::Later(until, message) => {
                self.not_before = Some(until);
                self.progress = Some(Progress {
                    fraction: None,
                    message: Some(message),
                });
                // Nothing went wrong, so it keeps all its chances.
                self.attempt = self.attempt.saturating_sub(1);
            }
        }
        Ok(())
    }

    /// The run a job belongs to, from an idea to a storyboard.
    pub fn run(&self) -> Option<&str> {
        self.input.get("run").and_then(serde_json::Value::as_str)
    }

    /// The director stopped it. One that costs money ends through its approval.
    pub fn cancel(&mut self) -> Result<(), Refusal> {
        let is_going = matches!(self.status, JobStatus::Queued | JobStatus::Running);
        if !is_going || self.paid.is_some() {
            return Err(Refusal::new("job_state", "That job has already moved on."));
        }
        self.status = JobStatus::Cancelled;
        self.progress = None;
        self.not_before = None;
        Ok(())
    }

    /// The worker went quiet. Queue the job again, unless it has had every chance.
    pub fn lose_worker(&mut self) -> Result<(), Refusal> {
        self.expect(JobStatus::Running)?;
        self.progress = None;
        if self.attempt < MAX_ATTEMPTS {
            self.status = JobStatus::Queued;
        } else {
            self.status = JobStatus::Failed;
            self.error = Some("The worker stopped partway, three times in a row.".to_owned());
        }
        Ok(())
    }

    fn expect(&self, status: JobStatus) -> Result<(), Refusal> {
        if self.status == status {
            Ok(())
        } else {
            Err(Refusal::new("job_state", "That job has already moved on."))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_type_is_stored_by_the_name_it_is_looked_for() {
        for r#type in JobType::ALL {
            let stored = serde_json::to_value(r#type).unwrap();
            assert_eq!(stored, r#type.name());
            assert_eq!(serde_json::from_value::<JobType>(stored).unwrap(), *r#type);
        }
        let engine = JobType::ALL.iter().filter(|one| one.is_engine());
        let names: Vec<&str> = engine.map(|one| one.name()).collect();
        assert_eq!(names, ["previs", "postfx", "inspect", "audio"]);
    }

    #[test]
    fn a_job_gets_three_chances() {
        let mut job = Job::queued(JobType::Derive, Fields::new());
        for attempt in 1..=2 {
            job.start().unwrap();
            assert_eq!(job.attempt, attempt);
            job.lose_worker().unwrap();
            assert_eq!(job.status, JobStatus::Queued);
        }
        job.start().unwrap();
        job.lose_worker().unwrap();
        assert_eq!(job.status, JobStatus::Failed);
        assert!(job.error.is_some());
        assert!(job.start().is_err());
    }

    #[test]
    fn a_kit_can_come_with_a_brief_of_ten_pages() {
        let read = |more: serde_json::Value| {
            let mut input = serde_json::json!({ "productId": Uuid::from_u128(7) });
            let more = more.as_object().cloned().unwrap();
            input.as_object_mut().unwrap().extend(more);
            KitInput::read(&serde_json::from_value(input).unwrap())
        };
        let brief = |text: &str| read(serde_json::json!({ "brief": text }));
        assert_eq!(read(serde_json::json!({})).unwrap().brief, None);
        assert_eq!(brief(" \n ").unwrap().brief, None);
        let said = brief("\n Dry, never cruel.\n\nOrange. ").unwrap().brief;
        assert_eq!(said.as_deref(), Some("Dry, never cruel.\n\nOrange."));
        // Letters count and not bytes, or a brief in Greek would get half the room.
        let longest = "\u{3b1}".repeat(LONGEST_BRIEF);
        assert!(brief(&format!(" {longest} ")).is_ok());
        assert_eq!(
            brief(&format!("{longest}a")).unwrap_err().code,
            "invalid_data"
        );
        assert!(read(serde_json::json!({ "brief": ["Dry."] })).is_err());
        assert!(read(serde_json::json!({ "breif": "Dry." })).is_err());
    }

    #[test]
    fn a_film_only_ever_gets_two_more_scenes() {
        let read = |input: serde_json::Value| {
            let input = serde_json::from_value::<Fields>(input).unwrap();
            assert!(MoreScenesInput::is_for(JobType::Write, &input));
            MoreScenesInput::read(&input)
        };
        let run = Uuid::from_u128(7);
        let film = |more: serde_json::Value| {
            let mut film = serde_json::json!({ "from": "film", "add": 2, "writer": "anthropic" });
            let more = more.as_object().cloned().unwrap();
            film.as_object_mut().unwrap().extend(more);
            film
        };
        let input = read(film(serde_json::json!({ "run": run }))).unwrap();
        assert_eq!((input.add, input.run), (2, Some(run)));
        assert_eq!(input.writer.id(), "claude");
        assert!(read(film(serde_json::json!({ "settings": {} }))).is_ok());
        for add in [
            serde_json::json!(0),
            serde_json::json!(1),
            serde_json::json!(3),
            serde_json::json!(-2),
            serde_json::json!(2.5),
            serde_json::json!("2"),
            serde_json::Value::Null,
        ] {
            let refused = read(film(serde_json::json!({ "add": add }))).unwrap_err();
            assert_eq!(refused.code, "invalid_data", "{add}");
        }
        assert!(read(serde_json::json!({ "from": "film", "writer": "anthropic" })).is_err());
        assert!(read(film(serde_json::json!({ "replace": true }))).is_err());
        let script = Fields::from_iter([("from".to_owned(), "script".into())]);
        assert!(!MoreScenesInput::is_for(JobType::Write, &script));
    }

    #[test]
    fn more_scenes_name_a_writer_and_it_is_the_one_in_the_settings() {
        let film = |writer: serde_json::Value, settings: Option<serde_json::Value>| {
            let mut film = serde_json::json!({ "from": "film", "add": 2, "writer": writer });
            if let Some(settings) = settings {
                film["settings"] = settings;
            }
            MoreScenesInput::read(&serde_json::from_value(film).unwrap())
        };
        // Nobody, somebody ALM doesn't know, and somebody who only makes clips.
        for writer in [
            serde_json::Value::Null,
            serde_json::json!(""),
            serde_json::json!("nobody"),
            serde_json::json!("fal"),
            serde_json::json!(["anthropic"]),
        ] {
            let refused = film(writer.clone(), None).unwrap_err();
            assert_eq!(refused.code, "invalid_data", "{writer}");
        }
        let check = |writer: &str, settings| {
            let film = film(serde_json::json!(writer), settings).unwrap();
            film.check_writer().map_err(|refusal| refusal.code)
        };
        let set = |editor: &str| Some(serde_json::json!({ "editor": editor }));
        assert_eq!(check("openai", set("openai")), Ok(()));
        assert_eq!(check("openai", set("codex")), Ok(()), "one of two names");
        // The subscription is no yes to the API that costs money.
        for (writer, settings) in [
            ("openai", set("openai-api")),
            ("openai", set("anthropic")),
            ("openai", Some(serde_json::json!({}))),
            ("anthropic", None),
        ] {
            assert_eq!(
                check(writer, settings).unwrap_err(),
                "other_writer",
                "{writer}"
            );
        }
    }

    #[test]
    fn a_job_that_waits_keeps_its_chances_and_can_be_stopped() {
        let mut job = Job::queued(JobType::Draw, Fields::new());
        for _ in 0..5 {
            job.start().unwrap();
            let until = OffsetDateTime::UNIX_EPOCH;
            job.report(Outcome::Later(until, "Drawing waits.".to_owned()))
                .unwrap();
            assert_eq!(job.status, JobStatus::Queued);
            assert_eq!((job.attempt, job.not_before), (0, Some(until)));
        }
        job.cancel().unwrap();
        assert_eq!(job.status, JobStatus::Cancelled);
        assert!(job.cancel().is_err());
        assert!(job.start().is_err());
    }

    #[test]
    fn a_finished_job_stays_finished() {
        let mut job = Job::queued(JobType::Render, Fields::new());
        assert!(job.report(Outcome::Succeeded(None)).is_err());
        job.start().unwrap();
        job.report(Outcome::Failed("No disk space.".to_owned()))
            .unwrap();
        assert!(job.report(Outcome::Succeeded(None)).is_err());
        assert!(job.lose_worker().is_err());
    }
}
