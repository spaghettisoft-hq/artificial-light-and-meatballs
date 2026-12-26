use std::collections::{BTreeMap, HashMap};

use proptest::prelude::*;
use proptest::sample::Index;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Leave, Mode, Plan, Settled, Snapshot, Stop};
use crate::data::Kind;
use crate::{Author, Fields, Refusal, rules};

const PROJECT: Uuid = Uuid::from_u128(1);
const SCENE: Uuid = Uuid::from_u128(2);
const BEAT: Uuid = Uuid::from_u128(3);

/// The first two always have text. The others may be cleared.
const TEXTS: [&str; 4] = ["line", "action", "speaker", "gesture"];

#[derive(Debug, Clone)]
enum Step {
    /// A client catches up with the server. Until then it edits what it last saw.
    Read(usize),
    Write(usize, usize),
    Clear(usize, usize),
    Delete(usize),
    /// Undoes any change so far, old or new, and then asks again.
    Revert(Index),
}

fn steps() -> impl Strategy<Value = Vec<Step>> {
    let client = 0..2_usize;
    let step = prop_oneof![
        3 => client.clone().prop_map(Step::Read),
        4 => (client.clone(), 0..4_usize).prop_map(|(client, text)| Step::Write(client, text)),
        2 => (client.clone(), 2..4_usize).prop_map(|(client, text)| Step::Clear(client, text)),
        3 => client.prop_map(Step::Delete),
        5 => any::<Index>().prop_map(Step::Revert),
    ];
    prop::collection::vec(step, 1..60)
}

fn fields(value: Value) -> Fields {
    serde_json::from_value(value).unwrap()
}

fn snapshot(id: Uuid, kind: Kind, project_id: Option<Uuid>, data: Value) -> Snapshot {
    Snapshot {
        id,
        kind,
        project_id,
        rev: 1,
        data: fields(data),
        deleted: false,
    }
}

/// One beat, everything that ever happened to it, and two people who may be out of date.
struct World {
    others: BTreeMap<Uuid, Snapshot>,
    /// The state after each change. The first made the beat.
    states: Vec<Snapshot>,
    /// The state each client last read.
    seen: [usize; 2],
    /// The change in which each text was first typed. No text is ever typed twice.
    typed: HashMap<String, usize>,
}

impl World {
    fn new() -> Self {
        let project = json!({
            "type": "commercial", "title": "", "stage": "idea", "workspace": "studio",
            "fps": 24, "aspect": "16:9", "archived": false
        });
        let scene =
            json!({ "order": "a0", "title": "", "status": "open", "action": "", "sound": "" });
        let beat = json!({
            "sceneId": SCENE, "order": "a0", "line": "line 0", "action": "action 0",
            "speaker": "speaker 0", "gesture": "gesture 0", "advance": { "type": "auto" },
            "gapFrames": 0, "alternates": [], "newer": { "by": "a later release" }
        });
        Self {
            others: BTreeMap::from([
                (PROJECT, snapshot(PROJECT, Kind::Project, None, project)),
                (SCENE, snapshot(SCENE, Kind::Scene, Some(PROJECT), scene)),
            ]),
            states: vec![snapshot(BEAT, Kind::Beat, Some(PROJECT), beat)],
            seen: [0, 0],
            typed: TEXTS.iter().map(|text| (format!("{text} 0"), 0)).collect(),
        }
    }

    fn now(&self) -> &Snapshot {
        &self.states[self.states.len() - 1]
    }

    /// Runs a plan the way the API does. `None` means a conflict, which changes nothing.
    fn run(
        &self,
        mode: Mode,
        edit: impl FnOnce(&mut Plan) -> Result<(), Refusal>,
    ) -> Option<Vec<Snapshot>> {
        let bases = self
            .states
            .iter()
            .map(|state| ((BEAT, state.rev), state.data.clone()));
        let mut plan = Plan::new(
            BTreeMap::from([(BEAT, self.now().clone())]),
            bases.collect(),
        );
        edit(&mut plan).unwrap();
        match plan.settle(mode) {
            Ok(settled) => {
                let done = settled.finish(&self.others).unwrap();
                let newer = &self.states[0].data["newer"];
                assert!(done.iter().all(|next| next.data["newer"] == *newer));
                Some(done)
            }
            Err(Stop::Conflicts(conflicts)) => {
                assert_ne!(conflicts, []);
                None
            }
            Err(Stop::Refused(refusal)) => panic!("{refusal}"),
        }
    }

    fn patch(&mut self, client: usize, text: usize, value: &Value) {
        let base = &self.states[self.seen[client]];
        let patch = Fields::from_iter([(TEXTS[text].to_owned(), value.clone())]);
        let Some(done) = self.run(Mode::Edit, |plan| plan.patch(BEAT, base.rev, patch)) else {
            return;
        };
        let [next] = done.try_into().unwrap();
        let now = self.now();
        assert!(!now.deleted, "typed into something deleted");
        let (theirs, yours) = (now.data.get(TEXTS[text]), next.data.get(TEXTS[text]));
        let known = base.data.get(TEXTS[text]);
        assert!(
            theirs == known || theirs == yours,
            "overwrote {theirs:?}, having seen {known:?}"
        );
        self.states.push(next);
    }

    fn delete(&mut self, client: usize) {
        let base = &self.states[self.seen[client]];
        let Some(done) = self.run(Mode::Edit, |plan| plan.delete(BEAT, base.rev)) else {
            return;
        };
        let now = self.now();
        if !now.deleted {
            assert_eq!(now.data, base.data, "deleted an edit this client never saw");
        }
        self.states.extend(done);
    }

    fn revert(&mut self, change: usize) {
        let before = change.checked_sub(1).map(|earlier| &self.states[earlier]);
        let after = &self.states[change];
        let Some(done) = self.run(Mode::Undo, |plan| plan.undo(before, after)) else {
            return;
        };
        let now = self.now();
        let Some(next) = done.into_iter().next() else {
            return;
        };
        assert!(
            (&next.data, next.deleted) != (&now.data, now.deleted),
            "recorded an undo that did nothing"
        );
        for text in TEXTS
            .iter()
            .filter_map(|text| now.data.get(*text)?.as_str())
        {
            let kept = !next.deleted && next.data.values().any(|value| value == text);
            let typed = self.typed[text];
            assert!(
                kept || typed <= change,
                "undoing {change} lost `{text}`, typed in {typed}"
            );
        }
        self.states.push(next);
        // Asking again finds nothing left to do.
        let (before, after) = (
            change.checked_sub(1).map(|at| &self.states[at]),
            &self.states[change],
        );
        assert_eq!(
            self.run(Mode::Undo, |plan| plan.undo(before, after)),
            Some(Vec::new())
        );
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    /// Two people edit, clear, delete and undo in any order, each as out of date as they like.
    /// Nobody's words go without a conflict, except by an undo of a change made after them.
    #[test]
    fn nothing_typed_later_is_ever_overwritten(steps in steps()) {
        let mut world = World::new();
        for step in steps {
            match step {
                Step::Read(client) => world.seen[client] = world.states.len() - 1,
                Step::Write(client, text) => {
                    let change = world.states.len();
                    let typed = format!("{} {change}", TEXTS[text]);
                    world.patch(client, text, &json!(typed));
                    if world.states.len() > change {
                        world.typed.insert(typed, change);
                    }
                }
                Step::Clear(client, text) => world.patch(client, text, &Value::Null),
                Step::Delete(client) => world.delete(client),
                Step::Revert(change) => world.revert(change.index(world.states.len())),
            }
        }
    }
}

/// A newer release changed something this one can't see, and now it is undone here.
fn undo_newer(now: &Snapshot, clear: impl Fn(&mut Fields)) -> Result<Settled, Stop> {
    let mut before = now.clone();
    clear(&mut before.data);
    let mut plan = Plan::new([(now.id, now.clone())].into(), HashMap::new());
    plan.undo(Some(&before), now)?;
    plan.settle(Mode::Undo)
}

#[test]
fn an_undo_that_only_a_newer_release_can_see_keeps_every_rule() {
    let world = World::new();
    let clear = |data: &mut Fields| {
        data.remove("newer");
    };
    let mut others = world.others.clone();
    let beat = world.now();
    let finish = |now: &Snapshot, others: &BTreeMap<Uuid, Snapshot>| {
        undo_newer(now, clear).unwrap().finish(others)
    };
    let undone = finish(beat, &others).unwrap();
    let settled = undo_newer(beat, clear).unwrap();
    let nothing = BTreeMap::new();
    let why = settled.check_author(
        &Author::agent("scout"),
        &nothing,
        &BTreeMap::new(),
        &Leave::default(),
    );
    assert_eq!(
        why,
        Err(rules::owner_decides()),
        "an agent can't tell what it is about"
    );
    assert!(!undone[0].data.contains_key("newer"));
    let scene = others.get_mut(&SCENE).unwrap();
    scene.data.insert("status".to_owned(), json!("approved"));
    scene.data.insert("newer".to_owned(), json!(1));
    let locked = rules::locked(Kind::Scene);
    assert_eq!(finish(beat, &others), Err(locked.clone()));
    // An approved scene may move, and nothing else.
    let moved = |data: &mut Fields| {
        data.remove("newer");
        data.insert("order".to_owned(), json!("a1"));
    };
    assert_eq!(
        undo_newer(&others[&SCENE], moved).unwrap_err(),
        Stop::Refused(locked)
    );

    let song = Uuid::from_u128(9);
    let clip = json!({
        "assetId": song, "at": 0, "in": 0, "frames": 1, "gainDb": 0.0, "fadeIn": 0, "fadeOut": 0,
        "newer": 1
    });
    let track = json!({
        "id": "t", "role": "music", "name": "", "clips": [clip], "gainDb": 0.0, "muted": false,
        "solo": false
    });
    let cut = json!({
        "name": "", "number": 1, "status": "ready", "sections": [], "basis": {},
        "mix": { "tracks": [track], "scores": [], "duckDb": -12.0, "targetLufs": -16.0 },
        "format": { "width": 1, "height": 1, "fps": 24 },
        "renderAssetId": song, "soundCheck": { "at": "2026-12-22T10:00:00Z" }
    });
    let cut = snapshot(Uuid::from_u128(8), Kind::Cut, Some(PROJECT), cut);
    let silent = |data: &mut Fields| {
        let clip = data["mix"].pointer_mut("/tracks/0/clips/0").unwrap();
        clip.as_object_mut().unwrap().remove("newer");
    };
    let undone = undo_newer(&cut, silent).unwrap().finish(&others).unwrap();
    assert!(!undone[0].data.contains_key("renderAssetId"));
    assert!(!undone[0].data.contains_key("soundCheck"));
}

#[test]
fn an_undo_never_rewrites_what_is_made_where_this_release_cannot_see() {
    let all: Fields = serde_json::from_str(include_str!("../newer/everything.json")).unwrap();
    for (kind, place) in [
        (Kind::Take, "/recipe"),
        (Kind::Take, "/recipe/lines/0"),
        (Kind::Asset, ""),
        (Kind::Asset, "/derived"),
    ] {
        let mut data = all[kind.name()].clone();
        let thing = data.pointer_mut(place).unwrap().as_object_mut();
        thing.unwrap().insert("newer".to_owned(), json!(1));
        let made = snapshot(Uuid::from_u128(7), kind, Some(PROJECT), data);
        let clear = |data: &mut Fields| {
            let mut whole = Value::Object(data.clone());
            let thing = whole.pointer_mut(place).unwrap().as_object_mut();
            thing.unwrap().remove("newer");
            *data = fields(whole);
        };
        match undo_newer(&made, clear) {
            Err(Stop::Refused(why)) => assert_eq!(why.code, "fixed", "{kind}{place}"),
            other => panic!("{kind}{place}: {other:?}"),
        }
    }
}

/// The clip lands between his step and his undo, and it must be neither in the way nor half of what is left.
#[test]
fn an_undo_takes_back_his_shot_in_3d_whatever_was_rendered_since() {
    let spec = |lens: f64| {
        let shot = json!({ "width": 640, "height": 360, "fps": 24.0, "frames": 24, "framing": { "lens": lens } });
        json!({ "version": 1, "shot": shot, "assets": [] })
    };
    let clip = Uuid::from_u128(9);
    let scene = |previs: Option<Value>| {
        let mut data =
            json!({ "order": "a0", "title": "", "status": "open", "action": "", "sound": "" });
        if let Some(previs) = previs {
            data["previs"] = previs;
        }
        data
    };
    let at = |rev: i64, previs: Option<Value>| Snapshot {
        rev,
        ..snapshot(SCENE, Kind::Scene, Some(PROJECT), scene(previs))
    };
    let undo = |before: &Snapshot, after: &Snapshot, now: &Snapshot| {
        let current = BTreeMap::from([(SCENE, now.clone())]);
        let mut plan = Plan::new(current, HashMap::new());
        plan.undo(Some(before), after).unwrap();
        plan.settle(Mode::Undo).unwrap()
    };
    let left = |settled: Settled| settled.edits[0].snapshot.data.get("previs").cloned();
    let wide = json!({ "mode": "previs-3d", "spec": spec(24.0) });
    let long = json!({ "mode": "previs-3d", "spec": spec(85.0) });
    let mut rendered = long.clone();
    rendered["assetId"] = json!(clip);

    let settled = undo(
        &at(1, Some(wide.clone())),
        &at(2, Some(long.clone())),
        &at(3, Some(rendered.clone())),
    );
    let mut kept = wide;
    kept["assetId"] = json!(clip);
    assert_eq!(left(settled), Some(kept));

    let settled = undo(&at(1, None), &at(2, Some(long)), &at(3, Some(rendered)));
    assert_eq!(left(settled), None);
}
