//! ALM's domain: what each kind of entity holds, and every rule about changing one.
//!
//! Nothing here does IO. The API loads snapshots, asks [`change::Plan`] what should happen, and
//! stores the answer.

#![forbid(unsafe_code)]

pub mod audio;
pub mod author;
pub mod change;
pub mod data;
pub mod drawing;
pub mod engine;
pub mod job;
pub mod merge;
pub mod metered;
pub mod newer;
pub mod note;
pub mod policy;
pub mod providers;
pub mod rank;
pub mod refusal;
pub mod rules;
pub mod script;
pub mod settings;
pub mod speaker;
pub mod spending;

pub use author::Author;
pub use data::{Data, Kind};
pub use rank::Rank;
pub use refusal::Refusal;

/// An entity's fields as JSON.
pub type Fields = serde_json::Map<String, serde_json::Value>;
