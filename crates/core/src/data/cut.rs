use std::collections::BTreeMap;
use std::num::NonZeroU32;
use std::ops::Not;

use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use time::OffsetDateTime;
use uuid::Uuid;

use super::library::Rights;
use super::project::check_fps;
use super::{Area, Kind, Move, Point, Refs};
use crate::Refusal;

/// An ordered, frame-exact edit.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cut {
    pub name: String,
    pub number: u32,
    /// The cut it was made from.
    pub parent_id: Option<Uuid>,
    /// The film this is another length, shape or size of. Never another version, and it stays.
    pub version_of: Option<Uuid>,
    /// How long a shorter version should be.
    pub target_frames: Option<NonZeroU32>,
    /// Only on a Short: which part of a longer cut it was taken from, in the frames of that cut. Its later
    /// versions keep it. It only says where it came from. What plays is in `sections`, as in any other cut.
    pub clip: Option<ClipRange>,
    pub status: CutStatus,
    pub sections: Vec<Section>,
    pub mix: Mix,
    /// Words over the picture.
    pub signs: Option<Vec<Sign>>,
    /// These replace the ones made from the script.
    pub captions: Option<Vec<Caption>>,
    /// The director listened to this cut and it sounds right.
    pub sound_check: Option<SoundCheck>,
    pub render_asset_id: Option<Uuid>,
    pub format: Format,
    /// The revision of each scene this cut was made from.
    pub basis: BTreeMap<Uuid, u64>,
    /// The type and the colors its words were given when it was made. Without them they are ALM's own.
    pub look: Option<CutLook>,
}

/// A stretch of a film, up to the frame before `to_frame`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipRange {
    pub from_frame: u32,
    pub to_frame: u32,
}

/// How a brand sets words: headlines, small print and what one reads.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CutLook {
    pub head: Option<Face>,
    pub small: Option<Face>,
    pub read: Option<Face>,
    pub ground: Option<String>,
    pub ink: Option<String>,
    pub accent: Option<String>,
}

/// A typeface, with its file unless ALM brings it.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Face {
    pub family: String,
    pub asset_id: Option<Uuid>,
}

impl CutLook {
    pub(crate) fn files(&self) -> impl Iterator<Item = Uuid> + '_ {
        [&self.head, &self.small, &self.read]
            .into_iter()
            .flatten()
            .filter_map(|face| face.asset_id)
    }
}

impl Cut {
    pub(super) fn check(&self) -> Result<(), Refusal> {
        check_fps(self.format.fps)?;
        if self
            .clip
            .is_some_and(|clip| clip.from_frame >= clip.to_frame)
        {
            return Err(Refusal::invalid(
                "A Short has to end after it starts, so `toFrame` must be larger than `fromFrame`.",
            ));
        }
        for section in &self.sections {
            let (pan, focus) = match section {
                Section::Clip { focus, .. } => (None, *focus),
                Section::Still { r#move, focus, .. } => (*r#move, *focus),
                Section::Card { .. } => (None, None),
            };
            pan.map_or(Ok(()), Pan::check)?;
            focus.map_or(Ok(()), Point::check)?;
        }
        let frames = self
            .sections
            .iter()
            .map(|section| u64::from(section.frames()));
        let end: u64 = frames.sum();
        let fits = |(at, frames): (u32, u32)| u64::from(at) + u64::from(frames) <= end;
        if self.spans().all(fits) {
            Ok(())
        } else {
            Err(Refusal::invalid(
                "A sign, a caption or a stop in the music can't go past the end of the film.",
            ))
        }
    }

    /// Where everything that is laid over the film starts, and how long it stays.
    fn spans(&self) -> impl Iterator<Item = (u32, u32)> {
        let signs = self.signs.iter().flatten();
        let captions = self.captions.iter().flatten();
        let stops = self.mix.stops.iter().flatten();
        signs
            .map(|sign| (sign.at, sign.frames))
            .chain(captions.map(|caption| (caption.at, caption.frames)))
            .chain(stops.map(|stop| (stop.at, stop.frames)))
    }

    /// A render shows the cut it was made from, and the director heard the sound it had. Both go when what
    /// they were about changes, unless this edit brings a new one. `changes_unseen` says that
    /// something changed which only a newer release can read. Where a Short was taken from is neither seen nor heard.
    pub(crate) fn drop_what_is_old(&mut self, before: &Self, changes_unseen: bool) {
        let sound_changed =
            changes_unseen || self.sections != before.sections || self.mix != before.mix;
        let has_changed = sound_changed
            || self.signs != before.signs
            || self.captions != before.captions
            || self.look != before.look;
        if has_changed && self.render_asset_id == before.render_asset_id {
            self.render_asset_id = None;
        }
        if sound_changed && self.sound_check == before.sound_check {
            self.sound_check = None;
        }
    }

    /// Whether both look and sound the same. A cut with no sections plays its render.
    pub(crate) fn plays_like(&self, other: &Self) -> bool {
        self.sections == other.sections
            && self.mix == other.mix
            && self.signs == other.signs
            && self.captions == other.captions
            && self.look == other.look
            && self.format == other.format
            && (!self.sections.is_empty() || self.render_asset_id == other.render_asset_id)
    }

    pub(super) fn refs(&self, refs: &mut Refs) {
        refs.add(Kind::Cut, self.parent_id);
        refs.add(Kind::Cut, self.version_of);
        refs.add(Kind::Asset, self.render_asset_id);
        refs.add(Kind::Asset, self.look.iter().flat_map(CutLook::files));
        for section in &self.sections {
            match section {
                Section::Clip {
                    asset_id, scene_id, ..
                }
                | Section::Still {
                    asset_id, scene_id, ..
                } => {
                    refs.add(Kind::Asset, [*asset_id]);
                    refs.add(Kind::Scene, *scene_id);
                }
                Section::Card {
                    scene_id,
                    logo_asset_id,
                    font_asset_id,
                    ..
                } => {
                    refs.add(Kind::Scene, *scene_id);
                    refs.add(Kind::Asset, *logo_asset_id);
                    refs.add(Kind::Asset, *font_asset_id);
                }
            }
        }
        for track in &self.mix.tracks {
            refs.add(Kind::Asset, track.clips.iter().map(|clip| clip.asset_id));
            refs.add(
                Kind::Scene,
                track.clips.iter().filter_map(|clip| clip.scene_id),
            );
        }
        refs.add(
            Kind::Asset,
            self.mix.scores.iter().map(|score| score.asset_id),
        );
    }
}

/// `Approved` fixes the cut for good.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CutStatus {
    Draft,
    Rendering,
    Ready,
    Approved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Format {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Section {
    Clip {
        id: String,
        frames: u32,
        scene_id: Option<Uuid>,
        asset_id: Uuid,
        r#in: u32,
        fit: Fit,
        muted: bool,
        /// What stays in a narrower frame.
        focus: Option<Point>,
        /// Its first frame, held.
        #[serde(default, skip_serializing_if = "Not::not")]
        hold: bool,
    },
    Still {
        id: String,
        frames: u32,
        scene_id: Option<Uuid>,
        asset_id: Uuid,
        r#move: Option<Pan>,
        focus: Option<Point>,
    },
    /// A title, an app screen or an end card.
    Card {
        id: String,
        frames: u32,
        scene_id: Option<Uuid>,
        template: String,
        text: BTreeMap<String, String>,
        background: Option<String>,
        logo_asset_id: Option<Uuid>,
        /// An uploaded font for its words.
        font_asset_id: Option<Uuid>,
    },
}

impl Section {
    /// The scene it shows, if it says so.
    pub const fn scene(&self) -> Option<Uuid> {
        match self {
            Self::Clip { scene_id, .. }
            | Self::Still { scene_id, .. }
            | Self::Card { scene_id, .. } => *scene_id,
        }
    }

    pub const fn frames(&self) -> u32 {
        match self {
            Self::Clip { frames, .. } | Self::Still { frames, .. } | Self::Card { frames, .. } => {
                *frames
            }
        }
    }
}

/// The camera move of a still. A split leaves each part somewhere inside the move it was cut from, so
/// that it goes on at the same pace. Without `offset` and `frames` the move is as long as its section.
#[skip_serializing_none]
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Pan {
    pub from: Area,
    pub to: Area,
    /// Frames of the move that are over when the section starts.
    pub offset: Option<u32>,
    /// The length of the whole move.
    pub frames: Option<u32>,
}

impl Pan {
    fn check(self) -> Result<(), Refusal> {
        let Self { from, to, .. } = self;
        Move { from, to }.check()?;
        match (self.offset, self.frames) {
            (None, None) => Ok(()),
            (Some(offset), Some(frames)) if frames > 0 && offset <= frames => Ok(()),
            _ => Err(Refusal::invalid(
                "A part of a move needs both `offset` and `frames`, and can't start after the move ends.",
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Fit {
    Cover,
    Contain,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mix {
    pub tracks: Vec<Track>,
    pub scores: Vec<Score>,
    pub active_score_id: Option<String>,
    /// Where the music is silent.
    pub stops: Option<Vec<Stop>>,
    pub duck_db: f64,
    pub target_lufs: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stop {
    pub at: u32,
    pub frames: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sign {
    pub id: String,
    pub at: u32,
    pub frames: u32,
    pub template: String,
    pub text: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Caption {
    pub id: String,
    pub at: u32,
    pub frames: u32,
    pub text: String,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoundCheck {
    #[serde(with = "time::serde::rfc3339")]
    pub at: OffsetDateTime,
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub role: TrackRole,
    pub name: String,
    pub clips: Vec<TrackClip>,
    pub gain_db: f64,
    pub muted: bool,
    pub solo: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackRole {
    Dialogue,
    Effects,
    Music,
    Voice,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackClip {
    pub asset_id: Uuid,
    pub at: u32,
    pub r#in: u32,
    pub frames: u32,
    pub gain_db: f64,
    pub fade_in: u32,
    pub fade_out: u32,
    /// The scene this music began in, once that is out of the cut and the music plays on.
    pub scene_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Score {
    pub id: String,
    pub name: String,
    pub asset_id: Uuid,
    pub rights: Rights,
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn cut(clip: Option<Value>) -> Value {
        let mut data = json!({
            "name": "Short 1", "number": 2, "status": "draft", "basis": {},
            "sections": [{ "type": "card", "id": "a", "frames": 48, "template": "title", "text": {} }],
            "mix": { "tracks": [], "scores": [], "duckDb": -12.0, "targetLufs": -14.0 },
            "format": { "width": 1080, "height": 1920, "fps": 24 }
        });
        if let Some(clip) = clip {
            data["clip"] = clip;
        }
        data
    }

    fn read(clip: Option<Value>) -> Cut {
        serde_json::from_value(cut(clip)).unwrap()
    }

    #[test]
    fn a_short_says_which_part_of_the_film_it_is() {
        for (from, to) in [(0, 1), (240, 288), (u32::MAX - 1, u32::MAX)] {
            let range = json!({ "fromFrame": from, "toFrame": to });
            let short = read(Some(range.clone()));
            short.check().unwrap();
            assert_eq!(
                serde_json::to_value(&short).unwrap(),
                cut(Some(range)),
                "it comes back as it was sent"
            );
        }
        let whole = read(None);
        whole.check().unwrap();
        // A client from before Shorts sees no new field.
        assert!(serde_json::to_value(&whole).unwrap().get("clip").is_none());
    }

    #[test]
    fn a_short_ends_after_it_starts() {
        for (from, to) in [(0, 0), (48, 48), (48, 47), (u32::MAX, 0)] {
            let short = read(Some(json!({ "fromFrame": from, "toFrame": to })));
            let refusal = short.check().unwrap_err();
            assert_eq!(refusal.code, "invalid_data", "{from} to {to}");
        }
        for range in [
            json!({ "fromFrame": -1, "toFrame": 48 }),
            json!({ "fromFrame": 0.5, "toFrame": 48 }),
            json!({ "fromFrame": 0 }),
        ] {
            assert!(serde_json::from_value::<Cut>(cut(Some(range))).is_err());
        }
    }

    #[test]
    fn where_a_short_came_from_is_neither_seen_nor_heard() {
        let mut before = read(Some(json!({ "fromFrame": 0, "toFrame": 48 })));
        before.render_asset_id = Some(Uuid::nil());
        let mut after = before.clone();
        after.clip = Some(ClipRange {
            from_frame: 12,
            to_frame: 60,
        });
        after.drop_what_is_old(&before, false);
        assert_eq!(after.render_asset_id, before.render_asset_id);
        assert!(after.plays_like(&before));

        after.sections.clear();
        after.drop_what_is_old(&before, false);
        assert_eq!(after.render_asset_id, None);
        assert_eq!(
            after.clip.unwrap().from_frame,
            12,
            "an edit keeps the range"
        );
    }
}
