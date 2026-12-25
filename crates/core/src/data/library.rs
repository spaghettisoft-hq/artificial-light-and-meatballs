use std::collections::BTreeSet;
use std::num::NonZeroU32;

use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use time::OffsetDateTime;
use uuid::Uuid;

use super::project::Workspace;
use super::{Kind, Refs};
use crate::providers::{self, Capability};
use crate::{Author, Fields, Refusal};

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Character {
    pub name: String,
    pub description: String,
    pub notes: Vec<CharacterNote>,
    pub wardrobe: String,
    pub mannerisms: String,
    pub reference_asset_ids: Vec<Uuid>,
    /// Spoken on our own machine, for the rough cut.
    pub voice: Option<Voice>,
    pub likeness: Likeness,

    /// Pictures of them, each in its place.
    pub sheet: Option<Vec<Place>>,
    pub outfits: Option<Vec<Outfit>>,
    /// The outfit they wear when a scene names none.
    pub usual_outfit_id: Option<String>,
    /// Sets that are props of theirs.
    pub prop_ids: Option<Vec<Uuid>>,
    pub colors: Option<Vec<Color>>,
    pub height_cm: Option<NonZeroU32>,
    pub backstory: Option<String>,
    pub mood: Option<String>,
    pub wants: Option<String>,
    /// Who they are to the others.
    pub relations: Option<String>,
    pub speech_style: Option<String>,
    pub catchphrases: Option<Vec<String>>,
    pub never_says: Option<Vec<String>>,
    pub say_as: Option<Vec<SayAs>>,
    /// The voice for the finished film. Choosing one spends nothing.
    pub production_voice: Option<ProductionVoice>,
    /// What gets them right with a model.
    pub recipes: Option<Vec<CharacterRecipe>>,
    /// Words that agents suggest. He takes one over by writing it in its field.
    pub proposals: Option<Vec<Proposal>>,

    /// How far they are. Somebody from before there were mockups is approved.
    pub stage: Option<CharacterStage>,
    pub role: Option<Role>,
    /// First pictures of somebody new, in the order they came. The one he takes becomes the front.
    pub mockups: Option<Vec<Mockup>>,
    /// The same person made another way, for another workspace. The fields above are the first look.
    pub looks: Option<Vec<Look>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CharacterStage {
    /// ALM drew them, and he hasn't said yes.
    Mockup,
    Approved,
    /// Somebody in the background, who needs no sheet.
    Extra,
}

/// One way they could look, with the words it was drawn from.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mockup {
    pub asset_id: Uuid,
    pub description: String,
    pub wardrobe: String,
    /// The one he wanted another version of.
    pub over: Option<Uuid>,
    /// What he said and drew about that one, as the page writes it.
    pub note: Option<Fields>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Main,
    Minor,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    pub id: String,
    pub name: String,
    /// The workspace it is made for.
    pub product_id: Option<Uuid>,
    pub sheet: Vec<Place>,
    pub colors: Option<Vec<Color>>,
    pub outfits: Option<Vec<Outfit>>,
    pub usual_outfit_id: Option<String>,
    pub recipes: Option<Vec<CharacterRecipe>>,
}

impl Character {
    pub fn places(&self) -> &[Place] {
        self.sheet.as_deref().unwrap_or_default()
    }

    /// The places of every look.
    pub(crate) fn all_places(&self) -> impl Iterator<Item = &Place> {
        let looks = self.looks.iter().flatten();
        self.places()
            .iter()
            .chain(looks.flat_map(|look| &look.sheet))
    }

    pub(crate) fn all_outfits(&self) -> impl Iterator<Item = &Outfit> {
        let looks = self.looks.iter().flatten();
        let theirs = looks.flat_map(|look| look.outfits.iter().flatten());
        self.outfits.iter().flatten().chain(theirs)
    }

    pub(crate) fn all_recipes(&self) -> impl Iterator<Item = &CharacterRecipe> {
        let looks = self.looks.iter().flatten();
        let theirs = looks.flat_map(|look| look.recipes.iter().flatten());
        self.recipes.iter().flatten().chain(theirs)
    }

    /// Every picture of them, chosen or not.
    pub fn pictures(&self) -> impl Iterator<Item = Uuid> {
        let recipes = self.all_recipes();
        let sheet = self.all_places();
        let mockups = self.mockups.iter().flatten().map(|one| one.asset_id);
        let pile = self.reference_asset_ids.iter().copied().chain(mockups);
        pile.chain(sheet.flat_map(|place| {
            let candidates = place.candidate_ids.iter().copied();
            candidates.chain(place.asset_id)
        }))
        .chain(recipes.flat_map(|recipe| {
            let used = recipe.reference_asset_ids.iter().copied();
            used.chain(recipe.proof_asset_id)
        }))
    }

    pub(super) fn check(&self) -> Result<(), Refusal> {
        let sheet = self.all_places().map(|place| &place.id);
        let outfits = self.all_outfits().map(|outfit| &outfit.id);
        let recipes = self.all_recipes().map(|recipe| &recipe.id);
        let proposals = self.proposals.iter().flatten().map(|one| &one.id);
        let looks = self.looks.iter().flatten().map(|look| &look.id);
        if [has_twice(sheet), has_twice(outfits), has_twice(recipes)].contains(&true)
            || has_twice(proposals)
            || has_twice(looks)
        {
            return Err(Refusal::invalid(
                "Two things on the sheet have the same id.",
            ));
        }
        check_places(self.places())?;
        let mut looks = self.looks.iter().flatten();
        looks.try_for_each(|look| check_places(&look.sheet))
    }

    pub(super) fn refs(&self, refs: &mut Refs) {
        refs.add(Kind::Asset, self.pictures());
        refs.add(Kind::Set, self.prop_ids.iter().flatten().copied());
    }

    /// The same person without the pictures nobody chose, for what goes along with them.
    pub(crate) fn as_chosen(&self) -> Self {
        let mut chosen = self.clone();
        chosen.mockups = None;
        let looks = chosen.looks.iter_mut().flatten();
        let sheets = looks.flat_map(|look| &mut look.sheet);
        for place in chosen.sheet.iter_mut().flatten().chain(sheets) {
            place.candidate_ids.clear();
        }
        chosen
    }
}

/// What one look may have in its places.
fn check_places(places: &[Place]) -> Result<(), Refusal> {
    let mut seen = BTreeSet::new();
    for place in places {
        if place.feeling.is_some() && place.view != View::Face {
            return Err(Refusal::invalid("Only a face has a feeling."));
        }
        let which = (place.view, place.feeling, place.outfit_id.as_deref());
        if place.is_one_of_a_kind() && !seen.insert(which) {
            return Err(Refusal::invalid(
                "The sheet has that place twice. Put both pictures in one.",
            ));
        }
    }
    Ok(())
}

fn has_twice<'a>(mut ids: impl Iterator<Item = &'a String>) -> bool {
    let mut seen = BTreeSet::new();
    ids.any(|id| !seen.insert(id))
}

/// One place on a character's sheet, with the picture the director approved for it.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub id: String,
    #[serde(rename = "place")]
    pub view: View,
    /// For a face, so that an angry line finds the angry one.
    pub feeling: Option<Feeling>,
    pub label: Option<String>,
    pub outfit_id: Option<String>,
    pub asset_id: Option<Uuid>,
    /// Pictures that could be here instead, and those that were.
    pub candidate_ids: Vec<Uuid>,
}

impl Place {
    /// A sheet has any number of poses, hands and faces with a name of their own.
    fn is_one_of_a_kind(&self) -> bool {
        match self.view {
            View::Pose | View::Hands => false,
            View::Face => self.feeling.is_some(),
            View::Front | View::ThreeQuarter | View::Side | View::Back | View::Clip => true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum View {
    Front,
    ThreeQuarter,
    Side,
    Back,
    Face,
    Pose,
    Hands,
    /// How they move.
    Clip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Feeling {
    Neutral,
    Happy,
    Sad,
    Angry,
    Surprised,
    Afraid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Outfit {
    pub id: String,
    pub name: String,
    pub words: String,
}

/// How to say a name or a word.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SayAs {
    pub word: String,
    pub r#as: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionVoice {
    pub provider: String,
    pub voice_id: String,
    pub model: String,
    pub params: Fields,
    pub direction: String,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterRecipe {
    pub id: String,
    pub provider: String,
    pub model: String,
    pub words: String,
    pub params: Fields,
    pub reference_asset_ids: Vec<Uuid>,
    /// A picture or a clip that shows it works.
    pub proof_asset_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Proposal {
    pub id: String,
    pub field: Proposed,
    pub text: String,
    pub author: Author,
}

/// What an agent may suggest words for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Proposed {
    Backstory,
    Mood,
    Wants,
    Relations,
    SpeechStyle,
    Catchphrases,
    NeverSays,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CharacterNote {
    pub id: String,
    pub text: String,
    pub author: Author,
    #[serde(with = "time::serde::rfc3339")]
    pub at: OffsetDateTime,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(clippy::struct_field_names, reason = "the wire calls it `voiceId`")]
pub struct Voice {
    pub engine: VoiceEngine,
    pub voice_id: String,
    pub speed: f64,
}

/// Who speaks. A name that nobody here knows may be from a newer release, so it can be read. `rules` has who may
/// be chosen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub enum VoiceEngine {
    /// A speech model on our own machine.
    Scratch,
    /// An id in the registry, such as `elevenlabs`.
    Provider(String),
}

const SCRATCH: &str = "scratch";

impl From<String> for VoiceEngine {
    fn from(name: String) -> Self {
        if name == SCRATCH {
            Self::Scratch
        } else {
            Self::Provider(name)
        }
    }
}

impl From<VoiceEngine> for String {
    fn from(engine: VoiceEngine) -> Self {
        match engine {
            VoiceEngine::Scratch => SCRATCH.to_owned(),
            VoiceEngine::Provider(id) => id,
        }
    }
}

impl VoiceEngine {
    /// Whether a line costs something. Somebody unknown does.
    pub fn is_paid(&self) -> bool {
        match self {
            Self::Scratch => false,
            Self::Provider(id) => {
                !providers::billing_of(id).is_some_and(|billing| billing.kind.is_free())
            }
        }
    }

    pub fn can_speak(&self) -> bool {
        match self {
            Self::Scratch => true,
            Self::Provider(id) => providers::has_capability(id, Capability::Tts),
        }
    }
}

/// Whether we may show this person.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Likeness {
    Fictional,
    Consented,
    ParodyPending,
    ParodySigned,
    Blocked,
}

impl Likeness {
    /// How much it holds back. 0 may be used anywhere.
    pub(crate) const fn strictness(self) -> u8 {
        match self {
            Self::Fictional | Self::Consented | Self::ParodySigned => 0,
            Self::ParodyPending => 1,
            Self::Blocked => 2,
        }
    }

    /// Only the director knows whether somebody agreed.
    pub(crate) const fn is_owners_word(self) -> bool {
        matches!(self, Self::Consented | Self::ParodySigned)
    }
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Set {
    pub name: String,
    pub category: SetCategory,
    pub description: String,
    pub notes: String,
    /// The first picture is what the place looks like, before anything ALM drew.
    pub reference_asset_ids: Vec<Uuid>,
    /// Who sits or stands where in it, seen from the front. A scene can say otherwise.
    pub seating: Option<String>,
    /// The place as ALM drew it, with nobody in it.
    pub empty_asset_id: Option<Uuid>,
    /// The words it was drawn from. Without a picture they say that drawing it failed.
    pub empty_from: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SetCategory {
    Location,
    Prop,
    Screen,
    Template,
}

/// One version of a kit. A film keeps the version it was made with.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Brand {
    pub name: String,
    pub version: u32,
    /// The version this one was made from.
    pub previous_id: Option<Uuid>,
    /// The first version of its product. The first version has none, and is what names the product.
    pub product_id: Option<Uuid>,
    pub workspace: Option<Workspace>,
    /// The picture that stands for the product inside ALM. A label, and no part of the kit's look.
    pub icon_asset_id: Option<Uuid>,
    pub logo_asset_ids: Vec<Uuid>,
    pub colors: Vec<Color>,
    pub fonts: Vec<String>,
    pub voice: String,
    /// What everything in its films looks like and is made of.
    pub look: Option<String>,
    /// Close-ups that show how everybody in its films is made. They go along with every drawing.
    pub look_asset_ids: Option<Vec<Uuid>>,
    /// What is funny here, what never is, and lines that got it right.
    pub humor: Option<String>,
    /// What the product is, how somebody uses it, and what it looks like in a hand.
    pub product: Option<String>,
    /// Pictures of it in use. The first goes along with a drawing that shows it.
    pub product_asset_ids: Option<Vec<Uuid>>,
    pub claims: Vec<String>,
    pub banned_words: Vec<String>,
    pub end_cards: Vec<EndCard>,
    pub sonic_asset_ids: Vec<Uuid>,
    pub taglines: Option<Vec<String>>,
    pub intro: Option<EndCard>,
    pub outro: Option<EndCard>,
    pub tone: Option<Tone>,
    /// When to be serious.
    pub serious: Option<String>,
    /// Who is usually in it, and where it usually plays.
    pub cast_ids: Option<Vec<Uuid>>,
    pub place_ids: Option<Vec<Uuid>>,
}

/// How far it may go.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tone {
    pub rating: Option<Rating>,
    pub swearing: Option<Swearing>,
    /// What is never shown or said, such as smoking.
    pub never: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Rating {
    G,
    #[serde(rename = "PG")]
    Pg,
    #[serde(rename = "PG-13")]
    Pg13,
    R,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Swearing {
    None,
    Bleeped,
    Free,
}

/// What some projects of a workspace do differently. An empty field takes the workspace's.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Campaign {
    pub name: String,
    /// Its workspace: the first version of a product.
    pub product_id: Uuid,
    pub brief: Option<String>,
    pub tone: Option<Tone>,
    /// Goes after the workspace's own words.
    pub look: Option<String>,
    pub look_asset_ids: Option<Vec<Uuid>>,
    pub humor: Option<String>,
    pub voice: Option<String>,
    pub serious: Option<String>,
    pub taglines: Option<Vec<String>>,
    pub cast_ids: Option<Vec<Uuid>>,
    pub place_ids: Option<Vec<Uuid>>,
    pub outro: Option<EndCard>,
    pub archived: Option<bool>,
}

impl Campaign {
    pub(super) fn refs(&self, refs: &mut Refs) {
        refs.add(Kind::Asset, self.look_asset_ids.iter().flatten().copied());
        refs.add(Kind::Character, self.cast_ids.iter().flatten().copied());
        refs.add(Kind::Set, self.place_ids.iter().flatten().copied());
        refs.add(Kind::Asset, self.outro.as_ref().and_then(EndCard::file));
    }
}

impl Brand {
    pub(super) fn refs(&self, refs: &mut Refs) {
        refs.add(Kind::Asset, self.icon_asset_id);
        refs.add(Kind::Asset, self.logo_asset_ids.iter().copied());
        refs.add(Kind::Asset, self.sonic_asset_ids.iter().copied());
        refs.add(
            Kind::Asset,
            self.product_asset_ids.iter().flatten().copied(),
        );
        refs.add(Kind::Asset, self.look_asset_ids.iter().flatten().copied());
        refs.add(Kind::Character, self.cast_ids.iter().flatten().copied());
        refs.add(Kind::Set, self.place_ids.iter().flatten().copied());
        refs.add(Kind::Brand, self.previous_id);
        let cards = self.end_cards.iter().chain(&self.intro).chain(&self.outro);
        refs.add(Kind::Asset, cards.filter_map(EndCard::file));
    }
}

/// How a film ends: a file, or words set in the brand's own type.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "WrittenCard", untagged, rename_all_fields = "camelCase")]
pub enum EndCard {
    File { asset_id: Uuid },
    Words { text: String },
}

impl EndCard {
    pub(super) const fn file(&self) -> Option<Uuid> {
        match self {
            Self::File { asset_id } => Some(*asset_id),
            Self::Words { .. } => None,
        }
    }
}

/// Kits from before cards had types hold plain strings: an asset's id, or the words.
#[derive(Debug, Deserialize)]
#[serde(
    untagged,
    rename_all_fields = "camelCase",
    expecting = "an end card is { assetId } or { text }"
)]
enum WrittenCard {
    File { asset_id: Uuid },
    Words { text: String },
    Plain(String),
}

impl From<WrittenCard> for EndCard {
    fn from(card: WrittenCard) -> Self {
        match card {
            WrittenCard::File { asset_id } => Self::File { asset_id },
            WrittenCard::Words { text } => Self::Words { text },
            WrittenCard::Plain(plain) => match Uuid::parse_str(&plain) {
                Ok(asset_id) => Self::File { asset_id },
                Err(_words) => Self::Words { text: plain },
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Color {
    pub name: String,
    pub hex: String,
}

/// A stored file. The bytes live under `sha256` and never change.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub sha256: Sha256Hex,
    pub name: String,
    pub mime: String,
    pub bytes: u64,
    pub media: Media,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub frames: Option<u32>,
    /// Phones and broadcast use fractions such as 29.97.
    pub fps: Option<f64>,
    pub duration_ms: Option<f64>,
    pub rights: Rights,
    pub rights_note: Option<String>,
    pub origin: Origin,
    pub source_url: Option<String>,
    pub silent_only: bool,
    /// It is a photo of a real person. It may go along to make them, and is never a chosen picture.
    pub photo_of_person: Option<bool>,
    pub workspace: Workspace,
    pub tags: Vec<String>,
    pub derived: Derived,
    /// Everything a render shows, plays and is about. Rules for those hold for it too.
    pub made_from: Option<Vec<Uuid>>,
}

impl Asset {
    /// Copies made while the clip had sound go when it turns silent. They would still play it.
    pub(crate) fn drop_loud_copies(&mut self, before: &Self) {
        if self.silent_only && !before.silent_only {
            self.derived = Derived::default();
        }
    }

    /// What the file is, and where it came from are settled when it is stored.
    pub(crate) fn may_become(&self, after: &Self) -> bool {
        self.sha256 == after.sha256
            && self.bytes == after.bytes
            && self.origin == after.origin
            && self.made_from == after.made_from
            && (after.silent_only || !self.silent_only)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Media {
    Video,
    Image,
    Audio,
    Document,
}

impl Media {
    pub fn from_mime(mime: &str) -> Self {
        match mime.split('/').next() {
            Some("video") => Self::Video,
            Some("image") => Self::Image,
            Some("audio") => Self::Audio,
            _ => Self::Document,
        }
    }
}

/// Whether we may use this file in something public. A later one is stricter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Rights {
    Cleared,
    Temp,
    Unknown,
    Blocked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    Upload,
    Generated,
    Import,
    Render,
    Scratch,
}

/// Smaller files the worker makes from the original.
#[skip_serializing_none]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Derived {
    pub poster: Option<Sha256Hex>,
    pub proxy: Option<Sha256Hex>,
    pub peaks: Option<Sha256Hex>,
    pub strip: Option<Sha256Hex>,
    /// The sound of a video by itself, because Safari decodes only the start of a long one.
    pub sound: Option<Sha256Hex>,
}

/// 64 lowercase hex digits. Safe to use as a file name.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Sha256Hex(String);

impl Sha256Hex {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for Sha256Hex {
    type Error = Refusal;

    fn try_from(hex: String) -> Result<Self, Refusal> {
        if hex.len() == 64
            && hex
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        {
            Ok(Self(hex))
        } else {
            Err(Refusal::invalid("a SHA-256 is 64 lowercase hex digits"))
        }
    }
}

impl From<Sha256Hex> for String {
    fn from(sha: Sha256Hex) -> Self {
        sha.0
    }
}
