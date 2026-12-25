use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use tokio::sync::Barrier;

use crate::diagnostics::Person;
use crate::secrets::SecretBackend;

const GIB: u64 = 1024 * 1024 * 1024;

/// Everything the server reads from its environment.
#[derive(Debug, Clone)]
pub struct Config {
    /// `ALM_DATA_DIR`: where the database lives, and the secret for agents. It has to be a disk of this
    /// machine, and no network folder.
    pub data_dir: PathBuf,
    /// `ALM_MEDIA_DIR`: where files live, including ones still arriving.
    pub media_dir: PathBuf,
    /// `ALM_TOOLS_DIR`: the programs and models that the worker installs, and which of them the director chose.
    /// The worker has to look in the same one, so `engines/paths.ts` finds it by the same rules.
    pub tools_dir: PathBuf,
    /// `ALM_WEB_DIR`: the built web app. Without it the server has only its API.
    pub web_dir: Option<PathBuf>,
    /// `ALM_MEDIA_CAP_BYTES`: the most the media folder may hold. 20 GiB unless set.
    pub media_cap_bytes: u64,
    /// How long a worker's question for a job stays open when there is none.
    pub claim_wait: Duration,
    /// Only a test has one. Every sync waits here twice between its two reads, so the test can write then.
    pub sync_pause: Option<Arc<Barrier>>,
    /// Only a test lights one, to stop a backup or a recovery partway as a crash would.
    pub fuse: Fuse,
    /// `ALM_SECRETS`: where API keys are. `keychain` is the system's own, with a file for where there is none, and
    /// `file` is only that file. Unless it is set it is `file`, so that a test, a script or a second studio never
    /// touches the director's own keychain. Whoever starts the server as a library sets this field.
    pub secrets: SecretBackend,
    /// `ALM_REVISION`: the commit this release was built from.
    pub revision: String,
    /// The version of the app. Whoever starts the server as a library sets it to its own.
    pub version: String,
    /// What it was installed as, such as `dmg` or `nsis`. A server by itself is a `server`.
    pub package: String,
    /// Whose computer this is, which no diagnostics may say. Only a test names somebody, and otherwise the system
    /// does.
    pub person: Option<Person>,
}

/// Burns down a little at each step that a crash could come between.
#[derive(Debug, Clone, Default)]
pub struct Fuse(Option<Arc<AtomicU32>>);

impl Fuse {
    /// One that goes off after this many steps, and at each one from then on.
    pub fn lit(steps: u32) -> Self {
        Self(Some(Arc::new(AtomicU32::new(steps))))
    }

    /// Whether it went off.
    pub fn is_out(&self) -> bool {
        self.0
            .as_ref()
            .is_some_and(|left| left.load(Ordering::Relaxed) == 0)
    }

    pub(crate) fn burn(&self) -> Result<(), &'static str> {
        let Some(left) = &self.0 else { return Ok(()) };
        let burnt = left.try_update(Ordering::Relaxed, Ordering::Relaxed, |left| {
            left.checked_sub(1)
        });
        if burnt.is_ok_and(|before| before > 1) {
            return Ok(());
        }
        Err("a test stopped this here")
    }
}

/// `ALM_BIND`: a loopback address such as `127.0.0.1:4300`, or the path of a Unix socket where there
/// are any.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Bind {
    Tcp(SocketAddr),
    #[cfg(unix)]
    Unix(PathBuf),
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ConfigError {
    #[error("{0} is not set")]
    Missing(&'static str),
    #[error("{0} has a value ALM can't use: {1}")]
    Bad(&'static str, String),
}

impl Config {
    /// What the server needs to know, and the usual for everything else. The tools are beside the data, as they
    /// are in ALM's own folder.
    pub fn new(data_dir: PathBuf, media_dir: PathBuf) -> Self {
        Self {
            tools_dir: data_dir.with_file_name("tools"),
            secrets: SecretBackend::file(&data_dir),
            data_dir,
            media_dir,
            web_dir: None,
            media_cap_bytes: 20 * GIB,
            claim_wait: Duration::from_secs(25),
            sync_pause: None,
            fuse: Fuse::default(),
            revision: "dev".to_owned(),
            version: env!("CARGO_PKG_VERSION").to_owned(),
            package: "server".to_owned(),
            person: None,
        }
    }

    pub fn from_env(env: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let need = |name| env(name).ok_or(ConfigError::Missing(name));
        let mut config = Self::new(need("ALM_DATA_DIR")?.into(), need("ALM_MEDIA_DIR")?.into());
        config.web_dir = env("ALM_WEB_DIR").map(Into::into);
        if let Some(folder) = tools_folder(std::env::consts::OS, &env) {
            config.tools_dir = folder;
        }
        if let Some(bytes) = env("ALM_MEDIA_CAP_BYTES") {
            config.media_cap_bytes = bytes
                .parse()
                .map_err(|_error| ConfigError::Bad("ALM_MEDIA_CAP_BYTES", bytes))?;
        }
        if let Some(kind) = env("ALM_SECRETS") {
            config.secrets = match kind.as_str() {
                "keychain" => SecretBackend::system(&config.data_dir),
                "file" => SecretBackend::file(&config.data_dir),
                _ => return Err(ConfigError::Bad("ALM_SECRETS", kind)),
            };
        }
        if let Some(revision) = env("ALM_REVISION") {
            config.revision = revision;
        }
        Ok(config)
    }
}

/// Where this system wants an app to keep such things, unless a setting names another place. `ALM_MODEL_DIR` is
/// the older name of that setting.
fn tools_folder(system: &str, env: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    let set = |name| {
        env(name)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
    };
    if let Some(folder) = set("ALM_TOOLS_DIR").or_else(|| set("ALM_MODEL_DIR")) {
        return Some(folder);
    }
    let is_windows = system == "windows";
    let home = set(if is_windows { "USERPROFILE" } else { "HOME" }).or_else(std::env::home_dir);
    // The XDG rules say to ignore a folder that isn't absolute.
    let whole = |name| set(name).filter(|folder| folder.is_absolute());
    let base = match system {
        "windows" => whole("LOCALAPPDATA").or_else(|| Some(home?.join("AppData").join("Local"))),
        "macos" => Some(home?.join("Library").join("Application Support")),
        _ => whole("XDG_DATA_HOME").or_else(|| Some(home?.join(".local").join("share"))),
    };
    Some(base?.join("spaghettisoft").join("alm").join("tools"))
}

impl Bind {
    pub fn from_env(env: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        parse_bind(env("ALM_BIND").unwrap_or_else(|| "127.0.0.1:4300".to_owned()))
    }
}

/// Only this machine may connect.
fn parse_bind(value: String) -> Result<Bind, ConfigError> {
    #[cfg(unix)]
    if value.starts_with('/') {
        return Ok(Bind::Unix(value.into()));
    }
    match value.parse::<SocketAddr>() {
        Ok(address) if address.ip().is_loopback() => Ok(Bind::Tcp(address)),
        _ => Err(ConfigError::Bad("ALM_BIND", value)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listens_only_on_this_machine() {
        assert_eq!(
            Bind::from_env(|_| None).unwrap(),
            Bind::Tcp(([127, 0, 0, 1], 4300).into())
        );
        let bind = |bind: &str| Bind::from_env(|_| Some(bind.to_owned()));
        #[cfg(unix)]
        assert_eq!(
            bind("/run/alm/api.sock").unwrap(),
            Bind::Unix("/run/alm/api.sock".into())
        );
        assert!(bind("127.0.0.1:0").is_ok());
        assert!(bind("0.0.0.0:4300").is_err());
    }

    #[test]
    fn the_tools_are_where_the_worker_puts_them() {
        let folder = |system: &str, set: &[(&str, &str)]| {
            let env = |name: &str| {
                let found = set.iter().find(|(key, _)| *key == name);
                found.map(|(_, value)| (*value).to_owned())
            };
            tools_folder(system, env).unwrap()
        };
        let home = ("HOME", "/h");
        let data = "/h/Library/Application Support/spaghettisoft/alm/tools";
        assert_eq!(folder("macos", &[home]), PathBuf::from(data));
        assert_eq!(
            folder("linux", &[home, ("XDG_DATA_HOME", "not/whole")]),
            PathBuf::from("/h/.local/share/spaghettisoft/alm/tools")
        );
        let local = std::env::temp_dir();
        for (system, name) in [("linux", "XDG_DATA_HOME"), ("windows", "LOCALAPPDATA")] {
            let there = folder(system, &[(name, local.to_str().unwrap())]);
            assert_eq!(there, local.join("spaghettisoft").join("alm").join("tools"));
        }
        let model = ("ALM_MODEL_DIR", "/old");
        assert_eq!(folder("macos", &[home, model]), PathBuf::from("/old"));
        let both = [("ALM_TOOLS_DIR", "/new"), model];
        assert_eq!(folder("linux", &both), PathBuf::from("/new"));
        assert_eq!(
            folder("linux", &[("ALM_TOOLS_DIR", ""), model]),
            PathBuf::from("/old")
        );
        // The desktop app and the tests name only the first two.
        let config = Config::new("/alm/data".into(), "/alm/media".into());
        assert_eq!(config.tools_dir, PathBuf::from("/alm/tools"));
    }

    #[test]
    fn nobody_gets_at_the_keychain_without_asking_for_it() {
        let with = |secrets: Option<&'static str>| {
            Config::from_env(|name| match name {
                "ALM_SECRETS" => secrets.map(str::to_owned),
                "ALM_DATA_DIR" | "ALM_MEDIA_DIR" => Some("/x".to_owned()),
                _ => None,
            })
        };
        let file = SecretBackend::file("/x".as_ref());
        assert_eq!(with(None).unwrap().secrets, file);
        assert_eq!(with(Some("file")).unwrap().secrets, file);
        let keychain = SecretBackend::system("/x".as_ref());
        assert_eq!(with(Some("keychain")).unwrap().secrets, keychain);
        assert!(with(Some("pocket")).is_err());
    }

    #[test]
    fn a_place_for_the_database_is_required() {
        let error = Config::from_env(|name| match name {
            "ALM_DATA_DIR" => None,
            _ => Some("/x".to_owned()),
        });
        assert_eq!(error.unwrap_err(), ConfigError::Missing("ALM_DATA_DIR"));
    }
}
