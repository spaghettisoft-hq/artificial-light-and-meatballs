use std::path::PathBuf;

use alm_api::import::Import;
use serde_json::{Value, json};
use sqlx::PgPool;

use crate::harness::{Alm, patch};

async fn import(alm: &Alm, storyboard: &str, movie: Option<&str>) -> String {
    let seed = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../seed/demo");
    let mut args = vec![seed.join(storyboard).display().to_string()];
    args.extend(["--to".to_owned(), alm.origin.clone()]);
    if let Some(movie) = movie {
        args.extend(["--movie".to_owned(), movie.to_owned()]);
    }
    Import::from_args(&args, None).unwrap().run().await.unwrap()
}

#[sqlx::test]
async fn importing_twice_keeps_the_directors_edits(pool: PgPool) {
    let alm = Alm::start(pool).await;
    import(&alm, "last-fork.storyboard.json", None).await;
    let studio = alm.sync("scope=studio").await;
    let project = studio.entities[0].id;
    let count = |all: &alm_protocol::Entities, kind: &str| {
        all.entities
            .iter()
            .filter(|entity| entity.kind.name() == kind)
            .count()
    };
    let scope = format!("scope=project&project={project}");
    let before = alm.sync(&scope).await;
    assert_eq!((count(&before, "scene"), count(&before, "cut")), (15, 1));

    let clockmaker = before
        .entities
        .iter()
        .find(|entity| entity.data.get("speaker") == Some(&json!("Clockmaker")));
    let clockmaker = clockmaker.unwrap();
    assert_eq!(
        clockmaker.data["line"],
        "And if you look at next winter, the line goes up again…"
    );
    alm.change(json!([patch(
        clockmaker.id,
        1,
        json!({ "line": "Next slide." })
    )]))
    .await;
    let seq = alm.sync(&scope).await.seq;

    import(&alm, "last-fork.storyboard.json", None).await;
    let after = alm.sync(&scope).await;
    assert_eq!(after.seq, seq);
    assert_eq!(after.entities.len(), before.entities.len());
    let kept = after
        .entities
        .iter()
        .find(|entity| entity.id == clockmaker.id)
        .unwrap();
    assert_eq!(kept.data["line"], "Next slide.");
}

#[sqlx::test]
async fn a_movie_becomes_the_cut_its_scenes_point_at(pool: PgPool) {
    let alm = Alm::start(pool).await;
    let movie = alm.folder.path().join("nine-oclock.mp4");
    // More than one part, so the upload has to loop.
    std::fs::write(&movie, vec![7; 9 * 1024 * 1024]).unwrap();
    let movie = movie.to_str().unwrap();
    import(&alm, "nine-oclock.storyboard.json", None).await;
    let first = import(&alm, "nine-oclock.storyboard.json", Some(movie)).await;
    let seq = alm.sync("scope=studio").await.seq;
    assert_eq!(
        first,
        import(&alm, "nine-oclock.storyboard.json", Some(movie)).await
    );
    assert_eq!(seq, alm.sync("scope=studio").await.seq);

    let studio = alm.sync("scope=studio").await;
    let asset = studio
        .entities
        .iter()
        .find(|entity| entity.kind.name() == "asset")
        .unwrap();
    assert_eq!(asset.data["origin"], "import");
    let project = asset.project_id.unwrap();
    let all = alm.sync(&format!("scope=project&project={project}")).await;
    let cut = all
        .entities
        .iter()
        .find(|entity| entity.kind.name() == "cut")
        .unwrap();
    assert_eq!(cut.data["renderAssetId"], json!(asset.id));
    assert_eq!(
        (cut.data["name"].as_str(), cut.data["number"].as_i64()),
        (Some("Cut 01"), Some(1))
    );
    let sections = cut.data["sections"].as_array().unwrap();
    assert_eq!(
        sections
            .iter()
            .map(|section| section["frames"].as_i64().unwrap())
            .sum::<i64>(),
        438
    );
    let sources: Vec<&Value> = all
        .entities
        .iter()
        .filter(|entity| entity.kind.name() == "scene")
        .map(|entity| &entity.data["source"])
        .collect();
    assert_eq!(sources.len(), 6);
    assert!(
        sources
            .iter()
            .all(|source| source["cutId"] == json!(cut.id))
    );
}
