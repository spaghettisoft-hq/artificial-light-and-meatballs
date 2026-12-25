use std::collections::BTreeMap;
use std::num::NonZeroU32;

use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use time::OffsetDateTime;
use uuid::Uuid;

use super::{Kind, Refs};
use crate::Refusal;

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub r#type: ProjectType,
    pub title: String,
    pub idea: Option<String>,
    pub stage: Stage,
    pub workspace: Workspace,
    pub fps: u32,
    pub aspect: Aspect,
    /// How long the director wants the film to be.
    pub target_frames: Option<NonZeroU32>,
    /// The kit version it is made with. An approved film keeps it.
    pub brand_id: Option<Uuid>,
    /// The product it is filed under, when that isn't its kit's: a product's first kit version.
    pub product_id: Option<Uuid>,
    /// The campaign it is part of, in the same workspace.
    pub campaign_id: Option<Uuid>,
    /// Whom ALM took from the cast for a role in the idea, such as "the host".
    pub casting: Option<Vec<Casting>>,
    pub cover_asset_id: Option<Uuid>,
    pub main_cut_id: Option<Uuid>,
    /// What everything in it looks like, for a film whose kit doesn't say.
    pub look: Option<String>,
    /// How somebody sounds in this film before it is recorded, by their id in the cast or else by
    /// their name in small letters. It goes before the voice on their sheet, which is for every film.
    pub voices: Option<BTreeMap<String, FilmVoice>>,
    pub archived: bool,
    /// The newest thing in it that the director has had in front of him. The server keeps it beside the
    /// stored fields, because it is no edit.
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub seen_at: Option<OffsetDateTime>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Casting {
    pub role: String,
    pub character_id: Uuid,
}

/// A rough voice and how fast it speaks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilmVoice {
    pub voice_id: String,
    pub speed: f64,
}

impl Project {
    pub(super) fn check(&self) -> Result<(), Refusal> {
        for voice in self.voices.iter().flat_map(BTreeMap::values) {
            check_speed(voice.speed)?;
        }
        check_fps(self.fps)
    }

    pub(super) fn refs(&self, refs: &mut Refs) {
        refs.add(Kind::Brand, self.brand_id);
        refs.add(Kind::Campaign, self.campaign_id);
        let cast = self.casting.iter().flatten();
        refs.add(Kind::Character, cast.map(|one| one.character_id));
        refs.add(Kind::Asset, self.cover_asset_id);
        refs.add(Kind::Cut, self.main_cut_id);
    }
}

/// Slower or faster than this is no speech any more.
pub(super) fn check_speed(speed: f64) -> Result<(), Refusal> {
    if (0.5..=2.0).contains(&speed) {
        Ok(())
    } else {
        Err(Refusal::invalid(
            "A voice speaks at half to twice its own speed.",
        ))
    }
}

pub(super) fn check_fps(fps: u32) -> Result<(), Refusal> {
    if (1..=120).contains(&fps) {
        Ok(())
    } else {
        Err(Refusal::invalid(
            "Frames per second has to be between 1 and 120.",
        ))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectType {
    Commercial,
    Presentation,
    Image,
    Meme,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Idea,
    Writing,
    Board,
    Production,
    Cut,
    Review,
    Done,
}

/// Whose work something is. Projects, kits and files carry it. What is `Private` never leaves this machine, and
/// [`crate::policy`] sees to that.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Workspace {
    Studio,
    Private,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Aspect {
    #[serde(rename = "16:9")]
    Wide,
    #[serde(rename = "9:16")]
    Tall,
    #[serde(rename = "1:1")]
    Square,
    #[serde(rename = "4:5")]
    Portrait,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pitch {
    pub round: u32,
    pub writer: Writer,
    pub title: String,
    pub premise: String,
    pub lines: Vec<PitchLine>,
    pub why: String,
    pub status: PitchStatus,
    /// What the lines are made of, in order.
    pub parts: Option<Vec<PitchPart>>,
    /// Only the one script has this: the takes its lines come from.
    pub made_from: Option<Vec<Uuid>>,
    /// The names of all the parts it is going to have, before they are written.
    pub outline: Option<Vec<String>>,
    /// What of the director's idea isn't in the script, and why.
    pub left: Option<Vec<PitchLeft>>,
    /// The scenes it is being cut into, as far as they are decided. The film's own scenes come after that.
    pub scenes: Option<Vec<PitchScene>>,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PitchScene {
    pub title: String,
    pub camera: String,
    /// The ids of its lines.
    pub lines: Vec<String>,
    /// The check found something, and this one is still to be gone over once more.
    pub again: Option<bool>,
}

/// One thing that happens. Every line says which part it is in.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PitchPart {
    pub id: String,
    pub name: String,
    pub what: String,
    /// The rows of the idea it covers, such as `R5`.
    pub rows: Vec<String>,
    /// What a writer does here that the director didn't write.
    pub approach: Option<String>,
    /// The really different ways it could go.
    pub others: Option<Vec<PitchOther>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PitchOther {
    /// The id of a take, or `owner` for what he wrote.
    pub from: String,
    pub place: PitchPlace,
    pub idea: String,
    pub lines: Vec<PitchLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PitchPlace {
    /// It takes the place of the part.
    Instead,
    /// It comes after the part, which stays.
    After,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PitchLeft {
    pub text: String,
    pub why: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Writer {
    pub vendor: String,
    pub model: String,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PitchLine {
    pub id: String,
    pub speaker: Option<String>,
    pub text: String,
    pub action: Option<String>,
    pub kept: bool,
    /// The id of the part it is in.
    pub part: Option<String>,
    /// The row of the idea that a writer plays with it, such as `R5`.
    pub row: Option<String>,
    /// Whose words these are: the id of a take, `owner` or `editor`.
    pub from: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PitchStatus {
    Writing,
    Ready,
    Failed,
    Picked,
    Passed,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub url: Option<String>,
    pub asset_id: Option<Uuid>,
    pub title: String,
    pub borrow: String,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_voice_in_a_film_speaks_at_a_speed_that_is_still_speech() {
        let film = |speed: f64| -> Project {
            serde_json::from_value(json!({
                "type": "commercial", "title": "", "stage": "idea", "workspace": "studio",
                "fps": 24, "aspect": "16:9", "archived": false,
                "voices": { "kroft": { "voiceId": "bm_lewis", "speed": speed } }
            }))
            .unwrap()
        };
        assert!(film(0.85).check().is_ok());
        for speed in [0.0, 0.4, 2.5] {
            assert!(film(speed).check().is_err());
        }
    }
}
