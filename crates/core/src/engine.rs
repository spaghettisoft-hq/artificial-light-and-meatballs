//! What the ALM Engine is asked for: a previs, effects over a picture, or a look at one. All of it is made on this
//! machine and costs nothing. `apps/web/src/protocol/engine.ts` has the same shapes, and `fixtures/engine` holds
//! both to them.

use std::collections::{BTreeMap, BTreeSet};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use serde_with::skip_serializing_none;
use uuid::Uuid;

use crate::data::library::Rights;
use crate::job::JobType;
use crate::newer::read_strictly;
use crate::providers::{self, Capability, Locality};
use crate::{Fields, Refusal};

/// The version of these shapes that this release makes.
const VERSION: u32 = 1;
/// The longest side of a picture, in pixels, and the shortest.
const SIDES: std::ops::RangeInclusive<u32> = 16..=3840;
const MOST_FRAMES: u32 = 3600;
const MOST_FPS: f64 = 120.0;
/// How much code somebody can bring along, in bytes.
const MOST_CODE: usize = 64 * 1024;
const MOST_THINGS: usize = 200;
const MOST_LOOKED_AT: usize = 8;
const LONGEST_QUESTION: usize = 2000;

/// The input of a `previs` job.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrevisInput {
    pub spec: PrevisSpec,
}

/// A shot in rough 3D: what stands where, and how the camera moves.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrevisSpec {
    pub version: u32,
    pub shot: ShotSpec,
    pub assets: Vec<PrevisAsset>,
    /// Code that builds or moves what the list above can't say. It runs in a sandbox without a network.
    pub module: Option<SceneModule>,
    /// What the director can turn without touching the code.
    pub controls: Option<Vec<Control>>,
}

/// How long and how large it is, and what the camera does.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShotSpec {
    /// The planned shot it is for.
    pub shot_id: Option<Uuid>,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub frames: u32,
    /// Where the camera is at some frames, the first of them 0. In between it moves evenly.
    pub camera: Vec<CameraKey>,
}

/// To the right, up and towards the camera, in meters.
type Point = [f64; 3];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CameraKey {
    pub at: u32,
    pub position: Point,
    /// What it looks at.
    pub target: Point,
    /// From the bottom of the picture to its top, in degrees.
    pub fov: f64,
}

/// Something in the scene.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrevisAsset {
    pub id: String,
    pub name: String,
    pub source: PrevisSource,
    pub position: Point,
    /// Around each axis, in degrees.
    pub rotation: Point,
    pub scale: Point,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PrevisSource {
    /// A plain body that stands for somebody or something.
    Shape { shape: Shape, color: Option<String> },
    /// A picture from the library on a flat card.
    Picture { asset_id: Uuid },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Shape {
    Box,
    Sphere,
    Capsule,
    Plane,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SceneModule {
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Control {
    pub id: String,
    pub label: String,
    #[serde(flatten)]
    pub kind: ControlKind,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ControlKind {
    Number { min: f64, max: f64, value: f64 },
    Color { value: String },
    Toggle { value: bool },
    Choice { options: Vec<String>, value: String },
}

/// The input of a `postfx` job.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PostFxInput {
    pub stack: FxStack,
}

/// Effects over a picture or a clip. A stack that was used is never changed. The next one is a new version of it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FxStack {
    pub version: u32,
    pub r#ref: FxRef,
    /// In the order they are worked out. Each takes only what comes before it, so nothing goes in a circle.
    pub nodes: Vec<FxNode>,
    /// The node whose picture is the result.
    pub output: String,
}

/// Which version of which stack this is.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FxRef {
    pub id: Uuid,
    pub number: u32,
    /// The one it was made from.
    pub previous_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FxNode {
    pub id: String,
    #[serde(flatten)]
    pub effect: Effect,
}

/// `input` is the id of a node.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Effect {
    Source {
        asset_id: Uuid,
    },
    Grade {
        input: String,
        /// In stops.
        exposure: f64,
        contrast: f64,
        saturation: f64,
    },
    Bloom {
        input: String,
        threshold: f64,
        amount: f64,
    },
    Grain {
        input: String,
        amount: f64,
        /// The same seed gives the same grain.
        seed: u32,
    },
    Vignette {
        input: String,
        amount: f64,
    },
    Blend {
        input: String,
        over: String,
        mode: BlendMode,
        amount: f64,
    },
    /// A shader of its own, in a sandbox. There is one in a stack at most.
    Wgsl {
        input: String,
        source: String,
        uniforms: Option<BTreeMap<String, f64>>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlendMode {
    Normal,
    Add,
    Multiply,
    Screen,
}

/// The input of an `inspect` job.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectInput {
    pub asset_ids: Vec<Uuid>,
    /// What to look for. Without it, whatever is plainly wrong.
    pub question: Option<String>,
    /// A model on this machine that looks at them. Without one they are only measured.
    pub provider: Option<String>,
}

/// A local model for voices, dictation, music or effects, as the next audio catalog lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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
    pub files: Vec<ModelFile>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AudioTask {
    Tts,
    Stt,
    Music,
    Effects,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct License {
    /// By its SPDX name, such as `Apache-2.0`.
    pub spdx: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelFile {
    pub path: String,
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
}

/// What ALM recommends by itself has to be free to use in a commercial, code and model alike.
const CLEAN: [&str; 2] = ["Apache-2.0", "MIT"];

/// Refuses a job of the ALM Engine that asks for something it can't be. Any other job passes.
pub fn check(r#type: JobType, input: &Fields) -> Result<(), Refusal> {
    if r#type == JobType::Previs {
        read::<PrevisInput>("previs", input)?.spec.check()?;
    } else if r#type == JobType::PostFx {
        read::<PostFxInput>("postfx", input)?.stack.check()?;
    } else if r#type == JobType::Inspect {
        read::<InspectInput>("inspect", input)?.check()?;
    }
    Ok(())
}

/// Whether anything in here says that it costs something, however deep it is. What can't be read as nothing does.
pub fn says_it_costs(input: &Fields) -> bool {
    input.iter().any(|(name, value)| {
        let is_nothing = value.as_f64() == Some(0.0);
        name == "costCenticredits" && !is_nothing || within(value).any(says_it_costs)
    })
}

/// The objects right inside of a value, through any lists.
pub(crate) fn within(value: &Value) -> Box<dyn Iterator<Item = &Fields> + '_> {
    match value {
        Value::Object(fields) => Box::new(std::iter::once(fields)),
        Value::Array(values) => Box::new(values.iter().flat_map(within)),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {
            Box::new(std::iter::empty())
        }
    }
}

fn read<T: DeserializeOwned + Serialize>(name: &str, input: &Fields) -> Result<T, Refusal> {
    read_strictly(&Value::Object(input.clone()))
        .map_err(|error| Refusal::invalid(format!("ALM can't read that {name}: {error}.")))
}

fn hold(is_so: bool, why: &str) -> Result<(), Refusal> {
    if is_so {
        Ok(())
    } else {
        Err(Refusal::invalid(why.to_owned()))
    }
}

/// Whether each has a name and no two share one.
fn are_ids<'a>(mut ids: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = BTreeSet::new();
    ids.all(|id| !id.trim().is_empty() && seen.insert(id))
}

fn is_code(source: &str) -> bool {
    !source.trim().is_empty() && source.len() <= MOST_CODE
}

impl PrevisSpec {
    pub fn check(&self) -> Result<(), Refusal> {
        hold(
            self.version == VERSION,
            "This release makes version 1 of a previs.",
        )?;
        self.shot.check()?;
        let ids = self.assets.iter().map(|asset| &*asset.id);
        hold(
            self.assets.len() <= MOST_THINGS && are_ids(ids),
            "A previs has up to 200 things, each with an `id` of its own.",
        )?;
        let module = self.module.as_ref();
        hold(
            module.is_none_or(|module| is_code(&module.source)),
            "The code of a previs is up to 64 KB, and not empty.",
        )?;
        let controls = self.controls.as_deref().unwrap_or_default();
        hold(
            controls.len() <= MOST_THINGS && are_ids(controls.iter().map(|one| &*one.id)),
            "Each control of a previs needs an `id` of its own.",
        )?;
        hold(
            controls.iter().all(|control| control.kind.is_set_right()),
            "A control stands at something that it can be set to.",
        )
    }
}

impl ShotSpec {
    fn check(&self) -> Result<(), Refusal> {
        let is_side = |side: u32| SIDES.contains(&side) && side.is_multiple_of(2);
        hold(
            is_side(self.width) && is_side(self.height),
            "Each side of a previs is an even number of pixels from 16 to 3840.",
        )?;
        hold(
            self.fps > 0.0 && self.fps <= MOST_FPS && (1..=MOST_FRAMES).contains(&self.frames),
            "A previs has 1 to 3600 frames, at up to 120 a second.",
        )?;
        let is_first = self.camera.first().is_some_and(|key| key.at == 0);
        let are_in_order = self.camera.is_sorted_by(|one, next| one.at < next.at);
        let is_inside = self.camera.last().is_some_and(|key| key.at < self.frames);
        hold(
            is_first && are_in_order && is_inside,
            "The camera needs a place at frame 0, and any others after it in order, before the end.",
        )?;
        let is_angle = |key: &CameraKey| key.fov > 0.0 && key.fov < 180.0;
        hold(
            self.camera.iter().all(is_angle),
            "The camera sees more than 0 and less than 180 degrees.",
        )
    }
}

impl ControlKind {
    fn is_set_right(&self) -> bool {
        match self {
            Self::Number { min, max, value } => min <= value && value <= max,
            Self::Choice { options, value } => options.contains(value),
            Self::Color { .. } | Self::Toggle { .. } => true,
        }
    }
}

impl Effect {
    /// The nodes whose pictures it takes.
    fn takes(&self) -> Vec<&str> {
        match self {
            Self::Source { .. } => Vec::new(),
            Self::Grade { input, .. }
            | Self::Bloom { input, .. }
            | Self::Grain { input, .. }
            | Self::Vignette { input, .. }
            | Self::Wgsl { input, .. } => vec![input],
            Self::Blend { input, over, .. } => vec![input, over],
        }
    }
}

impl FxStack {
    pub fn check(&self) -> Result<(), Refusal> {
        hold(
            self.version == VERSION && self.r#ref.number > 0,
            "This release makes version 1 of an effect stack, and counts its versions from 1.",
        )?;
        hold(
            self.nodes.len() <= MOST_THINGS && are_ids(self.nodes.iter().map(|node| &*node.id)),
            "An effect stack has up to 200 nodes, each with an `id` of its own.",
        )?;
        let mut before = BTreeSet::new();
        for node in &self.nodes {
            let is_there = node.effect.takes().iter().all(|id| before.contains(id));
            hold(
                is_there,
                "An effect takes only the pictures of nodes that come before it.",
            )?;
            before.insert(&*node.id);
        }
        hold(
            before.contains(&*self.output),
            "The `output` of an effect stack is one of its nodes.",
        )?;
        let mut shaders = Vec::new();
        for node in &self.nodes {
            if let Effect::Wgsl { source, .. } = &node.effect {
                shaders.push(source);
            }
        }
        hold(
            shaders.len() <= 1 && shaders.iter().all(|source| is_code(source)),
            "An effect stack has one shader of its own at most, of up to 64 KB.",
        )
    }
}

impl InspectInput {
    fn check(&self) -> Result<(), Refusal> {
        hold(
            (1..=MOST_LOOKED_AT).contains(&self.asset_ids.len()),
            "ALM looks at 1 to 8 pictures at once.",
        )?;
        let question = self.question.as_deref().unwrap_or("Anything?");
        hold(
            !question.trim().is_empty() && question.chars().count() <= LONGEST_QUESTION,
            "A question about a picture has 1 to 2000 characters.",
        )?;
        let Some(who) = &self.provider else {
            return Ok(());
        };
        hold(
            providers::locality_of(who) == Locality::Loopback
                && providers::has_capability(who, Capability::Images),
            &format!(
                "{} isn't a local model that can look at pictures. Pick one on this computer.",
                providers::label_of(who)
            ),
        )
    }
}

impl AudioModelManifest {
    pub fn check(&self) -> Result<(), Refusal> {
        let is_digit = |digit: u8| matches!(digit, b'0'..=b'9' | b'a'..=b'f');
        let is_pinned =
            |file: &ModelFile| file.sha256.len() == 64 && file.sha256.bytes().all(is_digit);
        hold(
            self.version == VERSION && !self.files.is_empty() && self.files.iter().all(is_pinned),
            "This release reads version 1 of an audio model, whose files each have a SHA-256.",
        )?;
        let is_clean = |license: &License| CLEAN.contains(&&*license.spdx);
        let may_be_used = is_clean(&self.code_license)
            && is_clean(&self.weight_license)
            && self.output_rights == Rights::Cleared;
        hold(
            !self.recommended || may_be_used,
            "ALM recommends only a model whose code and weights are Apache-2.0 or MIT, and whose sounds are cleared.",
        )
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const GOOD: &str = include_str!("../../../fixtures/engine/good.json");
    const REFUSED: &str = include_str!("../../../fixtures/engine/refused.json");

    #[derive(Deserialize)]
    struct Good {
        jobs: Vec<Asked>,
        #[serde(rename = "audioModels")]
        audio_models: Vec<Value>,
    }

    #[derive(Deserialize)]
    struct Asked {
        what: String,
        r#type: JobType,
        input: Fields,
    }

    #[derive(Deserialize)]
    struct Refused {
        jobs: Vec<Changed>,
        #[serde(rename = "audioModels")]
        audio_models: Vec<Changed>,
    }

    /// One of the good ones with one thing changed.
    #[derive(Deserialize)]
    struct Changed {
        what: String,
        of: String,
        at: String,
        value: Value,
    }

    impl Changed {
        fn made_from(self, good: &Value) -> Value {
            let mut input = good.clone();
            let (thing, name) = self.at.rsplit_once('/').unwrap();
            let inside = input.pointer_mut(thing).unwrap();
            if let Value::Array(list) = inside {
                list[name.parse::<usize>().unwrap()] = self.value;
            } else if self.value.is_null() {
                inside.as_object_mut().unwrap().remove(name).unwrap();
            } else {
                inside[name] = self.value;
            }
            input
        }
    }

    #[test]
    fn the_same_inputs_pass_here_and_in_the_web_app() {
        let good: Good = serde_json::from_str(GOOD).unwrap();
        for asked in good.jobs {
            let checked = check(asked.r#type, &asked.input);
            assert!(checked.is_ok(), "{}: {checked:?}", asked.what);
            assert!(!says_it_costs(&asked.input), "{}", asked.what);
        }
        for model in good.audio_models {
            let read = read_strictly::<AudioModelManifest>(&model).unwrap();
            assert!(read.check().is_ok(), "{}", read.id);
        }
    }

    #[test]
    fn the_same_inputs_are_refused_here_and_in_the_web_app() {
        let good: Good = serde_json::from_str(GOOD).unwrap();
        let refused: Refused = serde_json::from_str(REFUSED).unwrap();
        for changed in refused.jobs {
            let what = changed.what.clone();
            let of = good.jobs.iter().find(|one| one.what == changed.of);
            let of = of.expect(&what);
            let input = changed.made_from(&Value::Object(of.input.clone()));
            let why = check(of.r#type, input.as_object().unwrap()).expect_err(&what);
            assert_eq!(why.code, "invalid_data", "{what}");
        }
        for changed in refused.audio_models {
            let what = changed.what.clone();
            let of = good.audio_models.iter().find(|one| one["id"] == changed.of);
            let model = changed.made_from(of.expect(&what));
            let read = read_strictly::<AudioModelManifest>(&model);
            assert!(read.is_err() || read.unwrap().check().is_err(), "{what}");
        }
    }

    #[test]
    fn a_cost_is_found_wherever_it_is() {
        let costs = |input: Value| says_it_costs(input.as_object().unwrap());
        for free in [json!({}), json!({ "costCenticredits": 0, "a": [{}] })] {
            assert!(!costs(free));
        }
        for paid in [
            json!({ "costCenticredits": 1 }),
            json!({ "costCenticredits": -1 }),
            json!({ "costCenticredits": "0" }),
            json!({ "costCenticredits": null }),
            json!({ "spec": { "costCenticredits": null } }),
            json!({ "spec": { "costCenticredits": 0.5 } }),
            json!({ "a": [[{ "costCenticredits": 40 }]] }),
        ] {
            assert!(costs(paid.clone()), "{paid}");
        }
    }
}
