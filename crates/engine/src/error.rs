use std::fmt;

use crate::page::PageId;

/// Every error the engine can return.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// The tuple (plus a new slot, if one is needed) does not fit in the page's free space.
    PageFull {
        page_id: PageId,
        needed: usize,
        free: usize,
    },
    /// The tuple is larger than any page could ever hold.
    TupleTooLarge { len: usize, max: usize },
    /// Tuples must contain at least one byte.
    EmptyTuple,
    /// No page with this id exists on disk.
    PageNotFound(PageId),
    /// The slot number is past the end of the slot array.
    SlotOutOfRange { page_id: PageId, slot: u16 },
    /// The slot exists but its tuple was deleted.
    SlotDead { page_id: PageId, slot: u16 },
    /// The checksum stored in the page header does not match its contents.
    ChecksumMismatch {
        page_id: PageId,
        stored: u32,
        computed: u32,
    },
    /// The bytes read from disk are not a valid page (bad header values).
    CorruptPage { page_id: PageId, reason: String },
    /// A storage backend (file, OPFS, memory) failed.
    Io(String),
    /// A command could not be parsed.
    Parse(String),
    /// Every frame of the buffer pool is pinned, so nothing can be evicted.
    BufferFull { frames: usize },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::PageFull {
                page_id,
                needed,
                free,
            } => write!(
                f,
                "page {page_id} is full: needs {needed} bytes, only {free} free"
            ),
            Error::TupleTooLarge { len, max } => {
                write!(
                    f,
                    "tuple of {len} bytes is larger than the {max}-byte maximum"
                )
            }
            Error::EmptyTuple => write!(f, "tuples must contain at least one byte"),
            Error::PageNotFound(id) => write!(f, "page {id} does not exist"),
            Error::SlotOutOfRange { page_id, slot } => {
                write!(f, "page {page_id} has no slot {slot}")
            }
            Error::SlotDead { page_id, slot } => {
                write!(f, "slot {slot} on page {page_id} was deleted")
            }
            Error::ChecksumMismatch {
                page_id,
                stored,
                computed,
            } => write!(
                f,
                "page {page_id} is corrupt: stored checksum {stored:08x}, computed {computed:08x}"
            ),
            Error::CorruptPage { page_id, reason } => {
                write!(f, "page {page_id} is corrupt: {reason}")
            }
            Error::Io(msg) => write!(f, "storage error: {msg}"),
            Error::Parse(msg) => write!(f, "{msg}"),
            Error::BufferFull { frames } => write!(
                f,
                "all {frames} buffer frames are pinned; make the pool bigger with `pool <n>`"
            ),
        }
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;
