//! The disk manager: reads and writes whole pages, checks their integrity, and
//! records an event for every disk access.
//!
//! Phase 1 has no buffer pool, so **every** operation reads its page from storage
//! and writes it back. Phase 2 adds a cache in front of this, and the UI will show
//! how many disk accesses that saves.

use crate::error::{Error, Result};
use crate::events::{Event, EventLog};
use crate::page::{Page, PageId, PAGE_SIZE};
use crate::storage::Storage;
use crate::trace::{MicroOp, Tracer};

pub struct DiskManager<S: Storage> {
    storage: S,
    pub(crate) events: EventLog,
    pub(crate) tracer: Tracer,
}

impl<S: Storage> DiskManager<S> {
    pub fn new(storage: S) -> Self {
        DiskManager {
            storage,
            events: EventLog::default(),
            tracer: Tracer::default(),
        }
    }

    pub fn storage_kind(&self) -> &'static str {
        self.storage.kind()
    }

    pub fn num_pages(&self) -> Result<u32> {
        self.storage.num_pages()
    }

    /// Creates an empty page at the end of storage.
    pub fn allocate(&mut self) -> Result<Page> {
        let id = self.storage.num_pages()?;
        let mut page = Page::new(id);
        self.events.emit(Event::PageAllocated { page_id: id });
        self.write(&mut page)?;
        Ok(page)
    }

    /// Reads a page and verifies its header and checksum.
    pub fn read(&mut self, id: PageId) -> Result<Page> {
        let bytes = self.read_raw(id)?;
        let page = Page::from_bytes(id, &bytes)?;
        let computed = page.compute_checksum_traced(&mut self.tracer);
        let stored = page.load_checksum_traced(&mut self.tracer);
        let ok = computed == stored;
        self.tracer.op(|| MicroOp::Branch {
            test: "stored == computed".into(),
            a: stored as u64,
            b: computed as u64,
            taken: ok,
            why: if ok {
                "the page is intact".into()
            } else {
                "the bytes changed since the checksum was written".into()
            },
        });
        self.events.emit(Event::PageRead {
            page_id: id,
            checksum: computed,
            checksum_ok: ok,
        });
        self.flush_ops(id);
        if !ok {
            self.events.emit(Event::ChecksumFailed {
                page_id: id,
                stored: page.stored_checksum(),
                computed,
            });
            return Err(Error::ChecksumMismatch {
                page_id: id,
                stored: page.stored_checksum(),
                computed,
            });
        }
        Ok(page)
    }

    /// Seals (checksums) a page and writes it.
    pub fn write(&mut self, page: &mut Page) -> Result<()> {
        let checksum = page.seal_traced(&mut self.tracer);
        self.flush_ops(page.id());
        self.storage.write_page(page.id(), page.as_bytes())?;
        self.events.emit(Event::PageWritten {
            page_id: page.id(),
            checksum,
        });
        Ok(())
    }

    /// Turns recorded micro-ops into events.
    pub(crate) fn flush_ops(&mut self, page_id: PageId) {
        for op in self.tracer.drain() {
            self.events.emit(Event::Cpu { page_id, op });
        }
    }

    /// Raw bytes of a page, with no validation and no event. Used by the inspector.
    pub fn read_raw(&mut self, id: PageId) -> Result<Box<[u8; PAGE_SIZE]>> {
        if id >= self.storage.num_pages()? {
            return Err(Error::PageNotFound(id));
        }
        let mut buf = Box::new([0u8; PAGE_SIZE]);
        self.storage.read_page(id, &mut buf)?;
        Ok(buf)
    }

    /// Flips bits in one byte directly on storage, without updating the checksum.
    /// Exists so you can watch the checksum catch the damage.
    pub fn corrupt(&mut self, id: PageId, byte_offset: u16) -> Result<()> {
        if byte_offset as usize >= PAGE_SIZE {
            return Err(Error::Parse(format!(
                "byte offset must be below {PAGE_SIZE}"
            )));
        }
        let mut bytes = self.read_raw(id)?;
        bytes[byte_offset as usize] ^= 0x5A;
        self.storage.write_page(id, &bytes)?;
        self.events.emit(Event::PageCorrupted {
            page_id: id,
            byte_offset,
        });
        Ok(())
    }

    pub fn sync(&mut self) -> Result<()> {
        self.storage.sync()?;
        self.events.emit(Event::StorageSynced);
        Ok(())
    }

    pub fn reset(&mut self) -> Result<()> {
        self.storage.truncate()?;
        self.events.emit(Event::StorageReset);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::MemStorage;

    #[test]
    fn round_trip_with_events() {
        let mut dm = DiskManager::new(MemStorage::new());
        let mut p = dm.allocate().unwrap();
        p.insert(b"abc").unwrap();
        dm.write(&mut p).unwrap();
        let back = dm.read(0).unwrap();
        assert_eq!(back.get(0).unwrap(), b"abc");

        let kinds: Vec<&str> = dm
            .events
            .drain()
            .iter()
            .map(|l| match l.event {
                Event::PageAllocated { .. } => "alloc",
                Event::PageWritten { .. } => "write",
                Event::PageRead { .. } => "read",
                _ => "other",
            })
            .collect();
        assert_eq!(kinds, ["alloc", "write", "write", "read"]);
    }

    #[test]
    fn corruption_is_detected_on_read() {
        let mut dm = DiskManager::new(MemStorage::new());
        let mut p = dm.allocate().unwrap();
        p.insert(b"precious data").unwrap();
        dm.write(&mut p).unwrap();
        dm.corrupt(0, 8190).unwrap();
        assert!(matches!(dm.read(0), Err(Error::ChecksumMismatch { .. })));
        assert!(dm
            .events
            .drain()
            .iter()
            .any(|l| matches!(l.event, Event::ChecksumFailed { page_id: 0, .. })));
    }

    #[test]
    fn missing_page() {
        let mut dm = DiskManager::new(MemStorage::new());
        assert_eq!(dm.read(0).unwrap_err(), Error::PageNotFound(0));
    }
}
