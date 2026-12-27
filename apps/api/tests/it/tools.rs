//! The programs and models on this computer. No test here installs one, and each has a tools folder of its own.

use std::path::PathBuf;

use reqwest::{Method, Response, StatusCode};
use serde_json::{Value, json};

use crate::events::Events;
use crate::harness::{Alm, ok, refusal};

const SUM: &str = "0b7ef2a4ea1b2b7ce9e4d9b4a6c55a5ab2c1f7ee1a0f3d6b8f3c4d2e1a0b9c8d";

fn folder(alm: &Alm) -> PathBuf {
    alm.folder.path().join("tools")
}

/// Adds two models of the director's own, and some that nobody could use.
fn add_models(alm: &Alm) {
    let file = |path: &str| json!({ "path": path, "url": "https://example.com/m", "sha256": SUM });
    let model = |id: &str, files: Value| json!({ "kind": "stt", "adapter": "whisper", "id": id, "version": "1", "name": "Mine", "files": files });
    let mut ear = model("my-ear", json!([file("model.bin")]));
    ear["files"][0]["bytes"] = json!(5);
    let mut voice = model(
        "my-voice",
        json!([file("model.onnx"), file("model.onnx.json")]),
    );
    voice["kind"] = json!("tts");
    voice["adapter"] = json!("piper-onnx");
    let models = json!([
        ear,
        voice,
        model("my-ear", json!([file("model.bin")])),
        model("ffmpeg", json!([file("model.bin")])),
        model("outside", json!([file("../model.bin")])),
        "nonsense",
    ]);
    write(
        alm,
        "custom-models.json",
        &json!({ "version": 1, "models": models }),
    );
}

fn write(alm: &Alm, path: &str, what: &Value) {
    let path = folder(alm).join(path);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, what.to_string()).unwrap();
}

/// Puts the smaller model in its folder, as the worker does.
fn put_ear(alm: &Alm) {
    let files = json!([{ "path": "model.bin", "bytes": 5 }]);
    let receipt = json!({ "version": 1, "from": [SUM], "files": files, "installedAt": "2026-12-24T00:00:00Z" });
    write(alm, "my-ear/1/receipt.json", &receipt);
    std::fs::write(folder(alm).join("my-ear/1/model.bin"), "hello").unwrap();
}

async fn now(alm: &Alm) -> Value {
    ok(alm.get("/api/tools").await).await
}

fn entry(state: &Value, id: &str) -> Value {
    let entries = state["entries"].as_array().unwrap();
    let found = entries.iter().find(|entry| entry["id"] == id);
    found.expect(id).clone()
}

async fn ask(alm: &Alm, what: &str, body: Value) -> Value {
    ok(alm.post(&format!("/api/tools/{what}"), &body).await).await
}

async fn say(alm: &Alm, body: Value) {
    let request = alm.as_agent(Method::POST, "/api/tools/progress");
    let answer = request.json(&body).send().await.unwrap();
    assert_eq!(answer.status(), StatusCode::NO_CONTENT);
}

async fn code(answer: Response) -> (StatusCode, String) {
    let status = answer.status();
    let body: Value = answer.json().await.unwrap();
    (status, body["error"]["code"].as_str().unwrap().to_owned())
}

#[sqlx::test]
async fn it_says_what_there_is_and_downloads_nothing_by_itself() {
    let alm = Alm::start().await;
    let state = now(&alm).await;
    assert_eq!(state["decided"], false);
    let usual = json!({ "tts": "recommended", "stt": "recommended" });
    assert_eq!(state["selection"], usual);
    assert_eq!(state["wanted"], json!([]));
    let kokoro = entry(&state, "kokoro-82m");
    let wanted = json!({
        "id": "kokoro-82m", "kind": "tts", "version": "1.0", "name": "Kokoro",
        "description": "Fourteen natural English voices for the rough cut.",
        "recommended": true, "requires": ["espeak-phonemizer"], "sizeBytes": 332_847_089,
        "license": { "name": "Apache-2.0", "url": "https://www.apache.org/licenses/LICENSE-2.0" },
        "source": "https://huggingface.co/hexgrad/Kokoro-82M",
        "attribution": "Kokoro 82M by hexgrad, converted to ONNX by onnx-community.",
        "outputRights": "cleared", "custom": false, "installed": false, "status": "idle",
        "codeLicense": { "spdx": "MIT", "url": "https://opensource.org/license/mit" },
        "weightLicense": { "spdx": "Apache-2.0", "url": "https://www.apache.org/licenses/LICENSE-2.0" },
        "adapter": "kokoro", "runtime": "onnx", "hardware": { "tiers": ["cpu"] }, "fits": true, "controls": {},
        "voices": kokoro["voices"]
    });
    assert_eq!(kokoro, wanted);
    assert_eq!(kokoro["voices"].as_object().unwrap().len(), 14);
    // Only what a model has is on a model.
    let phonemizer = entry(&state, "espeak-phonemizer");
    assert!(phonemizer.get("adapter").is_none() && phonemizer.get("fits").is_none());
    assert!(!folder(&alm).exists(), "Looking makes nothing.");

    // The worker reads the same, with the agents' secret.
    let theirs = alm.as_agent(Method::GET, "/api/tools").send().await;
    assert_eq!(ok::<Value>(theirs.unwrap()).await, state);
}

#[sqlx::test]
async fn only_the_director_decides_and_only_the_worker_reports() {
    let alm = Alm::start().await;
    for (path, body) in [
        ("choice", json!({ "preset": "skip" })),
        ("install", json!({ "preset": "recommended" })),
        ("cancel", json!({})),
    ] {
        let path = format!("/api/tools/{path}");
        let bearer = alm.as_agent(Method::POST, &path).json(&body).send().await;
        let named = alm.post_as("scout", &path, &body).await;
        for answer in [bearer.unwrap(), named] {
            let refused = (StatusCode::FORBIDDEN, "forbidden".to_owned());
            assert_eq!(code(answer).await, refused, "{path}");
        }
    }
    let state = now(&alm).await;
    assert_eq!(
        (&state["decided"], &state["wanted"]),
        (&json!(false), &json!([]))
    );
    let his = json!({ "id": "ffmpeg", "status": "installed" });
    let his = alm.post("/api/tools/progress", &his).await;
    assert_eq!(his.status(), StatusCode::FORBIDDEN);
}

#[sqlx::test]
async fn a_choice_stays_and_nothing_unknown_gets_in() {
    let alm = Alm::start().await;
    add_models(&alm);
    let skipped = ask(&alm, "choice", json!({ "preset": "skip" })).await;
    assert_eq!(skipped["decided"], true);
    assert_eq!(
        skipped["selection"],
        json!({ "tts": "none", "stt": "none" })
    );
    // As the worker reads it.
    let file = || std::fs::read_to_string(folder(&alm).join("selection.json")).unwrap();
    let saved: Value = serde_json::from_str(&file()).unwrap();
    assert_eq!(saved, json!({ "version": 1, "tts": "none", "stt": "none" }));

    // Everything else that a model does is one more choice, and says nothing until somebody makes it.
    let quiet = ask(
        &alm,
        "choice",
        json!({ "music": "none", "lipsync": "recommended" }),
    )
    .await;
    let chosen = json!({ "tts": "none", "stt": "none", "music": "none", "lipsync": "recommended" });
    assert_eq!(quiet["selection"], chosen);
    let saved: Value = serde_json::from_str(&file()).unwrap();
    assert_eq!(saved["music"], "none");
    std::fs::write(
        folder(&alm).join("selection.json"),
        r#"{ "version": 1, "tts": "none", "stt": "none" }"#,
    )
    .unwrap();

    let mine = ask(&alm, "choice", json!({ "stt": "my-ear" })).await;
    assert_eq!(mine["selection"], json!({ "tts": "none", "stt": "my-ear" }));
    assert_eq!(
        mine["wanted"],
        json!([]),
        "To choose one downloads nothing."
    );
    let before = file();
    for bad in [
        json!({ "tts": "nobody" }),
        json!({ "tts": "my-ear" }),
        json!({ "stt": "kokoro-82m" }),
        json!({ "tts": "ffmpeg" }),
        json!({ "music": "kokoro-82m" }),
        json!({ "sfx_text": "nobody" }),
        json!({ "tts": "recommended", "stt": "../etc" }),
    ] {
        let answer = alm.post("/api/tools/choice", &bad).await;
        let unknown = (StatusCode::BAD_REQUEST, "unknown_tool".to_owned());
        assert_eq!(code(answer).await, unknown, "{bad}");
    }
    for odd in [
        json!({}),
        json!({ "preset": "skip", "tts": "none" }),
        json!({ "preset": "skip", "music": "none" }),
        json!({ "preset": "cloud" }),
        json!({ "voice": "none" }),
    ] {
        let answer = alm.post("/api/tools/choice", &odd).await;
        assert_eq!(refusal(answer).await.0, "invalid_data", "{odd}");
    }
    assert_eq!(file(), before);

    // Their model is gone. They can still leave it, and change the other one meanwhile.
    std::fs::remove_file(folder(&alm).join("custom-models.json")).unwrap();
    let other = ask(&alm, "choice", json!({ "tts": "kokoro-82m" })).await;
    assert_eq!(
        other["selection"],
        json!({ "tts": "kokoro-82m", "stt": "my-ear" })
    );
    let usual = ask(&alm, "choice", json!({ "preset": "recommended" })).await;
    let both = json!({ "tts": "recommended", "stt": "recommended" });
    assert_eq!(usual["selection"], both);

    // One that can't be read counts as never made.
    for broken in ["{", r#"{ "version": 2, "tts": "none", "stt": "none" }"#] {
        std::fs::write(folder(&alm).join("selection.json"), broken).unwrap();
        assert_eq!(now(&alm).await["decided"], false);
    }
}

#[sqlx::test]
async fn an_install_brings_what_it_needs_and_dictation_only_when_asked() {
    let alm = Alm::start().await;
    add_models(&alm);
    let state = ask(&alm, "install", json!({ "ids": ["kokoro-82m"] })).await;
    assert_eq!(state["wanted"], json!(["espeak-phonemizer", "kokoro-82m"]));
    assert_eq!(entry(&state, "espeak-phonemizer")["status"], "queued");
    // Asked for twice, it is still one install. Their own voice needs the same phonemizer.
    let state = ask(
        &alm,
        "install",
        json!({ "ids": ["kokoro-82m", "my-voice"] }),
    )
    .await;
    let line = json!(["espeak-phonemizer", "kokoro-82m", "my-voice"]);
    assert_eq!(state["wanted"], line);

    let some = json!({ "ids": ["my-ear", "nobody"] });
    let answer = alm.post("/api/tools/install", &some);
    let unknown = (StatusCode::BAD_REQUEST, "unknown_tool".to_owned());
    assert_eq!(code(answer.await).await, unknown);
    assert_eq!(now(&alm).await["wanted"], line, "All of it or nothing.");
    let odd = json!({ "ids": ["my-ear"], "includeDictation": true });
    let answer = alm.post("/api/tools/install", &odd).await;
    assert_eq!(refusal(answer).await.0, "invalid_data");

    let state = ask(&alm, "cancel", json!({ "id": "kokoro-82m" })).await;
    assert_eq!(state["wanted"], json!(["espeak-phonemizer", "my-voice"]));
    assert_eq!(entry(&state, "kokoro-82m")["status"], "idle");
    let nobody = json!({ "id": "nobody" });
    let answer = alm.post("/api/tools/cancel", &nobody);
    assert_eq!(code(answer.await).await, unknown);
    assert_eq!(ask(&alm, "cancel", json!({})).await["wanted"], json!([]));

    // FFmpeg is only in the catalog of the systems ALM runs on.
    let has_ffmpeg = !state["platform"].is_null();
    let with = |rest: &[&str]| {
        let first = has_ffmpeg.then_some("ffmpeg");
        json!(first.iter().chain(rest).collect::<Vec<_>>())
    };
    let defaults = json!({ "preset": "recommended" });
    let state = ask(&alm, "install", defaults).await;
    assert_eq!(state["wanted"], with(&["espeak-phonemizer", "kokoro-82m"]));
    let all = json!({ "preset": "recommended", "includeDictation": true });
    let state = ask(&alm, "install", all).await;
    // Which one listens depends on the computer that this runs on.
    let is_ear = |entry: &&Value| entry["kind"] == "stt" && entry["recommended"] == true;
    let entries = state["entries"].as_array().unwrap();
    let ear = entries.iter().find(is_ear).unwrap()["id"].as_str().unwrap();
    assert!(ear.starts_with("whisper-"), "{ear}");
    let everything = ["espeak-phonemizer", "kokoro-82m", ear];
    assert_eq!(state["wanted"], with(&everything));
}

#[sqlx::test]
async fn it_goes_by_the_receipt_and_not_by_what_anybody_says() {
    let alm = Alm::start().await;
    add_models(&alm);
    let state = now(&alm).await;
    let entries = state["entries"].as_array().unwrap();
    let own = entries
        .iter()
        .filter(|entry| entry["custom"] == true)
        .count();
    assert_eq!(own, 2, "The ones nobody could use are left out.");
    let voice = entry(&state, "my-voice");
    assert_eq!(
        (&voice["outputRights"], &voice["license"]["name"]),
        (&json!("temp"), &json!("Unknown"))
    );
    assert_eq!(entry(&state, "my-ear")["sizeBytes"], 5);
    let is_here = async || entry(&now(&alm).await, "my-ear")["installed"] == true;
    assert!(!is_here().await);

    // The worker says it is done, and it isn't in this folder.
    ask(&alm, "install", json!({ "ids": ["my-ear"] })).await;
    say(&alm, json!({ "id": "my-ear", "status": "installed" })).await;
    let state = now(&alm).await;
    assert_eq!(entry(&state, "my-ear")["status"], "error");
    assert_eq!(state["wanted"], json!([]));

    put_ear(&alm);
    assert!(is_here().await);
    assert_eq!(entry(&now(&alm).await, "my-ear")["status"], "installed");
    let again = ask(&alm, "install", json!({ "ids": ["my-ear"] })).await;
    assert_eq!(again["wanted"], json!([]), "It is here already.");

    let model = folder(&alm).join("my-ear/1/model.bin");
    std::fs::write(&model, "hell").unwrap();
    assert!(
        !is_here().await,
        "It has another size than its receipt says."
    );
    std::fs::remove_file(&model).unwrap();
    assert!(!is_here().await);
    put_ear(&alm);
    let receipt = folder(&alm).join("my-ear/1/receipt.json");
    let text = std::fs::read_to_string(&receipt).unwrap();
    std::fs::write(&receipt, text.replace(SUM, &"0".repeat(64))).unwrap();
    assert!(!is_here().await, "It was made from another file.");
    std::fs::write(&receipt, "{").unwrap();
    assert!(!is_here().await);
}

#[sqlx::test]
async fn progress_shows_until_it_is_done_fails_or_is_cancelled() {
    let alm = Alm::start().await;
    add_models(&alm);
    let ear = async || entry(&now(&alm).await, "my-ear");
    let want = async || ask(&alm, "install", json!({ "ids": ["my-ear"] })).await;
    let half = json!({ "id": "my-ear", "status": "downloading", "doneBytes": 2, "totalBytes": 5 });

    say(&alm, half.clone()).await;
    assert_eq!(ear().await["status"], "idle", "Nobody asked for it.");
    want().await;
    say(&alm, half.clone()).await;
    let shown = ear().await;
    assert_eq!(
        (&shown["status"], &shown["doneBytes"], &shown["totalBytes"]),
        (&json!("downloading"), &json!(2), &json!(5))
    );
    assert_eq!(now(&alm).await["wanted"], json!(["my-ear"]));

    // A word that comes after he cancelled doesn't bring it back.
    ask(&alm, "cancel", json!({ "id": "my-ear" })).await;
    for late in [
        half.clone(),
        json!({ "id": "my-ear", "status": "error", "error": "Late." }),
    ] {
        say(&alm, late).await;
        assert_eq!(ear().await["status"], "idle");
    }
    // Nor does the worker's word that it stopped take away what he asked for since.
    want().await;
    say(&alm, json!({ "id": "my-ear", "status": "cancelled" })).await;
    assert_eq!(ear().await["status"], "queued");

    let why = "my-ear stopped downloading. Try again.";
    say(
        &alm,
        json!({ "id": "my-ear", "status": "error", "error": why }),
    )
    .await;
    let shown = ear().await;
    assert_eq!(
        (&shown["status"], &shown["error"]),
        (&json!("error"), &json!(why))
    );
    assert_eq!(now(&alm).await["wanted"], json!([]));
    assert_eq!(want().await["wanted"], json!(["my-ear"]), "He tries again.");
    say(&alm, half).await;
    put_ear(&alm);
    say(&alm, json!({ "id": "my-ear", "status": "installed" })).await;
    let state = now(&alm).await;
    assert_eq!(entry(&state, "my-ear")["status"], "installed");
    assert_eq!(state["wanted"], json!([]));
}

#[sqlx::test]
async fn every_open_page_hears_of_each_change_once() {
    let alm = Alm::start().await;
    add_models(&alm);
    alm.project().await;
    let mut page = Events::open(&alm, 0).await;
    page.change().await;
    let heard = |event: &crate::events::Event| {
        assert_eq!((&*event.name, &*event.id), ("tools", ""));
        assert_eq!(event.data, json!({}));
    };
    let skip = json!({ "preset": "skip" });
    ask(&alm, "choice", skip.clone()).await;
    heard(&page.next().await);
    ask(&alm, "install", json!({ "ids": ["my-ear"] })).await;
    heard(&page.next().await);
    let half = json!({ "id": "my-ear", "status": "downloading", "doneBytes": 2 });
    say(&alm, half.clone()).await;
    heard(&page.next().await);
    ask(&alm, "cancel", json!({ "id": "my-ear" })).await;
    heard(&page.next().await);

    // None of these is news.
    ask(&alm, "choice", skip).await;
    ask(&alm, "cancel", json!({})).await;
    say(&alm, half).await;
    alm.project().await;
    page.change().await;
}
