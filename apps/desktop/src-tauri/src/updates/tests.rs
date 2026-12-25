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

const BOTH: [UpdateChannel; 2] = [UpdateChannel::Stable, UpdateChannel::Nightly];

#[test]
fn a_release_has_a_feed_for_each_channel() {
    let feed = |channel| feed_of(&release(), Path::new("/nowhere"), channel);
    let stable = format!("{REPOSITORY}/releases/latest/download/latest.json");
    assert_eq!(feed(UpdateChannel::Stable), Some(url(&stable)));
    let nightly = "https://raw.githubusercontent.com/spaghettisoft-hq/artificial-light-and-meatballs/feeds/nightly.json";
    assert_eq!(feed(UpdateChannel::Nightly), Some(url(nightly)));
}

#[test]
fn a_build_without_a_feed_has_none_on_either_channel() {
    let config: Config = serde_json::from_str(CONFIG).unwrap();
    for channel in BOTH {
        assert_eq!(feed_of(&config, Path::new("/nowhere"), channel), None);
    }
}

#[test]
fn a_copy_from_a_package_manager_has_no_feed() {
    let resources = tempfile::tempdir().unwrap();
    let config = release();
    for channel in BOTH {
        assert!(feed_of(&config, resources.path(), channel).is_some());
    }
    std::fs::write(resources.path().join("no-self-update"), "").unwrap();
    for channel in BOTH {
        assert_eq!(feed_of(&config, resources.path(), channel), None);
    }
}

#[test]
fn a_feed_that_is_not_alms_own_is_the_same_on_both_channels() {
    for own in [
        "http://127.0.0.1:4395/alm/latest.json",
        "https://github.com/somebody/else/releases/latest/download/latest.json",
        &format!("{REPOSITORY}/releases/download/v0.3.0/latest.json"),
    ] {
        let mut config = release();
        let updater = config.plugins.0.get_mut("updater").unwrap();
        updater["endpoints"] = serde_json::json!([own]);
        for channel in BOTH {
            let feed = feed_of(&config, Path::new("/nowhere"), channel);
            assert_eq!(feed, Some(url(own)));
        }
    }
}

#[test]
fn another_channel_forgets_what_was_put_off_and_is_looked_at_next() {
    let updates = Updates::default();
    let later = || updates.state().later.clone();
    let stable = updates.choice();
    assert_eq!(stable.channel, UpdateChannel::Stable, "until somebody says");
    assert!(!updates.follow(UpdateChannel::Stable));
    updates.put_off(stable, "0.2.0".to_owned());
    assert!(!updates.follow(UpdateChannel::Stable));
    assert_eq!(later().as_deref(), Some("0.2.0"), "it is still the same");

    // While it looks, or a question is on the screen.
    assert!(updates.begin(Why::Launch));
    assert!(updates.follow(UpdateChannel::Nightly));
    assert_eq!(updates.choice().channel, UpdateChannel::Nightly);
    assert_eq!(later(), None);
    assert!(!updates.begin(Why::Channel), "one at a time");
    updates.put_off(stable, "0.2.0".to_owned());
    assert_eq!(later(), None, "the question was about the other channel");
    assert!(updates.end(), "and then it looks at the new one");
    assert!(!updates.end(), "once");
    assert!(updates.follow(UpdateChannel::Stable), "and back");
    updates.put_off(stable, "0.2.0".to_owned());
    assert_eq!(later(), None, "that was before he left");
}

#[test]
fn an_answer_from_before_a_change_never_gets_into_the_menu() {
    let updates = Updates::default();
    let before = updates.choice();
    assert_eq!(updates.title(), menu::UPDATE_TITLE);
    assert!(updates.found(before, "0.2.0"));
    assert_eq!(updates.title(), "Install 0.2.0 and Restart…");

    assert!(updates.follow(UpdateChannel::Nightly));
    assert_eq!(updates.title(), menu::UPDATE_TITLE, "that was Stable's");
    assert!(!updates.found(before, "0.2.0"));
    assert_eq!(updates.title(), menu::UPDATE_TITLE);

    let nightly = "0.2.1-nightly.20261225.4";
    let now = updates.choice();
    assert!(updates.found(now, nightly));
    assert!(!updates.found(before, "0.2.0"));
    assert_eq!(updates.title(), format!("Install {nightly} and Restart…"));

    // The same channel again, and still another choice.
    assert!(updates.follow(UpdateChannel::Stable));
    for old in [before, now] {
        assert!(!updates.found(old, "0.2.0"));
    }
    assert_eq!(updates.title(), menu::UPDATE_TITLE);
}

/// The server in this app, with a folder of its own. Nothing tells `Updates` of a change there.
struct Studio {
    server: Server,
    updates: Updates,
    _folder: tempfile::TempDir,
}

impl Studio {
    async fn new() -> Self {
        use_ring();
        let folder = tempfile::tempdir().unwrap();
        let data = folder.path().join("data");
        let mut config = alm_api::config::Config::new(data.clone(), folder.path().join("media"));
        config.secrets = alm_api::secrets::SecretBackend::file(&data);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        Self {
            server: Server::start(config, listener).await.unwrap(),
            updates: Updates::default(),
            _folder: folder,
        }
    }

    /// As the page does it.
    async fn choose(&self, channel: &str) {
        let answer = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .patch(format!("{}/api/settings", self.server.origin()))
            .header(
                "cookie",
                format!("{}={}", alm_api::COOKIE, self.server.owner_token()),
            )
            .header("content-type", "application/json")
            .header("x-alm", "1")
            .body(serde_json::json!({ "updateChannel": channel }).to_string())
            .send()
            .await
            .unwrap();
        assert_eq!(answer.status(), 200);
    }

    async fn fetch(
        &self,
        choice: Choice,
        download: impl Future<Output = Result<Vec<u8>, String>>,
    ) -> Fetched {
        let is_wanted = || self.updates.still_wants(Some(&self.server), choice);
        fetch(is_wanted, download).await
    }
}

#[tokio::test]
async fn a_change_that_nobody_told_of_yet_ends_an_offer() {
    let studio = Studio::new().await;
    studio.choose("nightly").await;
    assert!(studio.updates.follow(UpdateChannel::Nightly));
    let nightly = studio.updates.choice();
    let archive = async || Ok(b"new".to_vec());
    let fetched = studio.fetch(nightly, archive()).await;
    assert!(matches!(fetched, Fetched::Archive(archive) if archive == b"new"));
    let failed = studio.fetch(nightly, async { Err("gone".to_owned()) });
    assert!(matches!(failed.await, Fetched::Failed));

    // While the question is on the screen.
    assert!(studio.updates.found(nightly, "0.2.1-nightly.20261225.4"));
    studio.choose("stable").await;
    assert_eq!(studio.updates.choice(), nightly, "nobody has said so");
    let never = async { panic!("it began to download") };
    let fetched = studio.fetch(nightly, never).await;
    assert!(matches!(fetched, Fetched::Superseded));
    assert_eq!(studio.updates.choice().channel, UpdateChannel::Stable);
    assert_eq!(studio.updates.title(), menu::UPDATE_TITLE);
    studio.server.stop().await;
}

#[tokio::test]
async fn a_change_during_the_download_throws_the_archive_away() {
    let studio = Studio::new().await;
    let archive = || Ok(b"new".to_vec());
    for (from, to, result) in [
        ("nightly", "stable", archive()),
        ("stable", "nightly", archive()),
        ("nightly", "stable", Err("gone".to_owned())),
    ] {
        studio.choose(from).await;
        studio.updates.follow(studio.server.update_channel().await);
        let choice = studio.updates.choice();
        let download = async {
            studio.choose(to).await;
            result
        };
        let fetched = studio.fetch(choice, download).await;
        assert!(matches!(fetched, Fetched::Superseded), "{from} to {to}");
    }
    // He went there and back, and somebody noticed.
    let choice = studio.updates.choice();
    let download = async {
        for channel in [UpdateChannel::Nightly, UpdateChannel::Stable] {
            studio.updates.follow(channel);
        }
        archive()
    };
    let fetched = studio.fetch(choice, download).await;
    assert!(matches!(fetched, Fetched::Superseded));
    studio.server.stop().await;
}

#[test]
fn only_a_new_channel_is_looked_at_as_soon_as_there_is_time() {
    let updates = Updates::default();
    assert!(updates.begin(Why::Channel));
    for why in [Why::Timer, Why::Focus, Why::Menu] {
        assert!(!updates.begin(why));
    }
    assert!(!updates.end());
}

#[test]
fn up_to_date_says_on_which_channel() {
    let nightly = "0.1.1-nightly.20261225.4";
    for (version, channel, says) in [
        (
            "0.1.0",
            UpdateChannel::Stable,
            "Version 0.1.0 is the newest on Stable.",
        ),
        (
            "0.1.0",
            UpdateChannel::Nightly,
            "Version 0.1.0 is the newest on Nightly.",
        ),
        (
            nightly,
            UpdateChannel::Nightly,
            "Version 0.1.1-nightly.20261225.4 is the newest on Nightly.",
        ),
        (
            nightly,
            UpdateChannel::Stable,
            "Version 0.1.1-nightly.20261225.4 is newer than anything on Stable.",
        ),
    ] {
        assert_eq!(newest(version, channel), says);
    }
}

#[test]
fn a_release_on_github_has_its_archive_in_its_own_folder() {
    let feed = feed_of(&release(), Path::new("/nowhere"), UpdateChannel::Stable).unwrap();
    let base = format!("{REPOSITORY}/releases/download");
    for kind in os::UPDATES {
        let name = format!("alm_0.3.0-beta.1_{OS}_{ARCH}{kind}");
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
            // Another file of that very release.
            format!("{base}/v0.3.0-beta.1/alm_0.3.0_{OS}_{ARCH}{kind}"),
            format!("{base}/v0.3.0-beta.1/alm_0.3.0-beta.1_{OS}_sparc{kind}"),
            format!("{base}/v0.3.0-beta.1/alm_0.3.0-beta.1_plan9_{ARCH}{kind}"),
            format!("{base}/v0.3.0-beta.1/alm_0.3.0-beta.1_{OS}_{ARCH}-2{kind}"),
            format!("{base}/v0.3.0-beta.1/x{name}"),
            format!("{base}/v0.3.0-beta.1/update{kind}"),
            format!("{base}/v0.3.0-beta.1/{kind}"),
        ] {
            assert!(!trusted(&feed, "0.3.0-beta.1", &url(&bad)), "{bad}");
        }
    }
}

#[test]
fn the_nightly_feed_leads_only_to_a_release_of_that_version() {
    let feed = feed_of(&release(), Path::new("/nowhere"), UpdateChannel::Nightly).unwrap();
    let base = format!("{REPOSITORY}/releases/download");
    let version = "0.1.1-nightly.20261225.4";
    for kind in os::UPDATES {
        let name = format!("alm_{version}_{OS}_{ARCH}{kind}");
        let good = url(&format!("{base}/v{version}/{name}"));
        assert!(trusted(&feed, version, &good), "{good}");
        // A stable release and a beta come along here too.
        for version in ["0.2.0", "0.2.0-beta.1"] {
            let good = url(&format!(
                "{base}/v{version}/alm_{version}_{OS}_{ARCH}{kind}"
            ));
            assert!(trusted(&feed, version, &good), "{good}");
        }
        let raw =
            "https://raw.githubusercontent.com/spaghettisoft-hq/artificial-light-and-meatballs";
        for bad in [
            // Beside the feed, or anywhere else on its server.
            format!("{raw}/feeds/{name}"),
            format!("{raw}/feeds/v{version}/{name}"),
            format!("https://raw.githubusercontent.com{}", good.path()),
            format!(
                "https://release-assets.githubusercontent.com{}",
                good.path()
            ),
            format!("https://github.com.evil.test{}", good.path()),
            format!("http://github.com{}", good.path()),
            format!("https://github.com:8443{}", good.path()),
            format!("https://{NAME}@github.com{}", good.path()),
            // Another project, another version, or no release.
            format!("https://github.com/somebody/else/releases/download/v{version}/{name}"),
            format!("{base}/v0.1.1/{name}"),
            format!("{base}/v0.1.1-nightly.20261225.42/{name}"),
            format!("{base}/v0.1.1-nightly.20261224.4/{name}"),
            format!("{REPOSITORY}/releases/latest/download/{name}"),
            format!("{REPOSITORY}/raw/feeds/{name}"),
            // Tricks.
            format!("{base}/v{version}/%2e%2e%2fv0.1.0%2f{name}"),
            format!("{base}/v{version}/../v0.1.0/{name}"),
            format!("{base}/v{version}/more/{name}"),
            format!("{good}?to=evil"),
            format!("{good}#evil"),
            format!("{good}.zip"),
            format!("{base}/v{version}/nightly.json"),
            format!("{base}/v{version}/alm_0.1.1_{OS}_{ARCH}{kind}"),
            format!("{base}/v{version}/update{kind}"),
        ] {
            assert!(!trusted(&feed, version, &url(&bad)), "{bad}");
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
    let nightly = url(NIGHTLY);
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
    // GitHub answers for the nightly feed itself, so nothing leads there, and nothing leads on from it.
    assert!(!may_follow(&asked(&[&newest]), &nightly));
    assert!(!may_follow(&asked(&[&newest, &release]), &nightly));
    for next in [&newest, &release, &file, &evil, &nightly] {
        assert!(!may_follow(&asked(&[&nightly]), next), "{next}");
    }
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

/// A real `.app.tar.gz` that `scripts/sign-update.mjs` signed for 0.3.0. Tauri's own CLI made the key, with a password, and
/// nobody has the private half any more. `scripts/sign-update.test.mjs` checks the same file.
const SIGNED: &str = include_str!("tests/signed-update.json");

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Signed {
    version: String,
    name: String,
    archive: String,
    signature: String,
    pubkey: String,
    other_pubkey: String,
}

impl Signed {
    fn new() -> Self {
        serde_json::from_str(SIGNED).unwrap()
    }

    fn archive(&self) -> Vec<u8> {
        (0..self.archive.len())
            .step_by(2)
            .map(|at| u8::from_str_radix(self.archive.get(at..at + 2).unwrap(), 16).unwrap())
            .collect()
    }

    /// What Tauri's updater makes of it when the feed offers it as `version` and the app has the key `pubkey`. Before it
    /// installs any bytes, it asks `Update::verify`, and nobody else.
    fn offered(&self, version: &str, pubkey: &str) -> Update {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let mut updater = release().plugins.0.remove("updater").unwrap();
        updater["pubkey"] = pubkey.into();
        let mut context = mock_context(noop_assets());
        context.package_info_mut().version = "0.2.0".parse().unwrap();
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".to_owned(), updater);
        let app = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let platform = "darwin-aarch64";
        let manifest = serde_json::json!({ "version": version, "platforms": { platform: {
            "url": format!("{REPOSITORY}/releases/download/v{version}/{}", self.name),
            "signature": self.signature,
        } } });
        let updater = app.handle().updater_builder().target(platform).build();
        let update = updater.unwrap().restore_update(manifest).unwrap();
        update.expect("it is newer")
    }
}

#[test]
fn an_archive_from_the_release_workflows_signer_is_taken() {
    let signed = Signed::new();
    signed
        .offered(&signed.version, &signed.pubkey)
        .verify(&signed.archive())
        .unwrap();
}

#[test]
fn an_archive_from_that_signer_is_only_good_for_its_version_its_bytes_and_its_key() {
    use tauri_plugin_updater::Error;
    let signed = Signed::new();
    let archive = signed.archive();
    for version in ["0.3.1", "0.3.0-beta.1", "0.4.0"] {
        let refused = signed.offered(version, &signed.pubkey).verify(&archive);
        assert!(
            matches!(refused, Err(Error::SignedVersionMismatch { .. })),
            "{version}: {refused:?}"
        );
    }
    let mut tampered = archive.clone();
    tampered[archive.len() / 2] ^= 1;
    for (why, bytes, pubkey) in [
        ("another archive", tampered.as_slice(), &signed.pubkey),
        (
            "half of it",
            archive.split_at(archive.len() / 2).0,
            &signed.pubkey,
        ),
        ("another key", archive.as_slice(), &signed.other_pubkey),
    ] {
        let refused = signed.offered(&signed.version, pubkey).verify(bytes);
        assert!(
            matches!(refused, Err(Error::Minisign(_))),
            "{why}: {refused:?}"
        );
    }
}
