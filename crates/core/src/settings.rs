//! How the studio works, set once for every film.

use std::collections::{BTreeMap, BTreeSet};

use serde::de::IntoDeserializer as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::providers::{self, Capability, Locality, canonical_id, written_name};
use crate::{Fields, Refusal};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Who pitches: one to three.
    pub writers: Vec<ProviderId>,
    /// Who recommends one of the pitches.
    pub editor: ProviderId,
    /// Who draws, by the registry's id. One that costs nothing for each picture.
    pub images_by: String,
    pub drawings_at_once: u8,
    pub rough_voices: RoughVoices,
    pub talk_key: TalkKey,
    /// A run doesn't wait for his yes to a pitch.
    pub go_all_the_way: bool,
    /// How far they are with their first film. Nothing until the first start asks them.
    pub onboarding: Option<Onboarding>,
    #[serde(deserialize_with = "by_name")]
    pub update_channel: UpdateChannel,
}

/// Whose model. Never which one, so that a choice stays good when a newer one comes out.
///
/// In memory it is the registry's id. Where it is written, here and in a report, it goes by the name that
/// [`written_name`] has for it. Any name can be read, because a newer release may have more of them.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub struct ProviderId(String);

impl ProviderId {
    /// `id` is the one in the registry.
    pub fn new(id: impl Into<String>) -> Self {
        Self(id.into())
    }

    /// The one in the registry.
    pub fn id(&self) -> &str {
        &self.0
    }

    /// Whether they may be asked to write and to choose.
    pub(crate) fn check_writes(&self) -> Result<(), Refusal> {
        let name = written_name(&self.0);
        let provider = providers::by_id(&self.0)
            .ok_or_else(|| Refusal::invalid(format!("ALM knows nobody called `{name}`.")))?;
        let needs = [Capability::Text, Capability::Json];
        if !needs.into_iter().all(|need| provider.can(need)) {
            let why = format!("{} doesn't write.", provider.label);
            return Err(Refusal::invalid(why));
        }
        if !provider.enabled_by_default {
            let why = format!("{} can't be chosen in this release yet.", provider.label);
            return Err(Refusal::invalid(why));
        }
        Ok(())
    }
}

impl From<String> for ProviderId {
    fn from(written: String) -> Self {
        Self(canonical_id(&written).to_owned())
    }
}

impl From<ProviderId> for String {
    fn from(ProviderId(id): ProviderId) -> Self {
        written_name(&id).to_owned()
    }
}

/// Who speaks a line before anybody real does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub enum RoughVoices {
    /// The ones on our own machine.
    Own,
    /// An id in the registry.
    Provider(String),
}

const OWN: &str = "own";

impl From<String> for RoughVoices {
    fn from(name: String) -> Self {
        if name == OWN {
            Self::Own
        } else {
            Self::Provider(name)
        }
    }
}

impl From<RoughVoices> for String {
    fn from(voices: RoughVoices) -> Self {
        match voices {
            RoughVoices::Own => OWN.to_owned(),
            RoughVoices::Provider(id) => id,
        }
    }
}

impl RoughVoices {
    fn check(&self) -> Result<(), Refusal> {
        let Self::Provider(id) = self else {
            return Ok(());
        };
        let provider = providers::by_id(id)
            .filter(|provider| provider.can(Capability::Tts))
            .ok_or_else(|| Refusal::invalid(format!("ALM knows no voices from `{id}`.")))?;
        if provider.billing.kind.is_free() {
            return Ok(());
        }
        // Nobody is asked before a rough voice, so nobody could say yes to a price.
        Err(Refusal::invalid(format!(
            "{} costs money, and ALM can't ask for a limit first yet. The rough voices stay our own until it \
             can.",
            provider.label
        )))
    }
}

/// Nobody is asked before a drawing, so only somebody who draws for nothing can be chosen.
fn check_draws(id: &str) -> Result<(), Refusal> {
    let provider = providers::by_id(id)
        .filter(|provider| provider.can(Capability::Draw))
        .ok_or_else(|| Refusal::invalid(format!("ALM knows nobody called `{id}` who draws.")))?;
    if provider.billing.kind.is_free() && provider.enabled_by_default {
        return Ok(());
    }
    Err(Refusal::invalid(format!(
        "{} can't be chosen to draw. It costs money, or this release can't use it yet.",
        provider.label
    )))
}

/// The key he holds to talk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TalkKey {
    Alt,
    AltRight,
    MetaRight,
    Ctrl,
}

/// Which versions the desktop app offers to install.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UpdateChannel {
    /// The releases that were tested.
    #[default]
    Stable,
    /// Those too, the betas, and what was built from `main` last night.
    Nightly,
}

/// Only its name. Serde by itself would also take `{ "nightly": null }`.
fn by_name<'de, D: Deserializer<'de>>(from: D) -> Result<UpdateChannel, D::Error> {
    UpdateChannel::deserialize(String::deserialize(from)?.into_deserializer())
}

/// Where somebody is in the first run. Only the place is kept. What they made is in the film itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Onboarding {
    /// Another number means that the steps are others too.
    pub version: u8,
    pub status: OnboardingStatus,
    pub at: OnboardingStep,
    /// The first film. It is written down before the film is made, so a crash in between makes no second one.
    pub project_id: Uuid,
    /// The steps that need an account and were passed over.
    pub passed: BTreeSet<AccountStep>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OnboardingStatus {
    Open,
    Skipped,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OnboardingStep {
    Picture,
    Change,
    Writer,
    Iterate,
    Shoot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AccountStep {
    Writer,
    Shoot,
}

impl Onboarding {
    const VERSION: u8 = 1;

    fn check(&self) -> Result<(), Refusal> {
        if self.version == Self::VERSION {
            return Ok(());
        }
        Err(Refusal::invalid(format!(
            "This release has version {} of the first steps.",
            Self::VERSION
        )))
    }
}

const MOST_WRITERS: usize = 3;

impl Default for Settings {
    fn default() -> Self {
        Self {
            writers: ["claude", "codex", "google"].map(ProviderId::new).into(),
            editor: ProviderId::new("claude"),
            images_by: "codex".to_owned(),
            drawings_at_once: 4,
            rough_voices: RoughVoices::Own,
            talk_key: TalkKey::Alt,
            go_all_the_way: false,
            onboarding: None,
            update_channel: UpdateChannel::Stable,
        }
    }
}

impl Settings {
    /// What he chose, and the default for everything else. That includes what a newer release wrote
    /// and this one can't read.
    pub fn read(chosen: &Value) -> Self {
        let chosen = chosen.as_object().into_iter().flatten();
        chosen.fold(Self::default(), |settings, (name, value)| {
            settings.with(name, value).unwrap_or(settings)
        })
    }

    fn with(&self, name: &str, value: &Value) -> Result<Self, Refusal> {
        let mut fields = self.fields()?;
        if !fields.contains_key(name) {
            let why = format!("ALM has no setting called `{name}`.");
            return Err(Refusal::invalid(why));
        }
        fields.insert(name.to_owned(), value.clone());
        let settings: Self = serde_json::from_value(Value::Object(fields))
            .map_err(|error| Refusal::invalid(format!("ALM can't use that `{name}`: {error}.")))?;
        settings.check()?;
        Ok(settings)
    }

    fn check(&self) -> Result<(), Refusal> {
        let writers: BTreeSet<&ProviderId> = self.writers.iter().collect();
        if !(1..=MOST_WRITERS).contains(&writers.len()) || writers.len() != self.writers.len() {
            return Err(Refusal::invalid(
                "Choose one, two or three writers, each of them once.",
            ));
        }
        let mut chosen = self.writers.iter().chain([&self.editor]);
        chosen.try_for_each(ProviderId::check_writes)?;
        if !(1..=4).contains(&self.drawings_at_once) {
            return Err(Refusal::invalid("ALM makes 1 to 4 drawings at once."));
        }
        check_draws(&self.images_by)?;
        self.rough_voices.check()?;
        self.onboarding.as_ref().map_or(Ok(()), Onboarding::check)
    }

    /// Everybody whom the director chose to write or to choose, by the registry's ids.
    pub fn asks(&self) -> impl Iterator<Item = &str> {
        self.writers
            .iter()
            .chain([&self.editor])
            .map(ProviderId::id)
    }

    /// The same with only the models on this machine, for what may not leave it. Whoever is outside is left out, and
    /// one that stays does what they did. Nothing when the director chose none on this machine.
    #[must_use]
    pub fn only_local(&self) -> Option<Self> {
        let is_local = |one: &&ProviderId| providers::locality_of(one.id()) == Locality::Loopback;
        let mut writers: Vec<ProviderId> = self.writers.iter().filter(is_local).cloned().collect();
        let editor = Some(&self.editor).filter(is_local);
        let editor = editor.or_else(|| writers.first());
        let editor = editor?.clone();
        if writers.is_empty() {
            writers.push(editor.clone());
        }
        Some(Self {
            writers,
            editor,
            rough_voices: RoughVoices::Own,
            ..self.clone()
        })
    }

    fn fields(&self) -> Result<Fields, Refusal> {
        match serde_json::to_value(self) {
            Ok(Value::Object(fields)) => Ok(fields),
            _ => Err(Refusal::invalid("ALM can't write down the settings.")),
        }
    }

    /// What a job keeps, so that a running film goes on as it began. The key he talks with, his first
    /// steps and the updates he takes are no business of a job.
    pub fn for_job(&self) -> Result<Value, Refusal> {
        let mut fields = self.fields()?;
        for name in ["talkKey", "onboarding", "updateChannel"] {
            fields.remove(name);
        }
        Ok(Value::Object(fields))
    }
}

/// Puts new choices into the ones he made before. `null` goes back to the default. What a newer
/// release wrote stays.
pub fn choose(chosen: &Value, new: Fields) -> Result<Fields, Refusal> {
    let settings = Settings::read(chosen);
    let mut chosen = chosen.as_object().cloned().unwrap_or_default();
    let known = settings.fields()?;
    for (name, value) in new {
        // Its own value is always fine, so this only finds out whether there is such a setting.
        let is_reset = value.is_null();
        let tried = known.get(&name).filter(|_| is_reset).unwrap_or(&value);
        let mut chose = settings.with(&name, tried)?.fields()?;
        // Kept as ALM writes it, so that an older release can read a name that has two spellings.
        match chose.remove(&name) {
            Some(value) if !is_reset => chosen.insert(name, value),
            _ => chosen.remove(&name),
        };
    }
    Ok(chosen)
}

/// What the worker says about the models it can ask, for the page to show.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct WorkerStatus {
    pub models: Vec<VendorModel>,
    /// How much of the `ChatGPT` subscription is used. It is also in `allowances`, under
    /// `codex`, and stays here for whoever is from before those.
    #[serde(default)]
    pub chatgpt: Option<Usage>,
    /// How much of each subscription is used, by the provider's id in the registry.
    #[serde(default)]
    pub allowances: BTreeMap<String, Usage>,
}

/// Whose subscription `chatgpt` is.
const CHATGPT: &str = "codex";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VendorModel {
    pub vendor: ProviderId,
    pub model: String,
    pub state: ModelState,
    /// A short sentence for the director, and never what a tool printed.
    pub says: Option<String>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub until: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339")]
    pub checked_at: OffsetDateTime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelState {
    Ready,
    Limit,
    SignIn,
    Broken,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub windows: Vec<Window>,
    /// Drawings wait once this much of a window is used, in percent.
    pub draw_until: f64,
    #[serde(with = "time::serde::rfc3339")]
    pub checked_at: OffsetDateTime,
}

/// A stretch of time that the subscription has a limit for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub used_percent: f64,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub resets_at: Option<OffsetDateTime>,
    /// How long it is.
    pub minutes: Option<u32>,
}

/// More than the registry has, so that a newer worker isn't refused.
const MOST_MODELS: usize = 32;
const MOST_ALLOWANCES: usize = 32;
const MOST_WINDOWS: usize = 6;
const LONGEST_LINE: usize = 200;

impl WorkerStatus {
    pub fn check(&self) -> Result<(), Refusal> {
        let mut usages = self.chatgpt.iter().chain(self.allowances.values());
        let is_too_much = self.models.len() > MOST_MODELS
            || self.allowances.len() > MOST_ALLOWANCES
            || usages.any(|usage| usage.windows.len() > MOST_WINDOWS);
        if is_too_much {
            return Err(Refusal::invalid("That is more than the worker can know."));
        }
        let models = self.models.iter().flat_map(|model| {
            let says = model.says.iter();
            says.chain([&model.model, &model.vendor.0])
        });
        let mut lines = models.chain(self.allowances.keys());
        let is_line = |text: &String| {
            text.chars().count() <= LONGEST_LINE && !text.contains(char::is_control)
        };
        if lines.all(is_line) {
            Ok(())
        } else {
            Err(Refusal::invalid(format!(
                "What a model says is one line of at most {LONGEST_LINE} characters."
            )))
        }
    }

    /// A worker from before `allowances` says only `chatgpt`, and whoever reads may know only that one. So both say
    /// the same from here on.
    #[must_use]
    pub fn in_step(mut self) -> Self {
        match (&self.chatgpt, self.allowances.get(CHATGPT)) {
            (None, Some(usage)) => self.chatgpt = Some(usage.clone()),
            (Some(usage), None) => {
                self.allowances.insert(CHATGPT.to_owned(), usage.clone());
            }
            (None, None) | (Some(_), Some(_)) => {}
        }
        self
    }

    /// Whether only the time of the last look is different, which is no news.
    pub fn says_the_same(&self, other: &Self) -> bool {
        let untimed = |status: &Self| {
            let mut status = status.clone();
            for model in &mut status.models {
                model.checked_at = OffsetDateTime::UNIX_EPOCH;
            }
            let usages = status.chatgpt.iter_mut();
            for usage in usages.chain(status.allowances.values_mut()) {
                usage.checked_at = OffsetDateTime::UNIX_EPOCH;
            }
            status
        };
        untimed(self) == untimed(other)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn fields(value: Value) -> Fields {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn whatever_cannot_be_read_is_the_default() {
        let plan = json!({
            "writers": ["anthropic", "openai", "google"], "editor": "anthropic", "imagesBy": "codex",
            "drawingsAtOnce": 4, "roughVoices": "own", "talkKey": "alt", "goAllTheWay": false,
            "onboarding": null, "updateChannel": "stable"
        });
        assert_eq!(serde_json::to_value(Settings::default()).unwrap(), plan);
        for bad in [
            json!(null),
            json!([1]),
            json!("no"),
            json!({ "writers": [], "editor": "mistral", "drawingsAtOnce": 9, "talkKey": 3,
                "roughVoices": "elevenlabs", "goAllTheWay": "yes", "updateChannel": "beta",
                "imagesBy": "fal",
                "newer": 1 }),
        ] {
            assert_eq!(Settings::read(&bad), Settings::default(), "{bad}");
        }
        let some = json!({ "editor": "google", "writers": ["openai", "mistral"], "newer": 1 });
        let read = Settings::read(&some);
        assert_eq!(read.editor.id(), "google", "one bad field spoils no other");
        assert_eq!(read.writers.len(), 3);
    }

    #[test]
    fn choices_are_checked_and_can_be_taken_back() {
        let before = json!({ "editor": "google", "newer": 1 });
        let new = json!({ "drawingsAtOnce": 4, "talkKey": "alt-right", "editor": null, "imagesBy": "google" });
        let after = choose(&before, fields(new)).unwrap();
        let wanted = json!({ "drawingsAtOnce": 4, "talkKey": "alt-right", "newer": 1, "imagesBy": "google" });
        assert_eq!(Value::Object(after), wanted);
        for bad in [
            json!({ "writers": [] }),
            json!({ "writers": ["openai", "openai"] }),
            json!({ "writers": ["mistral"] }),
            json!({ "drawingsAtOnce": 0 }),
            json!({ "drawingsAtOnce": 5 }),
            json!({ "roughVoices": "elevenlabs" }),
            json!({ "goAllTheWay": 1 }),
            json!({ "newer": 2 }),
            json!({ "newer": null }),
            // The same one twice, by both of its names.
            json!({ "writers": ["anthropic", "claude"] }),
            json!({ "writers": ["anthropic", "openai", "google", "xai"] }),
            // Who doesn't write or isn't there.
            json!({ "editor": "fal" }),
            json!({ "writers": ["elevenlabs"] }),
            json!({ "editor": "higgsfield" }),
            json!({ "editor": "" }),
            json!({ "roughVoices": "higgsfield" }),
            json!({ "roughVoices": "codex" }),
            json!({ "roughVoices": "nobody" }),
            // Who costs money for each picture, doesn't draw or isn't there.
            json!({ "imagesBy": "fal" }),
            json!({ "imagesBy": "higgsfield" }),
            json!({ "imagesBy": "claude" }),
            json!({ "imagesBy": "openai" }),
            json!({ "imagesBy": "" }),
        ] {
            let why = choose(&before, fields(bad.clone())).unwrap_err();
            assert_eq!(why.code, "invalid_data", "{bad}");
        }
    }

    #[test]
    fn the_first_steps_are_checked_and_no_job_has_them() {
        let film = "0198a5b0-0000-7000-8000-000000000001";
        let steps = |change: Value| {
            let mut steps = json!({ "version": 1, "status": "open", "at": "iterate", "projectId": film,
                "passed": ["writer"] });
            let fields = steps.as_object_mut().unwrap();
            fields.extend(change.as_object().unwrap().clone());
            json!({ "onboarding": steps })
        };
        for at in ["picture", "change", "writer", "iterate", "shoot"] {
            for status in ["open", "skipped", "done"] {
                let new = steps(json!({ "at": at, "status": status }));
                let kept = Value::Object(choose(&json!({}), fields(new.clone())).unwrap());
                assert_eq!(kept, new, "it is written as it came");
                let read = Settings::read(&kept);
                assert_eq!(
                    serde_json::to_value(&read).unwrap()["onboarding"],
                    new["onboarding"]
                );
                let job = read.for_job().unwrap();
                assert_eq!(job.get("onboarding"), None);
                assert_eq!(job, Settings::default().for_job().unwrap());
            }
        }
        for bad in [
            json!({ "version": 2 }),
            json!({ "version": "1" }),
            json!({ "status": "paused" }),
            json!({ "at": "tools" }),
            json!({ "projectId": "p1" }),
            json!({ "projectId": null }),
            json!({ "passed": ["picture"] }),
            json!({ "passed": "writer" }),
            json!({ "sparkle": true }),
        ] {
            let why = choose(&json!({}), fields(steps(bad.clone()))).unwrap_err();
            assert_eq!(why.code, "invalid_data", "{bad}");
            assert_eq!(Settings::read(&steps(bad)), Settings::default());
        }
        // Starting over is the default, as with every other setting.
        let again = choose(&steps(json!({})), fields(json!({ "onboarding": null }))).unwrap();
        assert_eq!(Value::Object(again), json!({}));
    }

    #[test]
    fn updates_are_stable_unless_he_says_nightly_and_no_job_hears_of_it() {
        let nightly = json!({ "updateChannel": "nightly" });
        assert_eq!(
            Settings::read(&json!({})).update_channel,
            UpdateChannel::Stable
        );
        let kept = Value::Object(choose(&json!({}), fields(nightly.clone())).unwrap());
        assert_eq!(kept, nightly);
        let read = Settings::read(&kept);
        assert_eq!(read.update_channel, UpdateChannel::Nightly);
        assert_eq!(
            read.for_job().unwrap(),
            Settings::default().for_job().unwrap()
        );
        assert_eq!(read.for_job().unwrap().get("updateChannel"), None);

        let stable = json!({ "updateChannel": "stable" });
        let back = Value::Object(choose(&kept, fields(stable.clone())).unwrap());
        assert_eq!(back, stable);
        assert_eq!(Settings::read(&back), Settings::default());

        for bad in [
            json!("beta"),
            json!("Nightly"),
            json!("nightly "),
            json!(""),
            json!(1),
            json!(true),
            json!(["nightly"]),
            json!({ "nightly": null }),
        ] {
            let bad = json!({ "updateChannel": bad });
            let why = choose(&kept, fields(bad.clone())).unwrap_err();
            assert_eq!(why.code, "invalid_data", "{bad}");
            // One that a newer release wrote there.
            assert_eq!(Settings::read(&bad), Settings::default(), "{bad}");
        }
    }

    #[test]
    fn everybody_in_the_registry_who_writes_can_be_chosen() {
        let writes = |one: &&providers::Provider| one.can(Capability::Text);
        for one in providers::all().iter().filter(writes) {
            assert!(one.enabled_by_default, "{}", one.id);
            let name = written_name(&one.id);
            let new = json!({ "writers": [name], "editor": name });
            let kept = choose(&json!({}), fields(new.clone())).unwrap();
            assert_eq!(Value::Object(kept), new);
        }
    }

    #[test]
    fn what_may_not_leave_goes_to_the_models_on_this_machine() {
        let local = |writers: &[&str], editor: &str| {
            let set = Settings::read(&json!({ "writers": writers, "editor": editor }));
            let here = set.only_local()?;
            Some(here.asks().map(str::to_owned).collect::<Vec<_>>())
        };
        let ids = |all: &[&str]| Some(all.iter().map(|&id| id.to_owned()).collect::<Vec<_>>());
        assert_eq!(local(&["anthropic", "openai"], "google"), None);
        assert_eq!(local(&["anthropic", "xai"], "openai-api"), None);
        let one = ids(&["ollama", "ollama"]);
        assert_eq!(local(&["anthropic", "ollama"], "anthropic"), one);
        assert_eq!(local(&["anthropic"], "ollama"), one);
        let both = ids(&["ollama", "lmstudio", "lmstudio"]);
        assert_eq!(local(&["ollama", "google", "lmstudio"], "lmstudio"), both);
        // Rough voices that cost nothing are on this machine, too.
        let set = Settings::read(&json!({ "editor": "ollama", "drawingsAtOnce": 2 }));
        let here = set.only_local().unwrap();
        assert_eq!(
            (here.drawings_at_once, here.rough_voices),
            (2, RoughVoices::Own)
        );
    }

    #[test]
    fn an_old_studio_means_its_subscriptions_and_reads_them_back() {
        let old = json!({ "writers": ["openai", "anthropic"], "editor": "openai" });
        let read = Settings::read(&old);
        let ids: Vec<&str> = read.writers.iter().map(ProviderId::id).collect();
        assert_eq!(ids, ["codex", "claude"], "and not the APIs of those names");
        let written = read.for_job().unwrap();
        assert_eq!(written["writers"], json!(["openai", "anthropic"]));
        // Whoever goes by the registry says the same, and a release from before it can read that.
        let new = fields(json!({ "writers": ["codex", "claude"], "editor": "codex" }));
        let kept = Value::Object(choose(&json!({}), new).unwrap());
        assert_eq!(kept, old);
        assert_eq!(Settings::read(&kept), read);
    }

    #[test]
    fn a_report_may_name_anybody() {
        let usage =
            json!({ "windows": [], "drawUntil": 80.0, "checkedAt": "2026-12-24T00:00:00Z" });
        let model = |vendor: &str| {
            json!({ "vendor": vendor, "model": "m", "state": "ready", "says": null, "until": null,
                "checkedAt": "2026-12-24T00:00:00Z" })
        };
        let names = ["anthropic", "openai-api", "xai", "from-tomorrow"];
        let all = json!({ "models": names.map(model), "chatgpt": usage });
        let status: WorkerStatus = serde_json::from_value(all).unwrap();
        status.check().unwrap();
        let status = status.in_step();
        assert_eq!(status.allowances.get("codex"), status.chatgpt.as_ref());
        let written = serde_json::to_value(&status.models).unwrap();
        assert_eq!(written, json!(names.map(model)));

        let only_new = json!({ "models": [], "allowances": { "codex": usage, "claude": usage } });
        let status: WorkerStatus = serde_json::from_value(only_new).unwrap();
        let status = status.in_step();
        assert_eq!(status.chatgpt.as_ref(), status.allowances.get("codex"));
        assert_eq!(status.allowances.len(), 2);
    }
}
