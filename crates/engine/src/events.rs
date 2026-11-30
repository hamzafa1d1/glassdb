//! Engine events: a record of every internal step, in order.
//!
//! The 3D front end animates these events and nothing else, so what you see is
//! what the engine actually did. They are also handy for debugging and tests.
//!
//! New phases add new variants (buffer-pool hits, B-tree splits, WAL records...).

use serde::Serialize;

use crate::page::PageId;
use crate::trace::MicroOp;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type")]
pub enum Event {
    /// A command started executing.
    CommandStarted { command: String },
    /// A command finished. `ok` is false when it returned an error.
    CommandFinished { ok: bool },

    // ---- disk ----
    /// A brand-new empty page was created at the end of the file.
    PageAllocated { page_id: PageId },
    /// 8 KB were read from storage.
    PageRead {
        page_id: PageId,
        checksum: u32,
        checksum_ok: bool,
    },
    /// 8 KB were written to storage, with a freshly computed checksum.
    PageWritten { page_id: PageId, checksum: u32 },
    /// Storage was asked to make writes durable.
    StorageSynced,
    /// All pages were deleted.
    StorageReset,

    // ---- inside a page ----
    /// A slot-array entry was claimed for a new tuple.
    SlotAllocated {
        page_id: PageId,
        slot: u16,
        reused: bool,
    },
    /// Tuple bytes were copied into the page.
    TupleWritten {
        page_id: PageId,
        slot: u16,
        offset: u16,
        len: u16,
        preview: String,
    },
    /// The header's lower/upper bounds changed.
    HeaderUpdated {
        page_id: PageId,
        lower: u16,
        upper: u16,
        free_space: u16,
    },
    /// A slot was marked dead. The bytes at `offset..offset+len` are now garbage.
    TupleDeleted {
        page_id: PageId,
        slot: u16,
        offset: u16,
        len: u16,
    },
    /// Compaction slid a tuple towards the end of the page.
    TupleMoved {
        page_id: PageId,
        slot: u16,
        from: u16,
        to: u16,
        len: u16,
    },
    /// Compaction finished and turned `reclaimed` garbage bytes back into free space.
    PageCompacted { page_id: PageId, reclaimed: u16 },
    /// An insert did not fit.
    PageFull {
        page_id: PageId,
        needed: u16,
        free: u16,
    },

    // ---- integrity ----
    /// A page's stored checksum did not match its contents.
    ChecksumFailed {
        page_id: PageId,
        stored: u32,
        computed: u32,
    },
    /// A byte was flipped on disk on purpose (the `corrupt` command), bypassing the checksum.
    PageCorrupted { page_id: PageId, byte_offset: u16 },

    // ---- buffer pool ----
    /// The page was already in a frame: no disk read needed.
    BufferHit { page_id: PageId, frame: usize },
    /// The page was not in any frame and must be read from disk.
    BufferMiss { page_id: PageId },
    /// A page was placed into a frame (after a disk read or allocation).
    PageLoaded { page_id: PageId, frame: usize },
    /// The running command started using the page; it can't be evicted until unpinned.
    FramePinned {
        page_id: PageId,
        frame: usize,
        pins: u32,
    },
    /// The command is done with the page.
    FrameUnpinned {
        page_id: PageId,
        frame: usize,
        pins: u32,
    },
    /// The page in memory now differs from the copy on disk.
    FrameDirtied { page_id: PageId, frame: usize },
    /// The clock hand looked at a frame. `outcome` is "pinned", "second_chance" or "victim";
    /// `hand` is where the hand points next.
    ClockCheck {
        frame: usize,
        page_id: Option<PageId>,
        outcome: String,
        hand: usize,
    },
    /// A page left the pool. If it was dirty it was written to disk first.
    PageEvicted {
        page_id: PageId,
        frame: usize,
        dirty: bool,
    },
    /// A dirty page was written to disk and stays in memory, now clean.
    FrameFlushed { page_id: PageId, frame: usize },
    /// The pool was emptied and rebuilt with a new number of frames.
    PoolResized { frames: usize },

    // ---- CPU level ----
    /// One primitive step (load, ALU, store, copy, CRC round...) on a page.
    /// Only recorded for single-row commands; see [`crate::trace`].
    Cpu { page_id: PageId, op: MicroOp },
}

/// An event with its position in the global sequence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Logged {
    pub seq: u64,
    #[serde(flatten)]
    pub event: Event,
}

/// Collects events until the caller drains them.
#[derive(Debug, Default)]
pub struct EventLog {
    next_seq: u64,
    pending: Vec<Logged>,
}

impl EventLog {
    pub fn emit(&mut self, event: Event) {
        self.pending.push(Logged {
            seq: self.next_seq,
            event,
        });
        self.next_seq += 1;
    }

    /// Removes and returns every event recorded since the last drain.
    pub fn drain(&mut self) -> Vec<Logged> {
        std::mem::take(&mut self.pending)
    }
}

/// A short, printable preview of tuple bytes for the UI.
pub fn preview(bytes: &[u8]) -> String {
    const MAX: usize = 24;
    let shown: String = bytes
        .iter()
        .take(MAX)
        .map(|&b| {
            if b.is_ascii_graphic() || b == b' ' {
                b as char
            } else {
                '.'
            }
        })
        .collect();
    if bytes.len() > MAX {
        format!("{shown}…")
    } else {
        shown
    }
}
