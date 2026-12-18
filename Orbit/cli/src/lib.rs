//! ArgoLink CLI + daemon library. Module boundaries: contracts/ports/daemon-modules.md.
//! INTEGRATION-ONLY file: the module list is edited by integration tasks only.

// Nested `if` / `if let` blocks are kept as written: collapsing them into let-chains would touch
// ~30 places across the crate for no behavior change.
#![allow(clippy::collapsible_if)]

pub mod assets;
pub mod auth;
pub mod catalog;
pub mod client;
pub mod commands;
pub mod config;
pub mod daemon;
pub mod error;
pub mod fal;
pub mod ids;
pub mod money;
pub mod output;
pub mod runner;
pub mod store;
pub mod wire;

/// Version reported in X-ArgoLink-Client ("cli/<version>", "daemon/<version>").
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
