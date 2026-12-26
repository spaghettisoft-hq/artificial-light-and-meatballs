use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use uuid::Uuid;

use super::{Kind, Refs};
use crate::{Fields, Rank, Refusal};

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
    /// What would put it right. It is an offer, and nothing happens until the director presses it.
    pub fix: Option<Fix>,
    /// What there is to fix, in one short sentence.
    pub fix_note: Option<String>,
    /// Where in the take that is: its first frame, and the first one after it.
    pub frames: Option<[u32; 2]>,
}

/// The way to put a take right.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Fix {
    /// With effects on this machine, for nothing. The rest of the take is good.
    Postfx,
    /// With a new take, which has a price of its own.
    Regenerate,
}

impl Take {
    pub(super) fn check(&self) -> Result<(), Refusal> {
        let frames = self.critic.as_ref().and_then(|critic| critic.frames);
        if frames.is_some_and(|[from, to]| from >= to) {
            return Err(Refusal::invalid(
                "What the critic found has to end after it starts, so the second of its `frames` must be larger.",
            ));
        }
        Ok(())
    }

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

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use crate::data::{Data, Kind};

    fn written(critic: &Value) -> Result<Value, String> {
        let id = uuid::Uuid::nil();
        let take = json!({
            "shotId": id, "number": 1, "status": "ready", "critic": critic,
            "recipe": { "provider": "fake", "model": "reel", "prompt": "", "params": {}, "referenceAssetIds": [] }
        });
        let Value::Object(fields) = take else {
            return Err("it isn't an object".to_owned());
        };
        let data = Data::parse(Kind::Take, fields).map_err(|refusal| refusal.code.to_owned())?;
        let fields = data
            .to_fields()
            .map_err(|refusal| refusal.code.to_owned())?;
        Ok(fields["critic"].clone())
    }

    #[test]
    fn a_critic_says_what_would_put_a_take_right_and_where() {
        for critic in [
            json!({ "why": "Her look lands." }),
            json!({ "why": "Fine.", "fix": "postfx", "fixNote": "The lamp flickers.", "frames": [0, 1] }),
            json!({ "why": "Nobody says it.", "isWrong": true, "fix": "regenerate" }),
        ] {
            assert_eq!(written(&critic).unwrap(), critic);
        }
        for wrong in [
            json!({ "why": "", "fix": "somebody else" }),
            json!({ "why": "", "frames": [12, 12] }),
            json!({ "why": "", "frames": [12, 3] }),
            json!({ "why": "", "frames": [12] }),
            json!({ "why": "", "frames": [-1, 3] }),
        ] {
            assert_eq!(written(&wrong).unwrap_err(), "invalid_data", "{wrong}");
        }
    }
}
