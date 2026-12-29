use alm_protocol::Entities;
use reqwest::{Response, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::harness::{Alm, beat_data, character_data, create, ok, patch, refusal};
use crate::policy::asset;

struct Drawing {
    job: Uuid,
    take: Uuid,
}

async fn ask(alm: &Alm, project: Uuid, shot: Uuid, recipe: Value) -> (Drawing, Value, Response) {
    let drawing = Drawing {
        job: Uuid::now_v7(),
        take: Uuid::now_v7(),
    };
    let body = json!({ "id": drawing.job, "type": "draw", "projectId": project,
        "input": { "shotId": shot, "takeId": drawing.take, "recipe": recipe } });
    let answer = alm.post("/api/jobs", &body).await;
    (drawing, body, answer)
}

fn recipe(provider: &str, references: &[Uuid]) -> Value {
    json!({ "provider": provider, "model": "image_generation", "prompt": "A kitchen.", "params": {},
        "referenceAssetIds": references })
}

async fn claim(alm: &Alm) -> Value {
    let wanted = json!({ "worker": "mini", "types": ["draw"] });
    ok(alm.post("/api/worker/claim", &wanted).await).await
}

async fn report(alm: &Alm, job: Uuid, body: Value) {
    let path = format!("/api/worker/jobs/{job}");
    ok::<Value>(alm.post(&path, &body).await).await;
}

/// Each has a name of its own, because the same bytes are the same file.
pub(crate) async fn picture(alm: &Alm, origin: &str) -> Uuid {
    let name = format!("{}.png", Uuid::now_v7());
    asset(alm, &name, json!({ "origin": origin, "mime": "image/png" })).await
}

#[sqlx::test]
async fn a_free_drawing_makes_one_take_that_ends_with_its_job() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let (drawing, body, answer) = ask(&alm, story.project, shot, recipe("codex", &[])).await;
    ok::<Entities>(answer).await;
    // Asked again, because the answer got lost.
    ok::<Entities>(alm.post("/api/jobs", &body).await).await;
    let waiting = alm.data(drawing.take).await;
    assert_eq!(waiting["status"], "waiting");
    assert_eq!(waiting["jobId"], json!(drawing.job));
    assert_eq!(waiting["number"], 1);

    let lease = claim(&alm).await["lease"].clone();
    let made = picture(&alm, "generated").await;
    let done = json!({ "lease": lease, "status": "succeeded", "result": { "assetId": made } });
    report(&alm, drawing.job, done.clone()).await;
    report(&alm, drawing.job, done).await;
    let ready = alm.data(drawing.take).await;
    assert_eq!(ready["status"], "ready");
    assert_eq!(ready["assetId"], json!(made));

    let (second, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[])).await;
    ok::<Entities>(answer).await;
    let lease = claim(&alm).await["lease"].clone();
    let why = "Drawing waits until Thursday.";
    report(
        &alm,
        second.job,
        json!({ "lease": lease, "status": "failed", "error": why }),
    )
    .await;
    let failed = alm.data(second.take).await;
    assert_eq!(failed["number"], 2);
    assert_eq!(failed["status"], "failed");
    assert_eq!(failed["reason"], why);
}

/// A window can have the settings of a moment ago, and so can an agent.
#[sqlx::test]
async fn whoever_the_director_chose_draws_whatever_the_page_still_thinks() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let choose = async |who: &str| {
        let request = alm.request(reqwest::Method::PATCH, "/api/settings");
        let request = request.json(&json!({ "imagesBy": who }));
        ok::<Value>(request.send().await.unwrap()).await;
    };
    for (chosen, stale) in [("google", "codex"), ("codex", "google")] {
        choose(chosen).await;
        let (drawing, body, answer) = ask(&alm, story.project, shot, recipe(stale, &[])).await;
        let made: Entities = ok(answer).await;
        assert_eq!(made.entities[0].data["input"]["recipe"]["provider"], chosen);
        assert_eq!(alm.data(drawing.take).await["recipe"]["provider"], chosen);
        // Asked again after they chose somebody else, because the answer got lost. It is still that one.
        choose(stale).await;
        let again: Entities = ok(alm.post("/api/jobs", &body).await).await;
        assert_eq!(again.entities[0], made.entities[0]);
        let mut other = body;
        other["input"]["recipe"]["prompt"] = json!("A hall.");
        assert_eq!(
            refusal(alm.post("/api/jobs", &other).await).await.0,
            "id_reused"
        );
    }
}

#[sqlx::test]
async fn nothing_that_costs_credits_starts_as_a_free_drawing() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let mut priced = recipe("codex", &[]);
    priced["costCenticredits"] = json!(75);
    // Neither a provider that sells drawings nor one that nobody knows, and none that can't draw.
    let others = ["higgsfield", "fal", "openai", "ollama", "nobody"].map(|who| recipe(who, &[]));
    for recipe in others.into_iter().chain([priced]) {
        let (drawing, _, answer) = ask(&alm, story.project, shot, recipe).await;
        assert_eq!(refusal(answer).await.0, "needs_approval");
        assert!(alm.read(story.project, drawing.take).await.is_none());
    }
}

#[sqlx::test]
async fn only_an_approved_drawing_of_somebody_goes_along_once_there_is_one() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let (pile, chosen, other, photo, came) = (
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
        picture(&alm, "import").await,
        picture(&alm, "import").await,
    );
    alm.change(json!([patch(photo, 1, json!({ "photoOfPerson": true }))]))
        .await;
    let mut bruno = character_data("Bruno", "parodyPending");
    bruno["referenceAssetIds"] = json!([pile, photo, came]);
    bruno["sheet"] =
        json!([{ "id": "p1", "place": "front", "assetId": chosen, "candidateIds": [other] }]);
    alm.change(json!([create("character", Uuid::now_v7(), None, bruno)]))
        .await;
    // Nobody came to ALM as this one.
    let stray = picture(&alm, "import").await;
    for file in [pile, other, photo, stray] {
        let (_, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[file])).await;
        assert_eq!(refusal(answer).await.0, "not_on_sheet");
    }
    let fine = recipe("codex", &[chosen, came]);
    ok::<Entities>(ask(&alm, story.project, shot, fine).await.2).await;
    // Marked while it waits, it stops the drawing before the worker hears of it. The first one is out by then.
    let waiting = recipe("codex", &[came]);
    let (drawing, _, answer) = ask(&alm, story.project, shot, waiting).await;
    ok::<Entities>(answer).await;
    claim(&alm).await;
    alm.change(json!([patch(came, 1, json!({ "photoOfPerson": true }))]))
        .await;
    assert!(claim_nothing(&alm).await, "nothing is handed out");
    let take = alm.data(drawing.take).await;
    assert_eq!(take["status"], "failed");
    assert!(take["reason"].as_str().unwrap().contains("may be a photo"));
    // Made here, but for the whole studio and not for this film.
    let elsewhere = recipe("codex", &[picture(&alm, "generated").await]);
    let (_, _, answer) = ask(&alm, story.project, shot, elsewhere).await;
    assert_eq!(refusal(answer).await.0, "not_on_sheet");
}

#[sqlx::test]
async fn a_picture_of_the_product_goes_along_for_its_own_films() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let (phone, photo, icon, nose) = (
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
    );
    let kit = Uuid::now_v7();
    let data = json!({
        "name": "Whistle-Stop", "version": 1, "logoAssetIds": [icon], "colors": [], "fonts": [],
        "voice": "", "claims": [], "bannedWords": [], "endCards": [], "sonicAssetIds": [],
        "humor": "Play it straight.", "product": "An app on a phone.", "productAssetIds": [phone, photo],
        "lookAssetIds": [nose],
    });
    alm.change(json!([
        create("brand", kit, None, data),
        patch(photo, 1, json!({ "photoOfPerson": true })),
    ]))
    .await;
    let send = async |file: Uuid| {
        let (_, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[file])).await;
        answer
    };
    assert_eq!(
        refusal(send(phone).await).await.0,
        "not_on_sheet",
        "no kit yet"
    );
    alm.change(json!([patch(story.project, 1, json!({ "brandId": kit }))]))
        .await;
    ok::<Entities>(send(phone).await).await;
    ok::<Entities>(send(nose).await).await;
    // Everything else in a kit is there to be used in a film, and a photo of somebody never goes.
    for file in [photo, icon] {
        assert_eq!(refusal(send(file).await).await.0, "not_on_sheet");
    }

    // An agent writes the words. What leaves for an outside model is his to pick.
    let agent = async |rev: i64, fields: Value| {
        let change =
            json!({ "id": Uuid::now_v7(), "label": "Kit", "ops": [patch(kit, rev, fields)] });
        alm.post_as("scout", "/api/changes", &change).await
    };
    let words = json!({ "humor": "Straight faces.", "product": "A phone app.", "productAssetIds": [phone] });
    ok::<Entities>(agent(1, words).await).await;
    for more in [
        json!({ "productAssetIds": [phone, icon] }),
        json!({ "lookAssetIds": [nose, icon] }),
    ] {
        assert_eq!(refusal(agent(2, more).await).await.0, "owner_decides");
    }
    // What he put on a kit stays on the version an agent makes from it, and nothing joins it.
    let mut next = alm.data(kit).await;
    let version = async |data: &Value| {
        let ops = json!([create("brand", Uuid::now_v7(), None, data.clone())]);
        let change = json!({ "id": Uuid::now_v7(), "label": "Kit", "ops": ops });
        alm.post_as("scout", "/api/changes", &change).await
    };
    next["version"] = json!(2);
    assert_eq!(refusal(version(&next).await).await.0, "owner_decides");
    next["previousId"] = json!(kit);
    next["productId"] = json!(kit);
    ok::<Entities>(version(&next).await).await;
    next["version"] = json!(3);
    next["lookAssetIds"] = json!([nose, icon]);
    assert_eq!(refusal(version(&next).await).await.0, "owner_decides");
}

#[sqlx::test]
async fn his_picture_of_a_place_goes_along() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let (own, photo, stray, far) = (
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
    );
    let place = |pictures: Vec<Uuid>| json!({ "name": "Set", "category": "location", "description": "Two chairs.", "notes": "", "referenceAssetIds": pictures });
    let (set, elsewhere) = (Uuid::now_v7(), alm.project().await);
    alm.change(json!([
        create("set", set, Some(story.project), place(vec![own, photo])),
        create("set", Uuid::now_v7(), Some(elsewhere), place(vec![far])),
        patch(photo, 1, json!({ "photoOfPerson": true })),
    ]))
    .await;
    let send = async |file: Uuid| {
        let (_, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[file])).await;
        answer
    };
    ok::<Entities>(send(own).await).await;
    // Not a photo of somebody, nothing that is on no place, and nothing from another film's place.
    for file in [photo, stray, far] {
        assert_eq!(refusal(send(file).await).await.0, "not_on_sheet");
    }

    // The worker puts there what it drew, and says who sits where. His own picture is his to pick.
    let agent = async |rev: i64, fields: Value| {
        let ops = json!([patch(set, rev, fields)]);
        let change = json!({ "id": Uuid::now_v7(), "label": "Set", "ops": ops });
        alm.post_as("mini", "/api/changes", &change).await
    };
    let drawn = picture(&alm, "generated").await;
    let made =
        json!({ "emptyAssetId": drawn, "emptyFrom": "Two chairs.", "seating": "Ann, left." });
    ok::<Entities>(agent(1, made).await).await;
    let more = json!({ "referenceAssetIds": [own, photo, stray] });
    assert_eq!(refusal(agent(2, more).await).await.0, "owner_decides");

    let job = json!({ "id": Uuid::now_v7(), "type": "place", "projectId": story.project, "input": { "setId": set } });
    ok::<Entities>(alm.post("/api/jobs", &job).await).await;
}

/// What appears while a drawing is under way was in no job when it was checked.
#[sqlx::test]
async fn a_picture_found_on_the_way_is_asked_about() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let gail = Uuid::now_v7();
    alm.change(json!([
        create("character", gail, None, character_data("Gail", "fictional")),
        patch(shot, 1, json!({ "characterIds": [gail] })),
    ]))
    .await;
    let (drawing, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[])).await;
    ok::<Entities>(answer).await;
    let film = json!({ "origin": "generated", "mime": "image/png", "projectId": story.project });
    let (fine, blocked, upload) = (
        asset(&alm, "fine.png", film.clone()).await,
        asset(&alm, "blocked.png", film.clone()).await,
        picture(&alm, "upload").await,
    );
    let mut from_it = film;
    from_it["madeFrom"] = json!([blocked]);
    let from_it = asset(&alm, "from-it.png", from_it).await;
    alm.change(json!([patch(blocked, 1, json!({ "rights": "blocked" }))]))
        .await;
    let path = format!("/api/worker/jobs/{}/pictures", drawing.job);
    let all = [fine, blocked, from_it, upload, Uuid::now_v7()];
    let may = async |lease: &Value| {
        let body = json!({ "lease": lease, "assetIds": all });
        alm.post(&path, &body).await
    };
    assert!(may(&json!(Uuid::now_v7())).await.status().is_client_error());
    let lease = claim(&alm).await["lease"].clone();
    let answer: Value = ok(may(&lease).await).await;
    assert_eq!(answer, json!({ "assetIds": [fine] }));
    // Somebody blocked meanwhile stops the drawing itself, and not only its pictures.
    alm.change(json!([patch(gail, 1, json!({ "likeness": "blocked" }))]))
        .await;
    assert!(refusal(may(&lease).await).await.1.contains("Gail"));
}

#[sqlx::test]
async fn private_work_and_blocked_people_are_not_drawn() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let gail = Uuid::now_v7();
    alm.change(json!([
        create("character", gail, None, character_data("Gail", "fictional")),
        patch(shot, 1, json!({ "characterIds": [gail] })),
    ]))
    .await;
    let (drawing, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[])).await;
    ok::<Entities>(answer).await;
    // Blocked while it waits, she stops it before the worker hears of it.
    alm.change(json!([patch(gail, 1, json!({ "likeness": "blocked" }))]))
        .await;
    let next = claim_nothing(&alm).await;
    assert!(next, "nothing is handed out");
    let take = alm.data(drawing.take).await;
    assert_eq!(take["status"], "failed");
    assert!(take["reason"].as_str().unwrap().contains("Gail"));
    let (_, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[])).await;
    assert!(answer.status().is_client_error());

    // Blocked and only in another line of the scene, he stops it as well.
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let mut line = beat_data(story.scene, "Hello.");
    line["speaker"] = json!("Percy");
    line["order"] = json!("a9");
    alm.change(json!([
        create(
            "character",
            Uuid::now_v7(),
            None,
            character_data("Percy", "blocked")
        ),
        create("beat", Uuid::now_v7(), Some(story.project), line),
    ]))
    .await;
    let (_, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[])).await;
    assert!(refusal(answer).await.1.contains("Percy"));

    // Blocked, and only named in the scene's own words.
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let mut dave = character_data("Dave", "blocked");
    dave["description"] = json!("A tall man.");
    alm.change(json!([
        create("character", Uuid::now_v7(), None, dave),
        patch(
            story.scene,
            1,
            json!({ "action": "Davenport. Then DAVE's cat." })
        ),
    ]))
    .await;
    let (_, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[])).await;
    assert!(refusal(answer).await.1.contains("Dave"));
    alm.change(json!([patch(
        story.scene,
        2,
        json!({ "action": "Davenport." })
    )]))
    .await;
    let (_, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[])).await;
    ok::<Entities>(answer).await;

    // Written out of the scene and blocked while his drawing waits, he is still in its words. A new name
    // doesn't hide him either.
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let mo = Uuid::now_v7();
    alm.change(json!([
        create("character", mo, None, character_data("Mo", "fictional")),
        patch(story.scene, 1, json!({ "action": "Mo waves." })),
    ]))
    .await;
    while !claim_nothing(&alm).await {}
    let (drawing, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[])).await;
    ok::<Entities>(answer).await;
    alm.change(json!([
        patch(story.scene, 2, json!({ "action": "Nobody." })),
        patch(mo, 1, json!({ "likeness": "blocked", "name": "Maurice" })),
    ]))
    .await;
    assert!(claim_nothing(&alm).await, "nothing is handed out");
    assert_eq!(alm.data(drawing.take).await["status"], "failed");
    // Only the prompt names him, because the page knew the scene before the studio did.
    let mut words = recipe("codex", &[]);
    words["prompt"] = json!("In the picture: Maurice.");
    let (_, _, answer) = ask(&alm, story.project, shot, words).await;
    assert!(refusal(answer).await.1.contains("Maurice"));
}

async fn claim_nothing(alm: &Alm) -> bool {
    let wanted = json!({ "worker": "mini", "types": ["draw"] });
    let answer = alm.post("/api/worker/claim", &wanted).await;
    answer.status() == StatusCode::NO_CONTENT
}

/// The page leaves a blocked drawing out of what it asks for, so the scene and the ones after it can still be drawn.
#[sqlx::test]
async fn a_blocked_drawing_stops_only_what_names_it() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let (drawing, _, answer) = ask(&alm, story.project, shot, recipe("codex", &[])).await;
    ok::<Entities>(answer).await;
    let lease = claim(&alm).await["lease"].clone();
    let made = picture(&alm, "generated").await;
    let done = json!({ "lease": lease, "status": "succeeded", "result": { "assetId": made } });
    report(&alm, drawing.job, done).await;
    alm.change(json!([patch(made, 1, json!({ "rights": "blocked" }))]))
        .await;
    for params in [
        json!({ "over": drawing.take }),
        json!({ "from": { "takeId": drawing.take, "change": "Closer" } }),
        json!({ "after": [{ "takeId": drawing.take, "shows": ["Gail"] }] }),
    ] {
        let mut names_it = recipe("codex", &[]);
        names_it["params"] = params;
        let (_, _, answer) = ask(&alm, story.project, shot, names_it).await;
        assert_eq!(refusal(answer).await.0, "rights_blocked");
    }
    let mut without = recipe("codex", &[]);
    without["params"] = json!({ "leftOut": ["Kitchen"] });
    let (_, _, answer) = ask(&alm, story.project, shot, without).await;
    ok::<Entities>(answer).await;
    assert!(!claim_nothing(&alm).await, "it is handed out");
}

/// The director allowed it for any grown-up he adds.
#[sqlx::test]
async fn his_photo_of_somebody_goes_until_they_have_a_drawn_front() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let (photo, stray, drawn) = (
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
    );
    let who = Uuid::now_v7();
    let mut percy = character_data("Percy", "consented");
    percy["referenceAssetIds"] = json!([photo]);
    let mark = |file| patch(file, 1, json!({ "photoOfPerson": true }));
    alm.change(json!([
        mark(photo),
        mark(stray),
        create("character", who, None, percy)
    ]))
    .await;
    let send = async |file: Uuid| {
        ask(&alm, story.project, shot, recipe("codex", &[file]))
            .await
            .2
    };
    ok::<Entities>(send(photo).await).await;
    assert_eq!(
        refusal(send(stray).await).await.0,
        "not_on_sheet",
        "it is on nobody's page"
    );
    // An agent can't put one there, because it would leave.
    let ops = json!([patch(
        who,
        1,
        json!({ "referenceAssetIds": [photo, stray] })
    )]);
    let change = json!({ "id": Uuid::now_v7(), "label": "Photo", "ops": ops });
    let agents = alm.post_as("scout", "/api/changes", &change).await;
    assert_eq!(refusal(agents).await.0, "owner_decides");
    // Making them takes it along, also when there is a front to make another look from.
    let making = async || {
        let job = json!({ "id": Uuid::now_v7(), "type": "mockup", "projectId": story.project,
            "input": { "characterId": who } });
        ok::<Entities>(alm.post("/api/jobs", &job).await).await;
        let ask = json!({ "worker": "mini", "types": ["mockup"] });
        let job: Value = ok(alm.post("/api/worker/claim", &ask).await).await;
        let path = format!(
            "/api/worker/jobs/{}/pictures",
            job["job"]["id"].as_str().unwrap()
        );
        let ask = json!({ "lease": job["lease"], "assetIds": [photo, stray] });
        let may: Value = ok(alm.post(&path, &ask).await).await;
        may["assetIds"].clone()
    };
    assert_eq!(making().await, json!([photo]));
    let front = json!([{ "id": "f", "place": "front", "assetId": drawn, "candidateIds": [] }]);
    alm.change(json!([patch(who, 1, json!({ "sheet": front }))]))
        .await;
    assert_eq!(refusal(send(photo).await).await.0, "not_on_sheet");
    ok::<Entities>(send(drawn).await).await;
    assert_eq!(making().await, json!([photo]));
    alm.change(json!([patch(
        who,
        2,
        json!({ "likeness": "blocked", "sheet": null, "referenceAssetIds": [photo, drawn] })
    )]))
    .await;
    assert_eq!(refusal(send(photo).await).await.0, "likeness_blocked");
}

/// What he pastes on a card goes to whoever draws this one, also a photo. Only he can do that, and only for
/// this drawing.
#[sqlx::test]
async fn a_picture_he_puts_with_what_he_says_goes_along_with_that_drawing() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let (photo, stray, blocked) = (
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
    );
    let who = Uuid::now_v7();
    alm.change(json!([
        create("character", who, None, character_data("Dale", "fictional")),
        patch(photo, 1, json!({ "photoOfPerson": true })),
        patch(blocked, 1, json!({ "rights": "blocked" })),
    ]))
    .await;
    let note =
        |file: Uuid| json!({ "sentences": [], "marks": [], "pictures": [{ "assetId": file }] });
    let job = |r#type: &str, file: Uuid| {
        let mut input = json!({ "characterId": who, "note": note(file) });
        if r#type == "draw" {
            let mut recipe = recipe("codex", &[]);
            recipe["params"]["note"] = note(file);
            input = json!({ "shotId": shot, "takeId": Uuid::now_v7(), "recipe": recipe });
        }
        json!({ "id": Uuid::now_v7(), "type": r#type, "projectId": story.project, "input": input })
    };
    for r#type in ["mockup", "draw"] {
        let agents = alm.post_as("scout", "/api/jobs", &job(r#type, photo)).await;
        assert_eq!(refusal(agents).await.0, "owner_decides");
        let answer = alm.post("/api/jobs", &job(r#type, blocked)).await;
        assert_eq!(refusal(answer).await.0, "rights_blocked");
        ok::<Entities>(alm.post("/api/jobs", &job(r#type, photo)).await).await;
        let wanted = json!({ "worker": "mini", "types": [r#type] });
        let going: Value = ok(alm.post("/api/worker/claim", &wanted).await).await;
        let path = format!(
            "/api/worker/jobs/{}/pictures",
            going["job"]["id"].as_str().unwrap()
        );
        let ask = json!({ "lease": going["lease"], "assetIds": [photo, stray, blocked] });
        let may: Value = ok(alm.post(&path, &ask).await).await;
        assert_eq!(may["assetIds"], json!([photo]));
    }
    // It is for that one drawing. Any other still leaves it here.
    let other = ask(&alm, story.project, shot, recipe("codex", &[photo]))
        .await
        .2;
    assert_eq!(refusal(other).await.0, "not_on_sheet");
}

/// A frame of a scene in rough 3D says where everything is, and nobody's photo gets out in one.
#[sqlx::test]
async fn a_frame_in_3d_goes_along_with_nothing_in_it_that_stays() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let (drawn, photo, poster) = (
        asset(
            &alm,
            "drawn.png",
            json!({ "origin": "generated", "mime": "image/png", "projectId": story.project }),
        )
        .await,
        picture(&alm, "upload").await,
        picture(&alm, "upload").await,
    );
    let render = async |rights: &str, from: &[Uuid]| {
        let name = format!("{}.png", Uuid::now_v7());
        let facts = json!({ "origin": "render", "mime": "image/png", "rights": rights, "madeFrom": from,
            "projectId": story.project });
        asset(&alm, &name, facts).await
    };
    let plain = render("cleared", &[]).await;
    let on_a_line = render("cleared", &[drawn]).await;
    let unsure = render("unknown", &[drawn]).await;
    let with_photo = render("cleared", &[photo]).await;
    let with_poster = render("cleared", &[poster]).await;
    // The photo is two renders away.
    let of_that = render("cleared", &[with_photo]).await;
    let nowhere = render("cleared", &[]).await;
    let marked = render("cleared", &[]).await;
    let kept = [plain, unsure, with_photo, with_poster, of_that, marked];
    let previs = json!({ "mode": "keyframe", "keyframeAssetIds": kept, "keyframeFrames": [0, 1, 2, 3, 4, 5],
        "spec": { "version": 1, "assets": [],
            "shot": { "width": 640, "height": 360, "fps": 24, "frames": 24, "framing": {} } } });
    alm.change(json!([
        patch(photo, 1, json!({ "photoOfPerson": true })),
        patch(marked, 1, json!({ "photoOfPerson": true })),
        patch(story.scene, 1, json!({ "previs": previs })),
        patch(story.beat, 1, json!({ "frameAssetId": on_a_line })),
    ]))
    .await;
    let send = async |project: Uuid, shot: Uuid, file: Uuid| {
        ask(&alm, project, shot, recipe("codex", &[file])).await.2
    };
    for file in [plain, on_a_line] {
        ok::<Entities>(send(story.project, shot, file).await).await;
    }
    for file in [
        unsure,
        with_photo,
        with_poster,
        of_that,
        nowhere,
        marked,
        photo,
    ] {
        let answer = send(story.project, shot, file).await;
        assert_eq!(refusal(answer).await.0, "not_on_sheet");
    }
    // Whoever the photo is of has it on their page, and it goes until they have a drawn front.
    let mut percy = character_data("Percy", "consented");
    percy["referenceAssetIds"] = json!([photo]);
    alm.change(json!([create("character", Uuid::now_v7(), None, percy)]))
        .await;
    ok::<Entities>(send(story.project, shot, with_photo).await).await;
    // Another film has scenes of its own.
    let other = alm.story().await;
    let there = alm.shot(other).await;
    let answer = send(other.project, there, plain).await;
    assert!(["not_on_sheet", "bad_reference"].contains(&&*refusal(answer).await.0));
    // Blocked, it goes nowhere at all.
    alm.change(json!([patch(plain, 1, json!({ "rights": "blocked" }))]))
        .await;
    let answer = send(story.project, shot, plain).await;
    assert_eq!(refusal(answer).await.0, "rights_blocked");
}

/// A photo of somebody stays however deep it is: in a render that somebody marked as one, or behind a picture that ALM drew.
#[sqlx::test]
async fn a_photo_behind_a_frame_in_3d_stays_at_every_depth() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let made = async |origin: &str, rights: &str, from: &[Uuid]| {
        let name = format!("{}.png", Uuid::now_v7());
        let facts = json!({ "origin": origin, "mime": "image/png", "rights": rights, "madeFrom": from,
            "projectId": story.project });
        asset(&alm, &name, facts).await
    };
    let photo = picture(&alm, "upload").await;
    let marked = made("render", "cleared", &[]).await;
    let from_photo = made("generated", "cleared", &[photo]).await;
    let further = made("generated", "cleared", &[from_photo]).await;
    let unsure = made("render", "unknown", &[]).await;
    let refused = [
        made("render", "cleared", &[marked]).await,
        made("render", "cleared", &[from_photo]).await,
        // Renders and drawings take turns.
        made(
            "render",
            "cleared",
            &[made("render", "cleared", &[further]).await],
        )
        .await,
        made(
            "render",
            "cleared",
            &[made("generated", "cleared", &[marked]).await],
        )
        .await,
        made("render", "cleared", &[unsure]).await,
    ];
    let mut fine = vec![
        made(
            "render",
            "cleared",
            &[made("generated", "cleared", &[]).await],
        )
        .await,
        made("render", "cleared", &[made("render", "cleared", &[]).await]).await,
    ];
    // Somebody drawn from their photo, whom the director approved. The photo stays now, and their front goes. One that was
    // only a candidate for it doesn't.
    let front = made("generated", "cleared", &[photo]).await;
    let with_front = made("render", "cleared", &[front]).await;
    fine.push(with_front);
    let mut percy = character_data("Percy", "consented");
    percy["referenceAssetIds"] = json!([photo]);
    percy["sheet"] =
        json!([{ "id": "f", "place": "front", "assetId": front, "candidateIds": [from_photo] }]);
    let kept: Vec<Uuid> = refused.iter().chain(&fine).copied().collect();
    let frames: Vec<usize> = (0..kept.len()).collect();
    let previs = json!({ "mode": "keyframe", "keyframeAssetIds": kept, "keyframeFrames": frames,
        "spec": { "version": 1, "assets": [],
            "shot": { "width": 640, "height": 360, "fps": 24, "frames": 24, "framing": {} } } });
    alm.change(json!([
        patch(photo, 1, json!({ "photoOfPerson": true })),
        patch(marked, 1, json!({ "photoOfPerson": true })),
        create("character", Uuid::now_v7(), Some(story.project), percy),
        patch(story.scene, 1, json!({ "previs": previs })),
    ]))
    .await;
    let send = async |file: Uuid| {
        ask(&alm, story.project, shot, recipe("codex", &[file]))
            .await
            .2
    };
    for (at, file) in refused.into_iter().enumerate() {
        assert_eq!(refusal(send(file).await).await.0, "not_on_sheet", "{at}");
    }
    for file in fine {
        ok::<Entities>(send(file).await).await;
    }
}

/// Blocking an optional `chain.hero` still drops only that picture in `/pictures`, rather than failing the whole draw.
#[sqlx::test]
async fn a_blocked_optional_hero_still_is_dropped_without_aborting_the_draw() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let master_file = asset(
        &alm,
        "master.png",
        json!({ "origin": "generated", "mime": "image/png", "projectId": story.project }),
    )
    .await;
    let hero_file = asset(
        &alm,
        "hero.png",
        json!({ "origin": "generated", "mime": "image/png", "projectId": story.project }),
    )
    .await;
    let master_take = Uuid::now_v7();
    let hero_take = Uuid::now_v7();
    let take_data = |asset: Uuid, number: u32| {
        json!({
            "shotId": shot, "number": number, "assetId": asset, "status": "ready",
            "recipe": recipe("codex", &[])
        })
    };
    alm.change(json!([
        create(
            "take",
            master_take,
            Some(story.project),
            take_data(master_file, 1)
        ),
        create(
            "take",
            hero_take,
            Some(story.project),
            take_data(hero_file, 2)
        ),
    ]))
    .await;
    let mut draw_recipe = recipe("codex", &[]);
    draw_recipe["params"] = json!({
        "chain": {
            "still": 3,
            "master": { "takeId": master_take, "shows": [] },
            "hero": { "takeId": hero_take, "shows": ["Bob"] }
        }
    });
    let (drawing, _, response) = ask(&alm, story.project, shot, draw_recipe).await;
    ok::<Entities>(response).await;
    let claimed = claim(&alm).await;
    // Block the optional hero asset while the drawing is running.
    alm.change(json!([patch(hero_file, 1, json!({ "rights": "blocked" }))]))
        .await;
    let path = format!("/api/worker/jobs/{}/pictures", drawing.job);
    let body = json!({ "lease": claimed["lease"], "assetIds": [master_file, hero_file] });
    let kept: Value = ok(alm.post_as("mini", &path, &body).await).await;
    assert_eq!(kept["assetIds"], json!([master_file]));
}

/// Nobody sees in a render, or in the still of a line, whose photo is behind it. So a paid job looks for them too.
#[sqlx::test]
async fn nobodys_photo_gets_to_a_paid_provider_in_a_render_or_a_still() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let shot = alm.shot(story).await;
    let photo = picture(&alm, "upload").await;
    let made = async |origin: &str, from: &[Uuid]| {
        let name = format!("{}.png", Uuid::now_v7());
        let facts = json!({ "origin": origin, "mime": "image/png", "rights": "cleared", "madeFrom": from, "projectId": story.project });
        asset(&alm, &name, facts).await
    };
    let plain = made("render", &[]).await;
    let staged = made("render", &[photo]).await;
    let further = made("render", &[staged]).await;
    let crop = made("upload", &[photo]).await;
    let still = made("generated", &[staged]).await;
    let front = made("generated", &[photo]).await;
    let of_front = made("render", &[front]).await;
    alm.change(json!([
        patch(photo, 1, json!({ "photoOfPerson": true })),
        patch(story.beat, 1, json!({ "frameAssetId": still })),
    ]))
    .await;
    let quote = async |file: Uuid| {
        let recipe = json!({ "provider": "fake", "model": "reel", "prompt": "Turn", "params": {}, "referenceAssetIds": [file] });
        let id = Uuid::now_v7();
        let request = json!({ "id": id, "projectId": story.project, "items": [{ "shotId": shot, "recipe": recipe }] });
        (id, alm.post("/api/quotes", &request).await)
    };
    ok::<Value>(quote(plain).await.1).await;
    for file in [staged, further, crop, still, of_front] {
        assert_eq!(refusal(quote(file).await.1).await.0, "photo_of_person");
    }

    // On their page it goes until they have an approved front, and that one goes for good.
    let person = Uuid::now_v7();
    let mut percy = character_data("Percy", "consented");
    percy["referenceAssetIds"] = json!([photo]);
    alm.change(json!([create(
        "character",
        person,
        Some(story.project),
        percy
    )]))
    .await;
    // Their picture itself is one that the director put there.
    for file in [photo, staged, still] {
        ok::<Value>(quote(file).await.1).await;
    }
    // Approved while a take waits, it stops that one right before it is sent.
    let (id, answer) = quote(staged).await;
    ok::<Value>(answer).await;
    loop {
        let claimed: Value = ok(alm
            .post(
                "/api/worker/claim",
                &json!({ "worker": "mini", "types": ["quote"] }),
            )
            .await)
        .await;
        let job = claimed["job"]["id"].as_str().unwrap().to_owned();
        let files = &claimed["job"]["data"]["input"]["items"][0]["recipe"]["referenceAssetIds"];
        let file = files[0].as_str().unwrap();
        let own = alm.data(file.parse().unwrap()).await["sha256"].clone();
        let result = json!({ "centicredits": [40], "referenceHashes": [{ file: own }] });
        let done = json!({ "lease": claimed["lease"], "status": "succeeded", "result": result });
        ok::<Value>(alm.post(&format!("/api/worker/jobs/{job}"), &done).await).await;
        if job == id.to_string() {
            break;
        }
    }
    let approval = crate::spending::ask(&alm, id, 40).await;
    crate::spending::decide(&alm, approval, 40).await;
    let claimed = crate::provider::claim(&alm, "mini", &["generate"])
        .await
        .unwrap();
    let sheet = json!([{ "id": "f", "place": "front", "assetId": front, "candidateIds": [] }]);
    alm.change(json!([patch(person, 1, json!({ "sheet": sheet }))]))
        .await;
    let answer = crate::provider::report(&alm, &claimed, json!({ "type": "submitting" })).await;
    assert_eq!(refusal(answer).await.0, "photo_of_person");
    let (_, job) = crate::spending::jobs(&alm, approval).await.remove(0);
    assert_eq!(job["paid"]["chargedCenticredits"], 0);
    assert_eq!(refusal(quote(still).await.1).await.0, "photo_of_person");
    ok::<Value>(quote(of_front).await.1).await;

    // An approved front inside an alternate look enforces the exact same rule as the main sheet.
    let look_photo = picture(&alm, "upload").await;
    let look_staged = made("render", &[look_photo]).await;
    let look_front = made("generated", &[look_photo]).await;
    let of_look_front = made("render", &[look_front]).await;
    let look_person = Uuid::now_v7();
    let mut gail = character_data("Gail", "consented");
    gail["referenceAssetIds"] = json!([look_photo]);
    alm.change(json!([
        patch(look_photo, 1, json!({ "photoOfPerson": true })),
        create("character", look_person, Some(story.project), gail),
    ]))
    .await;
    ok::<Value>(quote(look_staged).await.1).await;
    let looks = json!([{ "id": "l1", "name": "Evening", "sheet": [{ "id": "lf", "place": "front", "assetId": look_front, "candidateIds": [] }] }]);
    alm.change(json!([patch(look_person, 1, json!({ "looks": looks }))]))
        .await;
    assert_eq!(
        refusal(quote(look_staged).await.1).await.0,
        "photo_of_person"
    );
    ok::<Value>(quote(of_look_front).await.1).await;
}
