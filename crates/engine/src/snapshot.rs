//! Read-only views of the database state for the inspector and the UI.
//!
//! Snapshots are built from the raw bytes on storage and emit **no events**:
//! looking at the database must not change what it shows.
//! The UI compares its own event-driven model to a snapshot after every command;
//! a mismatch means an event is missing or wrong, which is a bug worth knowing about.

use serde::Serialize;

use crate::buffer::PoolView;
use crate::events::preview;
use crate::page::{Page, PageId, Region, SlotInfo, HEADER_SIZE, PAGE_SIZE, SLOT_SIZE};

#[derive(Debug, Clone, Serialize)]
pub struct SlotView {
    #[serde(flatten)]
    pub info: SlotInfo,
    /// Printable preview of the tuple ("" for dead slots).
    pub preview: String,
}

/// Compact view of one page, sent after every command.
#[derive(Debug, Clone, Serialize)]
pub struct PageSummary {
    pub page_id: PageId,
    /// False when the header itself is unreadable (fields below are then zero/empty).
    pub valid: bool,
    pub checksum_ok: bool,
    pub lower: u16,
    pub upper: u16,
    pub free_space: u16,
    pub slot_count: u16,
    pub live_tuples: u16,
    pub slots: Vec<SlotView>,
    pub dead_regions: Vec<Region>,
    /// Why the page is invalid, if it is.
    pub error: Option<String>,
}

/// Everything about one page, for the inspector.
#[derive(Debug, Clone, Serialize)]
pub struct PageDetail {
    #[serde(flatten)]
    pub summary: PageSummary,
    pub lsn: u64,
    pub flags: u16,
    pub version: u16,
    pub stored_checksum: u32,
    pub computed_checksum: u32,
    pub header_size: usize,
    pub slot_size: usize,
    /// All 8192 bytes: the copy in the buffer pool if the page is cached, else the copy on disk.
    pub bytes: Vec<u8>,
    /// Buffer frame holding the page, if it is cached.
    pub frame: Option<usize>,
    /// True when the cached copy has changes not yet written to disk. Its stored
    /// checksum is stale until then: it's recomputed on write.
    pub dirty: bool,
}

/// The whole database, compactly.
#[derive(Debug, Clone, Serialize)]
pub struct DbSnapshot {
    pub storage: &'static str,
    pub page_size: usize,
    pub pages: Vec<PageSummary>,
    pub pool: PoolView,
}

pub(crate) fn summarize(id: PageId, raw: &[u8; PAGE_SIZE]) -> PageSummary {
    match Page::from_bytes(id, raw) {
        Ok(page) => {
            let slots: Vec<SlotView> = page
                .slots()
                .map(|info| SlotView {
                    info,
                    preview: if info.live {
                        preview(page.get(info.slot).unwrap_or_default())
                    } else {
                        String::new()
                    },
                })
                .collect();
            PageSummary {
                page_id: id,
                valid: true,
                checksum_ok: page.verify_checksum().is_ok(),
                lower: page.lower(),
                upper: page.upper(),
                free_space: page.free_space() as u16,
                slot_count: page.slot_count(),
                live_tuples: slots.iter().filter(|s| s.info.live).count() as u16,
                slots,
                dead_regions: page.dead_regions(),
                error: None,
            }
        }
        Err(e) => PageSummary {
            page_id: id,
            valid: false,
            checksum_ok: false,
            lower: 0,
            upper: 0,
            free_space: 0,
            slot_count: 0,
            live_tuples: 0,
            slots: Vec::new(),
            dead_regions: Vec::new(),
            error: Some(e.to_string()),
        },
    }
}

pub(crate) fn detail(id: PageId, raw: &[u8; PAGE_SIZE]) -> PageDetail {
    let summary = summarize(id, raw);
    let field_u16 = |at: usize| u16::from_le_bytes([raw[at], raw[at + 1]]);
    let stored_checksum = u32::from_le_bytes(raw[12..16].try_into().unwrap());
    let computed_checksum = crate::trace::crc32(
        &[&raw[..12], &[0u8; 4], &raw[16..]],
        &mut crate::trace::Tracer::default(),
    );
    PageDetail {
        summary,
        lsn: u64::from_le_bytes(raw[4..12].try_into().unwrap()),
        flags: field_u16(20),
        version: field_u16(22),
        stored_checksum,
        computed_checksum,
        header_size: HEADER_SIZE,
        slot_size: SLOT_SIZE,
        bytes: raw.to_vec(),
        frame: None,
        dirty: false,
    }
}
