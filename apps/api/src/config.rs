use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use tokio::sync::Barrier;

const GIB: u64 = 1024 * 1024 * 1024;

/// Everything the server reads from its environment.
#[derive(Debug, Clone)]
pub struct Config {
    /// `ALM_DATA_DIR`: where the database lives, and the secret for agents. It has to be a disk of this
    /// machine, and no network folder.
    pub data_dir: PathBuf,
    /// `ALM_MEDIA_DIR`: where files live, including ones still arriving.
    pub media_dir: PathBuf,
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
    /// `ALM_REVISION`: the commit this release was built from.
    pub revision: String,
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
    /// What the server needs to know, and the usual for everything else.
    pub fn new(data_dir: PathBuf, media_dir: PathBuf) -> Self {
        Self {
            data_dir,
            media_dir,
            web_dir: None,
            media_cap_bytes: 20 * GIB,
            claim_wait: Duration::from_secs(25),
            sync_pause: None,
            fuse: Fuse::default(),
            revision: "dev".to_owned(),
        }
    }

    pub fn from_env(env: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let need = |name| env(name).ok_or(ConfigError::Missing(name));
        let mut config = Self::new(need("ALM_DATA_DIR")?.into(), need("ALM_MEDIA_DIR")?.into());
        config.web_dir = env("ALM_WEB_DIR").map(Into::into);
        if let Some(bytes) = env("ALM_MEDIA_CAP_BYTES") {
            config.media_cap_bytes = bytes
                .parse()
                .map_err(|_error| ConfigError::Bad("ALM_MEDIA_CAP_BYTES", bytes))?;
        }
        if let Some(revision) = env("ALM_REVISION") {
            config.revision = revision;
        }
        Ok(config)
    }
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
    fn a_place_for_the_database_is_required() {
        let error = Config::from_env(|name| match name {
            "ALM_DATA_DIR" => None,
            _ => Some("/x".to_owned()),
        });
        assert_eq!(error.unwrap_err(), ConfigError::Missing("ALM_DATA_DIR"));
    }
}
