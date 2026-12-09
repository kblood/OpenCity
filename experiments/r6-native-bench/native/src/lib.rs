//! R6 browser-vs-native bench: the OpenCity-shaped workload in Rust (wgpu + Rapier), built natively (target C) and
//! to WASM for Chrome (target D). See ../README.md.
pub mod bench;
pub mod render;
pub mod sim;
pub mod workload;
#[cfg(target_arch = "wasm32")]
mod web;
