use alm_protocol::SearchResults;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use crate::harness::{Alm, character_data, create, note_data, ok, patch};

async fn find(alm: &Alm, query: &str) -> SearchResults {
    ok(alm.get(&format!("/api/search?{query}")).await).await
}

#[sqlx::test]
async fn search_finds_words_wherever_they_are(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let (gail, note) = (Uuid::now_v7(), Uuid::now_v7());
    let mut person = character_data("Gail", "fictional");
    person["description"] = json!("Always at the window");
    let mut body = note_data("queued", "owner");
    body["body"] = json!("The window is too bright");
    alm.change(json!([
        create("character", gail, None, person),
        create("note", note, Some(story.project), body),
    ]))
    .await;
    let found = find(&alm, "q=window").await.results;
    // The project is called The Window, so it comes first.
    assert_eq!(found[0].id, story.project);
    assert_eq!(found.len(), 3);
    // A keyboard's quote finds the script's.
    let line = find(&alm, "q=it's%20TEN").await.results;
    assert_eq!(
        (line[0].id, line[0].text.as_str()),
        (story.beat, "It’s ten p.m.")
    );
    assert!(find(&alm, "q=100%25").await.results.is_empty());
    alm.change(json!([patch(
        story.beat,
        1,
        json!({ "alternates": [{ "id": "a", "text": "Quarter past nine",
            "author": { "type": "agent", "name": "scout" } }] })
    )]))
    .await;
    assert_eq!(find(&alm, "q=quarter").await.results.len(), 1);
    assert!(find(&alm, "q=scout").await.results.is_empty());
}

/// The milliseconds the database counts for a search, the best of five. On a busy machine the server
/// and the test wait for their turn too, and that says nothing about the search.
async fn time_in_database(alm: &Alm, words: &[&str]) -> f64 {
    let patterns: Vec<String> = words.iter().map(|word| format!("%{word}%")).collect();
    let explain = format!(
        "explain (analyze, timing off, format json) {}",
        alm_api::SEARCH
    );
    let mut best = f64::MAX;
    for _ in 0..5 {
        let plan: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(explain.as_str()))
            .bind(&patterns)
            .bind(None::<Uuid>)
            .bind(format!("{}%", words[0]))
            .bind(&patterns[0])
            .bind(50_i64)
            .fetch_one(&alm.pool)
            .await
            .unwrap();
        let took = |what: &str| plan[0][what].as_f64().unwrap();
        best = best.min(took("Planning Time") + took("Execution Time"));
    }
    best
}

#[sqlx::test]
async fn five_thousand_assets_take_under_200_ms(pool: PgPool) {
    let alm = Alm::start(pool).await;
    sqlx::query(
        "insert into entities
             (id, kind, project_id, rev, seq, data, deleted, updated_at, updated_by)
         select gen_random_uuid(), 'asset', null, 1, 0, jsonb_build_object(
                 'name', 'shot-' || n || '-kitchen.mp4', 'tags', jsonb_build_array('b-roll', 'take'),
                 'rightsNote', repeat('licensed for the web ', 10)),
             false, now(), '{\"type\": \"owner\", \"name\": \"Director\"}'
         from generate_series(1, 5000) as n",
    )
    .execute(&alm.pool)
    .await
    .unwrap();
    for words in [
        &["kitchen"][..],
        &["shot-4999"],
        &["licensed", "b-roll"],
        &["nothing-like-it"],
    ] {
        let took = time_in_database(&alm, words).await;
        println!("{words:?}: {took:.0} ms");
        assert!(took < 200.0, "{words:?} took {took:.0} ms");
    }
    assert_eq!(find(&alm, "q=shot-4999").await.results.len(), 1);
}

#[sqlx::test]
async fn a_project_search_stays_in_the_project(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    alm.project().await;
    let (gail, cut) = (Uuid::now_v7(), Uuid::now_v7());
    let mut person = character_data("Gail", "fictional");
    person["wardrobe"] = json!("Red velvet apron");
    person["mannerisms"] = json!("Taps the glass");
    alm.change(json!([
        create("character", gail, None, person),
        create(
            "cut",
            cut,
            Some(story.project),
            json!({
                "name": "Rough", "number": 1, "status": "draft", "basis": {},
                "sections": [{ "type": "card", "id": "a", "frames": 24, "template": "title",
                    "text": { "slotname": "Tuesday night" } }],
                "mix": { "tracks": [], "scores": [], "duckDb": -12, "targetLufs": -16 },
                "format": { "width": 1920, "height": 1080, "fps": 24 }
            })
        ),
        patch(story.scene, 1, json!({ "title": "It’s over" })),
        patch(story.beat, 1, json!({ "line": "it’s it’s" })),
    ]))
    .await;
    let inside = |query: &str| format!("q={query}&project={}", story.project);
    let windows = find(&alm, &inside("window")).await.results;
    assert_eq!(windows.len(), 1);
    assert_eq!(windows[0].id, story.project);
    for words in ["velvet", "taps"] {
        assert_eq!(find(&alm, &inside(words)).await.results[0].id, gail);
    }
    assert_eq!(find(&alm, &inside("tuesday")).await.results[0].id, cut);
    assert!(find(&alm, &inside("slotname")).await.results.is_empty());
    // A curly quote in a name doesn't lose its place at the top.
    assert_eq!(find(&alm, &inside("it's")).await.results[0].id, story.scene);
}
