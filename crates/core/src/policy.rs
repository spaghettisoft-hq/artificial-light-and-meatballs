//! What may leave the building. Every step that sends something out asks [`check`] first.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::data::cut::{Score, Section};
use crate::data::library::{Asset, Character, Likeness, Rights, Voice, VoiceEngine};
use crate::data::{Cut, Data, Kind, Recipe};
use crate::job::JobType;
use crate::providers::{self, Locality};
use crate::{Fields, Refusal};

/// Where a step sends things.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Destination {
    /// Our own machines, and files only the director sees.
    Inside,
    /// A provider or a model that somebody else runs.
    Outside(String),
    /// Anyone.
    Public,
}

impl Destination {
    /// Where a provider is, by the registry. Somebody who isn't in it is outside.
    pub fn of(provider: &str) -> Self {
        match providers::locality_of(provider) {
            Locality::Loopback => Self::Inside,
            Locality::Outside => Self::Outside(providers::label_of(provider).to_owned()),
        }
    }
}

/// Everything a step would send, or show.
#[derive(Debug, Clone, Default)]
pub struct Parcel {
    pub characters: Vec<(Uuid, Character)>,
    /// The line that brought somebody here by its speaker's name alone.
    pub named: BTreeMap<Uuid, Said>,
    pub assets: Vec<(Uuid, Asset)>,
}

/// A line, and who the script says says it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Said {
    pub speaker: String,
    pub line: String,
}

impl std::fmt::Display for Said {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        const LONGEST: usize = 40;
        let line = self.line.trim();
        let start: String = line.chars().take(LONGEST).collect();
        let more = if start.len() < line.len() { "…" } else { "" };
        if line.is_empty() {
            write!(f, "A silent line says {}", self.speaker.trim())
        } else {
            write!(f, "The line “{start}{more}” says {}", self.speaker.trim())
        }
    }
}

/// One reason something has to stay. `message` is a plain sentence that names the thing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    pub code: &'static str,
    pub message: String,
    pub kind: Kind,
    /// `None` when the whole project is the problem.
    pub id: Option<Uuid>,
}

/// Who may hear the result of an export.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Audience {
    Private,
    Public,
}

/// Where a job sends what it works on. Input that can't be read counts as going outside.
pub fn destination(r#type: JobType, input: &Fields) -> Destination {
    let outside = || Destination::Outside("an outside model".to_owned());
    match r#type {
        // An icon job reads an address that the director typed, and sends nothing of ours to it.
        // His voice is turned into text by a model on our own machine.
        JobType::Derive | JobType::Render | JobType::Icon | JobType::Transcribe => {
            Destination::Inside
        }
        JobType::Export => match read(input, "audience") {
            Some(Audience::Private) => Destination::Inside,
            Some(Audience::Public) | None => Destination::Public,
        },
        JobType::Voice => match read::<Voice>(input, "voice").map(|voice| voice.engine) {
            Some(VoiceEngine::Scratch) => Destination::Inside,
            Some(VoiceEngine::Provider(provider)) => Destination::of(&provider),
            None => outside(),
        },
        JobType::Draw | JobType::Generate => match read::<Recipe>(input, "recipe") {
            Some(recipe) => Destination::of(&recipe.provider),
            None => outside(),
        },
        JobType::Pitch
        | JobType::Write
        | JobType::Crew
        | JobType::Notes
        | JobType::Panel
        | JobType::Place
        | JobType::Produce
        | JobType::Mockup
        | JobType::Develop
        | JobType::Kit
        | JobType::Proof
        | JobType::Quote => outside(),
    }
}

/// Everything that keeps this parcel here, and nothing when it may go.
///
/// Blocked people and files stay here. The public gets only cleared files and people who agreed or whose parody he signed off.
pub fn check(to: &Destination, parcel: &Parcel) -> Vec<Problem> {
    if *to == Destination::Inside {
        return Vec::new();
    }
    let public = *to == Destination::Public;
    let mut problems = Vec::new();
    problems.extend(parcel.characters.iter().filter_map(|(id, character)| {
        check_character(*id, character, parcel.named.get(id), public)
    }));
    problems.extend(
        parcel
            .assets
            .iter()
            .filter_map(|(id, asset)| check_asset(*id, asset, public)),
    );
    problems
}

/// The ids of everything that goes along with this one.
///
/// A cut brings what somebody watching it sees and hears, but not its own render. A beat, a shot and a take don't bring
/// their whole scene, a person doesn't bring the pictures nobody
/// chose, and a kit doesn't bring its icon, its cast and places, the pictures of its product and its look, or the version before it. A drawing that
/// uses such a picture names it itself.
pub fn brings(data: &Data) -> Vec<Uuid> {
    if let Data::Cut(cut) = data {
        return shown_and_heard(cut);
    }
    if let Data::Character(person) = data {
        return pointed_at(&Data::from(person.as_chosen()));
    }
    if let Data::Brand(kit) = data {
        let mut look = kit.clone();
        look.icon_asset_id = None;
        look.product_asset_ids = None;
        look.look_asset_ids = None;
        look.cast_ids = None;
        look.place_ids = None;
        return pointed_at(&Data::Brand(look));
    }
    if let Data::Set(place) = data
        && place.empty_asset_id.is_some()
    {
        // Each drawing says for itself which picture of the place it was made from.
        let mut place = place.clone();
        place.empty_asset_id = None;
        return brings(&Data::from(*place));
    }
    if let Data::Asset(asset) = data {
        return asset.made_from.clone().unwrap_or_default();
    }
    pointed_at(data)
}

fn pointed_at(data: &Data) -> Vec<Uuid> {
    let brings_scene = data.kind() == Kind::Note;
    data.refs()
        .into_iter()
        .filter(|wanted| {
            let is_apart =
                wanted.kind == Kind::Brand || wanted.kind == Kind::Scene && !brings_scene;
            !matches!(data.kind(), Kind::Project | Kind::Campaign) && !is_apart
        })
        .map(|wanted| wanted.id)
        .collect()
}

fn shown_and_heard(cut: &Cut) -> Vec<Uuid> {
    let shown = cut.sections.iter().flat_map(|section| {
        let files = match section {
            Section::Clip { asset_id, .. } | Section::Still { asset_id, .. } => {
                [Some(*asset_id), None, None]
            }
            Section::Card {
                background,
                logo_asset_id,
                font_asset_id,
                ..
            } => [
                background.as_ref().and_then(|asset| asset.parse().ok()),
                *logo_asset_id,
                *font_asset_id,
            ],
        };
        files.into_iter().flatten().chain(section.scene())
    });
    let heard = cut.mix.tracks.iter().filter(|track| !track.muted);
    let clips = heard.flat_map(|track| track.clips.iter().map(|clip| clip.asset_id));
    let score = playing(cut).map(|score| score.asset_id);
    let type_files = cut.look.iter().flat_map(crate::data::CutLook::files);
    shown.chain(clips).chain(score).chain(type_files).collect()
}

/// The score that plays in a cut. It may claim stricter rights than its file has.
pub fn playing(cut: &Cut) -> Option<&Score> {
    let active = cut.mix.active_score_id.as_ref()?;
    cut.mix.scores.iter().find(|score| score.id == *active)
}

/// Somebody or something that goes nowhere, however it got there.
pub fn is_blocked(data: &Data) -> bool {
    if let Data::Character(person) = data {
        return person.likeness == Likeness::Blocked;
    }
    matches!(data, Data::Asset(asset) if asset.rights == Rights::Blocked)
}

/// The same check as one refusal, for steps that stop at the first look.
pub fn allow(to: &Destination, parcel: &Parcel) -> Result<(), Refusal> {
    let problems = check(to, parcel);
    let Some(first) = problems.first() else {
        return Ok(());
    };
    let sentences: Vec<&str> = problems
        .iter()
        .map(|problem| problem.message.as_str())
        .collect();
    Err(Refusal::new(first.code, sentences.join(" ")))
}

fn check_character(
    id: Uuid,
    character: &Character,
    said: Option<&Said>,
    public: bool,
) -> Option<Problem> {
    let name = &character.name;
    let (code, message) = match (character.likeness, said) {
        (Likeness::Blocked, Some(said)) => (
            "likeness_blocked",
            format!(
                "{said}, and {name} is blocked. Change the speaker's name if it is somebody else."
            ),
        ),
        (Likeness::Blocked, None) => (
            "likeness_blocked",
            format!("{name}'s likeness is blocked, so ALM can't use it here."),
        ),
        (Likeness::ParodyPending, Some(said)) if public => (
            "parody_unsigned",
            format!(
                "{said}, and {name} is a parody nobody has signed off. Sign it off in the \
                 library, or change the speaker's name if it is somebody else."
            ),
        ),
        (Likeness::ParodyPending, None) if public => (
            "parody_unsigned",
            format!("{name} is a parody nobody has signed off. Sign it off in the library first."),
        ),
        (
            Likeness::ParodyPending
            | Likeness::Fictional
            | Likeness::Consented
            | Likeness::ParodySigned,
            _,
        ) => return None,
    };
    Some(Problem {
        code,
        message,
        kind: Kind::Character,
        id: Some(id),
    })
}

fn check_asset(id: Uuid, asset: &Asset, public: bool) -> Option<Problem> {
    let name = &asset.name;
    let (code, message) = match asset.rights {
        Rights::Blocked => (
            "rights_blocked",
            format!("“{name}” is blocked, so ALM can't use it here. Swap it for another file."),
        ),
        Rights::Temp if public => (
            "rights_temp",
            format!("“{name}” is only a temporary stand-in. Replace it or clear its rights."),
        ),
        Rights::Unknown if public => (
            "rights_unknown",
            format!("Nobody has said whether we may use “{name}”. Set its rights in the library."),
        ),
        Rights::Temp | Rights::Unknown | Rights::Cleared => return None,
    };
    Some(Problem {
        code,
        message,
        kind: Kind::Asset,
        id: Some(id),
    })
}

fn read<T: serde::de::DeserializeOwned>(input: &Fields, field: &str) -> Option<T> {
    serde_json::from_value(input.get(field)?.clone()).ok()
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn fields(value: Value) -> Fields {
        serde_json::from_value(value).unwrap()
    }

    fn asset(rights: Rights) -> (Uuid, Asset) {
        let data = json!({
            "sha256": "0".repeat(64), "name": "track.mp3", "mime": "audio/mpeg", "bytes": 1,
            "media": "audio", "rights": rights, "origin": "upload", "silentOnly": false,
            "workspace": "studio", "tags": [], "derived": {}
        });
        (Uuid::nil(), serde_json::from_value(data).unwrap())
    }

    fn character(likeness: Likeness) -> (Uuid, Character) {
        let data = json!({
            "name": "Gail", "description": "", "notes": [], "wardrobe": "", "mannerisms": "",
            "referenceAssetIds": [], "likeness": likeness
        });
        (Uuid::nil(), serde_json::from_value(data).unwrap())
    }

    fn codes(to: &Destination, parcel: &Parcel) -> Vec<&'static str> {
        check(to, parcel)
            .iter()
            .map(|problem| problem.code)
            .collect()
    }

    fn provider() -> Destination {
        Destination::Outside("higgsfield".to_owned())
    }

    #[test]
    fn jobs_say_where_they_send_things() {
        let to = |r#type, input| destination(r#type, &fields(input));
        let voice =
            |engine: &str| json!({ "voice": { "engine": engine, "voiceId": "a", "speed": 1.0 } });
        assert_eq!(to(JobType::Derive, json!({})), Destination::Inside);
        assert_eq!(to(JobType::Transcribe, json!({})), Destination::Inside);
        assert_eq!(to(JobType::Voice, voice("scratch")), Destination::Inside);
        assert_ne!(to(JobType::Voice, json!({})), Destination::Inside);
        assert_ne!(to(JobType::Panel, json!({})), Destination::Inside);
        let export = |audience: &str| json!({ "audience": audience });
        assert_eq!(to(JobType::Export, export("private")), Destination::Inside);
        assert_eq!(to(JobType::Export, export("public")), Destination::Public);
        assert_eq!(to(JobType::Export, json!({})), Destination::Public);
    }

    #[test]
    fn the_registry_says_who_is_outside() {
        let to = |r#type, input| destination(r#type, &fields(input));
        let voice =
            |engine: &str| json!({ "voice": { "engine": engine, "voiceId": "a", "speed": 1.0 } });
        let outside = |who: &str| Destination::Outside(who.to_owned());
        assert_eq!(
            to(JobType::Voice, voice("elevenlabs")),
            outside("ElevenLabs")
        );
        assert_eq!(to(JobType::Voice, voice("lmstudio")), Destination::Inside);
        assert_eq!(to(JobType::Voice, voice("nobody")), outside("nobody"));
        let draw = |provider: &str| {
            json!({ "recipe": { "provider": provider, "model": "m", "prompt": "", "params": {},
                "referenceAssetIds": [] } })
        };
        for r#type in [JobType::Draw, JobType::Generate] {
            assert_eq!(to(r#type, draw("ollama")), Destination::Inside);
            assert_eq!(to(r#type, draw("fal")), outside("fal.ai"));
            assert_eq!(to(r#type, draw("nobody")), outside("nobody"));
            assert_ne!(to(r#type, json!({})), Destination::Inside);
        }
    }

    #[test]
    fn a_blocked_person_or_file_goes_nowhere() {
        let parcel = Parcel {
            characters: vec![
                character(Likeness::Blocked),
                character(Likeness::ParodyPending),
            ],
            assets: vec![
                asset(Rights::Blocked),
                asset(Rights::Temp),
                asset(Rights::Unknown),
                asset(Rights::Cleared),
            ],
            ..Parcel::default()
        };
        assert_eq!(
            codes(&provider(), &parcel),
            ["likeness_blocked", "rights_blocked"]
        );
        assert_eq!(
            codes(&Destination::Public, &parcel),
            [
                "likeness_blocked",
                "parody_unsigned",
                "rights_blocked",
                "rights_temp",
                "rights_unknown"
            ]
        );
        assert!(check(&Destination::Inside, &parcel).is_empty());
        let refusal = allow(&Destination::Public, &parcel).unwrap_err();
        assert!(refusal.message.contains("“track.mp3”") && refusal.message.contains("Gail"));
    }
}
