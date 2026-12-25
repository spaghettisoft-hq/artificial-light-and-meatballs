use serde_json::{Value, json};
use uuid::Uuid;

use crate::harness::{Alm, create, delete, ok, patch, refusal};
use crate::mcp::Agent;
use crate::media::{file, upload};
use crate::policy::{asset, cut_data};
use crate::provider::claim;

fn kit(name: &str, version: u32, extra: Value) -> Value {
    let mut data = json!({
        "name": name, "version": version, "logoAssetIds": [], "colors": [], "fonts": [],
        "voice": "", "claims": [], "bannedWords": [], "endCards": [], "sonicAssetIds": []
    });
    for (field, value) in extra.as_object().unwrap() {
        data[field] = value.clone();
    }
    data
}

/// Makes a kit in the studio.
pub(crate) async fn make(alm: &Alm, name: &str, version: u32, extra: Value) -> Uuid {
    let id = Uuid::now_v7();
    alm.change(json!([create(
        "brand",
        id,
        None,
        kit(name, version, extra)
    )]))
    .await;
    id
}

/// The code for an edit that has to be refused.
async fn code(alm: &Alm, ops: Value) -> String {
    alm.refused(ops).await.0
}

fn new_kit(extra: Value) -> Value {
    json!([create(
        "brand",
        Uuid::now_v7(),
        None,
        kit("Later", 2, extra)
    )])
}

#[sqlx::test]
async fn a_product_is_named_by_its_first_version() {
    let alm = Alm::start().await;
    let film = alm.project().await;
    let first = make(&alm, "Whistle-Stop", 1, json!({})).await;
    let other = make(&alm, "ALM", 1, json!({})).await;
    let second = make(&alm, "Whistle-Stop", 2, json!({ "productId": first })).await;
    let itself = Uuid::now_v7();
    for wrong in [second, film, Uuid::now_v7()] {
        let id = json!({ "productId": wrong });
        assert_eq!(code(&alm, new_kit(id.clone())).await, "bad_reference");
        assert_eq!(
            code(&alm, json!([patch(film, 1, id)])).await,
            "bad_reference"
        );
    }
    let own = kit("Loop", 1, json!({ "productId": itself }));
    let ops = json!([create("brand", itself, None, own)]);
    assert_eq!(code(&alm, ops).await, "bad_reference");

    // Once it has a product, it stays there.
    for change in [json!(other), Value::Null] {
        let ops = json!([patch(second, 1, json!({ "productId": change }))]);
        assert_eq!(code(&alm, ops).await, "fixed");
    }
    // An older kit gets its product later, unless something is already filed under it.
    let old = make(&alm, "Whistle-Stop", 3, json!({ "previousId": second })).await;
    alm.change(json!([patch(old, 1, json!({ "productId": first }))]))
        .await;
    alm.change(json!([patch(film, 1, json!({ "productId": other }))]))
        .await;
    let ops = json!([patch(other, 1, json!({ "productId": first }))]);
    assert_eq!(code(&alm, ops).await, "fixed");
    // Moving the film in the same step clears the way.
    alm.change(json!([
        patch(film, 2, json!({ "productId": first })),
        patch(other, 1, json!({ "productId": first })),
    ]))
    .await;
}

#[sqlx::test]
async fn a_kit_never_takes_its_films_to_another_product_unasked() {
    let alm = Alm::start().await;
    let (film, elsewhere) = (alm.project().await, alm.project().await);
    let first = make(&alm, "Whistle-Stop", 1, json!({})).await;
    let old = make(&alm, "Whistle-Stop", 2, json!({ "previousId": first })).await;
    let later = make(&alm, "Whistle-Stop", 3, json!({ "productId": old })).await;
    // Nothing names a product here. The film is under its kit's.
    alm.change(json!([
        patch(film, 1, json!({ "brandId": later })),
        patch(elsewhere, 1, json!({ "brandId": old, "productId": first })),
    ]))
    .await;
    alm.change(json!([delete(later, 1)])).await;
    let join = patch(old, 1, json!({ "productId": first }));
    let refused = async |ops: Value| assert_eq!(code(&alm, ops).await, "fixed");
    refused(json!([join])).await;
    alm.change(json!([patch(film, 2, json!({ "brandId": old }))]))
        .await;
    refused(json!([join])).await;
    refused(json!([
        join,
        patch(film, 3, json!({ "title": "Still here" }))
    ]))
    .await;
    // Saying where it goes in the same step is enough, and one filed elsewhere never counted.
    alm.change(json!([join, patch(film, 3, json!({ "productId": first }))]))
        .await;
}

#[sqlx::test]
async fn an_undo_follows_a_kit_into_the_product_it_joined() {
    let alm = Alm::start().await;
    let film = alm.project().await;
    let old = make(&alm, "Whistle-Stop", 2, json!({})).await;
    let later = make(&alm, "Whistle-Stop", 3, json!({ "productId": old })).await;
    let other = make(&alm, "ALM", 1, json!({})).await;
    alm.change(json!([patch(film, 1, json!({ "productId": old }))]))
        .await;
    let step = async |ops: Value| {
        let id = Uuid::now_v7();
        let change = json!({ "id": id, "label": "Test", "ops": ops });
        ok::<Value>(alm.post("/api/changes", &change).await).await;
        id
    };
    let moved = step(json!([patch(film, 2, json!({ "productId": other }))])).await;
    let deleted = step(json!([delete(later, 1)])).await;
    // With nothing left in it, the old kit joins the product it always belonged to.
    let first = make(&alm, "Whistle-Stop", 1, json!({})).await;
    alm.change(json!([patch(old, 1, json!({ "productId": first }))]))
        .await;
    for (change, id) in [(moved, film), (deleted, later)] {
        ok::<Value>(alm.revert(change).await).await;
        assert_eq!(alm.data(id).await["productId"], json!(first));
    }
}

#[sqlx::test]
async fn a_product_outlives_its_first_version() {
    let alm = Alm::start().await;
    let film = alm.project().await;
    let first = make(&alm, "Whistle-Stop", 1, json!({})).await;
    let second = make(&alm, "Whistle-Stop", 2, json!({ "productId": first })).await;
    alm.change(json!([delete(first, 1)])).await;
    alm.change(json!([patch(second, 1, json!({ "voice": "Warm" }))]))
        .await;
    let third = json!({ "productId": first, "previousId": second });
    let third = make(&alm, "Whistle-Stop", 3, third).await;
    alm.change(json!([patch(
        film,
        1,
        json!({ "productId": first, "brandId": third })
    )]))
    .await;
    // The kit a film uses still has to be there.
    let ops = json!([patch(film, 2, json!({ "brandId": first }))]);
    assert_eq!(code(&alm, ops).await, "bad_reference");
}

#[sqlx::test]
async fn an_approved_film_moves_and_keeps_its_kit() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let film = story.project;
    let render = asset(&alm, "render.mp4", json!({ "rights": "cleared" })).await;
    let first = make(&alm, "Whistle-Stop", 1, json!({})).await;
    let other = make(&alm, "ALM", 1, json!({})).await;
    let cut = Uuid::now_v7();
    let mut data = cut_data(json!([]), json!({}));
    data["renderAssetId"] = json!(render);
    alm.change(json!([
        create("cut", cut, Some(film), data),
        patch(film, 1, json!({ "brandId": first })),
        patch(story.scene, 1, json!({ "status": "approved" })),
    ]))
    .await;
    // Until a cut is approved, the film may change kits.
    alm.change(json!([patch(film, 2, json!({ "brandId": other }))]))
        .await;
    let back = Uuid::now_v7();
    let change =
        json!({ "id": back, "label": "Kit", "ops": [patch(film, 3, json!({ "brandId": first }))] });
    ok::<Value>(alm.post("/api/changes", &change).await).await;
    alm.change(json!([patch(cut, 1, json!({ "status": "approved" }))]))
        .await;
    let (cut_before, scene_before) = (alm.data(cut).await, alm.data(story.scene).await);

    for kit in [json!(other), Value::Null] {
        let ops = json!([patch(film, 4, json!({ "brandId": kit }))]);
        assert_eq!(code(&alm, ops).await, "locked");
    }
    assert_eq!(refusal(alm.revert(back).await).await.0, "locked");
    // An agent may move it too, as it may rename it.
    let moved = json!({ "id": Uuid::now_v7(), "label": "Move", "ops": [
        patch(film, 4, json!({ "productId": other, "title": "Moved" }))
    ]});
    ok::<Value>(alm.post_as("scout", "/api/changes", &moved).await).await;
    let now = alm.data(film).await;
    assert_eq!(
        (&now["brandId"], &now["productId"]),
        (&json!(first), &json!(other))
    );
    assert_eq!(alm.data(cut).await, cut_before);
    assert_eq!(alm.data(story.scene).await, scene_before);
    alm.change(json!([patch(film, 5, json!({ "productId": null }))]))
        .await;
}

#[sqlx::test]
async fn agents_read_which_product_a_film_is_for() {
    let alm = Alm::start().await;
    let film = alm.project().await;
    let agent = Agent::connect(&alm, "producer").await;
    let read = async || {
        let list = agent.ok("list_projects", json!({})).await;
        let whole = agent.ok("read_project", json!({ "projectId": film })).await;
        (list, whole)
    };
    let (list, whole) = read().await;
    assert!(
        !list.contains("product") && !whole.contains("product"),
        "{whole}"
    );

    let first = make(&alm, "Whistle Stop", 1, json!({})).await;
    let second = make(&alm, "Whistle-Stop", 2, json!({ "productId": first })).await;
    let other = make(&alm, "ALM", 1, json!({})).await;
    alm.change(json!([
        delete(first, 1),
        patch(film, 1, json!({ "brandId": second }))
    ]))
    .await;
    // Its newest version has the name it goes by now.
    let (list, whole) = read().await;
    let says = format!("Whistle-Stop product={first}");
    assert!(
        list.contains(&says) && whole.contains(&says),
        "{list}\n{whole}"
    );
    alm.change(json!([patch(film, 2, json!({ "productId": other }))]))
        .await;
    let (list, whole) = read().await;
    let says = format!("ALM product={other}");
    assert!(
        list.contains(&says) && whole.contains(&says),
        "{list}\n{whole}"
    );
}

/// A picture. `asset` stores everything as a film.
pub(crate) async fn picture(alm: &Alm, name: &str, extra: Value) -> Uuid {
    let mut request = file(name.as_bytes());
    request["mime"] = json!("image/png");
    for (field, value) in extra.as_object().unwrap() {
        request[field] = value.clone();
    }
    let stored = upload(alm, &request, name.as_bytes()).await;
    serde_json::from_value(stored["assetId"].clone()).unwrap()
}

#[sqlx::test]
async fn an_icon_is_a_picture() {
    let alm = Alm::start().await;
    let icon = picture(&alm, "icon", json!({})).await;
    let film = asset(&alm, "clip.mp4", json!({})).await;
    let studio = make(&alm, "ALM", 1, json!({ "logoAssetIds": [film] })).await;
    let set =
        |kit: Uuid, rev: i64, icon: Uuid| json!([patch(kit, rev, json!({ "iconAssetId": icon }))]);
    for (wrong, expected) in [
        (Uuid::now_v7(), "bad_reference"),
        // One the kit already has is no exception.
        (film, "invalid_data"),
    ] {
        assert_eq!(code(&alm, set(studio, 1, wrong)).await, expected);
        let ops = new_kit(json!({ "iconAssetId": wrong }));
        assert_eq!(code(&alm, ops).await, expected);
    }
    alm.change(set(studio, 1, icon)).await;
}

#[sqlx::test]
async fn an_icon_changes_no_film() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let film = story.project;
    // Nobody has said that this picture may be used, and a film never shows it.
    let icon = picture(&alm, "icon", json!({ "rights": "blocked" })).await;
    let render = asset(&alm, "render.mp4", json!({ "rights": "cleared" })).await;
    let kit = make(&alm, "Whistle-Stop", 1, json!({})).await;
    let cut = Uuid::now_v7();
    let mut data = cut_data(json!([]), json!({}));
    data["renderAssetId"] = json!(render);
    data["status"] = json!("approved");
    alm.change(json!([
        create("cut", cut, Some(film), data),
        patch(film, 1, json!({ "brandId": kit })),
    ]))
    .await;
    let before = (alm.data(cut).await, alm.data(film).await);
    // The worker signs as an agent.
    let change = json!({ "id": Uuid::now_v7(), "label": "Icon", "ops": [
        patch(kit, 1, json!({ "iconAssetId": icon }))
    ]});
    ok::<Value>(alm.post_as("mini", "/api/changes", &change).await).await;
    assert_eq!((alm.data(cut).await, alm.data(film).await), before);

    let export = json!({ "cutId": cut, "audience": "public" });
    let found: Value = ok(alm.post("/api/exports/check", &export).await).await;
    assert_eq!(found["problems"], json!([]));
    // A kit takes its files along to a model, and not its icon.
    let job = json!({ "id": Uuid::now_v7(), "type": "crew", "projectId": film,
        "input": { "prompt": "", "context": { "here": kit } } });
    ok::<Value>(alm.post("/api/jobs", &job).await).await;
}

#[sqlx::test]
async fn owner_sends_for_an_icon() {
    const PAGE: &str = "https://whistle-stop.example/press?x=1";
    let alm = Alm::start().await;
    let film = alm.project().await;
    let studio = make(&alm, "ALM", 1, json!({})).await;
    let mill = make(&alm, "Mill", 1, json!({ "workspace": "private" })).await;
    let gone = make(&alm, "Gone", 1, json!({})).await;
    alm.change(json!([delete(gone, 1)])).await;
    let job = |project: Option<Uuid>, input: Value| json!({ "id": Uuid::now_v7(), "type": "icon", "projectId": project, "input": input });
    let look = |kit: Uuid, url: &str| json!({ "brandId": kit, "url": url });
    for (project, input, expected) in [
        (Some(film), look(studio, PAGE), "invalid_data"),
        (None, look(film, PAGE), "bad_reference"),
        (None, look(gone, PAGE), "bad_reference"),
        (None, look(Uuid::now_v7(), PAGE), "bad_reference"),
        (None, json!({ "brandId": studio }), "invalid_data"),
        (None, look(studio, ""), "invalid_data"),
        (None, look(studio, "whistle-stop.example"), "invalid_data"),
        (None, look(studio, "file:///etc/passwd"), "invalid_data"),
        (None, look(studio, "javascript:alert(1)"), "invalid_data"),
        (None, look(studio, "https://"), "invalid_data"),
        (None, look(studio, "https:///press"), "invalid_data"),
        (None, look(studio, "https://a b.example"), "invalid_data"),
    ] {
        let refused = alm.post("/api/jobs", &job(project, input.clone())).await;
        assert_eq!(refusal(refused).await.0, expected, "{input}");
    }

    // Only the director types an address. An agent could be told one by a page it reads.
    let asked = job(None, look(studio, PAGE));
    let refused = alm.post_as("scout", "/api/jobs", &asked).await;
    assert_eq!(refusal(refused).await.0, "owner_decides");
    let agent = Agent::connect(&alm, "producer").await;
    let input = json!({ "projectId": film, "type": "icon", "input": look(studio, PAGE) });
    agent.no("start_job", input).await;

    for kit in [studio, mill] {
        let wanted = job(None, look(kit, PAGE));
        for _ in 0..2 {
            ok::<Value>(alm.post("/api/jobs", &wanted).await).await;
        }
        let claimed = claim(&alm, "mini", &["icon"]).await.unwrap();
        assert_eq!(claimed["job"]["id"], wanted["id"]);
        assert_eq!(claimed["job"]["data"]["input"], look(kit, PAGE));
        let done = json!({ "lease": claimed["lease"], "status": "succeeded",
            "result": { "assetId": Uuid::now_v7() } });
        let path = format!("/api/worker/jobs/{}", wanted["id"].as_str().unwrap());
        ok::<Value>(alm.post(&path, &done).await).await;
    }
    assert!(claim(&alm, "mini", &["icon"]).await.is_none());
}

#[sqlx::test]
async fn private_work_is_kept_like_any_other_and_goes_nowhere() {
    let alm = Alm::start().await;
    let marked = json!({ "workspace": "private" });
    let film = alm.project_in("private").await;
    let plan = asset(&alm, "plan.png", marked.clone()).await;
    let mill = make(
        &alm,
        "Mill",
        1,
        json!({ "workspace": "private", "logoAssetIds": [plan] }),
    )
    .await;
    let studio = make(&alm, "ALM", 1, json!({ "logoAssetIds": [plan] })).await;
    let ours = alm.project().await;
    let crew = |film: Uuid, context: Value| {
        json!({ "id": Uuid::now_v7(), "type": "crew", "projectId": film,
            "input": { "prompt": "", "context": context } })
    };
    for (film, kit) in [(film, studio), (ours, mill)] {
        // Nothing keeps the two apart on this machine.
        let made_with = json!({ "brandId": kit, "coverAssetId": plan });
        alm.change(json!([patch(film, 1, made_with)])).await;
        for context in [json!({ "kit": kit, "file": plan }), json!({})] {
            let refused = refusal(alm.post("/api/jobs", &crew(film, context)).await).await;
            assert_eq!(refused.0, "private_workspace");
        }
    }
    let agent = Agent::connect(&alm, "producer").await;
    for (tool, about) in [
        ("read_project", json!({ "projectId": ours })),
        ("read_project", json!({ "projectId": film })),
        ("history", json!({ "id": mill })),
    ] {
        let no = agent.no(tool, about).await;
        assert!(no.contains("Private workspace"), "{no}");
    }
    let found = agent.ok("find", json!({ "query": "Mill" })).await;
    assert!(!found.contains("Mill"), "{found}");

    // The director may decide otherwise, and then it is like any other.
    alm.change(json!([patch(film, 2, json!({ "workspace": "studio" }))]))
        .await;
    agent.ok("read_project", json!({ "projectId": film })).await;
    ok::<Value>(alm.post("/api/jobs", &crew(film, json!({}))).await).await;
}
