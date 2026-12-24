use super::*;

#[cfg(target_os = "macos")]
mod mac;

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
    for kind in os::UPDATES {
        let good = Url::parse(&format!("{base}/alm-0.2.0{kind}")).unwrap();
        assert!(trusted(&feed, &good), "{good}");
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
            assert!(!trusted(&feed, &Url::parse(&bad).unwrap()), "{bad}");
        }
    }
}
