//! What may change, and how. One function per rule, so there is one place to read each.

use std::collections::BTreeSet;

use serde_json::Value;

use crate::data::cut::{CutStatus, SoundCheck};
use crate::data::library::{
    Asset, Character, CharacterStage, Likeness, Look, Media, Place, Rights, View, VoiceEngine,
};
use crate::data::story::SceneStatus;
use crate::data::{Brand, Data, Kind, Ref, Shot};
use crate::policy::Private;
use crate::{Fields, Refusal, change::Mode};

/// Money and jobs move only through their own endpoints, and a file has to arrive before its
/// asset exists.
pub(crate) fn check_client_may_write(kind: Kind, creating: bool) -> Result<(), Refusal> {
    match (kind, creating) {
        (Kind::Job | Kind::Approval, _) => Err(Refusal::new(
            "read_only",
            format!("ALM looks after each {kind} itself."),
        )),
        (Kind::Asset, true) => Err(Refusal::new(
            "read_only",
            "Upload the file to add it to ALM.",
        )),
        _ => Ok(()),
    }
}

/// Every rule that needs only the entity itself. `None` means it does not exist or is deleted.
///
/// Undo may step a state back, but it still respects a lock and never rewrites a take. `changes_unseen`
/// says that it also changes a field which only a newer release can read.
pub(crate) fn check_edit(
    before: Option<&Data>,
    after: Option<&Data>,
    mode: Mode,
    changes_unseen: bool,
) -> Result<(), Refusal> {
    if mode == Mode::Edit {
        check_speaks(before, after)?;
    }
    let Some(before) = before else {
        return match (after, mode) {
            (Some(Data::Note(note)), Mode::Edit) => note.check_new(),
            _ => Ok(()),
        };
    };
    let is_harmless = after.is_some_and(|after| after == before || only_moves(before, after));
    if is_harmless && !changes_unseen {
        return Ok(());
    }
    // A scene can be opened again. An approved cut is done for good.
    let stays_locked = before.kind() == Kind::Cut || after.is_none_or(is_locked);
    if is_locked(before) && stays_locked {
        return Err(locked(before.kind()));
    }
    let Some(after) = after else { return Ok(()) };
    check_fixed(before, after, changes_unseen)?;
    match mode {
        Mode::Edit => check_step(before, after),
        Mode::Undo => Ok(()),
    }
}

/// A new rough voice is from somebody in the registry who can speak. One that is there already may be from a newer
/// release, and stays.
fn check_speaks(before: Option<&Data>, after: Option<&Data>) -> Result<(), Refusal> {
    let engine = |data: Option<&Data>| match data {
        Some(Data::Character(who)) => who.voice.as_ref().map(|voice| voice.engine.clone()),
        _ => None,
    };
    let now = engine(after);
    if now.as_ref().is_none_or(VoiceEngine::can_speak) || now == engine(before) {
        return Ok(());
    }
    Err(Refusal::invalid("ALM knows no voices by that `engine`."))
}

/// What an agent may not do: approve or unlock a scene or a cut, or loosen what the director said about
/// a person or a file. Making any of it stricter is fine. `is_making` says that a job of this agent
/// fills in the sheet of this character, and `shown` has the pictures the director showed it.
pub(crate) fn check_agent(
    before: Option<&Data>,
    after: Option<&Data>,
    is_making: bool,
    shown: &BTreeSet<uuid::Uuid>,
) -> Result<(), Refusal> {
    let is_private = |data: &Data| Private::of(uuid::Uuid::nil(), data).is_some();
    if before.is_some_and(is_private) && after.is_some_and(|after| !is_private(after)) {
        // Otherwise an agent could take a film out, and then send it to anybody.
        return Err(Refusal::new(
            "owner_decides",
            "Only the director takes something out of the Private workspace.",
        ));
    }
    let loosens = match (before, after) {
        (Some(Data::Character(before)), None) => {
            let is_blocked = before.likeness == Likeness::Blocked;
            let is_held = before.likeness.strictness() > 0 && !is_found(before);
            let mut places = before.all_places();
            is_blocked || is_held || places.any(|place| place.asset_id.is_some())
        }
        (None, Some(Data::Character(after))) => {
            check_agent_suggests(None, after, shown)?;
            after.likeness.is_owners_word()
        }
        (Some(Data::Character(before)), Some(Data::Character(after))) => {
            if is_making {
                check_maker(before, after)?;
            } else {
                check_agent_suggests(Some(before), after, shown)?;
            }
            let was = before.likeness.strictness();
            // Their pictures are how ALM knows them in somebody else's shot.
            let now: BTreeSet<_> = after.pictures().collect();
            let forgets_a_photo = before.pictures().any(|id| !now.contains(&id));
            before.likeness != after.likeness && after.likeness.strictness() <= was
                || was > 0 && forgets_a_photo
        }
        (Some(Data::Asset(before)), None) => before.rights > Rights::Cleared,
        (Some(Data::Asset(before)), Some(Data::Asset(after))) => {
            let is_photo = |asset: &Asset| asset.photo_of_person == Some(true);
            after.rights < before.rights || is_photo(before) && !is_photo(after)
        }
        // Such a picture goes to an outside model, with every drawing of the product or with every one there is.
        (before, Some(Data::Brand(after))) => {
            let before = match before {
                Some(Data::Brand(before)) => Some(before),
                _ => None,
            };
            let adds = |of: fn(&Brand) -> Option<&Vec<uuid::Uuid>>| {
                let had = before.and_then(|kit| of(kit));
                let mut now = of(after).into_iter().flatten();
                now.any(|id| had.is_none_or(|had| !had.contains(id)))
            };
            adds(|kit| kit.product_asset_ids.as_ref()) || adds(|kit| kit.look_asset_ids.as_ref())
        }
        (before, Some(Data::Campaign(after))) => {
            let had = match before {
                Some(Data::Campaign(before)) => before.look_asset_ids.as_deref(),
                _ => None,
            };
            let mut now = after.look_asset_ids.iter().flatten();
            now.any(|id| !had.unwrap_or_default().contains(id))
        }
        // So does his own picture of a place, with every drawing there.
        (before, Some(Data::Set(after))) => {
            let had = match before {
                Some(Data::Set(before)) => before.reference_asset_ids.as_slice(),
                _ => &[],
            };
            let mut now = after.reference_asset_ids.iter();
            now.any(|id| !had.contains(id))
        }
        _ => {
            let new_check = sound_check(after);
            before.is_some_and(is_locked) != after.is_some_and(is_locked)
                || new_check.is_some() && new_check != sound_check(before)
        }
    };
    if loosens {
        return Err(owner_decides());
    }
    Ok(())
}

/// What the director says about a character. An agent puts its words for these in `proposals`.
const FACTS: &[&str] = &[
    "outfits",
    "usualOutfitId",
    "propIds",
    "colors",
    "heightCm",
    "backstory",
    "mood",
    "wants",
    "relations",
    "speechStyle",
    "catchphrases",
    "neverSays",
    "sayAs",
    "productionVoice",
    "recipes",
    "looks",
];

/// Whether somebody was found for a script and nobody said yes to them yet.
fn is_found(who: &Character) -> bool {
    matches!(
        who.stage,
        Some(CharacterStage::Mockup | CharacterStage::Extra)
    )
}

/// The director fills in a character's sheet. An agent adds pictures to choose from, places without a
/// chosen one, and proposals.
fn check_agent_suggests(
    before: Option<&Character>,
    after: &Character,
    shown: &BTreeSet<uuid::Uuid>,
) -> Result<(), Refusal> {
    let fields = |who: &Character| Data::from(who.clone()).to_fields();
    let (was, now) = (
        before.map_or_else(|| Ok(Fields::new()), fields)?,
        fields(after)?,
    );
    // Somebody it found for a script is its own suggestion as a whole, until the director says yes.
    let is_found = is_found(before.unwrap_or(after));
    let keeps_facts = FACTS.iter().all(|field| {
        let is_its_own = is_found && *field != "productionVoice";
        is_its_own || was.get(*field) == now.get(*field)
    });

    let keeps_places = only_adds_places(before.map_or_default(Character::places), after.places());

    // The first paid voices were put in the place of the rough one.
    let paid = |who: &Character| {
        let voice = who.voice.clone();
        voice.filter(|voice| voice.engine.is_paid())
    };
    let keeps_voice = before.and_then(paid) == paid(after);
    // Only he says yes to somebody new, or takes one back.
    let keeps_stage = before.is_none_or(|before| before.stage == after.stage);
    // What is on their page leaves with a drawing of them, so only he puts a picture there, or gives it to
    // Splicey to put there.
    let known = before.map_or(&[][..], |who| &who.reference_asset_ids);
    let mut pile = after.reference_asset_ids.iter();
    let adds_his = pile.all(|id| known.contains(id) || shown.contains(id));
    let tried = before.map_or_default(|who| who.mockups.clone().unwrap_or_default());
    let now = after.mockups.as_deref().unwrap_or_default();
    let keeps_mockups = tried.iter().all(|mockup| now.contains(mockup));
    if keeps_facts && keeps_places && keeps_voice && keeps_stage && keeps_mockups && adds_his {
        return Ok(());
    }
    Err(Refusal::new(
        "owner_decides",
        "The director fills in a character's sheet, picks its pictures and paid voice, and says yes to \
         somebody new. An agent may add pictures to choose from, and put words in `proposals`.",
    ))
}

/// What a job that makes a character may fill in, as long as nothing is there.
const FILLS: &[&str] = &[
    "backstory",
    "mood",
    "wants",
    "relations",
    "speechStyle",
    "catchphrases",
    "neverSays",
    "sayAs",
    "colors",
    "heightCm",
    "mannerisms",
    "outfits",
    "usualOutfitId",
    "voice",
];

/// A job that makes a character fills in what is empty, and adds places, pictures to choose from and
/// ways to get them right. It never writes over anything, and the director still picks every picture.
fn check_maker(before: &Character, after: &Character) -> Result<(), Refusal> {
    let is_scratch = |who: &Character| {
        let voice = who.voice.as_ref();
        voice.is_none_or(|voice| voice.engine == VoiceEngine::Scratch)
    };
    // Everything else is as it was, once these are out of the way.
    let mut rest = after.clone();
    rest.sheet.clone_from(&before.sheet);
    rest.recipes.clone_from(&before.recipes);
    rest.proposals.clone_from(&before.proposals);
    rest.looks.clone_from(&before.looks);
    let is_same = only_fills(&Data::from(before.clone()), &Data::from(rest))?;
    let looks = |who: &Character| who.looks.clone().unwrap_or_default();
    let (was, now) = (looks(before), looks(after));
    let mut pairs = was.iter().zip(&now);
    if is_same
        && (is_scratch(after) || before.voice == after.voice)
        && only_adds_places(before.places(), after.places())
        && keeps_all(before.recipes.as_deref(), after.recipes.as_deref())
        && was.len() == now.len()
        && pairs.all(|(was, now)| only_fills_look(was, now))
    {
        return Ok(());
    }
    Err(Refusal::new(
        "owner_decides",
        "A job that makes a character fills in only what is empty, and the director picks the pictures.",
    ))
}

fn only_fills(before: &Data, after: &Data) -> Result<bool, Refusal> {
    let (was, now) = (before.to_fields()?, after.to_fields()?);
    let is_empty = |value: &Value| match value {
        Value::String(text) => text.trim().is_empty(),
        Value::Array(list) => list.is_empty(),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::Object(_) => false,
    };
    let mut names = was.keys().chain(now.keys());
    Ok(names.all(|name| {
        let was = was.get(name);
        was == now.get(name) || FILLS.contains(&&**name) && was.is_none_or(is_empty)
    }))
}

fn only_fills_look(before: &Look, after: &Look) -> bool {
    let is_kept = |was_empty: bool, is_same: bool| was_empty || is_same;
    before.id == after.id
        && before.name == after.name
        && before.product_id == after.product_id
        && only_adds_places(&before.sheet, &after.sheet)
        && keeps_all(before.recipes.as_deref(), after.recipes.as_deref())
        && is_kept(
            before.colors.iter().flatten().next().is_none(),
            before.colors == after.colors,
        )
        && is_kept(
            before.outfits.iter().flatten().next().is_none(),
            before.outfits == after.outfits,
        )
        && is_kept(
            before.usual_outfit_id.is_none(),
            before.usual_outfit_id == after.usual_outfit_id,
        )
}

fn keeps_all<T: PartialEq>(before: Option<&[T]>, after: Option<&[T]>) -> bool {
    let now = after.unwrap_or_default();
    before
        .unwrap_or_default()
        .iter()
        .all(|one| now.contains(one))
}

/// Whether every place is still there with the same choice, and no new one has a choice.
fn only_adds_places(before: &[Place], after: &[Place]) -> bool {
    let keeps = before.iter().all(|place| {
        let now = after.iter().find(|now| now.id == place.id);
        now.is_some_and(|now| only_adds(place, now))
    });
    let mut new = after
        .iter()
        .filter(|place| !before.iter().any(|known| known.id == place.id));
    keeps && new.all(|place| place.asset_id.is_none())
}

/// Whether a place only got more pictures to choose from.
fn only_adds(before: &Place, after: &Place) -> bool {
    let with_more = Place {
        candidate_ids: after.candidate_ids.clone(),
        ..before.clone()
    };
    let mut candidates = before.candidate_ids.iter();
    with_more == *after && candidates.all(|id| after.candidate_ids.contains(id))
}

/// What an agent may not do to something that the director's approval stands on. It may add shots and
/// takes to an approved scene, and never take away or swap what is there. `is_seen` says that the
/// edited thing, or a take of the edited shot, can be in the picture.
pub(crate) fn check_agent_keeps(
    before: Option<&Data>,
    after: Option<&Data>,
    is_seen: bool,
) -> Result<(), Refusal> {
    let takes_away = match (before, after) {
        (Some(Data::Project(before)), after) => {
            let keeps = matches!(after, Some(Data::Project(after)) if after.fps == before.fps);
            return if keeps {
                Ok(())
            } else {
                Err(Refusal::new(
                    "owner_decides",
                    "The director approved something in this project, so only they can change its frame \
                     rate or delete it.",
                ))
            };
        }
        (Some(Data::Cut(before)), Some(Data::Cut(after))) if !before.plays_like(after) => {
            return Err(Refusal::new(
                "owner_decides",
                "A scene that the director approved plays from this cut, so an agent can't change it. \
                 Make a new version.",
            ));
        }
        (Some(Data::Shot(_)), None) => true,
        (Some(Data::Shot(before)), Some(Data::Shot(after))) => {
            let lacks = |shot: &Shot, id: &uuid::Uuid| !shot.beat_ids.contains(id);
            let uncovers = before.beat_ids.iter().any(|id| lacks(after, id));
            // A picked take wins every line its shot covers.
            let takes_over =
                after.picked_take_id.is_some() && after.beat_ids.iter().any(|id| lacks(before, id));
            before.picked_take_id != after.picked_take_id
                || before.scene_id != after.scene_id
                || takes_over
                || is_seen && (uncovers || before.order != after.order)
        }
        (Some(Data::Take(before)), Some(Data::Take(after))) => {
            is_seen && before.status != after.status
        }
        (Some(_), None) => is_seen,
        _ => false,
    };
    if takes_away {
        return Err(owner_decides());
    }
    Ok(())
}

pub(crate) fn owner_decides() -> Refusal {
    Refusal::new(
        "owner_decides",
        "That is the director's call. An agent can't approve or unlock a scene or a cut, take anything \
         out of an approved scene, say that a cut sounds right, or loosen what they said about a \
         person or a file.",
    )
}

fn sound_check(data: Option<&Data>) -> Option<&SoundCheck> {
    match data {
        Some(Data::Cut(cut)) => cut.sound_check.as_ref(),
        _ => None,
    }
}

pub(crate) fn is_locked(data: &Data) -> bool {
    matches!(data, Data::Scene(scene) if scene.status == SceneStatus::Approved)
        || matches!(data, Data::Cut(cut) if cut.status == CutStatus::Approved)
}

/// Putting a scene somewhere else in the film changes nothing in it, so an approved one may move.
fn only_moves(before: &Data, after: &Data) -> bool {
    let (Data::Scene(before), Data::Scene(after)) = (before, after) else {
        return false;
    };
    let mut moved = before.clone();
    moved.order.clone_from(&after.order);
    moved == *after
}

pub(crate) fn locked(kind: Kind) -> Refusal {
    Refusal::new(
        "locked",
        if kind == Kind::Cut {
            "This cut is approved, so it can't change. Make a new version."
        } else {
            "This scene is approved. Set it back to Revise to change it."
        },
    )
}

/// Nobody here can tell what an unseen field is about, so what is made once keeps all of them.
fn check_fixed(before: &Data, after: &Data, changes_unseen: bool) -> Result<(), Refusal> {
    match (before, after) {
        (Data::Take(before), Data::Take(after)) if changes_unseen || !before.may_become(after) => {
            Err(Refusal::new(
                "fixed",
                "A take can't change once it's made. Make a new take.",
            ))
        }
        (Data::Asset(before), Data::Asset(after))
            if changes_unseen || !before.may_become(after) =>
        {
            Err(Refusal::new(
                "fixed",
                "A stored file can't change. Upload it again as a new one.",
            ))
        }
        (Data::Brand(before), Data::Brand(after))
            if before.product_id.is_some() && before.product_id != after.product_id =>
        {
            Err(Refusal::new("fixed", "A kit stays with its product."))
        }
        (Data::Cut(before), Data::Cut(after)) if before.version_of != after.version_of => {
            Err(Refusal::new(
                "fixed",
                "What a cut is a version of can't change. Make a new version.",
            ))
        }
        _ => Ok(()),
    }
}

/// Every version belongs to the film itself, so that nobody has to follow them through each other.
pub(crate) fn check_version(cut: &Data, target: uuid::Uuid, film: &Data) -> Result<(), Refusal> {
    match (cut, film) {
        (Data::Cut(cut), Data::Cut(film))
            if cut.version_of == Some(target) && film.version_of.is_some() =>
        {
            Err(Refusal::new(
                "bad_reference",
                "That cut is a version itself. Make this one a version of its film.",
            ))
        }
        _ => Ok(()),
    }
}

fn check_step(before: &Data, after: &Data) -> Result<(), Refusal> {
    match (before, after) {
        (Data::Note(before), Data::Note(after)) => before.check_step(after),
        (Data::Character(before), Data::Character(after)) => {
            let now: BTreeSet<_> = after.pictures().collect();
            let mut chosen = before.all_places().filter_map(|place| place.asset_id);
            if chosen.all(|id| now.contains(&id)) {
                Ok(())
            } else {
                Err(Refusal::new(
                    "fixed",
                    "An approved picture stays with its character. Keep the old one as a \
                     candidate.",
                ))
            }
        }
        (Data::Scene(before), Data::Scene(after))
            if before.status == SceneStatus::Approved && after.status != SceneStatus::Revise =>
        {
            Err(locked(Kind::Scene))
        }
        _ => Ok(()),
    }
}

/// A new reference points at a live entity of the right kind, in the same project or the studio.
pub(crate) fn check_ref(
    wanted: Ref,
    home: Option<uuid::Uuid>,
    target: Option<(Option<uuid::Uuid>, &Data)>,
) -> Result<(), Refusal> {
    let Some((project, _)) = target.filter(|(_, data)| data.kind() == wanted.kind) else {
        let message = format!("That {} isn't in ALM any more.", wanted.kind);
        return Err(Refusal::new("bad_reference", message));
    };
    if project.is_some() && project != home {
        let message = format!("That {} belongs to another project.", wanted.kind);
        return Err(Refusal::new("bad_reference", message));
    }
    Ok(())
}

/// A product is named by the first version of its kit, which may be deleted by now.
pub(crate) fn check_product(
    id: uuid::Uuid,
    home: Option<uuid::Uuid>,
    target: Option<(Option<uuid::Uuid>, &Data)>,
) -> Result<(), Refusal> {
    let Some((project, Data::Brand(kit))) = target else {
        return Err(Refusal::new(
            "bad_reference",
            "ALM doesn't have that product.",
        ));
    };
    if let Some(first) = kit.product_id {
        let message = if first == id {
            "The first version of a product has no product of its own.".to_owned()
        } else {
            format!("That is a later version. Its product is {first}.")
        };
        return Err(Refusal::new("bad_reference", message));
    }
    if project.is_none() || project == home {
        Ok(())
    } else {
        Err(Refusal::new(
            "bad_reference",
            "That product belongs to another project.",
        ))
    }
}

/// A place on a sheet holds pictures, or a clip of how somebody moves. A photo of a real person is
/// never the chosen one.
pub(crate) fn check_picture(file: &Asset, view: View, is_chosen: bool) -> Result<(), Refusal> {
    let wanted = if view == View::Clip {
        Media::Video
    } else {
        Media::Image
    };
    if file.media != wanted {
        return Err(Refusal::invalid(
            "A place on the sheet holds a picture, and only “clip” holds a video.",
        ));
    }
    if is_chosen { check_drawn(file) } else { Ok(()) }
}

/// What is sent to a model because of the sheet is never a photo of a real person.
pub(crate) fn check_drawn(file: &Asset) -> Result<(), Refusal> {
    if file.photo_of_person == Some(true) {
        return Err(Refusal::new(
            "photo_of_person",
            "That is a photo of a real person, so it stays a reference photo.",
        ));
    }
    Ok(())
}

/// A film that the director approved keeps the kit it was made with.
pub(crate) fn keeps_kit() -> Refusal {
    Refusal::new(
        "locked",
        "This film is approved, so it keeps the kit it was made with. To move it, change its \
         product.",
    )
}
