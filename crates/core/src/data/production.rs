use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use uuid::Uuid;

use super::{Kind, Refs};
use crate::{Fields, Rank};

/// One camera setup.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shot {
    pub scene_id: Uuid,
    pub order: Rank,
    pub beat_ids: Vec<Uuid>,
    pub title: String,
    pub camera: String,
    pub prompt: String,
    pub character_ids: Vec<Uuid>,
    /// Whoever speaks in it and was taken out of the picture by hand. They aren't in the shot, so
    /// these are not references, and their lines still have their likeness checked.
    pub left_out_ids: Option<Vec<Uuid>>,
    pub set_id: Option<Uuid>,
    pub model: Option<String>,
    pub params: Fields,
    pub frames: u32,
    pub picked_take_id: Option<Uuid>,
    /// Clips that show a model what to follow, such as how somebody moves, in their order. Each is a
    /// file of the project or the studio.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub video_reference_asset_ids: Vec<Uuid>,
}

impl Shot {
    pub(super) fn refs(&self, refs: &mut Refs) {
        refs.add(Kind::Scene, [self.scene_id]);
        refs.add(Kind::Beat, self.beat_ids.iter().copied());
        refs.add(Kind::Character, self.character_ids.iter().copied());
        refs.add(Kind::Set, self.set_id);
        refs.add(Kind::Take, self.picked_take_id);
        refs.add(Kind::Asset, self.video_reference_asset_ids.iter().copied());
    }
}

/// One attempt at a shot.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Take {
    pub shot_id: Uuid,
    pub number: u32,
    pub asset_id: Option<Uuid>,
    pub job_id: Option<Uuid>,
    pub recipe: Recipe,
    pub status: TakeStatus,
    pub reason: Option<String>,
    /// What ALM thinks of it, until the director has looked himself.
    pub critic: Option<Critic>,
}

/// What a critic made of a finished take. It is a suggestion, so a pick always goes before it.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Critic {
    /// One short sentence.
    pub why: String,
    /// The take that came out better. This one stays out of the film for as long as that one is there.
    pub better_take_id: Option<Uuid>,
    /// How far into it the moment is over. A clip often runs on.
    pub until_ms: Option<u32>,
    /// Something in it is wrong, and `why` says what.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_wrong: bool,
}

impl Take {
    pub(super) fn refs(&self, refs: &mut Refs) {
        refs.add(Kind::Shot, [self.shot_id]);
        refs.add(Kind::Asset, self.asset_id);
        refs.add(Kind::Job, self.job_id);
        refs.add(Kind::Asset, self.recipe.reference_asset_ids.iter().copied());
    }

    /// Only the verdict may change, and an empty result may be filled in once.
    pub(crate) fn may_become(&self, after: &Self) -> bool {
        self.shot_id == after.shot_id
            && self.number == after.number
            && self.recipe == after.recipe
            && (self.asset_id.is_none() || self.asset_id == after.asset_id)
            && (self.job_id.is_none() || self.job_id == after.job_id)
    }
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recipe {
    pub provider: String,
    pub model: String,
    pub prompt: String,
    pub params: Fields,
    pub reference_asset_ids: Vec<Uuid>,
    pub cost_centicredits: Option<u64>,
    /// What a take was asked to say, as the script had it then. Nothing says so for one from before
    /// this was written down.
    pub lines: Option<Vec<SpokenLine>>,
}

impl Recipe {
    /// The pictures that only showed how everything is made. They are the last ones, and `params.look` counts them.
    /// One that also went along for somebody in the frame is there before them, and isn't one of these.
    pub fn look(&self) -> Vec<Uuid> {
        let all = &self.reference_asset_ids;
        let count = self.params.get("look").and_then(serde_json::Value::as_u64);
        let count = count.map_or(0, |count| usize::try_from(count).unwrap_or(usize::MAX));
        let (shown, look) = all.split_at(all.len().saturating_sub(count));
        let only = look.iter().filter(|one| !shown.contains(one));
        only.copied().collect()
    }
}

/// A line of the script as it was, whatever became of the beat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpokenLine {
    pub beat_id: Uuid,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TakeStatus {
    Waiting,
    Ready,
    Failed,
    Picked,
    Rejected,
}
