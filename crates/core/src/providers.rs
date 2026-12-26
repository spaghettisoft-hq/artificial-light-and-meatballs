//! Everybody ALM can work with, from `providers/registry.json`. That file is the only list, and it is built in.
//!
//! What a provider costs and where it is are read here and never taken from a worker's word, so nobody can call a
//! paid one free or an outside one local. Whoever isn't in the list costs money and is outside.

use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

const REGISTRY: &str = include_str!("../../../providers/registry.json");

/// A list that can't be read is empty. Then nobody is free or local, and a test says so long before a release.
static PROVIDERS: LazyLock<Vec<Provider>> = LazyLock::new(|| {
    let read = serde_json::from_str::<Registry>(REGISTRY);
    read.map_or_else(|_unreadable| Vec::new(), |registry| registry.providers)
});

#[derive(Deserialize)]
struct Registry {
    providers: Vec<Provider>,
}

/// One entry. What only the worker needs, such as addresses and models, is left out.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: String,
    pub label: String,
    pub auth: Auth,
    pub capabilities: Vec<Capability>,
    pub locality: Locality,
    pub billing: Billing,
    /// Whether this release can use it without anything being set up first.
    pub enabled_by_default: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Auth {
    /// Where its API key is, for one that needs a key.
    pub slot: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Capability {
    Text,
    Json,
    Tools,
    Images,
    Draw,
    Video,
    Tts,
    Stt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Locality {
    Outside,
    /// What it is sent never leaves this machine.
    Loopback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct Billing {
    pub kind: BillingKind,
    pub unit: Unit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BillingKind {
    Free,
    /// Paid by the month somewhere else, and never by the piece.
    Subscription,
    /// Costs something with every use, and says how much only afterwards.
    Metered,
    /// Names its price first, so the director can approve it.
    Quoted,
}

impl BillingKind {
    /// Whether one more use costs nothing.
    pub const fn is_free(self) -> bool {
        matches!(self, Self::Free | Self::Subscription)
    }
}

/// What a provider counts in. Amounts in two units are never added up.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Unit {
    None,
    Credits,
    Usd,
}

impl Provider {
    pub fn can(&self, capability: Capability) -> bool {
        self.capabilities.contains(&capability)
    }
}

pub fn all() -> &'static [Provider] {
    &PROVIDERS
}

pub fn by_id(id: &str) -> Option<&'static Provider> {
    all().iter().find(|provider| provider.id == id)
}

pub fn is_registered(id: &str) -> bool {
    by_id(id).is_some()
}

/// Whether its entry says so. Somebody unknown can do nothing.
pub fn has_capability(id: &str, capability: Capability) -> bool {
    by_id(id).is_some_and(|provider| provider.can(capability))
}

pub fn billing_of(id: &str) -> Option<Billing> {
    by_id(id).map(|provider| provider.billing)
}

/// Somebody unknown is never local.
pub fn locality_of(id: &str) -> Locality {
    by_id(id).map_or(Locality::Outside, |provider| provider.locality)
}

/// What amounts of this provider are in. Approvals from before the registry were all in credits, whoever they
/// were for, so somebody it doesn't have counts in those.
pub fn unit_of(id: &str) -> Unit {
    billing_of(id).map_or(Unit::Credits, |billing| billing.unit)
}

/// What to call it in a sentence.
pub fn label_of(id: &str) -> &str {
    by_id(id).map_or(id, |provider| &provider.label)
}

/// Every place an API key can be kept in.
pub fn api_key_slots() -> impl Iterator<Item = &'static str> {
    all()
        .iter()
        .filter_map(|provider| provider.auth.slot.as_deref())
}

/// The four names that don't mean in the settings what they mean in the registry.
///
/// Settings, the `writer.vendor` of a draft and the worker's report were there before the registry. In them
/// `anthropic` and `openai` are the subscriptions, which the registry calls `claude` and `codex`. The registry has
/// an `anthropic` and an `openai` too, and those are the APIs that cost money with every use. Studios, their
/// history and devices that were away are full of the old names, so the old names keep their meaning there, and
/// the two APIs have names of their own. Everybody else goes by their id.
///
/// Anywhere that says `provider`, such as a recipe, an approval, a cap or a key's slot, has always had the id.
const WRITTEN: [(&str, &str); 4] = [
    ("anthropic", "claude"),
    ("openai", "codex"),
    ("anthropic-api", "anthropic"),
    ("openai-api", "openai"),
];

/// The registry's id for a name in the settings, a draft or the worker's report.
pub fn canonical_id(written: &str) -> &str {
    let known = WRITTEN.iter().find(|(name, _)| *name == written);
    known.map_or(written, |(_, id)| id)
}

/// The name that stands for an id in the settings, a draft and the worker's report.
pub fn written_name(id: &str) -> &str {
    let known = WRITTEN.iter().find(|(_, known)| *known == id);
    known.map_or(id, |(name, _)| name)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;

    #[test]
    fn the_list_is_there_and_makes_sense() {
        let ids: Vec<&str> = all().iter().map(|provider| &*provider.id).collect();
        assert_eq!(
            ids,
            [
                "codex",
                "claude",
                "google",
                "openai",
                "anthropic",
                "gemini-api",
                "openrouter",
                "xai",
                "ollama",
                "lmstudio",
                "higgsfield",
                "fal",
                "kie",
                "elevenlabs"
            ]
        );
        for provider in all() {
            let Billing { kind, unit } = provider.billing;
            assert_eq!(kind.is_free(), unit == Unit::None, "{}", provider.id);
            let is_local = provider.locality == Locality::Loopback;
            assert!(!is_local || kind.is_free(), "{}", provider.id);
        }
        let slots: BTreeSet<&str> = api_key_slots().collect();
        assert_eq!(slots.len(), api_key_slots().count(), "one key for each");
        assert!(slots.contains("openai") && !slots.contains("codex"));
        assert!(slots.contains("kie"));
    }

    #[test]
    fn somebody_unknown_is_outside_and_can_do_nothing() {
        for id in ["", "nobody", "Codex", "__proto__"] {
            assert!(!is_registered(id));
            assert!(!has_capability(id, Capability::Text));
            assert_eq!(billing_of(id), None);
            assert_eq!(locality_of(id), Locality::Outside);
            assert_eq!(unit_of(id), Unit::Credits);
            assert_eq!(label_of(id), id);
        }
        assert_eq!(locality_of("ollama"), Locality::Loopback);
        // So a picture of a private film can be looked at, too.
        for id in ["ollama", "lmstudio"] {
            assert!(has_capability(id, Capability::Images), "{id}");
        }
        assert_eq!(unit_of("fal"), Unit::Usd);
        assert_eq!(unit_of("kie"), Unit::Credits);
    }

    #[test]
    fn an_old_name_is_the_subscription_and_never_the_api() {
        let kind = |written| billing_of(canonical_id(written)).unwrap().kind;
        for old in ["anthropic", "openai", "google"] {
            assert_eq!(kind(old), BillingKind::Subscription, "{old}");
        }
        for api in ["anthropic-api", "openai-api"] {
            assert_eq!(kind(api), BillingKind::Metered, "{api}");
            assert!(!is_registered(api), "an id would hide behind that name");
        }
        // There and back is the same for everybody, and no two share a name.
        let names: BTreeSet<&str> = all().iter().map(|one| written_name(&one.id)).collect();
        assert_eq!(names.len(), all().len());
        for provider in all() {
            assert_eq!(canonical_id(written_name(&provider.id)), provider.id);
        }
        // Whoever writes the id of a subscription means that, too.
        assert_eq!(canonical_id("claude"), "claude");
    }
}
