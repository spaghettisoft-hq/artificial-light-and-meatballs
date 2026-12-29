//! What may leave the building. Every step that sends something out asks [`check`] first.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::data::cut::{Score, Section};
use crate::data::library::{Asset, Character, Likeness, Rights, Voice, VoiceEngine};
use crate::data::project::Workspace;
use crate::data::{Cut, Data, Kind, Recipe};
use crate::engine::within;
use crate::job::JobType;
use crate::providers::{self, Capability, Locality};
use crate::settings::{ProviderId, Settings};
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

    /// Where something goes that all of these get. One of them outside is enough, and so is nobody at all, because
    /// then nobody knows who gets it.
    fn of_all<'a>(providers: impl IntoIterator<Item = &'a str>) -> Self {
        let mut all = providers.into_iter().map(Self::of);
        let Some(first) = all.next() else {
            return Self::unknown();
        };
        let mut outside = std::iter::once(first).chain(all);
        outside
            .find(|to| *to != Self::Inside)
            .unwrap_or(Self::Inside)
    }

    fn unknown() -> Self {
        Self::Outside("an outside model".to_owned())
    }
}

/// Everything a step would send, or show.
#[derive(Debug, Clone, Default)]
pub struct Parcel {
    pub characters: Vec<(Uuid, Character)>,
    /// The line that brought somebody here by its speaker's name alone.
    pub named: BTreeMap<Uuid, Said>,
    pub assets: Vec<(Uuid, Asset)>,
    /// Something of a `private` workspace that is in it, or that it is for.
    pub private: Option<Private>,
}

/// Something that never leaves this machine, whoever is in it and whatever its rights are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Private {
    pub kind: Kind,
    pub id: Uuid,
    /// A film needs none, because everybody knows which one is meant.
    pub name: String,
}

impl Private {
    /// A film, a kit or a file that says so itself. Nothing else has a workspace of its own.
    pub fn of(id: Uuid, data: &Data) -> Option<Self> {
        let (workspace, name) = if let Data::Project(film) = data {
            (film.workspace, String::new())
        } else if let Data::Brand(kit) = data {
            (kit.workspace?, kit.name.clone())
        } else if let Data::Asset(file) = data {
            (file.workspace, file.name.clone())
        } else {
            return None;
        };
        (workspace == Workspace::Private).then(|| Self {
            kind: data.kind(),
            id,
            name,
        })
    }

    /// Why it stays, for somebody who wants to send it or show it to everybody.
    fn problem(&self, public: bool) -> Problem {
        let what = if self.kind == Kind::Project {
            "This film".to_owned()
        } else {
            format!("“{}”", self.name)
        };
        let end = if public {
            "so it can only be exported for yourself"
        } else {
            "so it can only use a local model on this computer"
        };
        Problem {
            code: "private_workspace",
            message: format!("{what} is in your Private workspace, {end}."),
            kind: self.kind,
            id: Some(self.id),
        }
    }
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
///
/// It goes by who does the work, and the worker is held to the answer: from a job that stays inside it asks nobody
/// outside. So a job of the writers stays only when everybody it may ask is on this machine. The others name nobody,
/// and the studio's usual models are outside. In a `private` film they have the `settings` that keep them here.
/// The ALM Engine asks nobody, so its jobs go outside as soon as their input names somebody who is.
pub fn destination(r#type: JobType, input: &Fields) -> Destination {
    match r#type {
        // An icon job reads an address that the director typed, and sends nothing of ours to it.
        // His voice is turned into text by a model on our own machine.
        JobType::Derive | JobType::Render | JobType::Icon | JobType::Transcribe => {
            Destination::Inside
        }
        JobType::Previs | JobType::PostFx | JobType::Inspect | JobType::Audio => engine_asks(input),
        JobType::Export => match read(input, "audience") {
            Some(Audience::Private) => Destination::Inside,
            Some(Audience::Public) | None => Destination::Public,
        },
        JobType::Voice => match read::<Voice>(input, "voice").map(|voice| voice.engine) {
            Some(VoiceEngine::Scratch) => Destination::Inside,
            Some(VoiceEngine::Provider(provider)) => Destination::of(&provider),
            None => Destination::unknown(),
        },
        JobType::Draw | JobType::Generate => match read::<Recipe>(input, "recipe") {
            Some(recipe) => Destination::of(&recipe.provider),
            None => Destination::unknown(),
        },
        JobType::Quote => match read::<Vec<Priced>>(input, "items") {
            Some(items) => Destination::of_all(items.iter().map(|item| &*item.recipe.provider)),
            None => Destination::unknown(),
        },
        JobType::Pitch => pitched_by(input),
        JobType::Write
        | JobType::Crew
        | JobType::Notes
        | JobType::Panel
        | JobType::Produce
        | JobType::Kit => match input.get("settings") {
            Some(settings) => Destination::of_all(Settings::read(settings).asks()),
            None => Destination::unknown(),
        },
        // It can be anybody the director could choose, also after this was asked for. Today nobody on this machine draws.
        JobType::Place | JobType::Mockup | JobType::Develop | JobType::Proof => {
            let draws = |one: &&providers::Provider| {
                one.can(Capability::Draw) && one.billing.kind.is_free()
            };
            Destination::of_all(providers::all().iter().filter(draws).map(|one| &*one.id))
        }
    }
}

/// The ALM Engine works on this machine and asks nobody. An input that names somebody outside, however deep, wants
/// something else, and so does one that names somebody in a way nobody can read. That is never taken for work that
/// stays here.
fn engine_asks(input: &Fields) -> Destination {
    let named = input.iter().map(|(name, value)| match name.as_str() {
        "provider" | "vendor" | "engine" => match value.as_str() {
            Some(who) => Destination::of(providers::canonical_id(who)),
            None => Destination::unknown(),
        },
        "recipe" if value.get("provider").is_none() => Destination::unknown(),
        "settings" => Destination::of_all(Settings::read(value).asks()),
        _ => Destination::Inside,
    });
    let deeper = input.values().flat_map(within).map(engine_asks);
    let mut all = named.chain(deeper);
    all.find(|to| *to != Destination::Inside)
        .unwrap_or(Destination::Inside)
}

#[derive(Deserialize)]
struct Priced {
    recipe: Recipe,
}

/// Who a pitch is by: the ones it names, or else the ones the director set.
fn pitched_by(input: &Fields) -> Destination {
    #[derive(Deserialize)]
    struct Writer {
        vendor: ProviderId,
    }
    let named = match input.get("writers") {
        Some(writers) => serde_json::from_value::<Vec<Writer>>(writers.clone()),
        None => Ok(Vec::new()),
    };
    let Ok(named) = named else {
        return Destination::unknown();
    };
    if !named.is_empty() {
        return Destination::of_all(named.iter().map(|writer| writer.vendor.id()));
    }
    match input.get("settings") {
        Some(settings) => {
            let settings = Settings::read(settings);
            Destination::of_all(settings.writers.iter().map(ProviderId::id))
        }
        None => Destination::unknown(),
    }
}

/// Who does what a model is needed for in a job that stays here, by the registry's id. Nobody when it needs none, and
/// then it can't ask anybody at all.
pub fn local_model(r#type: JobType, input: &Fields) -> Option<String> {
    if r#type == JobType::Inspect && destination(r#type, input) == Destination::Inside {
        return read(input, "provider");
    }
    let asks = matches!(
        r#type,
        JobType::Pitch
            | JobType::Write
            | JobType::Crew
            | JobType::Notes
            | JobType::Panel
            | JobType::Produce
            | JobType::Kit
    );
    if !asks || destination(r#type, input) != Destination::Inside {
        return None;
    }
    let here = Settings::read(input.get("settings")?).only_local()?;
    Some(here.editor.id().to_owned())
}

/// Everything that keeps this parcel here, and nothing when it may go.
///
/// Blocked people and files stay here, and so does everything of a `private` workspace. The public gets only cleared files and people who agreed or whose parody he signed off.
pub fn check(to: &Destination, parcel: &Parcel) -> Vec<Problem> {
    if *to == Destination::Inside {
        return Vec::new();
    }
    let public = *to == Destination::Public;
    let private = parcel.private.iter();
    let mut problems: Vec<Problem> = private.map(|private| private.problem(public)).collect();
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
/// chose, a shot doesn't bring the clips it asks a model to follow, and a kit doesn't bring its icon, its cast and places, the pictures of its product and its look, or the version before it. A drawing that
/// uses such a picture names it itself, and so does a take that was made after such a clip.
pub fn brings(data: &Data) -> Vec<Uuid> {
    if let Data::Cut(cut) = data {
        return shown_and_heard(cut);
    }
    if let Data::Character(person) = data {
        return pointed_at(&Data::from(person.as_chosen()));
    }
    if let Data::Shot(shot) = data {
        let mut shot = shot.clone();
        shot.video_reference_asset_ids.clear();
        return pointed_at(&Data::Shot(shot));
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
    fn whoever_is_asked_decides_whether_a_job_leaves() {
        use JobType::{Crew, Kit, Notes, Panel, Pitch, Produce, Write};
        let to = |r#type, input| destination(r#type, &fields(input));
        let set = |writers: &[&str], editor: &str| json!({ "writers": writers, "editor": editor });
        let here = set(&["ollama", "lmstudio"], "ollama");
        for r#type in [Pitch, Write, Crew, Notes, Panel, Produce, Kit] {
            let with = |settings: Value| to(r#type, json!({ "settings": settings }));
            assert_eq!(with(here.clone()), Destination::Inside, "{type:?}");
            let leaves = |settings: Value| {
                let to = with(settings);
                assert!(matches!(to, Destination::Outside(_)), "{type:?} is {to:?}");
            };
            for outside in [
                "anthropic",
                "codex",
                "google",
                "openai-api",
                "anthropic-api",
            ] {
                leaves(set(&[outside], outside));
                leaves(set(&["ollama", outside], "ollama"));
            }
            // What can't be read is what every studio starts with, and that is outside.
            leaves(set(&["nobody"], "ollama"));
            leaves(json!({ "editor": "ollama" }));
            leaves(json!("ollama"));
            assert_ne!(to(r#type, json!({})), Destination::Inside, "{type:?}");
            let model = local_model(r#type, &fields(json!({ "settings": here })));
            assert_eq!(model.as_deref(), Some("ollama"));
        }
        // Whoever only writes isn't asked for more than that, and one that is named goes before the settings.
        let writers = set(&["ollama"], "anthropic");
        assert_eq!(
            to(Pitch, json!({ "settings": writers })),
            Destination::Inside
        );
        assert_ne!(
            to(Write, json!({ "settings": writers })),
            Destination::Inside
        );
        let named = |vendor: &str| json!({ "writers": [{ "vendor": vendor, "model": "m" }], "settings": here });
        assert_eq!(to(Pitch, named("lmstudio")), Destination::Inside);
        for outside in ["openai", "openai-api", "xai", "nobody"] {
            assert_ne!(to(Pitch, named(outside)), Destination::Inside, "{outside}");
        }
        let odd = json!({ "writers": [{}], "settings": here });
        assert_ne!(to(Pitch, odd), Destination::Inside);
    }

    #[test]
    fn the_engine_stays_here_until_somebody_outside_is_named() {
        let to = |r#type, input| destination(r#type, &fields(input));
        let local = json!({ "writers": ["ollama"], "editor": "ollama" });
        for r#type in [
            JobType::Previs,
            JobType::PostFx,
            JobType::Inspect,
            JobType::Audio,
        ] {
            for here in [
                json!({}),
                json!({ "provider": "ollama" }),
                json!({ "recipe": { "provider": "lmstudio" } }),
                json!({ "settings": local }),
                json!({ "spec": { "assets": [{ "id": "fal", "name": "higgsfield" }] } }),
            ] {
                assert_eq!(to(r#type, here.clone()), Destination::Inside, "{here}");
            }
            for outside in [
                json!({ "provider": "fal" }),
                json!({ "provider": "codex" }),
                json!({ "provider": "nobody" }),
                json!({ "provider": "" }),
                json!({ "provider": null }),
                json!({ "provider": ["ollama"] }),
                json!({ "provider": "ollama", "recipe": { "provider": "higgsfield" } }),
                json!({ "recipe": {} }),
                json!({ "recipe": "ollama" }),
                json!({ "recipe": null }),
                json!({ "settings": {} }),
                json!({ "settings": null }),
                json!({ "settings": { "writers": ["ollama"], "editor": "openai-api" } }),
                json!({ "settings": { "writers": ["ollama", "xai"], "editor": "ollama" } }),
                json!({ "spec": { "assets": [{ "id": "a" }, { "provider": "fal" }] } }),
                json!({ "stack": { "nodes": [[{ "recipe": { "provider": "fal" } }]] } }),
                json!({ "writers": [{ "vendor": "openai" }] }),
                json!({ "voice": { "engine": "elevenlabs" } }),
            ] {
                let leaves = to(r#type, outside.clone());
                assert!(matches!(leaves, Destination::Outside(_)), "{outside}");
                assert_eq!(local_model(r#type, &fields(outside)), None);
            }
        }
        let fal = to(JobType::Previs, json!({ "recipe": { "provider": "fal" } }));
        assert_eq!(fal, Destination::Outside("fal.ai".to_owned()));
        // Whoever looks is the one that was named, and nobody when nobody was.
        let looks = |input| local_model(JobType::Inspect, &fields(input));
        let named = looks(json!({ "assetIds": [], "provider": "lmstudio" }));
        assert_eq!(named.as_deref(), Some("lmstudio"));
        assert_eq!(looks(json!({ "assetIds": [] })), None);
    }

    #[test]
    fn nobody_draws_or_names_a_price_on_this_machine_yet() {
        let local = json!({ "settings": { "writers": ["ollama"], "editor": "ollama" } });
        for r#type in [
            JobType::Place,
            JobType::Mockup,
            JobType::Develop,
            JobType::Proof,
        ] {
            let to = destination(r#type, &fields(local.clone()));
            assert_eq!(to, Destination::Outside("Codex".to_owned()), "{type:?}");
            assert_eq!(local_model(r#type, &fields(local.clone())), None);
        }
        let quote = |providers: &[&str]| {
            let item = |provider: &&str| {
                json!({ "shotId": Uuid::nil(), "recipe": { "provider": provider, "model": "m",
                    "prompt": "", "params": {}, "referenceAssetIds": [] } })
            };
            let items: Vec<Value> = providers.iter().map(item).collect();
            destination(JobType::Quote, &fields(json!({ "items": items })))
        };
        assert_eq!(quote(&["fal"]), Destination::Outside("fal.ai".to_owned()));
        assert_eq!(quote(&["ollama"]), Destination::Inside);
        assert_ne!(quote(&["ollama", "higgsfield"]), Destination::Inside);
        assert_ne!(quote(&[]), Destination::Inside);
    }

    #[test]
    fn nothing_of_a_private_workspace_leaves() {
        let private = |kind, name: &str| Parcel {
            private: Some(Private {
                kind,
                id: Uuid::nil(),
                name: name.to_owned(),
            }),
            ..Parcel::default()
        };
        let whole = private(Kind::Project, "");
        assert!(check(&Destination::Inside, &whole).is_empty());
        let refused = allow(&provider(), &whole).unwrap_err();
        assert_eq!(refused.code, "private_workspace");
        assert_eq!(
            refused.message,
            "This film is in your Private workspace, so it can only use a local model on this computer."
        );
        let shown = allow(&Destination::Public, &whole).unwrap_err();
        assert!(shown.message.contains("only be exported for yourself"));
        let file = private(Kind::Asset, "me.png");
        let refused = allow(&provider(), &file).unwrap_err();
        assert!(
            refused
                .message
                .starts_with("“me.png” is in your Private workspace")
        );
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
