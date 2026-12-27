//! Sound on this computer: what is asked of the local models, what comes of it, and what each model says about itself.
//! `apps/web/src/protocol/audio.ts` and `engines/audio/manifest.ts` have the same rules, and `fixtures/engine` holds
//! both sides to them.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use serde_with::skip_serializing_none;
use uuid::Uuid;

use crate::author::AuthorType;
use crate::data::library::{Asset, Media, Rights};
use crate::data::project::Workspace;
use crate::job::JobType;
use crate::{Fields, Refusal};

/// What a local model can be for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioTask {
    /// It speaks.
    Tts,
    /// It listens.
    Stt,
    /// Sounds from words.
    SfxText,
    /// Sounds for a clip.
    SfxVideo,
    Music,
    /// It moves the lips in a clip to go with a line.
    Lipsync,
    /// It says when each word of a line is said.
    Align,
}

/// What a model runs on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Runtime {
    Onnx,
    Ggml,
    Os,
    Mlx,
    Cuda,
    Cli,
}

impl Runtime {
    /// Whether it only runs with a pack that the director puts on this computer. ALM brings the others along.
    pub const fn needs_pack(self) -> bool {
        matches!(self, Self::Mlx | Self::Cuda | Self::Cli)
    }
}

// -------------------------------------------------------------------------------------------------
// Terms
// -------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct License {
    /// By its SPDX name, such as `Apache-2.0`.
    pub spdx: String,
    pub url: String,
}

/// Free to use in a commercial. ALM picks nothing by itself whose code or weights are under anything else.
const CLEAN: [&str; 5] = ["Apache-2.0", "MIT", "BSD-3-Clause", "BSD-2-Clause", "ISC"];

/// Whether ALM may recommend a model: its code, its weights and its sounds are each free to use in a commercial.
pub fn may_recommend(code: &License, weights: &License, sounds: Option<Rights>) -> bool {
    [code, weights]
        .iter()
        .all(|license| CLEAN.contains(&&*license.spdx))
        && sounds == Some(Rights::Cleared)
}

// -------------------------------------------------------------------------------------------------
// The computer
// -------------------------------------------------------------------------------------------------

/// What a model needs of the computer. Any one of the tiers is enough.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Hardware {
    /// `cpu` for every computer, or such as `apple-silicon-16gb` and `gpu-vram-8gb`.
    pub tiers: Vec<String>,
}

/// What a computer is. A number that nobody could find out is missing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Machine {
    pub is_apple: bool,
    pub ram_gb: Option<u32>,
    pub vram_gb: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tier {
    Any,
    Apple(u32),
    Card(u32),
}

fn read_tier(tier: &str) -> Option<Tier> {
    if tier == "cpu" {
        return Some(Tier::Any);
    }
    let sized = tier.strip_suffix("gb")?;
    let (kind, size) = sized.rsplit_once('-')?;
    let is_size = size.len() <= 3 && size.bytes().all(|b| b.is_ascii_digit());
    let size = (is_size && !size.starts_with('0')).then(|| size.parse().ok())??;
    match kind {
        "apple-silicon" => Some(Tier::Apple(size)),
        "gpu-vram" => Some(Tier::Card(size)),
        _ => None,
    }
}

impl Hardware {
    /// What somebody's own model has. They know whether their computer can run it.
    pub fn any() -> Self {
        Self {
            tiers: vec!["cpu".to_owned()],
        }
    }

    pub fn is_fine(&self) -> bool {
        !self.tiers.is_empty() && self.tiers.iter().all(|tier| read_tier(tier).is_some())
    }

    /// How much of a computer it makes use of, in gigabytes, or nothing when it doesn't fit. One for any computer counts
    /// 0, so a larger one goes first wherever it fits.
    pub fn fit(&self, machine: &Machine) -> Option<u32> {
        let ram = machine.ram_gb.filter(|_| machine.is_apple);
        let has = |tier: &String| match read_tier(tier)? {
            Tier::Any => Some(0),
            Tier::Apple(size) => (ram? >= size).then_some(size),
            Tier::Card(size) => (machine.vram_gb? >= size).then_some(size),
        };
        self.tiers.iter().filter_map(has).max()
    }
}

// -------------------------------------------------------------------------------------------------
// Controls
// -------------------------------------------------------------------------------------------------

/// The voice to copy. Nothing goes to a model under this name without the yes of whoever is heard in it.
const REFERENCE: &str = "referenceAudio";
const CONSENT: &str = "consentVerified";
/// These say who does the work or what it costs, and a job of the ALM Engine that has one of them is refused.
const TAKEN: [&str; 7] = [
    "provider",
    "vendor",
    "engine",
    "recipe",
    "settings",
    "costCenticredits",
    CONSENT,
];
const MOST_CONTROLS: usize = 24;
const MOST_CHOICES: usize = 64;
const LONGEST_TEXT: usize = 4000;
const LONGEST_WORDS: usize = 200;
/// JavaScript counts exactly up to here, and the page and the worker read whatever this server does.
pub const MOST_EXACT: u64 = 9_007_199_254_740_991;

/// What can be set about a model, as a small part of JSON Schema. The page draws these in the order that the model has
/// them in, and nobody here needs to know what they do.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Controls(Vec<(String, Control)>);

impl Serialize for Controls {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_map(self.0.iter().map(|(name, one)| (name, one)))
    }
}

impl<'de> Deserialize<'de> for Controls {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_map(InOrder)
    }
}

/// Reads an object as the list that it was written as.
struct InOrder;

impl<'de> Visitor<'de> for InOrder {
    type Value = Controls;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("an object with a name for each control")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Controls, A::Error> {
        let mut all = Vec::new();
        while let Some(one) = map.next_entry()? {
            all.push(one);
        }
        Ok(Controls(all))
    }
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Control {
    pub r#type: ControlType,
    pub title: String,
    pub description: Option<String>,
    pub r#enum: Option<Vec<String>>,
    pub format: Option<Format>,
    pub max_length: Option<usize>,
    pub minimum: Option<serde_json::Number>,
    pub maximum: Option<serde_json::Number>,
    pub multiple_of: Option<serde_json::Number>,
    pub items: Option<Items>,
    pub max_items: Option<usize>,
    pub default: Option<Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ControlType {
    String,
    Number,
    Integer,
    Boolean,
    Array,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    /// A longer text.
    Multiline,
    /// A file in ALM. Only `referenceAudio` is one.
    Asset,
}

/// What is in a list. They are always words.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Items {
    pub r#type: ControlType,
    pub r#enum: Option<Vec<String>>,
    pub max_length: Option<usize>,
}

impl Controls {
    /// Whether the page can draw all of these.
    pub fn are_fine(&self) -> bool {
        let names: BTreeSet<_> = self.names().collect();
        self.0.len() <= MOST_CONTROLS
            && names.len() == self.0.len()
            && self.0.iter().all(|(name, one)| one.is_fine(name))
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(|(name, _)| &**name)
    }
}

fn is_control_name(name: &str) -> bool {
    name.len() <= 40
        && name.starts_with(|first: char| first.is_ascii_lowercase())
        && name.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn are_words(text: &str) -> bool {
    !text.trim().is_empty() && text.chars().count() <= LONGEST_WORDS
}

fn are_choices(choices: Option<&Vec<String>>) -> bool {
    choices.is_none_or(|all| {
        let different: BTreeSet<_> = all.iter().collect();
        (1..=MOST_CHOICES).contains(&all.len())
            && different.len() == all.len()
            && all.iter().all(|one| are_words(one))
    })
}

fn is_count(count: Option<usize>, most: usize) -> bool {
    count.is_none_or(|count| (1..=most).contains(&count))
}

impl Control {
    fn is_fine(&self, name: &str) -> bool {
        let is_text = self.r#type == ControlType::String;
        let is_number = matches!(self.r#type, ControlType::Number | ControlType::Integer);
        let is_list = self.r#type == ControlType::Array;
        let has_only_its_own = (is_text
            || self.r#enum.is_none() && self.format.is_none() && self.max_length.is_none())
            && (is_number
                || self.minimum.is_none() && self.maximum.is_none() && self.multiple_of.is_none())
            && (is_list || self.items.is_none() && self.max_items.is_none());
        let is_reference = name == REFERENCE;
        is_control_name(name)
            && !TAKEN.contains(&name)
            && has_only_its_own
            && are_words(&self.title)
            && self.description.as_deref().is_none_or(are_words)
            && are_choices(self.r#enum.as_ref())
            && is_reference == (self.format == Some(Format::Asset))
            && self.has_good_limits()
            && is_count(self.max_length, LONGEST_TEXT)
            && is_count(self.max_items, MOST_CHOICES)
            && (!is_list || self.items.as_ref().is_some_and(Items::is_fine))
            && self
                .default
                .as_ref()
                .is_none_or(|value| !is_reference && self.takes(value))
    }

    fn has_good_limits(&self) -> bool {
        let number = |one: &Option<serde_json::Number>| one.as_ref().map(|one| self.number(one));
        let (least, most) = (number(&self.minimum), number(&self.maximum));
        let is_range = match (least, most) {
            (Some(Some(least)), Some(Some(most))) => least < most,
            (Some(None), _) | (_, Some(None)) => false,
            (None, _) | (_, None) => true,
        };
        is_range && number(&self.multiple_of).is_none_or(|step| step.is_some_and(|step| step > 0.0))
    }

    /// Nothing for a fraction where only whole numbers go.
    fn number(&self, number: &serde_json::Number) -> Option<f64> {
        let value = number.as_f64()?;
        let is_whole = || value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0;
        (self.r#type != ControlType::Integer || is_whole()).then_some(value)
    }

    /// Whether it can be set to this.
    fn takes(&self, value: &Value) -> bool {
        match (self.r#type, value) {
            (ControlType::Boolean, Value::Bool(_)) => true,
            (ControlType::String, Value::String(text)) => {
                is_choice(text, self.r#enum.as_ref(), self.max_length, LONGEST_TEXT)
            }
            (ControlType::Number | ControlType::Integer, Value::Number(number)) => {
                self.number(number).is_some_and(|value| self.reaches(value))
            }
            (ControlType::Array, Value::Array(all)) => {
                all.len() <= self.max_items.unwrap_or(MOST_CHOICES)
                    && all.iter().all(|one| self.lists(one))
            }
            _ => false,
        }
    }

    /// Whether this can be in its list.
    fn lists(&self, one: &Value) -> bool {
        let both = self.items.as_ref().zip(one.as_str());
        both.is_some_and(|(items, one)| {
            is_choice(one, items.r#enum.as_ref(), items.max_length, LONGEST_WORDS)
        })
    }

    /// Whether a number is in its range, and on one of its steps.
    fn reaches(&self, value: f64) -> bool {
        let limit =
            |one: &Option<serde_json::Number>| one.as_ref().and_then(|one| self.number(one));
        let steps = limit(&self.multiple_of).map(|step| value / step);
        limit(&self.minimum).is_none_or(|least| value >= least)
            && limit(&self.maximum).is_none_or(|most| value <= most)
            // Rounding a decimal step leaves a trace that nobody meant.
            && steps.is_none_or(|steps| (steps - steps.round()).abs() <= 1e-6)
    }
}

fn is_choice(text: &str, choices: Option<&Vec<String>>, most: Option<usize>, usual: usize) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= most.unwrap_or(usual)
        && choices.is_none_or(|all| all.iter().any(|choice| choice == text))
}

impl Items {
    fn is_fine(&self) -> bool {
        self.r#type == ControlType::String
            && are_choices(self.r#enum.as_ref())
            && is_count(self.max_length, LONGEST_WORDS)
    }
}

// -------------------------------------------------------------------------------------------------
// The models
// -------------------------------------------------------------------------------------------------

/// A local model, as `engines/tools/catalog.json` lists it for one system.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioModelManifest {
    pub version: u32,
    pub id: String,
    pub name: String,
    pub does: AudioTask,
    /// Who runs it.
    pub adapter: String,
    /// Whether it is one of ALM's own picks.
    pub recommended: bool,
    /// What the program that runs it is under.
    pub code_license: License,
    /// What the model itself is under, which is often something else.
    pub weight_license: License,
    /// What a sound that it made may be used for.
    pub output_rights: Rights,
    pub runtime: Runtime,
    pub hardware: Hardware,
    pub controls: Controls,
    pub files: Vec<ModelFile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelFile {
    pub path: String,
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
}

fn hold(is_so: bool, why: &'static str) -> Result<(), Refusal> {
    if is_so {
        Ok(())
    } else {
        Err(Refusal::invalid(why))
    }
}

fn is_sha256(hash: &str) -> bool {
    let is_digit = |digit: u8| matches!(digit, b'0'..=b'9' | b'a'..=b'f');
    hash.len() == 64 && hash.bytes().all(is_digit)
}

impl AudioModelManifest {
    pub fn check(&self) -> Result<(), Refusal> {
        let is_pinned = |file: &ModelFile| is_sha256(&file.sha256) && file.bytes <= MOST_EXACT;
        hold(
            self.version == 1 && !self.files.is_empty() && self.files.iter().all(is_pinned),
            "This release reads version 1 of an audio model, whose files each have a SHA-256.",
        )?;
        hold(
            self.hardware.is_fine() && self.controls.are_fine(),
            "An audio model says which computers it is for, and has controls that a page can draw.",
        )?;
        hold(
            self.output_rights != Rights::Blocked,
            "What a model makes is `cleared`, `temp` or `unknown`.",
        )?;
        let may_be_used = may_recommend(
            &self.code_license,
            &self.weight_license,
            Some(self.output_rights),
        );
        hold(
            !self.recommended || may_be_used,
            "ALM recommends only a model whose code and weights are Apache-2.0, MIT, BSD or ISC, and whose sounds are cleared.",
        )
    }
}

// -------------------------------------------------------------------------------------------------
// Somebody's voice
// -------------------------------------------------------------------------------------------------

/// The recording that a job copies a voice from, wherever its input has it.
pub fn reference_in(input: &Fields) -> Option<&Value> {
    let inside = input.get("controls").and_then(|all| all.get(REFERENCE));
    let found = [input.get(REFERENCE), inside].into_iter().flatten();
    found.into_iter().find(|one| !one.is_null())
}

/// Whether the director said that whoever is in it agreed. Only a plain `true` says so.
pub fn has_consent(input: &Fields) -> bool {
    input.get(CONSENT) == Some(&Value::Bool(true))
}

/// Refuses to copy a voice without a yes, whatever else is in the job. It is asked when a job is made, when a worker
/// takes it, by the worker, and once more by whatever runs the model.
pub fn check_consent(r#type: JobType, input: &Fields) -> Result<(), Refusal> {
    let copies = matches!(r#type, JobType::Voice | JobType::Audio);
    if copies && reference_in(input).is_some() && !has_consent(input) {
        return Err(Refusal::new(
            "needs_consent",
            "ALM copies a voice only once you say that the person in the recording agreed to it.",
        ));
    }
    Ok(())
}

/// Whether a job says that somebody agreed, wherever in its input it does.
fn claims_consent(input: &Fields) -> bool {
    let inside = input.get("controls").and_then(|all| all.get(CONSENT));
    has_consent(input) || inside == Some(&Value::Bool(true))
}

/// Only the director knows whether somebody agreed, so nobody else says it for them, whatever the job does with it.
pub fn check_who_says_yes(
    author: AuthorType,
    r#type: JobType,
    input: &Fields,
) -> Result<(), Refusal> {
    let is_sound = matches!(r#type, JobType::Voice | JobType::Audio);
    if is_sound && author != AuthorType::Owner && claims_consent(input) {
        return Err(Refusal::new(
            "needs_owner",
            "Only the director can say that somebody agreed to it. Ask them to start this one.",
        ));
    }
    Ok(())
}

/// What a job takes from one of its files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Takes {
    Picture,
    Sound,
}

/// Every file that a job for sound works on, by whatever its input has as an id, and what it takes from each.
pub fn sources_in(r#type: JobType, input: &Fields) -> Vec<(&Value, Takes)> {
    let named = [
        ("videoAssetId", Takes::Picture),
        ("audioAssetId", Takes::Sound),
        ("assetId", Takes::Sound),
    ];
    let files = named
        .into_iter()
        .filter(|_| r#type == JobType::Audio)
        .filter_map(|(name, takes)| Some((input.get(name)?, takes)));
    let copied = reference_in(input).map(|one| (one, Takes::Sound));
    files.chain(copied).collect()
}

/// Refuses a file that doesn't have what a job takes from it, or that a film of this workspace can't use for that.
pub fn check_source(source: &Asset, takes: Takes, film: Workspace) -> Result<(), Refusal> {
    let name = &source.name;
    let why = match (takes, source.media) {
        (_, Media::Video) | (Takes::Sound, Media::Audio) => return check_behind(source, film),
        (Takes::Picture, _) => format!("{name} isn't a clip."),
        (Takes::Sound, _) => format!("{name} has no sound in it."),
    };
    Err(Refusal::new("bad_reference", why))
}

/// What holds for a file and for everything it was made from, which has the same people and the same sound in it.
pub fn check_behind(source: &Asset, film: Workspace) -> Result<(), Refusal> {
    let name = &source.name;
    let why = if source.rights == Rights::Blocked {
        format!("{name} is blocked, so ALM makes nothing from it.")
    } else if source.silent_only {
        format!("{name} may only be used without its sound, so ALM makes no sound with it.")
    } else if source.workspace == Workspace::Private && film != Workspace::Private {
        format!("{name} is in your Private workspace, so it stays in a private film.")
    } else {
        return Ok(());
    };
    Err(Refusal::new("bad_reference", why))
}

// -------------------------------------------------------------------------------------------------
// Jobs
// -------------------------------------------------------------------------------------------------

const LONGEST_PROMPT: usize = 2000;
/// How much faster music plays. More than this is heard.
const TEMPOS: std::ops::RangeInclusive<f64> = 0.96..=1.04;
const MOST_BEATS: usize = 20_000;

/// The input of an `audio` job: one piece of work for the models and the tools for sound on this machine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "does",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum AudioInput {
    SfxText {
        prompt: String,
        #[serde(flatten)]
        by: ByModel,
    },
    Music {
        prompt: String,
        #[serde(flatten)]
        by: ByModel,
    },
    SfxVideo {
        video_asset_id: Uuid,
        #[serde(skip_serializing_if = "Option::is_none")]
        prompt: Option<String>,
        #[serde(flatten)]
        by: ByModel,
    },
    Lipsync {
        video_asset_id: Uuid,
        audio_asset_id: Uuid,
        #[serde(flatten)]
        by: ByModel,
    },
    /// Finds the beats in any music.
    Beats { asset_id: Uuid },
    /// Makes a copy that plays a little faster or slower at the same pitch.
    Tempo { asset_id: Uuid, tempo: f64 },
}

/// Which model does it, and how.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ByModel {
    /// A model of the catalog. Without one it is the one that is chosen for this.
    pub model_id: Option<String>,
    /// By the names in the model's own `controls`. The worker has the model, so it says which there are.
    pub controls: Option<BTreeMap<String, Value>>,
    pub consent_verified: Option<bool>,
}

fn is_model_id(id: &str) -> bool {
    let is_part = |part: &str| {
        let is_letter = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
        !part.is_empty() && part.bytes().all(is_letter)
    };
    id.len() <= 80 && id.split(['.', '-']).all(is_part)
}

/// Whether somebody could have set these about some model.
fn are_values(values: &BTreeMap<String, Value>) -> bool {
    let is_short = |value: &Value, most| {
        value
            .as_str()
            .is_some_and(|text| text.chars().count() <= most)
    };
    let is_value = |(name, value): (&String, &Value)| {
        let is_one = match value {
            Value::Bool(_) | Value::Number(_) => true,
            Value::String(_) => is_short(value, LONGEST_TEXT),
            Value::Array(all) => {
                all.len() <= MOST_CHOICES && all.iter().all(|one| is_short(one, LONGEST_WORDS))
            }
            Value::Null | Value::Object(_) => false,
        };
        let is_file = || value.as_str().is_some_and(|id| id.parse::<Uuid>().is_ok());
        is_control_name(name) && is_one && (name != REFERENCE || is_file())
    };
    values.len() <= MOST_CONTROLS && values.iter().all(is_value)
}

impl ByModel {
    fn check(&self) -> Result<(), Refusal> {
        hold(
            self.model_id.as_deref().is_none_or(is_model_id),
            "A `modelId` is the id of a model in the catalog.",
        )?;
        hold(
            self.controls.as_ref().is_none_or(are_values),
            "Up to 24 `controls` of a model, each with words, a number, yes or no, or a list of words.",
        )
    }
}

impl AudioInput {
    pub fn check(&self) -> Result<(), Refusal> {
        let says_what =
            |prompt: &str| !prompt.trim().is_empty() && prompt.chars().count() <= LONGEST_PROMPT;
        let (prompt, by) = match self {
            Self::SfxText { prompt, by } | Self::Music { prompt, by } => (Some(prompt), by),
            Self::SfxVideo { prompt, by, .. } => (prompt.as_ref(), by),
            Self::Lipsync { by, .. } => (None, by),
            Self::Beats { .. } => return Ok(()),
            Self::Tempo { tempo, .. } => {
                return hold(
                    TEMPOS.contains(tempo),
                    "Music plays up to 4% faster or slower. More than that is heard.",
                );
            }
        };
        hold(
            prompt.is_none_or(|prompt| says_what(prompt)),
            "Say what to make in 1 to 2000 characters.",
        )?;
        by.check()
    }
}

/// Which model made something.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provenance {
    pub model_id: String,
    /// One checksum over the version and every file of the model.
    pub model_hash: String,
    pub adapter: String,
    pub seed: Option<u64>,
    pub rights: Rights,
    pub duration_ms: u64,
}

/// What an `audio` job came to: the file that it made, or the beats that it found.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioResult {
    pub asset_id: Option<Uuid>,
    pub provenance: Option<Provenance>,
    pub bpm: Option<f64>,
    pub beats_sec: Option<Vec<f64>>,
    pub confidence: Option<f64>,
}

impl AudioResult {
    pub fn check(&self) -> Result<(), Refusal> {
        let is_maker = |one: &Provenance| {
            is_sha256(&one.model_hash)
                && one.rights != Rights::Blocked
                && !one.model_id.is_empty()
                && !one.adapter.is_empty()
                && one.seed.is_none_or(|seed| seed <= MOST_EXACT)
                && one.duration_ms <= MOST_EXACT
        };
        hold(
            self.provenance.as_ref().is_none_or(is_maker),
            "What made a sound has a name, a SHA-256 and the rights of its sounds.",
        )?;
        let is_fine = match (self.asset_id, self.bpm, &self.beats_sec, self.confidence) {
            (Some(_), None, None, None) => true,
            (None, Some(bpm), Some(beats), Some(confidence)) => {
                self.provenance.is_none()
                    && (0.0..=400.0).contains(&bpm)
                    && (0.0..=1.0).contains(&confidence)
                    && beats.len() <= MOST_BEATS
                    && beats.first().is_none_or(|first| *first >= 0.0)
                    && beats.is_sorted_by(|one, next| one < next)
            }
            _ => false,
        };
        hold(
            is_fine,
            "Sound comes to a file, or to its beats in order. Never both.",
        )
    }
}

/// What a direction can have beside the words and the voice.
const DIRECTION: [&str; 8] = [
    "emotion",
    "stylePrompt",
    REFERENCE,
    CONSENT,
    "seed",
    "durationTarget",
    "tags",
    "controls",
];

/// What is said about how a line should sound, beside the voice and its speed.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Direction {
    emotion: Option<String>,
    style_prompt: Option<String>,
    reference_audio: Option<Uuid>,
    consent_verified: Option<bool>,
    seed: Option<u32>,
    duration_target: Option<f64>,
    tags: Option<Vec<String>>,
    controls: Option<BTreeMap<String, Value>>,
}

/// Refuses a `voice` job with a direction that nobody can read. What it says about anything else isn't looked at.
pub fn check_direction(input: &Fields) -> Result<(), Refusal> {
    hold(
        !DIRECTION
            .iter()
            .any(|name| input.get(*name) == Some(&Value::Null)),
        "What nobody says about how a line should sound is left out, and never `null`.",
    )?;
    let said = serde_json::from_value::<Direction>(Value::Object(input.clone()));
    let said = said.map_err(|error| {
        Refusal::invalid(format!(
            "ALM can't read how that line should sound: {error}."
        ))
    })?;
    let fits = |text: &str, most| !text.trim().is_empty() && text.chars().count() <= most;
    let is_length = |seconds: f64| seconds > 0.0 && seconds <= 600.0;
    hold(
        said.emotion.is_none_or(|one| fits(&one, LONGEST_WORDS))
            && said.style_prompt.is_none_or(|one| fits(&one, 1000))
            && said.duration_target.is_none_or(is_length)
            && said.tags.is_none_or(|all| {
                all.len() <= 16 && all.iter().all(|one| fits(one, LONGEST_WORDS))
            })
            && said.controls.as_ref().is_none_or(are_values),
        "Say how a line should sound in fewer words.",
    )?;
    hold(
        said.controls.is_none_or(|all| !all.contains_key(REFERENCE)),
        "The recording that a line copies is its own `referenceAudio`, and never one of its `controls`.",
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn fields(value: Value) -> Fields {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_computer_gets_what_fits_it() {
        let needs = |tiers: &[&str]| Hardware {
            tiers: tiers.iter().map(|&tier| tier.to_owned()).collect(),
        };
        let mac = |ram| Machine {
            is_apple: true,
            ram_gb: Some(ram),
            vram_gb: None,
        };
        let pc = |vram| Machine {
            is_apple: false,
            ram_gb: Some(64),
            vram_gb: vram,
        };
        let either = needs(&["apple-silicon-16gb", "gpu-vram-8gb"]);
        assert_eq!(
            [
                mac(8),
                mac(16),
                mac(48),
                pc(None),
                pc(Some(6)),
                pc(Some(24))
            ]
            .map(|machine| either.fit(&machine)),
            [None, Some(16), Some(16), None, None, Some(8)]
        );
        assert_eq!(Hardware::any().fit(&Machine::default()), Some(0));
        for odd in [
            "",
            "gpu",
            "gpu-vram-gb",
            "gpu-vram-0gb",
            "gpu-vram-08gb",
            "gpu-vram-8",
            "tpu-8gb",
            "gpu-vram-9999gb",
        ] {
            assert!(!needs(&[odd]).is_fine(), "{odd}");
        }
        assert!(either.is_fine() && !needs(&[]).is_fine());
    }

    #[test]
    fn controls_stay_in_the_order_of_their_model() {
        let text =
            r#"{"tone":{"type":"boolean","title":"Tone"},"age":{"type":"integer","title":"Age"}}"#;
        let controls: Controls = serde_json::from_str(text).unwrap();
        assert!(controls.are_fine());
        assert_eq!(controls.names().collect::<Vec<_>>(), ["tone", "age"]);
        assert_eq!(serde_json::to_string(&controls).unwrap(), text);
        let twice = text.replace("age", "tone");
        let twice: Controls = serde_json::from_str(&twice).unwrap();
        assert!(!twice.are_fine());
    }

    #[test]
    fn nobody_is_copied_without_a_plain_yes() {
        let id = Uuid::now_v7();
        for r#type in [JobType::Voice, JobType::Audio] {
            let refused = |input: Value| {
                let checked = check_consent(r#type, &fields(input));
                checked.is_err_and(|refusal| refusal.code == "needs_consent")
            };
            let with = |place: &Value, said: Value| {
                let mut input = place.clone();
                input["consentVerified"] = said;
                input
            };
            for place in [
                json!({ "referenceAudio": id }),
                json!({ "controls": { "referenceAudio": id } }),
                // One that can't be read is still somebody.
                json!({ "referenceAudio": 7 }),
            ] {
                assert!(refused(place.clone()), "{place}");
                let mut no = [json!(false), json!("true"), json!(1), Value::Null].into_iter();
                assert!(no.all(|no| refused(with(&place, no))), "{place}");
                assert!(!refused(with(&place, json!(true))), "{place}");
            }
            // A yes that is somewhere else is for something else.
            assert!(refused(
                json!({ "referenceAudio": id, "controls": { "consentVerified": true } })
            ));
            assert!(!refused(json!({ "referenceAudio": null })));
            assert!(!refused(json!({ "text": "referenceAudio" })));
        }
    }

    #[test]
    fn a_direction_is_read_whole_or_refused() {
        let id = Uuid::now_v7();
        let good = json!({ "text": "Hi.", "voice": {}, "emotion": "sad", "stylePrompt": "whispering", "referenceAudio": id,
            "consentVerified": true, "seed": 7, "durationTarget": 2.5, "tags": ["sigh"], "controls": { "guidance": 2 } });
        assert!(check_direction(&fields(good.clone())).is_ok());
        assert!(check_direction(&fields(json!({}))).is_ok());
        for (name, odd) in [
            ("emotion", json!(" ")),
            ("emotion", json!("x".repeat(201))),
            ("stylePrompt", json!("x".repeat(1001))),
            ("referenceAudio", json!("/etc/passwd")),
            ("consentVerified", json!("yes")),
            ("seed", json!(-1)),
            ("durationTarget", json!(0)),
            ("tags", json!([""])),
            ("controls", json!({ "deep": { "er": 1 } })),
            ("controls", json!({ "../x": 1 })),
            // It has a place of its own, where everybody looks for it.
            ("controls", json!({ "referenceAudio": id })),
            ("emotion", Value::Null),
            ("referenceAudio", Value::Null),
            ("controls", Value::Null),
        ] {
            let mut input = good.clone();
            input[name] = odd;
            assert!(check_direction(&fields(input)).is_err(), "{name}");
        }
    }
}
