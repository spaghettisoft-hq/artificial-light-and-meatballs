//! `edit_script`: several edits to scenes and beats as one change.

use alm_core::data::story::{Advance, Beat, Scene, SceneStatus};
use alm_core::data::{Data, Kind, Shot};
use alm_core::{Rank, Refusal};
use alm_protocol::Op;
use schemars::JsonSchema;
use serde::Deserialize;
use uuid::Uuid;

use super::desk::{Desk, Item, Page, Patch, create, of};
use crate::error::ApiError;

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct EditScript {
    project_id: Uuid,
    /// What this does, in a few words the director reads in the history, such as "Tightened the ending".
    label: String,
    /// Done in order, all or none.
    edits: Vec<Edit>,
}

/// `rev` is the one you read. `after` is the id this should follow, or `start`. Leave it out for
/// the end.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(
    tag = "do",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Edit {
    AddScene {
        title: String,
        after: Option<String>,
        action: Option<String>,
        sound: Option<String>,
        /// Its beats, in order.
        beats: Option<Vec<NewBeat>>,
    },
    ChangeScene {
        scene_id: Uuid,
        rev: i64,
        title: Option<String>,
        action: Option<String>,
        sound: Option<String>,
    },
    MoveScene {
        scene_id: Uuid,
        rev: i64,
        after: Option<String>,
    },
    /// Cuts a scene in two. These beats go to the new scene. They have to be the last ones in it.
    SplitScene {
        scene_id: Uuid,
        beats: Vec<Seen>,
        /// The new scene's title.
        title: String,
    },
    /// Adds a scene's words, beats, shots and notes to the end of another, and removes it.
    MergeScene {
        scene_id: Uuid,
        rev: i64,
        into_scene_id: Uuid,
        into_rev: i64,
    },
    /// Removes a scene with everything in it.
    DeleteScene {
        scene_id: Uuid,
        rev: i64,
        /// Every beat and shot in the scene, so nothing goes that you haven't read.
        contents: Vec<Seen>,
    },
    AddBeat {
        scene_id: Uuid,
        after: Option<String>,
        beat: NewBeat,
    },
    /// Changes the fields you pass. An empty `speaker` or `characterId` clears it.
    ChangeBeat(ChangedBeat),
    MoveBeat {
        beat_id: Uuid,
        rev: i64,
        /// Leave it out to stay in the same scene.
        scene_id: Option<Uuid>,
        after: Option<String>,
    },
    DeleteBeat {
        beat_id: Uuid,
        rev: i64,
    },
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChangedBeat {
    beat_id: Uuid,
    rev: i64,
    speaker: Option<String>,
    character_id: Option<String>,
    line: Option<String>,
    action: Option<String>,
    /// Hold the beat this long, or 0 to fit the line. Leave it out to keep its length.
    frames: Option<u32>,
    /// Silence before it.
    gap_frames: Option<u32>,
}

/// Something you read, at the rev you read it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Seen {
    id: Uuid,
    rev: i64,
}

/// One line, or one silent moment with an empty line.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewBeat {
    line: String,
    speaker: Option<String>,
    character_id: Option<Uuid>,
    action: Option<String>,
    /// How long it lasts. Leave it out to fit the line.
    frames: Option<u32>,
    /// Silence before it.
    gap_frames: Option<u32>,
}

pub(super) async fn edit_script(desk: &Desk<'_>, args: EditScript) -> Result<String, ApiError> {
    desk.project(args.project_id).await?;
    let kinds = [Kind::Scene, Kind::Beat, Kind::Shot, Kind::Note];
    let mut board = Board::new(args.project_id, desk.all(args.project_id, &kinds).await?);
    let mut link = desk.link(args.project_id);
    if args.edits.is_empty() {
        return Err(Refusal::invalid("Say what to change in `edits`.").into());
    }
    for (number, edit) in args.edits.into_iter().enumerate() {
        let scene = board.edit(edit).map_err(|refusal| {
            let message = format!("Edit {}: {} Nothing changed.", number + 1, refusal.message);
            Refusal::new(refusal.code, message)
        })?;
        link = desk.scene_link(args.project_id, scene);
    }
    let change = desk.change(&args.label, board.ops).await?;
    let mut text = "Done.\n".to_owned();
    for entity in change.done.entities.iter().filter(|entity| !entity.deleted) {
        let is_new = if entity.rev == 1 { "new " } else { "" };
        text.line(format_args!(
            "{is_new}{}={} rev={}",
            entity.kind, entity.id, entity.rev
        ));
    }
    Ok(text + &change.receipt(&link))
}

struct Card {
    id: Uuid,
    scene: Scene,
    beats: Vec<Row>,
}

#[derive(Clone)]
struct Row {
    id: Uuid,
    rev: i64,
    order: Rank,
}

/// The script as it will be after the edits so far, and the ops that get it there.
struct Board {
    project: Uuid,
    scenes: Vec<Card>,
    /// Everything as it was, for the shots and notes that follow their scene around.
    all: Vec<Item>,
    ops: Vec<Op>,
}

impl Board {
    fn new(project: Uuid, all: Vec<Item>) -> Self {
        let mut scenes: Vec<Card> = of::<Scene>(&all)
            .map(|(item, scene)| Card {
                id: item.id,
                scene: scene.clone(),
                beats: Vec::new(),
            })
            .collect();
        scenes.sort_by(|a, b| (&a.scene.order, a.id).cmp(&(&b.scene.order, b.id)));
        let mut beats: Vec<(&Item, &Beat)> = of(&all).collect();
        beats.sort_by_key(|(item, beat)| (&beat.order, item.id));
        for (item, beat) in beats {
            if let Some(card) = scenes.iter_mut().find(|card| card.id == beat.scene_id) {
                card.beats.push(Row {
                    id: item.id,
                    rev: item.rev,
                    order: beat.order.clone(),
                });
            }
        }
        Self {
            project,
            scenes,
            all,
            ops: Vec::new(),
        }
    }

    /// Does one edit and says which scene to look at.
    fn edit(&mut self, edit: Edit) -> Result<Uuid, Refusal> {
        match edit {
            Edit::AddScene {
                title,
                after,
                action,
                sound,
                beats,
            } => {
                let at = place(&self.scene_ids(), after.as_deref())?;
                let words = (title, action.unwrap_or_default(), sound.unwrap_or_default());
                let id = self.add_scene(at, words)?;
                for beat in beats.unwrap_or_default() {
                    self.add_beat(id, None, beat)?;
                }
                Ok(id)
            }
            Edit::ChangeScene {
                scene_id,
                rev,
                title,
                action,
                sound,
            } => {
                let patch = Patch::default()
                    .set("title", &title)?
                    .set("action", &action)?
                    .set("sound", &sound)?;
                self.push(patch, scene_id, rev)?;
                // A later edit in this call builds on these words.
                let at = self.find_scene(scene_id)?;
                let scene = &mut self.card(at)?.scene;
                scene.title = title.unwrap_or_else(|| scene.title.clone());
                scene.action = action.unwrap_or_else(|| scene.action.clone());
                scene.sound = sound.unwrap_or_else(|| scene.sound.clone());
                Ok(scene_id)
            }
            Edit::MoveScene {
                scene_id,
                rev,
                after,
            } => self.move_scene(scene_id, rev, after.as_deref()),
            Edit::SplitScene {
                scene_id,
                beats,
                title,
            } => self.split(scene_id, &beats, title),
            Edit::MergeScene {
                scene_id,
                rev,
                into_scene_id,
                into_rev,
            } => self.merge((scene_id, rev), (into_scene_id, into_rev)),
            Edit::DeleteScene {
                scene_id,
                rev,
                contents,
            } => self.delete_scene((scene_id, rev), &contents),
            Edit::AddBeat {
                scene_id,
                after,
                beat,
            } => self.add_beat(scene_id, after.as_deref(), beat),
            Edit::ChangeBeat(beat) => self.change_beat(beat),
            Edit::MoveBeat {
                beat_id,
                rev,
                scene_id,
                after,
            } => self.move_beat((beat_id, rev), scene_id, after.as_deref()),
            Edit::DeleteBeat { beat_id, rev } => {
                let (at, row) = self.find_beat(beat_id)?;
                let card = self.card(at)?;
                card.beats.remove(row);
                let scene = card.id;
                self.ops.push(Op::Delete {
                    id: beat_id,
                    base_rev: rev,
                });
                Ok(scene)
            }
        }
    }

    fn change_beat(&mut self, new: ChangedBeat) -> Result<Uuid, Refusal> {
        let (at, _) = self.find_beat(new.beat_id)?;
        let patch = Patch::default()
            .set("line", new.line)?
            .set("action", new.action)?
            .set("advance", new.frames.map(advance))?
            .set("gapFrames", new.gap_frames)?
            .set_or_clear("speaker", new.speaker)
            .set_or_clear("characterId", new.character_id);
        self.push(patch, new.beat_id, new.rev)?;
        Ok(self.card(at)?.id)
    }

    fn add_scene(
        &mut self,
        at: usize,
        (title, action, sound): (String, String, String),
    ) -> Result<Uuid, Refusal> {
        let id = Uuid::now_v7();
        let scene = Scene {
            order: self.scene_rank(at)?,
            title,
            status: SceneStatus::Open,
            action,
            sound,
            frame_asset_id: None,
            set_id: None,
            source: None,
            min_frames: None,
            outfits: None,
            ways: None,
            way: None,
            bookend: None,
            previs: None,
        };
        self.ops
            .push(create(id, self.project, &scene.clone().into())?);
        let card = Card {
            id,
            scene,
            beats: Vec::new(),
        };
        self.scenes.insert(at, card);
        Ok(id)
    }

    fn move_scene(&mut self, id: Uuid, rev: i64, after: Option<&str>) -> Result<Uuid, Refusal> {
        let mut card = self.scenes.remove(self.find_scene(id)?);
        let at = place(&self.scene_ids(), after)?;
        card.scene.order = self.scene_rank(at)?;
        let patch = Patch::default().set("order", &card.scene.order)?;
        self.push(patch, id, rev)?;
        self.scenes.insert(at, card);
        Ok(id)
    }

    fn split(&mut self, id: Uuid, beats: &[Seen], title: String) -> Result<Uuid, Refusal> {
        let at = self.find_scene(id)?;
        let row = self.beat_ids(at)?.len().saturating_sub(beats.len());
        let moved = self.card(at)?.beats.split_off(row);
        let is_same = moved
            .iter()
            .map(|beat| beat.id)
            .eq(beats.iter().map(|beat| beat.id));
        if row == 0 || moved.is_empty() || !is_same {
            return Err(Refusal::invalid(
                "`beats` has to list the last beats of that scene in order, and leave at least one. \
                 Read it again if somebody added one.",
            ));
        }
        let new = self.add_scene(at + 1, (title, String::new(), String::new()))?;
        // Nobody changes clothes because a scene got cut in two.
        if let Some(outfits) = self.card(at)?.scene.outfits.clone() {
            self.push(Patch::default().set("outfits", &outfits)?, new, 1)?;
            self.card(at + 1)?.scene.outfits = Some(outfits);
        }
        for beat in beats {
            self.push(Patch::default().set("sceneId", new)?, beat.id, beat.rev)?;
        }
        self.card(at + 1)?.beats = moved;
        let went = |beat: &Uuid| beats.iter().any(|seen| seen.id == *beat);
        self.follow((id, new), |shot| {
            !shot.beat_ids.is_empty() && shot.beat_ids.iter().all(went)
        })?;
        Ok(new)
    }

    fn merge(
        &mut self,
        (from, rev): (Uuid, i64),
        (into, into_rev): (Uuid, i64),
    ) -> Result<Uuid, Refusal> {
        if from == into {
            return Err(Refusal::invalid("A scene can't merge into itself."));
        }
        self.find_scene(into)?;
        let gone = self.scenes.remove(self.find_scene(from)?);
        let at = self.find_scene(into)?;
        let kept = &mut self.card(at)?.scene;
        kept.action = join(&kept.action, &gone.scene.action);
        kept.sound = join(&kept.sound, &gone.scene.sound);
        // Somebody dressed in both keeps what they wear in the scene that stays.
        if let Some(mut outfits) = gone.scene.outfits {
            outfits.extend(kept.outfits.take().unwrap_or_default());
            kept.outfits = Some(outfits);
        }
        let patch = Patch::default()
            .set("action", &kept.action)?
            .set("sound", &kept.sound)?
            .set("outfits", &kept.outfits)?;
        self.push(patch, into, into_rev)?;
        for beat in gone.beats {
            let end = self.card(at)?.beats.len();
            let order = self.beat_rank(at, end)?;
            let patch = Patch::default()
                .set("sceneId", into)?
                .set("order", &order)?;
            self.push(patch, beat.id, beat.rev)?;
            self.card(at)?.beats.push(Row { order, ..beat });
        }
        self.follow((from, into), |_| true)?;
        for item in &mut self.all {
            let Data::Note(note) = &mut item.data else {
                continue;
            };
            if note.target.scene_id == Some(from) {
                note.target.scene_id = Some(into);
                let patch = Patch::default().set("target", &note.target)?;
                self.ops.push(patch.op(item.id, item.rev));
            }
        }
        self.ops.push(Op::Delete {
            id: from,
            base_rev: rev,
        });
        Ok(into)
    }

    /// Moves a scene's shots to another scene.
    fn follow(
        &mut self,
        (from, into): (Uuid, Uuid),
        goes: impl Fn(&Shot) -> bool,
    ) -> Result<(), Refusal> {
        for item in &mut self.all {
            let Data::Shot(shot) = &mut item.data else {
                continue;
            };
            if shot.scene_id == from && goes(shot) {
                shot.scene_id = into;
                let patch = Patch::default().set("sceneId", into)?;
                self.ops.push(patch.op(item.id, item.rev));
            }
        }
        Ok(())
    }

    fn delete_scene(&mut self, (id, rev): (Uuid, i64), seen: &[Seen]) -> Result<Uuid, Refusal> {
        let card = self.scenes.remove(self.find_scene(id)?);
        let shots = of::<Shot>(&self.all).filter(|(_, shot)| shot.scene_id == id);
        let inside = card.beats.iter().map(|beat| beat.id);
        for held in inside.chain(shots.map(|(item, _)| item.id)) {
            let base_rev = seen
                .iter()
                .find(|seen| seen.id == held)
                .map(|seen| seen.rev);
            let base_rev = base_rev.ok_or_else(|| {
                let message = format!("That scene also has {held}. Read it before you delete it.");
                Refusal::new("unread", message)
            })?;
            self.ops.push(Op::Delete { id: held, base_rev });
        }
        self.ops.push(Op::Delete { id, base_rev: rev });
        Ok(id)
    }

    fn add_beat(
        &mut self,
        scene: Uuid,
        after: Option<&str>,
        new: NewBeat,
    ) -> Result<Uuid, Refusal> {
        let at = self.find_scene(scene)?;
        let row = place(&self.beat_ids(at)?, after)?;
        let order = self.beat_rank(at, row)?;
        let id = Uuid::now_v7();
        let beat = Beat {
            scene_id: scene,
            order: order.clone(),
            speaker: new.speaker.filter(|speaker| !speaker.is_empty()),
            character_id: new.character_id,
            line: new.line,
            action: new.action.unwrap_or_default(),
            advance: advance(new.frames.unwrap_or_default()),
            gap_frames: new.gap_frames.unwrap_or_default(),
            frame_asset_id: None,
            r#move: None,
            gesture: None,
            alternates: Vec::new(),
            voice_asset_id: None,
            pace: None,
            from: None,
        };
        self.ops.push(create(id, self.project, &beat.into())?);
        self.card(at)?.beats.insert(row, Row { id, rev: 1, order });
        Ok(scene)
    }

    fn move_beat(
        &mut self,
        (id, rev): (Uuid, i64),
        scene: Option<Uuid>,
        after: Option<&str>,
    ) -> Result<Uuid, Refusal> {
        let (from, row) = self.find_beat(id)?;
        let to = match scene {
            Some(scene) => self.find_scene(scene)?,
            None => from,
        };
        let beat = self.card(from)?.beats.remove(row);
        let at = place(&self.beat_ids(to)?, after)?;
        let order = self.beat_rank(to, at)?;
        let card = self.card(to)?;
        card.beats.insert(
            at,
            Row {
                order: order.clone(),
                ..beat
            },
        );
        let scene = card.id;
        let patch = Patch::default()
            .set("sceneId", scene)?
            .set("order", order)?;
        self.push(patch, id, rev)?;
        Ok(scene)
    }

    fn push(&mut self, patch: Patch, id: Uuid, rev: i64) -> Result<(), Refusal> {
        if patch.is_empty() {
            return Err(Refusal::invalid("Say what to change."));
        }
        self.ops.push(patch.op(id, rev));
        Ok(())
    }

    fn card(&mut self, at: usize) -> Result<&mut Card, Refusal> {
        self.scenes.get_mut(at).ok_or_else(|| gone("scene"))
    }

    fn find_scene(&self, id: Uuid) -> Result<usize, Refusal> {
        let mut cards = self.scenes.iter();
        cards
            .position(|card| card.id == id)
            .ok_or_else(|| gone("scene"))
    }

    fn find_beat(&self, id: Uuid) -> Result<(usize, usize), Refusal> {
        let mut cards = self.scenes.iter().enumerate();
        cards
            .find_map(|(at, card)| {
                let row = card.beats.iter().position(|beat| beat.id == id)?;
                Some((at, row))
            })
            .ok_or_else(|| gone("beat"))
    }

    fn scene_ids(&self) -> Vec<Uuid> {
        self.scenes.iter().map(|card| card.id).collect()
    }

    fn beat_ids(&mut self, at: usize) -> Result<Vec<Uuid>, Refusal> {
        Ok(self.card(at)?.beats.iter().map(|beat| beat.id).collect())
    }

    fn scene_rank(&self, at: usize) -> Result<Rank, Refusal> {
        rank(self.scenes.iter().map(|card| &card.scene.order), at)
    }

    fn beat_rank(&mut self, at: usize, row: usize) -> Result<Rank, Refusal> {
        rank(self.card(at)?.beats.iter().map(|beat| &beat.order), row)
    }
}

/// A rank for a new item at `at`. Two people can give neighbors the same rank, so this looks for
/// the next one that is really higher.
fn rank<'a>(orders: impl Iterator<Item = &'a Rank>, at: usize) -> Result<Rank, Refusal> {
    let orders: Vec<&Rank> = orders.collect();
    let (before, rest) = orders.split_at(at.min(orders.len()));
    let low = before.last().copied();
    let high = rest
        .iter()
        .copied()
        .find(|order| low.is_none_or(|low| *order > low));
    Rank::between(low, high).ok_or_else(|| Refusal::invalid("There is no room there."))
}

/// A length, where 0 means as long as the line needs.
const fn advance(frames: u32) -> Advance {
    if frames == 0 {
        Advance::Auto
    } else {
        Advance::Frames { frames }
    }
}

fn place(ids: &[Uuid], after: Option<&str>) -> Result<usize, Refusal> {
    match after {
        None => Ok(ids.len()),
        Some("start") => Ok(0),
        Some(id) => ids
            .iter()
            .position(|known| known.to_string() == id)
            .map(|at| at + 1)
            .ok_or_else(|| Refusal::invalid("`after` has to be `start` or an id from there.")),
    }
}

fn join(first: &str, second: &str) -> String {
    match (first.is_empty(), second.is_empty()) {
        (true, _) => second.to_owned(),
        (_, true) => first.to_owned(),
        _ => format!("{first}\n{second}"),
    }
}

fn gone(kind: &str) -> Refusal {
    Refusal::new(
        "not_found",
        format!("That {kind} isn't in this project any more."),
    )
}
