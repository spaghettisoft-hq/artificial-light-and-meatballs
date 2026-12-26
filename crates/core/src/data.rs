//! What each kind of entity holds. `docs/protocol.md` is the contract these types follow.

pub mod cut;
pub mod library;
pub mod production;
pub mod project;
pub mod spending;
pub mod story;

use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::job::Job;
use crate::note::Note;
use crate::{Fields, Refusal, newer};

pub use cut::{Cut, CutLook};
pub use library::{Asset, Brand, Campaign, Character, Set};
pub use production::{Recipe, Shot, Take};
pub use project::{Pitch, Project, Reference};
pub use spending::Approval;
pub use story::{Beat, Scene};

/// What one kind of entity holds.
pub trait Holds {
    /// `None` when the data is of another kind.
    fn held(data: &Data) -> Option<&Self>;
}

macro_rules! kinds {
    ($($kind:ident = $name:literal),* $(,)?) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub enum Kind { $($kind),* }

        impl Kind {
            pub const ALL: &'static [Self] = &[$(Self::$kind),*];

            pub const fn name(self) -> &'static str {
                match self { $(Self::$kind => $name),* }
            }
        }

        /// An entity's fields, checked and typed by kind.
        #[derive(Debug, Clone, PartialEq)]
        pub enum Data { $($kind(Box<$kind>)),* }

        impl Data {
            pub const fn kind(&self) -> Kind {
                match self { $(Self::$kind(_) => Kind::$kind),* }
            }

            fn read(kind: Kind, fields: Fields) -> Result<Self, serde_json::Error> {
                match kind {
                    $(Kind::$kind => serde_json::from_value(Value::Object(fields)).map(Self::$kind)),*
                }
            }

            fn write(&self) -> Result<Value, serde_json::Error> {
                match self { $(Self::$kind(data) => serde_json::to_value(data)),* }
            }
        }

        $(impl Holds for $kind {
            fn held(data: &Data) -> Option<&Self> {
                if let Data::$kind(data) = data { Some(data) } else { None }
            }
        })*

        $(impl From<$kind> for Data {
            fn from(data: $kind) -> Self {
                Self::$kind(Box::new(data))
            }
        })*
    };
}

kinds! {
    Project = "project",
    Pitch = "pitch",
    Reference = "reference",
    Scene = "scene",
    Beat = "beat",
    Shot = "shot",
    Take = "take",
    Cut = "cut",
    Note = "note",
    Character = "character",
    Set = "set",
    Brand = "brand",
    Campaign = "campaign",
    Asset = "asset",
    Job = "job",
    Approval = "approval",
}

impl fmt::Display for Kind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

impl TryFrom<String> for Kind {
    type Error = Refusal;

    fn try_from(name: String) -> Result<Self, Refusal> {
        let found = Self::ALL.iter().copied().find(|kind| kind.name() == name);
        found.ok_or_else(|| Refusal::invalid(format!("ALM has no kind called `{name}`.")))
    }
}

impl Kind {
    /// The kinds this release knows. After a rollback the database may hold others, and nothing here can
    /// read those.
    pub fn names() -> Vec<&'static str> {
        Self::ALL.iter().map(|known| known.name()).collect()
    }

    /// Whether this kind makes no sense outside a project.
    pub const fn needs_project(self) -> bool {
        matches!(
            self,
            Self::Pitch
                | Self::Scene
                | Self::Beat
                | Self::Shot
                | Self::Take
                | Self::Cut
                | Self::Note
        )
    }
}

impl Data {
    /// Refuses a missing field and a value outside its range. A field from a newer release is no
    /// reason to: what is stored may have some, and [`Self::write_over`] keeps them. What a client
    /// sends is checked for those in [`crate::newer`].
    pub fn parse(kind: Kind, fields: Fields) -> Result<Self, Refusal> {
        let data = Self::read(kind, fields)
            .map_err(|error| Refusal::invalid(format!("ALM can't read this {kind}: {error}.")))?;
        data.check()?;
        Ok(data)
    }

    /// The fields in their one stored form, with empty optional fields left out.
    pub fn to_fields(&self) -> Result<Fields, Refusal> {
        match self.write() {
            Ok(Value::Object(fields)) => Ok(fields),
            Ok(_) => Err(Refusal::invalid("ALM can't store this.")),
            Err(error) => Err(Refusal::invalid(format!("ALM can't store this: {error}."))),
        }
    }

    /// The fields to store in place of `stored`, with everything there that this release doesn't
    /// know. Every edit of something stored goes through here.
    pub fn write_over(&self, stored: &Fields) -> Result<Fields, Refusal> {
        let mut fields = self.to_fields()?;
        let known = Self::rewrite(self.kind(), stored.clone())?;
        newer::keep(stored, &known, &mut fields);
        Ok(fields)
    }

    /// The fields as this release would store them.
    pub(crate) fn rewrite(kind: Kind, fields: Fields) -> Result<Fields, Refusal> {
        Self::parse(kind, fields)?.to_fields()
    }

    fn check(&self) -> Result<(), Refusal> {
        match self {
            Self::Project(project) => project.check(),
            Self::Scene(scene) => scene.check(),
            Self::Beat(beat) => beat.check(),
            Self::Cut(cut) => cut.check(),
            Self::Note(note) => note.check(),
            Self::Character(character) => character.check(),
            Self::Take(take) => take.check(),
            Self::Pitch(_)
            | Self::Reference(_)
            | Self::Shot(_)
            | Self::Set(_)
            | Self::Brand(_)
            | Self::Campaign(_)
            | Self::Asset(_)
            | Self::Job(_)
            | Self::Approval(_) => Ok(()),
        }
    }

    /// The product this is filed under. It isn't one of [`Self::refs`], because the version that
    /// names a product may be deleted.
    pub(crate) fn product(&self) -> Option<Uuid> {
        if let Self::Project(project) = self {
            project.product_id
        } else if let Self::Campaign(campaign) = self {
            Some(campaign.product_id)
        } else if let Self::Brand(brand) = self {
            brand.product_id
        } else {
            None
        }
    }

    /// Every entity this one points at.
    pub fn refs(&self) -> Vec<Ref> {
        let mut refs = Refs::default();
        match self {
            Self::Project(project) => project.refs(&mut refs),
            Self::Reference(reference) => refs.add(Kind::Asset, reference.asset_id),
            Self::Scene(scene) => scene.refs(&mut refs),
            Self::Beat(beat) => beat.refs(&mut refs),
            Self::Shot(shot) => shot.refs(&mut refs),
            Self::Take(take) => take.refs(&mut refs),
            Self::Cut(cut) => cut.refs(&mut refs),
            Self::Note(note) => note.refs(&mut refs),
            Self::Character(character) => character.refs(&mut refs),
            Self::Set(set) => {
                refs.add(Kind::Asset, set.reference_asset_ids.iter().copied());
                refs.add(Kind::Asset, set.empty_asset_id);
            }
            Self::Brand(brand) => brand.refs(&mut refs),
            Self::Campaign(campaign) => campaign.refs(&mut refs),
            Self::Pitch(_) | Self::Asset(_) | Self::Job(_) | Self::Approval(_) => {}
        }
        refs.0
    }
}

/// A pointer from one entity to another.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ref {
    pub kind: Kind,
    pub id: Uuid,
}

#[derive(Debug, Default)]
pub(crate) struct Refs(Vec<Ref>);

impl Refs {
    pub(crate) fn add(&mut self, kind: Kind, ids: impl IntoIterator<Item = Uuid>) {
        self.0.extend(ids.into_iter().map(|id| Ref { kind, id }));
    }
}

/// A part of the frame, as fractions from 0 to 1.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Area {
    pub(crate) fn check(self) -> Result<(), Refusal> {
        if [self.x, self.y, self.w, self.h]
            .iter()
            .all(|part| (0.0..=1.0).contains(part))
        {
            Ok(())
        } else {
            Err(Refusal::invalid(
                "An area of the frame has to stay inside the frame.",
            ))
        }
    }
}

/// A spot in the frame, as fractions from 0 to 1.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    pub(crate) fn check(self) -> Result<(), Refusal> {
        if [self.x, self.y]
            .iter()
            .all(|part| (0.0..=1.0).contains(part))
        {
            Ok(())
        } else {
            Err(Refusal::invalid("A focus has to stay inside the frame."))
        }
    }
}

/// A slow camera move across a picture.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Move {
    pub from: Area,
    pub to: Area,
}

impl Move {
    pub(crate) fn check(self) -> Result<(), Refusal> {
        self.from.check()?;
        self.to.check()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn parse(kind: Kind, value: Value) -> Result<Data, Refusal> {
        Data::parse(kind, serde_json::from_value(value).unwrap_or_default())
    }

    fn beat() -> Value {
        json!({
            "sceneId": "0197a000-0000-7000-8000-000000000001", "order": "a0", "line": "It’s ten p.m.",
            "action": "", "advance": { "type": "auto" }, "gapFrames": 0, "alternates": []
        })
    }

    #[test]
    fn kind_names_match_the_wire() {
        for kind in Kind::ALL {
            assert_eq!(serde_json::to_value(kind).unwrap(), json!(kind.name()));
            assert_eq!(Kind::try_from(kind.name().to_owned()).unwrap(), *kind);
        }
    }

    #[test]
    fn a_stored_beat_reads_back_the_same() {
        let data = parse(Kind::Beat, beat()).unwrap();
        assert_eq!(Value::Object(data.to_fields().unwrap()), beat());
    }

    #[test]
    fn a_missing_field_and_a_bad_value_are_refused() {
        let mut missing = beat();
        missing.as_object_mut().unwrap().remove("line");
        assert!(parse(Kind::Beat, missing).is_err());
        for (field, value) in [
            ("order", json!("not a rank!")),
            ("gapFrames", json!(-1)),
            (
                "move",
                json!({ "from": { "x": 0, "y": 0, "w": 2, "h": 1 }, "to": { "x": 0, "y": 0, "w": 1, "h": 1 } }),
            ),
        ] {
            let mut bad = beat();
            bad[field] = value;
            assert!(parse(Kind::Beat, bad).is_err(), "{field}");
        }
    }

    #[test]
    fn a_still_can_start_inside_its_move() {
        let area = json!({ "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0 });
        let cut = |part: Value| {
            let mut pan = json!({ "from": area, "to": area });
            pan.as_object_mut()
                .unwrap()
                .extend(part.as_object().unwrap().clone());
            json!({
                "name": "Cut 01", "number": 1, "status": "draft", "basis": {},
                "sections": [{
                    "type": "still", "id": "a", "frames": 24, "move": pan,
                    "assetId": "0197a000-0000-7000-8000-000000000001"
                }],
                "mix": { "tracks": [], "scores": [], "duckDb": -12.0, "targetLufs": -14.0 },
                "format": { "width": 1920, "height": 1080, "fps": 24 }
            })
        };
        for part in [
            json!({}),
            json!({ "offset": 0, "frames": 48 }),
            json!({ "offset": 48, "frames": 48 }),
        ] {
            let data = parse(Kind::Cut, cut(part.clone())).unwrap();
            assert_eq!(Value::Object(data.to_fields().unwrap()), cut(part));
        }
        for part in [
            json!({ "offset": 49, "frames": 48 }),
            json!({ "offset": 0, "frames": 0 }),
            json!({ "offset": -1, "frames": 48 }),
            json!({ "offset": 1.5, "frames": 48 }),
            json!({ "offset": 12 }),
            json!({ "frames": 48 }),
        ] {
            assert!(parse(Kind::Cut, cut(part.clone())).is_err(), "{part}");
        }
    }

    #[test]
    fn a_presentation_and_a_meme_fit_without_filler() {
        for (kind, aspect) in [("presentation", "16:9"), ("meme", "1:1")] {
            let project = json!({
                "type": kind, "title": "Untitled", "stage": "idea", "workspace": "studio",
                "fps": 24, "aspect": aspect, "archived": false
            });
            parse(Kind::Project, project).unwrap();
        }
        let mut click = beat();
        click["advance"] = json!({ "type": "cue", "label": "Next slide" });
        parse(Kind::Beat, click).unwrap();
    }
}
