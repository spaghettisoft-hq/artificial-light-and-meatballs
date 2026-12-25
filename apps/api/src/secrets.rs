//! The API keys of providers, in the system's keychain, or in a file that only this user can read where there is none.
//!
//! They are in one of the two and never in both, and the file says in which. Once the keychain has them, nothing is
//! kept or forgotten while it is locked or gone: that would leave the old key in it, and bring it back later. The other
//! way around, the keychain takes over what a start without one did to the file, deleted keys too.
//!
//! A key goes in over HTTP and never comes out that way. Only Rust can read one, for whoever starts the worker and
//! hands it over on the worker's own input: see [`Secrets::answer`]. Nothing here puts one into a log, an error or a
//! command line, and [`Key`] prints as `[REDACTED]`.

use std::collections::BTreeMap;
use std::fmt;
use std::io;
use std::path::{Path as FilePath, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use alm_core::{Refusal, providers};
use alm_protocol::SecretsStatus;
use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::access::ByHand;
use crate::error::ApiError;
use crate::{App, Shared, diagnostics, hold, small_file};

/// Its name in the data folder.
const FILE: &str = "secrets.json";
/// The longest key. The longest that anybody gives out today has a few hundred letters.
const LONGEST: usize = 4096;

/// Where the keys are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretBackend {
    /// The system's keychain. This file has the keys only for as long as the system never had one that works.
    System { file: PathBuf },
    /// Only this file. Tests use it, because the keychain is the director's own and all studios of this user
    /// share it.
    File(PathBuf),
}

impl SecretBackend {
    pub fn system(data_dir: &FilePath) -> Self {
        Self::System {
            file: data_dir.join(FILE),
        }
    }

    pub fn file(data_dir: &FilePath) -> Self {
        Self::File(data_dir.join(FILE))
    }
}

/// An API key. It has no way out but [`Key::expose`].
#[derive(Clone, PartialEq, Eq)]
pub struct Key(String);

impl fmt::Debug for Key {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

impl Key {
    /// Takes one line of printable ASCII, because a header can't hold anything else.
    pub fn new(text: String) -> Result<Self, SecretError> {
        let is_printable = text.bytes().all(|byte| matches!(byte, 0x20..=0x7e));
        if text.trim().is_empty() || text.len() > LONGEST || !is_printable {
            return Err(SecretError::NoKey);
        }
        Ok(Self(text))
    }

    /// The key itself. Give it to its provider, or to the worker on its input, and to nobody else.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

/// Why a key can't be kept or read. None of these ever says what the key was.
#[derive(Debug, thiserror::Error)]
pub enum SecretError {
    #[error("No provider keeps a key by that name.")]
    UnknownSlot,
    #[error("That isn't an API key. Paste the whole key, on one line.")]
    NoKey,
    /// What the system said is left out, because it may repeat what it was given.
    #[error("The system's keychain didn't let ALM in. Unlock it and try again.")]
    Keychain,
    #[error(
        "The API keys are in the system's keychain, and ALM found none when it started. Unlock or start the \
         keychain, and then start ALM again."
    )]
    NoKeychain,
    #[error(
        "ALM can't read its secrets.json. Take that file out of the data folder and enter the keys again."
    )]
    Unreadable,
    #[error("The file with the keys failed: {0}")]
    File(#[from] io::Error),
}

impl From<SecretError> for ApiError {
    fn from(error: SecretError) -> Self {
        match error {
            SecretError::UnknownSlot | SecretError::NoKey => {
                Refusal::invalid(error.to_string()).into()
            }
            SecretError::Keychain | SecretError::NoKeychain | SecretError::Unreadable => {
                Refusal::new("secret_storage", error.to_string()).into()
            }
            SecretError::File(error) => error.into(),
        }
    }
}

/// What the keychain of a system does. Each call may wait for the director to unlock it.
trait Keychain: Send + Sync {
    /// Whether there is one that works.
    fn is_there(&self) -> bool;
    fn get(&self, slot: &str) -> Result<Option<String>, SecretError>;
    fn set(&self, slot: &str, key: &str) -> Result<(), SecretError>;
    /// One that isn't there is fine.
    fn delete(&self, slot: &str) -> Result<(), SecretError>;
}

#[cfg(feature = "keychain")]
mod system {
    use keyring::{Entry, Error};

    use super::{Keychain, SecretError};

    /// What the keychain lists the keys under, next to the name of the slot.
    const SERVICE: &str = "com.spaghettisoft.alm";

    pub(super) struct System;

    fn entry(slot: &str) -> Result<Entry, SecretError> {
        Entry::new(SERVICE, slot).map_err(|_unsaid| SecretError::Keychain)
    }

    impl Keychain for System {
        fn is_there(&self) -> bool {
            Entry::store_status().is_ok()
        }

        fn get(&self, slot: &str) -> Result<Option<String>, SecretError> {
            match entry(slot)?.get_password() {
                Ok(key) => Ok(Some(key)),
                Err(Error::NoEntry) => Ok(None),
                Err(_unsaid) => Err(SecretError::Keychain),
            }
        }

        fn set(&self, slot: &str, key: &str) -> Result<(), SecretError> {
            let set = entry(slot)?.set_password(key);
            set.map_err(|_unsaid| SecretError::Keychain)
        }

        fn delete(&self, slot: &str) -> Result<(), SecretError> {
            match entry(slot)?.delete_credential() {
                Ok(()) | Err(Error::NoEntry) => Ok(()),
                Err(_unsaid) => Err(SecretError::Keychain),
            }
        }
    }
}

/// What is in the file. It has no `Debug`, because of the keys.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Kept {
    /// The keychain has the keys, and there are none here.
    #[serde(default)]
    in_keychain: bool,
    /// `None` is a key that was forgotten here. The keychain may still have an old one in its place, and has to forget
    /// it too when it takes over.
    #[serde(default)]
    keys: BTreeMap<String, Option<String>>,
}

/// Everybody's keys. Its calls wait for the disk or the system, so nothing async makes one directly.
pub struct Secrets {
    file: PathBuf,
    keychain: Option<Box<dyn Keychain>>,
    /// Whether the keychain works. It is asked only once somebody needs a key, and then never again until the next
    /// start.
    is_there: OnceLock<bool>,
    /// One at a time, because the file is read and written whole.
    turn: Mutex<()>,
}

impl fmt::Debug for Secrets {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Secrets({})", self.file.display())
    }
}

impl Secrets {
    pub fn new(backend: SecretBackend) -> Self {
        match backend {
            #[cfg(feature = "keychain")]
            SecretBackend::System { file } => Self::with(file, Some(Box::new(system::System))),
            #[cfg(not(feature = "keychain"))]
            SecretBackend::System { file } => Self::with(file, None),
            SecretBackend::File(file) => Self::with(file, None),
        }
    }

    fn with(file: PathBuf, keychain: Option<Box<dyn Keychain>>) -> Self {
        Self {
            file,
            keychain,
            is_there: OnceLock::new(),
            turn: Mutex::new(()),
        }
    }

    /// The keychain, when it has the keys. `None` when the file has them. Anything in between is an error, and then
    /// nothing changes anywhere.
    fn keychain(&self) -> Result<Option<&dyn Keychain>, SecretError> {
        // First, because a start that has no keychain at all has to leave what one before it gave to the keychain.
        let kept = self.read_file()?;
        if let Some(keychain) = self.keychain.as_deref()
            && self.is_there(keychain)
        {
            self.move_into(keychain, &kept)?;
            return Ok(Some(keychain));
        }
        if kept.in_keychain {
            return Err(SecretError::NoKeychain);
        }
        Ok(None)
    }

    fn is_there(&self, keychain: &dyn Keychain) -> bool {
        *self.is_there.get_or_init(|| {
            let is_there = keychain.is_there();
            if !is_there {
                tracing::warn!("this system has no keychain that works");
            }
            is_there
        })
    }

    /// Does to the keychain what was done to the file while there was no keychain. The file goes by itself until all of
    /// it is done, so a crash or a locked keychain on the way only starts it over.
    fn move_into(&self, keychain: &dyn Keychain, kept: &Kept) -> Result<(), SecretError> {
        if kept.keys.is_empty() {
            return Ok(());
        }
        for (slot, key) in &kept.keys {
            match key {
                Some(key) => keychain.set(slot, key)?,
                None => keychain.delete(slot)?,
            }
        }
        self.leave_to_keychain()
    }

    /// From here on only the keychain counts, whether it is there or not.
    fn leave_to_keychain(&self) -> Result<(), SecretError> {
        self.write_file(&Kept {
            in_keychain: true,
            keys: BTreeMap::new(),
        })
    }

    /// `keychain` or `file`: where the keys are, and where one goes that is entered now.
    fn storage_kind(&self) -> Result<&'static str, SecretError> {
        let _turn = self.take_turn();
        Ok(self.keychain()?.map_or("file", |_| "keychain"))
    }

    fn take_turn(&self) -> MutexGuard<'_, ()> {
        self.turn.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps a key in place of the one before.
    pub fn set(&self, slot: &str, key: &Key) -> Result<(), SecretError> {
        self.change(slot, Some(key))
    }

    /// Forgets a key.
    pub fn delete(&self, slot: &str) -> Result<(), SecretError> {
        self.change(slot, None)
    }

    fn change(&self, slot: &str, key: Option<&Key>) -> Result<(), SecretError> {
        check_slot(slot)?;
        let _turn = self.take_turn();
        if let Some(keychain) = self.keychain()? {
            // Before the keychain has anything, or a start without it would go on in the file.
            self.leave_to_keychain()?;
            return match key {
                Some(key) => keychain.set(slot, key.expose()),
                None => keychain.delete(slot),
            };
        }
        let mut kept = self.read_file()?;
        kept.in_keychain = false;
        let key = key.map(|key| key.expose().to_owned());
        kept.keys.insert(slot.to_owned(), key);
        self.write_file(&kept)
    }

    pub fn has(&self, slot: &str) -> Result<bool, SecretError> {
        Ok(self.get(slot)?.is_some())
    }

    /// The key itself. No address of the server may ever call this.
    pub fn get(&self, slot: &str) -> Result<Option<Key>, SecretError> {
        check_slot(slot)?;
        let _turn = self.take_turn();
        let found = if let Some(keychain) = self.keychain()? {
            let found = keychain.get(slot)?;
            if found.is_some() {
                // Somebody may count on it from now on.
                self.leave_to_keychain()?;
            }
            found
        } else {
            self.read_file()?.keys.remove(slot).flatten()
        };
        // Somebody may have changed it by hand into something that is no key.
        Ok(found.and_then(|text| Key::new(text).ok()))
    }

    /// Which places for a key have one, for somebody who only looks. One that can't be looked into isn't here.
    ///
    /// Everything else here first gives the keychain what is still in the file, and this never does. So it also tells
    /// what counts while that is still to come: a key in the file, or that it was forgotten there.
    pub(crate) fn connected_readonly(&self) -> BTreeMap<&'static str, bool> {
        let kept = {
            let _turn = self.take_turn();
            self.read_file()
        };
        let Ok(kept) = kept else {
            return BTreeMap::new();
        };
        let keychain = self.keychain.as_deref();
        let keychain = keychain.filter(|keychain| self.is_there(*keychain));
        let find = |slot: &str| match (kept.keys.get(slot), keychain) {
            (Some(key), _) => Some(key.clone()),
            (None, Some(keychain)) => keychain.get(slot).ok(),
            (None, None) => (!kept.in_keychain).then_some(None),
        };
        let slots = providers::api_key_slots();
        slots
            .filter_map(|slot| {
                let key = find(slot)?;
                Some((slot, key.is_some_and(|text| Key::new(text).is_ok())))
            })
            .collect()
    }

    /// Which providers have a key, and where such keys go.
    pub fn status(&self) -> Result<SecretsStatus, SecretError> {
        let slots = providers::api_key_slots();
        let connected = slots.map(|slot| Ok((slot.to_owned(), self.has(slot)?)));
        let connected: Result<BTreeMap<String, bool>, SecretError> = connected.collect();
        Ok(SecretsStatus {
            connected: connected?,
            storage: self.storage_kind()?.to_owned(),
        })
    }

    /// Answers the worker when it asks for a key, `{"type":"secret","id":…,"slot":…}` on its output. The answer is a
    /// line for its input, and for nowhere else. Nothing for any other line.
    ///
    /// A key that isn't there and one that can't be read are both `null`. The worker can't do anything about either.
    pub fn answer(&self, line: &str) -> Option<Key> {
        let asked: Value = serde_json::from_str(line).ok()?;
        let text = |field: &str| asked.get(field).and_then(Value::as_str);
        if text("type") != Some("secret") {
            return None;
        }
        let (id, slot) = (text("id")?, text("slot")?);
        let key = self.get(slot).unwrap_or_else(|error| {
            let class = diagnostics::class(&error);
            tracing::warn!(%error, error_class = class, "the worker asked for a key and gets none");
            None
        });
        let value = key.as_ref().map(Key::expose);
        Some(Key(
            json!({ "type": "secret", "id": id, "value": value }).to_string()
        ))
    }

    fn read_file(&self) -> Result<Kept, SecretError> {
        match std::fs::read(&self.file) {
            // The reason would repeat what is in it.
            Ok(text) => serde_json::from_slice(&text).map_err(|_unsaid| SecretError::Unreadable),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Kept::default()),
            Err(error) => Err(error.into()),
        }
    }

    fn write_file(&self, kept: &Kept) -> Result<(), SecretError> {
        if self.read_file()? == *kept {
            return Ok(());
        }
        if let Some(folder) = self.file.parent() {
            std::fs::create_dir_all(folder)?;
        }
        Ok(small_file::write(&self.file, &json!(kept).to_string())?)
    }
}

fn check_slot(slot: &str) -> Result<(), SecretError> {
    let is_known = providers::api_key_slots().any(|known| known == slot);
    is_known.then_some(()).ok_or(SecretError::UnknownSlot)
}

/// Does it where waiting harms nobody.
async fn apart<T: Send + 'static>(
    secrets: Arc<Secrets>,
    work: impl FnOnce(&Secrets) -> Result<T, SecretError> + Send + 'static,
) -> Result<T, ApiError> {
    Ok(hold::blocking(move || Ok(work(&secrets))).await??)
}

/// Whether there is a key in this slot.
pub(crate) async fn is_connected(app: &App, slot: String) -> Result<bool, ApiError> {
    apart(Arc::clone(&app.secrets), move |secrets| secrets.has(&slot)).await
}

/// `GET /api/secrets`
pub(crate) async fn read(_: ByHand, State(app): Shared) -> Result<Json<SecretsStatus>, ApiError> {
    let status = apart(Arc::clone(&app.secrets), Secrets::status).await?;
    Ok(Json(status))
}

/// `PUT /api/secrets/{slot}` `{ value }`
///
/// It reads the body by itself, because the usual way to say what is wrong with one quotes it.
pub(crate) async fn put(
    _: ByHand,
    State(app): Shared,
    Path(slot): Path<String>,
    body: Bytes,
) -> Result<Json<SecretsStatus>, ApiError> {
    let key = key_in(&body)?;
    let work = move |secrets: &Secrets| {
        secrets.set(&slot, &key)?;
        secrets.status()
    };
    let status = apart(Arc::clone(&app.secrets), work).await?;
    app.settings_changed.send_replace(());
    Ok(Json(status))
}

/// `DELETE /api/secrets/{slot}`
pub(crate) async fn remove(
    _: ByHand,
    State(app): Shared,
    Path(slot): Path<String>,
) -> Result<Json<SecretsStatus>, ApiError> {
    let work = move |secrets: &Secrets| {
        secrets.delete(&slot)?;
        secrets.status()
    };
    let status = apart(Arc::clone(&app.secrets), work).await?;
    app.settings_changed.send_replace(());
    Ok(Json(status))
}

fn key_in(body: &[u8]) -> Result<Key, SecretError> {
    let sent = serde_json::from_slice(body).ok();
    let Some(Value::Object(mut fields)) = sent else {
        return Err(SecretError::NoKey);
    };
    match (fields.remove("value"), fields.is_empty()) {
        (Some(Value::String(key)), true) => Key::new(key),
        _ => Err(SecretError::NoKey),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, Ordering};

    use super::*;
    use crate::clock::Clock;
    use crate::config::Config;

    const KEY: &str = "sk-very-secret 1";

    fn key(text: &str) -> Key {
        Key::new(text.to_owned()).unwrap()
    }

    /// A keychain that is only in memory, so that no test comes near the real one. It can be locked or go away.
    #[derive(Default, Clone)]
    struct Fake {
        is_gone: Arc<AtomicBool>,
        is_locked: Arc<AtomicBool>,
        keys: Arc<Mutex<BTreeMap<String, String>>>,
    }

    impl Fake {
        fn is(state: &AtomicBool, now: bool) {
            state.store(now, Ordering::Relaxed);
        }

        fn keys(&self) -> Result<MutexGuard<'_, BTreeMap<String, String>>, SecretError> {
            if self.is_locked.load(Ordering::Relaxed) || !self.is_there() {
                return Err(SecretError::Keychain);
            }
            Ok(self.keys.lock().unwrap_or_else(PoisonError::into_inner))
        }

        /// The next start of ALM on this data folder.
        fn start(&self, file: &FilePath) -> Secrets {
            Secrets::with(file.to_owned(), Some(Box::new(self.clone())))
        }
    }

    impl Keychain for Fake {
        fn is_there(&self) -> bool {
            !self.is_gone.load(Ordering::Relaxed)
        }
        fn get(&self, slot: &str) -> Result<Option<String>, SecretError> {
            Ok(self.keys()?.get(slot).cloned())
        }
        fn set(&self, slot: &str, key: &str) -> Result<(), SecretError> {
            self.keys()?.insert(slot.to_owned(), key.to_owned());
            Ok(())
        }
        fn delete(&self, slot: &str) -> Result<(), SecretError> {
            self.keys()?.remove(slot);
            Ok(())
        }
    }

    #[test]
    fn a_file_keeps_keys_for_the_next_start_and_for_nobody_else() {
        let folder = tempfile::tempdir().unwrap();
        let open = || Secrets::new(SecretBackend::file(&folder.path().join("data")));
        let secrets = open();
        assert_eq!(secrets.storage_kind().unwrap(), "file");
        assert!(secrets.get("openai").unwrap().is_none());
        secrets.set("openai", &key(KEY)).unwrap();
        secrets.set("xai", &key("other")).unwrap();
        let again = open();
        assert_eq!(again.get("openai").unwrap(), Some(key(KEY)));
        let connected = again.status().unwrap().connected;
        let there: Vec<&String> = connected
            .iter()
            .filter_map(|(slot, is)| is.then_some(slot))
            .collect();
        assert_eq!(there, ["openai", "xai"]);
        assert_eq!(connected.len(), providers::api_key_slots().count());

        let path = folder.path().join("data").join(FILE);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        again.delete("openai").unwrap();
        again.delete("openai").unwrap();
        assert!(!again.has("openai").unwrap() && again.has("xai").unwrap());
        again.delete("xai").unwrap();
        let left = std::fs::read_to_string(&path).unwrap();
        assert!(
            !left.contains("secret") && !left.contains("other"),
            "{left}"
        );
    }

    #[test]
    fn a_keychain_takes_over_what_a_start_without_one_did_to_the_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE);
        let fake = Fake::default();
        // The keychain has some from another folder, or from before this one was made anew.
        for slot in ["openai", "xai", "fal"] {
            fake.set(slot, "stale").unwrap();
        }
        Fake::is(&fake.is_gone, true);
        let without = fake.start(&path);
        assert_eq!(without.storage_kind().unwrap(), "file");
        without.set("openai", &key(KEY)).unwrap();
        without.set("xai", &key("soon gone")).unwrap();
        without.delete("xai").unwrap();

        // While it is locked nobody can say which key counts, and the file stays as it is.
        Fake::is(&fake.is_gone, false);
        Fake::is(&fake.is_locked, true);
        let before = std::fs::read(&path).unwrap();
        let with = fake.start(&path);
        assert!(matches!(with.get("openai"), Err(SecretError::Keychain)));
        assert_eq!(std::fs::read(&path).unwrap(), before);

        Fake::is(&fake.is_locked, false);
        assert_eq!(with.storage_kind().unwrap(), "keychain");
        assert_eq!(with.get("openai").unwrap(), Some(key(KEY)), "not the stale");
        assert!(!with.has("xai").unwrap(), "it was deleted");
        assert!(with.has("fal").unwrap(), "nobody touched this one");
        let file = std::fs::read_to_string(&path).unwrap();
        assert!(!file.contains("secret"), "it is in one place only: {file}");
    }

    /// Whoever sends diagnostics asked for a file, and not for their keys to go anywhere.
    #[sqlx::test]
    async fn diagnostics_move_no_key_and_write_no_file() {
        let folder = tempfile::tempdir().unwrap();
        let data = folder.path().join("data");
        std::fs::create_dir(&data).unwrap();
        let path = data.join(FILE);
        let fake = Fake::default();
        let export = async |secrets: Secrets| {
            let mut config = Config::new(data.clone(), folder.path().join("media"));
            config.person = Some(diagnostics::Person::default());
            let now = Clock::default().now();
            let made = diagnostics::make(config, Arc::new(secrets), None, None, now).await;
            String::from_utf8_lossy(&made.unwrap().bytes).into_owned()
        };
        let shown = |zip: &str, slot: &str| {
            let (_, about) = zip.split_once(&format!("\"id\": \"{slot}\"")).unwrap();
            // The fields of one provider are in the order of the alphabet.
            let (before, _) = zip.split_at(zip.len() - about.len());
            let (_, connected) = before.rsplit_once("\"connected\": ").unwrap();
            connected.split(',').next().unwrap().to_owned()
        };

        // One that only the keychain has. Any other call notes in the file that it is there.
        fake.set("openai", "only there").unwrap();
        let zip = export(fake.start(&path)).await;
        assert_eq!(
            (shown(&zip, "openai"), shown(&zip, "xai")),
            ("true".to_owned(), "false".to_owned())
        );
        assert!(!path.exists());

        // These wait in the file for the keychain, which still has others.
        Fake::is(&fake.is_gone, true);
        fake.start(&path).set("fal", &key(KEY)).unwrap();
        fake.start(&path).delete("xai").unwrap();
        Fake::is(&fake.is_gone, false);
        fake.set("xai", "stale").unwrap();
        fake.set("fal", "stale").unwrap();
        let before = (std::fs::read(&path).unwrap(), fake.keys().unwrap().clone());
        for (is_gone, is_locked, openai) in [
            (false, false, "true"),
            (false, true, "null"),
            // The file doesn't know of any in the keychain.
            (true, false, "false"),
        ] {
            Fake::is(&fake.is_gone, is_gone);
            Fake::is(&fake.is_locked, is_locked);
            let zip = export(fake.start(&path)).await;
            assert_eq!(shown(&zip, "openai"), openai);
            assert_eq!(shown(&zip, "fal"), "true");
            assert_eq!(shown(&zip, "xai"), "false");
            Fake::is(&fake.is_gone, false);
            Fake::is(&fake.is_locked, false);
            let after = (std::fs::read(&path).unwrap(), fake.keys().unwrap().clone());
            assert!(after == before, "it moved or wrote something");
        }
        assert_eq!(std::fs::read_dir(&data).unwrap().count(), 1);

        // From here on only the keychain has them, and nobody can say which while it is gone.
        assert!(fake.start(&path).has("fal").unwrap());
        let before = std::fs::read(&path).unwrap();
        Fake::is(&fake.is_gone, true);
        assert!(fake.start(&path).connected_readonly().is_empty());
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn a_key_that_was_deleted_or_replaced_never_comes_back() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE);
        let fake = Fake::default();
        let secrets = fake.start(&path);
        secrets.set("openai", &key("first")).unwrap();
        secrets.set("xai", &key("first")).unwrap();

        // Locked while ALM runs, or gone when it starts, it is the same: nothing is done anywhere, and it says so.
        let refuses = |secrets: &Secrets| {
            let before = std::fs::read(&path).unwrap();
            let is_said = |error: SecretError| {
                let code = matches!(error, SecretError::Keychain | SecretError::NoKeychain);
                assert!(code && error.to_string().contains("keychain"), "{error}");
            };
            is_said(secrets.set("openai", &key("second")).unwrap_err());
            is_said(secrets.delete("xai").unwrap_err());
            is_said(secrets.get("openai").unwrap_err());
            is_said(secrets.has("xai").unwrap_err());
            is_said(secrets.status().unwrap_err());
            assert_eq!(std::fs::read(&path).unwrap(), before);
        };
        Fake::is(&fake.is_locked, true);
        refuses(&secrets);
        Fake::is(&fake.is_locked, false);
        Fake::is(&fake.is_gone, true);
        let without = fake.start(&path);
        refuses(&without);

        // It is back, and the director does it again.
        Fake::is(&fake.is_gone, false);
        let secrets = fake.start(&path);
        assert_eq!(secrets.get("openai").unwrap(), Some(key("first")));
        secrets.set("openai", &key("second")).unwrap();
        secrets.delete("xai").unwrap();
        for is_gone in [true, false, true, false] {
            Fake::is(&fake.is_gone, is_gone);
            let next = fake.start(&path);
            if is_gone {
                refuses(&next);
                continue;
            }
            assert_eq!(next.get("openai").unwrap(), Some(key("second")));
            assert!(!next.has("xai").unwrap());
        }
    }

    /// One that was only seen in the keychain counts as well. Entered again in a file, it would be there twice.
    #[test]
    fn a_keychain_with_a_key_from_before_is_not_left_for_the_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE);
        let fake = Fake::default();
        fake.set("openai", KEY).unwrap();
        assert!(fake.start(&path).has("openai").unwrap());
        Fake::is(&fake.is_gone, true);
        let refused = fake.start(&path).set("openai", &key("second"));
        assert!(matches!(refused, Err(SecretError::NoKeychain)));
        // A system that never had one goes on with the file.
        let other = folder.path().join("other").join(FILE);
        fake.start(&other).set("openai", &key("second")).unwrap();
        assert!(fake.start(&other).has("openai").unwrap());
    }

    /// A build or a start that only knows the file must not begin a second set of keys there.
    #[test]
    fn a_start_with_only_the_file_leaves_what_the_keychain_has() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE);
        let fake = Fake::default();
        fake.start(&path).set("openai", &key(KEY)).unwrap();
        let before = std::fs::read(&path).unwrap();
        let kept: Value = serde_json::from_slice(&before).unwrap();
        assert_eq!(kept, json!({ "inKeychain": true, "keys": {} }));

        let only_file = Secrets::new(SecretBackend::File(path.clone()));
        let refused = [
            only_file.set("openai", &key("second")).unwrap_err(),
            only_file.delete("openai").unwrap_err(),
            only_file.get("openai").unwrap_err(),
            only_file.has("openai").unwrap_err(),
            only_file.storage_kind().unwrap_err(),
            only_file.status().unwrap_err(),
        ];
        for error in refused {
            assert!(matches!(error, SecretError::NoKeychain), "{error}");
        }
        assert_eq!(std::fs::read(&path).unwrap(), before);

        let again = fake.start(&path);
        assert_eq!(again.get("openai").unwrap(), Some(key(KEY)));
    }

    #[test]
    fn what_is_no_key_or_has_no_place_is_refused() {
        let folder = tempfile::tempdir().unwrap();
        let secrets = Secrets::new(SecretBackend::file(folder.path()));
        // Subscriptions have none, and neither does a name that only looks like a place.
        for slot in ["codex", "claude", "", "../openai", "OPENAI", "openai-api"] {
            let refused = secrets.set(slot, &key(KEY));
            assert!(matches!(refused, Err(SecretError::UnknownSlot)), "{slot}");
            assert!(secrets.get(slot).is_err() && secrets.delete(slot).is_err());
        }
        let long = "x".repeat(LONGEST + 1);
        for bad in ["", "  ", "a\n", "a\tb", "a\0b", "ключ", "a\u{7f}", &long] {
            let refused = Key::new(bad.to_owned());
            assert!(matches!(refused, Err(SecretError::NoKey)), "{bad:?}");
        }
        assert!(Key::new("x".repeat(LONGEST)).is_ok());
    }

    #[test]
    fn no_error_and_no_debug_says_a_key() {
        assert_eq!(format!("{:?}", key(KEY)), "[REDACTED]");
        let wrapped = format!("{:?}", (Some(key(KEY)), Ok::<_, ()>(vec![key(KEY)])));
        assert!(!wrapped.contains("secret"), "{wrapped}");

        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join(FILE), json!([KEY]).to_string()).unwrap();
        let secrets = Secrets::new(SecretBackend::file(folder.path()));
        let mut errors = vec![
            secrets.get("openai").unwrap_err(),
            secrets.set("openai", &key("new")).unwrap_err(),
            Key::new(format!("{KEY}\n")).unwrap_err(),
        ];
        for body in [
            json!(KEY),
            json!({ "value": [KEY] }),
            json!({ "value": KEY, "more": KEY }),
            json!({ "key": KEY }),
        ] {
            errors.push(key_in(body.to_string().as_bytes()).unwrap_err());
        }
        errors.push(key_in(format!("{{\"value\":\"{KEY}\"").as_bytes()).unwrap_err());
        for error in errors {
            let said = [
                format!("{error} {error:?}"),
                format!("{:?}", ApiError::from(error)),
            ]
            .concat();
            assert!(!said.contains("very-secret"), "{said}");
        }
        assert!(format!("{secrets:?}").starts_with("Secrets("));
    }

    #[test]
    fn the_worker_gets_a_key_on_its_input() {
        let folder = tempfile::tempdir().unwrap();
        let secrets = Secrets::new(SecretBackend::file(folder.path()));
        secrets.set("openai", &key(KEY)).unwrap();
        let ask = |slot: &str| {
            let line = json!({ "type": "secret", "id": "7", "slot": slot }).to_string();
            let answer = secrets.answer(&line).unwrap();
            assert_eq!(format!("{answer:?}"), "[REDACTED]");
            assert!(!answer.expose().contains('\n'));
            serde_json::from_str::<Value>(answer.expose()).unwrap()
        };
        let answer = |value: Value| json!({ "type": "secret", "id": "7", "value": value });
        assert_eq!(ask("openai"), answer(json!(KEY)));
        for none in ["xai", "nobody", "codex"] {
            assert_eq!(ask(none), answer(Value::Null), "{none}");
        }
        for other in [
            r#"{"type":"hello","pid":5}"#,
            r#"{"type":"secret","slot":"openai"}"#,
            r#"{"type":"secret","id":7,"slot":"openai"}"#,
            "null",
            "openai",
        ] {
            assert!(secrets.answer(other).is_none(), "{other}");
        }
    }
}
