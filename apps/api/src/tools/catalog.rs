//! What this computer can use, and what of it is here. `engines/tools` does the installing, and this reads the
//! same files by the same rules: `catalog.ts`, `select.ts` and `install.ts`.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The list that the worker installs from, as it was when this server was built.
const CURATED: &str = include_str!("../../../../engines/tools/catalog.json");
const CUSTOM_MODELS: &str = "custom-models.json";
const SELECTION: &str = "selection.json";
const RECEIPT: &str = "receipt.json";
/// What every model needs that is told how words sound.
const PHONEMIZER: &str = "espeak-phonemizer";
pub(super) const RECOMMENDED: &str = "recommended";
pub(super) const NONE: &str = "none";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Tool,
    Phonemes,
    Tts,
    Stt,
}

/// What a sound may be used for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Rights {
    Cleared,
    Temp,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct License {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

/// Something ALM can use, as it is on this system.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    pub(super) id: String,
    pub(super) kind: Kind,
    version: String,
    pub(super) name: String,
    description: String,
    pub(super) recommended: bool,
    pub(super) requires: Vec<String>,
    /// How many bytes there are to download, as far as anybody knows.
    size_bytes: u64,
    license: License,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attribution: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_rights: Option<Rights>,
    /// Whether a person added it on this computer.
    custom: bool,
    #[serde(skip)]
    files: Vec<Part>,
}

/// One file to get, and where what is in it goes.
#[derive(Debug, Clone)]
struct Part {
    /// What the receipt says it was made from.
    from: String,
    paths: Vec<String>,
}

// -------------------------------------------------------------------------------------------------
// ALM's own list
// -------------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct Curated {
    entries: Vec<CuratedEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CuratedEntry {
    id: String,
    kind: Kind,
    version: String,
    name: String,
    description: String,
    #[serde(default)]
    recommended: bool,
    #[serde(default)]
    requires: Vec<String>,
    license: License,
    source: Option<String>,
    attribution: Option<String>,
    output_rights: Option<Rights>,
    platforms: BTreeMap<String, Build>,
}

/// An entry on one system, with only what differs there.
#[derive(Debug, Deserialize)]
struct Build {
    files: Vec<CuratedFile>,
    version: Option<String>,
    license: Option<License>,
    source: Option<String>,
}

/// A file with its `path`, or an archive with what to `take` out of it.
#[derive(Debug, Deserialize)]
struct CuratedFile {
    bytes: u64,
    sha256: String,
    path: Option<String>,
    #[serde(default)]
    take: BTreeMap<String, String>,
}

impl CuratedEntry {
    /// Nothing when there is none for this system.
    fn on(mut self, platform: Option<&str>) -> Option<Entry> {
        let own = platform.and_then(|platform| self.platforms.remove(platform));
        let build = own.or_else(|| self.platforms.remove("any"))?;
        Some(Entry {
            id: self.id,
            kind: self.kind,
            version: build.version.unwrap_or(self.version),
            name: self.name,
            description: self.description,
            recommended: self.recommended,
            requires: self.requires,
            size_bytes: build.files.iter().map(|file| file.bytes).sum(),
            license: build.license.unwrap_or(self.license),
            source: build.source.or(self.source),
            attribution: self.attribution,
            output_rights: self.output_rights,
            custom: false,
            files: build.files.into_iter().map(CuratedFile::part).collect(),
        })
    }
}

impl CuratedFile {
    fn part(self) -> Part {
        Part {
            from: self.sha256,
            paths: self
                .path
                .into_iter()
                .chain(self.take.into_values())
                .collect(),
        }
    }
}

/// What this computer is to the catalog. On any other one, only what runs everywhere is there.
pub(super) fn this_platform() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Some("win-x64"),
        ("macos", "aarch64") => Some("mac-arm64"),
        ("macos", "x86_64") => Some("mac-x64"),
        ("linux", "x86_64") => Some("linux-x64"),
        _ => None,
    }
}

/// ALM's own list for one system, and every id in it for any system.
#[derive(Debug)]
pub(super) struct Own {
    entries: Vec<Entry>,
    /// Somebody's own model can't have one of these. The same id would be something else elsewhere.
    ids: BTreeSet<String>,
}

impl Own {
    pub(super) fn on(platform: Option<&str>) -> serde_json::Result<Self> {
        let Curated { entries } = serde_json::from_str(CURATED)?;
        let ids = entries.iter().map(|entry| entry.id.clone()).collect();
        let here = entries.into_iter().filter_map(|entry| entry.on(platform));
        Ok(Self {
            entries: here.collect(),
            ids,
        })
    }
}

// -------------------------------------------------------------------------------------------------
// What a person added
// -------------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CustomList {
    version: u8,
    models: Vec<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CustomModel {
    kind: Kind,
    adapter: String,
    id: String,
    version: String,
    name: String,
    description: Option<String>,
    license: Option<String>,
    output_rights: Option<Rights>,
    voices: Option<BTreeMap<String, String>>,
    files: Vec<CustomFile>,
}

/// A file that is on this computer already, or one from an address that comes with its checksum.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CustomFile {
    path: String,
    file: Option<PathBuf>,
    url: Option<String>,
    sha256: Option<String>,
    bytes: Option<u64>,
}

impl CustomFile {
    fn is_fine(&self) -> bool {
        let is_checksum = |text: &str| {
            text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        };
        let has_good_sum = self.sha256.as_deref().is_none_or(is_checksum);
        let is_from_somewhere = match (&self.file, &self.url) {
            (Some(file), None) => file.is_absolute() && self.bytes.is_none(),
            (None, Some(url)) => {
                is_safe_address(url) && self.sha256.is_some() && self.bytes != Some(0)
            }
            _ => false,
        };
        is_path_inside(&self.path) && has_good_sum && is_from_somewhere
    }

    fn part(self) -> Part {
        let own = |file: PathBuf| file.to_string_lossy().into_owned();
        Part {
            from: self
                .sha256
                .or_else(|| self.file.map(own))
                .unwrap_or_default(),
            paths: vec![self.path],
        }
    }
}

impl CustomModel {
    /// Whether the worker would take it too. It says what is wrong with one, and this only leaves it out.
    fn is_fine(&self) -> bool {
        let is_id = is_word(&self.id, ".-", |b| {
            b.is_ascii_lowercase() || b.is_ascii_digit()
        });
        let is_reserved = [RECOMMENDED, NONE, SELECTION, CUSTOM_MODELS].contains(&self.id.as_str());
        let is_version = is_word(&self.version, ".+-", |b| b.is_ascii_alphanumeric());
        let has_words = [
            Some(&self.name),
            self.description.as_ref(),
            self.license.as_ref(),
        ];
        let has_words = has_words
            .into_iter()
            .flatten()
            .all(|text| !text.trim().is_empty());
        is_id
            && !is_reserved
            && is_version
            && has_words
            && self.files.iter().all(CustomFile::is_fine)
            && self.has_its_files()
    }

    /// Whether everything is there that its adapter looks for, and nothing twice.
    fn has_its_files(&self) -> bool {
        let paths: BTreeSet<&str> = self.files.iter().map(|file| file.path.as_str()).collect();
        let small: BTreeSet<String> = paths.iter().map(|path| path.to_lowercase()).collect();
        let needed: &[&str] = match (self.kind, self.adapter.as_str()) {
            (Kind::Tts, "kokoro") => &["tokenizer.json", "onnx/model.onnx"],
            (Kind::Tts, "piper-onnx") => &["model.onnx", "model.onnx.json"],
            (Kind::Stt, "parakeet" | "whisper") => &["model.bin"],
            _ => return false,
        };
        let is_listener = self.kind == Kind::Stt;
        let has_too_much = is_listener && (self.voices.is_some() || self.output_rights.is_some());
        small.len() == self.files.len()
            && !has_too_much
            && needed.iter().all(|path| paths.contains(path))
            && self.has_its_voices(&paths)
    }

    fn has_its_voices(&self, paths: &BTreeSet<&str>) -> bool {
        let none = BTreeMap::new();
        let voices = self.voices.as_ref().unwrap_or(&none);
        let is_voice_id = |id: &str| {
            let parts = id.split_once('_');
            parts.is_some_and(|(family, name)| {
                family.len() == 2
                    && !name.is_empty()
                    && [family, name]
                        .concat()
                        .bytes()
                        .all(|b| b.is_ascii_lowercase())
            })
        };
        if !voices
            .iter()
            .all(|(id, own)| is_voice_id(id) && !own.trim().is_empty())
        {
            return false;
        }
        // Kokoro has a file for each voice, so there a voice is the name of a file.
        let has_file = |own: &str| {
            let own = own.trim();
            is_word(own, ".+-", |b| b.is_ascii_alphanumeric() || b == b'_')
                && paths.contains(format!("voices/{own}.bin").as_str())
        };
        self.adapter != "kokoro"
            || if voices.is_empty() {
                has_file("af_heart")
            } else {
                voices.values().all(|own| has_file(own))
            }
    }

    fn entry(self) -> Entry {
        let or = |text: Option<String>, usual: &str| {
            text.map_or_else(|| usual.to_owned(), |text| text.trim().to_owned())
        };
        let is_voice = self.kind == Kind::Tts;
        let to_download = self.files.iter().filter(|file| file.url.is_some());
        Entry {
            // Somebody typed these numbers, so they may be too large to add up.
            size_bytes: to_download
                .filter_map(|file| file.bytes)
                .fold(0u64, u64::saturating_add),
            id: self.id,
            kind: self.kind,
            version: self.version,
            name: self.name.trim().to_owned(),
            description: or(self.description, "Added on this computer."),
            recommended: false,
            requires: is_voice
                .then(|| PHONEMIZER.to_owned())
                .into_iter()
                .collect(),
            license: License {
                name: or(self.license, "Unknown"),
                url: None,
            },
            source: None,
            attribution: None,
            output_rights: is_voice.then(|| self.output_rights.unwrap_or(Rights::Temp)),
            custom: true,
            files: self.files.into_iter().map(CustomFile::part).collect(),
        }
    }
}

/// Letters that `is_letter` takes, with one of `joints` between them at a time.
fn is_word(text: &str, joints: &str, is_letter: impl Fn(u8) -> bool) -> bool {
    let is_joint = |letter: char| joints.contains(letter);
    let mut parts = text.split(is_joint);
    text.len() <= 80 && parts.all(|part| !part.is_empty() && part.bytes().all(&is_letter))
}

/// A place inside the entry's own folder, on every system.
fn is_path_inside(path: &str) -> bool {
    let is_part = |part: &str| {
        let is_word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
        part.bytes().next().is_some_and(is_word)
            && part
                .bytes()
                .all(|b| is_word(b) || matches!(b, b'.' | b'+' | b'-'))
    };
    path.split('/').all(is_part) && !path.eq_ignore_ascii_case(RECEIPT)
}

/// Plain http is only for this computer itself.
fn is_safe_address(address: &str) -> bool {
    if address.starts_with("https://") {
        return address.len() > "https://".len();
    }
    let here = address.strip_prefix("http://").unwrap_or_default();
    let host = here.split(['/', '?', '#']).next().unwrap_or_default();
    let name = match host.strip_prefix("[::1]") {
        Some(port) => ("[::1]", port),
        None => host.split_at(host.find(':').unwrap_or(host.len())),
    };
    let is_port = |port: &str| {
        port.is_empty()
            || port
                .strip_prefix(':')
                .is_some_and(|port| port.bytes().all(|b| b.is_ascii_digit()))
    };
    matches!(name.0, "127.0.0.1" | "localhost" | "[::1]") && is_port(name.1)
}

fn read_custom(folder: &Path, taken: &BTreeSet<String>) -> Vec<Entry> {
    let list = fs::read_to_string(folder.join(CUSTOM_MODELS)).unwrap_or_default();
    let list = serde_json::from_str(&list).ok();
    let list = list.filter(|list: &CustomList| list.version == 1);
    let mut taken = taken.clone();
    list.into_iter()
        .flat_map(|list| list.models)
        .filter_map(|model| serde_json::from_value::<CustomModel>(model).ok())
        .filter(|model| model.is_fine() && taken.insert(model.id.clone()))
        .map(CustomModel::entry)
        .collect()
}

/// Everything this computer can use: what ALM knows, and what a person added.
pub(super) fn load(folder: &Path, own: &Own) -> Vec<Entry> {
    let mut entries = own.entries.clone();
    entries.extend(read_custom(folder, &own.ids));
    entries
}

// -------------------------------------------------------------------------------------------------
// What is here
// -------------------------------------------------------------------------------------------------

/// Says what was checked when it was installed. Without one a folder counts as unfinished.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    version: u8,
    from: Vec<String>,
    files: Vec<Installed>,
    #[expect(
        dead_code,
        reason = "without it the installer starts over, so it has to be there"
    )]
    installed_at: String,
}

#[derive(Debug, Deserialize)]
struct Installed {
    path: String,
    bytes: u64,
}

impl Entry {
    /// Whether all of it is in its folder, by its receipt. It reads no model, so it is quick.
    pub(super) fn is_installed(&self, folder: &Path) -> bool {
        // The system's own voices have nothing to install.
        self.files.is_empty() || self.has_receipt(&folder.join(&self.id).join(&self.version))
    }

    fn has_receipt(&self, home: &Path) -> bool {
        let receipt = fs::read_to_string(home.join(RECEIPT)).ok();
        let receipt = receipt.and_then(|text| serde_json::from_str::<Receipt>(&text).ok());
        let Some(receipt) = receipt.filter(|receipt| receipt.version == 1) else {
            return false;
        };
        let mut sizes = BTreeMap::new();
        for file in &receipt.files {
            sizes.insert(file.path.as_str(), file.bytes);
        }
        let is_there = |path: &String| {
            let file = fs::metadata(home.join(path)).ok();
            let bytes = file.filter(fs::Metadata::is_file).map(|file| file.len());
            bytes.is_some() && bytes == sizes.get(path.as_str()).copied()
        };
        self.files.iter().map(|part| &part.from).eq(&receipt.from)
            && self.files.iter().flat_map(|part| &part.paths).all(is_there)
    }
}

// -------------------------------------------------------------------------------------------------
// What a person chose
// -------------------------------------------------------------------------------------------------

/// An id from the catalog, or `recommended`, which follows ALM's own pick through every release, or `none`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Selection {
    pub(super) tts: String,
    pub(super) stt: String,
}

/// Nothing until a person has chosen. Until then ALM goes by its own pick, and downloads none of it.
pub(super) fn read_selection(folder: &Path) -> Option<Selection> {
    #[derive(Deserialize)]
    struct Saved {
        version: u8,
        #[serde(flatten)]
        chosen: Selection,
    }
    let saved = fs::read_to_string(folder.join(SELECTION)).ok()?;
    let saved: Saved = serde_json::from_str(&saved).ok()?;
    let Selection { tts, stt } = &saved.chosen;
    (saved.version == 1 && !tts.is_empty() && !stt.is_empty()).then_some(saved.chosen)
}

pub(super) fn write_selection(folder: &Path, chosen: &Selection) -> std::io::Result<()> {
    #[derive(Serialize)]
    struct Saved<'a> {
        version: u8,
        #[serde(flatten)]
        chosen: &'a Selection,
    }
    fs::create_dir_all(folder)?;
    let text = serde_json::to_string_pretty(&Saved { version: 1, chosen })?;
    crate::small_file::write(&folder.join(SELECTION), &format!("{text}\n"))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn every_system_gets_the_recommended_ones() {
        for platform in ["win-x64", "mac-arm64", "mac-x64", "linux-x64"] {
            let own = Own::on(Some(platform)).unwrap();
            let recommended = own.entries.iter().filter(|entry| entry.recommended);
            let kinds: Vec<Kind> = recommended.map(|entry| entry.kind).collect();
            assert_eq!(kinds, [Kind::Tool, Kind::Tts, Kind::Stt], "{platform}");
            let ids: Vec<&str> = own.entries.iter().map(|entry| entry.id.as_str()).collect();
            for entry in &own.entries {
                assert!(entry.requires.iter().all(|id| ids.contains(&id.as_str())));
                let paths = entry.files.iter().flat_map(|part| &part.paths);
                assert!(paths.clone().all(|path| is_path_inside(path)));
                assert!(entry.files.is_empty() || paths.count() > 0, "{}", entry.id);
            }
        }
        let elsewhere = Own::on(None).unwrap();
        assert!(
            elsewhere
                .entries
                .iter()
                .all(|entry| entry.kind != Kind::Tool)
        );
        assert!(elsewhere.ids.contains("ffmpeg"));
    }

    #[test]
    fn a_model_the_worker_would_refuse_is_left_out() {
        let sum = "0".repeat(64);
        let good = json!({ "kind": "stt", "adapter": "whisper", "id": "mine", "version": "1", "name": "Mine",
            "files": [{ "path": "model.bin", "url": "https://example.com/m", "sha256": sum }] });
        let is_fine = |change: Value| {
            let mut model = good.clone();
            model
                .as_object_mut()
                .unwrap()
                .extend(change.as_object().unwrap().clone());
            serde_json::from_value::<CustomModel>(model).is_ok_and(|model| model.is_fine())
        };
        let file = |file: Value| json!({ "files": [file] });
        assert!(is_fine(json!({})));
        for here in [
            "http://127.0.0.1:81/m",
            "http://localhost/m",
            "http://[::1]:81/m",
        ] {
            assert!(is_fine(file(
                json!({ "path": "model.bin", "url": here, "sha256": sum })
            )));
        }
        for bad in [
            json!({ "id": "none" }),
            json!({ "id": "../mine" }),
            json!({ "id": "Mine" }),
            json!({ "version": ".." }),
            json!({ "name": " " }),
            json!({ "adapter": "kokoro" }),
            json!({ "kind": "tool" }),
            json!({ "sparkle": true }),
            json!({ "voices": {} }),
            json!({ "files": [] }),
            file(json!({ "path": "../model.bin", "url": "https://example.com/m", "sha256": sum })),
            file(json!({ "path": "model.bin", "url": "https://example.com/m" })),
            file(json!({ "path": "model.bin", "url": "http://example.com/m", "sha256": sum })),
            file(
                json!({ "path": "model.bin", "url": "http://localhost@example.com/m", "sha256": sum }),
            ),
            file(
                json!({ "path": "model.bin", "url": "http://localhost:1@example.com/m", "sha256": sum }),
            ),
            file(json!({ "path": "model.bin", "url": "https://example.com/m", "sha256": "0" })),
            file(json!({ "path": "model.bin", "file": "model.bin" })),
        ] {
            assert!(!is_fine(bad.clone()), "{bad}");
        }
    }

    #[test]
    fn a_kokoro_voice_needs_its_file() {
        let files = |voice: &str| {
            let paths = ["tokenizer.json", "onnx/model.onnx", voice];
            let folder = std::env::temp_dir();
            Value::from(
                paths
                    .map(|path| json!({ "path": path, "file": folder.join("x") }))
                    .to_vec(),
            )
        };
        let model = |voices: Value, file: &str| {
            let model = json!({ "kind": "tts", "adapter": "kokoro", "id": "mine", "version": "1",
                "name": "Mine", "voices": voices, "files": files(file) });
            serde_json::from_value::<CustomModel>(model)
                .unwrap()
                .is_fine()
        };
        assert!(model(json!({}), "voices/af_heart.bin"));
        assert!(model(json!({ "af_heart": "one" }), "voices/one.bin"));
        assert!(!model(json!({ "af_heart": "one" }), "voices/af_heart.bin"));
        assert!(!model(json!({ "Heart": "one" }), "voices/one.bin"));
        assert!(!model(json!({ "af_heart": "sub/v1" }), "voices/sub/v1.bin"));
    }

    #[test]
    fn sizes_too_large_to_add_up_stay_at_the_most() {
        let file = |path: &str| json!({ "path": path, "url": "https://example.com/m", "sha256": "0".repeat(64), "bytes": u64::MAX });
        let model = json!({ "kind": "tts", "adapter": "piper-onnx", "id": "mine", "version": "1",
            "name": "Mine", "files": [file("model.onnx"), file("model.onnx.json")] });
        let model: CustomModel = serde_json::from_value(model).unwrap();
        assert!(model.is_fine());
        assert_eq!(model.entry().size_bytes, u64::MAX);
    }

    #[test]
    fn a_folder_where_a_file_belongs_is_not_installed() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("model.bin");
        let sum = "0".repeat(64);
        let model = json!({ "kind": "stt", "adapter": "whisper", "id": "mine", "version": "1", "name": "Mine",
            "files": [{ "path": "model.bin", "url": "https://example.com/m", "sha256": sum }] });
        let entry = serde_json::from_value::<CustomModel>(model)
            .unwrap()
            .entry();
        let has_receipt = || {
            let bytes = fs::metadata(&file).unwrap().len();
            let receipt = json!({ "version": 1, "from": [sum], "installedAt": "",
                "files": [{ "path": "model.bin", "bytes": bytes }] });
            fs::write(folder.path().join(RECEIPT), receipt.to_string()).unwrap();
            entry.has_receipt(folder.path())
        };
        fs::create_dir(&file).unwrap();
        assert!(!has_receipt());
        fs::remove_dir(&file).unwrap();
        fs::write(&file, "model").unwrap();
        assert!(has_receipt());
    }
}
