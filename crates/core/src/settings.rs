//! How the studio works, set once for every film.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::OffsetDateTime;

use crate::{Fields, Refusal};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Who pitches: one to three.
    pub writers: Vec<Vendor>,
    /// Who recommends one of the pitches.
    pub editor: Vendor,
    pub drawings_at_once: u8,
    pub rough_voices: RoughVoices,
    pub talk_key: TalkKey,
    /// A run doesn't wait for his yes to a pitch.
    pub go_all_the_way: bool,
}

/// Whose model. Never which one, so that a choice stays good when a newer one comes out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Vendor {
    Anthropic,
    Openai,
    Google,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RoughVoices {
    /// The ones on our own machine.
    Own,
    Elevenlabs,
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

impl Default for Settings {
    fn default() -> Self {
        Self {
            writers: vec![Vendor::Anthropic, Vendor::Openai, Vendor::Google],
            editor: Vendor::Anthropic,
            drawings_at_once: 4,
            rough_voices: RoughVoices::Own,
            talk_key: TalkKey::Alt,
            go_all_the_way: false,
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
        let writers: BTreeSet<Vendor> = self.writers.iter().copied().collect();
        if writers.is_empty() || writers.len() != self.writers.len() {
            return Err(Refusal::invalid(
                "Choose one, two or three writers, each of them once.",
            ));
        }
        if !(1..=4).contains(&self.drawings_at_once) {
            return Err(Refusal::invalid("ALM makes 1 to 4 drawings at once."));
        }
        if self.rough_voices == RoughVoices::Elevenlabs {
            return Err(Refusal::invalid(
                "ElevenLabs costs credits, and ALM can't ask for a limit first yet. The rough voices \
                 stay our own until it can.",
            ));
        }
        Ok(())
    }

    fn fields(&self) -> Result<Fields, Refusal> {
        match serde_json::to_value(self) {
            Ok(Value::Object(fields)) => Ok(fields),
            _ => Err(Refusal::invalid("ALM can't write down the settings.")),
        }
    }

    /// What a job keeps, so that a running film goes on as it began. The key he talks with is no
    /// business of a job.
    pub fn for_job(&self) -> Result<Value, Refusal> {
        let mut fields = self.fields()?;
        fields.remove("talkKey");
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
        settings.with(&name, tried)?;
        if is_reset {
            chosen.remove(&name);
        } else {
            chosen.insert(name, value);
        }
    }
    Ok(chosen)
}

/// What the worker says about the models it can ask, for the page to show.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct WorkerStatus {
    pub models: Vec<VendorModel>,
    /// How much of the `ChatGPT` subscription is used. The drawings live on it.
    pub chatgpt: Option<Usage>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VendorModel {
    pub vendor: Vendor,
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

const MOST_MODELS: usize = 12;
const MOST_WINDOWS: usize = 6;
const LONGEST_LINE: usize = 200;

impl WorkerStatus {
    pub fn check(&self) -> Result<(), Refusal> {
        let windows = self.chatgpt.as_ref().map_or(0, |usage| usage.windows.len());
        if self.models.len() > MOST_MODELS || windows > MOST_WINDOWS {
            return Err(Refusal::invalid("That is more than the worker can know."));
        }
        let mut lines = self.models.iter().flat_map(|model| {
            let says = model.says.iter();
            says.chain([&model.model])
        });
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

    /// Whether only the time of the last look is different, which is no news.
    pub fn says_the_same(&self, other: &Self) -> bool {
        let untimed = |status: &Self| {
            let mut status = status.clone();
            for model in &mut status.models {
                model.checked_at = OffsetDateTime::UNIX_EPOCH;
            }
            if let Some(usage) = &mut status.chatgpt {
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
            "writers": ["anthropic", "openai", "google"], "editor": "anthropic", "drawingsAtOnce": 4,
            "roughVoices": "own", "talkKey": "alt", "goAllTheWay": false
        });
        assert_eq!(serde_json::to_value(Settings::default()).unwrap(), plan);
        for bad in [
            json!(null),
            json!([1]),
            json!("no"),
            json!({ "writers": [], "editor": "mistral", "drawingsAtOnce": 9, "talkKey": 3,
                "roughVoices": "elevenlabs", "goAllTheWay": "yes", "newer": 1 }),
        ] {
            assert_eq!(Settings::read(&bad), Settings::default(), "{bad}");
        }
        let some = json!({ "editor": "google", "writers": ["openai", "mistral"], "newer": 1 });
        let read = Settings::read(&some);
        assert_eq!(read.editor, Vendor::Google, "one bad field spoils no other");
        assert_eq!(read.writers.len(), 3);
    }

    #[test]
    fn choices_are_checked_and_can_be_taken_back() {
        let before = json!({ "editor": "google", "newer": 1 });
        let new = json!({ "drawingsAtOnce": 4, "talkKey": "alt-right", "editor": null });
        let after = choose(&before, fields(new)).unwrap();
        let wanted = json!({ "drawingsAtOnce": 4, "talkKey": "alt-right", "newer": 1 });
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
        ] {
            let why = choose(&before, fields(bad.clone())).unwrap_err();
            assert_eq!(why.code, "invalid_data", "{bad}");
        }
    }
}
