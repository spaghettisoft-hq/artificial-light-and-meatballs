use std::collections::HashMap;
use std::io::Cursor;

use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;

const CONFIG: &str = include_str!("../../tauri.conf.json");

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
    assert!(trusted(
        &feed,
        &Url::parse(&format!("{base}/alm-0.2.0.app.tar.gz")).unwrap()
    ));
    for bad in [
        "https://evil.test/alm/alm-0.2.0.app.tar.gz",
        "https://updates.example.evil.test:4395/alm/alm-0.2.0.app.tar.gz",
        "https://updates.example:4398/alm/alm-0.2.0.app.tar.gz",
        "http://updates.example:4395/alm/alm-0.2.0.app.tar.gz",
        "https://x@updates.example:4395/alm/alm-0.2.0.app.tar.gz",
        "https://updates.example:4395/other/alm-0.2.0.app.tar.gz",
        "https://updates.example:4395/alm/../other/x.app.tar.gz",
        "https://updates.example:4395/alm/%2e%2e%2fx.app.tar.gz",
        "https://updates.example:4395/almx.app.tar.gz",
        "https://updates.example:4395/alm/alm-0.2.0.app.tar.gz?to=evil",
        "https://updates.example:4395/alm/latest.json",
    ] {
        assert!(!trusted(&feed, &Url::parse(bad).unwrap()), "{bad}");
    }
}

/// A feed on this machine, an installed 0.2.0 and a key that signs for both.
struct Stage {
    origin: String,
    listener: TcpListener,
    keys: minisign::KeyPair,
    folder: tempfile::TempDir,
}

impl Stage {
    async fn new() -> Self {
        use_ring();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let folder = tempfile::tempdir().unwrap();
        let program = folder.path().join("ALM.app/Contents/MacOS");
        std::fs::create_dir_all(&program).unwrap();
        std::fs::write(program.join("alm"), "old").unwrap();
        Self {
            origin,
            listener,
            keys: minisign::KeyPair::generate_unencrypted_keypair().unwrap(),
            folder,
        }
    }

    fn installed(&self) -> String {
        std::fs::read_to_string(self.folder.path().join("ALM.app/Contents/MacOS/alm")).unwrap()
    }

    /// As `tauri build` signs: base64 around a signature whose comment names the version.
    fn sign(&self, archive: &[u8], version: &str) -> String {
        let comment = format!("timestamp:1\tfile:ALM.app.tar.gz\tversion:{version}");
        let signature = minisign::sign(
            Some(&self.keys.pk),
            &self.keys.sk,
            Cursor::new(archive),
            Some(&comment),
            None,
        )
        .unwrap();
        base64(&signature.into_string())
    }

    /// What this app finds, and what installing it does, when the feed serves these files.
    async fn update(
        self,
        manifest: serde_json::Value,
        archive: Vec<u8>,
    ) -> (Result<Option<String>, String>, String) {
        let files = HashMap::from([
            (
                "/alm/latest.json".to_owned(),
                manifest.to_string().into_bytes(),
            ),
            ("/alm/alm.app.tar.gz".to_owned(), archive),
        ]);
        let feed = Url::parse(&format!("{}/alm/latest.json", self.origin)).unwrap();
        let mut context = mock_context(noop_assets());
        context.config_mut().version = Some("0.2.0".to_owned());
        context.package_info_mut().version = "0.2.0".parse().unwrap();
        context.config_mut().plugins.0.insert(
            "updater".to_owned(),
            serde_json::json!({
                "endpoints": [feed.as_str()],
                "pubkey": base64(&self.keys.pk.to_box().unwrap().into_string()),
                "requireSignedVersion": true,
                "dangerousInsecureTransportProtocol": true,
            }),
        );
        let app: tauri::App<MockRuntime> = mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap();
        let program = self.folder.path().join("ALM.app/Contents/MacOS/alm");
        let builder = app.handle().updater_builder().executable_path(program);
        let work = async {
            let Some(update) = find(builder, Some(feed)).await? else {
                return Ok(None);
            };
            update
                .download_and_install(|_, _| (), || ())
                .await
                .map_err(|error| error.to_string())?;
            Ok(Some(update.version))
        };
        let found = tokio::select! {
            found = work => found,
            () = serve(&self.listener, &files) => Err("the feed stopped".to_owned()),
        };
        (found, self.installed())
    }

    fn manifest(&self, version: &str, signature: &str) -> serde_json::Value {
        serde_json::json!({
            "version": version,
            "platforms": { "darwin-aarch64": {
                "url": format!("{}/alm/alm.app.tar.gz", self.origin), "signature": signature
            } },
            // For a first install. The updater must not mind it.
            "dmg": { "url": "https://elsewhere.test/alm.dmg", "signature": "", "sha256": "" },
        })
    }
}

async fn serve(listener: &TcpListener, files: &HashMap<String, Vec<u8>>) {
    while let Ok((mut socket, _)) = listener.accept().await {
        let mut request = [0_u8; 4096];
        let read = socket.read(&mut request).await.unwrap_or_default();
        let head = String::from_utf8_lossy(&request[..read]).into_owned();
        let path = head.split(' ').nth(1).unwrap_or_default().to_owned();
        let (status, body) = files
            .get(&path)
            .map_or(("404 Not Found", Vec::new()), |body| {
                ("200 OK", body.clone())
            });
        let head = format!(
            "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
            body.len()
        );
        drop(socket.write_all(&[head.into_bytes(), body].concat()).await);
    }
}

fn base64(text: &str) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for three in text.as_bytes().chunks(3) {
        let bits = three
            .iter()
            .fold(0_u32, |bits, byte| (bits << 8) | u32::from(*byte))
            << (8 * (3 - three.len()));
        for place in 0..4 {
            let index = usize::try_from((bits >> (18 - 6 * place)) & 63).unwrap();
            out.push(if place <= three.len() {
                char::from(LETTERS[index])
            } else {
                '='
            });
        }
    }
    out
}

/// A real `.app.tar.gz` whose program is the word `new`. Its folder has another name than the
/// installed app, as 0.1.1 has after 0.1.0.
fn archive() -> Vec<u8> {
    let folder = tempfile::tempdir().unwrap();
    let program = folder.path().join("alm-new.app/Contents/MacOS");
    std::fs::create_dir_all(&program).unwrap();
    std::fs::write(program.join("alm"), "new").unwrap();
    let made = std::process::Command::new("/usr/bin/tar")
        .args(["-czf", "-", "-C"])
        .arg(folder.path())
        .arg("alm-new.app")
        .env("COPYFILE_DISABLE", "1")
        .output()
        .unwrap();
    assert!(made.status.success());
    made.stdout
}

#[tokio::test]
async fn a_signed_newer_version_installs() {
    let stage = Stage::new().await;
    let archive = archive();
    let manifest = stage.manifest("0.3.0", &stage.sign(&archive, "0.3.0"));
    assert_eq!(
        stage.update(manifest, archive).await,
        (Ok(Some("0.3.0".to_owned())), "new".to_owned())
    );
}

#[tokio::test]
async fn a_tampered_archive_is_refused() {
    let stage = Stage::new().await;
    let mut archive = archive();
    let manifest = stage.manifest("0.3.0", &stage.sign(&archive, "0.3.0"));
    let middle = archive.len() / 2;
    archive[middle] ^= 1;
    let (found, installed) = stage.update(manifest, archive).await;
    assert!(found.is_err(), "{found:?}");
    assert_eq!(installed, "old");
}

#[tokio::test]
async fn an_archive_signed_by_another_key_is_refused() {
    let (stage, stranger) = (Stage::new().await, Stage::new().await);
    let archive = archive();
    let manifest = stage.manifest("0.3.0", &stranger.sign(&archive, "0.3.0"));
    let (found, installed) = stage.update(manifest, archive).await;
    assert!(found.is_err(), "{found:?}");
    assert_eq!(installed, "old");
}

#[tokio::test]
async fn an_older_version_is_not_an_update() {
    for version in ["0.1.9", "0.2.0"] {
        let stage = Stage::new().await;
        let archive = archive();
        let manifest = stage.manifest(version, &stage.sign(&archive, version));
        assert_eq!(
            stage.update(manifest, archive).await,
            (Ok(None), "old".to_owned()),
            "{version}"
        );
    }
}

#[tokio::test]
async fn an_older_archive_under_a_newer_number_is_refused() {
    let stage = Stage::new().await;
    let archive = archive();
    let manifest = stage.manifest("0.3.0", &stage.sign(&archive, "0.1.0"));
    let (found, installed) = stage.update(manifest, archive).await;
    assert!(found.is_err(), "{found:?}");
    assert_eq!(installed, "old");
}

#[tokio::test]
async fn a_foreign_download_address_is_refused() {
    let stage = Stage::new().await;
    let archive = archive();
    let mut manifest = stage.manifest("0.3.0", &stage.sign(&archive, "0.3.0"));
    manifest["platforms"]["darwin-aarch64"]["url"] = "https://evil.test/alm/alm.app.tar.gz".into();
    let (found, installed) = stage.update(manifest, archive).await;
    assert!(found.unwrap_err().contains("refused"));
    assert_eq!(installed, "old");
}
