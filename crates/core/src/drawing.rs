//! Drawings for the storyboard, made on a subscription the director already pays for.

use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use uuid::Uuid;

use crate::data::Recipe;
use crate::{Fields, Refusal};

/// Tools on the worker's Mac that draw without a charge for each picture.
const FREE: [&str; 1] = ["codex"];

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
}

impl DrawInput {
    /// Refuses anything that could cost credits, because nobody is asked before a drawing.
    pub fn check_free(&self) -> Result<(), Refusal> {
        let costs = self.recipe.cost_centicredits.is_some_and(|cost| cost > 0);
        if costs || !FREE.contains(&self.recipe.provider.as_str()) {
            let why = "That one costs credits, so quote it first and the director decides.";
            return Err(Refusal::new("needs_approval", why));
        }
        Ok(())
    }
}
