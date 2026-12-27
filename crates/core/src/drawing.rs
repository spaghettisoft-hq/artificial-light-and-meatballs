//! Drawings for the storyboard, made on a subscription the director already pays for.

use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use uuid::Uuid;

use crate::data::Recipe;
use crate::providers::{self, Capability};
use crate::{Fields, Refusal};

/// The input of a `draw` job.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawInput {
    pub shot_id: Uuid,
    /// The take it makes. ALM makes it when the job is queued.
    pub take_id: Uuid,
    pub recipe: Recipe,
    /// The run it belongs to, from an idea to a storyboard.
    pub run: Option<Uuid>,
    /// The settings it started with.
    pub settings: Option<Fields>,
    /// The only scenes that its run draws, such as the two that were added to a film. Without them it is any scene
    /// that has no picture.
    pub scene_ids: Option<Vec<Uuid>>,
}

impl DrawInput {
    /// Refuses anything that could cost something, because nobody is asked before a drawing. The registry says
    /// who draws without a charge for each picture, whatever the recipe says.
    pub fn check_free(&self) -> Result<(), Refusal> {
        let costs = self.recipe.cost_centicredits.is_some_and(|cost| cost > 0);
        let provider = providers::by_id(&self.recipe.provider);
        let is_free = provider.is_some_and(|provider| {
            provider.can(Capability::Draw) && provider.billing.kind.is_free()
        });
        if costs || !is_free {
            let why =
                "Nobody draws that one for nothing, so quote it first and the director decides.";
            return Err(Refusal::new("needs_approval", why));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_who_draws_for_nothing_draws_without_a_yes() {
        let draw = |provider: &str, cost| DrawInput {
            shot_id: Uuid::nil(),
            take_id: Uuid::nil(),
            recipe: Recipe {
                provider: provider.to_owned(),
                model: "m".to_owned(),
                prompt: String::new(),
                params: Fields::new(),
                reference_asset_ids: Vec::new(),
                cost_centicredits: cost,
                lines: None,
            },
            run: None,
            settings: None,
            scene_ids: None,
        };
        for free in [None, Some(0)] {
            assert!(draw("codex", free).check_free().is_ok());
            assert!(draw("google", free).check_free().is_ok());
        }
        let costs = draw("codex", Some(1)).check_free();
        assert_eq!(costs.unwrap_err().code, "needs_approval");
        // Whoever costs money, can't draw or isn't in the registry, whatever the recipe claims.
        for provider in [
            "fal",
            "higgsfield",
            "openai",
            "claude",
            "ollama",
            "nobody",
            "",
        ] {
            let refused = draw(provider, Some(0)).check_free();
            assert_eq!(refused.unwrap_err().code, "needs_approval", "{provider}");
        }
    }
}
