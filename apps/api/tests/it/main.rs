//! Drives the real server over HTTP against a real database. Run with `mise run check`.

#![expect(
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::unwrap_used,
    reason = "a test fails by panicking"
)]
#![expect(
    clippy::needless_pass_by_value,
    reason = "`json!` reads better without a borrow"
)]

mod changes;
mod crash;
mod diagnostics;
mod drawing;
mod engine;
mod events;
mod harness;
#[cfg(feature = "import")]
mod import;
mod jobs;
mod looks;
mod making;
mod mcp;
mod media;
mod memos;
mod metered;
mod newer;
mod policy;
mod private;
mod products;
mod provider;
mod recovery;
mod runs;
mod search;
mod secrets;
mod session;
mod settings;
mod sheets;
mod spending;
mod splicey;
mod tools;
mod web;
