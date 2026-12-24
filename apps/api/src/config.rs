use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use tokio::sync::Barrier;

const GIB: u64 = 1024 * 1024 * 1024;

/// Everything the server reads from its environment.
#[derive(Debug, Clone)]
pub struct Config {
    /// `ALM_BIND`: a loopback address such as `127.0.0.1:4300`, or the path of a Unix socket where there
    /// are any.
    pub bind: Bind,
    /// `ALM_DATA_DIR`: where the database lives. It has to be a disk of this machine, and no network folder.
    pub data_dir: PathBuf,
    /// `ALM_MEDIA_DIR`: where files live, including ones still arriving.
    pub media_dir: PathBuf,
    /// `ALM_WEB_DIR`: the built web app. Without it the server has only its API.
    pub web_dir: Option<PathBuf>,
    /// `ALM_LOGIN`: the one login that may use ALM, as a proxy in front puts it in `X-ALM-User`.
    /// Without it nobody is asked, and whoever is on this machine is the director.
    pub login: Option<String>,
    /// `ALM_MEDIA_CAP_BYTES`: the most the media folder may hold. 20 GiB unless set.
    pub media_cap_bytes: u64,
    /// `ALM_AGENT_ADDRESSES`: the network addresses of machines that agents run on, with commas
    /// between them. Give each machine's IPv4 and IPv6 address, because it may call from either.
    /// Nobody can approve spending from these.
    pub agent_addresses: Vec<IpAddr>,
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
    pub fn from_env(env: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let need = |name| env(name).ok_or(ConfigError::Missing(name));
        Ok(Self {
            bind: parse_bind(env("ALM_BIND").unwrap_or_else(|| "127.0.0.1:4300".to_owned()))?,
            data_dir: need("ALM_DATA_DIR")?.into(),
            media_dir: need("ALM_MEDIA_DIR")?.into(),
            web_dir: env("ALM_WEB_DIR").map(Into::into),
            login: env("ALM_LOGIN"),
            media_cap_bytes: match env("ALM_MEDIA_CAP_BYTES") {
                None => 20 * GIB,
                Some(value) => value
                    .parse()
                    .map_err(|_error| ConfigError::Bad("ALM_MEDIA_CAP_BYTES", value))?,
            },
            agent_addresses: parse_addresses(env("ALM_AGENT_ADDRESSES"))?,
            claim_wait: Duration::from_secs(25),
            sync_pause: None,
            fuse: Fuse::default(),
            revision: env("ALM_REVISION").unwrap_or_else(|| "dev".to_owned()),
        })
    }
}

/// A machine listed under only one of its two addresses could still approve from the other, so the
/// two families have to come in equal numbers.
fn parse_addresses(value: Option<String>) -> Result<Vec<IpAddr>, ConfigError> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    let addresses: Result<Vec<IpAddr>, _> = value
        .split(',')
        .map(|address| address.trim().parse().map(|ip: IpAddr| ip.to_canonical()))
        .collect();
    match addresses {
        Ok(addresses)
            if addresses.iter().filter(|address| address.is_ipv6()).count() * 2
                == addresses.len() =>
        {
            Ok(addresses)
        }
        _ => Err(ConfigError::Bad("ALM_AGENT_ADDRESSES", value)),
    }
}

/// Only this machine may connect. Anybody else comes through a proxy on it.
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

    fn config(bind: &str) -> Result<Config, ConfigError> {
        Config::from_env(|name| match name {
            "ALM_BIND" => Some(bind.to_owned()),
            "ALM_DATA_DIR" | "ALM_MEDIA_DIR" => Some("x".to_owned()),
            _ => None,
        })
    }

    #[test]
    fn listens_only_on_this_machine() {
        assert_eq!(
            config("127.0.0.1:4300").unwrap().bind,
            Bind::Tcp(([127, 0, 0, 1], 4300).into())
        );
        #[cfg(unix)]
        assert_eq!(
            config("/run/alm/api.sock").unwrap().bind,
            Bind::Unix("/run/alm/api.sock".into())
        );
        assert!(config("0.0.0.0:4300").is_err());
        assert_eq!(config("127.0.0.1:0").unwrap().login, None);
    }

    #[test]
    fn an_agent_machine_needs_both_of_its_addresses() {
        let parse = |value: &str| parse_addresses(Some(value.to_owned()));
        assert_eq!(parse("192.0.2.1, 2001:db8::1").unwrap().len(), 2);
        assert!(parse("192.0.2.1").is_err());
        assert!(parse("mini").is_err());
        assert!(parse_addresses(None).unwrap().is_empty());
    }

    #[test]
    fn a_place_for_the_database_is_required() {
        let error = Config::from_env(|name| match name {
            "ALM_DATA_DIR" | "ALM_BIND" => None,
            _ => Some("/x".to_owned()),
        });
        assert_eq!(error.unwrap_err(), ConfigError::Missing("ALM_DATA_DIR"));
    }
}
