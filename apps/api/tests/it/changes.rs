use alm_protocol::Entities;
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use crate::harness::{
    Alm, beat_data, conflicts, create, delete, note_data, ok, patch, refusal, scene_data,
};

#[sqlx::test]
async fn sending_a_change_again_returns_the_first_answer(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let change = json!({
        "id": Uuid::now_v7(), "label": "Rewrite", "ops": [patch(story.beat, 1, json!({ "line": "Ten." }))]
    });
    let first: Value = ok(alm.post("/api/changes", &change).await).await;
    alm.change(json!([patch(
        story.beat,
        2,
        json!({ "line": "Ten o’clock." })
    )]))
    .await;
    let again: Value = ok(alm.post("/api/changes", &change).await).await;
    assert_eq!(first, again);
    let beat = alm.read(story.project, story.beat).await.unwrap();
    assert_eq!(
        (beat.rev, beat.data["line"].as_str()),
        (3, Some("Ten o’clock."))
    );
}

#[sqlx::test]
async fn stale_edits_to_different_fields_both_land(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    alm.change(json!([patch(
        story.beat,
        1,
        json!({ "action": "Gail turns." })
    )]))
    .await;
    let merged = alm
        .change(json!([patch(story.beat, 1, json!({ "line": "It’s 10." }))]))
        .await;
    let beat = &merged.entities[0];
    assert_eq!(beat.rev, 3);
    assert_eq!(beat.data["action"], "Gail turns.");
    assert_eq!(beat.data["line"], "It’s 10.");
}

#[sqlx::test]
async fn stale_edits_to_the_same_field_keep_both_texts(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    alm.change(json!([patch(story.beat, 1, json!({ "line": "Theirs" }))]))
        .await;
    // The second op would be fine alone, but a change lands whole or not at all.
    let ops = json!([
        patch(story.beat, 1, json!({ "line": "Yours", "action": "Fine" })),
        patch(story.scene, 1, json!({ "title": "Also fine" })),
    ]);
    let body = conflicts(alm.try_change(ops).await).await;
    assert_eq!(
        body["conflicts"],
        json!([{ "id": story.beat, "field": "line", "base": "It’s ten p.m.", "theirs": "Theirs", "yours": "Yours" }])
    );
    assert_eq!(body["entities"][0]["rev"], 2);
    assert_eq!(alm.read(story.project, story.scene).await.unwrap().rev, 1);
    // A base the server never had, as after a restored backup, can't prove nothing changed.
    let ops = json!([patch(story.beat, 9, json!({ "line": "Yours" }))]);
    assert_eq!(
        conflicts(alm.try_change(ops).await).await["conflicts"][0]["base"],
        Value::Null
    );
    // Both people typing the same thing is agreement.
    alm.change(json!([patch(story.beat, 1, json!({ "line": "Theirs" }))]))
        .await;
}

#[sqlx::test]
async fn words_typed_into_something_deleted_come_back_as_a_conflict(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    alm.change(json!([delete(story.beat, 1)])).await;
    let ops = json!([patch(story.beat, 1, json!({ "line": "Still typing" }))]);
    let body = conflicts(alm.try_change(ops).await).await;
    assert_eq!(body["conflicts"][0]["field"], "deleted");
    assert_eq!(body["entities"][0]["deleted"], true);

    // And a delete does not throw away words its author has not seen.
    alm.change(json!([patch(
        story.scene,
        1,
        json!({ "action": "New words" })
    )]))
    .await;
    let body = conflicts(alm.try_change(json!([delete(story.scene, 1)])).await).await;
    assert_eq!(body["conflicts"][0]["theirs"], "New words");
}

#[sqlx::test]
async fn splitting_a_scene_is_one_step_and_undoes_in_one(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let (change, second, new_beat) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let mut after = scene_data();
    after["order"] = json!("a1");
    let split = json!({ "id": change, "label": "Split scene", "ops": [
        patch(story.scene, 1, json!({ "title": "Part one" })),
        create("scene", second, Some(story.project), after),
        patch(story.beat, 1, json!({ "sceneId": second })),
        create("beat", new_beat, Some(story.project), beat_data(story.scene, "New")),
    ]});
    let done: Entities = ok(alm.post("/api/changes", &split).await).await;
    assert_eq!(done.entities.len(), 4);
    assert_eq!(
        done.entities
            .iter()
            .filter(|entity| entity.rev == 1)
            .count(),
        2
    );

    // A later edit elsewhere on the same scene survives the undo.
    alm.change(json!([patch(story.scene, 2, json!({ "sound": "Birds" }))]))
        .await;
    ok::<Entities>(alm.revert(change).await).await;
    let scene = alm.read(story.project, story.scene).await.unwrap();
    assert_eq!(scene.data["title"], "The tree");
    assert_eq!(scene.data["sound"], "Birds");
    let beat = alm.read(story.project, story.beat).await.unwrap();
    assert_eq!(beat.data["sceneId"], json!(story.scene));
    assert_eq!(alm.read(story.project, second).await, None);
    assert_eq!(alm.read(story.project, new_beat).await, None);
}

#[sqlx::test]
async fn undo_walks_back_and_redo_walks_forward(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let mut changes = Vec::new();
    for (rev, line) in [(1, "One"), (2, "Two")] {
        let id = Uuid::now_v7();
        let ops = [patch(
            story.beat,
            rev,
            json!({ "line": line, "speaker": "Gail" }),
        )];
        let change = json!({ "id": id, "label": line, "ops": ops });
        ok::<Entities>(alm.post("/api/changes", &change).await).await;
        changes.push(id);
    }
    // The first can't be undone while the second still covers it.
    let body = conflicts(alm.revert(changes[0]).await).await;
    assert_eq!(body["conflicts"][0]["theirs"], "Two");

    let mut undo = Vec::new();
    for (change, expected) in [(changes[1], "One"), (changes[0], "It’s ten p.m.")] {
        let request = json!({ "id": Uuid::now_v7() });
        // Sending the same undo twice is harmless.
        for _ in 0..2 {
            let response = alm
                .post(&format!("/api/changes/{change}/revert"), &request)
                .await;
            assert_eq!(
                ok::<Entities>(response).await.entities[0].data["line"],
                expected
            );
        }
        undo.push(serde_json::from_value(request["id"].clone()).unwrap());
    }
    let beat = alm.read(story.project, story.beat).await.unwrap();
    assert_eq!(beat.data.get("speaker"), None);
    let redone = ok::<Entities>(alm.revert(undo[1]).await).await;
    assert_eq!(redone.entities[0].data["line"], "One");

    let history: Value = ok(alm
        .get(&format!("/api/entities/{}/history", story.beat))
        .await)
    .await;
    let labels: Vec<_> = history
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["label"].clone())
        .collect();
    assert_eq!(
        labels,
        ["Redo: One", "Undo: One", "Undo: Two", "Two", "One", "Test"]
    );
    let order: Vec<_> = history
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["seq"].as_i64().unwrap())
        .collect();
    let path = format!("/api/entities/{}/history?until={}", story.beat, order[2]);
    let earlier: Value = ok(alm.get(&path).await).await;
    assert_eq!(
        earlier.as_array().unwrap()[..],
        history.as_array().unwrap()[2..]
    );
    assert!(order.is_sorted_by(|newer, older| newer > older));
    assert_eq!(history[5]["before"], Value::Null);
    assert_eq!(history[3]["before"]["line"], "One");
    assert_eq!(history[3]["after"]["line"], "Two");
    let unknown = format!("/api/entities/{}/history", Uuid::now_v7());
    assert_eq!(alm.get(&unknown).await.status(), 404);
}

#[sqlx::test]
async fn deleting_undoes_with_everything_it_held(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let id = Uuid::now_v7();
    let ops = json!([delete(story.scene, 1), delete(story.beat, 1)]);
    ok::<Entities>(
        alm.post(
            "/api/changes",
            &json!({ "id": id, "label": "Delete", "ops": ops }),
        )
        .await,
    )
    .await;
    assert_eq!(alm.read(story.project, story.beat).await, None);
    ok::<Entities>(alm.revert(id).await).await;
    let beat = alm.read(story.project, story.beat).await.unwrap();
    assert_eq!(beat.data["line"], "It’s ten p.m.");
}

/// Sends a labelled change and returns its id, for undoing later.
async fn sent(alm: &Alm, ops: Value) -> Uuid {
    let id = Uuid::now_v7();
    let change = json!({ "id": id, "label": "Edit", "ops": ops });
    ok::<Entities>(alm.post("/api/changes", &change).await).await;
    id
}

#[sqlx::test]
async fn an_agent_never_leaves_a_line_without_its_scene(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let late = Uuid::now_v7();
    let (scene, line) = (delete(story.scene, 1), delete(story.beat, 1));
    let as_writer = async |ops: Value| {
        let change = json!({ "id": Uuid::now_v7(), "label": "Wrote a new script", "ops": ops });
        alm.post_as("writers", "/api/changes", &change).await
    };
    // The director added a line and planned a shot since the writer looked.
    let new = beat_data(story.scene, "One more thing.");
    alm.change(json!([create("beat", late, Some(story.project), new)]))
        .await;
    let body = conflicts(as_writer(json!([scene, line])).await).await;
    let mut left: Vec<&Value> = body["conflicts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|conflict| &conflict["id"])
        .collect();
    left.sort_by_key(ToString::to_string);
    assert_eq!(left, [&json!(shot), &json!(late)]);
    assert_eq!(body["conflicts"][0]["field"], "sceneId");
    assert_eq!(body["entities"].as_array().unwrap().len(), 2);
    // A line that is only edited is still inside.
    let edited = json!([
        scene,
        line,
        delete(shot, 1),
        patch(late, 1, json!({ "line": "Hm." }))
    ]);
    conflicts(as_writer(edited).await).await;
    assert!(alm.read(story.project, story.beat).await.is_some());

    // Naming everything works, and so does moving a line out.
    let other = Uuid::now_v7();
    let all = json!([
        create("scene", other, Some(story.project), scene_data()),
        patch(late, 1, json!({ "sceneId": other })),
        delete(shot, 1),
        line,
        scene
    ]);
    ok::<Value>(as_writer(all).await).await;

    // Taking back a scene an agent made is no different.
    let made = json!({ "id": Uuid::now_v7(), "label": "Made", "ops": [
        create("scene", Uuid::now_v7(), Some(story.project), scene_data())
    ]});
    let done: Value = ok(alm.post_as("scout", "/api/changes", &made).await).await;
    let home: Uuid = serde_json::from_value(done["entities"][0]["id"].clone()).unwrap();
    let his = create(
        "beat",
        Uuid::now_v7(),
        Some(story.project),
        beat_data(home, "Mine."),
    );
    alm.change(json!([his])).await;
    let undo = format!("/api/changes/{}/revert", made["id"].as_str().unwrap());
    let new = json!({ "id": Uuid::now_v7() });
    conflicts(alm.post_as("scout", &undo, &new).await).await;
}

#[sqlx::test]
async fn a_scene_owner_deletes_comes_back_with_a_line_he_did_not_name(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let late = Uuid::now_v7();
    let new = beat_data(story.scene, "One more thing.");
    alm.change(json!([create("beat", late, Some(story.project), new)]))
        .await;
    let gone = sent(&alm, json!([delete(story.beat, 1), delete(story.scene, 1)])).await;
    assert!(alm.read(story.project, story.scene).await.is_none());
    ok::<Value>(alm.revert(gone).await).await;
    for id in [story.scene, story.beat, late] {
        assert!(alm.read(story.project, id).await.is_some());
    }
    let line = alm.read(story.project, late).await.unwrap();
    assert_eq!(line.data["sceneId"], json!(story.scene));
}

#[sqlx::test]
async fn an_agent_undoes_only_what_an_agent_did(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let line = |rev: i64, line: &str| json!([patch(story.beat, rev, json!({ "line": line }))]);
    let his = sent(&alm, line(1, "Hello.")).await;
    let undo = async |change: Uuid| {
        let path = format!("/api/changes/{change}/revert");
        alm.post_as("scout", &path, &json!({ "id": Uuid::now_v7() }))
            .await
    };
    assert_eq!(refusal(undo(his).await).await.0, "not_yours");
    let theirs = Uuid::now_v7();
    let change = json!({ "id": theirs, "label": "Test", "ops": line(2, "Hi.") });
    ok::<Value>(alm.post_as("writers", "/api/changes", &change).await).await;
    ok::<Value>(undo(theirs).await).await;
    assert_eq!(alm.data(story.beat).await["line"], "Hello.");
}

#[sqlx::test]
async fn an_edit_that_goes_with_a_delete_leaves_nothing_behind(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let (kit, other) = (Uuid::now_v7(), Uuid::now_v7());
    alm.change(json!([
        create("brand", kit, None, brand(1, json!({}))),
        create("brand", other, None, brand(1, json!({})))
    ]))
    .await;
    // Nobody checks an edit to something that is gone, so what is gone keeps what was checked.
    alm.change(json!([
        patch(kit, 1, json!({ "productId": other, "nonsense": true })),
        delete(kit, 1)
    ]))
    .await;
    assert_eq!(alm.data(kit).await, brand(1, json!({})));
}

#[sqlx::test]
async fn undoing_an_old_delete_keeps_newer_words(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let first = sent(&alm, json!([delete(story.beat, 1)])).await;
    ok::<Entities>(alm.revert(first).await).await;
    alm.change(json!([patch(
        story.beat,
        3,
        json!({ "line": "New precious text" })
    )]))
    .await;
    let second = sent(&alm, json!([delete(story.beat, 4)])).await;

    let body = conflicts(alm.revert(first).await).await;
    assert_eq!(body["conflicts"][0]["field"], "line");
    assert_eq!(body["conflicts"][0]["theirs"], "New precious text");
    ok::<Entities>(alm.revert(second).await).await;
    let beat = alm.read(story.project, story.beat).await.unwrap();
    assert_eq!(beat.data["line"], "New precious text");
}

#[sqlx::test]
async fn an_undo_with_nothing_to_do_records_nothing(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let edit = sent(
        &alm,
        json!([patch(story.beat, 1, json!({ "line": "Two" }))]),
    )
    .await;
    let deleted = sent(&alm, json!([delete(story.scene, 1)])).await;
    for change in [edit, deleted] {
        let undone = ok::<Entities>(alm.revert(change).await).await;
        let again = ok::<Entities>(alm.revert(change).await).await;
        assert_eq!(undone, again, "same seq, and the entity as it is now");
        assert_eq!(alm.sync("scope=studio").await.seq, undone.seq);
    }
}

#[sqlx::test]
async fn a_cleared_field_counts_as_an_edit(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let (beat, mut data) = (Uuid::now_v7(), beat_data(story.scene, "Hi"));
    data["speaker"] = json!("Gail");
    let made = sent(
        &alm,
        json!([create("beat", beat, Some(story.project), data)]),
    )
    .await;
    alm.change(json!([patch(beat, 1, json!({ "speaker": null }))]))
        .await;

    let expected =
        json!([{ "id": beat, "field": "speaker", "base": "Gail", "theirs": null, "yours": null }]);
    let stale = conflicts(alm.try_change(json!([delete(beat, 1)])).await).await;
    assert_eq!(stale["conflicts"], expected);
    let undo = conflicts(alm.revert(made).await).await;
    assert_eq!(undo["conflicts"], expected);
    alm.change(json!([delete(beat, 2)])).await;
}

#[sqlx::test]
async fn a_reused_change_id_never_swallows_new_words(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let id = Uuid::now_v7();
    let change = |base, line: &str| {
        let ops = [patch(story.beat, base, json!({ "line": line }))];
        json!({ "id": id, "label": "Edit", "ops": ops })
    };
    let first: Value = ok(alm.post("/api/changes", &change(1, "First")).await).await;
    let (code, message) = refusal(alm.post("/api/changes", &change(1, "Second")).await).await;
    assert_eq!(code, "id_reused");
    assert_eq!(
        message,
        "That id already belongs to a different edit, so this one wasn't saved."
    );
    // A client that missed the answer may have moved the same edit onto a newer revision.
    let again: Value = ok(alm.post("/api/changes", &change(2, "First")).await).await;
    assert_eq!(first, again);

    // An undo is a different edit too, and so is an undo of something else.
    let undo = |target: Uuid, id: Uuid| {
        let alm = &alm;
        async move {
            alm.post(
                &format!("/api/changes/{target}/revert"),
                &json!({ "id": id }),
            )
            .await
        }
    };
    assert_eq!(refusal(undo(id, id).await).await.0, "id_reused");
    let other = sent(
        &alm,
        json!([patch(story.scene, 1, json!({ "title": "x" }))]),
    )
    .await;
    let undone = Uuid::now_v7();
    ok::<Value>(undo(id, undone).await).await;
    ok::<Value>(undo(id, undone).await).await;
    assert_eq!(refusal(undo(other, undone).await).await.0, "id_reused");
}

#[sqlx::test]
async fn an_approved_scene_moves_and_nothing_in_it_does(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    alm.change(json!([patch(
        story.scene,
        1,
        json!({ "status": "approved" })
    )]))
    .await;
    let change = Uuid::now_v7();
    let ops = json!([patch(story.scene, 2, json!({ "order": "a5" }))]);
    let moved = json!({ "id": change, "label": "Move scene", "ops": ops });
    let moved: Entities = ok(alm.post("/api/changes", &moved).await).await;
    assert_eq!(moved.entities[0].data["order"], "a5");
    assert_eq!(moved.entities[0].data["status"], "approved");
    for ops in [
        json!([patch(
            story.scene,
            3,
            json!({ "order": "a6", "title": "Sneaky" })
        )]),
        json!([patch(
            story.scene,
            3,
            json!({ "order": "a6", "status": "open" })
        )]),
        json!([patch(story.beat, 1, json!({ "order": "a6" }))]),
    ] {
        assert_eq!(alm.refused(ops.clone()).await.0, "locked", "{ops}");
    }
    let back: Entities = ok(alm.revert(change).await).await;
    assert_eq!(back.entities[0].data["order"], "a0");
    assert_eq!(back.entities[0].data["status"], "approved");
}

#[sqlx::test]
async fn a_film_can_have_a_target_length(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let project = alm.project().await;
    let set = |rev, frames: Value| json!([patch(project, rev, json!({ "targetFrames": frames }))]);
    let done = alm.change(set(1, json!(720))).await;
    assert_eq!(done.entities[0].data["targetFrames"], 720);
    for bad in [json!(0), json!(-24), json!(1.5)] {
        assert_eq!(alm.refused(set(2, bad)).await.0, "invalid_data");
    }
    let cleared = alm.change(set(2, Value::Null)).await;
    assert!(!cleared.entities[0].data.contains_key("targetFrames"));
}

#[sqlx::test]
async fn an_approved_scene_and_its_beats_are_locked(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let approve = Uuid::now_v7();
    let ops = json!([patch(story.scene, 1, json!({ "status": "approved" }))]);
    ok::<Entities>(
        alm.post(
            "/api/changes",
            &json!({ "id": approve, "label": "Approve", "ops": ops }),
        )
        .await,
    )
    .await;
    for ops in [
        json!([patch(story.scene, 2, json!({ "title": "Sneaky" }))]),
        json!([patch(story.scene, 2, json!({ "status": "open" }))]),
        json!([patch(story.beat, 1, json!({ "line": "Sneaky" }))]),
        json!([delete(story.beat, 1)]),
        json!([delete(story.scene, 2)]),
        json!([create(
            "beat",
            Uuid::now_v7(),
            Some(story.project),
            beat_data(story.scene, "Hi")
        )]),
    ] {
        assert_eq!(alm.refused(ops.clone()).await.0, "locked", "{ops}");
    }
    // Undoing the approval opens it, like any other undo.
    ok::<Entities>(alm.revert(approve).await).await;
    alm.change(json!([patch(
        story.scene,
        3,
        json!({ "status": "approved" })
    )]))
    .await;
    alm.change(json!([
        patch(story.scene, 4, json!({ "status": "revise" })),
        patch(story.beat, 1, json!({ "line": "Open again" })),
    ]))
    .await;
}

#[sqlx::test]
async fn notes_move_only_along_their_path(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let project = alm.project().await;
    let (note, finding) = (Uuid::now_v7(), Uuid::now_v7());
    alm.change(json!([
        create("note", note, Some(project), note_data("queued", "owner")),
        create("note", finding, Some(project), note_data("draft", "panel")),
    ]))
    .await;
    let mut rev = 1;
    for state in [
        "sent", "working", "failed", "sent", "working", "done", "sent", "working", "done", "seen",
    ] {
        alm.change(json!([patch(note, rev, json!({ "state": state }))]))
            .await;
        rev += 1;
    }
    let (code, message) = alm
        .refused(json!([patch(note, rev, json!({ "state": "working" }))]))
        .await;
    assert_eq!(
        (code.as_str(), message.as_str()),
        ("note_state", "A seen note can't become working.")
    );

    let dismiss = |why: Value| {
        json!([patch(
            finding,
            1,
            json!({ "state": "superseded", "dismissedWhy": why })
        )])
    };
    assert_eq!(alm.refused(dismiss(json!(" "))).await.0, "note_reason");
    alm.change(dismiss(json!("That is the joke."))).await;
    let born_sent = create(
        "note",
        Uuid::now_v7(),
        Some(project),
        note_data("queued", "panel"),
    );
    assert_eq!(alm.refused(json!([born_sent])).await.0, "note_state");
}

#[sqlx::test]
async fn references_must_be_real_and_close_to_home(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let (story, other) = (alm.story().await, alm.story().await);
    for bad in [
        patch(story.beat, 1, json!({ "sceneId": Uuid::now_v7() })),
        patch(story.beat, 1, json!({ "sceneId": story.beat })),
        patch(story.beat, 1, json!({ "sceneId": other.scene })),
        patch(story.project, 1, json!({ "mainCutId": story.scene })),
        create("scene", Uuid::now_v7(), Some(Uuid::now_v7()), scene_data()),
    ] {
        assert_eq!(
            alm.refused(json!([bad.clone()])).await.0,
            "bad_reference",
            "{bad}"
        );
    }
    let homeless = create("scene", Uuid::now_v7(), None, scene_data());
    assert_eq!(alm.refused(json!([homeless])).await.0, "invalid_data");
    // A reference that dies later must never stop the director from typing.
    alm.change(json!([delete(story.scene, 1)])).await;
    alm.change(json!([patch(
        story.beat,
        1,
        json!({ "line": "Still here" })
    )]))
    .await;
}

#[sqlx::test]
async fn takes_cuts_and_money_can_not_be_rewritten(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let (shot, take, cut) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    alm.change(json!([
        create("shot", shot, Some(story.project), json!({
            "sceneId": story.scene, "order": "a0", "beatIds": [story.beat], "title": "", "camera": "",
            "prompt": "", "characterIds": [], "params": { "seed": 1.5 }, "frames": 48
        })),
        create("take", take, Some(story.project), json!({
            "shotId": shot, "number": 1, "status": "ready",
            "recipe": { "provider": "p", "model": "m", "prompt": "x", "params": {}, "referenceAssetIds": [],
                "lines": [{ "beatId": story.beat, "text": "It is not ready." }] }
        })),
        create("cut", cut, Some(story.project), json!({
            "name": "Cut 1", "number": 1, "status": "ready", "sections": [], "basis": { (story.scene.to_string()): 1 },
            "mix": { "tracks": [], "scores": [], "duckDb": -12, "targetLufs": -16 },
            "format": { "width": 1920, "height": 1080, "fps": 24 }
        })),
    ]))
    .await;
    alm.change(json!([patch(
        take,
        1,
        json!({ "status": "rejected", "reason": "Hands" })
    )]))
    .await;
    let read = alm.read(story.project, take).await.unwrap();
    assert_eq!(
        read.data["recipe"]["lines"],
        json!([{ "beatId": story.beat, "text": "It is not ready." }])
    );
    assert_eq!(
        alm.refused(json!([patch(take, 2, json!({ "number": 2 }))]))
            .await
            .0,
        "fixed"
    );
    alm.change(json!([patch(cut, 1, json!({ "status": "approved" }))]))
        .await;
    assert_eq!(
        alm.refused(json!([patch(cut, 2, json!({ "name": "x" }))]))
            .await
            .0,
        "locked"
    );
    assert_eq!(
        alm.refused(json!([patch(cut, 2, json!({ "status": "draft" }))]))
            .await
            .0,
        "locked"
    );

    for kind in ["job", "approval", "asset"] {
        let ops = json!([create(kind, Uuid::now_v7(), Some(story.project), json!({}))]);
        assert_eq!(alm.refused(ops).await.0, "read_only");
    }
}

#[sqlx::test]
async fn bad_requests_get_plain_answers(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    for bad in [
        patch(story.beat, 1, json!({ "lin": "typo" })),
        patch(story.beat, 1, json!({ "line": null })),
        patch(story.beat, 1, json!({ "line": "a\0b" })),
        json!({ "op": "patch", "id": story.beat, "patch": {} }),
        json!({ "op": "create", "kind": "sceen", "id": story.beat, "projectId": null, "data": {} }),
    ] {
        assert_eq!(
            alm.refused(json!([bad.clone()])).await.0,
            "invalid_data",
            "{bad}"
        );
    }
    assert_eq!(
        alm.revert(Uuid::now_v7()).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        alm.get("/api/nothing").await.status(),
        StatusCode::NOT_FOUND
    );
}

#[sqlx::test]
async fn only_owner_gets_in_and_agents_sign_their_work(pool: PgPool) {
    let alm = Alm::start_with(pool, |config| {
        config.login = Some("director@example.com".to_owned());
    })
    .await;
    let health = alm
        .http
        .get(format!("{}/api/health", alm.origin))
        .send()
        .await
        .unwrap();
    assert_eq!(
        health.json::<Value>().await.unwrap(),
        json!({ "ok": true, "revision": "test" })
    );

    let id = Uuid::now_v7();
    let ops = [create(
        "brand",
        id,
        None,
        json!({
            "name": "Whistle-Stop", "version": 1, "logoAssetIds": [], "colors": [], "fonts": [], "voice": "",
            "claims": [], "bannedWords": [], "endCards": [], "sonicAssetIds": []
        }),
    )];
    let change = json!({ "id": Uuid::now_v7(), "label": "Brand", "ops": ops });
    let send = |headers: Vec<(&'static str, &'static str)>| {
        let request = alm
            .http
            .post(format!("{}/api/changes", alm.origin))
            .json(&change);
        headers
            .into_iter()
            .fold(request, |request, (name, value)| {
                request.header(name, value)
            })
            .send()
    };
    let owner = ("X-ALM-User", "director@example.com");
    for refused in [
        vec![("X-ALM", "1")],
        vec![owner],
        vec![("X-ALM", "1"), ("X-ALM-User", "someone@example.com")],
    ] {
        assert_eq!(send(refused).await.unwrap().status(), StatusCode::FORBIDDEN);
    }
    let done = send(vec![owner, ("X-ALM", "1"), ("X-ALM-Agent", "writer")])
        .await
        .unwrap();
    let done: Value = ok(done).await;
    assert_eq!(
        done["entities"][0]["updatedBy"],
        json!({ "type": "agent", "name": "writer" })
    );
    let read = alm
        .request(Method::GET, "/api/sync?scope=studio")
        .send()
        .await
        .unwrap();
    assert_eq!(read.status(), StatusCode::FORBIDDEN);
}

fn brand(version: u32, extra: Value) -> Value {
    let mut data = json!({
        "name": "Al Dente", "version": version, "logoAssetIds": [], "colors": [], "fonts": [],
        "voice": "", "claims": [], "bannedWords": [], "endCards": [], "sonicAssetIds": []
    });
    for (field, value) in extra.as_object().unwrap() {
        data[field] = value.clone();
    }
    data
}

#[sqlx::test]
async fn a_kit_knows_the_version_it_came_from(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let (first, second) = (Uuid::now_v7(), Uuid::now_v7());
    alm.change(json!([create("brand", first, None, brand(1, json!({})))]))
        .await;
    let from = |id: Uuid| brand(2, json!({ "previousId": id }));
    let done = alm
        .change(json!([create("brand", second, None, from(first))]))
        .await;
    assert_eq!(done.entities[0].data["previousId"], json!(first));
    alm.change(json!([delete(first, 1)])).await;
    let itself = Uuid::now_v7();
    for (id, previous) in [
        (Uuid::now_v7(), first),
        (Uuid::now_v7(), story.scene),
        (Uuid::now_v7(), Uuid::now_v7()),
        (itself, itself),
    ] {
        let ops = json!([create("brand", id, None, from(previous))]);
        assert_eq!(alm.refused(ops).await.0, "bad_reference");
    }
    // The second version stays as it is and can still be edited.
    alm.change(json!([patch(second, 1, json!({ "voice": "Warm" }))]))
        .await;
}

#[sqlx::test]
async fn a_version_belongs_to_its_film_whatever_it_is_called(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let cut = |name: &str, more: Value| {
        let mut data = json!({
            "name": name, "number": 1, "status": "draft", "sections": [], "basis": {},
            "mix": { "tracks": [], "scores": [], "duckDb": -12.0, "targetLufs": -14.0 },
            "format": { "width": 1080, "height": 1920, "fps": 24 }
        });
        data.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        data
    };
    let new = |id: Uuid, data: Value| create("cut", id, Some(story.project), data);
    let (film, other, tall) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let facts = json!({ "parentId": film, "versionOf": film, "targetFrames": 720 });
    alm.change(json!([
        new(film, cut("Cut 01", json!({}))),
        new(other, cut("Cut 02", json!({}))),
        new(tall, cut("Cut 01, 30 seconds, 9:16", facts))
    ]))
    .await;
    let done = alm
        .change(json!([patch(
            tall,
            1,
            json!({ "name": "The one for Instagram" })
        )]))
        .await;
    assert_eq!(done.entities[0].data["versionOf"], json!(film));
    assert_eq!(done.entities[0].data["targetFrames"], 720);

    let itself = Uuid::now_v7();
    for (id, of) in [
        (itself, itself),
        (Uuid::now_v7(), tall),
        (Uuid::now_v7(), story.scene),
        (Uuid::now_v7(), Uuid::now_v7()),
    ] {
        let ops = json!([new(id, cut("Wrong", json!({ "versionOf": of })))]);
        assert_eq!(alm.refused(ops).await.0, "bad_reference");
    }
    // What it was made from may be another version.
    let copy = cut("Copy", json!({ "parentId": tall, "versionOf": film }));
    alm.change(json!([new(Uuid::now_v7(), copy)])).await;
    for (id, rev, of) in [
        (tall, 2, json!(other)),
        (tall, 2, Value::Null),
        (other, 1, json!(film)),
    ] {
        let ops = json!([patch(id, rev, json!({ "versionOf": of }))]);
        assert_eq!(alm.refused(ops).await.0, "fixed");
    }
    let none = json!([new(
        Uuid::now_v7(),
        cut("None", json!({ "targetFrames": 0 }))
    )]);
    assert_eq!(alm.refused(none).await.0, "invalid_data");
}

/// Music plays on when its scene is left out of a cut, and remembers it.
#[sqlx::test]
async fn music_remembers_a_scene_that_may_be_deleted_later(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let (story, elsewhere) = (alm.story().await, alm.story().await);
    let stored = crate::media::upload(&alm, &crate::media::file(b"bed"), b"bed").await;
    let mix = |scene: Value| {
        let mut clip = json!({ "assetId": stored["assetId"], "at": 0, "in": 0, "frames": 48, "gainDb": 0.0, "fadeIn": 0, "fadeOut": 0 });
        if !scene.is_null() {
            clip["sceneId"] = scene;
        }
        let track = json!({ "id": "music", "role": "music", "name": "Music", "clips": [clip], "gainDb": 0.0, "muted": false, "solo": false });
        json!({ "tracks": [track], "scores": [], "duckDb": -12.0, "targetLufs": -14.0 })
    };
    let cut = |more: Value| {
        let mut data = json!({
            "name": "Cut", "number": 1, "status": "draft", "sections": [], "basis": {}, "mix": mix(json!(story.scene)),
            "format": { "width": 1920, "height": 1080, "fps": 24 }
        });
        data.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        data
    };
    let new = |id: Uuid, data: Value| create("cut", id, Some(story.project), data);
    let (id, plain) = (Uuid::now_v7(), Uuid::now_v7());
    alm.change(json!([
        new(id, cut(json!({}))),
        new(plain, cut(json!({ "mix": mix(Value::Null) })))
    ]))
    .await;
    let read = alm.read(story.project, id).await.unwrap();
    assert_eq!(read.data["mix"], mix(json!(story.scene)));
    let read = alm.read(story.project, plain).await.unwrap();
    assert_eq!(read.data["mix"], mix(Value::Null));
    for wrong in [Uuid::now_v7(), elsewhere.scene, story.project] {
        let ops = json!([patch(plain, 1, json!({ "mix": mix(json!(wrong)) }))]);
        assert_eq!(alm.refused(ops).await.0, "bad_reference");
    }

    alm.change(json!([delete(story.beat, 1), delete(story.scene, 1)]))
        .await;
    let mut louder = mix(json!(story.scene));
    louder["duckDb"] = json!(-6.0);
    alm.change(json!([patch(
        id,
        1,
        json!({ "mix": louder, "status": "approved" })
    )]))
    .await;
    // The first edit to an approved cut makes the next one, with everything that was in it.
    let next = json!([new(Uuid::now_v7(), cut(json!({ "parentId": id })))]);
    alm.change(next).await;
    let stranger = json!([new(Uuid::now_v7(), cut(json!({ "parentId": plain })))]);
    assert_eq!(alm.refused(stranger).await.0, "bad_reference");
    let alone = json!([new(Uuid::now_v7(), cut(json!({})))]);
    assert_eq!(alm.refused(alone).await.0, "bad_reference");
}

#[sqlx::test]
async fn an_end_card_is_a_file_or_words(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let stored = crate::media::upload(&alm, &crate::media::file(b"card"), b"card").await;
    let file = &stored["assetId"];
    let kit = Uuid::now_v7();
    let typed = json!([{ "assetId": file }, { "text": "Pasta night." }]);
    let cards = |cards: &Value| brand(1, json!({ "endCards": cards }));
    let done = alm
        .change(json!([create("brand", kit, None, cards(&typed))]))
        .await;
    assert_eq!(done.entities[0].data["endCards"], typed);
    for bad in [
        json!([{ "assetId": file, "text": "Both" }]),
        json!([{}]),
        json!([{ "assetId": "words" }]),
    ] {
        let ops = json!([create("brand", Uuid::now_v7(), None, cards(&bad))]);
        assert_eq!(alm.refused(ops).await.0, "invalid_data", "{bad}");
    }
    let gone = json!([{ "assetId": Uuid::now_v7() }]);
    let ops = json!([create("brand", Uuid::now_v7(), None, cards(&gone))]);
    assert_eq!(alm.refused(ops).await.0, "bad_reference");

    // A kit from before had plain strings. The next write makes them typed.
    let plain = json!([file, "Pasta night."]);
    sqlx::query("update entities set data = jsonb_set(data, '{endCards}', $2) where id = $1")
        .bind(kit)
        .bind(&plain)
        .execute(&alm.pool)
        .await
        .unwrap();
    let done = alm
        .change(json!([patch(kit, 1, json!({ "voice": "Warm" }))]))
        .await;
    assert_eq!(done.entities[0].data["endCards"], typed);
}
