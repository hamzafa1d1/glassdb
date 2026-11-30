//! # GlassDB engine
//!
//! A teaching relational database, built in phases, where every internal step is
//! emitted as an [`events::Event`] so a front end can show it.
//!
//! This crate is pure Rust with no OS, network or browser code. Storage comes in
//! through the [`storage::Storage`] trait, which is what lets the exact same
//! engine run natively (`glassdb-cli`) and in the browser (`glassdb-wasm`).
//!
//! Layers so far (Phase 1):
//! * [`page`]: the 8 KB slotted page
//! * [`storage`]: where pages physically live
//! * [`disk`]: whole-page reads and writes with checksums
//! * [`buffer`]: the buffer pool caching pages in memory (Phase 2)
//! * [`db`]: the command interface front ends talk to

pub mod buffer;
pub mod db;
pub mod disk;
pub mod error;
pub mod events;
pub mod page;
pub mod snapshot;
pub mod storage;
pub mod trace;

pub use db::{Database, Output, Response, HELP};
pub use error::{Error, Result};
pub use events::{Event, Logged};
pub use page::{Page, PageId, PAGE_SIZE};
pub use storage::{MemStorage, Storage};
