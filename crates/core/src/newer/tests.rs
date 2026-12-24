use std::collections::{BTreeMap, HashMap};

use proptest::prelude::*;
use serde_json::{Value, json};
use uuid::Uuid;

use super::read_strictly;
use crate::change::{Mode, Plan, Snapshot, Stop};
use crate::data::{Data, Kind};
use crate::job::Job;
use crate::spending::QuoteInput;
use crate::{Fields, Refusal};

const ID: &str = "0197a000-0000-7000-8000-000000000001";
const SONG: &str = "0197a000-0000-7000-8000-000000000002";
const NOISE: &str = "0197a000-0000-7000-8000-000000000003";

fn fields(value: Value) -> Fields {
    serde_json::from_value(value).unwrap()
}

/// One of each kind, with something in every field that holds more than a plain value.
fn everything() -> Vec<(Kind, Value)> {
    let all: Fields = serde_json::from_str(include_str!("everything.json")).unwrap();
    let kind = |(name, data)| (Kind::try_from(name).unwrap(), data);
    all.into_iter().map(kind).collect()
}

fn clip(asset: &str, at: u32) -> Value {
    json!({
        "assetId": asset, "at": at, "in": 0, "frames": 24, "gainDb": 0.0, "fadeIn": 0, "fadeOut": 0
    })
}

/// Everywhere in `value` that a field could be added.
fn places(value: &Value, at: &str, found: &mut Vec<String>) {
    match value {
        Value::Object(inner) => {
            found.push(at.to_owned());
            for (name, value) in inner {
                places(value, &format!("{at}/{name}"), found);
            }
        }
        Value::Array(inner) => {
            for (index, value) in inner.iter().enumerate() {
                places(value, &format!("{at}/{index}"), found);
            }
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
}

fn add(value: &mut Value, at: &str) {
    let place = value.pointer_mut(at).unwrap().as_object_mut().unwrap();
    place.insert("newer".to_owned(), json!({ "deep": [1] }));
}

#[test]
fn an_unknown_field_is_kept_wherever_it_is_and_refused_from_a_client() {
    let all = everything();
    assert_eq!(all.len(), Kind::ALL.len());
    for (kind, known) in all {
        let read = |value: &Value| Data::parse(kind, fields(value.clone()));
        let written = Value::Object(read(&known).unwrap().to_fields().unwrap());
        assert_eq!(written, known, "the sample is how {kind} is stored");
        let mut found = Vec::new();
        places(&known, "", &mut found);
        // Anything goes in these, and these hold words or revisions by name.
        let is_open = |at: &String| {
            ["params", "input", "any", "mockups/0/note"]
                .iter()
                .any(|open| at.contains(open))
        };
        let is_map = |at: &String| at.ends_with("/text") || at.ends_with("/basis");
        found.retain(|at| !is_open(at) && !is_map(at));
        for at in found {
            let mut stored = known.clone();
            add(&mut stored, &at);
            let data = read(&stored).unwrap_or_else(|why| panic!("{kind}{at}: {why}"));
            let again = data.write_over(&fields(stored.clone())).unwrap();
            assert_eq!(Value::Object(again), stored, "{kind}{at}");
            let mut plan = Plan::new(BTreeMap::new(), HashMap::new());
            if plan.create(Uuid::nil(), kind, None, fields(stored)).is_ok() {
                let why = refused(plan.settle(Mode::Edit).unwrap_err());
                assert!(
                    why.message.contains("unknown field `newer`"),
                    "{kind}{at}: {why}"
                );
            }
        }
    }
}

fn refused(stop: Stop) -> Refusal {
    match stop {
        Stop::Refused(refusal) => refusal,
        Stop::Conflicts(conflicts) => panic!("{conflicts:?}"),
    }
}

fn cut(clips: Value) -> Value {
    let is_cut = |(kind, data)| (kind == Kind::Cut).then_some(data);
    let mut cut: Value = everything().into_iter().find_map(is_cut).unwrap();
    cut["mix"]["tracks"][0]["clips"] = clips;
    cut
}

/// A clip that says which scene its music began in, before this release knew that.
fn from(scene: u32, mut clip: Value) -> Value {
    clip["began"] = json!(scene);
    clip
}

fn stored(data: Value) -> Snapshot {
    Snapshot {
        id: Uuid::nil(),
        kind: Kind::Cut,
        project_id: Some(Uuid::nil()),
        rev: 1,
        data: fields(data),
        deleted: false,
    }
}

fn edit(before: &Snapshot, patch: Value) -> Result<Fields, Refusal> {
    let mut plan = Plan::new([(before.id, before.clone())].into(), HashMap::new());
    plan.patch(before.id, before.rev, fields(patch))?;
    let settled = plan.settle(Mode::Edit).map_err(refused)?;
    Ok(settled.finish(&BTreeMap::new())?.remove(0).data)
}

fn mix(cut: &Value) -> Value {
    json!({ "mix": cut["mix"] })
}

#[test]
fn a_page_that_does_not_know_a_field_never_loses_it() {
    let before = stored(cut(json!([
        from(1, clip(SONG, 0)),
        from(2, clip(NOISE, 0)),
        from(3, clip(SONG, 24))
    ])));
    let clips = |sent: Value| {
        let after = edit(&before, mix(&cut(sent))).unwrap();
        after["mix"]["tracks"][0]["clips"].clone()
    };
    let shorter = |mut clip: Value| {
        clip["frames"] = json!(12);
        clip
    };
    // Trimmed.
    assert_eq!(
        clips(json!([
            clip(SONG, 0),
            clip(NOISE, 0),
            shorter(clip(SONG, 24))
        ])),
        json!([
            from(1, clip(SONG, 0)),
            from(2, clip(NOISE, 0)),
            from(3, shorter(clip(SONG, 24)))
        ])
    );
    // Moved and turned around, with one gone and one new.
    assert_eq!(
        clips(json!([
            shorter(clip(SONG, 24)),
            clip(NOISE, 9),
            clip(ID, 0)
        ])),
        json!([
            from(3, shorter(clip(SONG, 24))),
            from(2, clip(NOISE, 9)),
            clip(ID, 0)
        ])
    );
    // Cut in two. Both halves began there.
    let second = json!({ "at": 12, "in": 12, "frames": 12 });
    let mut half = clip(NOISE, 0);
    half.as_object_mut().unwrap().extend(fields(second));
    assert_eq!(
        clips(json!([shorter(clip(NOISE, 0)), half])),
        json!([from(2, shorter(clip(NOISE, 0))), from(2, half)])
    );
    // A section that turns into another type is another section.
    let mut data = cut(json!([]));
    data["sections"][1]["grain"] = json!(true);
    let mut sent = data["sections"].clone();
    sent[1] = json!({ "type": "card", "id": "b", "frames": 24, "template": "end", "text": {} });
    let after = edit(&stored(data), json!({ "sections": sent })).unwrap();
    assert_eq!(after["sections"], sent);
}

#[test]
fn a_client_sends_back_what_is_stored_and_changes_none_of_it() {
    let mut data = cut(json!([from(1, clip(SONG, 0)), from(2, clip(NOISE, 0))]));
    data["grain"] = json!("film");
    data["sections"][0]["glow"] = json!(5);
    let before = stored(data.clone());
    let sent = |edit: &dyn Fn(&mut Value)| {
        let mut data = data.clone();
        edit(&mut data);
        data
    };
    let swap = |data: &mut Value| {
        let clips = data["mix"]["tracks"][0]["clips"].as_array_mut().unwrap();
        clips.swap(0, 1);
        clips.push(from(2, clip(NOISE, 48)));
    };
    for good in [
        json!({ "grain": "film", "name": "Second" }),
        mix(&sent(&swap)),
        json!({ "sections": data["sections"] }),
    ] {
        let after = edit(&before, good.clone()).unwrap();
        for (field, value) in good.as_object().unwrap() {
            assert_eq!(&after[field], value);
        }
        assert_eq!(after["grain"], "film");
    }
    for (bad, name) in [
        (json!({ "grain": "none" }), "grain"),
        (json!({ "grain": null }), "grain"),
        (
            json!({ "sections": sent(&|data| data["sections"][0]["glow"] = json!(6))["sections"] }),
            "glow",
        ),
        (
            mix(&sent(&|data| {
                data["mix"]["tracks"][0]["clips"][0]["began"] = json!(9);
            })),
            "began",
        ),
    ] {
        let why = edit(&before, bad.clone()).unwrap_err();
        assert_eq!(why.code, "newer_field", "{bad}");
        assert!(why.message.contains(&format!("`{name}`")), "{why}");
    }
    // One that isn't on this cut is a mistake, as it always was.
    for bad in [
        json!({ "glow": 5 }),
        json!({ "sections": sent(&|data| data["sections"][0]["grain"] = json!("film"))["sections"] }),
        json!({ "sections": sent(&|data| data["sections"][0]["typo"] = json!(null))["sections"] }),
    ] {
        let why = edit(&before, bad).unwrap_err();
        assert!(why.message.contains("unknown field"), "{why}");
    }
}

#[test]
fn undo_puts_unknown_fields_back_as_they_were() {
    let mut first = stored(cut(json!([clip(SONG, 0)])));
    first.data.remove("soundCheck");
    let mut newer = first.clone();
    newer.rev = 2;
    newer.data = fields(cut(json!([from(1, clip(SONG, 0))])));
    newer.data.remove("soundCheck");
    newer.data.insert("grain".to_owned(), json!("film"));
    let undo = |before: &Snapshot, after: &Snapshot, now: &Snapshot| {
        let mut plan = Plan::new([(now.id, now.clone())].into(), HashMap::new());
        plan.undo(Some(before), after).unwrap();
        let settled = plan.settle(Mode::Undo).map_err(refused)?;
        Ok::<_, Refusal>(settled.finish(&BTreeMap::new())?.remove(0))
    };
    let undone = undo(&first, &newer, &newer).unwrap();
    assert_eq!(undone.data, first.data);
    let redone = undo(&newer, &undone, &undone).unwrap();
    assert_eq!(redone.data, newer.data);
    // An approved cut stays as it is, also where this release can't see what would change.
    let approve = |cut: &Snapshot| {
        let mut cut = cut.clone();
        cut.data.insert("status".to_owned(), json!("approved"));
        cut
    };
    let why = undo(&first, &newer, &approve(&newer)).unwrap_err();
    assert_eq!(why, crate::rules::locked(Kind::Cut));
}

#[test]
fn a_known_field_that_says_nothing_is_no_mistake() {
    let mut said = cut(json!([clip(SONG, 0)]));
    said["sections"][0]["hold"] = json!(false);
    said["parentId"] = json!(null);
    said["mix"]["tracks"][0]["clips"][0]["sceneId"] = json!(null);
    let before = stored(cut(json!([clip(SONG, 0)])));
    let after = edit(
        &before,
        json!({ "sections": said["sections"], "mix": said["mix"] }),
    )
    .unwrap();
    assert_eq!(after, before.data);
    let mut plan = Plan::new(BTreeMap::new(), HashMap::new());
    plan.create(Uuid::nil(), Kind::Cut, None, fields(said))
        .unwrap();
    plan.settle(Mode::Edit).unwrap();

    let recipe = json!({
        "provider": "p", "model": "m", "prompt": "", "params": { "any": 1 }, "referenceAssetIds": []
    });
    let item = json!({ "shotId": ID, "beatId": null, "recipe": recipe });
    read_strictly::<QuoteInput>(&json!({ "items": [item] })).unwrap();
    let mut typo = item;
    typo["recipe"]["refs"] = json!([]);
    let why = read_strictly::<QuoteInput>(&json!({ "items": [typo] })).unwrap_err();
    assert_eq!(why, "unknown field `refs`");
    let job =
        json!({ "type": "voice", "input": {}, "status": "queued", "attempt": 0, "paid": null });
    read_strictly::<Job>(&job).unwrap();
}

#[test]
fn a_renamed_thing_keeps_its_fields() {
    let is_kit = |(kind, data)| (kind == Kind::Brand).then_some(data);
    let mut kit: Value = everything().into_iter().find_map(is_kit).unwrap();
    let color = |name: &str, hex: &str| json!({ "name": name, "hex": hex });
    let inked = |ink: u32, mut color: Value| {
        color["ink"] = json!(ink);
        color
    };
    kit["colors"] = json!([
        inked(1, color("Red", "#f00")),
        inked(2, color("Blue", "#00f"))
    ]);
    kit["endCards"] = json!([{ "text": "Bye", "ink": 3 }]);
    let before = Snapshot {
        kind: Kind::Brand,
        project_id: None,
        ..stored(kit)
    };
    let colors = |sent: Value| edit(&before, json!({ "colors": sent })).unwrap()["colors"].clone();
    // Renamed, also when the other one is gone.
    assert_eq!(
        colors(json!([color("Scarlet", "#f00"), color("Blue", "#00f")])),
        json!([
            inked(1, color("Scarlet", "#f00")),
            inked(2, color("Blue", "#00f"))
        ])
    );
    assert_eq!(
        colors(json!([color("Navy", "#00f")])),
        json!([inked(2, color("Navy", "#00f"))])
    );
    // Turned around, with a new name for one, and one more.
    assert_eq!(
        colors(json!([
            color("Blue", "#00a"),
            color("Scarlet", "#f00"),
            color("Red", "#a00")
        ])),
        json!([
            inked(2, color("Blue", "#00a")),
            color("Scarlet", "#f00"),
            inked(1, color("Red", "#a00"))
        ])
    );
    let after = edit(&before, json!({ "endCards": [{ "text": "So long" }] })).unwrap();
    assert_eq!(after["endCards"], json!([{ "text": "So long", "ink": 3 }]));
}

#[test]
fn a_field_belongs_to_the_thing_it_is_on() {
    let mut data = cut(json!([
        from(1, clip(SONG, 0)),
        from(3, clip(SONG, 24)),
        clip(NOISE, 0)
    ]));
    data["sections"][0]["glow"] = json!(5);
    let before = stored(data.clone());
    let mut other = data["sections"].clone();
    other[2]["glow"] = json!(5);
    let mut new = data["sections"].clone();
    new[1]["id"] = json!("new");
    new[1]["glow"] = json!(5);
    for bad in [other, new] {
        let why = edit(&before, json!({ "sections": bad })).unwrap_err();
        assert!(why.message.contains("unknown field `glow`"), "{why}");
    }
    let why = edit(&before, mix(&cut(json!([from(1, clip(NOISE, 0))])))).unwrap_err();
    assert!(why.message.contains("unknown field `began`"), "{why}");
    // The first clip is gone and the second is where it was. What it says shows which one it is.
    let sent = mix(&cut(json!([from(3, clip(SONG, 0))])));
    let after = edit(&before, sent.clone()).unwrap();
    assert_eq!(after["mix"], sent["mix"]);
}

#[test]
fn a_page_writes_whole_numbers_without_a_point() {
    let mut song = from(1, clip(SONG, 0));
    song["warmth"] = json!({ "low": 2.0, "high": [1.0, 0.5] });
    let before = stored(cut(json!([song])));
    let mut sent = song.clone();
    for field in ["gainDb", "at"] {
        sent[field] = json!(0);
    }
    let back = |clip: &Value| edit(&before, mix(&cut(json!([clip])))).map(|cut| cut["mix"].clone());
    let was = Ok(before.data["mix"].clone());
    assert_eq!(back(&sent), was);
    sent["warmth"] = json!({ "low": 2, "high": [1, 0.5] });
    assert_eq!(back(&sent), was);
    for left_out in ["warmth", "began"] {
        sent.as_object_mut().unwrap().remove(left_out);
        assert_eq!(back(&sent), was);
    }
    sent["warmth"] = json!({ "low": 3, "high": [1, 0.5] });
    assert_eq!(back(&sent).unwrap_err().code, "newer_field");
}

/// Clips of two songs and colors, which have no id, in any order and as alike as can be.
fn loose_things() -> impl Strategy<Value = (Vec<Value>, Vec<Value>)> {
    let gain = prop_oneof![Just(json!(0)), Just(json!(0.0)), Just(json!(-3.5))];
    let clips = (any::<bool>(), 0..3_u32, gain).prop_map(|(is_song, at, gain)| {
        let mut clip = clip(if is_song { SONG } else { NOISE }, at);
        clip["gainDb"] = gain;
        clip
    });
    let stops = (0..2_u32, 1..3_u32).prop_map(|(at, frames)| json!({ "at": at, "frames": frames }));
    (
        prop::collection::vec(clips, 0..5),
        prop::collection::vec(stops, 0..5),
    )
}

proptest! {
    /// Whatever a page makes of a list, its edit lands as it sent it, and only adds what was there.
    #[test]
    fn any_edit_by_a_page_that_knows_less_lands(was in loose_things(), sent in loose_things()) {
        let of = |(clips, stops): (Vec<Value>, Vec<Value>), is_newer: bool| {
            let number = |(at, mut thing): (usize, Value)| {
                if is_newer {
                    thing["newer"] = json!(at);
                }
                thing
            };
            let mut cut = cut(clips.into_iter().enumerate().map(number).collect());
            cut["mix"]["stops"] = stops.into_iter().enumerate().map(number).collect();
            cut
        };
        let before = stored(of(was, true));
        let sent = of(sent, false);
        let check = |mix: &Value| {
            let mut edited = before.data.clone();
            edited.insert("mix".to_owned(), mix.clone());
            let read = |fields| Data::rewrite(Kind::Cut, fields).ok();
            super::check_edit(Some(&before.data), &mut edited, read).unwrap();
            Value::Object(edited)
        };
        let mut after = check(&sent["mix"]);
        for list in ["/mix/tracks/0/clips", "/mix/stops"] {
            let (now, sent) = (after.pointer_mut(list).unwrap(), sent.pointer(list).unwrap());
            for (now, sent) in now.as_array_mut().unwrap().iter_mut().zip(sent.as_array().unwrap()) {
                now.as_object_mut().unwrap().remove("newer");
                prop_assert!(super::is_equal(now, sent));
            }
            prop_assert_eq!(now.as_array().map(Vec::len), sent.as_array().map(Vec::len));
        }
        // Sent back as it is, nothing changes.
        let same = check(&before.data["mix"]);
        prop_assert_eq!(&same["mix"], &before.data["mix"]);
    }
}
