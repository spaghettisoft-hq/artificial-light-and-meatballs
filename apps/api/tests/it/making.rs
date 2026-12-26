//! Workspaces, campaigns, and jobs that make a character.

use alm_protocol::Entities;
use reqwest::{Method, Response};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::drawing::picture;
use crate::harness::{Alm, character_data, create, delete, ok, patch, refusal};
use crate::provider::claim;

fn kit() -> Value {
    json!({
        "name": "Whistle-Stop", "version": 1, "logoAssetIds": [], "colors": [], "fonts": [],
        "voice": "", "claims": [], "bannedWords": [], "endCards": [], "sonicAssetIds": []
    })
}

fn front(asset: Option<Uuid>, tried: &[Uuid]) -> Value {
    let mut place = json!({ "id": "front", "place": "front", "candidateIds": tried });
    if let Some(asset) = asset {
        place["assetId"] = json!(asset);
    }
    place
}

async fn start(alm: &Alm, r#type: &str, project: Option<Uuid>, input: Value) -> Response {
    let job = json!({ "id": Uuid::now_v7(), "type": r#type, "projectId": project, "input": input });
    alm.post_as("ALM", "/api/jobs", &job).await
}

/// The worker writes with the lease of its job.
async fn write(alm: &Alm, lease: &Value, id: Uuid, data: Value) -> Response {
    let rev = alm.sync("scope=studio").await;
    let rev = rev.entities.iter().find(|one| one.id == id).unwrap().rev;
    let ops = json!([patch(id, rev, data)]);
    let change = json!({ "id": Uuid::now_v7(), "label": "Made", "ops": ops });
    let request = alm.request(Method::POST, "/api/changes");
    let request = request.header("X-ALM-Agent", "ALM").json(&change);
    let request = request.header("X-ALM-Lease", lease.as_str().unwrap_or_default());
    request.send().await.unwrap()
}

#[sqlx::test]
async fn a_campaign_is_in_a_workspace_and_a_film_is_in_a_campaign() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let (workspace, regulars) = (Uuid::now_v7(), Uuid::now_v7());
    let data = json!({ "name": "Regulars", "productId": workspace, "tone": { "rating": "R" } });
    let campaign = |project| create("campaign", regulars, project, data.clone());
    let refused = alm.refused(json!([campaign(None)])).await;
    assert_eq!(refused.0, "bad_reference", "a workspace has to be there");
    alm.change(json!([create("brand", workspace, None, kit())]))
        .await;
    assert_eq!(
        alm.refused(json!([campaign(Some(project))])).await.0,
        "invalid_data"
    );
    let film = patch(
        project,
        1,
        json!({ "brandId": workspace, "campaignId": regulars }),
    );
    alm.change(json!([campaign(None), film])).await;
    let studio = alm.sync("scope=studio").await;
    assert!(studio.entities.iter().any(|one| one.id == regulars));
    let bad = json!([patch(regulars, 1, json!({ "tone": { "rating": "X" } }))]);
    assert_eq!(alm.refused(bad).await.0, "invalid_data");
    // Pictures of the look leave with every drawing, so an agent adds none.
    let nose = picture(&alm, "upload").await;
    let ops = json!([patch(
        regulars,
        1,
        json!({ "lookAssetIds": [nose], "humor": "Dry." })
    )]);
    let change = json!({ "id": Uuid::now_v7(), "label": "Kit", "ops": ops });
    let agents = alm.post_as("scout", "/api/changes", &change).await;
    assert_eq!(refusal(agents).await.0, "owner_decides");
    alm.change(ops).await;

    for r#type in ["kit", "proof"] {
        let input = json!({ "productId": workspace, "campaignId": regulars });
        ok::<Entities>(start(&alm, r#type, None, input.clone()).await).await;
        let again = refusal(start(&alm, r#type, None, input).await).await;
        assert_eq!(again.0, "already_running");
        let whole = json!({ "productId": workspace });
        ok::<Entities>(start(&alm, r#type, None, whole).await).await;
        let long = json!({ "productId": workspace, "brief": "a".repeat(24_001) });
        let refused = refusal(start(&alm, r#type, None, long).await).await;
        assert_eq!(refused.0, "invalid_data");
        let wrong = json!({ "productId": workspace, "campaignId": workspace });
        assert_eq!(
            refusal(start(&alm, r#type, None, wrong).await).await.0,
            "bad_reference"
        );
    }
    // A brief is for a draft of the kit, however short it is.
    let short = json!({ "productId": workspace, "brief": "short brief" });
    let refused = refusal(start(&alm, "proof", None, short).await).await;
    assert_eq!(refused.0, "invalid_data");
}

#[sqlx::test]
async fn somebody_new_is_drawn_and_then_made() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let (workspace, who) = (Uuid::now_v7(), Uuid::now_v7());
    let mut file = Vec::new();
    for _ in 0..5 {
        file.push(picture(&alm, "generated").await);
    }
    let [nose, drawn, back, other, icon] = file.try_into().unwrap();
    let mut kit = kit();
    kit["lookAssetIds"] = json!([nose]);
    kit["iconAssetId"] = json!(icon);
    alm.change(json!([
        create("brand", workspace, None, kit),
        patch(project, 1, json!({ "brandId": workspace })),
    ]))
    .await;
    // The engine makes them, and nobody but the director says yes.
    let mut data = character_data("Dale", "fictional");
    data["stage"] = json!("mockup");
    data["role"] = json!("main");
    // The draft is the engine's own, words and all.
    data["wants"] = json!("A radio.");
    let ops = json!([create("character", who, None, data)]);
    let change = json!({ "id": Uuid::now_v7(), "label": "New", "ops": ops });
    ok::<Entities>(alm.post_as("ALM", "/api/changes", &change).await).await;
    let nobody = json!({ "characterId": Uuid::now_v7() });
    assert_eq!(
        refusal(start(&alm, "mockup", Some(project), nobody).await)
            .await
            .0,
        "bad_reference"
    );
    let input = json!({ "characterId": who, "count": 3, "note": { "sentences": [], "marks": [] } });
    let made: Entities = ok(start(&alm, "mockup", Some(project), input).await).await;
    assert_eq!(
        made.entities[0].data["input"]["settings"]["editor"],
        "anthropic"
    );
    let job = claim(&alm, "mini", &["mockup"]).await.unwrap();
    let mockup = json!({ "assetId": drawn, "description": "Tall", "wardrobe": "Robe" });
    ok::<Entities>(write(&alm, &json!(""), who, json!({ "mockups": [mockup] })).await).await;
    ok::<Entities>(write(&alm, &json!(""), who, json!({ "wants": "A phone." })).await).await;
    for more in [
        json!({ "mockups": [] }),
        json!({ "stage": "approved" }),
        json!({ "stage": null }),
    ] {
        assert_eq!(
            refusal(write(&alm, &json!(""), who, more).await).await.0,
            "owner_decides"
        );
    }
    let pictures = async |job: &Value, ids: Value| -> Value {
        let path = format!(
            "/api/worker/jobs/{}/pictures",
            job["job"]["id"].as_str().unwrap()
        );
        let ask = json!({ "lease": job["lease"], "assetIds": ids });
        ok::<Value>(alm.post(&path, &ask).await).await["assetIds"].clone()
    };
    let mine = pictures(&job, json!([drawn, nose, other, icon])).await;
    assert_eq!(mine, json!([drawn, nose]));

    // Nothing is made of somebody he hasn't said yes to.
    let input = json!({ "characterId": who });
    let early = start(&alm, "develop", Some(project), input.clone()).await;
    assert_eq!(refusal(early).await.0, "no_front");
    let look = json!({ "id": "drawn", "name": "Drawn", "sheet": [] });
    let yes = json!({ "stage": "approved", "sheet": [front(Some(drawn), &[])], "mood": "Tired",
        "looks": [look] });
    let rev = alm.sync("scope=studio").await;
    let rev = rev.entities.iter().find(|one| one.id == who).unwrap().rev;
    alm.change(json!([patch(who, rev, yes)])).await;
    // Nobody takes his yes back to write it all again.
    for more in [json!({ "stage": "mockup" }), json!({ "wants": "Fame." })] {
        assert_eq!(
            refusal(write(&alm, &json!(""), who, more).await).await.0,
            "owner_decides"
        );
    }
    ok::<Entities>(start(&alm, "develop", Some(project), input).await).await;
    // The front of another look comes from the first.
    let other_look = json!({ "characterId": who, "lookId": "drawn" });
    ok::<Entities>(start(&alm, "develop", Some(project), other_look).await).await;
    // One place again, in his words.
    let only = |count| {
        json!({ "characterId": who, "only": { "place": "face", "feeling": "surprised", "count": count,
            "change": "Surprised and not scared." } })
    };
    let many = start(&alm, "develop", Some(project), only(4)).await;
    assert_eq!(refusal(many).await.0, "invalid_data");
    ok::<Entities>(start(&alm, "develop", Some(project), only(3)).await).await;
    let job = claim(&alm, "mini", &["develop"]).await.unwrap();
    let place = json!({ "id": "back", "place": "back", "candidateIds": [back] });
    let fills = json!({
        "backstory": "He sold radios.", "mannerisms": "Blinks.", "heightCm": 190,
        "catchphrases": ["Over."], "sheet": [front(Some(drawn), &[other]), place],
        "voice": { "engine": "scratch", "voiceId": "v", "speed": 1.0 },
        "recipes": [{ "id": "r", "provider": "codex", "model": "m", "words": "Felt.", "params": {},
            "referenceAssetIds": [drawn] }]
    });
    let agents = write(&alm, &json!(""), who, fills.clone()).await;
    assert_eq!(
        refusal(agents).await.0,
        "owner_decides",
        "only with the lease"
    );
    ok::<Entities>(write(&alm, &job["lease"], who, fills).await).await;
    let in_look = json!({ "looks": [{ "id": "drawn", "name": "Drawn",
        "colors": [{ "name": "Ink", "hex": "#000" }],
        "sheet": [{ "id": "front2", "place": "front", "candidateIds": [other] }] }] });
    ok::<Entities>(write(&alm, &job["lease"], who, in_look).await).await;
    let chosen = json!({ "id": "back", "place": "back", "assetId": back, "candidateIds": [back] });
    for more in [
        json!({ "mood": "Happy" }),
        json!({ "backstory": "Another one." }),
        json!({ "recipes": [] }),
        json!({ "sheet": [front(Some(drawn), &[other]), chosen] }),
        json!({ "looks": [] }),
        json!({ "likeness": "consented" }),
        json!({ "productionVoice": { "provider": "elevenlabs", "voiceId": "v", "model": "m",
            "params": {}, "direction": "" } }),
    ] {
        let refused = refusal(write(&alm, &job["lease"], who, more.clone()).await).await;
        assert_eq!(refused.0, "owner_decides", "{more}");
    }
    // The lease is for this one, and for as long as the job runs.
    let path = format!("/api/worker/jobs/{}", job["job"]["id"].as_str().unwrap());
    let done =
        json!({ "lease": job["lease"], "status": "succeeded", "result": { "assetIds": [] } });
    ok::<Value>(alm.post(&path, &done).await).await;
    let late = write(&alm, &job["lease"], who, json!({ "relations": "None." })).await;
    assert_eq!(refusal(late).await.0, "owner_decides");

    let rev = alm.sync("scope=studio").await;
    let rev = rev.entities.iter().find(|one| one.id == who).unwrap().rev;
    alm.change(json!([patch(who, rev, json!({ "likeness": "blocked" }))]))
        .await;
    for r#type in ["mockup", "develop"] {
        let job = json!({ "id": Uuid::now_v7(), "type": r#type, "projectId": project, "input": { "characterId": who } });
        let refused = refusal(alm.post("/api/jobs", &job).await).await;
        assert_eq!(refused.0, "likeness_blocked");
    }
}

#[sqlx::test]
async fn the_engine_casts_a_film_and_lets_go_of_a_sketch() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let (sketch, friend) = (Uuid::now_v7(), Uuid::now_v7());
    let mut data = character_data("Dale", "parodyPending");
    data["stage"] = json!("mockup");
    alm.change(json!([
        create("character", sketch, None, data),
        create(
            "character",
            friend,
            None,
            character_data("Gail", "parodyPending")
        ),
    ]))
    .await;
    let send = async |ops: Value| {
        let change = json!({ "id": Uuid::now_v7(), "label": "Cast", "ops": ops });
        alm.post_as("ALM", "/api/changes", &change).await
    };
    let casting = json!([{ "role": "the host", "characterId": friend }]);
    let cast = json!([patch(project, 1, json!({ "casting": casting }))]);
    ok::<Entities>(send(cast).await).await;
    ok::<Entities>(send(json!([delete(sketch, 1)])).await).await;
    assert_eq!(
        refusal(send(json!([delete(friend, 1)])).await).await.0,
        "owner_decides"
    );
}

#[sqlx::test]
async fn no_picture_of_somebody_blocked_slips_out() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let mut file = Vec::new();
    for _ in 0..5 {
        file.push(picture(&alm, "generated").await);
    }
    let [mockup, front, tried, used, proof] = file.clone().try_into().unwrap();
    let mut data = character_data("The Mayor", "blocked");
    data["mockups"] = json!([{ "assetId": mockup, "description": "", "wardrobe": "" }]);
    data["looks"] = json!([{ "id": "drawn", "name": "Drawn",
        "sheet": [{ "id": "f", "place": "front", "assetId": front, "candidateIds": [tried] }],
        "recipes": [{ "id": "r", "provider": "p", "model": "m", "words": "", "params": {},
            "referenceAssetIds": [used], "proofAssetId": proof }] }]);
    alm.change(json!([create("character", Uuid::now_v7(), None, data)]))
        .await;
    for picture in file {
        let input = json!({ "prompt": "", "context": { "here": picture } });
        let refused = refusal(start(&alm, "crew", Some(project), input).await).await;
        assert_eq!(refused.0, "likeness_blocked");
    }
}

#[sqlx::test]
async fn another_look_is_made_like_its_own_workspace() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let (felt, ink, who) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let (nose, line, drawn) = (
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
        picture(&alm, "generated").await,
    );
    let made_like = |close_up: Uuid| {
        let mut kit = kit();
        kit["lookAssetIds"] = json!([close_up]);
        kit
    };
    let mut andrew = character_data("Andrew", "fictional");
    andrew["sheet"] = json!([front(Some(drawn), &[])]);
    andrew["looks"] = json!([{ "id": "ink", "name": "Ink", "productId": ink, "sheet": [] }]);
    alm.change(json!([
        create("brand", felt, None, made_like(nose)),
        create("brand", ink, None, made_like(line)),
        create("character", who, None, andrew),
        // Filed under a workspace, with no version of its kit yet.
        patch(project, 1, json!({ "productId": felt })),
    ]))
    .await;
    for (film, look, close_up) in [
        (Some(project), Value::Null, nose),
        (Some(project), json!("ink"), line),
        (None, json!("ink"), line),
    ] {
        let mut input = json!({ "characterId": who });
        if !look.is_null() {
            input["lookId"] = look;
        }
        ok::<Entities>(start(&alm, "develop", film, input).await).await;
        let job = claim(&alm, "mini", &["develop"]).await.unwrap();
        let path = format!(
            "/api/worker/jobs/{}/pictures",
            job["job"]["id"].as_str().unwrap()
        );
        let ask = json!({ "lease": job["lease"], "assetIds": [nose, line] });
        let may: Value = ok(alm.post(&path, &ask).await).await;
        assert_eq!(may["assetIds"], json!([close_up]));
    }
}

#[sqlx::test]
async fn somebody_known_shows_how_people_are_made() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    let mut file = Vec::new();
    for origin in [
        "import",
        "upload",
        "generated",
        "import",
        "import",
        "upload",
    ] {
        file.push(picture(&alm, origin).await);
    }
    let [came, upload, chosen, photo, blocked, tried] = file.clone().try_into().unwrap();
    let mut gail = character_data("Gail", "fictional");
    gail["referenceAssetIds"] = json!([came, upload, photo]);
    let mut percy = character_data("Percy", "consented");
    percy["sheet"] = json!([front(Some(chosen), &[tried])]);
    let mut mayor = character_data("The Mayor", "blocked");
    mayor["referenceAssetIds"] = json!([blocked]);
    let new = Uuid::now_v7();
    alm.change(json!([
        create("character", Uuid::now_v7(), None, gail),
        create("character", Uuid::now_v7(), None, percy),
        create("character", Uuid::now_v7(), None, mayor),
        create("character", new, None, character_data("Dale", "fictional")),
        patch(photo, 1, json!({ "photoOfPerson": true })),
    ]))
    .await;
    let input = json!({ "characterId": new });
    // He has decided about her, so no agent has her made again.
    let agents = start(&alm, "mockup", Some(project), input.clone()).await;
    assert_eq!(refusal(agents).await.0, "owner_decides");
    let job =
        json!({ "id": Uuid::now_v7(), "type": "mockup", "projectId": project, "input": input });
    ok::<Entities>(alm.post("/api/jobs", &job).await).await;
    let job = claim(&alm, "mini", &["mockup"]).await.unwrap();
    let path = format!(
        "/api/worker/jobs/{}/pictures",
        job["job"]["id"].as_str().unwrap()
    );
    let ask = json!({ "lease": job["lease"], "assetIds": file });
    let may: Value = ok(alm.post(&path, &ask).await).await;
    // An upload may be a photo of her, and nobody chose the one he tried.
    assert_eq!(may["assetIds"], json!([came, chosen]));
}
