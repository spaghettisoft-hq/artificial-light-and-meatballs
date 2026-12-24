//! What the director has seen of a film. It goes to every device and is no edit.

use alm_protocol::{Entities, Entity};
use reqwest::StatusCode;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use crate::events::Events;
use crate::harness::{Alm, create, delete, ok, patch, project_data, refusal};
use crate::mcp::Agent;

/// Sends an edit as somebody, and says which change it was.
async fn sent(alm: &Alm, agent: Option<&str>, ops: Value) -> (Uuid, Entities) {
    let id = Uuid::now_v7();
    let change = json!({ "id": id, "label": "Edit", "ops": ops });
    let answer = match agent {
        Some(agent) => alm.post_as(agent, "/api/changes", &change).await,
        None => alm.post("/api/changes", &change).await,
    };
    (id, ok(answer).await)
}

async fn look(alm: &Alm, film: Uuid, at: &str) -> Entity {
    let ops = json!([patch(film, 1, json!({ "seenAt": at }))]);
    alm.change(ops).await.entities.remove(0)
}

/// How a time looks on the wire.
fn updated(entity: &Entity) -> String {
    let entity = serde_json::to_value(entity).unwrap();
    entity["updatedAt"].as_str().unwrap().to_owned()
}

async fn history(alm: &Alm, film: Uuid) -> Vec<Value> {
    ok(alm.get(&format!("/api/entities/{film}/history")).await).await
}

#[sqlx::test]
async fn a_look_goes_everywhere_and_is_no_edit(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let film = story.project;
    let rename = json!([patch(film, 1, json!({ "title": "The Window" }))]);
    let before = sent(&alm, Some("scout"), rename).await.1.entities.remove(0);
    let was = history(&alm, film).await;
    let seq = alm.sync("scope=studio").await.seq;

    let newest = updated(&alm.read(film, story.beat).await.unwrap());
    let ops = json!([patch(film, 1, json!({ "seenAt": newest }))]);
    let look = json!({ "id": Uuid::now_v7(), "label": "Seen", "ops": ops });
    let first: Entities = ok(alm.post("/api/changes", &look).await).await;
    let seen = &first.entities[0];
    assert_eq!(first.seq, seq + 1);
    assert_eq!(seen.rev, before.rev + 1);
    assert_eq!(
        seen.data["seenAt"],
        json!(newest),
        "the same letters it copied"
    );
    assert_eq!(
        (&seen.updated_at, &seen.updated_by),
        (&before.updated_at, &before.updated_by)
    );
    let again: Entities = ok(alm.post("/api/changes", &look).await).await;
    assert_eq!(first, again);
    // Another device hears of it in a sync and as an event, with the same time and author.
    let news = alm.sync(&format!("scope=studio&since={seq}")).await;
    assert_eq!(news, first);
    let event = Events::open(&alm, seq).await.change().await;
    assert_eq!(event.entities, first.entities);

    assert_eq!(history(&alm, film).await, was);
    let agent = Agent::connect(&alm, "scout").await;
    let told = agent.ok("history", json!({ "id": film })).await;
    assert!(
        told.contains("Edit by scout") && !told.contains("Seen"),
        "{told}"
    );

    // An edit leaves it alone, and says so in its answer.
    let edited = alm
        .change(json!([patch(film, 2, json!({ "title": "The Door" }))]))
        .await;
    assert_eq!(edited.entities[0].data["seenAt"], json!(newest));
    assert_ne!(edited.entities[0].updated_at, before.updated_at);
    let latest = &history(&alm, film).await[0];
    assert_eq!(latest["before"], json!(before.data));

    // The release before this one refuses a field it doesn't know, in the film and in its past.
    let holds: i64 = sqlx::query_scalar(
        "select count(*) from (select data from entities union all select data from revisions) as all_data
         where data ? 'seenAt'",
    )
    .fetch_one(&alm.pool)
    .await
    .unwrap();
    assert_eq!(holds, 0);
}

#[sqlx::test]
async fn a_look_never_goes_back(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let film = alm.project().await;
    let seen = look(&alm, film, "2026-12-22T10:00:00.5Z").await;
    let seq = alm.sync("scope=studio").await.seq;
    for older in [
        "2026-12-22T09:00:00Z",
        "2026-12-22T10:00:00.5Z",
        "2026-12-22T11:00:00+02:00",
    ] {
        assert_eq!(look(&alm, film, older).await, seen, "{older}");
    }
    assert_eq!(alm.sync("scope=studio").await.seq, seq);
    // Later by the clock, though its letters sort before.
    let later = look(&alm, film, "2026-12-22T10:00:00.52+00:00").await;
    assert_eq!(later.data["seenAt"], "2026-12-22T10:00:00.52Z");
    // Two in one change are one step.
    let twice = json!([
        patch(film, 1, json!({ "seenAt": "2026-12-22T12:00:00Z" })),
        patch(film, 1, json!({ "seenAt": "2026-12-22T11:00:00Z" })),
    ]);
    let twice = &alm.change(twice).await.entities[0];
    assert_eq!(twice.rev, later.rev + 1);
    assert_eq!(twice.data["seenAt"], "2026-12-22T12:00:00Z");
}

#[sqlx::test]
async fn a_look_never_stands_in_the_way(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let film = Uuid::now_v7();
    let made = json!([create("project", film, None, project_data("studio"))]);
    let (made, _) = sent(&alm, None, made).await;
    let title = |answer: &Entities| answer.entities[0].data["title"].clone();
    let old = title(&alm.sync("scope=studio").await);
    let rename = json!([patch(film, 1, json!({ "title": "The Window" }))]);
    let (renamed, _) = sent(&alm, None, rename).await;

    look(&alm, film, "2026-12-22T10:00:00Z").await;
    let undone: Entities = ok(alm.revert(renamed).await).await;
    assert_eq!(title(&undone), old);
    assert_eq!(undone.entities[0].data["seenAt"], "2026-12-22T10:00:00Z");

    // The phone deletes it from before the look on the Mac.
    let rev = undone.entities[0].rev;
    look(&alm, film, "2026-12-22T11:00:00Z").await;
    let (gone, answer) = sent(&alm, None, json!([delete(film, rev)])).await;
    assert!(answer.entities[0].deleted);
    // One that comes after the delete says nothing and brings nothing back.
    let late = look(&alm, film, "2026-12-22T12:00:00Z").await;
    assert_eq!(late, answer.entities[0]);

    let back: Entities = ok(alm.revert(gone).await).await;
    assert!(!back.entities[0].deleted);
    assert_eq!(back.entities[0].data["seenAt"], "2026-12-22T11:00:00Z");
    look(&alm, film, "2026-12-22T12:00:00Z").await;
    let unmade: Entities = ok(alm.revert(made).await).await;
    assert!(unmade.entities[0].deleted);
}

#[sqlx::test]
async fn only_owner_sees_and_he_says_nothing_else_with_it(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let story = alm.story().await;
    let film = story.project;
    let at = "2026-12-22T10:00:00Z";
    let seen = patch(film, 1, json!({ "seenAt": at }));

    let change = json!({ "id": Uuid::now_v7(), "label": "Seen", "ops": [seen] });
    let answer = alm.post_as("scout", "/api/changes", &change).await;
    assert_eq!(refusal(answer).await.0, "owner_decides");

    let mut born = project_data("studio");
    born["seenAt"] = json!(at);
    for ops in [
        json!([patch(
            film,
            1,
            json!({ "seenAt": at, "title": "The Window" })
        )]),
        json!([seen, patch(story.beat, 1, json!({ "line": "Ten." }))]),
        json!([seen, delete(film, 1)]),
        json!([create("project", Uuid::now_v7(), None, born)]),
        json!([patch(film, 1, json!({ "seenAt": null }))]),
        json!([patch(film, 1, json!({ "seenAt": "yesterday" }))]),
    ] {
        assert_eq!(alm.refused(ops.clone()).await.0, "invalid_data", "{ops}");
    }
    for other in [story.beat, Uuid::now_v7()] {
        let ops = json!([patch(other, 1, json!({ "seenAt": at }))]);
        assert_eq!(alm.refused(ops).await.0, "not_found");
    }
    let film = alm.read(film, film).await.unwrap();
    assert_eq!((film.rev, film.data.get("seenAt")), (1, None));
    let status = alm.get("/api/sync?scope=studio").await.status();
    assert_eq!(status, StatusCode::OK);
}
