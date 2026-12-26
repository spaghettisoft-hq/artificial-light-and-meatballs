//! Works out what one atomic change does, before anything is stored.
//!
//! 1. Load the current snapshots and the revisions the edits were based on into a [`Plan`].
//! 2. Add each edit. A plan notes conflicts and keeps going, so the client sees all of them.
//! 3. [`Plan::settle`] types every result and checks the rules that need nothing else.
//! 4. Load what [`Settled::needs`] asks for and call [`Settled::finish`].

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde_json::Value;
use uuid::Uuid;

use crate::author::AuthorType;
use crate::data::library::{Media, View};
use crate::data::{Data, Kind};
use crate::merge::{self, FieldConflict};
use crate::{Author, Fields, Refusal, newer, rules};

/// One entity at one revision. A deleted entity keeps its last fields.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub id: Uuid,
    pub kind: Kind,
    pub project_id: Option<Uuid>,
    pub rev: i64,
    pub data: Fields,
    pub deleted: bool,
}

/// What the job of an agent lets it do that agents may not do otherwise.
#[derive(Debug, Default)]
pub struct Leave {
    /// The character whose sheet it fills in.
    pub making: Option<Uuid>,
    /// The pictures the director showed it, which it may put on a character.
    pub shown: BTreeSet<Uuid>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Edit,
    Undo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Conflict {
    pub id: Uuid,
    pub conflict: FieldConflict,
}

/// Why a plan stopped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stop {
    Refused(Refusal),
    Conflicts(Vec<Conflict>),
}

impl From<Refusal> for Stop {
    fn from(refusal: Refusal) -> Self {
        Self::Refused(refusal)
    }
}

#[derive(Debug, Default)]
pub struct Plan {
    current: BTreeMap<Uuid, Snapshot>,
    bases: HashMap<(Uuid, i64), Fields>,
    after: BTreeMap<Uuid, Snapshot>,
    conflicts: Vec<Conflict>,
    /// The scenes that an undo of several changes finds open on its way back.
    opened: BTreeSet<Uuid>,
}

impl Plan {
    /// `bases` holds the fields at each older revision an edit was based on.
    pub fn new(current: BTreeMap<Uuid, Snapshot>, bases: HashMap<(Uuid, i64), Fields>) -> Self {
        Self {
            current,
            bases,
            ..Self::default()
        }
    }

    pub fn create(
        &mut self,
        id: Uuid,
        kind: Kind,
        project_id: Option<Uuid>,
        data: Fields,
    ) -> Result<(), Refusal> {
        rules::check_client_may_write(kind, true)?;
        if self.current.contains_key(&id) || self.after.contains_key(&id) {
            return Err(Refusal::new(
                "exists",
                format!("That {kind} already exists."),
            ));
        }
        self.after.insert(
            id,
            Snapshot {
                id,
                kind,
                project_id,
                rev: 1,
                data,
                deleted: false,
            },
        );
        Ok(())
    }

    pub fn patch(&mut self, id: Uuid, base_rev: i64, patch: Fields) -> Result<(), Refusal> {
        let mut after = self.latest(id)?;
        if after.deleted {
            self.conflicts.push(gone(id));
            return Ok(());
        }
        // An entity made earlier in this same change has nobody to conflict with.
        if let Some(current) = self.current.get(&id) {
            let base = self.base(current, base_rev);
            let mut found = merge::conflicts(base, &current.data, &patch);
            // A render or a copy of what this was doesn't belong to what it is now.
            let mut moved = merge::drift(base, &current.data, &current.data);
            moved.retain(|at| !patch.contains_key(&at.field) && is_shown_in(&at.field, &patch));
            found.extend(moved);
            self.add_conflicts(id, found);
        }
        merge::apply(&mut after.data, patch);
        self.after.insert(id, after);
        Ok(())
    }

    /// Deleting is refused when it would throw away an edit the caller has not seen.
    pub fn delete(&mut self, id: Uuid, base_rev: i64) -> Result<(), Refusal> {
        let mut after = self.latest(id)?;
        if after.deleted {
            return Ok(());
        }
        if let Some(current) = self.current.get(&id) {
            let base = self.base(current, base_rev);
            let found = merge::drift(base, &current.data, &Fields::new());
            self.add_conflicts(id, found);
        }
        after.deleted = true;
        self.after.insert(id, after);
        Ok(())
    }

    /// Takes one entity back over a revision, keeping later edits to other fields.
    ///
    /// Bringing back or taking away a whole entity needs it to be exactly as the revision left it.
    /// An undo that would change nothing leaves the plan as it is.
    pub fn undo(&mut self, before: Option<&Snapshot>, after: &Snapshot) -> Result<(), Refusal> {
        let now = self.latest(after.id)?;
        let mut next = now.clone();
        let found = match (before.filter(|before| !before.deleted), after.deleted) {
            (None, false) if !now.deleted => {
                next.deleted = true;
                merge::drift(Some(&after.data), &now.data, &Fields::new())
            }
            (Some(before), true) if now.deleted => {
                next.deleted = false;
                next.data.clone_from(&before.data);
                merge::drift(Some(&after.data), &now.data, &before.data)
            }
            (Some(_), false) if now.deleted => {
                self.conflicts.push(gone(after.id));
                return Ok(());
            }
            (Some(before), false) => {
                let mut patch = merge::difference(&after.data, &before.data);
                // What was made from these fields went with the edit, and a newer one must not stop
                // the undo.
                let touched: Vec<String> = patch.keys().cloned().collect();
                patch.retain(|made, _| {
                    !touched
                        .iter()
                        .any(|field| made_from(made).contains(&&**field))
                });
                let mut found = merge::conflicts(Some(&after.data), &now.data, &patch);
                found.retain(|conflict| !goes_together(now.kind, conflict, &mut patch));
                merge::apply(&mut next.data, patch);
                found
            }
            // It is already gone, or already back.
            (None, _) | (Some(_), true) => return Ok(()),
        };
        self.add_conflicts(after.id, found);
        let is_approved = next.data.get("status") == Some(&"approved".into());
        if next.kind == Kind::Scene && !is_approved {
            self.opened.insert(after.id);
        }
        if next != now {
            self.after.insert(after.id, next);
        }
        Ok(())
    }

    /// Types every result and checks each entity on its own.
    pub fn settle(self, mode: Mode) -> Result<Settled, Stop> {
        if !self.conflicts.is_empty() {
            return Err(Stop::Conflicts(self.conflicts));
        }
        let mut edits = Vec::with_capacity(self.after.len());
        for (id, mut after) in self.after {
            let before = self.current.get(&id);
            if before.is_none() && after.deleted {
                continue;
            }
            if before.is_some() {
                rules::check_client_may_write(after.kind, false)?;
            }
            let old = before
                .filter(|before| !before.deleted)
                .map(parse)
                .transpose()?;
            let mut new = if after.deleted {
                None
            } else {
                Some(parse(&after)?)
            };
            if new.is_some() && mode == Mode::Edit {
                check_newer(before.filter(|before| !before.deleted), &mut after)?;
            }
            let changes_unseen = match (before, &old, &new) {
                (Some(before), Some(old), Some(new)) if mode == Mode::Undo => !newer::is_same(
                    (&before.data, &old.to_fields()?),
                    (&after.data, &new.to_fields()?),
                ),
                _ => false,
            };
            // One undo of a scene that was opened, changed and approved again goes from approved to approved.
            if !self.opened.contains(&id) || changes_unseen {
                rules::check_edit(old.as_ref(), new.as_ref(), mode, changes_unseen)?;
            }
            match (&old, &mut new) {
                (Some(Data::Cut(before)), Some(Data::Cut(after))) => {
                    after.drop_what_is_old(before, changes_unseen);
                }
                (Some(Data::Asset(before)), Some(Data::Asset(after))) => {
                    after.drop_loud_copies(before);
                }
                _ => {}
            }
            if let Some(new) = &new {
                after.data = new.write_over(&after.data)?;
            } else if let Some(before) = before {
                // Nothing checks an edit that came with the delete, so it goes too.
                after.data.clone_from(&before.data);
            }
            after.rev = before.map_or(0, |before| before.rev) + 1;
            edits.push(Edit {
                before: old,
                after: new,
                snapshot: after,
                changes_unseen,
            });
        }
        Ok(Settled {
            edits,
            mode,
            opened: self.opened,
        })
    }

    fn latest(&self, id: Uuid) -> Result<Snapshot, Refusal> {
        self.after
            .get(&id)
            .or_else(|| self.current.get(&id))
            .cloned()
            .ok_or_else(|| Refusal::new("not_found", "ALM doesn't have that item."))
    }

    /// The fields an edit was based on, or `None` for a revision the server does not know.
    fn base<'a>(&'a self, current: &'a Snapshot, rev: i64) -> Option<&'a Fields> {
        if rev == current.rev {
            Some(&current.data)
        } else {
            self.bases.get(&(current.id, rev))
        }
    }

    fn add_conflicts(&mut self, id: Uuid, found: Vec<FieldConflict>) {
        let found = found.into_iter().map(|conflict| Conflict { id, conflict });
        self.conflicts.extend(found);
    }
}

/// Puts what an undo takes back together with what came since, if they are about other things.
fn goes_together(kind: Kind, conflict: &FieldConflict, patch: &mut Fields) -> bool {
    let FieldConflict {
        field,
        base,
        theirs,
        yours,
    } = conflict;
    if !is_mergeable(kind, field) {
        return false;
    }
    let both = if field == PREVIS && yours.is_null() {
        // The clip that came since is of the very thing that goes, so it goes along.
        let is_same = |part: &str| base.get(part) == theirs.get(part);
        (is_same("spec") && is_same("mode")).then_some(Value::Null)
    } else {
        merge::both(base, yours, theirs)
    };
    both.is_some_and(|both| {
        patch.insert(field.clone(), both);
        true
    })
}

/// The director's shot in 3D, and in the same field the clip that the worker made of it.
const PREVIS: &str = "previs";

/// Lists and maps of things that stand by themselves. Taking back one of them leaves alone what
/// came to the others since, such as an agent's next suggestion.
fn is_mergeable(kind: Kind, field: &str) -> bool {
    const SHEET: &[&str] = &[
        "referenceAssetIds",
        "sheet",
        "outfits",
        "propIds",
        "colors",
        "catchphrases",
        "neverSays",
        "sayAs",
        "recipes",
        "proposals",
        "mockups",
        "looks",
    ];
    kind == Kind::Character && SHEET.contains(&field)
        || kind == Kind::Scene && ["outfits", PREVIS].contains(&field)
}

/// The fields that what is in this field was made from. Field names here belong to one kind each.
fn made_from(field: &str) -> &'static [&'static str] {
    match field {
        "renderAssetId" => &["sections", "mix", "signs", "captions", "look"],
        "soundCheck" => &["sections", "mix"],
        "derived" => &["silentOnly"],
        _ => &[],
    }
}

/// Whether the patch brings something that was made from this field.
fn is_shown_in(field: &str, patch: &Fields) -> bool {
    let mut files = patch.iter().filter(|(_, file)| !file.is_null());
    files.any(|(file, _)| made_from(file).contains(&field))
}

/// Somebody deleted what this edit would change.
fn gone(id: Uuid) -> Conflict {
    Conflict {
        id,
        conflict: FieldConflict {
            field: "deleted".to_owned(),
            base: Value::Bool(false),
            theirs: Value::Bool(true),
            yours: Value::Bool(false),
        },
    }
}

/// Checks and completes the fields of an edit that this release doesn't know.
fn check_newer(before: Option<&Snapshot>, after: &mut Snapshot) -> Result<(), Refusal> {
    let kind = after.kind;
    newer::check_edit(
        before.map(|before| &before.data),
        &mut after.data,
        |fields| Data::rewrite(kind, fields).ok(),
    )
}

fn parse(snapshot: &Snapshot) -> Result<Data, Refusal> {
    Data::parse(snapshot.kind, snapshot.data.clone())
}

#[derive(Debug)]
struct Edit {
    before: Option<Data>,
    after: Option<Data>,
    snapshot: Snapshot,
    /// An undo changes a field that this release doesn't know. It may be about anything, so every
    /// rule takes it for the worst.
    changes_unseen: bool,
}

impl Edit {
    fn is_new(&self) -> bool {
        self.snapshot.rev == 1
    }

    /// References this edit adds. Old ones are left alone, because a target deleted later must
    /// not stop the director from typing.
    fn new_refs(&self) -> Vec<crate::data::Ref> {
        let old = self.before.as_ref().map_or_default(Data::refs);
        let mut refs = self.after.as_ref().map_or_default(Data::refs);
        refs.retain(|wanted| !old.contains(wanted));
        refs
    }

    /// The product this edit files it under.
    fn new_product(&self) -> Option<Uuid> {
        let old = self.before.as_ref().and_then(Data::product);
        let new = self.after.as_ref().and_then(Data::product);
        new.filter(|_| new != old)
    }

    /// The picture this edit makes a kit's icon.
    fn new_icon(&self) -> Option<Uuid> {
        let icon = |data: &Option<Data>| match data {
            Some(Data::Brand(kit)) => kit.icon_asset_id,
            _ => None,
        };
        icon(&self.after).filter(|new| icon(&self.before) != Some(*new))
    }

    /// The pictures this edit puts on a character's sheet. The same one in another place is new
    /// there.
    fn new_pictures(&self) -> Vec<Placed> {
        let before = self.before.as_ref().map_or_default(placed_in);
        let mut new = self.after.as_ref().map_or_default(placed_in);
        new.retain(|picture| !before.contains(picture));
        new
    }

    /// Who this edit dresses in a scene, and in what.
    fn new_outfits(&self) -> Vec<(Uuid, String)> {
        let outfits = |data: &Option<Data>| match data {
            Some(Data::Scene(scene)) => scene.outfits.clone().unwrap_or_default(),
            _ => BTreeMap::new(),
        };
        let before = outfits(&self.before);
        let mut new = outfits(&self.after);
        new.retain(|who, what| before.get(who) != Some(what));
        new.into_iter().collect()
    }

    /// Leaves out an outfit that its character doesn't have, or a character the film can't reach.
    /// It counts as none anyway, and a scene that is split, copied or joined may still name one that
    /// went since.
    fn drop_missing_outfits(&mut self, neighbors: &Neighbors) -> Result<(), Refusal> {
        let mut missing = self.new_outfits();
        missing.retain(|(who, what)| {
            let Some((project, Data::Character(character))) = neighbors.get(who) else {
                return true;
            };
            let mut has = character.all_outfits();
            let is_in_reach = project.is_none() || *project == self.snapshot.project_id;
            !is_in_reach || !has.any(|outfit| outfit.id == *what)
        });
        if missing.is_empty() {
            return Ok(());
        }
        if let Some(Data::Scene(scene)) = &mut self.after {
            let mut outfits = scene.outfits.take().unwrap_or_default();
            outfits.retain(|who, _| !missing.iter().any(|(gone, _)| gone == who));
            scene.outfits = (!outfits.is_empty()).then_some(outfits);
            self.snapshot.data = Data::from((**scene).clone()).write_over(&self.snapshot.data)?;
        }
        Ok(())
    }

    /// The kit that named the product may have joined another one since. An undo then files this
    /// under that, where the kit is now.
    fn follow_product(&mut self, neighbors: &Neighbors, deleted: &Neighbors) {
        let kit = self.new_product();
        let kit = kit.and_then(|kit| neighbors.get(&kit).or_else(|| deleted.get(&kit)));
        if let Some((_, Data::Brand(kit))) = kit
            && let Some(product) = kit.product_id
        {
            let field = ("productId".to_owned(), Value::String(product.to_string()));
            self.snapshot.data.extend([field]);
        }
    }

    /// The scenes a changed beat was in and is in.
    fn beat_scenes(&self) -> Vec<Uuid> {
        if self.before == self.after && !self.changes_unseen {
            return Vec::new();
        }
        [&self.before, &self.after]
            .into_iter()
            .filter_map(|data| match data {
                Some(Data::Beat(beat)) => Some(beat.scene_id),
                _ => None,
            })
            .collect()
    }

    /// The scene that gets a shot by this edit whose take is already picked. A picked take wins its
    /// lines, so in an approved scene it could change what plays.
    fn brings_pick_to(&self) -> Option<Uuid> {
        let Some(Data::Shot(after)) = &self.after else {
            return None;
        };
        let was_there =
            matches!(&self.before, Some(Data::Shot(before)) if before.scene_id == after.scene_id);
        (after.picked_take_id.is_some() && !was_there).then_some(after.scene_id)
    }

    /// The version a new version of a kit was made from.
    fn made_from_kit(&self) -> Option<Uuid> {
        match (&self.before, &self.after) {
            (None, Some(Data::Brand(kit))) => kit.previous_id,
            _ => None,
        }
    }

    /// A project is its own home.
    fn home(&self) -> Option<Uuid> {
        if self.snapshot.kind == Kind::Project {
            Some(self.snapshot.id)
        } else {
            self.snapshot.project_id
        }
    }
}

/// A plan whose results are typed, waiting to be checked against their neighbors.
#[derive(Debug)]
pub struct Settled {
    edits: Vec<Edit>,
    mode: Mode,
    opened: BTreeSet<Uuid>,
}

impl Settled {
    /// Entities outside this change that [`Self::finish`] has to see.
    pub fn needs(&self) -> Vec<Uuid> {
        self.edits
            .iter()
            .flat_map(|edit| {
                let refs = edit.new_refs();
                refs.into_iter()
                    .map(|wanted| wanted.id)
                    .chain(edit.new_product())
                    .chain(edit.new_icon())
                    .chain(edit.new_pictures().into_iter().map(|picture| picture.id))
                    .chain(edit.new_outfits().into_iter().map(|(who, _)| who))
                    .chain(edit.beat_scenes())
                    .chain(edit.home())
            })
            .collect()
    }

    /// What an agent changes or takes away that the director's approval may stand on. The caller finds out
    /// where it does, for [`Self::check_author`].
    pub fn at_risk(&self, author: &Author) -> Vec<Uuid> {
        if author.r#type != AuthorType::Agent {
            return Vec::new();
        }
        let risky = self.edits.iter().filter(|edit| match edit.before {
            Some(Data::Project(_) | Data::Shot(_) | Data::Take(_) | Data::Cut(_)) => {
                edit.before != edit.after
            }
            Some(Data::Asset(_)) => edit.after.is_none(),
            _ => false,
        });
        let risky = risky.map(|edit| edit.snapshot.id);
        risky
            .chain(self.edits.iter().filter_map(Edit::brings_pick_to))
            .collect()
    }

    /// The versions that an agent's new versions of a kit were made from, for [`Self::check_author`].
    pub fn earlier_kits(&self, author: &Author) -> Vec<Uuid> {
        if author.r#type != AuthorType::Agent {
            return Vec::new();
        }
        self.edits.iter().filter_map(Edit::made_from_kit).collect()
    }

    /// Keeps an agent off everything that is the director's call, whether it edits, deletes or undoes.
    /// `approved` has what an approval stands on, and whether it can be seen or heard there. `kits`
    /// has the versions before new ones, because what he put on a kit stays on the next.
    pub fn check_author(
        &self,
        author: &Author,
        approved: &BTreeMap<Uuid, bool>,
        kits: &BTreeMap<Uuid, Data>,
        leave: &Leave,
    ) -> Result<(), Refusal> {
        if author.r#type != AuthorType::Agent {
            return Ok(());
        }
        self.edits.iter().try_for_each(|edit| {
            let (before, after) = (edit.before.as_ref(), edit.after.as_ref());
            if edit.changes_unseen {
                return Err(rules::owner_decides());
            }
            let earlier = edit.made_from_kit().and_then(|kit| kits.get(&kit));
            let is_making = leave.making == Some(edit.snapshot.id);
            rules::check_agent(before.or(earlier), after, is_making, &leave.shown)?;
            if let Some(scene) = edit.brings_pick_to()
                && approved.contains_key(&scene)
            {
                return Err(rules::owner_decides());
            }
            approved.get(&edit.snapshot.id).map_or(Ok(()), |is_seen| {
                rules::check_agent_keeps(before, after, *is_seen)
            })
        })
    }

    /// The scenes an agent deletes. The caller loads what is in them for [`Self::left_behind`].
    pub fn deleted_scenes(&self, author: &Author) -> Vec<Uuid> {
        if author.r#type != AuthorType::Agent {
            return Vec::new();
        }
        let scenes = self
            .edits
            .iter()
            .filter(|edit| matches!((&edit.before, &edit.after), (Some(Data::Scene(_)), None)));
        scenes.map(|edit| edit.snapshot.id).collect()
    }

    /// The lines and shots that would stay in a deleted scene. The agent didn't name them, so it
    /// may not know about them. `inside` is everything that was in those scenes.
    pub fn left_behind<'a>(
        &self,
        inside: impl Iterator<Item = (Uuid, &'a Fields)>,
    ) -> Vec<Conflict> {
        let after = |id: Uuid| {
            let mut edits = self.edits.iter();
            edits
                .find(|edit| edit.snapshot.id == id)
                .map(|edit| &edit.after)
        };
        let is_gone = |scene: Uuid| matches!(after(scene), Some(None));
        let stays = inside.filter(|(id, _)| match after(*id) {
            Some(Some(Data::Beat(beat))) => is_gone(beat.scene_id),
            Some(Some(Data::Shot(shot))) => is_gone(shot.scene_id),
            Some(_) => false,
            None => true,
        });
        let conflicts = stays.map(|(id, data)| Conflict {
            id,
            conflict: FieldConflict {
                field: "sceneId".to_owned(),
                base: Value::Null,
                theirs: data.get("sceneId").cloned().unwrap_or_default(),
                yours: Value::Null,
            },
        });
        conflicts.collect()
    }

    /// The films that would get another kit. The caller finds out which are approved, for
    /// [`Self::check_kits`].
    pub fn rebranded(&self) -> Vec<Uuid> {
        let films = self
            .edits
            .iter()
            .filter(|edit| match (&edit.before, &edit.after) {
                (Some(Data::Project(before)), Some(Data::Project(after))) => {
                    before.brand_id != after.brand_id
                }
                _ => false,
            });
        films.map(|edit| edit.snapshot.id).collect()
    }

    /// The first versions that would join another product. The caller loads what is filed under
    /// them, for [`Self::check_kits`].
    pub fn joining(&self) -> Vec<Uuid> {
        let kits = self
            .edits
            .iter()
            .filter(|edit| edit.before.is_some() && edit.snapshot.kind == Kind::Brand);
        let kits = kits.filter(|edit| edit.new_product().is_some());
        kits.map(|edit| edit.snapshot.id).collect()
    }

    /// Keeps the kit of an approved film, and the first version of a product that has more in it.
    /// `filed` has the product of everything that is filed under a kit in [`Self::joining`].
    pub fn check_kits(
        &self,
        approved: &[Uuid],
        filed: impl IntoIterator<Item = Uuid>,
    ) -> Result<(), Refusal> {
        if !approved.is_empty() {
            return Err(rules::keeps_kit());
        }
        let joining = self.joining();
        let joins = |kit: Option<Uuid>| kit.is_some_and(|kit| joining.contains(&kit));
        let stays = |id: Uuid| {
            let Some(edit) = self.edits.iter().find(|edit| edit.snapshot.id == id) else {
                return true;
            };
            match (&edit.before, &edit.after) {
                // Without a product of its own, a film goes where its kit goes.
                (Some(Data::Project(before)), Some(Data::Project(after)))
                    if after.product_id.is_none() =>
                {
                    before.brand_id == after.brand_id || joins(after.brand_id)
                }
                (_, after) => joins(after.as_ref().and_then(Data::product)),
            }
        };
        if filed.into_iter().any(stays) {
            return Err(Refusal::new(
                "fixed",
                "This version names a product that has other versions or films in it. Give those \
                 their new `productId` in the same change.",
            ));
        }
        Ok(())
    }

    /// Everything this changes or deletes.
    pub fn ids(&self) -> impl Iterator<Item = Uuid> {
        self.edits.iter().map(|edit| edit.snapshot.id)
    }

    /// The live files this changes or brings back.
    pub fn files(&self) -> impl Iterator<Item = &Snapshot> {
        let live = self.edits.iter().filter(|edit| edit.after.is_some());
        let files = live.filter(|edit| edit.snapshot.kind == Kind::Asset);
        files.map(|edit| &edit.snapshot)
    }

    /// Says of every file here whether it is a photo of a real person, by its bytes.
    pub fn mark_photos(&mut self, photos: &BTreeMap<String, bool>) -> Result<(), Refusal> {
        for edit in &mut self.edits {
            if let Some(Data::Asset(file)) = &mut edit.after
                && let Some(is_photo) = photos.get(file.sha256.as_str())
            {
                file.photo_of_person = is_photo.then_some(true);
                edit.snapshot.data =
                    Data::from((**file).clone()).write_over(&edit.snapshot.data)?;
            }
        }
        Ok(())
    }

    /// Checks locks, projects and references, then returns what to store.
    pub fn finish(mut self, others: &BTreeMap<Uuid, Snapshot>) -> Result<Vec<Snapshot>, Refusal> {
        let mut neighbors = HashMap::new();
        let mut deleted = HashMap::new();
        for (id, other) in others {
            let place = if other.deleted {
                &mut deleted
            } else {
                &mut neighbors
            };
            place.insert(*id, (other.project_id, parse(other)?));
        }
        for edit in &self.edits {
            let project = edit.snapshot.project_id;
            if let Some(data) = &edit.after {
                neighbors.insert(edit.snapshot.id, (project, data.clone()));
            } else {
                let gone = neighbors.remove(&edit.snapshot.id);
                let gone = gone.or_else(|| Some((project, edit.before.clone()?)));
                deleted.extend(gone.map(|gone| (edit.snapshot.id, gone)));
            }
        }
        for edit in &mut self.edits {
            match self.mode {
                Mode::Edit => edit.drop_missing_outfits(&neighbors)?,
                Mode::Undo => edit.follow_product(&neighbors, &deleted),
            }
        }
        for edit in &self.edits {
            self.check_beat_unlocked(edit, &neighbors)?;
            if self.mode == Mode::Edit {
                check_home(edit, &neighbors)?;
                check_refs(edit, &neighbors)?;
                check_product(edit, &neighbors, &deleted)?;
                check_icon(edit, &neighbors)?;
                check_pictures(edit, &neighbors)?;
            }
        }
        Ok(self.edits.into_iter().map(|edit| edit.snapshot).collect())
    }

    /// An approved scene locks its beats too, unless this same change opens or approves it.
    fn check_beat_unlocked(&self, edit: &Edit, neighbors: &Neighbors) -> Result<(), Refusal> {
        for scene in edit.beat_scenes() {
            let touched = self.edits.iter().find(|other| other.snapshot.id == scene);
            let was_locked =
                touched.is_none_or(|scene| scene.before.as_ref().is_some_and(rules::is_locked));
            let is_locked = neighbors
                .get(&scene)
                .is_some_and(|(_, scene)| rules::is_locked(scene));
            if was_locked && is_locked && !self.opened.contains(&scene) {
                return Err(rules::locked(Kind::Scene));
            }
        }
        Ok(())
    }
}

type Neighbors = HashMap<Uuid, (Option<Uuid>, Data)>;

fn check_home(edit: &Edit, neighbors: &Neighbors) -> Result<(), Refusal> {
    let Snapshot {
        kind, project_id, ..
    } = &edit.snapshot;
    if !edit.is_new() {
        return Ok(());
    }
    match project_id {
        Some(_) if *kind == Kind::Project => Err(Refusal::invalid(
            "A project can't be inside another project.",
        )),
        Some(_) if *kind == Kind::Campaign => Err(Refusal::invalid(
            "A campaign belongs to a workspace, so leave out the project.",
        )),
        None if kind.needs_project() => Err(Refusal::invalid(format!(
            "A {kind} has to belong to a project."
        ))),
        Some(id) if !matches!(neighbors.get(id), Some((_, Data::Project(_)))) => Err(Refusal::new(
            "bad_reference",
            "That project isn't in ALM any more.",
        )),
        _ => Ok(()),
    }
}

fn check_refs(edit: &Edit, neighbors: &Neighbors) -> Result<(), Refusal> {
    let home = edit.home();
    let copied = copied_refs(edit, neighbors);
    for wanted in edit.new_refs() {
        if copied.contains(&wanted) {
            continue;
        }
        if wanted.id == edit.snapshot.id {
            let message = format!("A {} can't point at itself.", wanted.kind);
            return Err(Refusal::new("bad_reference", message));
        }
        let target = neighbors
            .get(&wanted.id)
            .map(|(project, data)| (*project, data));
        rules::check_ref(wanted, home, target)?;
        if let (Some(cut), Some((_, film))) = (&edit.after, target) {
            rules::check_version(cut, wanted.id, film)?;
        }
    }
    Ok(())
}

/// What a new cut has from the one it was made from, such as the first edit to an approved cut. A scene
/// or a file deleted since is no reason to refuse it. Which film a cut is a version of is always checked.
fn copied_refs(edit: &Edit, neighbors: &Neighbors) -> Vec<crate::data::Ref> {
    let Some(Data::Cut(cut)) = edit.after.as_ref().filter(|_| edit.is_new()) else {
        return Vec::new();
    };
    let parent = cut.parent_id.and_then(|id| neighbors.get(&id));
    let Some((_, data @ Data::Cut(_))) = parent.filter(|(home, _)| *home == edit.home()) else {
        return Vec::new();
    };
    let mut refs = data.refs();
    refs.retain(|copied| copied.kind != Kind::Cut);
    refs
}

fn check_product(edit: &Edit, neighbors: &Neighbors, deleted: &Neighbors) -> Result<(), Refusal> {
    let Some(product) = edit.new_product() else {
        return Ok(());
    };
    let kit = neighbors.get(&product).or_else(|| deleted.get(&product));
    let kit = kit.map(|(project, data)| (*project, data));
    rules::check_product(product, edit.home(), kit)
}

fn check_icon(edit: &Edit, neighbors: &Neighbors) -> Result<(), Refusal> {
    let Some(icon) = edit.new_icon() else {
        return Ok(());
    };
    match neighbors.get(&icon) {
        Some((_, Data::Asset(file))) if file.media == Media::Image => Ok(()),
        _ => Err(Refusal::invalid("An icon has to be a picture.")),
    }
}

/// A picture on a character's sheet.
#[derive(Debug, PartialEq, Eq)]
struct Placed {
    id: Uuid,
    /// The id of the place, or of the recipe.
    at: String,
    /// `None` in a recipe.
    view: Option<View>,
    is_chosen: bool,
}

fn placed_in(data: &Data) -> Vec<Placed> {
    let Data::Character(character) = data else {
        return Vec::new();
    };
    let sheet = character.all_places().flat_map(|place| {
        let put = |id: Uuid, is_chosen: bool| Placed {
            id,
            at: place.id.clone(),
            view: Some(place.view),
            is_chosen,
        };
        let tried = place.candidate_ids.iter().map(move |id| put(*id, false));
        tried.chain(place.asset_id.map(|id| put(id, true)))
    });
    let recipes = character.all_recipes().flat_map(|recipe| {
        let used = recipe.reference_asset_ids.iter();
        used.map(|id| Placed {
            id: *id,
            at: recipe.id.clone(),
            view: None,
            is_chosen: true,
        })
    });
    sheet.chain(recipes).collect()
}

fn check_pictures(edit: &Edit, neighbors: &Neighbors) -> Result<(), Refusal> {
    for picture in edit.new_pictures() {
        let Some((_, Data::Asset(file))) = neighbors.get(&picture.id) else {
            let why = "That picture isn't in ALM any more.";
            return Err(Refusal::new("bad_reference", why));
        };
        match picture.view {
            Some(view) => rules::check_picture(file, view, picture.is_chosen)?,
            None => rules::check_drawn(file)?,
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
