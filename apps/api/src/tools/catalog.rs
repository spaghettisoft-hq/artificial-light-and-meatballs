//! What this computer can use, and what of it is here. `engines/tools` does the installing, and this reads the
//! same files by the same rules: `catalog.ts`, `select.ts` and `install.ts`.

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use alm_core::audio::{
    AudioTask, Controls, Hardware, License as Spdx, MOST_EXACT, Machine, Runtime,
};
use alm_core::data::library::Rights;
use serde::de::IgnoredAny;
use serde::{Deserialize, Deserializer, Serialize};

/// The list that the worker installs from, as it was when this server was built.
const CURATED: &str = include_str!("../../../../engines/tools/catalog.json");
const CUSTOM_MODELS: &str = "custom-models.json";
const SELECTION: &str = "selection.json";
const RECEIPT: &str = "receipt.json";
/// Where the packs are that ALM doesn't bring along. See `engines/audio/packs.ts`.
const PACKS: &str = "packs";
const PACK: &str = "pack.json";
pub(super) const RECOMMENDED: &str = "recommended";
pub(super) const NONE: &str = "none";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Need {
    Tool,
    /// It tells the voices how words sound.
    Phonemes,
}

/// What an entry is: something that ALM or a model needs, or a model by what it does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub(super) enum Kind {
    Need(Need),
    Model(AudioTask),
}

impl Kind {
    pub(super) const TOOL: Self = Self::Need(Need::Tool);
    pub(super) const TTS: Self = Self::Model(AudioTask::Tts);
    pub(super) const STT: Self = Self::Model(AudioTask::Stt);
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
    /// Whether it is ALM's own pick for this computer. There is one for each thing a model does, at the most.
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
    #[serde(flatten)]
    model: Option<Model>,
    /// Whether a person added it on this computer.
    custom: bool,
    #[serde(skip)]
    files: Vec<Part>,
}

/// What only a model has.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    #[serde(skip_serializing_if = "Option::is_none")]
    code_license: Option<Spdx>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weight_license: Option<Spdx>,
    adapter: String,
    runtime: Runtime,
    hardware: Hardware,
    /// Whether this computer is large enough for it.
    fits: bool,
    /// The place in the tools folder where the pack it needs would be. Nothing when it has one or needs none.
    #[serde(skip_serializing_if = "Option::is_none")]
    missing_pack: Option<String>,
    controls: Controls,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    voices: BTreeMap<String, String>,
    #[serde(skip)]
    standing: Standing,
}

/// Whether ALM may pick a model by itself. Which one it picks depends on the computer and what is on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Standing {
    Offered,
    Recommended,
    /// ALM's pick from before. Where it is installed it goes on working, and nobody else gets it that way.
    WasRecommended,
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
    adapters: BTreeMap<String, Adapter>,
    entries: Vec<CuratedEntry>,
}

/// What an adapter asks of the models it runs. It is data like the models, so a model for a known one takes no code.
#[derive(Debug, Clone, Deserialize)]
struct Adapter {
    kind: AudioTask,
    runtime: Runtime,
    #[serde(default)]
    files: Vec<String>,
    /// Other entries that its models need, unless a model says so itself.
    #[serde(default)]
    requires: Vec<String>,
    /// Whether a person can add a model for it.
    custom: Option<bool>,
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
    was_recommended: bool,
    #[serde(default)]
    requires: Vec<String>,
    /// Of a program. A model has the two below.
    license: Option<License>,
    code_license: Option<Spdx>,
    weight_license: Option<Spdx>,
    source: Option<String>,
    attribution: Option<String>,
    output_rights: Option<Rights>,
    adapter: Option<String>,
    runtime: Option<Runtime>,
    hardware: Option<Hardware>,
    #[serde(default)]
    controls: Controls,
    #[serde(default)]
    voices: BTreeMap<String, String>,
    platforms: BTreeMap<String, Build>,
}

/// An entry on one system, with only what differs there.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Build {
    files: Vec<CuratedFile>,
    version: Option<String>,
    license: Option<License>,
    code_license: Option<Spdx>,
    weight_license: Option<Spdx>,
    source: Option<String>,
    runtime: Option<Runtime>,
    hardware: Option<Hardware>,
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
        let weights = build.weight_license.or(self.weight_license);
        let license = build.license.or(self.license);
        // What a model itself is under says more about its sounds than what runs it.
        let license = license.or_else(|| {
            weights.clone().map(|Spdx { spdx, url }| License {
                name: spdx,
                url: Some(url),
            })
        })?;
        let runtime = build.runtime.or(self.runtime);
        let model = self.adapter.zip(runtime).map(|(adapter, runtime)| Model {
            code_license: build.code_license.or(self.code_license),
            weight_license: weights,
            adapter,
            runtime,
            hardware: build
                .hardware
                .or(self.hardware)
                .unwrap_or_else(Hardware::any),
            fits: false,
            missing_pack: None,
            controls: self.controls,
            voices: self.voices,
            standing: match (self.recommended, self.was_recommended) {
                (true, _) => Standing::Recommended,
                (false, true) => Standing::WasRecommended,
                (false, false) => Standing::Offered,
            },
        });
        Some(Entry {
            id: self.id,
            kind: self.kind,
            version: build.version.unwrap_or(self.version),
            name: self.name,
            description: self.description,
            recommended: self.recommended,
            requires: self.requires,
            size_bytes: build.files.iter().map(|file| file.bytes).sum(),
            license,
            source: build.source.or(self.source),
            attribution: self.attribution,
            output_rights: self.output_rights,
            model,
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
    adapters: BTreeMap<String, Adapter>,
}

impl Own {
    pub(super) fn on(platform: Option<&str>) -> serde_json::Result<Self> {
        let Curated { adapters, entries } = serde_json::from_str(CURATED)?;
        let ids = entries.iter().map(|entry| entry.id.clone()).collect();
        let here = entries.into_iter().filter_map(|entry| entry.on(platform));
        Ok(Self {
            entries: here.collect(),
            ids,
            adapters,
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
    models: Vec<Listed>,
}

/// One that can't be read never takes the others with it. Read right from the file, its controls keep their order.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum Listed {
    Model(Box<CustomModel>),
    Odd(IgnoredAny),
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CustomModel {
    kind: AudioTask,
    adapter: String,
    id: String,
    version: String,
    name: String,
    #[serde(default, deserialize_with = "never_null")]
    description: Option<String>,
    #[serde(default, deserialize_with = "never_null")]
    license: Option<String>,
    #[serde(default, deserialize_with = "never_null")]
    output_rights: Option<Rights>,
    #[serde(default, deserialize_with = "never_null")]
    voices: Option<BTreeMap<String, String>>,
    /// Instead of what its adapter asks for.
    #[serde(default, deserialize_with = "never_null")]
    requires: Option<Vec<String>>,
    #[serde(default, deserialize_with = "never_null")]
    controls: Option<Controls>,
    /// Whether it says a few sentences at a time. Only the worker needs to know.
    #[serde(default, deserialize_with = "never_null")]
    sentences: Option<bool>,
    files: Vec<CustomFile>,
}

/// A file that is on this computer already, or one from an address that comes with its checksum.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CustomFile {
    path: String,
    #[serde(default, deserialize_with = "never_null")]
    file: Option<PathBuf>,
    #[serde(default, deserialize_with = "never_null")]
    url: Option<String>,
    #[serde(default, deserialize_with = "never_null")]
    sha256: Option<String>,
    #[serde(default, deserialize_with = "never_null")]
    bytes: Option<u64>,
}

/// Something that may be left out, and that the worker refuses when it is `null`.
fn never_null<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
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
                let is_size = |bytes| (1..=MOST_EXACT).contains(&bytes);
                is_safe_address(url) && self.sha256.is_some() && self.bytes.is_none_or(is_size)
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
    fn is_fine(&self, adapters: &BTreeMap<String, Adapter>) -> bool {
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
        let adapter = adapters
            .get(&self.adapter)
            .filter(|adapter| adapter.kind == self.kind && adapter.custom.unwrap_or(true));
        is_id(&self.id)
            && is_version
            && has_words
            && self.output_rights != Some(Rights::Blocked)
            && !self.files.is_empty()
            && self.files.iter().all(CustomFile::is_fine)
            && self.controls.as_ref().is_none_or(Controls::are_fine)
            && self.requires.iter().flatten().all(|id| is_id(id))
            && adapter.is_some_and(|adapter| self.has_its_files(adapter))
    }

    /// Whether everything is there that its adapter looks for, and nothing twice.
    fn has_its_files(&self, adapter: &Adapter) -> bool {
        let paths: BTreeSet<&str> = self.files.iter().map(|file| file.path.as_str()).collect();
        let small: BTreeSet<String> = paths.iter().map(|path| path.to_lowercase()).collect();
        let is_voice = self.kind == AudioTask::Tts;
        let is_listener = self.kind == AudioTask::Stt;
        let has_too_much = !is_voice && (self.voices.is_some() || self.sentences.is_some())
            || is_listener
                && (self.output_rights.is_some()
                    || self.requires.is_some()
                    || self.controls.is_some());
        small.len() == self.files.len()
            && !has_too_much
            && adapter
                .files
                .iter()
                .all(|path| paths.contains(path.as_str()))
            && self.has_its_voices(&paths)
    }

    fn has_its_voices(&self, paths: &BTreeSet<&str>) -> bool {
        let none = BTreeMap::new();
        let voices = self.voices.as_ref().unwrap_or(&none);
        let is_voice_id = |id: &str| {
            let is_letter = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
            id.len() <= 40
                && id.starts_with(|first: char| first.is_ascii_lowercase())
                && is_word(id, "_-", is_letter)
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

    fn entry(self, adapter: &Adapter) -> Entry {
        let or = |text: Option<String>, usual: &str| {
            text.map_or_else(|| usual.to_owned(), |text| text.trim().to_owned())
        };
        let is_listener = self.kind == AudioTask::Stt;
        let to_download = self.files.iter().filter(|file| file.url.is_some());
        Entry {
            // Somebody typed these numbers, so they may be too large to add up.
            size_bytes: to_download
                .filter_map(|file| file.bytes)
                .fold(0u64, u64::saturating_add),
            id: self.id,
            kind: Kind::Model(self.kind),
            version: self.version,
            name: self.name.trim().to_owned(),
            description: or(self.description, "Added on this computer."),
            recommended: false,
            requires: self.requires.unwrap_or_else(|| adapter.requires.clone()),
            license: License {
                name: or(self.license, "Unknown"),
                url: None,
            },
            source: None,
            attribution: None,
            output_rights: (!is_listener).then(|| self.output_rights.unwrap_or(Rights::Temp)),
            model: Some(Model {
                code_license: None,
                weight_license: None,
                adapter: self.adapter,
                runtime: adapter.runtime,
                hardware: Hardware::any(),
                fits: true,
                missing_pack: None,
                controls: self.controls.unwrap_or_default(),
                voices: self.voices.unwrap_or_default(),
                standing: Standing::Offered,
            }),
            custom: true,
            files: self.files.into_iter().map(CustomFile::part).collect(),
        }
    }
}

/// The id of an entry, which also names a folder.
fn is_id(id: &str) -> bool {
    // These mean something else in a selection, or lie next to the folders of the models.
    let is_reserved = [RECOMMENDED, NONE, SELECTION, CUSTOM_MODELS, PACKS].contains(&id);
    !is_reserved && is_word(id, ".-", |b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// It names a folder too, so nothing in it leads anywhere else.
fn is_adapter_name(name: &str) -> bool {
    name.len() <= 40 && is_word(name, "-", |b| b.is_ascii_lowercase() || b.is_ascii_digit())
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

fn read_custom(folder: &Path, own: &Own) -> Vec<Entry> {
    let list = fs::read_to_string(folder.join(CUSTOM_MODELS)).unwrap_or_default();
    let list = serde_json::from_str(&list).ok();
    let list = list.filter(|list: &CustomList| list.version == 1);
    let mut taken = own.ids.clone();
    list.into_iter()
        .flat_map(|list| list.models)
        .filter_map(|listed| match listed {
            Listed::Model(model) => Some(*model),
            Listed::Odd(_) => None,
        })
        .filter(|model| model.is_fine(&own.adapters) && taken.insert(model.id.clone()))
        .filter_map(|model| {
            let adapter = own.adapters.get(&model.adapter)?;
            Some(model.entry(adapter))
        })
        .collect()
}

/// Something ALM can use, and whether it is here.
pub(super) type Found = (Entry, bool);

/// Everything this computer can use: what ALM knows, and what a person added. Of what ALM recommends, only its pick for
/// this computer still says so.
pub(super) fn load(folder: &Path, own: &Own, machine: &Machine) -> Vec<Found> {
    let mut entries = own.entries.clone();
    entries.extend(read_custom(folder, own));
    let mut found: Vec<Found> = entries
        .into_iter()
        .map(|mut entry| {
            if let Some(model) = &mut entry.model {
                model.fits = model.hardware.fit(machine).is_some();
                let is_missing = model.runtime.needs_pack() && !has_pack(folder, &model.adapter);
                model.missing_pack =
                    is_missing.then(|| format!("{PACKS}/{}/{PACK}", model.adapter));
            }
            let is_here = entry.is_installed(folder);
            (entry, is_here)
        })
        .collect();
    let picks = picks(&found, machine);
    for (entry, _) in &mut found {
        if entry.model.is_some() {
            entry.recommended = picks.contains(&entry.id);
        }
    }
    found
}

/// One that may be the pick for what it does.
struct Candidate<'a> {
    id: &'a str,
    model: &'a Model,
    is_here: bool,
}

/// ALM's own pick for each thing a model does.
fn picks(found: &[Found], machine: &Machine) -> BTreeSet<String> {
    let mut tasks: BTreeMap<AudioTask, Vec<Candidate<'_>>> = BTreeMap::new();
    for (entry, is_here) in found {
        if let (Kind::Model(task), Some(model)) = (entry.kind, &entry.model) {
            tasks.entry(task).or_default().push(Candidate {
                id: &entry.id,
                model,
                is_here: *is_here,
            });
        }
    }
    let tasks = tasks.into_values();
    tasks.filter_map(|all| pick(&all, machine)).collect()
}

/// The same rules as `recommendedFor` in `engines/tools/select.ts`: of the models ALM recommends, the largest that fits
/// and can run. One that is here already goes before a larger one that isn't, and a pick from before counts only where it
/// is installed. When every one that fits still needs a pack, it is the largest of them, so that the director can read
/// which.
fn pick(all: &[Candidate<'_>], machine: &Machine) -> Option<String> {
    let of = |standing| all.iter().filter(move |one| one.model.standing == standing);
    let mut fitting: Vec<_> = of(Standing::Recommended)
        .filter_map(|one| Some((one.model.hardware.fit(machine)?, one)))
        .collect();
    // The sort keeps the order of the catalog between two of a size.
    fitting.sort_by_key(|(size, _)| Reverse(*size));
    let mut ready = fitting
        .iter()
        .map(|(_, one)| *one)
        .filter(|one| one.model.missing_pack.is_none())
        .peekable();
    let largest = ready.peek().copied();
    let here = ready
        .chain(of(Standing::WasRecommended))
        .find(|one| one.is_here);
    let pick = here
        .or(largest)
        .or_else(|| fitting.first().map(|(_, one)| *one));
    pick.map(|one| one.id.to_owned())
}

/// Whether the director has said where the pack for an adapter is, and it is there. It starts nothing.
fn has_pack(folder: &Path, adapter: &str) -> bool {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Pack {
        Python(Python),
        Own(OwnProgram),
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Python {
        version: u8,
        #[serde(rename = "python")]
        program: PathBuf,
        home: Option<PathBuf>,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct OwnProgram {
        version: u8,
        command: Vec<String>,
    }
    if !is_adapter_name(adapter) {
        return false;
    }
    let text = fs::read_to_string(folder.join(PACKS).join(adapter).join(PACK)).ok();
    let pack = text.and_then(|text| serde_json::from_str::<Pack>(&text).ok());
    let program = match pack {
        Some(Pack::Python(Python {
            version: 1,
            program,
            home,
        })) => home
            .is_none_or(|home| home.is_absolute())
            .then_some(program),
        Some(Pack::Own(OwnProgram {
            version: 1,
            command,
        })) => command.first().map(PathBuf::from),
        _ => None,
    };
    program.is_some_and(|program| program.is_absolute() && can_start(&program))
}

/// Whether there is a program that somebody may start.
fn can_start(program: &Path) -> bool {
    #[cfg(unix)]
    let may_start = |found: &fs::Metadata| {
        use std::os::unix::fs::PermissionsExt;
        found.permissions().mode() & 0o111 != 0
    };
    #[cfg(not(unix))]
    let may_start = |_: &fs::Metadata| true;
    fs::metadata(program).is_ok_and(|found| found.is_file() && may_start(&found))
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

/// An id from the catalog, or `recommended`, which follows ALM's own pick through every release, or `none`. A file from
/// before there was anything but voices and dictation has only those two, and what nobody said anything about is left out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Selection {
    pub(super) tts: String,
    pub(super) stt: String,
    #[serde(flatten)]
    pub(super) more: More,
}

/// The same for everything else that a model does.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct More {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) sfx_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) sfx_video: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) music: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) lipsync: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) align: Option<String>,
}

impl More {
    pub(super) fn all(&self) -> [(AudioTask, Option<&String>); 5] {
        [
            (AudioTask::SfxText, self.sfx_text.as_ref()),
            (AudioTask::SfxVideo, self.sfx_video.as_ref()),
            (AudioTask::Music, self.music.as_ref()),
            (AudioTask::Lipsync, self.lipsync.as_ref()),
            (AudioTask::Align, self.align.as_ref()),
        ]
    }

    /// This one, with whatever it leaves out as it was.
    pub(super) fn over(self, before: Self) -> Self {
        Self {
            sfx_text: self.sfx_text.or(before.sfx_text),
            sfx_video: self.sfx_video.or(before.sfx_video),
            music: self.music.or(before.music),
            lipsync: self.lipsync.or(before.lipsync),
            align: self.align.or(before.align),
        }
    }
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
    let Selection { tts, stt, more } = &saved.chosen;
    let more = more.all().into_iter().filter_map(|(_, id)| id);
    let is_fine = [tts, stt].into_iter().chain(more).all(|id| !id.is_empty());
    (saved.version == 1 && is_fine).then_some(saved.chosen)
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
    use serde_json::{Value, json};

    use super::*;

    const LARGE_MAC: Machine = Machine {
        is_apple: true,
        ram_gb: Some(48),
        vram_gb: None,
    };
    const LARGE_CARD: Machine = Machine {
        is_apple: false,
        ram_gb: Some(64),
        vram_gb: Some(24),
    };

    fn adapters() -> BTreeMap<String, Adapter> {
        Own::on(None).unwrap().adapters
    }

    /// One of ALM's own models as the wire has one, or nothing for a program.
    fn manifest(entry: &Entry) -> Option<alm_core::audio::AudioModelManifest> {
        let Kind::Model(does) = entry.kind else {
            assert!(entry.model.is_none(), "{}", entry.id);
            return None;
        };
        let model = entry.model.as_ref()?;
        let files = entry.files.iter().map(|part| alm_core::audio::ModelFile {
            path: part.paths[0].clone(),
            url: String::new(),
            bytes: 1,
            sha256: part.from.clone(),
        });
        Some(alm_core::audio::AudioModelManifest {
            version: 1,
            id: entry.id.clone(),
            name: entry.name.clone(),
            does,
            adapter: model.adapter.clone(),
            recommended: entry.recommended,
            code_license: model.code_license.clone()?,
            weight_license: model.weight_license.clone()?,
            output_rights: entry.output_rights?,
            runtime: model.runtime,
            hardware: model.hardware.clone(),
            controls: model.controls.clone(),
            files: files.collect(),
        })
    }

    #[test]
    fn what_alm_recommends_is_free_for_a_commercial() {
        let platforms = ["win-x64", "mac-arm64", "mac-x64", "linux-x64"];
        let entries = platforms.map(|platform| Own::on(Some(platform)).unwrap().entries);
        let models: Vec<_> = entries.iter().flatten().filter_map(manifest).collect();
        let is_model = |entry: &&Entry| matches!(entry.kind, Kind::Model(_));
        let count = entries.iter().flatten().filter(is_model).count();
        assert_eq!(models.len(), count, "Each has all of its terms.");
        // The system's own voices have nothing to download.
        let (with_files, without): (Vec<_>, Vec<_>) =
            models.iter().partition(|model| !model.files.is_empty());
        assert!(with_files.len() > 30, "{}", with_files.len());
        assert!(without.iter().all(|model| !model.recommended));
        for model in with_files {
            assert_eq!(model.check(), Ok(()), "{}", model.id);
            let is_nc = model.weight_license.spdx.contains("NC");
            assert!(!is_nc || !model.recommended, "{}", model.id);
        }
    }

    const SMALL_MAC: Machine = Machine {
        ram_gb: Some(16),
        ..LARGE_MAC
    };
    const PLAIN: Machine = Machine {
        is_apple: false,
        ram_gb: None,
        vram_gb: None,
    };

    /// A tools folder of a Mac, and what ALM picks in it.
    struct Tools {
        folder: tempfile::TempDir,
        own: Own,
    }

    impl Tools {
        fn new() -> Self {
            Self {
                folder: tempfile::tempdir().unwrap(),
                own: Own::on(Some("mac-arm64")).unwrap(),
            }
        }

        fn pick(&self, task: AudioTask, machine: &Machine) -> Option<String> {
            let found = load(self.folder.path(), &self.own, machine).into_iter();
            let is_it = |(entry, _): &Found| entry.kind == Kind::Model(task) && entry.recommended;
            let mut picks: Vec<_> = found.filter(is_it).collect();
            assert!(picks.len() < 2, "one of a kind");
            picks.pop().map(|(entry, _)| entry.id)
        }

        fn write(&self, path: &str, text: &str) {
            let path = self.folder.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }

        /// Puts a model there with nothing in its files, which is as many bytes as its receipt says.
        fn install(&self, id: &str) {
            let entry = self.own.entries.iter().find(|entry| entry.id == id);
            let entry = entry.unwrap();
            let home = format!("{id}/{}", entry.version);
            let paths: Vec<_> = entry.files.iter().flat_map(|part| &part.paths).collect();
            for path in &paths {
                self.write(&format!("{home}/{path}"), "");
            }
            let from: Vec<_> = entry.files.iter().map(|part| &part.from).collect();
            let file = |path| json!({ "path": path, "bytes": 0 });
            let files: Vec<_> = paths.into_iter().map(file).collect();
            let receipt = json!({ "version": 1, "from": from, "files": files, "installedAt": "" });
            self.write(&format!("{home}/{RECEIPT}"), &receipt.to_string());
        }
    }

    #[test]
    fn a_pick_is_the_largest_voice_that_fits_and_can_run() {
        let tools = Tools::new();
        let voice = |machine| tools.pick(AudioTask::Tts, machine).unwrap();
        let place = "packs/mlx-audio/pack.json";
        let program = std::env::current_exe().unwrap();
        let gone = tools.folder.path().join("gone");
        assert_eq!(voice(&LARGE_MAC), "kokoro-82m", "The others need a pack.");
        for odd in [
            json!({ "version": 1, "python": "python3" }),
            json!({ "version": 1, "python": gone }),
            json!({ "version": 1, "python": tools.folder.path() }),
            json!({ "version": 2, "python": program }),
            json!({ "version": 1, "python": program, "install": "mlx" }),
            json!({ "version": 1, "command": [] }),
        ] {
            tools.write(place, &odd.to_string());
            assert_eq!(voice(&LARGE_MAC), "kokoro-82m", "{odd}");
        }
        tools.write(
            place,
            &json!({ "version": 1, "python": program }).to_string(),
        );
        assert_eq!(voice(&LARGE_MAC), "qwen3-tts-custom-voice");
        assert_eq!(voice(&SMALL_MAC), "chatterbox-turbo");
        assert_eq!(voice(&PLAIN), "kokoro-82m");
        tools.install("kokoro-82m");
        assert_eq!(voice(&LARGE_MAC), "kokoro-82m", "It is here already.");
        tools.install("voxcpm2");
        assert_eq!(voice(&LARGE_MAC), "voxcpm2");
        assert_eq!(voice(&SMALL_MAC), "kokoro-82m", "The other is too large.");
    }

    #[test]
    fn a_pack_is_a_program_that_may_start_in_a_folder_of_its_own() {
        let tools = Tools::new();
        let folder = tools.folder.path();
        let program = std::env::current_exe().unwrap();
        let pack = json!({ "version": 1, "python": program }).to_string();
        tools.write("packs/mlx-audio/pack.json", &pack);
        tools.write("outside/pack.json", &pack);
        tools.write("packs/pack.json", &pack);
        assert!(has_pack(folder, "mlx-audio"));
        for odd in [
            "",
            ".",
            "../outside",
            "mlx-audio/",
            "MLX-audio",
            "mlx--audio",
            "mlx_audio",
        ] {
            assert!(!has_pack(folder, odd), "{odd}");
        }
        let long = "a".repeat(41);
        tools.write(&format!("packs/{long}/pack.json"), &pack);
        assert!(!has_pack(folder, &long));
        #[cfg(unix)]
        {
            tools.write("notes", "This is no program.");
            let notes = json!({ "version": 1, "python": folder.join("notes") });
            tools.write("packs/mlx-audio/pack.json", &notes.to_string());
            assert!(!has_pack(folder, "mlx-audio"));
        }
    }

    #[test]
    fn a_pick_from_before_goes_on_working_where_it_is() {
        let tools = Tools::new();
        let ear = |machine| tools.pick(AudioTask::Stt, machine).unwrap();
        assert_eq!(ear(&PLAIN), "whisper-base");
        assert_eq!(ear(&LARGE_MAC), "whisper-large-v3-turbo");
        tools.install("parakeet-tdt-0.6b");
        assert_eq!(ear(&LARGE_MAC), "parakeet-tdt-0.6b");
        tools.install("whisper-base");
        assert_eq!(ear(&LARGE_MAC), "whisper-base");
    }

    #[test]
    fn a_pick_that_still_needs_its_pack_is_named_and_one_that_never_fits_is_not() {
        let tools = Tools::new();
        assert_eq!(tools.pick(AudioTask::SfxVideo, &LARGE_MAC), None);
        assert_eq!(tools.pick(AudioTask::Music, &PLAIN), None);
        let music = tools.pick(AudioTask::Music, &SMALL_MAC);
        assert_eq!(music.unwrap(), "ace-step");
        assert_eq!(tools.pick(AudioTask::SfxText, &SMALL_MAC), None);
        let sounds = tools.pick(AudioTask::SfxText, &LARGE_MAC);
        assert_eq!(sounds.unwrap(), "moss-soundeffect");
    }

    #[test]
    fn every_system_gets_the_recommended_ones() {
        for platform in ["win-x64", "mac-arm64", "mac-x64", "linux-x64"] {
            let own = Own::on(Some(platform)).unwrap();
            let is_ready = |(entry, _): &Found| {
                let model = entry.model.as_ref();
                model.is_none_or(|model| model.fits && model.missing_pack.is_none())
            };
            // Whatever a computer is, its voice and its ears need nothing that ALM can't bring.
            for machine in [PLAIN, LARGE_MAC, LARGE_CARD] {
                let found = load(Path::new("/nowhere"), &own, &machine);
                let picks = found.iter().filter(|(entry, _)| entry.recommended);
                let kinds: Vec<Kind> = picks
                    .filter(|one| is_ready(one))
                    .map(|(entry, _)| entry.kind)
                    .collect();
                assert_eq!(kinds, [Kind::TOOL, Kind::TTS, Kind::STT], "{platform}");
            }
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
                .all(|entry| entry.kind != Kind::TOOL)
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
            serde_json::from_value::<CustomModel>(model)
                .is_ok_and(|model| model.is_fine(&adapters()))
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
            json!({ "outputRights": "cleared" }),
            json!({ "controls": {} }),
            json!({ "id": "packs" }),
            json!({ "description": null }),
            file(
                json!({ "path": "model.bin", "url": "https://example.com/m", "sha256": sum, "bytes": 0 }),
            ),
            file(
                json!({ "path": "model.bin", "url": "https://example.com/m", "sha256": sum, "bytes": MOST_EXACT + 1 }),
            ),
            json!({ "kind": "music", "adapter": "whisper" }),
            json!({ "kind": "tts", "adapter": "os-voice" }),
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
    fn a_model_for_anything_needs_only_its_entry() {
        let sum = "0".repeat(64);
        let model = |change: Value| {
            let mut model = json!({ "kind": "music", "adapter": "ace-step", "id": "mine", "version": "1", "name": "Mine",
                "files": [{ "path": "anything.bin", "url": "https://example.com/m", "sha256": sum }],
                "controls": { "swing": { "type": "number", "title": "Swing", "minimum": 0, "maximum": 1 } } });
            let fields = model.as_object_mut().unwrap();
            fields.extend(change.as_object().unwrap().clone());
            let model = serde_json::from_value::<CustomModel>(model).ok()?;
            let adapters = adapters();
            model.is_fine(&adapters).then(|| {
                let adapter = adapters[&model.adapter].clone();
                model.entry(&adapter)
            })
        };
        let music = model(json!({})).unwrap();
        assert_eq!(music.kind, Kind::Model(AudioTask::Music));
        assert_eq!(music.output_rights, Some(Rights::Temp));
        assert!(music.requires.is_empty());
        let controls = music.model.unwrap().controls;
        assert_eq!(controls.names().collect::<Vec<_>>(), ["swing"]);
        // Only what asks for the phonemizer gets it, and a model can say that it needs none.
        let voice = json!({ "kind": "tts", "adapter": "mlx-audio", "voices": { "my-own_2": "x" },
            "files": [{ "path": "config.json", "url": "https://example.com/m", "sha256": sum }] });
        assert!(model(voice).unwrap().requires.is_empty());
        let piper = |requires: Value| {
            let files = ["model.onnx", "model.onnx.json"]
                .map(|path| json!({ "path": path, "url": "https://example.com/m", "sha256": sum }));
            let mut piper = json!({ "kind": "tts", "adapter": "piper-onnx", "files": files });
            if !requires.is_null() {
                piper["requires"] = requires;
            }
            model(piper).unwrap().requires
        };
        assert_eq!(piper(Value::Null), ["espeak-phonemizer"]);
        assert!(piper(json!([])).is_empty());
        for bad in [
            json!({ "voices": { "x": "y" } }),
            json!({ "sentences": true }),
            json!({ "adapter": "nobody" }),
            json!({ "controls": { "provider": { "type": "string", "title": "Who" } } }),
            json!({ "controls": { "x": { "type": "string" } } }),
            json!({ "requires": ["../up"] }),
            json!({ "requires": ["recommended"] }),
            // It asks for no files by name, and there still has to be one.
            json!({ "files": [] }),
            json!({ "outputRights": "blocked" }),
            json!({ "outputRights": null }),
        ] {
            assert!(model(bad.clone()).is_none(), "{bad}");
        }
    }

    #[test]
    fn a_model_of_their_own_keeps_its_controls_in_order() {
        let sum = "0".repeat(64);
        let text = format!(
            r#"{{ "version": 1, "models": ["odd", {{ "kind": "music", "adapter": "ace-step", "id": "mine", "version": "1", "name": "Mine",
                "files": [{{ "path": "x", "url": "https://example.com/m", "sha256": "{sum}" }}],
                "controls": {{ "tone": {{ "type": "boolean", "title": "Tone" }}, "age": {{ "type": "boolean", "title": "Age" }} }} }}] }}"#
        );
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join(CUSTOM_MODELS), text).unwrap();
        let mut found = read_custom(folder.path(), &Own::on(None).unwrap());
        assert_eq!(found.len(), 1);
        let controls = found.remove(0).model.unwrap().controls;
        assert_eq!(controls.names().collect::<Vec<_>>(), ["tone", "age"]);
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
                .is_fine(&adapters())
        };
        assert!(model(json!({}), "voices/af_heart.bin"));
        assert!(model(json!({ "af_heart": "one" }), "voices/one.bin"));
        assert!(!model(json!({ "af_heart": "one" }), "voices/af_heart.bin"));
        assert!(!model(json!({ "Heart": "one" }), "voices/one.bin"));
        assert!(!model(json!({ "af_heart": "sub/v1" }), "voices/sub/v1.bin"));
    }

    #[test]
    fn sizes_too_large_to_add_up_stay_at_the_most() {
        let file = |path: &str| json!({ "path": path, "url": "https://example.com/m", "sha256": "0".repeat(64), "bytes": MOST_EXACT });
        let model = json!({ "kind": "tts", "adapter": "piper-onnx", "id": "mine", "version": "1",
            "name": "Mine", "files": [file("model.onnx"), file("model.onnx.json")] });
        let mut model: CustomModel = serde_json::from_value(model).unwrap();
        assert!(model.is_fine(&adapters()));
        // Nobody has so many files, but whoever typed the list can have made anything of it.
        for file in &mut model.files {
            file.bytes = Some(u64::MAX);
        }
        assert_eq!(model.entry(&adapters()["piper-onnx"]).size_bytes, u64::MAX);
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
            .entry(&adapters()["whisper"]);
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
