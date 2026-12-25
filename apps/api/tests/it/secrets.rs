//! API keys over HTTP: they go in, and only whether they are there comes out.

use reqwest::{Method, Response, StatusCode};
use serde_json::{Value, json};

use crate::events::Events;
use crate::harness::{Alm, config_in, ok};

const KEY: &str = "sk-nobody-may-see-this";

async fn put(alm: &Alm, slot: &str, body: &Value) -> Response {
    let request = alm.request(Method::PUT, &format!("/api/secrets/{slot}"));
    request.json(body).send().await.unwrap()
}

#[sqlx::test]
async fn a_key_goes_in_and_never_comes_out() {
    let alm = Alm::start().await;
    alm.project().await;
    let mut page = Events::open(&alm, 0).await;
    page.change().await;
    let before: Value = ok(alm.get("/api/secrets").await).await;
    assert_eq!(before["storage"], "file", "no test may touch the keychain");
    let slots = before["connected"].as_object().unwrap();
    assert!(slots.contains_key("openai") && !slots.contains_key("codex"));
    assert!(slots.values().all(|is_there| is_there == false));

    let mut heard = Vec::new();
    let done = put(&alm, "openai", &json!({ "value": KEY })).await;
    assert_eq!(done.status(), StatusCode::OK);
    heard.push(done.text().await.unwrap());
    assert_eq!(page.next().await.name, "settings");
    let after: Value = ok(alm.get("/api/secrets").await).await;
    assert_eq!(after["connected"]["openai"], true);
    assert_eq!(after["connected"]["anthropic"], false);
    heard.push(after.to_string());

    // Whatever is wrong with a request, the answer doesn't repeat it.
    for (slot, body) in [
        ("openai", json!(KEY)),
        ("openai", json!([KEY])),
        ("openai", json!({ "value": [KEY] })),
        ("openai", json!({ "value": format!("{KEY}\n") })),
        ("openai", json!({ "value": KEY, "other": KEY })),
        ("openai", json!({ KEY: "value" })),
        ("openai", json!({ "value": "" })),
        ("nobody", json!({ "value": KEY })),
        ("codex", json!({ "value": KEY })),
    ] {
        let refused = put(&alm, slot, &body).await;
        assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        heard.push(refused.text().await.unwrap());
    }
    // Nothing else that the server says has it either.
    for path in [
        "/api/settings",
        "/api/providers/caps",
        "/api/sync?scope=studio",
        "/api/secrets/openai",
    ] {
        heard.push(alm.get(path).await.text().await.unwrap());
    }
    for said in heard {
        assert!(!said.contains("nobody-may-see"), "{said}");
    }
    // Rust can read it, for the worker. The next start finds it, too.
    let kept = alm.server.secrets().get("openai").unwrap().unwrap();
    assert_eq!(kept.expose(), KEY);

    let gone = alm.request(Method::DELETE, "/api/secrets/openai");
    let gone: Value = ok(gone.send().await.unwrap()).await;
    assert_eq!(gone["connected"]["openai"], false);
    assert_eq!(page.next().await.name, "settings");
    let left = std::fs::read_to_string(alm.folder.path().join("data/secrets.json")).unwrap();
    assert!(!left.contains(KEY), "{left}");
}

#[sqlx::test]
async fn an_agent_learns_nothing_about_keys_and_changes_none() {
    let alm = Alm::start().await;
    ok::<Value>(put(&alm, "openai", &json!({ "value": KEY })).await).await;
    let body = json!({ "value": "sk-its-own" });
    for (method, path) in [
        (Method::GET, "/api/secrets"),
        (Method::PUT, "/api/secrets/openai"),
        (Method::DELETE, "/api/secrets/openai"),
    ] {
        let page = alm.request(method.clone(), path);
        for request in [
            alm.as_agent(method.clone(), path),
            alm.as_agent(method.clone(), path)
                .header("X-ALM-Agent", "owner"),
            // The director's own page, when it works for an agent.
            page.header("X-ALM-Agent", "Splicey"),
        ] {
            let answer = request.json(&body).send().await.unwrap();
            assert_eq!(answer.status(), StatusCode::FORBIDDEN, "{method} {path}");
        }
        // Another program's page brings the cookie along, and can't add the header.
        if method != Method::GET {
            let address = format!("{}{path}", alm.origin);
            let bare = alm.http.request(method, address).json(&body);
            assert_eq!(bare.send().await.unwrap().status(), StatusCode::FORBIDDEN);
        }
    }
    let kept = alm.server.secrets().get("openai").unwrap().unwrap();
    assert_eq!(kept.expose(), KEY);
}

/// The keys are beside the database, and a backup or a message about the studio never has them.
#[sqlx::test]
async fn a_key_is_in_no_other_file() {
    let alm = Alm::start().await;
    ok::<Value>(put(&alm, "fal", &json!({ "value": KEY })).await).await;
    alm.project().await;
    let config = config_in(alm.folder.path());
    assert!(!format!("{config:?} {:?}", alm.server).contains(KEY));
    let mut folders = vec![alm.folder.path().to_owned()];
    let mut with_key = Vec::new();
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                folders.push(path);
            } else if std::fs::read(&path)
                .unwrap()
                .windows(KEY.len())
                .any(|part| part == KEY.as_bytes())
            {
                with_key.push(path.file_name().unwrap().to_owned());
            }
        }
    }
    assert_eq!(with_key, ["secrets.json"]);
}
