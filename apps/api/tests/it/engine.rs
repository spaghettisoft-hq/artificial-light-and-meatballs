//! The ALM Engine works on this machine for nothing, and nothing gets out or costs money under its name.

use alm_api::db::Id;
use alm_protocol::Entities;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::harness::{Alm, create, delete, ok, patch, refusal, scene_data, shot_data};
use crate::jobs::wait_for;
use crate::media::upload_as;
use crate::provider::claim;

const GOOD: &str = include_str!("../../../../fixtures/engine/good.json");
const TYPES: [&str; 4] = ["previs", "postfx", "inspect", "audio"];

/// One whole input of each type.
fn whole(r#type: &str) -> Value {
    let good: Value = serde_json::from_str(GOOD).unwrap();
    let jobs = good["jobs"].as_array().unwrap();
    let job = jobs.iter().rev().find(|job| job["type"] == r#type);
    job.unwrap()["input"].clone()
}

fn job(r#type: &str, project: Uuid, input: &Value) -> Value {
    json!({ "id": Uuid::now_v7(), "type": r#type, "projectId": project, "input": input })
}

async fn count(alm: &Alm, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql)
        .fetch_one(&alm.db.reader)
        .await
        .unwrap()
}

async fn jobs(alm: &Alm) -> i64 {
    count(alm, "select count(*) from entities where kind = 'job'").await
}

#[sqlx::test]
async fn its_work_is_done_here_for_nothing_whatever_film_it_is_for() {
    let alm = Alm::start().await;
    for workspace in ["studio", "private"] {
        let project = alm.project_in(workspace).await;
        for r#type in TYPES {
            let asked = job(r#type, project, &whole(r#type));
            let made: Entities = ok(alm.post("/api/jobs", &asked).await).await;
            let id = made.entities[0].id;
            let claimed = claim(&alm, "mini", &[r#type]).await.expect(r#type);
            assert_eq!(claimed["job"]["id"], json!(id));
            // Nobody may be asked, except for the model here that the job names.
            let local = match r#type {
                "inspect" => json!({ "provider": "ollama" }),
                _ => json!({}),
            };
            assert_eq!(claimed["local"], local, "{type} in {workspace}");
            let path = format!("/api/worker/jobs/{id}");
            let mut done =
                json!({ "lease": claimed["lease"], "status": "succeeded", "result": {} });
            if r#type == "postfx" {
                // Nothing, half an answer or one that contradicts itself doesn't end it.
                let lost = json!({ "fxStackHash": "ab".repeat(32), "lowConfidenceFrames": [3] });
                for wrong in [
                    json!({}),
                    json!({ "fxStackHash": "ab".repeat(32) }),
                    json!({ "fxStackHash": "ab".repeat(32), "lowConfidenceFrames": [3], "assetId": null }),
                    json!({ "fxStackHash": "ab".repeat(32), "lowConfidenceFrames": [3], "costCenticredits": 0 }),
                ] {
                    done["result"] = wrong;
                    let (code, why) = refusal(alm.post_as("mini", &path, &done).await).await;
                    assert_eq!(code, "invalid_data", "{why}");
                }
                done["result"] = lost;
            }
            if r#type == "audio" {
                // A file or its beats, and nothing in between.
                for wrong in [json!({}), json!({ "bpm": 120, "confidence": 1 })] {
                    done["result"] = wrong;
                    let (code, why) = refusal(alm.post_as("mini", &path, &done).await).await;
                    assert_eq!(code, "invalid_data", "{why}");
                }
                done["result"] = json!({ "bpm": 120, "beatsSec": [0.5, 1], "confidence": 1 });
            }
            ok::<Value>(alm.post_as("mini", &path, &done).await).await;
            assert_eq!(wait_for(&alm, id, "succeeded").await.get("paid"), None);
        }
    }
}

#[sqlx::test]
async fn nothing_outside_and_nothing_paid_starts_as_its_work() {
    let alm = Alm::start().await;
    let films = [
        alm.project_in("studio").await,
        alm.project_in("private").await,
    ];
    let recipe = |provider: &str| json!({ "provider": provider, "model": "m", "prompt": "", "params": {}, "referenceAssetIds": [] });
    let sneaky = [
        json!({ "recipe": recipe("fal") }),
        json!({ "recipe": recipe("codex") }),
        json!({ "recipe": {} }),
        json!({ "provider": "higgsfield" }),
        json!({ "provider": "nobody" }),
        json!({ "provider": null }),
        json!({ "settings": { "writers": ["anthropic-api"], "editor": "openai-api" } }),
        json!({ "settings": {} }),
        json!({ "deeper": [{ "recipe": recipe("fal") }] }),
        json!({ "costCenticredits": 1 }),
        json!({ "costCenticredits": "0" }),
        json!({ "costCenticredits": null }),
        json!({ "deeper": [{ "costCenticredits": null }] }),
    ];
    for project in films {
        for r#type in TYPES {
            for more in &sneaky {
                let mut input = whole(r#type);
                let fields = input.as_object_mut().unwrap();
                fields.extend(more.as_object().unwrap().clone());
                let asked = job(r#type, project, &input);
                let by_him = refusal(alm.post("/api/jobs", &asked).await).await;
                let by_agent = refusal(alm.post_as("scout", "/api/jobs", &asked).await).await;
                assert_eq!(
                    by_him.0, "needs_approval",
                    "{type} with {more}: {}",
                    by_him.1
                );
                assert_eq!(by_agent.0, "needs_approval", "{type} with {more}");
            }
            // Settings that stay here are still no part of it, and neither is half an input.
            let local = json!({ "settings": { "writers": ["ollama"], "editor": "ollama" } });
            for input in [local, json!({})] {
                let asked = job(r#type, project, &input);
                let (code, why) = refusal(alm.post("/api/jobs", &asked).await).await;
                assert_eq!(code, "invalid_data", "{why}");
            }
        }
    }
    assert_eq!(jobs(&alm).await, 0, "nothing was queued");
    assert_eq!(count(&alm, "select count(*) from metered_charges").await, 0);
}

/// Such as one that a broken release let in. The worker never gets to see it.
#[sqlx::test]
async fn a_waiting_job_that_names_somebody_outside_never_goes_out() {
    let alm = Alm::start().await;
    // Where the settings of a private film would have been put right for any other job.
    for (workspace, names) in [
        ("studio", json!({ "recipe": { "provider": "fal" } })),
        ("studio", json!({ "costCenticredits": 40 })),
        ("private", json!({ "settings": { "editor": "openai-api" } })),
    ] {
        let project = alm.project_in(workspace).await;
        let asked = job("previs", project, &whole("previs"));
        let made: Entities = ok(alm.post("/api/jobs", &asked).await).await;
        let id = made.entities[0].id;
        sqlx::query(
            "update entities set data = json_set(data, '$.input', json_patch(data -> 'input', $2))
             where id = $1",
        )
        .bind(Id(id))
        .bind(names.to_string())
        .execute(&alm.db.writer)
        .await
        .unwrap();
        assert!(claim(&alm, "mini", &["previs"]).await.is_none(), "{names}");
        let failed = wait_for(&alm, id, "failed").await;
        let error = failed["error"].as_str().unwrap();
        assert!(error.starts_with("A previs job"), "{error}");
    }
}

/// Even if a corrupted row carries payment state, a local engine job is never handed out and its payment state stays intact.
#[sqlx::test]
async fn a_waiting_engine_job_with_payment_state_is_never_claimed() {
    let alm = Alm::start().await;
    let project = alm.project_in("studio").await;
    let cases = TYPES
        .into_iter()
        .flat_map(|one| ["reserved", "submitted"].map(|state| (one, state)));
    for (r#type, state) in cases {
        let asked = job(r#type, project, &whole(r#type));
        let made: Entities = ok(alm.post("/api/jobs", &asked).await).await;
        let id = made.entities[0].id;
        let paid = json!({
            "approvalId": Uuid::now_v7(),
            "provider": "fal",
            "model": "reel",
            "quoteCenticredits": 40,
            "reservedCenticredits": 40,
            "state": state
        });
        sqlx::query("update entities set data = json_set(data, '$.paid', json($2)) where id = $1")
            .bind(Id(id))
            .bind(paid.to_string())
            .execute(&alm.db.writer)
            .await
            .unwrap();
        assert!(
            claim(&alm, "mini", &[r#type]).await.is_none(),
            "{type}, {state}"
        );
        let stored: String = sqlx::query_scalar("select data from entities where id = $1")
            .bind(Id(id))
            .fetch_one(&alm.db.reader)
            .await
            .unwrap();
        let stored: Value = serde_json::from_str(&stored).unwrap();
        assert_eq!(stored["status"], json!("queued"), "{type}, {state}");
        assert_eq!(stored["paid"]["state"], json!(state), "{type}, {state}");
    }
}

/// He turns his shot, the worker puts a clip on it, and once he has approved the scene nobody changes any of it.
#[sqlx::test]
async fn a_scene_in_3d_keeps_what_he_turned_and_stays_as_he_approved_it() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let spec = whole("previs")["spec"].clone();
    let mut previs = json!({ "mode": "previs-3d", "spec": spec, "diagnostics": [] });
    // Its picture isn't in ALM.
    let (code, _) = alm
        .refused(json!([patch(story.scene, 1, json!({ "previs": previs }))]))
        .await;
    assert_eq!(code, "bad_reference");
    let mut wide = json!({ "version": 1, "assets": [], "shot": { "width": 640, "height": 360, "fps": 24.0,
        "frames": 24, "framing": { "size": "WS", "lens": 24.0, "move": "orbit" } } });
    previs["spec"] = wide.clone();
    alm.change(json!([patch(story.scene, 1, json!({ "previs": previs }))]))
        .await;
    assert_eq!(alm.data(story.scene).await["previs"], previs);

    let mut broken = previs.clone();
    broken["spec"]["shot"]["framing"]["lens"] = json!(12);
    let ops = json!([patch(story.scene, 2, json!({ "previs": broken }))]);
    assert_eq!(alm.refused(ops).await.0, "invalid_data");

    // The worker's word about it lands on top of his next step, and undoing that step leaves it there.
    wide["shot"]["framing"]["lens"] = json!(85.0);
    let turned = Uuid::now_v7();
    let mut long = previs.clone();
    long["spec"] = wide;
    let body = json!({ "id": turned, "label": "Turn", "ops": [patch(story.scene, 2, json!({ "previs": long }))] });
    ok::<Entities>(alm.post("/api/changes", &body).await).await;
    long["mark"] = json!("a-mark");
    let body = json!({ "id": Uuid::now_v7(), "label": "Film", "ops": [patch(story.scene, 3, json!({ "previs": long }))] });
    ok::<Entities>(alm.post_as("mini", "/api/changes", &body).await).await;
    ok::<Entities>(alm.revert(turned).await).await;
    previs["mark"] = json!("a-mark");
    assert_eq!(alm.data(story.scene).await["previs"], previs);

    alm.change(json!([patch(
        story.scene,
        5,
        json!({ "status": "approved" })
    )]))
    .await;
    let approved = alm.data(story.scene).await;
    let body = json!({ "id": Uuid::now_v7(), "label": "Film", "ops": [patch(story.scene, 6, json!({ "previs": long }))] });
    let by_worker = refusal(alm.post_as("mini", "/api/changes", &body).await).await;
    let by_him = refusal(alm.post("/api/changes", &body).await).await;
    assert_eq!(
        (by_worker.0, by_him.0),
        ("locked".to_owned(), "locked".to_owned())
    );
    assert_eq!(alm.data(story.scene).await, approved);
}

/// What he approved plays and is made from these files, so they stay as long as the approval does.
#[sqlx::test]
async fn an_agent_never_takes_a_file_out_of_an_approved_scene_in_3d() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let mut files = Vec::new();
    for name in ["color", "clay", "depth", "first", "second", "picture"] {
        files.push(upload_as(&alm, "scout", name.as_bytes()).await);
    }
    let spec = json!({ "version": 1, "shot": { "width": 640, "height": 360, "fps": 24.0, "frames": 24, "framing": {} },
        "assets": [{ "id": "art", "name": "Art", "source": { "type": "picture", "assetId": files[5] }, "position": [0.0, 1.0, 0.0] }] });
    let previs = json!({ "mode": "previs-3d", "spec": spec, "assetId": files[0], "clayAssetId": files[1],
        "depthAssetId": files[2], "keyframeAssetIds": [files[3], files[4]], "keyframeFrames": [0, 12] });
    let mut data = scene_data();
    data["previs"] = previs;
    data["order"] = json!("a5");
    let scene = Uuid::now_v7();
    alm.change(json!([create("scene", scene, Some(story.project), data)]))
        .await;
    let revision = async |id: Uuid| {
        let sql = "select rev from entities where id = $1";
        let rev: i64 = sqlx::query_scalar(sql)
            .bind(Id(id))
            .fetch_one(&alm.db.reader)
            .await
            .unwrap();
        rev
    };
    let takes_out = async |id: Uuid| {
        let ops = json!([delete(id, revision(id).await)]);
        let body = json!({ "id": Uuid::now_v7(), "label": "Tidy", "ops": ops });
        alm.post_as("scout", "/api/changes", &body).await
    };
    // The undo of a step that made a file is one more way to delete it.
    let made: String = sqlx::query_scalar(
        "select changes.id from changes join revisions on revisions.seq = changes.seq
         where entity_id = $1 order by rev limit 1",
    )
    .bind(Id(files[0]))
    .fetch_one(&alm.db.reader)
    .await
    .unwrap();
    alm.change(json!([patch(scene, 1, json!({ "status": "approved" }))]))
        .await;
    for file in &files {
        assert_eq!(refusal(takes_out(*file).await).await.0, "owner_decides");
    }
    let undo = json!({ "id": Uuid::now_v7() });
    let path = format!("/api/changes/{made}/revert");
    let (code, why) = refusal(alm.post_as("scout", &path, &undo).await).await;
    assert_eq!(code, "owner_decides", "{why}");
    // Once it is open again they are files like any other.
    alm.change(json!([patch(scene, 2, json!({ "status": "revise" }))]))
        .await;
    ok::<Entities>(takes_out(files[0]).await).await;
}

/// A scene is filmed for its own film.
#[sqlx::test]
async fn a_scene_of_another_film_is_not_filmed() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let other = alm.project().await;
    let mut input = whole("previs");
    input["sceneId"] = json!(story.scene);
    let asked = job("previs", other, &input);
    let (code, _) = refusal(alm.post("/api/jobs", &asked).await).await;
    assert_eq!(code, "bad_reference");
    let asked = job("previs", story.project, &input);
    ok::<Entities>(alm.post("/api/jobs", &asked).await).await;
}

/// Effects are for a take of their own film, and nothing in them is a way to somebody outside, however it is called.
#[sqlx::test]
async fn effects_stay_with_their_film_and_name_nobody() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let other = alm.project().await;
    let good: Value = serde_json::from_str(GOOD).unwrap();
    let find = |what: &str| {
        let jobs = good["jobs"].as_array().unwrap();
        let job = jobs.iter().find(|job| job["what"] == what);
        job.unwrap()["input"].clone()
    };
    let mut input = find("one effect");
    let shot = Uuid::now_v7();
    let data = shot_data(story);
    alm.change(json!([create("shot", shot, Some(story.project), data)]))
        .await;
    input["shotId"] = json!(shot);
    let asked = job("postfx", other, &input);
    let (code, _) = refusal(alm.post("/api/jobs", &asked).await).await;
    assert_eq!(code, "bad_reference");
    let asked = job("postfx", story.project, &input);
    ok::<Entities>(alm.post("/api/jobs", &asked).await).await;

    // A number that a shader gets can have any name but one that says who does it.
    let mut shader = find("an effect stack with everything");
    for name in ["provider", "vendor", "engine", "costCenticredits"] {
        shader["stack"]["nodes"][5]["uniforms"] = json!({ name: 1 });
        let asked = job("postfx", story.project, &shader);
        let (code, _) = refusal(alm.post("/api/jobs", &asked).await).await;
        assert_eq!(code, "needs_approval", "{name}");
    }
    shader["stack"]["nodes"][5]["uniforms"] = json!({ "speed": 1 });
    shader["range"] = Value::Null;
    let asked = job("postfx", story.project, &shader);
    let (code, why) = refusal(alm.post("/api/jobs", &asked).await).await;
    assert_eq!(code, "invalid_data", "{why}");
}

/// Before the shoot, every scene of a film is looked at here, by nobody or by a model on this machine.
#[sqlx::test]
async fn a_rough_cut_is_checked_here_for_its_own_film() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let other = alm.project().await;
    for (input, local) in [
        (json!({ "sceneIds": [story.scene] }), json!({})),
        (
            json!({ "sceneIds": [story.scene], "provider": "lmstudio" }),
            json!({ "provider": "lmstudio" }),
        ),
    ] {
        let asked = job("inspect", other, &input);
        let (code, _) = refusal(alm.post("/api/jobs", &asked).await).await;
        assert_eq!(code, "bad_reference");
        let asked = job("inspect", story.project, &input);
        ok::<Entities>(alm.post("/api/jobs", &asked).await).await;
        let claimed = claim(&alm, "mini", &["inspect"]).await.unwrap();
        assert_eq!(claimed["local"], local);
        assert_eq!(claimed["job"]["data"].get("paid"), None);
    }
    for provider in ["claude", "openai", "fal", "nobody"] {
        let input = json!({ "sceneIds": [story.scene], "provider": provider });
        let asked = job("inspect", story.project, &input);
        let (code, _) = refusal(alm.post("/api/jobs", &asked).await).await;
        assert_eq!(code, "needs_approval", "{provider}");
    }
    assert_eq!(count(&alm, "select count(*) from metered_charges").await, 0);
}

/// Whether a yes is needed, and who may be copied, for each kind of job that can do that.
#[sqlx::test]
async fn nobody_is_copied_without_a_yes_and_never_from_what_is_blocked_silent_or_private() {
    let alm = Alm::start().await;
    let studio = alm.project_in("studio").await;
    let private = alm.project_in("private").await;
    let file = async |name: &str, more: Value| {
        let mut data = asset(&alm, name).await;
        data.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        let id = Uuid::now_v7();
        put(&alm, id, &data).await;
        id
    };
    let voice = file("voice.wav", json!({})).await;
    let blocked = file("blocked.wav", json!({ "rights": "blocked" })).await;
    let silent = file(
        "silent.mp4",
        json!({ "silentOnly": true, "media": "video" }),
    )
    .await;
    let own = file("own.wav", json!({ "workspace": "private" })).await;
    let picture = file("picture.png", json!({ "media": "image" })).await;
    let cut_out = file("cut-out.wav", json!({ "madeFrom": [blocked] })).await;
    let of_own = file("of-own.wav", json!({ "madeFrom": [own] })).await;
    let of_silent = file("of-silent.wav", json!({ "madeFrom": [silent] })).await;
    let far_from_silent = file("far.wav", json!({ "madeFrom": [picture, of_silent] })).await;
    let gone = Uuid::now_v7();
    let says = |id: Uuid, yes: Value| {
        let voice = json!({ "engine": "scratch", "voiceId": "af_heart", "speed": 1.0 });
        let mut line = json!({ "text": "Hello.", "voice": voice, "referenceAudio": id });
        let mut sound =
            json!({ "does": "sfx_text", "prompt": "Hello.", "controls": { "referenceAudio": id } });
        for input in [&mut line, &mut sound] {
            if !yes.is_null() {
                input["consentVerified"] = yes.clone();
            }
        }
        [("voice", line), ("audio", sound)]
    };
    for (r#type, input) in says(voice, Value::Null)
        .into_iter()
        .chain(says(voice, json!(false)))
    {
        let asked = job(r#type, studio, &input);
        for answer in [
            alm.post("/api/jobs", &asked).await,
            alm.post_as("scout", "/api/jobs", &asked).await,
        ] {
            assert_eq!(refusal(answer).await.0, "needs_consent", "{type}");
        }
    }
    for (what, id) in [
        ("blocked", blocked),
        ("silent", silent),
        ("private", own),
        ("a picture", picture),
        ("made from a blocked one", cut_out),
        ("made from a private one", of_own),
        ("made from a silent one", of_silent),
        ("made from a silent one long ago", far_from_silent),
        ("not there", gone),
    ] {
        for (r#type, input) in says(id, json!(true)) {
            let asked = job(r#type, studio, &input);
            let (code, why) = refusal(alm.post("/api/jobs", &asked).await).await;
            assert_eq!(
                code, "bad_reference",
                "{type} with one that is {what}: {why}"
            );
        }
    }
    // The files themselves are still looked at.
    let queued = "select count(*) from entities where kind = 'job' and data ->> 'type' <> 'derive'";
    assert_eq!(count(&alm, queued).await, 0, "nothing was queued");

    // What is private may be copied where it stays private, and there everything stays on this machine.
    for (film, id) in [(studio, voice), (private, voice), (private, own)] {
        for (r#type, input) in says(id, json!(true)) {
            let asked = job(r#type, film, &input);
            ok::<Entities>(alm.post("/api/jobs", &asked).await).await;
            let claimed = claim(&alm, "mini", &[r#type]).await.expect(r#type);
            assert_eq!(claimed["job"]["data"].get("paid"), None);
        }
    }

    // Somebody blocks it while the job waits, and the worker never gets to see it.
    for (r#type, input) in says(voice, json!(true)) {
        let asked = job(r#type, studio, &input);
        ok::<Entities>(alm.post("/api/jobs", &asked).await).await;
    }
    sqlx::query("update entities set data = json_set(data, '$.rights', 'blocked') where id = $1")
        .bind(Id(voice))
        .execute(&alm.db.writer)
        .await
        .unwrap();
    assert!(claim(&alm, "mini", &["voice", "audio"]).await.is_none());
    assert_eq!(count(&alm, "select count(*) from metered_charges").await, 0);
}

/// A clip that shows somebody real gets a new line only with their yes, however far back their photo is.
#[sqlx::test]
async fn a_real_persons_lips_move_only_with_a_yes() {
    let alm = Alm::start().await;
    let film = alm.project().await;
    let mut ids = Vec::new();
    for (name, more) in [
        (
            "photo.png",
            json!({ "media": "image", "photoOfPerson": true }),
        ),
        ("clip.mp4", json!({ "media": "video" })),
        ("line.wav", json!({})),
        ("drawn.mp4", json!({ "media": "video" })),
    ] {
        let mut data = asset(&alm, name).await;
        let fields = data.as_object_mut().unwrap();
        fields.extend(more.as_object().unwrap().clone());
        if name == "clip.mp4" {
            fields.insert("madeFrom".to_owned(), json!([ids[0]]));
        }
        let id = Uuid::now_v7();
        put(&alm, id, &data).await;
        ids.push(id);
    }
    let mut input = json!({ "does": "lipsync", "videoAssetId": ids[1], "audioAssetId": ids[2] });
    let refused = alm.post("/api/jobs", &job("audio", film, &input)).await;
    assert_eq!(refusal(refused).await.0, "needs_consent");
    input["consentVerified"] = json!(true);
    ok::<Entities>(alm.post("/api/jobs", &job("audio", film, &input)).await).await;
    let drawn = json!({ "does": "lipsync", "videoAssetId": ids[3], "audioAssetId": ids[2] });
    ok::<Entities>(alm.post("/api/jobs", &job("audio", film, &drawn)).await).await;
}

/// An agent can ask for a voice and for a sound, but never say for the director that somebody agreed.
#[sqlx::test]
async fn only_the_director_says_that_somebody_agreed() {
    let alm = Alm::start().await;
    let film = alm.project().await;
    let mut ids = Vec::new();
    for (name, media) in [("voice.wav", "audio"), ("clip.mp4", "video")] {
        let mut data = asset(&alm, name).await;
        data["media"] = json!(media);
        let id = Uuid::now_v7();
        put(&alm, id, &data).await;
        ids.push(id);
    }
    let voice = json!({ "engine": "scratch", "voiceId": "af_heart", "speed": 1.0 });
    let inside = json!({ "consentVerified": true });
    for (what, r#type, input) in [
        (
            "a voice to copy",
            "voice",
            json!({ "text": "Hello.", "voice": voice, "referenceAudio": ids[0], "consentVerified": true }),
        ),
        (
            "a yes about nobody",
            "voice",
            json!({ "text": "Hello.", "voice": voice, "consentVerified": true }),
        ),
        (
            "a yes in another place",
            "voice",
            json!({ "text": "Hello.", "voice": voice, "controls": inside }),
        ),
        (
            "a sound like somebody",
            "audio",
            json!({ "does": "sfx_text", "prompt": "Hum", "controls": { "referenceAudio": ids[0] }, "consentVerified": true }),
        ),
        (
            "lips",
            "audio",
            json!({ "does": "lipsync", "videoAssetId": ids[1], "audioAssetId": ids[0], "consentVerified": true }),
        ),
        (
            "music",
            "audio",
            json!({ "does": "music", "prompt": "A waltz", "consentVerified": true }),
        ),
    ] {
        let asked = job(r#type, film, &input);
        let answer = alm.post_as("scout", "/api/jobs", &asked).await;
        assert_eq!(answer.status(), 422, "{what}");
        assert_eq!(refusal(answer).await.0, "needs_owner", "{what}");
        if input.get("controls") != Some(&inside) {
            ok::<Entities>(alm.post("/api/jobs", &asked).await).await;
            // The same job again is still no agent's to ask for.
            let again = alm.post_as("scout", "/api/jobs", &asked).await;
            assert_eq!(refusal(again).await.0, "needs_owner", "{what}");
        }
    }
    // Without that word an agent asks for whatever it could before.
    let line = json!({ "text": "Hello.", "voice": voice });
    ok::<Entities>(
        alm.post_as("scout", "/api/jobs", &job("voice", film, &line))
            .await,
    )
    .await;
}

/// Every file that a job for sound works on is held to the same rules, whether or not somebody is copied.
#[sqlx::test]
async fn a_sound_job_works_only_on_files_that_are_free_for_it_however_far_back() {
    let alm = Alm::start().await;
    let studio = alm.project_in("studio").await;
    let private = alm.project_in("private").await;
    let file = async |name: &str, media: &str, more: Value| {
        let mut data = asset(&alm, name).await;
        data["media"] = json!(media);
        let fields = data.as_object_mut().unwrap();
        fields.extend(more.as_object().unwrap().clone());
        let id = Uuid::now_v7();
        put(&alm, id, &data).await;
        id
    };
    let music = file("music.wav", "audio", json!({})).await;
    let clip = file("clip.mp4", "video", json!({})).await;
    let picture = file("still.png", "image", json!({})).await;
    let mut odd = vec![
        ("a picture", picture, picture),
        ("not there", Uuid::now_v7(), Uuid::now_v7()),
    ];
    for (what, facts) in [
        ("blocked", json!({ "rights": "blocked" })),
        ("silent", json!({ "silentOnly": true })),
        ("private", json!({ "workspace": "private" })),
    ] {
        let first = file(&format!("{what}-first.mp4"), "video", facts).await;
        let second = file(
            &format!("{what}-second.png"),
            "image",
            json!({ "madeFrom": [first] }),
        )
        .await;
        let behind = json!({ "madeFrom": [music, second] });
        let sound = file(&format!("{what}-behind.wav"), "audio", behind.clone()).await;
        let seen = file(&format!("{what}-behind.mp4"), "video", behind).await;
        odd.push((what, first, first));
        odd.push((what, sound, seen));
    }
    let asked_of = |sound: Uuid, seen: Uuid| {
        [
            json!({ "does": "beats", "assetId": sound }),
            json!({ "does": "tempo", "assetId": sound, "tempo": 1.02 }),
            json!({ "does": "sfx_video", "videoAssetId": seen }),
            json!({ "does": "lipsync", "videoAssetId": seen, "audioAssetId": music }),
            json!({ "does": "lipsync", "videoAssetId": clip, "audioAssetId": sound }),
        ]
    };
    for (what, sound, seen) in odd {
        for input in asked_of(sound, seen) {
            let (code, why) =
                refusal(alm.post("/api/jobs", &job("audio", studio, &input)).await).await;
            assert_eq!(code, "bad_reference", "{what}, {input}: {why}");
            if what == "private" {
                ok::<Entities>(alm.post("/api/jobs", &job("audio", private, &input)).await).await;
                assert!(claim(&alm, "mini", &["audio"]).await.is_some(), "{input}");
            }
        }
    }
    let first = file("first.wav", "audio", json!({})).await;
    let from_it = json!({ "madeFrom": [first] });
    let sound = file("sound.wav", "audio", from_it.clone()).await;
    let seen = file("seen.mp4", "video", from_it).await;
    // Somebody blocks what they were made from while they wait, and nobody gets them.
    for input in asked_of(sound, seen) {
        ok::<Entities>(alm.post("/api/jobs", &job("audio", studio, &input)).await).await;
    }
    sqlx::query("update entities set data = json_set(data, '$.rights', 'blocked') where id = $1")
        .bind(Id(first))
        .execute(&alm.db.writer)
        .await
        .unwrap();
    assert!(claim(&alm, "mini", &["audio"]).await.is_none());
    let failed = "select count(*) from entities where kind = 'job' and data ->> 'type' = 'audio' and data ->> 'status' = 'failed'";
    assert_eq!(count(&alm, failed).await, 5);
}

/// A file as the server stores one, for a test that is only about what it says.
async fn asset(alm: &Alm, name: &str) -> Value {
    let id = upload_as(alm, "scout", name.as_bytes()).await;
    let mut data = alm.data(id).await;
    data["name"] = json!(name);
    data["media"] = json!("audio");
    data["rights"] = json!("cleared");
    data["sha256"] = json!(format!("{:064x}", Uuid::now_v7().as_u128()));
    data
}

/// Stores a file with facts that nobody could give it in one step.
async fn put(alm: &Alm, id: Uuid, data: &Value) {
    let sql = "insert into entities (id, kind, project_id, rev, seq, data, deleted, updated_at, updated_by)
        select $1, kind, project_id, rev, seq, $2, deleted, updated_at, updated_by
        from entities where kind = 'asset' limit 1";
    sqlx::query(sql)
        .bind(Id(id))
        .bind(data.to_string())
        .execute(&alm.db.writer)
        .await
        .unwrap();
}
