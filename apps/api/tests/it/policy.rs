use alm_api::db::Id;
use reqwest::StatusCode;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::harness::{
    Alm, beat_data, character_data, create, delete, ok, patch, refusal, scene_data, shot_data,
};
use crate::media::{file, upload};
use crate::provider::claim;

pub(crate) async fn asset(alm: &Alm, name: &str, extra: Value) -> Uuid {
    let mut request = file(name.as_bytes());
    request["name"] = json!(name);
    for (field, value) in extra.as_object().unwrap() {
        request[field] = value.clone();
    }
    let stored = upload(alm, &request, name.as_bytes()).await;
    serde_json::from_value(stored["assetId"].clone()).unwrap()
}

pub(crate) fn cut_data(sections: Value, mix: Value) -> Value {
    let mut whole = json!({
        "tracks": [], "scores": [], "duckDb": -12, "targetLufs": -16
    });
    for (field, value) in mix.as_object().unwrap() {
        whole[field] = value.clone();
    }
    json!({
        "name": "Rough cut", "number": 1, "status": "draft", "sections": sections, "mix": whole,
        "format": { "width": 1920, "height": 1080, "fps": 24 }, "basis": {}
    })
}

fn still(id: &str, asset: Uuid, scene: Option<Uuid>) -> Value {
    let mut section = json!({ "type": "still", "id": id, "frames": 24, "assetId": asset });
    if let Some(scene) = scene {
        section["sceneId"] = json!(scene);
    }
    section
}

fn track(id: &str, asset: Uuid, muted: bool) -> Value {
    json!({
        "id": id, "role": "music", "name": id, "gainDb": 0, "muted": muted, "solo": false,
        "clips": [{ "assetId": asset, "at": 0, "in": 0, "frames": 24, "gainDb": 0,
            "fadeIn": 0, "fadeOut": 0 }]
    })
}

#[sqlx::test]
async fn a_public_export_names_everything_that_has_to_stay() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let project = Some(story.project);
    let fine = asset(&alm, "frame.png", json!({ "rights": "cleared" })).await;
    let temp = asset(&alm, "temp-track.mp3", json!({ "rights": "temp" })).await;
    let unknown = asset(&alm, "found.png", json!({})).await;
    let blocked = asset(&alm, "no.png", json!({ "rights": "blocked" })).await;
    let muted = asset(&alm, "muted.mp3", json!({ "rights": "temp" })).await;
    let score = asset(&alm, "score.mp3", json!({ "rights": "cleared" })).await;
    let (mayor, signed, cut, beat) = (
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
    );
    let mut line = beat_data(story.scene, "Vote for me.");
    line["characterId"] = json!(mayor);
    let sections = json!([
        still("a", fine, Some(story.scene)),
        still("b", unknown, None),
        still("c", blocked, None)
    ]);
    let mix = json!({
        "tracks": [track("one", temp, false), track("two", muted, true)],
        "scores": [{ "id": "s", "name": "Score", "assetId": score, "rights": "temp" }],
        "activeScoreId": "s"
    });
    alm.change(json!([
        create(
            "character",
            mayor,
            None,
            character_data("The Mayor", "parodyPending")
        ),
        create(
            "character",
            signed,
            None,
            character_data("The Governor", "parodySigned")
        ),
        create("beat", beat, project, line),
        create("cut", cut, project, cut_data(sections, mix.clone())),
    ]))
    .await;

    let check = |audience: &str| json!({ "cutId": cut, "audience": audience });
    let found: Value = ok(alm.post("/api/exports/check", &check("public")).await).await;
    let mut codes: Vec<(String, String)> = found["problems"]
        .as_array()
        .unwrap()
        .iter()
        .map(|problem| {
            let text = |field: &str| problem[field].as_str().unwrap().to_owned();
            (text("code"), text("message"))
        })
        .collect();
    codes.sort();
    let kinds: Vec<&str> = codes.iter().map(|(code, _)| code.as_str()).collect();
    assert_eq!(kinds, ["rights_blocked"]);
    assert!(codes[0].1.contains("no.png"));

    let export = |audience: &str| {
        json!({
            "id": Uuid::now_v7(), "type": "export", "projectId": project,
            "input": { "cutId": cut, "presets": ["web"], "audience": audience }
        })
    };
    let refused = refusal(alm.post("/api/jobs", &export("public")).await).await;
    assert_eq!(refused.0, "rights_blocked");
    assert!(refused.1.contains("“no.png”"));
    // Without explicitly blocked items, parodyPending/temp/unknown pass public export.
    let unblocked_cut = Uuid::now_v7();
    let unblocked_sections = json!([
        still("a", fine, Some(story.scene)),
        still("b", unknown, None)
    ]);
    alm.change(json!([create(
        "cut",
        unblocked_cut,
        project,
        cut_data(unblocked_sections, mix)
    )]))
    .await;
    let clean: Value = ok(alm
        .post(
            "/api/exports/check",
            &json!({ "cutId": unblocked_cut, "audience": "public" }),
        )
        .await)
    .await;
    assert_eq!(clean, json!({ "problems": [] }));
    let missing = json!({ "cutId": Uuid::now_v7(), "audience": "public" });
    let lost = alm.post("/api/exports/check", &missing).await;
    assert_eq!(lost.status(), StatusCode::NOT_FOUND);
    // The director may look at all of it himself.
    let private: Value = ok(alm.post("/api/exports/check", &check("private")).await).await;
    assert_eq!(private, json!({ "problems": [] }));
    ok::<Value>(alm.post("/api/jobs", &export("private")).await).await;
}

#[sqlx::test]
async fn another_projects_things_and_blocked_people_never_reach_a_provider() {
    let alm = Alm::start().await;
    let private = alm.project_in("private").await;
    let (scene, shot, cut) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let picture = asset(
        &alm,
        "drawing.png",
        json!({ "workspace": "private", "projectId": private, "rights": "cleared" }),
    )
    .await;
    let beat = Uuid::now_v7();
    let story = crate::harness::Story {
        project: private,
        scene,
        beat,
    };
    alm.change(json!([
        create("scene", scene, Some(private), scene_data()),
        create("beat", beat, Some(private), beat_data(scene, "Steel.")),
        create("shot", shot, Some(private), shot_data(story)),
        create(
            "cut",
            cut,
            Some(private),
            cut_data(json!([still("a", picture, None)]), json!({}))
        ),
    ]))
    .await;
    let quote = |project: Uuid, shot: Uuid, references: Value| {
        json!({ "id": Uuid::now_v7(), "projectId": project, "items": [{ "shotId": shot, "recipe": {
            "provider": "fake", "model": "reel", "prompt": "", "params": {},
            "referenceAssetIds": references
        }}]})
    };
    let job = |r#type: &str, project: Option<Uuid>, input: Value| json!({ "id": Uuid::now_v7(), "type": r#type, "projectId": project, "input": input });
    let ours = alm.story().await;
    let our_shot = alm.shot(ours).await;
    for (path, body, code) in [
        // A picture and a shot of another project.
        (
            "quotes",
            quote(ours.project, our_shot, json!([picture])),
            "bad_reference",
        ),
        (
            "quotes",
            quote(ours.project, shot, json!([])),
            "bad_reference",
        ),
        (
            "jobs",
            job("panel", Some(ours.project), json!({ "cutId": cut })),
            "bad_reference",
        ),
        (
            "jobs",
            job("panel", None, json!({ "cutId": cut })),
            "bad_reference",
        ),
        (
            "jobs",
            job("crew", None, json!({ "context": { "scene": scene } })),
            "bad_reference",
        ),
        (
            "jobs",
            job(
                "voice",
                Some(ours.project),
                json!({ "beatId": ours.beat, "text": "Hi",
                "voice": { "engine": "elevenlabs", "voiceId": "a", "speed": 1 } }),
            ),
            "needs_approval",
        ),
    ] {
        let refused = alm.post(&format!("/api/{path}"), &body).await;
        assert_eq!(refusal(refused).await.0, code, "{body}");
    }

    // A reference picture of somebody blocked counts, even when the shot doesn't name them.
    let face = asset(&alm, "face.png", json!({ "rights": "cleared" })).await;
    let mut person = character_data("Neighbor", "blocked");
    person["referenceAssetIds"] = json!([face]);
    alm.change(json!([create("character", Uuid::now_v7(), None, person)]))
        .await;
    let refused = alm
        .post("/api/quotes", &quote(ours.project, our_shot, json!([face])))
        .await;
    let (code, message) = refusal(refused).await;
    assert_eq!(code, "likeness_blocked");
    assert!(message.contains("Neighbor"));
    assert!(
        claim(&alm, "mini", &["quote", "panel", "crew"])
            .await
            .is_none()
    );

    // The private workspace keeps its own things from outsiders too.
    let panel = job("panel", Some(private), json!({ "cutId": cut }));
    let refused = alm.post("/api/jobs", &panel).await;
    assert_eq!(refusal(refused).await.0, "private_workspace");
    let refused = quote(private, shot, json!([picture]));
    let refused = alm.post("/api/quotes", &refused).await;
    assert_eq!(refusal(refused).await.0, "private_workspace");
}

#[sqlx::test]
async fn agents_never_approve_a_scene() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let approve = json!({ "id": Uuid::now_v7(), "label": "Approve", "ops": [
        { "op": "patch", "id": story.scene, "baseRev": 1, "patch": { "status": "approved" } }
    ]});
    let refused = alm.post_as("scout", "/api/changes", &approve).await;
    assert_eq!(refusal(refused).await.0, "owner_decides");
    ok::<Value>(alm.post("/api/changes", &approve).await).await;
    let reopen = json!({ "id": Uuid::now_v7(), "label": "Reopen", "ops": [
        { "op": "patch", "id": story.scene, "baseRev": 2, "patch": { "status": "revise" } }
    ]});
    ok::<Value>(alm.post("/api/changes", &reopen).await).await;
    // Undoing the reopening would approve it again.
    let undo = format!("/api/changes/{}/revert", reopen["id"].as_str().unwrap());
    let body = json!({ "id": Uuid::now_v7() });
    let refused = alm.post_as("scout", &undo, &body).await;
    assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
    ok::<Value>(alm.post(&undo, &body).await).await;
}

async fn as_agent(alm: &Alm, ops: Value) -> Result<Value, String> {
    let change = json!({ "id": Uuid::now_v7(), "label": "Agent", "ops": ops });
    let response = alm.post_as("scout", "/api/changes", &change).await;
    if response.status().is_success() {
        Ok(response.json().await.unwrap())
    } else {
        Err(refusal(response).await.0)
    }
}

#[sqlx::test]
async fn agents_may_tighten_what_owner_decided_and_never_loosen_it() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let song = asset(&alm, "song.mp3", json!({ "rights": "temp" })).await;
    let face = asset(&alm, "face.png", json!({ "rights": "cleared" })).await;
    let person = |likeness: &str| {
        let mut data = character_data("The Mayor", likeness);
        data["referenceAssetIds"] = json!([face]);
        data
    };
    let (blocked, pending, fine) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    alm.change(json!([
        create("character", blocked, None, person("blocked")),
        create("character", pending, None, person("parodyPending")),
        create("character", fine, None, person("consented")),
    ]))
    .await;
    for ops in [
        json!([patch(blocked, 1, json!({ "likeness": "consented" }))]),
        json!([patch(pending, 1, json!({ "likeness": "parodySigned" }))]),
        json!([patch(pending, 1, json!({ "likeness": "fictional" }))]),
        json!([patch(blocked, 1, json!({ "referenceAssetIds": [] }))]),
        json!([delete(blocked, 1)]),
        json!([delete(pending, 1)]),
        json!([create(
            "character",
            Uuid::now_v7(),
            None,
            person("consented")
        )]),
        json!([create(
            "character",
            Uuid::now_v7(),
            None,
            person("parodySigned")
        )]),
        json!([patch(song, 1, json!({ "rights": "cleared" }))]),
        json!([delete(song, 1)]),
    ] {
        assert_eq!(
            as_agent(&alm, ops.clone()).await.unwrap_err(),
            "owner_decides",
            "{ops}"
        );
    }
    // Tighter is always fine, and so is anything that isn't his call.
    let tighter = json!([
        patch(fine, 1, json!({ "likeness": "blocked" })),
        patch(
            pending,
            1,
            json!({ "likeness": "blocked", "wardrobe": "A sash" })
        ),
        patch(song, 1, json!({ "rights": "blocked", "tags": ["loud"] })),
        create(
            "character",
            Uuid::now_v7(),
            None,
            character_data("The Mayor", "fictional")
        ),
    ]);
    as_agent(&alm, tighter).await.unwrap();

    // Taking back the director's block isn't theirs either.
    let block = json!({ "id": Uuid::now_v7(), "label": "Block", "ops": [
        patch(face, 1, json!({ "rights": "blocked" }))
    ]});
    ok::<Value>(alm.post("/api/changes", &block).await).await;
    let undo = format!("/api/changes/{}/revert", block["id"].as_str().unwrap());
    let refused = alm
        .post_as("scout", &undo, &json!({ "id": Uuid::now_v7() }))
        .await;
    assert_eq!(refusal(refused).await.0, "not_yours");

    // The same bytes again don't come back cleaner in an agent's hands.
    let mut again = file(b"face.png");
    again["rights"] = json!("cleared");
    again["projectId"] = json!(story.project);
    alm.change(json!([delete(face, 2)])).await;
    let twin = alm.post_as("scout", "/api/uploads", &again).await;
    let twin: Value = ok(twin).await;
    let twin: Uuid = serde_json::from_value(twin["assetId"].clone()).unwrap();
    assert_eq!(alm.data(twin).await["rights"], "blocked");
}

#[sqlx::test]
async fn agents_never_unlock_and_an_approved_cut_stays_locked_for_everyone() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let cut = Uuid::now_v7();
    let mut data = cut_data(json!([]), json!({}));
    data["status"] = json!("ready");
    alm.change(json!([create("cut", cut, Some(story.project), data)]))
        .await;
    let approve = |id: Uuid| {
        json!({ "id": Uuid::now_v7(), "label": "Approve", "ops": [
            patch(id, 1, json!({ "status": "approved" }))
        ]})
    };
    let (scene_yes, cut_yes) = (approve(story.scene), approve(cut));
    ok::<Value>(alm.post("/api/changes", &scene_yes).await).await;
    ok::<Value>(alm.post("/api/changes", &cut_yes).await).await;

    let reopen = json!([
        patch(
            story.scene,
            2,
            json!({ "status": "revise", "title": "Mine" })
        ),
        patch(story.beat, 1, json!({ "line": "Mine" })),
    ]);
    assert_eq!(as_agent(&alm, reopen).await.unwrap_err(), "owner_decides");
    let undo = |change: &Value| format!("/api/changes/{}/revert", change["id"].as_str().unwrap());
    let new = || json!({ "id": Uuid::now_v7() });
    let refused = alm.post_as("scout", &undo(&scene_yes), &new()).await;
    assert_eq!(refusal(refused).await.0, "not_yours");
    let refused = alm.post_as("scout", &undo(&cut_yes), &new()).await;
    assert_eq!(refusal(refused).await.0, "not_yours");
    let refused = alm.post(&undo(&cut_yes), &new()).await;
    assert_eq!(refusal(refused).await.0, "locked");
    // The director may still take back a scene's approval.
    ok::<Value>(alm.post(&undo(&scene_yes), &new()).await).await;
}

#[sqlx::test]
async fn agents_add_to_an_approved_scene_and_take_nothing_away() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let project = Some(story.project);
    let file = async |name: &str| asset(&alm, name, json!({ "rights": "cleared" })).await;
    let (clip, retake, voice, frame) = (
        file("clip.mp4").await,
        file("retake.mp4").await,
        file("line.mp3").await,
        file("frame.png").await,
    );
    let (footage, unused) = (file("footage.mp4").await, file("unused.png").await);
    let take = |shot: Uuid, number: u32, asset: Uuid| {
        json!({
            "shotId": shot, "number": number, "assetId": asset, "status": "ready",
            "recipe": { "provider": "p", "model": "m", "prompt": "", "params": {}, "referenceAssetIds": [] }
        })
    };
    let (shot, planned) = (alm.shot(story).await, alm.shot(story).await);
    let (picked, other) = (Uuid::now_v7(), Uuid::now_v7());
    let (cut, imported) = (Uuid::now_v7(), Uuid::now_v7());
    let mut source = scene_data();
    source["source"] = json!({ "cutId": cut, "start": 0, "end": 24 });
    alm.change(json!([
        create("take", picked, project, take(shot, 1, clip)),
        create("take", other, project, take(shot, 2, retake)),
        patch(shot, 1, json!({ "pickedTakeId": picked })),
        patch(story.beat, 1, json!({ "voiceAssetId": voice })),
        patch(story.scene, 1, json!({ "frameAssetId": frame })),
        create(
            "cut",
            cut,
            project,
            cut_data(json!([still("a", footage, None)]), json!({}))
        ),
        create("scene", imported, project, source),
    ]))
    .await;
    let elsewhere = Uuid::now_v7();
    alm.change(json!([
        patch(story.scene, 2, json!({ "status": "approved" })),
        patch(imported, 1, json!({ "status": "approved" })),
        create("scene", elsewhere, project, scene_data()),
    ]))
    .await;

    let losses = [
        json!([delete(shot, 2)]),
        json!([delete(planned, 1)]),
        json!([patch(shot, 2, json!({ "pickedTakeId": null }))]),
        json!([patch(shot, 2, json!({ "pickedTakeId": other }))]),
        json!([patch(shot, 2, json!({ "beatIds": [] }))]),
        json!([patch(shot, 2, json!({ "order": "a5" }))]),
        json!([patch(shot, 2, json!({ "sceneId": elsewhere }))]),
        json!([delete(picked, 1)]),
        json!([delete(other, 1)]),
        json!([patch(other, 1, json!({ "status": "rejected" }))]),
        json!([delete(clip, 1)]),
        json!([delete(voice, 1)]),
        json!([delete(frame, 1)]),
        json!([delete(cut, 1)]),
        json!([delete(footage, 1)]),
    ];
    for ops in &losses {
        assert_eq!(
            as_agent(&alm, ops.clone()).await.unwrap_err(),
            "owner_decides",
            "{ops}"
        );
    }

    // More of everything is fine, and so is what isn't in the picture.
    let (more, new_take) = (Uuid::now_v7(), Uuid::now_v7());
    let mut waiting = take(more, 1, clip);
    waiting["status"] = json!("waiting");
    waiting["assetId"] = Value::Null;
    as_agent(
        &alm,
        json!([
            create("shot", more, project, shot_data(story)),
            create("take", new_take, project, waiting),
            patch(shot, 2, json!({ "prompt": "Gail turns slowly." })),
            patch(planned, 1, json!({ "beatIds": [] })),
            patch(story.scene, 3, json!({ "order": "a5" })),
            delete(unused, 1),
        ]),
    )
    .await
    .unwrap();
    let landed = json!([patch(
        new_take,
        1,
        json!({ "status": "ready", "assetId": retake })
    )]);
    as_agent(&alm, landed).await.unwrap();

    // Undo takes away too, even what an agent added.
    let added = json!({ "id": Uuid::now_v7(), "label": "Plan", "ops": [
        create("shot", Uuid::now_v7(), project, shot_data(story))
    ]});
    ok::<Value>(alm.post_as("scout", "/api/changes", &added).await).await;
    let undo = format!("/api/changes/{}/revert", added["id"].as_str().unwrap());
    let refused = alm
        .post_as("scout", &undo, &json!({ "id": Uuid::now_v7() }))
        .await;
    assert_eq!(refusal(refused).await.0, "owner_decides");

    // The director may do all of it, and an open scene is open to agents.
    alm.change(json!([patch(shot, 3, json!({ "pickedTakeId": other }))]))
        .await;
    alm.change(json!([patch(
        story.scene,
        4,
        json!({ "status": "revise" })
    )]))
    .await;
    as_agent(&alm, json!([delete(shot, 4), delete(clip, 1)]))
        .await
        .unwrap();
}

#[sqlx::test]
async fn an_agent_adds_nothing_that_is_already_picked() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let project = Some(story.project);
    let clip = asset(&alm, "clip.mp4", json!({ "rights": "cleared" })).await;
    let take = |shot: Uuid| {
        json!({
            "shotId": shot, "number": 1, "assetId": clip, "status": "ready",
            "recipe": { "provider": "p", "model": "m", "prompt": "", "params": {}, "referenceAssetIds": [] }
        })
    };
    let (elsewhere, second) = (Uuid::now_v7(), Uuid::now_v7());
    alm.change(json!([
        create("scene", elsewhere, project, scene_data()),
        create("beat", second, project, beat_data(story.scene, "And then?")),
    ]))
    .await;
    let (playing, outside) = (alm.shot(story).await, alm.shot(story).await);
    let (his, theirs) = (Uuid::now_v7(), Uuid::now_v7());
    alm.change(json!([
        create("take", his, project, take(playing)),
        create("take", theirs, project, take(outside)),
        patch(playing, 1, json!({ "pickedTakeId": his })),
        patch(
            outside,
            1,
            json!({ "sceneId": elsewhere, "pickedTakeId": theirs, "order": "Zz" })
        ),
        patch(story.scene, 1, json!({ "status": "approved" })),
    ]))
    .await;

    let added = Uuid::now_v7();
    let mut first = shot_data(story);
    first["order"] = json!("Zz");
    let mut picked = first.clone();
    picked["pickedTakeId"] = json!(theirs);
    for ops in [
        json!([create("shot", added, project, picked)]),
        json!([patch(outside, 2, json!({ "sceneId": story.scene }))]),
        json!([patch(
            playing,
            2,
            json!({ "beatIds": [story.beat, second] })
        )]),
    ] {
        assert_eq!(
            as_agent(&alm, ops.clone()).await.unwrap_err(),
            "owner_decides",
            "{ops}"
        );
    }
    // Without a pick it waits behind his.
    let ops = json!([
        create("shot", added, project, first),
        create("take", Uuid::now_v7(), project, take(added)),
    ]);
    as_agent(&alm, ops).await.unwrap();
    let pick = json!([patch(added, 1, json!({ "pickedTakeId": theirs }))]);
    assert_eq!(as_agent(&alm, pick).await.unwrap_err(), "owner_decides");
    // The director took it out, so it isn't an agent's to bring back.
    let gone = json!({ "id": Uuid::now_v7(), "label": "Test", "ops": [delete(playing, 2)] });
    ok::<Value>(alm.post("/api/changes", &gone).await).await;
    let undo = format!("/api/changes/{}/revert", gone["id"].as_str().unwrap());
    let refused = alm
        .post_as("scout", &undo, &json!({ "id": Uuid::now_v7() }))
        .await;
    assert_eq!(refusal(refused).await.0, "not_yours");
}

#[sqlx::test]
async fn agents_leave_a_cut_that_an_approved_scene_plays_from() {
    let alm = Alm::start().await;
    let project = Some(alm.project().await);
    let file = async |name: &str| asset(&alm, name, json!({ "rights": "cleared" })).await;
    let (footage, render, newer) = (
        file("a.png").await,
        file("b.mp4").await,
        file("c.mp4").await,
    );
    let (cut, flat, free) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let made = cut_data(json!([still("a", footage, None)]), json!({}));
    // This one has no sections, so what it plays is its render.
    let mut rendered = cut_data(json!([]), json!({}));
    rendered["renderAssetId"] = json!(render);
    let (scene, second) = (Uuid::now_v7(), Uuid::now_v7());
    let from = |cut: Uuid| {
        let mut data = scene_data();
        data["source"] = json!({ "cutId": cut, "start": 0, "end": 24 });
        data
    };
    alm.change(json!([
        create("cut", cut, project, made.clone()),
        create("cut", flat, project, rendered),
        create("cut", free, project, made.clone()),
        create("scene", scene, project, from(cut)),
        create("scene", second, project, from(flat)),
    ]))
    .await;
    // An open scene holds nobody back.
    as_agent(&alm, json!([patch(cut, 1, json!({ "signs": [] }))]))
        .await
        .unwrap();
    alm.change(json!([
        patch(scene, 1, json!({ "status": "approved" })),
        patch(second, 1, json!({ "status": "approved" })),
    ]))
    .await;

    let mut mix = made["mix"].clone();
    mix["duckDb"] = json!(-6);
    let mut format = made["format"].clone();
    format["fps"] = json!(30);
    let sign = json!([{ "id": "s", "at": 0, "frames": 12, "text": { "title": "Later" }, "template": "title" }]);
    let caption = json!([{ "id": "c", "at": 0, "frames": 12, "text": "Hi" }]);
    for ops in [
        json!([patch(cut, 2, json!({ "sections": [] }))]),
        json!([patch(cut, 2, json!({ "mix": mix }))]),
        json!([patch(cut, 2, json!({ "signs": sign }))]),
        json!([patch(cut, 2, json!({ "captions": caption }))]),
        json!([patch(cut, 2, json!({ "format": format }))]),
        json!([patch(cut, 2, json!({ "look": { "ink": "#241F1D" } }))]),
        json!([patch(flat, 1, json!({ "renderAssetId": newer }))]),
    ] {
        let change = json!({ "id": Uuid::now_v7(), "label": "Test", "ops": ops });
        let (code, message) = refusal(alm.post_as("scout", "/api/changes", &change).await).await;
        assert_eq!(code, "owner_decides", "{ops}");
        assert!(message.contains("Make a new version"), "{message}");
    }

    // A new version is the way, and what isn't in the picture may change.
    let mut version = made.clone();
    version["parentId"] = json!(cut);
    version["mix"] = mix.clone();
    as_agent(
        &alm,
        json!([
            create("cut", Uuid::now_v7(), project, version),
            patch(
                cut,
                2,
                json!({ "name": "Audition", "renderAssetId": render })
            ),
            patch(free, 1, json!({ "mix": mix })),
        ]),
    )
    .await
    .unwrap();
    alm.change(json!([patch(cut, 3, json!({ "mix": mix }))]))
        .await;
}

#[sqlx::test]
async fn agents_leave_the_speed_and_life_of_a_project_with_something_approved() {
    let alm = Alm::start().await;
    let speed = |id: Uuid, rev: i64| json!([patch(id, rev, json!({ "fps": 30 }))]);
    let open = alm.story().await;
    as_agent(&alm, speed(open.project, 1)).await.unwrap();
    as_agent(&alm, json!([delete(open.project, 2)]))
        .await
        .unwrap();

    let (with_scene, with_cut) = (alm.story().await, alm.story().await);
    alm.change(json!([
        patch(with_scene.scene, 1, json!({ "status": "approved" })),
        create("cut", Uuid::now_v7(), Some(with_cut.project), {
            let mut cut = cut_data(json!([]), json!({}));
            cut["status"] = json!("approved");
            cut
        }),
    ]))
    .await;
    for project in [with_scene.project, with_cut.project] {
        for ops in [speed(project, 1), json!([delete(project, 1)])] {
            assert_eq!(
                as_agent(&alm, ops.clone()).await.unwrap_err(),
                "owner_decides",
                "{ops}"
            );
        }
        as_agent(&alm, json!([patch(project, 1, json!({ "title": "New" }))]))
            .await
            .unwrap();
        alm.change(speed(project, 2)).await;
        alm.change(json!([delete(project, 3)])).await;
    }
}

#[sqlx::test]
async fn a_render_answers_for_what_it_was_made_from() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let project = Some(story.project);
    let (song, mayor) = (
        asset(&alm, "song.mp3", json!({ "rights": "blocked" })).await,
        Uuid::now_v7(),
    );
    let person = character_data("The Mayor", "blocked");
    alm.change(json!([
        create("character", mayor, None, person),
        patch(story.beat, 1, json!({ "characterId": mayor })),
    ]))
    .await;
    let mut render = file(b"a tall render");
    render["projectId"] = json!(story.project);
    render["rights"] = json!("cleared");
    render["origin"] = json!("render");
    let plain: Value = upload(&alm, &render, b"a tall render").await;
    // The same bytes stored again say more about where they are from.
    render["madeFrom"] = json!([song, story.scene]);
    let again: Value = ok(alm.post("/api/uploads", &render).await).await;
    assert_eq!(again["assetId"], plain["assetId"]);
    let id: Uuid = serde_json::from_value(again["assetId"].clone()).unwrap();
    assert_eq!(alm.data(id).await["madeFrom"], render["madeFrom"]);
    let ops = json!([patch(id, 2, json!({ "madeFrom": [] }))]);
    assert_eq!(alm.refused(ops).await.0, "fixed");

    let cut = Uuid::now_v7();
    let data = cut_data(json!([still("a", id, None)]), json!({}));
    alm.change(json!([create("cut", cut, project, data)])).await;
    let mut found = problems(&alm, cut).await;
    found.sort();
    let mut wanted = [
        ("likeness_blocked".to_owned(), mayor),
        ("rights_blocked".to_owned(), song),
    ];
    wanted.sort();
    assert_eq!(found, wanted);

    // Taking the file to another project doesn't lose what is in it.
    let elsewhere = alm.project().await;
    render["projectId"] = json!(elsewhere);
    render.as_object_mut().unwrap().remove("madeFrom");
    let copy: Value = ok(alm.post("/api/uploads", &render).await).await;
    assert_ne!(copy["assetId"], plain["assetId"]);
    let copy: Uuid = serde_json::from_value(copy["assetId"].clone()).unwrap();
    let cut = Uuid::now_v7();
    let data = cut_data(json!([still("a", copy, None)]), json!({}));
    alm.change(json!([create("cut", cut, Some(elsewhere), data)]))
        .await;
    let mut found = problems(&alm, cut).await;
    found.sort();
    assert_eq!(found, wanted);
}

/// The same effects on the same clip come out as the same bytes, whoever asks for them.
#[sqlx::test]
async fn a_private_film_never_shares_what_it_made_with_the_studio() {
    let alm = Alm::start().await;
    let (private, open) = (alm.project_in("private").await, alm.project().await);
    let take = asset(&alm, "take.mp4", json!({ "rights": "cleared" })).await;
    let bytes = b"the take with effects";
    let mut plain = file(bytes);
    plain["rights"] = json!("cleared");
    let studio: Value = upload(&alm, &plain, bytes).await;
    let studio: Uuid = serde_json::from_value(studio["assetId"].clone()).unwrap();
    let before = alm.data(studio).await;
    // Even when the worker didn't say that it is private.
    let mut made = Vec::new();
    for (project, workspace) in [(private, "studio"), (private, "private"), (open, "studio")] {
        let mut render = file(bytes);
        render["projectId"] = json!(project);
        render["workspace"] = json!(workspace);
        render["rights"] = json!("temp");
        render["origin"] = json!("render");
        render["madeFrom"] = json!([take]);
        let stored: Value = ok(alm.post_as("mini", "/api/uploads", &render).await).await;
        made.push(serde_json::from_value::<Uuid>(stored["assetId"].clone()).unwrap());
    }
    // Asked twice, the private film has it once.
    assert_eq!(made[0], made[1]);
    assert_ne!(made[0], made[2]);
    assert!(!made.contains(&studio));
    for (id, workspace) in [(made[0], "private"), (made[2], "studio")] {
        let data = alm.data(id).await;
        assert_eq!(data["workspace"], json!(workspace));
        assert_eq!(data["madeFrom"], json!([take]));
        assert_eq!(data["rights"], json!("temp"));
    }
    assert_eq!(alm.data(studio).await, before, "nobody touched this one");
    // Re-uploading the Studio file never inherits a Private project's distinct private provenance.
    let secret = asset(
        &alm,
        "secret.mp4",
        json!({ "rights": "cleared", "workspace": "private", "projectId": private }),
    )
    .await;
    let mut private_render = file(bytes);
    private_render["projectId"] = json!(private);
    private_render["workspace"] = json!("private");
    private_render["origin"] = json!("render");
    private_render["madeFrom"] = json!([secret]);
    ok::<Value>(alm.post_as("mini", "/api/uploads", &private_render).await).await;
    ok::<Value>(alm.post("/api/uploads", &plain).await).await;
    let studio_sources: Vec<Uuid> = alm.data(studio).await["madeFrom"]
        .as_array()
        .map_or_default(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().and_then(|s| s.parse().ok()))
                .collect()
        });
    assert!(
        !studio_sources.contains(&secret),
        "private source must never attach to a studio asset"
    );
    let blobs: i64 = sqlx::query_scalar("select count(*) from blobs where sha256 = $1")
        .bind(before["sha256"].as_str().unwrap())
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    assert_eq!(blobs, 1, "the bytes are there once");
}

async fn problems(alm: &Alm, cut: Uuid) -> Vec<(String, Uuid)> {
    let body = json!({ "cutId": cut, "audience": "public" });
    let found: Value = ok(alm.post("/api/exports/check", &body).await).await;
    let problems = found["problems"].as_array().unwrap().iter();
    problems
        .map(|problem| {
            let id = serde_json::from_value(problem["id"].clone()).unwrap();
            (problem["code"].as_str().unwrap().to_owned(), id)
        })
        .collect()
}

async fn job(alm: &Alm, r#type: &str, project: Option<Uuid>, input: Value) -> Result<(), String> {
    let body = json!({
        "id": Uuid::now_v7(), "type": r#type, "projectId": project, "input": input
    });
    let response = alm.post("/api/jobs", &body).await;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(refusal(response).await.0)
    }
}

#[sqlx::test]
async fn the_strictest_rights_win() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let song = asset(&alm, "song.mp3", json!({ "rights": "blocked" })).await;
    let cut = Uuid::now_v7();
    let mix = json!({
        "tracks": [track("one", song, false)], "activeScoreId": "s",
        "scores": [{ "id": "s", "name": "Score", "assetId": song, "rights": "temp" }]
    });
    let data = cut_data(json!([]), mix);
    alm.change(json!([create("cut", cut, Some(story.project), data)]))
        .await;
    assert_eq!(
        problems(&alm, cut).await,
        [("rights_blocked".to_owned(), song)]
    );
    let input = json!({ "cutId": cut, "seats": ["pace"], "context": { "assetId": song } });
    let refused = job(&alm, "panel", Some(story.project), input).await;
    assert_eq!(refused.unwrap_err(), "rights_blocked");
}

#[sqlx::test]
async fn an_outside_job_carries_everything_behind_its_ids() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let project = Some(story.project);
    let shot = alm.shot(story).await;
    let photo = asset(&alm, "photo.png", json!({ "rights": "blocked" })).await;
    let (hero, set, note) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let mut about = crate::harness::note_data("queued", "owner");
    about["target"] = json!({ "beatId": story.beat });
    alm.change(json!([
        create(
            "character",
            hero,
            None,
            character_data("Neighbor", "blocked")
        ),
        create(
            "set",
            set,
            None,
            json!({ "name": "Kitchen", "category": "location", "description": "", "notes": "",
            "referenceAssetIds": [photo] })
        ),
        create("note", note, project, about),
        patch(story.beat, 1, json!({ "characterId": hero })),
        patch(shot, 1, json!({ "setId": set, "beatIds": [] })),
    ]))
    .await;
    let context = |id: Uuid| json!({ "prompt": "", "context": { "here": id } });
    let recipe = json!({ "provider": "fake", "model": "m", "prompt": "", "params": {},
        "referenceAssetIds": [] });
    for (r#type, input, code) in [
        ("crew", context(hero), "likeness_blocked"),
        ("crew", context(story.scene), "likeness_blocked"),
        ("notes", json!({ "noteIds": [note] }), "likeness_blocked"),
        ("crew", context(set), "rights_blocked"),
        (
            "quote",
            json!({ "items": [{ "shotId": shot, "recipe": recipe }] }),
            "rights_blocked",
        ),
    ] {
        let refused = job(&alm, r#type, project, input.clone()).await;
        assert_eq!(refused.unwrap_err(), code, "{type} {input}");
    }
    // A shot doesn't drag in the rest of its scene.
    alm.change(json!([patch(shot, 2, json!({ "setId": null }))]))
        .await;
    let alone = json!({ "items": [{ "shotId": shot, "recipe": recipe }] });
    job(&alm, "quote", project, alone).await.unwrap();
}

#[sqlx::test]
async fn a_public_export_follows_the_cut_all_the_way_down() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let project = Some(story.project);
    let mut files = Vec::new();
    for name in [
        "nested", "recipe", "person", "voice", "frame", "source", "picture",
    ] {
        let rights = if name == "picture" {
            "cleared"
        } else {
            "blocked"
        };
        files.push(asset(&alm, name, json!({ "rights": rights })).await);
    }
    let [nested, recipe, person, voice, frame, source, picture] = files.try_into().unwrap();
    let clean = asset(&alm, "clean", json!({ "rights": "cleared" })).await;
    let shot = alm.shot(story).await;
    let (inner, cut, take, extra) = (
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
    );
    let (gail, mayor) = (Uuid::now_v7(), Uuid::now_v7());
    let mut agreed = character_data("Gail", "consented");
    agreed["referenceAssetIds"] = json!([person]);
    let mut cameo = shot_data(story);
    cameo["characterIds"] = json!([mayor]);
    cameo["beatIds"] = json!([]);
    let poster = alm.data(picture).await["sha256"].clone();
    alm.change(json!([
        create("character", gail, None, agreed),
        create(
            "character",
            mayor,
            None,
            character_data("The Mayor", "blocked")
        ),
        create("shot", extra, project, cameo),
        create(
            "take",
            take,
            project,
            json!({
                "shotId": shot, "number": 1, "assetId": clean, "status": "ready", "recipe": {
                    "provider": "p", "model": "m", "prompt": "", "params": {},
                    "referenceAssetIds": [recipe]
                }
            })
        ),
        create(
            "cut",
            inner,
            project,
            cut_data(json!([still("a", nested, None)]), json!({}))
        ),
        patch(source, 1, json!({ "derived": { "poster": poster } })),
        patch(
            story.beat,
            1,
            json!({ "characterId": gail, "voiceAssetId": voice })
        ),
        patch(
            story.scene,
            1,
            json!({
                "frameAssetId": frame, "source": { "cutId": inner, "start": 0, "end": 9 }
            })
        ),
        create(
            "cut",
            cut,
            project,
            cut_data(
                json!([
                    still("a", clean, Some(story.scene)),
                    still("b", picture, None)
                ]),
                json!({})
            )
        ),
    ]))
    .await;
    let found = problems(&alm, cut).await;
    for (what, id) in [
        ("nested cut", nested),
        ("recipe", recipe),
        ("reference photo", person),
        ("voice", voice),
        ("scene frame", frame),
        ("poster's source", source),
        ("cameo", mayor),
    ] {
        assert!(found.iter().any(|(_, at)| *at == id), "missed the {what}");
    }
    assert_eq!(found.len(), 7);
}

/// Grandma was drawn from a picture of Bruno, and so was the look of her film. Bruno isn't in it.
#[sqlx::test]
async fn whoever_only_showed_how_things_are_made_is_not_in_the_film() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let project = Some(story.project);
    let cleared = |from: &[Uuid]| json!({ "rights": "cleared", "origin": "generated", "mime": "image/png", "madeFrom": from });
    let puppet = asset(&alm, "puppet", json!({ "rights": "cleared" })).await;
    let hidden = asset(&alm, "hidden", json!({ "rights": "cleared" })).await;
    let front = asset(&alm, "front", cleared(&[puppet])).await;
    let porch = asset(&alm, "porch", cleared(&[puppet])).await;
    let frame = asset(&alm, "frame", cleared(&[front, porch, puppet])).await;
    let shot = alm.shot(story).await;
    let (bruno, grandma, place, take, cut) = (
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
        Uuid::now_v7(),
    );
    let mut his = character_data("Bruno", "parodyPending");
    his["referenceAssetIds"] = json!([puppet, hidden]);
    let mut hers = character_data("Grandma", "fictional");
    hers["sheet"] = json!([{ "id": "f", "place": "front", "assetId": front, "candidateIds": [] }]);
    let recipe = |look: u8| {
        json!({ "provider": "codex", "model": "m", "prompt": "", "params": { "look": look },
            "referenceAssetIds": [front, porch, puppet] })
    };
    alm.change(json!([
        create("character", bruno, None, his),
        create("character", grandma, None, hers),
        create(
            "set",
            place,
            project,
            json!({ "name": "Porch", "category": "location", "description": "", "notes": "",
                "referenceAssetIds": [], "emptyAssetId": porch, "emptyFrom": "" })
        ),
        create(
            "take",
            take,
            project,
            json!({ "shotId": shot, "number": 1, "assetId": frame, "status": "ready", "recipe": recipe(1) })
        ),
        create(
            "cut",
            cut,
            project,
            cut_data(json!([still("a", frame, None)]), json!({}))
        ),
    ]))
    .await;
    assert_eq!(problems(&alm, cut).await, []);

    // Unknown rights and parodyPending do not block public exports, while blocked ones do.
    alm.change(json!([patch(puppet, 1, json!({ "rights": "unknown" }))]))
        .await;
    assert_eq!(problems(&alm, cut).await, []);
    alm.change(json!([patch(bruno, 1, json!({ "likeness": "blocked" }))]))
        .await;
    let blocked = ("likeness_blocked".to_owned(), bruno);
    assert_eq!(problems(&alm, cut).await, std::slice::from_ref(&blocked));

    // Unblocking Bruno and blocking the file still blocks public export.
    alm.change(json!([
        patch(bruno, 2, json!({ "likeness": "parodyPending" })),
        patch(puppet, 2, json!({ "rights": "blocked" })),
    ]))
    .await;
    // The place was drawn again since, and the frame was made in the old one.
    let again = asset(&alm, "again", cleared(&[])).await;
    alm.change(json!([patch(place, 1, json!({ "emptyAssetId": again }))]))
        .await;
    let blocked_file = ("rights_blocked".to_owned(), puppet);
    assert_eq!(
        problems(&alm, cut).await,
        std::slice::from_ref(&blocked_file)
    );
    // Clearing puppet leaves parodyPending Bruno passing even when shown directly.
    alm.change(json!([patch(puppet, 3, json!({ "rights": "cleared" }))]))
        .await;
    let drawn = asset(&alm, "drawn", cleared(&[front, porch, puppet])).await;
    let (other, seen, shown) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let mut twice = recipe(1);
    twice["referenceAssetIds"] = json!([puppet, front, puppet]);
    alm.change(json!([
        create(
            "take",
            other,
            project,
            json!({ "shotId": shot, "number": 2, "assetId": drawn, "status": "ready", "recipe": twice })
        ),
        create(
            "cut",
            seen,
            project,
            cut_data(json!([still("a", drawn, None)]), json!({}))
        ),
        create(
            "cut",
            shown,
            project,
            cut_data(json!([still("a", puppet, None)]), json!({}))
        ),
    ]))
    .await;
    for cut in [seen, shown] {
        assert_eq!(problems(&alm, cut).await, []);
    }
}

#[sqlx::test]
async fn unknown_and_temp_renders_pass_public_export_while_blocked_fails() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let render = asset(&alm, "render.mp4", json!({ "origin": "render" })).await;
    let fine = asset(&alm, "ok.png", json!({ "rights": "cleared" })).await;
    let found = asset(&alm, "found.png", json!({})).await;
    let blocked = asset(
        &alm,
        "blocked.mp4",
        json!({ "origin": "render", "rights": "blocked" }),
    )
    .await;
    let cut = async |sections: Value, mix: Value, render: Option<Uuid>| {
        let id = Uuid::now_v7();
        let mut data = cut_data(sections, mix);
        if let Some(render) = render {
            data["renderAssetId"] = json!(render);
        }
        alm.change(json!([create("cut", id, Some(story.project), data)]))
            .await;
        id
    };
    let own = cut(json!([still("a", fine, None)]), json!({}), Some(render)).await;
    assert_eq!(problems(&alm, own).await, []);

    let score = json!({ "activeScoreId": "s",
        "scores": [{ "id": "s", "name": "S", "assetId": render, "rights": "cleared" }] });
    for user in [
        cut(json!([still("a", render, None)]), json!({}), None).await,
        cut(json!([still("a", render, None)]), json!({}), Some(render)).await,
        cut(
            json!([]),
            json!({ "tracks": [track("one", render, false)] }),
            None,
        )
        .await,
        cut(json!([]), score, None).await,
    ] {
        assert_eq!(problems(&alm, user).await, []);
    }
    let review = json!({ "origin": "render", "rights": "temp", "madeFrom": [fine] });
    let review = asset(&alm, "review.mp4", review).await;
    let own = cut(json!([still("a", fine, None)]), json!({}), Some(review)).await;
    assert_eq!(problems(&alm, own).await, []);
    let clip = cut(json!([still("a", review, None)]), json!({}), None).await;
    assert_eq!(problems(&alm, clip).await, []);
    let other = cut(json!([]), json!({}), Some(found)).await;
    assert_eq!(problems(&alm, other).await, []);
    // Explicitly blocked files still fail public export.
    let stopped = cut(json!([still("a", blocked, None)]), json!({}), None).await;
    assert_eq!(
        problems(&alm, stopped).await,
        [("rights_blocked".to_owned(), blocked)]
    );
}

#[sqlx::test]
async fn a_changed_cut_lets_go_of_its_old_render() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let old = asset(&alm, "old.mp4", json!({ "origin": "render" })).await;
    let new = asset(&alm, "new.mp4", json!({ "origin": "render" })).await;
    let fine = asset(&alm, "ok.png", json!({ "rights": "cleared" })).await;
    let cut = Uuid::now_v7();
    let mut data = cut_data(json!([still("a", fine, None)]), json!({}));
    data["renderAssetId"] = json!(old);
    alm.change(json!([create("cut", cut, Some(story.project), data)]))
        .await;
    let render = async || alm.data(cut).await.get("renderAssetId").cloned();

    alm.change(json!([patch(cut, 1, json!({ "name": "Better name" }))]))
        .await;
    assert_eq!(render().await, Some(json!(old)));
    let sections = json!([still("a", fine, None), still("b", fine, None)]);
    let edit = json!({ "id": Uuid::now_v7(), "label": "Longer", "ops": [
        patch(cut, 2, json!({ "sections": sections }))
    ]});
    ok::<Value>(alm.post("/api/changes", &edit).await).await;
    assert_eq!(render().await, None);

    // A render of the cut as it was arrives too late.
    let late = json!([patch(cut, 2, json!({ "renderAssetId": new }))]);
    let body = crate::harness::conflicts(alm.try_change(late).await).await;
    let mut fields = body["conflicts"].as_array().unwrap().iter();
    assert!(fields.any(|conflict| conflict["field"] == "sections"));
    alm.change(json!([patch(cut, 3, json!({ "renderAssetId": new }))]))
        .await;
    assert_eq!(render().await, Some(json!(new)));

    // Undo brings the old edit back, and neither render fits it for sure.
    let undone = alm.revert(serde_json::from_value(edit["id"].clone()).unwrap());
    ok::<Value>(undone.await).await;
    assert_eq!(render().await, None);
    assert_eq!(alm.data(cut).await["sections"].as_array().unwrap().len(), 1);

    alm.change(json!([patch(cut, 5, json!({ "renderAssetId": new }))]))
        .await;
    let mix = json!({ "tracks": [], "scores": [], "duckDb": -6, "targetLufs": -16 });
    alm.change(json!([patch(cut, 6, json!({ "mix": mix }))]))
        .await;
    assert_eq!(render().await, None);
}

#[sqlx::test]
async fn stored_bytes_keep_their_limits() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    asset(
        &alm,
        "check-in.mp4",
        json!({ "silentOnly": true, "projectId": story.project }),
    )
    .await;
    let other = alm.project().await;
    let again = |name: &str, extra: Value| {
        let mut request = file(name.as_bytes());
        request["projectId"] = json!(other);
        for (field, value) in extra.as_object().unwrap() {
            request[field] = value.clone();
        }
        request
    };
    let loud = alm
        .post("/api/uploads", &again("check-in.mp4", json!({})))
        .await;
    assert_eq!(refusal(loud).await.0, "silent_only");
    let silent = again("check-in.mp4", json!({ "silentOnly": true }));
    let clip: Value = ok(alm.post("/api/uploads", &silent).await).await;
    // A clip that never had sound is its own silent copy.
    let copy = again(
        "check-in.mp4",
        json!({ "derivedFrom": clip["assetId"], "silentOnly": true }),
    );
    let stored: Value = ok(alm.post("/api/uploads", &copy).await).await;
    assert!(stored["sha256"].is_string());
}

/// A draft with one clip, one still and one card, 24 frames each, and everything a cut may hold.
fn full_cut(file: Uuid) -> Value {
    let sections = json!([
        { "type": "clip", "id": "a", "frames": 24, "assetId": file, "in": 0, "fit": "cover",
            "muted": false, "focus": { "x": 0.5, "y": 0.25 }, "hold": true },
        { "type": "still", "id": "b", "frames": 24, "assetId": file, "focus": { "x": 0.0, "y": 1.0 } },
        { "type": "card", "id": "c", "frames": 24, "template": "end", "text": {},
            "logoAssetId": file }
    ]);
    let mut data = cut_data(
        sections,
        json!({
            "stops": [{ "at": 48, "frames": 24 }], "duckDb": -12.0, "targetLufs": -16.0
        }),
    );
    data["signs"] = json!([{ "id": "s", "at": 0, "frames": 72, "template": "clock",
        "text": { "time": "10:00" } }]);
    data["captions"] = json!([{ "id": "k", "at": 12, "frames": 24, "text": "It’s ten p.m." }]);
    data["clip"] = json!({ "fromFrame": 24, "toFrame": 96 });
    data
}

#[sqlx::test]
async fn a_cut_holds_what_the_cutting_room_makes() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let project = Some(story.project);
    let file = asset(&alm, "clip.mp4", json!({ "rights": "cleared" })).await;
    let cut = Uuid::now_v7();
    let data = full_cut(file);
    let done = alm
        .change(json!([create("cut", cut, project, data.clone())]))
        .await;
    assert_eq!(json!(done.entities[0].data), data);

    let refused = async |field: &str, value: Value| {
        let mut bad = data.clone();
        *bad.pointer_mut(field).unwrap() = value;
        let ops = json!([create("cut", Uuid::now_v7(), project, bad)]);
        assert_eq!(
            alm.refused(ops.clone()).await.0,
            "invalid_data",
            "{field} {ops}"
        );
    };
    refused("/sections/0/focus", json!({ "x": 1.01, "y": 0 })).await;
    refused("/sections/1/focus", json!({ "x": 0, "y": -0.1 })).await;
    for list in ["/signs/0", "/captions/0", "/mix/stops/0"] {
        // One frame past the end, a start past it, and one so long that adding it up overflows.
        refused(&format!("{list}/frames"), json!(73)).await;
        refused(&format!("{list}/at"), json!(73)).await;
        refused(&format!("{list}/at"), json!(-1)).await;
        refused(&format!("{list}/frames"), json!(u32::MAX)).await;
    }
    refused("/clip", json!({ "fromFrame": 24, "toFrame": 24 })).await;
    refused("/clip", json!({ "fromFrame": 48, "toFrame": 24 })).await;
    refused("/clip/fromFrame", json!(-1)).await;
    // Making the film shorter has to bring in what would hang over its end.
    let short = json!([data["sections"][0]]);
    let ops = json!([patch(cut, 1, json!({ "sections": short }))]);
    let (code, why) = alm.refused(ops).await;
    assert_eq!(code, "invalid_data");
    assert!(why.contains("end of the film"), "{why}");
    let mix = cut_data(json!([]), json!({}))["mix"].clone();
    let trimmed = json!({ "sections": short, "signs": null, "captions": [], "mix": mix });
    alm.change(json!([patch(cut, 1, trimmed)])).await;
}

#[sqlx::test]
async fn everything_on_screen_or_in_the_ear_drops_the_old_render() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let file = asset(&alm, "clip.mp4", json!({ "rights": "cleared" })).await;
    let render = asset(&alm, "render.mp4", json!({ "origin": "render" })).await;
    let mut data = full_cut(file);
    data["renderAssetId"] = json!(render);
    let changed = |field: &str, value: Value| {
        let mut next = data.clone();
        *next.pointer_mut(field).unwrap() = value;
        let top = field.split('/').nth(1).unwrap();
        let mut only = json!({});
        only[top] = next[top].clone();
        only
    };
    for edit in [
        changed("/sections/0/focus/x", json!(0.6)),
        changed("/sections/0/hold", json!(false)),
        changed("/sections/2/logoAssetId", Value::Null),
        changed("/signs/0/text/time", json!("10:01")),
        changed("/captions/0/text", json!("It’s late.")),
        changed("/mix/stops/0/frames", json!(12)),
        json!({ "signs": null }),
        json!({ "captions": null }),
        json!({ "look": { "head": { "family": "Anton" }, "ground": "#FFF2DF" } }),
    ] {
        let cut = Uuid::now_v7();
        alm.change(json!([create(
            "cut",
            cut,
            Some(story.project),
            data.clone()
        )]))
        .await;
        alm.change(json!([patch(cut, 1, edit.clone())])).await;
        let after = alm.data(cut).await;
        assert!(after.get("renderAssetId").is_none(), "{edit}");
        // One made before the edit comes too late.
        let late = json!([patch(cut, 1, json!({ "renderAssetId": render }))]);
        crate::harness::conflicts(alm.try_change(late).await).await;
    }
}

#[sqlx::test]
async fn a_logo_or_a_font_on_a_card_counts_like_any_picture() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let project = Some(story.project);
    let render = asset(&alm, "render.mp4", json!({ "rights": "cleared" })).await;
    for field in ["logoAssetId", "fontAssetId"] {
        let file = asset(&alm, field, json!({ "rights": "blocked" })).await;
        let card = |file: Option<Uuid>| {
            let mut card =
                json!({ "type": "card", "id": "c", "frames": 24, "template": "end", "text": {} });
            if let Some(file) = file {
                card[field] = json!(file);
            }
            json!([card])
        };
        let cut = Uuid::now_v7();
        let data = cut_data(card(Some(file)), json!({}));
        alm.change(json!([create("cut", cut, project, data)])).await;
        assert_eq!(
            problems(&alm, cut).await,
            [("rights_blocked".to_owned(), file)],
            "{field}"
        );
        let gone = cut_data(card(Some(Uuid::now_v7())), json!({}));
        let ops = json!([create("cut", Uuid::now_v7(), project, gone)]);
        assert_eq!(alm.refused(ops).await.0, "bad_reference", "{field}");
        // Another one drops the render, and nobody deletes it from under an approved scene.
        alm.change(json!([patch(cut, 1, json!({ "renderAssetId": render }))]))
            .await;
        let changed = json!([patch(cut, 2, json!({ "sections": card(None) }))]);
        alm.change(changed).await;
        assert!(alm.data(cut).await.get("renderAssetId").is_none());
        let back = json!([patch(cut, 3, json!({ "sections": card(Some(file)) }))]);
        alm.change(back).await;
        let mut scene = scene_data();
        scene["source"] = json!({ "cutId": cut, "start": 0, "end": 24 });
        scene["status"] = json!("approved");
        alm.change(json!([
            create("scene", Uuid::now_v7(), project, scene),
            patch(file, 1, json!({ "rights": "cleared" }))
        ]))
        .await;
        let gone = as_agent(&alm, json!([delete(file, 2)])).await;
        assert_eq!(gone.unwrap_err(), "owner_decides", "{field}");
    }
}

#[sqlx::test]
async fn only_owner_says_the_sound_is_right() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let file = asset(&alm, "clip.mp4", json!({ "rights": "cleared" })).await;
    let cut = Uuid::now_v7();
    let mut data = full_cut(file);
    alm.change(json!([create(
        "cut",
        cut,
        Some(story.project),
        data.clone()
    )]))
    .await;
    let heard = json!({ "at": "2026-12-22T10:00:00Z", "note": "Good on the laptop" });
    let set = |rev| json!([patch(cut, rev, json!({ "soundCheck": heard }))]);
    assert_eq!(as_agent(&alm, set(1)).await.unwrap_err(), "owner_decides");
    data["soundCheck"] = heard.clone();
    let ops = json!([create(
        "cut",
        Uuid::now_v7(),
        Some(story.project),
        data.clone()
    )]);
    assert_eq!(as_agent(&alm, ops).await.unwrap_err(), "owner_decides");
    let kept = async || alm.data(cut).await.get("soundCheck").cloned();

    alm.change(set(1)).await;
    // Signs and captions make no sound.
    as_agent(&alm, json!([patch(cut, 2, json!({ "captions": null }))]))
        .await
        .unwrap();
    assert_eq!(kept().await, Some(heard.clone()));
    let words = json!({ "at": "2026-12-22T11:00:00Z" });
    let other = json!([patch(cut, 3, json!({ "soundCheck": words }))]);
    assert_eq!(as_agent(&alm, other).await.unwrap_err(), "owner_decides");

    // An agent may change the mix, and then the check is over.
    let mut mix = data["mix"].clone();
    mix["duckDb"] = json!(-6);
    let louder = json!([patch(cut, 3, json!({ "mix": mix }))]);
    as_agent(&alm, louder).await.unwrap();
    assert_eq!(kept().await, None);
    let Id(change) = sqlx::query_scalar("select id from changes order by seq desc limit 1")
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    // The director listened to the mix from before, so saying so now is a conflict.
    let body = crate::harness::conflicts(alm.try_change(set(3)).await).await;
    let mut fields = body["conflicts"].as_array().unwrap().iter();
    assert!(fields.any(|conflict| conflict["field"] == "mix"));
    alm.change(set(4)).await;
    // The agent can still take its own mix back, and that is new sound too.
    let undo = format!("/api/changes/{change}/revert");
    let new = json!({ "id": Uuid::now_v7() });
    ok::<Value>(alm.post_as("scout", &undo, &new).await).await;
    assert_eq!(kept().await, None);

    alm.change(set(6)).await;
    let sections = json!([
        data["sections"][0],
        data["sections"][1],
        data["sections"][1]
    ]);
    let edit = json!([patch(cut, 7, json!({ "sections": sections }))]);
    alm.change(edit).await;
    assert_eq!(kept().await, None);
    // Nothing here stops him from approving without one.
    alm.change(json!([patch(cut, 8, json!({ "status": "approved" }))]))
        .await;
}
