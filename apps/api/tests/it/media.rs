use bytes::Bytes;
use futures_util::future::join_all;
use reqwest::{Method, Response, StatusCode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::harness::{Alm, delete, ok, patch, refusal};

fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Bytes::copy_from_slice(&Sha256::digest(bytes)))
}

pub(crate) fn file(bytes: &[u8]) -> Value {
    json!({
        "sha256": sha(bytes), "bytes": bytes.len(), "name": "clip.mp4", "mime": "video/mp4",
        "workspace": "studio"
    })
}

async fn send(alm: &Alm, upload: &Value, offset: usize, part: &[u8]) -> Response {
    let path = format!("/api/uploads/{}", upload["uploadId"].as_str().unwrap());
    let request = alm
        .request(Method::PATCH, &path)
        .header("Upload-Offset", offset);
    request.body(part.to_vec()).send().await.unwrap()
}

pub(crate) async fn upload(alm: &Alm, request: &Value, bytes: &[u8]) -> Value {
    let started: Value = ok(alm.post("/api/uploads", request).await).await;
    if started.get("uploadId").is_none() {
        return started;
    }
    ok(send(alm, &started, 0, bytes).await).await
}

/// A file that an agent brings, such as one that a worker made, with nothing in it of anybody's.
pub(crate) async fn upload_as(alm: &Alm, agent: &str, bytes: &[u8]) -> Uuid {
    let mut request = file(bytes);
    request["rights"] = json!("cleared");
    let started: Value = ok(alm.post_as(agent, "/api/uploads", &request).await).await;
    let path = format!("/api/uploads/{}", started["uploadId"].as_str().unwrap());
    let part = alm
        .request(Method::PATCH, &path)
        .header("Upload-Offset", 0)
        .header("X-ALM-Agent", agent);
    let stored: Value = ok(part.body(bytes.to_vec()).send().await.unwrap()).await;
    serde_json::from_value(stored["assetId"].clone()).unwrap()
}

async fn asset(alm: &Alm, id: &Value) -> Value {
    let studio = alm.sync("scope=studio").await;
    let found = studio
        .entities
        .into_iter()
        .find(|entity| json!(entity.id) == *id)
        .unwrap();
    serde_json::to_value(found).unwrap()
}

#[sqlx::test]
async fn an_interrupted_upload_carries_on() {
    let alm = Alm::start().await;
    let bytes = b"0123456789".repeat(1000);
    let started: Value = ok(alm.post("/api/uploads", &file(&bytes)).await).await;
    assert_eq!(started["offset"], 0);
    let partial: Value = ok(send(&alm, &started, 0, &bytes[..4000]).await).await;
    assert_eq!(partial, json!({ "offset": 4000 }));

    // A part sent twice is refused with the right place to start from.
    let twice = send(&alm, &started, 0, &bytes[..4000]).await;
    assert_eq!(twice.status(), StatusCode::CONFLICT);
    assert_eq!(twice.json::<Value>().await.unwrap()["offset"], 4000);
    // A page that reloaded asks for the same file and gets the same upload.
    let resumed: Value = ok(alm.post("/api/uploads", &file(&bytes)).await).await;
    assert_eq!(
        resumed,
        json!({ "uploadId": started["uploadId"], "offset": 4000 })
    );

    let done: Value = ok(send(&alm, &started, 4000, &bytes[4000..]).await).await;
    let stored = asset(&alm, &done["assetId"]).await;
    assert_eq!(stored["data"]["media"], "video");
    assert_eq!(stored["data"]["rights"], "unknown");
    let served = alm.get(&format!("/media/{}", sha(&bytes))).await;
    assert_eq!(served.bytes().await.unwrap(), bytes);

    let claimed: Value = ok(alm
        .post(
            "/api/worker/claim",
            &json!({ "worker": "mini", "types": ["derive"] }),
        )
        .await)
    .await;
    assert_eq!(
        claimed["job"]["data"]["input"],
        json!({ "assetId": done["assetId"] })
    );
    let arriving = alm.folder.path().join("media/arriving");
    assert_eq!(std::fs::read_dir(arriving).unwrap().count(), 0);
}

#[sqlx::test]
async fn a_wrong_offset_always_hears_the_right_one() {
    let alm = Alm::start().await;
    let started: Value = ok(alm.post("/api/uploads", &file(b"0123456789")).await).await;
    ok::<Value>(send(&alm, &started, 0, b"0123").await).await;
    // The last would also run past the end of the file, or of a number.
    for wrong in [0, 9, usize::MAX] {
        let response = send(&alm, &started, wrong, b"4567").await;
        assert_eq!(response.status(), StatusCode::CONFLICT, "{wrong}");
        assert_eq!(response.json::<Value>().await.unwrap()["offset"], 4);
    }
    let too_much = send(&alm, &started, 4, b"456789 and more").await;
    assert_eq!(refusal(too_much).await.0, "invalid_data");
}

#[sqlx::test]
async fn a_last_part_sent_many_times_leaves_nothing_behind() {
    let alm = Alm::start().await;
    for round in 0..20_u8 {
        let bytes = [round; 64];
        let started: Value = ok(alm.post("/api/uploads", &file(&bytes)).await).await;
        ok::<Value>(send(&alm, &started, 0, &bytes[..60]).await).await;
        let ends = join_all((0..8).map(|copy| {
            // Some are the last part, and some the empty one that finishes a whole file.
            let from = if copy % 2 == 0 { 60 } else { 64 };
            send(&alm, &started, from, &bytes[from..])
        }));
        for response in ends.await {
            let status = response.status();
            assert!(!status.is_server_error(), "{status}");
        }
        assert!(upload(&alm, &file(&bytes), &bytes).await["assetId"].is_string());
    }
    let arriving = alm.folder.path().join("media/arriving");
    assert_eq!(std::fs::read_dir(arriving).unwrap().count(), 0);
    let studio = alm.sync("scope=studio").await;
    let assets = studio
        .entities
        .iter()
        .filter(|entity| entity.kind.name() == "asset");
    assert_eq!(assets.count(), 20);
}

#[sqlx::test]
async fn a_damaged_file_is_thrown_away() {
    let alm = Alm::start().await;
    let request = file(b"what was promised");
    let started: Value = ok(alm.post("/api/uploads", &request).await).await;
    let damaged = send(&alm, &started, 0, b"what truly arrive").await;
    assert_eq!(refusal(damaged).await.0, "bad_checksum");
    let path = format!("/api/uploads/{}", started["uploadId"].as_str().unwrap());
    assert_eq!(alm.get(&path).await.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        alm.get(&format!("/media/{}", sha(b"what was promised")))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    // Starting again works.
    assert!(upload(&alm, &request, b"what was promised").await["assetId"].is_string());
}

#[sqlx::test]
async fn the_same_file_is_stored_once() {
    let alm = Alm::start().await;
    let bytes = b"same";
    let first = upload(&alm, &file(bytes), bytes).await;
    assert_eq!(first, upload(&alm, &file(bytes), bytes).await);

    // A project may use a studio file, but another project's file is not its own.
    let (a, b) = (alm.project().await, alm.project().await);
    let other = b"only in a";
    let in_project = |project: Uuid| {
        let mut request = file(other);
        request["projectId"] = json!(project);
        request
    };
    let in_a = upload(&alm, &in_project(a), other).await;
    let in_b: Value = ok(alm.post("/api/uploads", &in_project(b)).await).await;
    assert!(in_b["assetId"].is_string());
    assert_ne!(in_a, in_b);
    // What is private never turns into a file that the whole studio has, and is still stored once.
    let mut marked = file(bytes);
    marked["workspace"] = json!("private");
    let private: Value = ok(alm.post("/api/uploads", &marked).await).await;
    assert_ne!(first, private);
    let again: Value = ok(alm.post("/api/uploads", &marked).await).await;
    assert_eq!(private, again);
    assert_eq!(first, upload(&alm, &file(bytes), bytes).await);
    let cover = |asset: &Value| json!([patch(a, 1, json!({ "coverAssetId": asset["assetId"] }))]);
    assert_eq!(alm.refused(cover(&in_b)).await.0, "bad_reference");
    alm.change(cover(&first)).await;
}

#[sqlx::test]
async fn the_cap_refuses_before_a_byte_is_sent() {
    let alm = Alm::start_with(|config| config.media_cap_bytes = 1500).await;
    let first = b"a".repeat(1000);
    ok::<Value>(alm.post("/api/uploads", &file(&first)).await).await;
    // The first has not arrived yet, but its room is taken.
    let (code, message) = refusal(alm.post("/api/uploads", &file(&b"b".repeat(600))).await).await;
    assert_eq!(code, "storage_full");
    assert!(
        message.starts_with("There isn't room for this file."),
        "{message}"
    );
    let nothing = refusal(alm.post("/api/uploads", &file(b"")).await).await;
    assert_eq!(nothing.1, "That file is empty.");
}

#[sqlx::test]
async fn an_upload_that_somebody_else_finished_gives_its_room_back() {
    let alm = Alm::start().await;
    let bytes = b"the same film";
    let (first, mut second) = (file(bytes), file(bytes));
    second["projectId"] = json!(alm.project().await);
    let waiting: Value = ok(alm.post("/api/uploads", &second).await).await;
    ok::<Value>(send(&alm, &waiting, 0, &bytes[..4]).await).await;
    upload(&alm, &first, bytes).await;
    let done: Value = ok(alm.post("/api/uploads", &second).await).await;
    assert!(done["assetId"].is_string());
    let left: i64 = sqlx::query_scalar("select count(*) from uploads")
        .fetch_one(&alm.db.reader)
        .await
        .unwrap();
    assert_eq!(left, 0);
    let late = send(&alm, &waiting, 4, &bytes[4..]).await;
    assert_eq!(late.status(), StatusCode::NOT_FOUND);
}

#[sqlx::test]
async fn ranges_work_the_way_safari_needs() {
    let alm = Alm::start().await;
    let bytes = b"0123456789";
    upload(&alm, &file(bytes), bytes).await;
    let path = format!("/media/{}", sha(bytes));
    let range = |range: &'static str| {
        alm.request(Method::GET, &path)
            .header("Range", range)
            .send()
    };
    for (asked, content_range, body) in [
        ("bytes=0-1", "bytes 0-1/10", "01"),
        ("bytes=7-", "bytes 7-9/10", "789"),
        ("bytes=-3", "bytes 7-9/10", "789"),
        ("bytes=8-99", "bytes 8-9/10", "89"),
    ] {
        let response = range(asked).await.unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT, "{asked}");
        assert_eq!(response.headers()["content-range"], content_range);
        assert_eq!(response.headers()["content-type"], "video/mp4");
        assert_eq!(response.text().await.unwrap(), body);
    }
    for bad in ["bytes=10-", "bytes=5-2", "bytes=x"] {
        let response = range(bad).await.unwrap();
        assert_eq!(
            response.status(),
            StatusCode::RANGE_NOT_SATISFIABLE,
            "{bad}"
        );
        assert_eq!(response.headers()["content-range"], "bytes */10");
    }

    let head = alm
        .request(Method::HEAD, &format!("{path}?name=Cut%20%E2%84%968.mp4"))
        .send()
        .await
        .unwrap();
    assert_eq!(head.headers()["content-length"], "10");
    assert_eq!(head.headers()["accept-ranges"], "bytes");
    assert_eq!(
        head.headers()["cache-control"],
        "private, max-age=31536000, immutable"
    );
    assert_eq!(
        head.headers()["content-disposition"],
        "attachment; filename*=UTF-8''Cut%20%e2%84%968.mp4"
    );
    for bad in ["/media/..%2F..%2Fetc%2Fpasswd", "/media/abc"] {
        assert_eq!(alm.get(bad).await.status(), StatusCode::NOT_FOUND);
    }
}

#[sqlx::test]
async fn a_silent_only_original_reaches_nobody_but_its_worker() {
    let alm = Alm::start().await;
    let bytes = b"a personal clip with sound";
    let mut request = file(bytes);
    request["silentOnly"] = json!(true);
    let done = upload(&alm, &request, bytes).await;
    let path = format!("/media/{}", sha(bytes));
    assert_eq!(alm.get(&path).await.status(), StatusCode::FORBIDDEN);
    // Sending the same bytes without the flag does not open a way around it.
    upload(&alm, &file(bytes), bytes).await;
    assert_eq!(alm.get(&path).await.status(), StatusCode::FORBIDDEN);
    let id: Uuid = serde_json::from_value(done["assetId"].clone()).unwrap();
    assert_eq!(
        alm.refused(json!([patch(id, 1, json!({ "silentOnly": false }))]))
            .await
            .0,
        "fixed"
    );

    let claimed: Value = ok(alm
        .post(
            "/api/worker/claim",
            &json!({ "worker": "mini", "types": ["derive"] }),
        )
        .await)
    .await;
    let lease = claimed["lease"].as_str().unwrap();
    let original = alm
        .request(Method::GET, &path)
        .header("X-ALM-Lease", lease)
        .send()
        .await
        .unwrap();
    assert_eq!(original.headers()["cache-control"], "no-store");
    assert_eq!(original.bytes().await.unwrap(), bytes.as_slice());

    // The worker stores the silent copy without making another asset or another job.
    let silent = b"a personal clip";
    let mut proxy = file(silent);
    proxy["derivedFrom"] = done["assetId"].clone();
    proxy["silentOnly"] = json!(true);
    assert_eq!(
        upload(&alm, &proxy, silent).await,
        json!({ "sha256": sha(silent) })
    );
    assert_eq!(
        upload(&alm, &proxy, silent).await,
        json!({ "sha256": sha(silent) })
    );
    alm.change(json!([patch(
        id,
        1,
        json!({ "derived": { "proxy": sha(silent) }, "frames": 48 })
    )]))
    .await;
    assert_eq!(
        alm.get(&format!("/media/{}", sha(silent))).await.status(),
        StatusCode::OK
    );
    let studio = alm.sync("scope=studio").await;
    assert_eq!(
        studio
            .entities
            .iter()
            .filter(|entity| entity.kind.name() == "asset")
            .count(),
        1
    );
}

async fn copy(alm: &Alm, of: Uuid, bytes: &[u8], silent: bool) -> Response {
    let mut request = file(bytes);
    request["derivedFrom"] = json!(of);
    request["silentOnly"] = json!(silent);
    let started = alm.post("/api/uploads", &request).await;
    if !started.status().is_success() {
        return started;
    }
    let started: Value = started.json().await.unwrap();
    if started.get("uploadId").is_none() {
        return alm.post("/api/uploads", &request).await;
    }
    send(alm, &started, 0, bytes).await
}

async fn status(alm: &Alm, bytes: &[u8]) -> StatusCode {
    alm.get(&format!("/media/{}", sha(bytes))).await.status()
}

#[sqlx::test]
async fn a_clip_that_turns_silent_takes_its_old_copies_back() {
    let alm = Alm::start().await;
    let clip = b"a check-in with sound";
    let (loud, peaks, quiet) = (b"loud proxy", b"peaks of it", b"quiet proxy");
    let sound = b"its sound alone";
    let done = upload(&alm, &file(clip), clip).await;
    let id: Uuid = serde_json::from_value(done["assetId"].clone()).unwrap();
    for bytes in [&loud[..], &peaks[..], &sound[..]] {
        ok::<Value>(copy(&alm, id, bytes, false).await).await;
    }
    let derived =
        json!({ "derived": { "proxy": sha(loud), "peaks": sha(peaks), "sound": sha(sound) } });
    alm.change(json!([patch(id, 1, derived)])).await;
    assert_eq!(status(&alm, loud).await, StatusCode::OK);
    assert_eq!(status(&alm, sound).await, StatusCode::OK);

    let done = alm
        .change(json!([patch(id, 2, json!({ "silentOnly": true }))]))
        .await;
    assert_eq!(done.entities[0].data["derived"], json!({}));
    let job = &done.entities[1].data;
    assert_eq!(
        (&job["type"], &job["status"]),
        (&json!("derive"), &json!("queued"))
    );
    assert_eq!(job["input"], json!({ "assetId": id }));
    for bytes in [&clip[..], &loud[..], &peaks[..], &sound[..]] {
        assert_eq!(status(&alm, bytes).await, StatusCode::FORBIDDEN);
    }

    // A worker that began before the change comes back with sound.
    let late = copy(&alm, id, b"another loud proxy", false).await;
    assert_eq!(refusal(late).await.0, "silent_only");
    let late = json!([patch(id, 2, json!({ "derived": { "proxy": sha(loud) } }))]);
    let body = crate::harness::conflicts(alm.try_change(late).await).await;
    assert_eq!(status(&alm, loud).await, StatusCode::FORBIDDEN);
    let mut fields = body["conflicts"].as_array().unwrap().iter();
    assert!(fields.any(|conflict| conflict["field"] == "silentOnly"));

    ok::<Value>(copy(&alm, id, quiet, true).await).await;
    let fresh = json!({ "derived": { "proxy": sha(quiet) } });
    alm.change(json!([patch(id, 3, fresh)])).await;
    assert_eq!(status(&alm, quiet).await, StatusCode::OK);
    assert_eq!(status(&alm, loud).await, StatusCode::FORBIDDEN);
    // Deleting the clip changes neither answer.
    alm.change(json!([delete(id, 4)])).await;
    assert_eq!(status(&alm, quiet).await, StatusCode::OK);
    assert_eq!(status(&alm, loud).await, StatusCode::FORBIDDEN);
}

#[sqlx::test]
async fn copies_of_a_first_derive_are_stale_once_a_clip_is_silent() {
    let alm = Alm::start().await;
    let done = upload(&alm, &file(b"clip"), b"clip").await;
    let id: Uuid = serde_json::from_value(done["assetId"].clone()).unwrap();
    // Uploaded in time, but attached too late.
    ok::<Value>(copy(&alm, id, b"loud", false).await).await;
    alm.change(json!([patch(id, 1, json!({ "silentOnly": true }))]))
        .await;
    let late = json!([patch(
        id,
        1,
        json!({ "derived": { "proxy": sha(b"loud") } })
    )]);
    let body = crate::harness::conflicts(alm.try_change(late).await).await;
    assert_eq!(body["conflicts"][0]["field"], "silentOnly");
}

#[sqlx::test]
async fn another_clips_copies_keep_playing() {
    let alm = Alm::start().await;
    let (mut ids, shared) = (Vec::new(), b"the same poster");
    for bytes in [b"one", b"two"] {
        let done = upload(&alm, &file(bytes), bytes).await;
        let id: Uuid = serde_json::from_value(done["assetId"].clone()).unwrap();
        ok::<Value>(copy(&alm, id, shared, false).await).await;
        let derived = json!({ "derived": { "poster": sha(shared) } });
        alm.change(json!([patch(id, 1, derived)])).await;
        ids.push(id);
    }
    alm.change(json!([patch(ids[0], 2, json!({ "silentOnly": true }))]))
        .await;
    assert_eq!(status(&alm, shared).await, StatusCode::OK);
    alm.change(json!([delete(ids[1], 2)])).await;
    assert_eq!(status(&alm, shared).await, StatusCode::FORBIDDEN);
}
