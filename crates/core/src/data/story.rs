use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use uuid::Uuid;

use super::library::EndCard;
use super::{Kind, Move, Refs};
use crate::engine::ScenePrevis;
use crate::{Author, Rank, Refusal};

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    pub order: Rank,
    pub title: String,
    pub status: SceneStatus,
    pub action: String,
    pub sound: String,
    pub frame_asset_id: Option<Uuid>,
    pub set_id: Option<Uuid>,
    pub source: Option<SceneSource>,
    pub min_frames: Option<u32>,
    /// What each character wears here, when it isn't their usual outfit.
    pub outfits: Option<BTreeMap<Uuid, String>>,
    /// The other ways this scene could go. The one that is up is in its lines and not in here.
    pub ways: Option<Vec<Way>>,
    pub way: Option<WayUp>,
    /// The brand's own start or end that played here when the director approved it. An approved scene
    /// without one keeps the script's.
    pub bookend: Option<EndCard>,
    /// The scene in rough 3D, once the director has asked for that.
    pub previs: Option<ScenePrevis>,
}

/// One way a scene could go, whole, so it can take the place of the one that is up.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Way {
    pub id: String,
    /// `owner`, `editor` or the vendor of a writer.
    pub by: String,
    /// What is different, in a few words.
    pub what: String,
    pub place: super::project::PitchPlace,
    pub action: String,
    pub camera: Option<String>,
    pub lines: Vec<WayLine>,
    /// Its picture, when it had one while it was up.
    pub take_id: Option<Uuid>,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WayLine {
    pub id: String,
    pub speaker: Option<String>,
    pub text: String,
    pub action: Option<String>,
}

/// The way that is up now, and the script that all of them are from.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WayUp {
    pub id: String,
    pub by: String,
    pub pitch_id: Uuid,
    /// What is different in it, once it was one of the others.
    pub what: Option<String>,
}

impl Scene {
    pub(super) fn check(&self) -> Result<(), Refusal> {
        self.previs.as_ref().map_or(Ok(()), ScenePrevis::check)?;
        match &self.source {
            Some(source) if source.start >= source.end => Err(Refusal::invalid(
                "A scene's range has to end after it starts.",
            )),
            Some(_) | None => Ok(()),
        }
    }

    pub(super) fn refs(&self, refs: &mut Refs) {
        refs.add(Kind::Asset, self.frame_asset_id);
        refs.add(Kind::Set, self.set_id);
        refs.add(Kind::Asset, self.bookend.as_ref().and_then(EndCard::file));
        refs.add(Kind::Cut, self.source.as_ref().map(|source| source.cut_id));
        refs.add(Kind::Asset, self.previs.iter().flat_map(ScenePrevis::files));
        let dressed = self.outfits.iter().flat_map(BTreeMap::keys);
        refs.add(Kind::Character, dressed.copied());
    }
}

/// `Approved` locks the scene and its beats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SceneStatus {
    Open,
    Revise,
    Approved,
}

/// Where the scene sits in an imported film. `end` is the frame after the last one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneSource {
    pub cut_id: Uuid,
    pub start: u32,
    pub end: u32,
}

/// The smallest thing the director can point at: one line or one silent moment.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Beat {
    pub scene_id: Uuid,
    pub order: Rank,
    pub speaker: Option<String>,
    pub character_id: Option<Uuid>,
    pub line: String,
    pub action: String,
    pub advance: Advance,
    pub gap_frames: u32,
    pub frame_asset_id: Option<Uuid>,
    pub r#move: Option<Move>,
    pub gesture: Option<String>,
    pub alternates: Vec<Alternate>,
    pub voice_asset_id: Option<Uuid>,
    /// How fast this line is said, against how its speaker talks. 1 is the same.
    pub pace: Option<f64>,
    /// The line of a script it was made from. It stays when the director changes, moves or splits what is around it.
    pub from: Option<BeatFrom>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatFrom {
    pub pitch_id: Uuid,
    /// Of the script itself, or of one of its other ways.
    pub line_id: String,
}

impl Beat {
    pub(super) fn check(&self) -> Result<(), Refusal> {
        self.pace.map_or(Ok(()), super::project::check_speed)?;
        self.r#move.map_or(Ok(()), Move::check)
    }

    pub(super) fn refs(&self, refs: &mut Refs) {
        refs.add(Kind::Scene, [self.scene_id]);
        refs.add(Kind::Character, self.character_id);
        refs.add(Kind::Asset, self.frame_asset_id);
        refs.add(Kind::Asset, self.voice_asset_id);
    }
}

/// What ends a beat. A commercial moves by time and a presentation by click.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Advance {
    Frames { frames: u32 },
    Auto,
    Cue { label: Option<String> },
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Alternate {
    pub id: String,
    pub text: String,
    pub why: Option<String>,
    pub author: Author,
}
