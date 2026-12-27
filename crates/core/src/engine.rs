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
/// More scenes than a rough cut has, so all of it is checked in one go.
const MOST_SCENES: usize = 500;
const MOST_FINDINGS: usize = 2000;
const LONGEST_QUESTION: usize = 2000;
/// The lenses of a previs, in millimeters on a full-frame camera.
const LENSES: std::ops::RangeInclusive<f64> = 24.0..=85.0;
/// Each side of a room, in meters.
const ROOM_SIDES: std::ops::RangeInclusive<f64> = 1.0..=100.0;
const MOST_OPENINGS: usize = 20;
/// The farthest two things that stand next to each other are apart, in meters.
const WIDEST_GAP: f64 = 50.0;
const MOST_KEYFRAMES: usize = 100;
/// The nodes of an effect stack. Each is one or more passes over every frame.
const MOST_NODES: usize = 32;
/// The files an effect stack reads. Each is decoded beside the others.
const MOST_FX_FILES: usize = 8;
/// The numbers that a shader of its own gets, and how long their names are.
const MOST_UNIFORMS: usize = 32;
const LONGEST_UNIFORM: usize = 40;
const MOST_SPARKS: u32 = 2000;
const FASTEST_SPARKS: f64 = 4.0;
const MOST_PINS: usize = 32;
/// How far out of the picture a corner of a pin may be, as a share of it.
const PIN_PLACES: std::ops::RangeInclusive<f64> = -0.5..=1.5;
/// The smallest thing a pin can be on, as a share of the picture.
const SMALLEST_PIN: f64 = 0.0001;
/// What a thing that faces the camera has in `facing`.
const CAMERA: &str = "camera";

/// The input of a `previs` job.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrevisInput {
    pub spec: PrevisSpec,
    /// The scene that gets what is made, as long as it still has this very spec.
    pub scene_id: Option<Uuid>,
    /// How the scene was shown when somebody asked. Then it only gets what is made while it still is.
    pub mode: Option<VisualMode>,
    /// `color` is always made.
    pub passes: Option<Vec<Pass>>,
    /// The frames that are kept as pictures too, in order.
    pub keyframe_frames: Option<Vec<u32>>,
}

/// One way to draw the same frames.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Pass {
    Color,
    /// Everything in one neutral gray, so only the shapes and the light show.
    Clay,
    /// How far everything is from the camera, white near and black far.
    Depth,
}

/// What a scene has in `previs`: how Rough Cut shows it, its shot in 3D, and what was last made from that.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenePrevis {
    pub mode: VisualMode,
    pub spec: PrevisSpec,
    pub asset_id: Option<Uuid>,
    pub clay_asset_id: Option<Uuid>,
    pub depth_asset_id: Option<Uuid>,
    /// One for each of `keyframe_frames`.
    pub keyframe_asset_ids: Option<Vec<Uuid>>,
    pub keyframe_frames: Option<Vec<u32>>,
    pub diagnostics: Option<Vec<PrevisDiagnostic>>,
    /// It was drawn without the graphics card.
    pub used_software_gl: Option<bool>,
    /// Which spec all of that shows, by `previsMark()` in `apps/web/src/protocol/previs-mark.ts`.
    pub mark: Option<String>,
}

/// What stands for a scene until it has a take.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VisualMode {
    /// Its drawings and stills.
    #[serde(rename = "keyframe")]
    Keyframe,
    #[serde(rename = "previs-3d")]
    Previs3d,
}

/// Something about a shot that won't look right, and what to do about it.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrevisDiagnostic {
    pub kind: PrevisTrouble,
    /// The id of the thing in the spec that it is about.
    pub thing: Option<String>,
    /// The first frame and the last one, which counts too.
    pub from: u32,
    pub to: u32,
    pub what: String,
    pub fix: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PrevisTrouble {
    OutOfFrame,
    CameraInWall,
    CameraInThing,
    OutsideRoom,
}

/// A shot in rough 3D: what stands where, and how the camera moves.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrevisSpec {
    pub version: u32,
    pub shot: ShotSpec,
    /// Without one it plays on an open floor.
    pub room: Option<Room>,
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
    /// Where the camera is at some frames, the first of them 0. In between it moves evenly. Only a shot with a
    /// `framing` can do without.
    pub camera: Option<Vec<CameraKey>>,
    pub framing: Option<Framing>,
}

/// The camera as a director says it. Each part that is there changes what comes before it: the `lens` the angle, the
/// `size` how far away the camera is, and the `move` goes on top of the path that `camera` has.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Framing {
    /// The id of who or what it is about. Without one, the first person, or else the first thing.
    pub subject: Option<String>,
    pub size: Option<ShotSize>,
    /// In millimeters on a full-frame camera.
    pub lens: Option<f64>,
    pub r#move: Option<CameraMove>,
}

/// From head to feet, from the waist up, from the chest up, or only the face.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum ShotSize {
    Ws,
    Ms,
    Mcu,
    Cu,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CameraMove {
    Static,
    PushIn,
    PullOut,
    DollyTrack,
    Orbit,
    Pan,
    Tilt,
    Crane,
}

/// Four walls, a floor and a ceiling around the middle of the floor, with no gap but its openings. In meters.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Room {
    pub width: f64,
    pub depth: f64,
    pub height: f64,
    /// Of the walls.
    pub color: Option<String>,
    pub floor: Option<String>,
    pub ceiling: Option<String>,
    /// Panels along the bottom of the walls.
    pub wainscot: Option<Wainscot>,
    pub openings: Option<Vec<Opening>>,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Wainscot {
    pub height: f64,
    pub color: Option<String>,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Opening {
    pub r#type: OpeningType,
    pub wall: Wall,
    /// Its middle: how far to the right on the back and the front wall, and how far towards the front on the others.
    pub at: f64,
    pub width: f64,
    pub height: f64,
    /// How high its bottom is. A door has none.
    pub sill: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OpeningType {
    Window,
    Door,
}

/// As seen from the front, where the camera usually is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Wall {
    Back,
    Front,
    Left,
    Right,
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
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrevisAsset {
    pub id: String,
    pub name: String,
    pub source: PrevisSource,
    /// The middle of a shape or a picture, and where a person stands. With a `place` that says where it goes, it is how
    /// far from there, and can be left out.
    pub position: Option<Point>,
    /// Around each axis, in degrees.
    pub rotation: Option<Point>,
    pub scale: Option<Point>,
    pub place: Option<Placement>,
}

/// Where something is, by what is there already: the ids of things before it in the list, so nothing goes in a circle.
/// Left and right are as seen from the front.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    pub on: Option<String>,
    pub left_of: Option<String>,
    pub right_of: Option<String>,
    pub in_front_of: Option<String>,
    pub behind: Option<String>,
    /// What it is turned to: any other thing, or `camera`.
    pub facing: Option<String>,
    /// How far apart they are, in meters.
    pub gap: Option<f64>,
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
    /// A person with joints, 1.78 meters tall. A `walk` goes on in the direction they face.
    Mannequin {
        motion: Option<Motion>,
        color: Option<String>,
    },
    /// Soft smoke or light that comes from one place.
    Particles {
        effect: ParticleEffect,
        color: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Motion {
    Idle,
    Walk,
    Sit,
    Reach,
    Wave,
    Jump,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ParticleEffect {
    Smoke,
    Exhaust,
    Fire,
    Magic,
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

/// The input of a `postfx` job. The first `source` of the stack is the picture or the clip that it is about, and what
/// comes out is as large and as long as that.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostFxInput {
    pub stack: FxStack,
    /// Where the effects are: the first frame, and the first one after them. Without it, all of the clip. Every other
    /// frame stays as it was.
    pub range: Option<[u32; 2]>,
    /// `normal` when it isn't there. The others make a clip to look at, and nothing in the film gets it.
    pub preview: Option<FxPreview>,
    /// The take that is put right. It stays as it is, and its shot gets another one.
    pub take_id: Option<Uuid>,
    /// The shot that gets a new take.
    pub shot_id: Option<Uuid>,
    /// The cut and the section whose picture it is. The worker changes neither.
    pub cut_id: Option<Uuid>,
    pub section_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FxPreview {
    Normal,
    /// Before and after in one picture, with a line that goes from side to side.
    SplitWipe,
    /// Only the frames with effects, at half their speed.
    SlowMo,
}

/// What a `postfx` job answers with. Without an `asset_id` nothing was made, and `low_confidence_frames` says where the
/// director has to show ALM the logo.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostFxResult {
    pub asset_id: Option<Uuid>,
    /// Which effects these are, over which frames, by `fxStackHash()` in `engines/postfx/hash.ts`.
    pub fx_stack_hash: String,
    /// It was worked out without the graphics card.
    pub used_cpu_fallback: Option<bool>,
    /// Frames in which a logo was lost, in order.
    pub low_confidence_frames: Option<Vec<u32>>,
    /// The take that was made for it.
    pub new_take_id: Option<Uuid>,
    /// The same as `asset_id`, when that is only something to look at.
    pub preview_asset_id: Option<Uuid>,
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

/// `input` is the id of a node, and so is a `mask`: the effect is where that one is bright.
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
        /// The red ring that film has around bright things.
        halation: Option<f64>,
        /// How far the light spreads, as a share of the height.
        radius: Option<f64>,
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
        mask: Option<String>,
        /// It is only in here.
        region: Option<Region>,
    },
    /// Gives everything of one color another one. What is light stays light and what is dark stays dark.
    ColorSwap {
        input: String,
        from: String,
        to: String,
        /// How far from `from` a color may be, around the circle of colors.
        tolerance: f64,
        /// How gently it ends after that.
        softness: f64,
        mask: Option<String>,
    },
    /// Turns hard steam or smoke into soft steam that drifts.
    SteamSoften {
        input: String,
        amount: f64,
        /// How large its clouds are, as a share of the height.
        scale: f64,
        seed: u32,
        mask: Option<String>,
        region: Option<Region>,
    },
    /// Sparks, embers or magic that fly up from the bottom of the `region` and fall again.
    Sparks {
        input: String,
        count: u32,
        speed: f64,
        color: String,
        glow: f64,
        seed: u32,
        region: Option<Region>,
    },
    /// Puts a picture on something flat that moves, in place of what is on it now.
    LogoRepair {
        input: String,
        /// The picture. Where it is clear, the thing under it shows without its old words.
        asset_id: Uuid,
        /// Where it is at some frames, in order. ALM follows it in between.
        pins: Vec<Pin>,
        /// How much of the light, the blur and the grain of the clip it takes on.
        shading: f64,
        blur: f64,
        grain: f64,
        /// Whether what passes in front of it stays in front. It does, without this.
        occlusion: Option<bool>,
        /// How sure ALM has to be of where it is, in every frame.
        confidence: Option<f64>,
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

/// A part of the picture, as shares of it.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Region {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Where something flat is in one frame of the clip.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Pin {
    pub frame: u32,
    /// Its corners as shares of the picture, right and down: top left, top right, bottom right, bottom left.
    pub corners: [[f64; 2]; 4],
}

/// The input of an `inspect` job: pictures, scenes of the job's film, or both.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectInput {
    pub asset_ids: Option<Vec<Uuid>>,
    /// The scenes that are checked before anybody shoots them: their stills, and whether those still go together.
    pub scene_ids: Option<Vec<Uuid>>,
    /// What to look for. Without it, whatever is plainly wrong.
    pub question: Option<String>,
    /// A model on this machine that looks at them. Without one they are only measured.
    pub provider: Option<String>,
}

/// What an `inspect` job answers with. Nothing in it changes a scene, a still or a take.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectResult {
    /// In the order of the film. Empty when nothing is wrong.
    pub findings: Vec<InspectFinding>,
    /// What each scene looked like when it was checked, by `sceneMark()` in `apps/web/src/production/scene-mark.ts`.
    pub marks: Option<BTreeMap<Uuid, String>>,
    /// The model on this machine that looked at the stills, if one did.
    pub looked_by: Option<String>,
}

/// Something to see to before the shoot.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectFinding {
    /// The same finding about the same thing has the same one each time.
    pub id: String,
    pub code: InspectCode,
    pub severity: Severity,
    /// A sentence or two for the director.
    pub message: String,
    pub scene_id: Option<Uuid>,
    pub beat_id: Option<Uuid>,
    pub asset_id: Option<Uuid>,
    pub fix: Option<InspectFix>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InspectCode {
    /// Bars along the edges of a picture.
    BlackBorders,
    BlackPicture,
    WrongShape,
    TooSmall,
    Unreadable,
    /// What the solver said about the shot in 3D.
    OutOfFrame,
    CameraInWall,
    CameraInThing,
    OutsideRoom,
    /// The shot in 3D isn't the one that was filmed.
    OldPrevis,
    MissingKeyframe,
    /// It was drawn before something that it follows changed.
    StaleStill,
    /// It was drawn without what it should follow.
    LooseStill,
    MissingStill,
    /// A line has only a rough frame of the 3D clip.
    UnstyledBeat,
    /// What a model on this machine saw.
    PlaceDrift,
    CastDrift,
    OtherFlaw,
    /// Nobody could look at the stills. They were measured all the same.
    NotLookedAt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    Error,
    Warn,
    Info,
}

/// What one press does about it. The page does it, and only when the director presses.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectFix {
    pub kind: FixKind,
    pub label: String,
    pub scene_id: Option<Uuid>,
    pub beat_id: Option<Uuid>,
    pub shot_id: Option<Uuid>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FixKind {
    /// Draws a still again after the first one of its set, as a new take.
    Rechain,
    /// Films the shot in 3D again, with a frame for each line.
    AddKeyframe,
    RerenderPrevis,
    /// Draws a still that follows nothing.
    Redraw,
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
        read::<PrevisInput>("previs", input)?.check()?;
    } else if r#type == JobType::PostFx {
        // The worker takes nothing for a field that isn't there, and would only find that out later.
        hold(
            !input.values().any(has_null),
            "Leave a field of `postfx` out instead of sending null.",
        )?;
        read::<PostFxInput>("postfx", input)?.check()?;
    } else if r#type == JobType::Inspect {
        read::<InspectInput>("inspect", input)?.check()?;
    }
    Ok(())
}

/// Refuses what the worker says that a job of the ALM Engine came to, when the page couldn't read it. Any other passes.
pub fn check_result(r#type: JobType, result: Option<&Fields>) -> Result<(), Refusal> {
    if r#type != JobType::PostFx {
        return Ok(());
    }
    let result = result.cloned().unwrap_or_default();
    hold(
        !result.values().any(has_null),
        "Leave a field of what `postfx` came to out instead of sending null.",
    )?;
    read::<PostFxResult>("result", &result)?.check()
}

/// Whether there is a null in here, however deep.
fn has_null(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::Array(all) => all.iter().any(has_null),
        Value::Object(all) => all.values().any(has_null),
        Value::Bool(_) | Value::Number(_) | Value::String(_) => false,
    }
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

/// Whether they are some of the shot's frames, each once and in order.
fn are_frames(frames: &[u32], shot: &ShotSpec) -> bool {
    frames.len() <= MOST_KEYFRAMES
        && frames.is_sorted_by(|one, next| one < next)
        && frames.last().is_none_or(|last| *last < shot.frames)
}

impl PrevisInput {
    fn check(&self) -> Result<(), Refusal> {
        self.spec.check()?;
        let passes = self.passes.as_deref().unwrap_or_default();
        let is_new = |(at, pass): (usize, &Pass)| !passes.iter().take(at).any(|one| one == pass);
        hold(
            passes.iter().enumerate().all(is_new),
            "Each pass of a previs is asked for once.",
        )?;
        let frames = self.keyframe_frames.as_deref().unwrap_or_default();
        hold(
            are_frames(frames, &self.spec.shot),
            "A previs keeps up to 100 of its own frames as pictures, each once and in order.",
        )
    }
}

impl ScenePrevis {
    pub(crate) fn check(&self) -> Result<(), Refusal> {
        self.spec.check()?;
        let frames = self.keyframe_frames.as_deref().unwrap_or_default();
        let pictures = self.keyframe_asset_ids.as_deref().unwrap_or_default();
        hold(
            frames.len() == pictures.len() && frames.is_sorted_by(|one, next| one < next),
            "A previs has one picture for each frame it kept.",
        )
    }

    /// Every file that it shows or is made with.
    pub(crate) fn files(&self) -> impl Iterator<Item = Uuid> {
        let made = [self.asset_id, self.clay_asset_id, self.depth_asset_id];
        let pictures = self.spec.assets.iter().filter_map(|one| match one.source {
            PrevisSource::Picture { asset_id } => Some(asset_id),
            PrevisSource::Shape { .. }
            | PrevisSource::Mannequin { .. }
            | PrevisSource::Particles { .. } => None,
        });
        let kept = self.keyframe_asset_ids.iter().flatten().copied();
        made.into_iter().flatten().chain(kept).chain(pictures)
    }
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
        self.check_places()?;
        let subject = self.shot.framing.as_ref();
        let subject = subject.and_then(|framing| framing.subject.as_ref());
        hold(
            subject.is_none_or(|id| self.assets.iter().any(|asset| asset.id == *id)),
            "The camera is on something that is in the previs.",
        )?;
        self.room.as_ref().map_or(Ok(()), Room::check)?;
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

    fn check_places(&self) -> Result<(), Refusal> {
        let mut before = BTreeSet::new();
        for asset in &self.assets {
            let is_other = |id: &String| {
                *id == CAMERA || *id != asset.id && self.assets.iter().any(|one| one.id == *id)
            };
            let place = asset.place.as_ref();
            hold(
                asset.position.is_some() || place.is_some_and(Placement::says_where),
                "Each thing in a previs needs a `position`, or a `place` that says where it goes.",
            )?;
            if let Some(place) = place {
                place.check()?;
                hold(
                    place.next_to().all(|id| before.contains(id)),
                    "A `place` goes by things that come before it in the list.",
                )?;
                hold(
                    place.facing.as_ref().is_none_or(is_other),
                    "A thing faces another one, or the `camera`.",
                )?;
            }
            before.insert(&asset.id);
        }
        Ok(())
    }
}

impl Placement {
    /// The things that it is next to.
    fn next_to(&self) -> impl Iterator<Item = &String> {
        let all = [
            &self.on,
            &self.left_of,
            &self.right_of,
            &self.in_front_of,
            &self.behind,
        ];
        all.into_iter().flatten()
    }

    fn says_where(&self) -> bool {
        self.next_to().next().is_some()
    }

    fn check(&self) -> Result<(), Refusal> {
        let has_both = self.left_of.is_some() && self.right_of.is_some()
            || self.in_front_of.is_some() && self.behind.is_some();
        hold(
            !has_both && (self.says_where() || self.facing.is_some()),
            "A `place` names something, and never both sides at once.",
        )?;
        let gap = self.gap.unwrap_or_default();
        hold(
            (0.0..=WIDEST_GAP).contains(&gap),
            "Two things in a previs are 0 to 50 meters apart.",
        )
    }
}

impl Room {
    fn check(&self) -> Result<(), Refusal> {
        let sides = [self.width, self.depth, self.height];
        hold(
            sides.iter().all(|side| ROOM_SIDES.contains(side)),
            "A room is 1 to 100 meters wide, deep and high.",
        )?;
        let panels = self.wainscot.as_ref().map(|panels| panels.height);
        hold(
            panels.is_none_or(|height| height > 0.0 && height < self.height),
            "The panels on a wall end below the ceiling.",
        )?;
        let openings = self.openings.as_deref().unwrap_or_default();
        hold(
            openings.len() <= MOST_OPENINGS && openings.iter().all(|one| self.has_room_for(one)),
            "A room has up to 20 windows and doors, each inside its wall, and a door stands on the floor.",
        )?;
        let is_alone = |(at, one): (usize, &Opening)| {
            let mut before = openings.iter().take(at);
            !before.any(|other| one.is_over(other))
        };
        hold(
            openings.iter().enumerate().all(is_alone),
            "The windows and doors of a room don't lie over each other.",
        )
    }

    fn has_room_for(&self, opening: &Opening) -> bool {
        let wall = match opening.wall {
            Wall::Back | Wall::Front => self.width,
            Wall::Left | Wall::Right => self.depth,
        };
        let sill = opening.sill();
        let is_on_floor = opening.r#type == OpeningType::Window || sill == 0.0;
        opening.width > 0.0
            && opening.height > 0.0
            && sill >= 0.0
            && is_on_floor
            && opening.at.abs() + opening.width / 2.0 <= wall / 2.0
            && sill + opening.height <= self.height
    }
}

impl Opening {
    fn sill(&self) -> f64 {
        self.sill.unwrap_or_default()
    }

    fn is_over(&self, other: &Self) -> bool {
        self.wall == other.wall
            && (self.at - other.at).abs() < f64::midpoint(self.width, other.width)
            && self.sill() < other.sill() + other.height
            && other.sill() < self.sill() + self.height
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
        let lens = self.framing.as_ref().and_then(|framing| framing.lens);
        hold(
            lens.is_none_or(|lens| LENSES.contains(&lens)),
            "The lens of a previs is 24 to 85 mm.",
        )?;
        let Some(camera) = &self.camera else {
            return hold(
                self.framing.is_some(),
                "A previs needs a `camera`, or a `framing` to find one.",
            );
        };
        let is_first = camera.first().is_some_and(|key| key.at == 0);
        let are_in_order = camera.is_sorted_by(|one, next| one.at < next.at);
        let is_inside = camera.last().is_some_and(|key| key.at < self.frames);
        hold(
            is_first && are_in_order && is_inside,
            "The camera needs a place at frame 0, and any others after it in order, before the end.",
        )?;
        let is_angle = |key: &CameraKey| key.fov > 0.0 && key.fov < 180.0;
        hold(
            camera.iter().all(is_angle),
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
            | Self::Sparks { input, .. }
            | Self::LogoRepair { input, .. }
            | Self::Wgsl { input, .. } => vec![input],
            Self::Blend {
                input, over, mask, ..
            } => [Some(input), Some(over), mask.as_ref()]
                .into_iter()
                .flatten()
                .map(|id| &**id)
                .collect(),
            Self::ColorSwap { input, mask, .. } | Self::SteamSoften { input, mask, .. } => {
                std::iter::once(&**input).chain(mask.as_deref()).collect()
            }
        }
    }

    /// The file it reads.
    const fn file(&self) -> Option<Uuid> {
        match self {
            Self::Source { asset_id } | Self::LogoRepair { asset_id, .. } => Some(*asset_id),
            Self::Grade { .. }
            | Self::Bloom { .. }
            | Self::Grain { .. }
            | Self::Vignette { .. }
            | Self::Blend { .. }
            | Self::ColorSwap { .. }
            | Self::SteamSoften { .. }
            | Self::Sparks { .. }
            | Self::Wgsl { .. } => None,
        }
    }

    fn pins(&self) -> Option<&[Pin]> {
        if let Self::LogoRepair { pins, .. } = self {
            Some(pins)
        } else {
            None
        }
    }

    fn check(&self) -> Result<(), Refusal> {
        match self {
            Self::Bloom {
                halation, radius, ..
            } => hold(
                are_shares(&[halation.unwrap_or_default(), radius.unwrap_or_default()]),
                "The `halation` and the `radius` of a bloom are 0 to 1.",
            ),
            Self::ColorSwap {
                from,
                to,
                tolerance,
                softness,
                ..
            } => hold(
                is_color(from) && is_color(to) && are_shares(&[*tolerance, *softness]),
                "A color swap has two colors such as `#d0342c`, and a tolerance and a softness of 0 to 1.",
            ),
            Self::SteamSoften {
                amount,
                scale,
                region,
                ..
            } => hold(
                are_shares(&[*amount, *scale]) && *scale > 0.0 && is_inside(region.as_ref()),
                "Steam has an amount of 0 to 1 and a scale of up to 1, inside the picture.",
            ),
            Self::Sparks {
                count,
                speed,
                color,
                glow,
                region,
                ..
            } => hold(
                (1..=MOST_SPARKS).contains(count)
                    && (0.0..=FASTEST_SPARKS).contains(speed)
                    && is_color(color)
                    && are_shares(&[*glow])
                    && is_inside(region.as_ref()),
                "There are 1 to 2000 sparks, at a speed of 0 to 4, inside the picture.",
            ),
            Self::LogoRepair {
                pins,
                shading,
                blur,
                grain,
                confidence,
                ..
            } => {
                hold(
                    are_shares(&[*shading, *blur, *grain, confidence.unwrap_or_default()]),
                    "The shading, blur, grain and confidence of a logo are 0 to 1.",
                )?;
                hold(
                    (1..=MOST_PINS).contains(&pins.len())
                        && pins.is_sorted_by(|one, next| one.frame < next.frame)
                        && pins.iter().all(Pin::is_flat),
                    "A logo has 1 to 32 pins in order, each on a frame of its own, with four corners around it.",
                )
            }
            Self::Wgsl {
                uniforms: Some(uniforms),
                ..
            } => hold(
                uniforms.len() <= MOST_UNIFORMS && uniforms.keys().all(|name| is_name(name)),
                "A shader gets up to 32 numbers, each by a name of letters, digits and `_`.",
            ),
            Self::Source { .. }
            | Self::Grade { .. }
            | Self::Grain { .. }
            | Self::Vignette { .. }
            | Self::Wgsl { uniforms: None, .. } => Ok(()),
            Self::Blend { region, .. } => hold(
                is_inside(region.as_ref()),
                "One picture goes over another inside of it.",
            ),
        }
    }
}

fn is_name(name: &str) -> bool {
    name.len() <= LONGEST_UNIFORM
        && name.starts_with(|first: char| first.is_ascii_alphabetic())
        && name
            .bytes()
            .all(|one| one.is_ascii_alphanumeric() || one == b'_')
}

fn are_shares(all: &[f64]) -> bool {
    all.iter().all(|one| (0.0..=1.0).contains(one))
}

/// Such as `#d0342c`.
fn is_color(color: &str) -> bool {
    let digits = color.strip_prefix('#');
    digits.is_some_and(|digits| {
        digits.len() == 6 && digits.bytes().all(|digit| digit.is_ascii_hexdigit())
    })
}

fn is_inside(region: Option<&Region>) -> bool {
    region.is_none_or(|&Region { x, y, w, h }| {
        are_shares(&[x, y]) && w > 0.0 && h > 0.0 && x + w <= 1.0 && y + h <= 1.0
    })
}

impl Pin {
    /// Whether its corners go around something that somebody could see from its front.
    fn is_flat(&self) -> bool {
        let [a, b, c, d] = self.corners;
        let turns = |[one, next, last]: [[f64; 2]; 3]| {
            (next[0] - one[0]) * (last[1] - next[1]) - (next[1] - one[1]) * (last[0] - next[0])
        };
        let area = f64::midpoint(turns([a, b, c]), turns([c, d, a]));
        self.corners
            .iter()
            .flatten()
            .all(|at| PIN_PLACES.contains(at))
            && [[a, b, c], [b, c, d], [c, d, a], [d, a, b]]
                .into_iter()
                .all(|three| turns(three) > 0.0)
            && area >= SMALLEST_PIN
    }
}

impl PostFxInput {
    fn check(&self) -> Result<(), Refusal> {
        self.stack.check()?;
        let is_range = |[from, to]: [u32; 2]| from < to && to - from <= MOST_FRAMES;
        hold(
            self.range.is_none_or(is_range),
            "Effects are over 1 to 3600 frames, and the second number is the first frame after them.",
        )?;
        let is_in_range = |frame| {
            let is_in = |[from, to]: [u32; 2]| (from..to).contains(&frame);
            self.range.is_none_or(is_in)
        };
        let pins = self
            .stack
            .nodes
            .iter()
            .filter_map(|node| node.effect.pins());
        hold(
            pins.flatten().all(|pin| is_in_range(pin.frame)),
            "The pins of a logo are on frames that have the effects.",
        )?;
        hold(
            self.cut_id.is_some() == self.section_id.is_some()
                && self
                    .section_id
                    .as_ref()
                    .is_none_or(|id| !id.trim().is_empty()),
            "A `cutId` and a `sectionId` come together.",
        )
    }
}

impl PostFxResult {
    pub fn check(&self) -> Result<(), Refusal> {
        let lost = self.low_confidence_frames.as_deref();
        hold(
            is_sha256(&self.fx_stack_hash),
            "The `fxStackHash` of effects is a SHA-256.",
        )?;
        hold(
            self.asset_id.is_some() == lost.is_none()
                && lost
                    .is_none_or(|all| !all.is_empty() && all.is_sorted_by(|one, next| one < next)),
            "Effects have a file, or the frames in which the logo was lost. Never both.",
        )?;
        let is_shown = self.preview_asset_id.is_some();
        hold(
            (self.new_take_id.is_none() || self.asset_id.is_some() && !is_shown)
                && (!is_shown || self.preview_asset_id == self.asset_id),
            "Something to look at is no take.",
        )
    }
}

fn is_sha256(hash: &str) -> bool {
    let is_digit = |digit: u8| matches!(digit, b'0'..=b'9' | b'a'..=b'f');
    hash.len() == 64 && hash.bytes().all(is_digit)
}

impl FxStack {
    pub fn check(&self) -> Result<(), Refusal> {
        hold(
            self.version == VERSION && self.r#ref.number > 0,
            "This release makes version 1 of an effect stack, and counts its versions from 1.",
        )?;
        hold(
            self.nodes.len() <= MOST_NODES && are_ids(self.nodes.iter().map(|node| &*node.id)),
            "An effect stack has up to 32 nodes, each with an `id` of its own.",
        )?;
        let files: BTreeSet<_> = self
            .nodes
            .iter()
            .filter_map(|node| node.effect.file())
            .collect();
        hold(
            files.len() <= MOST_FX_FILES,
            "An effect stack reads up to 8 files.",
        )?;
        let mut before = BTreeSet::new();
        for node in &self.nodes {
            let is_there = node.effect.takes().iter().all(|id| before.contains(id));
            hold(
                is_there,
                "An effect takes only the pictures of nodes that come before it.",
            )?;
            node.effect.check()?;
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
        let (pictures, scenes) = (self.asset_ids.as_deref(), self.scene_ids.as_deref());
        let is_each_once = |all: &[Uuid]| all.iter().collect::<BTreeSet<_>>().len() == all.len();
        hold(
            pictures
                .is_none_or(|all| (1..=MOST_LOOKED_AT).contains(&all.len()) && is_each_once(all))
                && (pictures.is_some() || scenes.is_some()),
            "ALM looks at 1 to 8 pictures at once, each of them once, or at scenes.",
        )?;
        hold(
            scenes.is_none_or(|all| (1..=MOST_SCENES).contains(&all.len()) && is_each_once(all)),
            "ALM checks 1 to 500 scenes at once, each of them once.",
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

impl InspectResult {
    pub fn check(&self) -> Result<(), Refusal> {
        hold(
            self.findings.len() <= MOST_FINDINGS
                && are_ids(self.findings.iter().map(|one| &*one.id)),
            "Each finding needs an `id` of its own.",
        )?;
        let says_something = |one: &InspectFinding| {
            let label = one.fix.as_ref().map(|fix| &*fix.label);
            !one.message.trim().is_empty() && label.is_none_or(|label| !label.trim().is_empty())
        };
        hold(
            self.findings.iter().all(says_something),
            "A finding says what is wrong, and what its button does.",
        )
    }
}

impl AudioModelManifest {
    pub fn check(&self) -> Result<(), Refusal> {
        let is_pinned = |file: &ModelFile| is_sha256(&file.sha256);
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
        inspected: Vec<Answered>,
        fixed: Vec<Answered>,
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
    struct Answered {
        what: String,
        result: Value,
    }

    #[derive(Deserialize)]
    struct Refused {
        jobs: Vec<Changed>,
        inspected: Vec<Changed>,
        fixed: Vec<Changed>,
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
        for one in good.inspected {
            let read = read_strictly::<InspectResult>(&one.result).unwrap();
            assert!(read.check().is_ok(), "{}", one.what);
        }
        for one in good.fixed {
            let checked = check_result(JobType::PostFx, one.result.as_object());
            assert!(checked.is_ok(), "{}: {checked:?}", one.what);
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
        for changed in refused.inspected {
            let what = changed.what.clone();
            let of = good.inspected.iter().find(|one| one.what == changed.of);
            let result = changed.made_from(&of.expect(&what).result);
            let read = read_strictly::<InspectResult>(&result);
            assert!(read.is_err() || read.unwrap().check().is_err(), "{what}");
        }
        for changed in refused.fixed {
            let what = changed.what.clone();
            let of = good.fixed.iter().find(|one| one.what == changed.of);
            let result = changed.made_from(&of.expect(&what).result);
            let why = check_result(JobType::PostFx, result.as_object()).expect_err(&what);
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
    fn a_field_that_is_null_is_no_answer() {
        let good: Good = serde_json::from_str(GOOD).unwrap();
        for one in good.fixed {
            for field in [
                "assetId",
                "usedCpuFallback",
                "lowConfidenceFrames",
                "newTakeId",
                "previewAssetId",
            ] {
                let mut result = one.result.clone();
                result[field] = Value::Null;
                let checked = check_result(JobType::PostFx, result.as_object());
                assert!(checked.is_err(), "{} with {field}", one.what);
            }
        }
        assert!(check_result(JobType::PostFx, None).is_err());
        assert!(check_result(JobType::Previs, None).is_ok());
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
