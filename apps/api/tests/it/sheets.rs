use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use crate::harness::{
    Alm, beat_data, character_data, conflicts, create, ok, patch, refusal, scene_data, shot_data,
};
use crate::mcp::Agent;
use crate::media::{file, upload};
use crate::policy::asset;
use crate::products::picture;

/// A character with these fields on top, in the studio.
async fn make(alm: &Alm, likeness: &str, extra: Value) -> Uuid {
    let id = Uuid::now_v7();
    let mut data = character_data("Bruno", likeness);
    for (field, value) in extra.as_object().unwrap() {
        data[field] = value.clone();
    }
    alm.change(json!([create("character", id, None, data)]))
        .await;
    id
}

fn place(id: &str, view: &str, extra: Value) -> Value {
    let mut place = json!({ "id": id, "place": view, "candidateIds": [] });
    for (field, value) in extra.as_object().unwrap() {
        place[field] = value.clone();
    }
    place
}

/// The code of a refused edit, from the director or from an agent.
async fn code(alm: &Alm, who: &str, id: Uuid, rev: i64, change: Value) -> String {
    let body =
        json!({ "id": Uuid::now_v7(), "label": "Test", "ops": [patch(id, rev, change.clone())] });
    let response = if who == "owner" {
        alm.post("/api/changes", &body).await
    } else {
        alm.post_as(who, "/api/changes", &body).await
    };
    let status = response.status();
    assert!(!status.is_success(), "{who} was allowed {change}");
    refusal(response).await.0
}

async fn edit(alm: &Alm, who: &str, id: Uuid, rev: i64, change: Value) -> Uuid {
    let made = Uuid::now_v7();
    let body = json!({ "id": made, "label": "Test", "ops": [patch(id, rev, change)] });
    let response = if who == "owner" {
        alm.post("/api/changes", &body).await
    } else {
        alm.post_as(who, "/api/changes", &body).await
    };
    ok::<Value>(response).await;
    made
}

#[sqlx::test]
async fn a_character_from_before_opens_unchanged_and_holds_a_whole_sheet(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let bruno = make(&alm, "fictional", json!({})).await;
    assert_eq!(alm.data(bruno).await, character_data("Bruno", "fictional"));

    let front = picture(&alm, "front", json!({})).await;
    let angry = picture(&alm, "angry", json!({})).await;
    let walk = asset(&alm, "walk.mp4", json!({})).await;
    let helmet = Uuid::now_v7();
    let prop = json!({ "name": "Helmet", "category": "prop", "description": "", "notes": "",
        "referenceAssetIds": [] });
    alm.change(json!([create("set", helmet, None, prop)])).await;
    let sheet = json!({
        "sheet": [
            place("a", "front", json!({ "assetId": front })),
            place("b", "front", json!({ "outfitId": "robe", "candidateIds": [front] })),
            place("c", "face", json!({ "feeling": "angry", "assetId": angry })),
            place("d", "face", json!({ "label": "Percy, caught lying" })),
            place("e", "face", json!({})),
            place("f", "clip", json!({ "assetId": walk })),
        ],
        "outfits": [{ "id": "robe", "name": "Bathrobe", "words": "Blue, too short." }],
        "usualOutfitId": "robe", "propIds": [helmet], "colors": [{ "name": "Skin", "hex": "#ffccaa" }],
        "heightCm": 183, "backstory": "Loud since birth.", "mood": "Hopeful", "wants": "Quiet",
        "relations": "Percy's friend", "speechStyle": "Short.", "catchphrases": ["Hey there."],
        "neverSays": ["Synergy"], "sayAs": [{ "word": "Percy", "as": "PER-see" }],
        "productionVoice": { "provider": "elevenlabs", "voiceId": "v", "model": "m",
            "params": { "stability": 0.5 }, "direction": "Dry" },
        "recipes": [{ "id": "r", "provider": "higgsfield", "model": "reel", "words": "Mustache.",
            "params": {}, "referenceAssetIds": [front], "proofAssetId": walk }],
        "proposals": [{ "id": "p", "field": "mood", "text": "Tired",
            "author": { "type": "agent", "name": "crew" } }]
    });
    alm.change(json!([patch(bruno, 1, sheet.clone())])).await;
    let now = alm.data(bruno).await;
    for (field, value) in sheet.as_object().unwrap() {
        assert_eq!(&now[field], value, "{field}");
    }
    // Nothing was bought, asked for or queued.
    let jobs = alm.sync("scope=studio").await.entities.into_iter();
    let jobs = jobs.filter(|one| one.kind.name() == "job" && one.data["type"] != "derive");
    assert_eq!(jobs.count(), 0);

    for wrong in [
        json!({ "sheet": [place("a", "front", json!({})), place("b", "front", json!({}))] }),
        json!({ "sheet": [place("a", "side", json!({ "feeling": "angry" }))] }),
        json!({ "sheet": [
            place("a", "face", json!({ "feeling": "sad" })),
            place("b", "face", json!({ "feeling": "sad" }))
        ] }),
        json!({ "sheet": [place("a", "clip", json!({ "candidateIds": [front] }))] }),
        json!({ "sheet": [place("a", "back", json!({ "candidateIds": [walk] }))] }),
        json!({ "sheet": [place("a", "ear", json!({}))] }),
        json!({ "sheet": [place("a", "pose", json!({})), place("a", "hands", json!({}))] }),
        json!({ "outfits": [{ "id": "o", "name": "", "words": "" }, { "id": "o", "name": "", "words": "" }] }),
        json!({ "heightCm": 0 }),
    ] {
        let blank = make(&alm, "fictional", json!({})).await;
        assert_eq!(code(&alm, "owner", blank, 1, wrong).await, "invalid_data");
    }
}

#[sqlx::test]
async fn pictures_come_from_the_studio_or_the_same_film(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let theirs = picture(&alm, "plan", json!({ "workspace": "private" })).await;
    let film = alm.project().await;
    let in_film = picture(&alm, "still", json!({ "projectId": film })).await;
    let recipe = |used: Value, proof: Value| {
        json!({ "recipes": [{ "id": "r", "provider": "p", "model": "m", "words": "", "params": {},
            "referenceAssetIds": used, "proofAssetId": proof }] })
    };
    let shared = make(&alm, "fictional", json!({})).await;
    for change in [
        json!({ "sheet": [place("a", "front", json!({ "assetId": in_film }))] }),
        json!({ "sheet": [place("a", "front", json!({ "candidateIds": [in_film] }))] }),
        recipe(json!([in_film]), Value::Null),
        recipe(json!([]), json!(in_film)),
    ] {
        assert_eq!(
            code(&alm, "owner", shared, 1, change).await,
            "bad_reference"
        );
    }
    let mut data = character_data("Engineer", "consented");
    data["sheet"] = json!([place("a", "front", json!({ "assetId": theirs }))]);
    alm.change(json!([create("character", Uuid::now_v7(), None, data)]))
        .await;
}

#[sqlx::test]
async fn an_approved_picture_is_only_ever_replaced(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let (old, new) = (
        picture(&alm, "old", json!({})).await,
        picture(&alm, "new", json!({})).await,
    );
    let front = |extra: Value| json!({ "sheet": [place("a", "front", extra)] });
    let bruno = make(&alm, "fictional", front(json!({ "assetId": old }))).await;
    for lost in [
        front(json!({ "assetId": new })),
        front(json!({})),
        json!({ "sheet": [] }),
        json!({ "sheet": null }),
    ] {
        assert_eq!(code(&alm, "owner", bruno, 1, lost).await, "fixed");
    }
    let kept = front(json!({ "assetId": new, "candidateIds": [old] }));
    let replaced = edit(&alm, "owner", bruno, 1, kept).await;
    ok::<Value>(alm.revert(replaced).await).await;
    assert_eq!(alm.data(bruno).await["sheet"][0]["assetId"], json!(old));
    // It may move to another place, or back to the pile.
    let moved = json!({ "sheet": [place("b", "side", json!({ "assetId": old }))] });
    edit(&alm, "owner", bruno, 3, moved).await;
    let pile = json!({ "sheet": [], "referenceAssetIds": [old] });
    edit(&alm, "owner", bruno, 4, pile).await;
}

#[sqlx::test]
async fn a_photo_of_a_person_stays_a_reference(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let film = alm.project().await;
    let photo = picture(&alm, "photo", json!({ "projectId": film })).await;
    alm.change(json!([patch(photo, 1, json!({ "photoOfPerson": true }))]))
        .await;
    // The same file in the studio is the same photo.
    let shared = picture(&alm, "photo", json!({})).await;
    assert_ne!(shared, photo);
    assert_eq!(alm.data(shared).await["photoOfPerson"], true);

    let pile = json!({ "referenceAssetIds": [shared] });
    let bruno = make(&alm, "consented", pile).await;
    let front = |extra: Value| json!({ "sheet": [place("a", "front", extra)] });
    let chosen = front(json!({ "assetId": shared }));
    assert_eq!(
        code(&alm, "owner", bruno, 1, chosen).await,
        "photo_of_person"
    );
    let recipe = json!({ "recipes": [{ "id": "r", "provider": "p", "model": "m", "words": "",
        "params": {}, "referenceAssetIds": [shared] }] });
    assert_eq!(
        code(&alm, "owner", bruno, 1, recipe).await,
        "photo_of_person"
    );
    edit(
        &alm,
        "owner",
        bruno,
        1,
        front(json!({ "candidateIds": [shared] })),
    )
    .await;
    // One that was approved before it was marked stays, and doesn't open the door for another.
    let drawn = picture(&alm, "drawn", json!({})).await;
    let used = json!([{ "id": "r", "provider": "p", "model": "m", "words": "", "params": {},
        "referenceAssetIds": [drawn] }]);
    let robe = |extra: Value| place("a", "front", extra);
    let chosen = json!({ "sheet": [robe(json!({ "assetId": drawn }))], "recipes": used });
    let percy = make(&alm, "fictional", chosen).await;
    edit(&alm, "owner", drawn, 1, json!({ "photoOfPerson": true })).await;
    let helmet = place(
        "b",
        "front",
        json!({ "assetId": drawn, "outfitId": "helmet" }),
    );
    let twice = json!({ "sheet": [robe(json!({ "assetId": drawn })), helmet] });
    assert_eq!(
        code(&alm, "owner", percy, 1, twice).await,
        "photo_of_person"
    );
    let mut second = used[0].clone();
    second["id"] = json!("s");
    let twice = json!({ "recipes": [used[0], second] });
    assert_eq!(
        code(&alm, "owner", percy, 1, twice).await,
        "photo_of_person"
    );
    let named = json!({ "sheet": [robe(json!({ "assetId": drawn, "label": "Front" }))] });
    edit(&alm, "owner", percy, 1, named).await;

    // An agent may mark one, and only the director says it isn't one after all.
    let other = picture(&alm, "other", json!({})).await;
    edit(&alm, "crew", other, 1, json!({ "photoOfPerson": true })).await;
    let not = json!({ "photoOfPerson": null });
    assert_eq!(
        code(&alm, "crew", other, 2, not.clone()).await,
        "owner_decides"
    );
    edit(&alm, "owner", other, 2, not).await;
}

#[sqlx::test]
async fn every_copy_of_a_photo_is_that_photo(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let film = alm.project().await;
    let in_film = picture(&alm, "photo", json!({ "projectId": film })).await;
    let shared = picture(&alm, "photo", json!({})).await;
    let elsewhere = alm.project().await;
    // A copy in a film is only made while there is none in the studio, so this one came first.
    let gone = json!([{ "op": "delete", "id": shared, "baseRev": 1 }]);
    let deleted = json!({ "id": Uuid::now_v7(), "label": "Delete", "ops": gone });
    ok::<Value>(alm.post("/api/changes", &deleted).await).await;
    let other = picture(&alm, "photo", json!({ "projectId": elsewhere })).await;
    let is_photo = async |id: Uuid| alm.data(id).await.get("photoOfPerson") == Some(&json!(true));

    edit(&alm, "crew", in_film, 1, json!({ "photoOfPerson": true })).await;
    assert!(is_photo(other).await && !is_photo(shared).await);
    // One that comes back is the same photo too.
    let id: Uuid = serde_json::from_value(deleted["id"].clone()).unwrap();
    ok::<Value>(alm.revert(id).await).await;
    assert!(is_photo(shared).await);
    let front = json!({ "sheet": [place("a", "front", json!({ "assetId": shared }))] });
    let bruno = make(&alm, "consented", json!({})).await;
    assert_eq!(
        code(&alm, "owner", bruno, 1, front).await,
        "photo_of_person"
    );

    // He was wrong about it, or took the mark back, and that is about every copy as well.
    edit(&alm, "owner", shared, 3, json!({ "photoOfPerson": null })).await;
    assert!(!is_photo(in_film).await && !is_photo(other).await && !is_photo(shared).await);
    let again = edit(&alm, "owner", other, 3, json!({ "photoOfPerson": true })).await;
    assert!(is_photo(in_film).await && is_photo(shared).await);
    ok::<Value>(alm.revert(again).await).await;
    assert!(!is_photo(in_film).await && !is_photo(other).await && !is_photo(shared).await);
}

#[sqlx::test]
async fn copies_agree_whatever_else_is_in_the_change(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let mut copies = Vec::new();
    for _ in 0..3 {
        let film = alm.project().await;
        copies.push(picture(&alm, "photo", json!({ "projectId": film })).await);
    }
    let [a, b, c] = copies.try_into().unwrap();
    let is_photo = async |id: Uuid| alm.data(id).await.get("photoOfPerson") == Some(&json!(true));
    // One is marked, and another is renamed in the same step.
    alm.change(json!([
        patch(a, 1, json!({ "photoOfPerson": true })),
        patch(b, 1, json!({ "name": "Bruno" })),
    ]))
    .await;
    assert!(is_photo(a).await && is_photo(b).await && is_photo(c).await);

    // One is deleted, the mark comes off, and then the deleted one comes back.
    let id = Uuid::now_v7();
    let gone = json!({ "id": id, "label": "Delete", "ops": [
        { "op": "delete", "id": c, "baseRev": 2 }
    ]});
    ok::<Value>(alm.post("/api/changes", &gone).await).await;
    edit(&alm, "owner", a, 2, json!({ "photoOfPerson": null })).await;
    ok::<Value>(alm.revert(id).await).await;
    assert!(!is_photo(a).await && !is_photo(b).await && !is_photo(c).await);

    // A copy that was deleted while it was marked says nothing about a new one.
    edit(&alm, "owner", a, 3, json!({ "photoOfPerson": true })).await;
    let gone = json!([{ "op": "delete", "id": c, "baseRev": 5 }]);
    alm.change(gone).await;
    edit(&alm, "owner", a, 4, json!({ "photoOfPerson": null })).await;
    let film = alm.project().await;
    let new = picture(&alm, "photo", json!({ "projectId": film })).await;
    assert!(!is_photo(new).await);
    // One is marked and another deleted in the same step.
    alm.change(json!([
        patch(a, 5, json!({ "photoOfPerson": true })),
        { "op": "delete", "id": new, "baseRev": 1 }
    ]))
    .await;
    assert!(is_photo(b).await && !is_photo(new).await);
}

#[sqlx::test]
async fn an_agent_only_suggests(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let (front, drawn, more) = (
        picture(&alm, "front", json!({})).await,
        picture(&alm, "drawn", json!({})).await,
        picture(&alm, "more", json!({})).await,
    );
    let mine = place(
        "a",
        "front",
        json!({ "assetId": front, "candidateIds": [drawn] }),
    );
    let bruno = make(
        &alm,
        "fictional",
        json!({ "sheet": [mine], "mood": "Hopeful",
            "outfits": [{ "id": "o", "name": "Robe", "words": "" }] }),
    )
    .await;
    let voice = |engine: &str| json!({ "voice": { "engine": engine, "voiceId": "v", "speed": 1 } });
    for change in [
        json!({ "sheet": [place("a", "front", json!({ "assetId": drawn, "candidateIds": [front, drawn] }))] }),
        json!({ "sheet": [place("a", "front", json!({ "candidateIds": [front, drawn] }))] }),
        json!({ "sheet": [place("a", "front", json!({ "assetId": front }))] }),
        json!({ "sheet": [place("a", "side", json!({ "assetId": front, "candidateIds": [drawn] }))] }),
        json!({ "sheet": [mine, place("b", "side", json!({ "assetId": more }))] }),
        json!({ "outfits": [] }),
        json!({ "usualOutfitId": "o" }),
        json!({ "colors": [{ "name": "Skin", "hex": "#fff" }] }),
        json!({ "heightCm": 180 }),
        json!({ "propIds": [] }),
        json!({ "backstory": "Mine" }),
        json!({ "mood": null }),
        json!({ "wants": "Mine" }),
        json!({ "relations": "Mine" }),
        json!({ "speechStyle": "Mine" }),
        json!({ "catchphrases": ["Mine"] }),
        json!({ "neverSays": ["Mine"] }),
        json!({ "sayAs": [{ "word": "a", "as": "b" }] }),
        json!({ "productionVoice": { "provider": "elevenlabs", "voiceId": "v", "model": "m",
            "params": {}, "direction": "" } }),
        voice("elevenlabs"),
        json!({ "recipes": [{ "id": "r", "provider": "p", "model": "m", "words": "",
            "params": {}, "referenceAssetIds": [] }] }),
        json!({ "likeness": "consented" }),
    ] {
        assert_eq!(code(&alm, "crew", bruno, 1, change).await, "owner_decides");
    }
    // A second place under the same id is no way around it.
    let twice = json!({ "sheet": [mine, place("a", "side", json!({ "assetId": more }))] });
    assert_eq!(code(&alm, "crew", bruno, 1, twice).await, "invalid_data");
    let mut new = character_data("Mine", "fictional");
    new["mood"] = json!("Mine");
    let body = json!({ "id": Uuid::now_v7(), "label": "New", "ops": [
        create("character", Uuid::now_v7(), None, new)
    ]});
    let refused = alm.post_as("crew", "/api/changes", &body).await;
    assert_eq!(refusal(refused).await.0, "owner_decides");

    let suggested = json!({
        "sheet": [
            place("a", "front", json!({ "assetId": front, "candidateIds": [drawn, more] })),
            place("b", "side", json!({ "candidateIds": [more] })),
        ],
        "proposals": [{ "id": "p", "field": "mood", "text": "Tired",
            "author": { "type": "agent", "name": "crew" } }]
    });
    edit(&alm, "crew", bruno, 1, suggested).await;
    edit(&alm, "crew", bruno, 2, voice("scratch")).await;
    // A paid voice that he picked stays, also where the first ones were put.
    edit(&alm, "owner", bruno, 3, voice("elevenlabs")).await;
    for change in [voice("scratch"), json!({ "voice": null })] {
        assert_eq!(code(&alm, "crew", bruno, 4, change).await, "owner_decides");
    }
    // An approved picture isn't an agent's to throw away, and neither is who it shows.
    for (gone, rev) in [(front, 1), (bruno, 4)] {
        let gone = json!({ "id": Uuid::now_v7(), "label": "Tidy", "ops": [
            { "op": "delete", "id": gone, "baseRev": rev }
        ]});
        let refused = alm.post_as("crew", "/api/changes", &gone).await;
        assert_eq!(refusal(refused).await.0, "owner_decides");
    }
}

#[sqlx::test]
async fn he_takes_a_suggestion_over_and_back_whatever_came_since(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let suggestion = |id: &str, text: &str| {
        json!({ "id": id, "field": "mood", "text": text,
            "author": { "type": "agent", "name": "crew" } })
    };
    let (tired, proud) = (suggestion("p1", "Tired"), suggestion("p2", "Proud"));
    let (front, drawn) = (
        picture(&alm, "front", json!({})).await,
        picture(&alm, "drawn", json!({})).await,
    );
    let empty = place("a", "front", json!({ "candidateIds": [front] }));
    let bruno = make(
        &alm,
        "fictional",
        json!({ "mood": "Hopeful", "proposals": [tired], "sheet": [empty] }),
    )
    .await;
    let accepted = json!({ "mood": "Tired", "proposals": [],
        "sheet": [place("a", "front", json!({ "assetId": front }))] });
    let accepted = edit(&alm, "owner", bruno, 1, accepted).await;
    // More arrives before he changes his mind.
    let came = json!({ "proposals": [proud],
        "sheet": [place("a", "front", json!({ "assetId": front, "candidateIds": [drawn] }))] });
    edit(&alm, "crew", bruno, 2, came).await;
    let undone: Value = ok(alm.revert(accepted).await).await;
    let now = alm.data(bruno).await;
    assert_eq!(now["mood"], "Hopeful");
    let mut left: Vec<&str> = now["proposals"]
        .as_array()
        .unwrap()
        .iter()
        .map(|one| one["id"].as_str().unwrap())
        .collect();
    left.sort_unstable();
    assert_eq!(left, ["p1", "p2"]);
    let place = &now["sheet"][0];
    assert!(place.get("assetId").is_none(), "{place}");
    let mut candidates: Vec<String> = place["candidateIds"]
        .as_array()
        .unwrap()
        .iter()
        .map(Value::to_string)
        .collect();
    candidates.sort();
    let mut both = vec![json!(front).to_string(), json!(drawn).to_string()];
    both.sort();
    assert_eq!(candidates, both);
    assert!(undone["seq"].is_number());

    // What somebody wrote over isn't taken back in silence.
    let mine = edit(&alm, "owner", bruno, 4, json!({ "mood": "Mine" })).await;
    edit(&alm, "owner", bruno, 5, json!({ "mood": "Newer" })).await;
    conflicts(alm.revert(mine).await).await;
}

#[sqlx::test]
async fn a_scene_keeps_only_outfits_its_characters_have(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let robe = json!({ "outfits": [{ "id": "robe", "name": "Bathrobe", "words": "" }] });
    let bruno = make(&alm, "fictional", robe.clone()).await;
    let elsewhere = alm.project().await;
    let mut data = character_data("Percy", "fictional");
    data["outfits"] = robe["outfits"].clone();
    let percy = Uuid::now_v7();
    alm.change(json!([create("character", percy, Some(elsewhere), data)]))
        .await;
    let worn = json!({ bruno.to_string(): "robe" });
    let mut asked = json!({ bruno.to_string(): "robe", percy.to_string(): "robe" });
    for nobody in [Uuid::now_v7(), story.beat] {
        asked[nobody.to_string()] = json!("robe");
    }
    edit(&alm, "crew", story.scene, 1, json!({ "outfits": asked })).await;
    assert_eq!(alm.data(story.scene).await["outfits"], worn);
    // One that goes later stays named here, and doesn't stop him from writing.
    edit(&alm, "owner", bruno, 1, json!({ "outfits": [] })).await;
    edit(&alm, "owner", story.scene, 2, json!({ "title": "Morning" })).await;
    assert_eq!(alm.data(story.scene).await["outfits"], worn);

    // A copy of the scene, and a scene that this one is joined to, do without it.
    let (copy, other) = (Uuid::now_v7(), Uuid::now_v7());
    let mut data = alm.data(story.scene).await;
    data["order"] = json!("a5");
    alm.change(json!([
        create("scene", copy, Some(story.project), data),
        create("scene", other, Some(story.project), scene_data()),
    ]))
    .await;
    edit(&alm, "owner", other, 1, json!({ "outfits": worn })).await;
    for scene in [copy, other] {
        assert!(alm.data(scene).await.get("outfits").is_none());
    }
    // The same when the character is gone altogether.
    alm.change(json!([{ "op": "delete", "id": bruno, "baseRev": 2 }]))
        .await;
    edit(&alm, "owner", other, 2, json!({ "outfits": worn })).await;
    assert!(alm.data(other).await.get("outfits").is_none());

    edit(
        &alm,
        "owner",
        story.scene,
        3,
        json!({ "status": "approved" }),
    )
    .await;
    let locked = code(&alm, "owner", story.scene, 4, json!({ "outfits": null })).await;
    assert_eq!(locked, "locked");
}

#[sqlx::test]
async fn one_change_and_two_give_the_same_answer_about_a_photo(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let film = alm.project().await;
    let in_film = picture(&alm, "photo", json!({ "projectId": film })).await;
    let shared = picture(&alm, "photo", json!({})).await;
    let bruno = make(&alm, "fictional", json!({})).await;
    let choose = |mark: Value, rev: i64| {
        json!([
            patch(in_film, rev, json!({ "photoOfPerson": mark })),
            patch(
                bruno,
                1,
                json!({ "sheet": [place("a", "front", json!({ "assetId": shared }))] })
            ),
        ])
    };
    assert_eq!(
        alm.refused(choose(json!(true), 1)).await.0,
        "photo_of_person"
    );
    assert!(alm.data(shared).await.get("photoOfPerson").is_none());
    edit(&alm, "owner", in_film, 1, json!({ "photoOfPerson": true })).await;
    alm.change(choose(Value::Null, 2)).await;
    assert!(alm.data(shared).await.get("photoOfPerson").is_none());
}

#[sqlx::test]
async fn nobody_changes_clothes_when_a_scene_is_cut_or_joined(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let robe = json!({ "outfits": [{ "id": "robe", "name": "Bathrobe", "words": "" }] });
    let bruno = make(&alm, "fictional", robe).await;
    let second = Uuid::now_v7();
    let mut line = beat_data(story.scene, "And then?");
    line["order"] = json!("a1");
    alm.change(json!([create("beat", second, Some(story.project), line)]))
        .await;
    let worn = json!({ bruno.to_string(): "robe" });
    edit(&alm, "owner", story.scene, 1, json!({ "outfits": worn })).await;
    let agent = Agent::connect(&alm, "writer").await;
    let script = async |edits: Value| {
        let args = json!({ "projectId": story.project, "label": "Cut", "edits": edits });
        agent.ok("edit_script", args).await;
        let query = format!("scope=project&project={}", story.project);
        let scenes = alm.sync(&query).await.entities.into_iter();
        let scenes = scenes.filter(|one| one.kind.name() == "scene");
        scenes.collect::<Vec<_>>()
    };
    let cut = script(
        json!([{ "do": "splitScene", "sceneId": story.scene, "title": "Later",
        "beats": [{ "id": second, "rev": 1 }] }]),
    )
    .await;
    assert_eq!(cut.len(), 2);
    assert!(cut.iter().all(|scene| scene.data["outfits"] == worn));
    let later = cut.iter().find(|scene| scene.id != story.scene).unwrap();
    edit(&alm, "owner", story.scene, 2, json!({ "outfits": null })).await;
    let joined = script(
        json!([{ "do": "mergeScene", "sceneId": later.id, "rev": later.rev,
        "intoSceneId": story.scene, "intoRev": 3 }]),
    )
    .await;
    assert_eq!((joined.len(), &joined[0].data["outfits"]), (1, &worn));
}

#[sqlx::test]
async fn every_picture_on_the_sheet_leads_back_to_its_person(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let quote = async |used: &[Uuid]| {
        let recipe = json!({ "provider": "fake", "model": "m", "prompt": "", "params": {},
            "referenceAssetIds": used });
        let body = json!({ "id": Uuid::now_v7(), "projectId": story.project,
            "items": [{ "shotId": shot, "recipe": recipe }] });
        alm.post("/api/quotes", &body).await
    };
    let mut files = Vec::new();
    for name in ["approved", "candidate", "used", "proof"] {
        files.push(picture(&alm, name, json!({ "rights": "cleared" })).await);
    }
    ok::<Value>(quote(&files).await).await;
    let sheet = json!({
        "sheet": [place("a", "front", json!({ "assetId": files[0], "candidateIds": [files[1]] }))],
        "recipes": [{ "id": "r", "provider": "p", "model": "m", "words": "", "params": {},
            "referenceAssetIds": [files[2]], "proofAssetId": files[3] }]
    });
    make(&alm, "blocked", sheet).await;
    for picture in &files {
        let refused = quote(&[*picture]).await;
        assert_eq!(refusal(refused).await.0, "likeness_blocked");
        // And so does a new one that was made from it.
        let name = format!("drawn from {picture}");
        let mut request = file(name.as_bytes());
        request["madeFrom"] = json!([picture]);
        request["rights"] = json!("cleared");
        let drawn = upload(&alm, &request, name.as_bytes()).await;
        let drawn: Uuid = serde_json::from_value(drawn["assetId"].clone()).unwrap();
        assert_eq!(refusal(quote(&[drawn]).await).await.0, "likeness_blocked");
    }

    // Somebody in a shot brings the pictures that were chosen, and not every try.
    let (chosen, tried) = (
        picture(&alm, "chosen", json!({ "rights": "cleared" })).await,
        picture(&alm, "tried", json!({ "rights": "blocked" })).await,
    );
    let front = place(
        "a",
        "front",
        json!({ "assetId": chosen, "candidateIds": [tried] }),
    );
    let percy = make(&alm, "fictional", json!({ "sheet": [front] })).await;
    let mut data = shot_data(story);
    data["characterIds"] = json!([percy]);
    let with_percy = Uuid::now_v7();
    alm.change(json!([create(
        "shot",
        with_percy,
        Some(story.project),
        data
    )]))
    .await;
    let recipe = json!({ "provider": "fake", "model": "m", "prompt": "", "params": {},
        "referenceAssetIds": [] });
    let body = json!({ "id": Uuid::now_v7(), "projectId": story.project,
        "items": [{ "shotId": with_percy, "recipe": recipe }] });
    let mut again = body.clone();
    again["id"] = json!(Uuid::now_v7());
    ok::<Value>(alm.post("/api/quotes", &body).await).await;
    alm.change(json!([patch(chosen, 1, json!({ "rights": "blocked" }))]))
        .await;
    let refused = alm.post("/api/quotes", &again).await;
    assert_eq!(refusal(refused).await.0, "rights_blocked");
}
