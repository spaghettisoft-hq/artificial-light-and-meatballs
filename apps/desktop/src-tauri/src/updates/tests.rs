use super::*;

#[cfg(target_os = "macos")]
mod mac;

const CONFIG: &str = include_str!("../../tauri.conf.json");
const RELEASE: &str = include_str!("../../tauri.release.conf.json");
/// Somebody in an address, kept apart so that it doesn't look like an email address.
const NAME: &str = "x";
const REPOSITORY: &str = "https://github.com/spaghettisoft-hq/artificial-light-and-meatballs";

#[test]
fn a_build_has_no_feed_and_would_demand_signatures() {
    let config: serde_json::Value = serde_json::from_str(CONFIG).unwrap();
    let updater = &config["plugins"]["updater"];
    assert_eq!(updater["endpoints"], serde_json::json!([]));
    assert_eq!(updater["pubkey"], "");
    assert_eq!(updater["requireSignedVersion"], true);
    let settings: Vec<_> = updater.as_object().unwrap().keys().collect();
    assert_eq!(
        settings,
        ["endpoints", "pubkey", "requireSignedVersion"],
        "no setting that weakens it"
    );
}

#[test]
fn an_archive_must_sit_in_the_feeds_folder() {
    let feed = Url::parse("https://updates.example:4395/alm/latest.json").unwrap();
    let base = "https://updates.example:4395/alm";
    for kind in os::UPDATES {
        let good = Url::parse(&format!("{base}/alm-0.2.0{kind}")).unwrap();
        assert!(trusted(&feed, "0.2.0", &good), "{good}");
        for bad in [
            format!("https://evil.test/alm/alm-0.2.0{kind}"),
            format!("https://updates.example.evil.test:4395/alm/alm-0.2.0{kind}"),
            format!("https://updates.example:4398/alm/alm-0.2.0{kind}"),
            format!("http://updates.example:4395/alm/alm-0.2.0{kind}"),
            format!("https://x@updates.example:4395/alm/alm-0.2.0{kind}"),
            format!("https://updates.example:4395/other/alm-0.2.0{kind}"),
            format!("{base}/../other/x{kind}"),
            format!("{base}/%2e%2e%2fx{kind}"),
            format!("https://updates.example:4395/almx{kind}"),
            format!("{base}/alm-0.2.0{kind}?to=evil"),
            format!("{base}/latest.json"),
            format!("{base}/alm-0.2.0{kind}.zip"),
        ] {
            assert!(
                !trusted(&feed, "0.2.0", &Url::parse(&bad).unwrap()),
                "{bad}"
            );
        }
    }
}

fn url(address: &str) -> Url {
    Url::parse(address).unwrap()
}

/// The settings that a release is built with, except for the key.
fn release() -> Config {
    let mut config: serde_json::Value = serde_json::from_str(CONFIG).unwrap();
    let overlay: serde_json::Value = serde_json::from_str(RELEASE).unwrap();
    config["plugins"]["updater"]["endpoints"] = overlay["plugins"]["updater"]["endpoints"].clone();
    serde_json::from_value(config).unwrap()
}

#[test]
fn a_release_adds_the_feed_on_github_and_weakens_nothing() {
    let overlay: serde_json::Value = serde_json::from_str(RELEASE).unwrap();
    assert_eq!(
        overlay["plugins"],
        serde_json::json!({ "updater": {
            "endpoints": [format!("{REPOSITORY}/releases/latest/download/latest.json")]
        } }),
        "the workflow adds the key"
    );
    let product = &serde_json::from_str::<serde_json::Value>(CONFIG).unwrap()["productName"];
    let marker = format!("/usr/lib/{}/{PACKAGED}", product.as_str().unwrap());
    let source = overlay["bundle"]["linux"]["deb"]["files"][&marker]
        .as_str()
        .expect("the .deb has the marker where the app looks");
    assert!(Path::new(env!("CARGO_MANIFEST_DIR")).join(source).is_file());
}

#[test]
fn a_copy_from_a_package_manager_has_no_feed() {
    let resources = tempfile::tempdir().unwrap();
    let config = release();
    assert_eq!(
        feed_of(&config, resources.path()),
        Some(url(&format!(
            "{REPOSITORY}/releases/latest/download/latest.json"
        )))
    );
    std::fs::write(resources.path().join("no-self-update"), "").unwrap();
    assert_eq!(feed_of(&config, resources.path()), None);
}

#[test]
fn a_release_on_github_has_its_archive_in_its_own_folder() {
    let feed = feed_of(&release(), Path::new("/nowhere")).unwrap();
    let base = format!("{REPOSITORY}/releases/download");
    for kind in os::UPDATES {
        let name = format!("alm_0.3.0-beta.1_x86_64{kind}");
        let good = url(&format!("{base}/v0.3.0-beta.1/{name}"));
        assert!(trusted(&feed, "0.3.0-beta.1", &good), "{good}");
        for bad in [
            // Another version, or none.
            format!("{base}/v0.3.0/{name}"),
            format!("{base}/v0.3.0-beta.10/{name}"),
            format!("{base}/0.3.0-beta.1/{name}"),
            format!("{REPOSITORY}/releases/latest/download/{name}"),
            // Another project, or not a release at all.
            format!("https://github.com/somebody/else/releases/download/v0.3.0-beta.1/{name}"),
            format!("{REPOSITORY}-2/releases/download/v0.3.0-beta.1/{name}"),
            format!("{REPOSITORY}/raw/main/{name}"),
            // Another server. Only a redirect leads to the second one.
            format!("https://github.com.evil.test{}", good.path()),
            format!(
                "https://release-assets.githubusercontent.com{}",
                good.path()
            ),
            format!("http://github.com{}", good.path()),
            format!("https://github.com:8443{}", good.path()),
            format!("https://{NAME}@github.com{}", good.path()),
            format!("https://x:{NAME}@github.com{}", good.path()),
            // Tricks.
            format!("{base}/v0.3.0-beta.1/%2e%2e%2fv0.1.0%2f{name}"),
            format!("{base}/v0.3.0-beta.1/a%20{name}"),
            format!("{base}/v0.3.0-beta.1/../v0.1.0/{name}"),
            format!("{base}/v0.3.0-beta.1/more/{name}"),
            format!("{good}?to=evil"),
            format!("{good}#evil"),
            format!("{base}/v0.3.0-beta.1/latest.json"),
        ] {
            assert!(!trusted(&feed, "0.3.0-beta.1", &url(&bad)), "{bad}");
        }
    }
}

#[test]
fn only_githubs_own_addresses_may_lead_to_an_update() {
    for good in [
        &format!("{REPOSITORY}/releases/latest/download/latest.json"),
        &format!("{REPOSITORY}/releases/download/v0.3.0/latest.json"),
        // With the query that GitHub signs it with.
        "https://release-assets.githubusercontent.com/github-production-release-asset/1/2?sp=r&rscd=attachment%3B+filename%3Dlatest.json",
        "https://objects.githubusercontent.com/github-production-release-asset-2e65be/1/2?X-Amz-Expires=300",
    ] {
        assert!(on_github(&url(good)), "{good}");
    }
    for bad in [
        "http://github.com/a",
        "http://release-assets.githubusercontent.com/a",
        "https://evil.test/a",
        "https://github.com.evil.test/a",
        "https://evilgithub.com/a",
        "https://evil.github.com/a",
        "https://raw.githubusercontent.com/a",
        "https://evil.githubusercontent.com/a",
        "https://github.com:444/a",
        "https://github.com@evil.test/a",
        &format!("https://{NAME}@github.com/a"),
        &format!("https://x:{NAME}@release-assets.githubusercontent.com/a"),
        "https://github.com/%2e%2e%2fa",
        "https://release-assets.githubusercontent.com/a%00",
        "https://github.com/a#b",
        "https://127.0.0.1/a",
        "ftp://github.com/a",
    ] {
        assert!(!on_github(&url(bad)), "{bad}");
    }
}

#[test]
fn a_redirect_starts_and_ends_on_github() {
    let newest = url(&format!(
        "{REPOSITORY}/releases/latest/download/latest.json"
    ));
    let release = url(&format!(
        "{REPOSITORY}/releases/download/v0.3.0/latest.json"
    ));
    let file = url("https://release-assets.githubusercontent.com/1/2?sig=a%2Fb");
    let evil = url("https://evil.test/latest.json");
    let here = url("http://127.0.0.1:4395/alm/latest.json");
    let asked = |addresses: &[&Url]| -> Vec<Url> { addresses.iter().copied().cloned().collect() };

    assert!(may_follow(&asked(&[&newest]), &release));
    assert!(may_follow(&asked(&[&newest, &release]), &file));
    assert!(!may_follow(&asked(&[&newest]), &evil));
    assert!(!may_follow(&asked(&[&newest, &release]), &evil));
    assert!(!may_follow(
        &asked(&[&newest]),
        &url("http://github.com/latest.json")
    ));
    assert!(!may_follow(&asked(&[&here]), &here));
    assert!(!may_follow(&asked(&[&here]), &file));
    assert!(!may_follow(&asked(&[&evil]), &file));
}

#[test]
fn redirects_never_run_in_circles_or_go_on_for_long() {
    let stops: Vec<Url> = (0..=MOST_REDIRECTS + 1)
        .map(|number| url(&format!("{REPOSITORY}/{number}")))
        .collect();
    let [a, b, c, ..] = stops.as_slice() else {
        panic!("there are enough")
    };
    let asked = |addresses: &[&Url]| -> Vec<Url> { addresses.iter().copied().cloned().collect() };

    assert!(!may_follow(&asked(&[a]), a), "A, A");
    assert!(may_follow(&asked(&[a]), b), "A, B");
    assert!(!may_follow(&asked(&[a, b]), a), "A, B, A");
    assert!(!may_follow(&asked(&[a, b]), b), "A, B, B");
    assert!(!may_follow(&asked(&[a, b, c]), b), "A, B, C, B");

    // All different, so only their number is wrong.
    let (last, before) = stops.split_last().unwrap();
    assert!(!may_follow(before, last), "one too many");
    let (last, before) = before.split_last().unwrap();
    assert!(may_follow(before, last), "as many as there may be");
}

/// What the app's client answers after it asked a server on this machine that says `location`.
async fn sent_to(location: &str) -> reqwest::Response {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use_ring();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}/latest.json", listener.local_addr().unwrap());
    let answer = format!("HTTP/1.1 302 Found\r\nlocation: {location}\r\ncontent-length: 0\r\n\r\n");
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(redirects())
        .build()
        .unwrap();
    let serve = async {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = [0_u8; 1024];
        assert!(socket.read(&mut request).await.unwrap() > 0);
        socket.write_all(answer.as_bytes()).await.unwrap();
        // Whoever follows comes back, and waits for nothing.
        drop(listener);
    };
    let (response, ()) = tokio::join!(client.get(address).send(), serve);
    response.unwrap()
}

#[tokio::test]
async fn a_feed_that_is_not_on_github_leads_nowhere() {
    for location in ["/other.json", "https://evil.test/", "https://github.com/"] {
        let response = sent_to(location).await;
        assert_eq!(response.status(), 302, "{location}");
        assert_eq!(response.url().path(), "/latest.json", "{location}");
    }
}
