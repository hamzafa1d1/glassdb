//! The buffer pool: a fixed number of in-memory frames that cache pages.
//!
//! Phase 1 read every page from storage and wrote it straight back for every
//! command. The buffer pool sits between the engine and the disk manager:
//!
//! * **Hits:** a page already in a frame is used from memory, no disk read.
//! * **Write-back:** a changed page is only marked *dirty*; it is written to
//!   disk later, when its frame is needed for another page or on `flush`.
//! * **Pinning:** a page in use by the running command is *pinned* and can't
//!   be evicted. Pins are released when the command finishes.
//! * **Clock eviction:** when every frame is full, a "clock hand" sweeps the
//!   frames. Each frame has a reference bit, set whenever the page is used. The
//!   hand skips pinned frames, clears set reference bits (a second chance), and
//!   evicts the first unpinned frame whose bit is already clear. This
//!   approximates "least recently used" cheaply; PostgreSQL uses the same idea.
//!
//! Without a write-ahead log (phase 9), dirty pages that were never flushed are
//! lost in a crash. That's the trade-off the WAL exists to fix.

use std::collections::HashMap;

use serde::Serialize;

use crate::disk::DiskManager;
use crate::error::{Error, Result};
use crate::events::Event;
use crate::page::{Page, PageId, PAGE_SIZE};
use crate::storage::Storage;

pub const DEFAULT_FRAMES: usize = 4;
pub const MAX_FRAMES: usize = 64;

#[derive(Debug, Default)]
struct Frame {
    page: Option<Page>,
    pins: u32,
    dirty: bool,
    ref_bit: bool,
}

/// Running totals since the pool was created or resized.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct PoolStats {
    pub hits: u64,
    pub misses: u64,
    pub evictions: u64,
    /// Dirty pages written to disk (on eviction or flush).
    pub writes: u64,
    /// Changes that stayed in memory instead of being written immediately.
    pub writes_deferred: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FrameView {
    pub frame: usize,
    pub page_id: Option<PageId>,
    pub pins: u32,
    pub dirty: bool,
    pub ref_bit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PoolView {
    pub frames: Vec<FrameView>,
    pub hand: usize,
    pub stats: PoolStats,
}

pub struct BufferPool<S: Storage> {
    pub(crate) disk: DiskManager<S>,
    frames: Vec<Frame>,
    table: HashMap<PageId, usize>,
    hand: usize,
    stats: PoolStats,
    /// Pins taken by the running command, released by [`BufferPool::unpin_all`].
    pinned: Vec<PageId>,
}

impl<S: Storage> BufferPool<S> {
    pub fn new(storage: S, frames: usize) -> Self {
        BufferPool {
            disk: DiskManager::new(storage),
            frames: (0..frames.clamp(1, MAX_FRAMES))
                .map(|_| Frame::default())
                .collect(),
            table: HashMap::new(),
            hand: 0,
            stats: PoolStats::default(),
            pinned: Vec::new(),
        }
    }

    pub fn size(&self) -> usize {
        self.frames.len()
    }

    /// Returns a copy of page `id` from its frame, loading it from disk if
    /// needed, and pins it until the end of the command.
    pub fn fetch(&mut self, id: PageId) -> Result<Page> {
        if let Some(&f) = self.table.get(&id) {
            self.stats.hits += 1;
            self.disk.events.emit(Event::BufferHit {
                page_id: id,
                frame: f,
            });
            self.pin(f, id);
            return Ok(self.frames[f]
                .page
                .clone()
                .expect("mapped frames hold a page"));
        }
        self.stats.misses += 1;
        self.disk.events.emit(Event::BufferMiss { page_id: id });
        if id >= self.disk.num_pages()? {
            return Err(Error::PageNotFound(id));
        }
        let f = self.free_frame()?;
        let page = self.disk.read(id)?;
        self.install(f, page.clone());
        self.pin(f, id);
        Ok(page)
    }

    /// Creates a new empty page at the end of the file and loads it into a frame, pinned.
    pub fn allocate(&mut self) -> Result<Page> {
        let f = self.free_frame()?;
        let page = self.disk.allocate()?;
        let id = page.id();
        self.install(f, page.clone());
        self.pin(f, id);
        Ok(page)
    }

    /// Stores a changed page back into its frame and marks it dirty. No disk write.
    pub fn write(&mut self, page: &Page) -> Result<()> {
        let id = page.id();
        let f = *self.table.get(&id).ok_or_else(|| {
            Error::Io(format!(
                "page {id} is not in the buffer pool (fetch it first)"
            ))
        })?;
        let frame = &mut self.frames[f];
        frame.page = Some(page.clone());
        frame.ref_bit = true;
        self.stats.writes_deferred += 1;
        if !frame.dirty {
            frame.dirty = true;
            self.disk.events.emit(Event::FrameDirtied {
                page_id: id,
                frame: f,
            });
        }
        Ok(())
    }

    fn pin(&mut self, f: usize, id: PageId) {
        let frame = &mut self.frames[f];
        frame.pins += 1;
        frame.ref_bit = true;
        self.pinned.push(id);
        self.disk.events.emit(Event::FramePinned {
            page_id: id,
            frame: f,
            pins: frame.pins,
        });
    }

    /// Releases one pin on `id` taken by this command.
    pub fn unpin(&mut self, id: PageId) {
        if let Some(i) = self.pinned.iter().rposition(|&p| p == id) {
            self.pinned.remove(i);
            if let Some(&f) = self.table.get(&id) {
                let frame = &mut self.frames[f];
                frame.pins = frame.pins.saturating_sub(1);
                self.disk.events.emit(Event::FrameUnpinned {
                    page_id: id,
                    frame: f,
                    pins: frame.pins,
                });
            }
        }
    }

    /// Releases every pin taken by the current command.
    pub fn unpin_all(&mut self) {
        while let Some(&id) = self.pinned.last() {
            self.unpin(id);
        }
    }

    fn install(&mut self, f: usize, page: Page) {
        let id = page.id();
        self.frames[f] = Frame {
            page: Some(page),
            pins: 0,
            dirty: false,
            ref_bit: true,
        };
        self.table.insert(id, f);
        self.disk.events.emit(Event::PageLoaded {
            page_id: id,
            frame: f,
        });
    }

    /// An empty frame, or one freed by running the clock.
    fn free_frame(&mut self) -> Result<usize> {
        if let Some(f) = self.frames.iter().position(|fr| fr.page.is_none()) {
            return Ok(f);
        }
        // Two full turns are always enough: the first clears reference bits.
        for _ in 0..2 * self.frames.len() + 1 {
            let f = self.hand;
            self.hand = (self.hand + 1) % self.frames.len();
            let frame = &mut self.frames[f];
            let page_id = frame.page.as_ref().map(|p| p.id());
            let outcome = if frame.pins > 0 {
                "pinned"
            } else if frame.ref_bit {
                frame.ref_bit = false;
                "second_chance"
            } else {
                "victim"
            };
            self.disk.events.emit(Event::ClockCheck {
                frame: f,
                page_id,
                outcome: outcome.into(),
                hand: self.hand,
            });
            if outcome == "victim" {
                self.evict(f)?;
                return Ok(f);
            }
        }
        Err(Error::BufferFull {
            frames: self.frames.len(),
        })
    }

    fn evict(&mut self, f: usize) -> Result<()> {
        let frame = std::mem::take(&mut self.frames[f]);
        let Some(mut page) = frame.page else {
            return Ok(());
        };
        let id = page.id();
        if frame.dirty {
            self.disk.write(&mut page)?;
            self.stats.writes += 1;
        }
        self.table.remove(&id);
        self.stats.evictions += 1;
        self.disk.events.emit(Event::PageEvicted {
            page_id: id,
            frame: f,
            dirty: frame.dirty,
        });
        Ok(())
    }

    /// Writes every dirty page to disk. Returns how many were written.
    pub fn flush_all(&mut self) -> Result<usize> {
        let mut n = 0;
        for f in 0..self.frames.len() {
            if self.frames[f].dirty {
                let mut page = self.frames[f]
                    .page
                    .clone()
                    .expect("dirty frames hold a page");
                self.disk.write(&mut page)?;
                // keep the sealed copy (with its fresh checksum) in memory too
                self.frames[f].page = Some(page.clone());
                self.frames[f].dirty = false;
                self.stats.writes += 1;
                n += 1;
                self.disk.events.emit(Event::FrameFlushed {
                    page_id: page.id(),
                    frame: f,
                });
            }
        }
        Ok(n)
    }

    /// Changes the number of frames. Every page is flushed and dropped first.
    pub fn resize(&mut self, frames: usize) -> Result<()> {
        if !(1..=MAX_FRAMES).contains(&frames) {
            return Err(Error::Parse(format!(
                "the pool needs between 1 and {MAX_FRAMES} frames"
            )));
        }
        self.flush_all()?;
        for f in 0..self.frames.len() {
            if self.frames[f].page.is_some() {
                self.evict(f)?;
            }
        }
        self.frames = (0..frames).map(|_| Frame::default()).collect();
        self.table.clear();
        self.hand = 0;
        self.stats = PoolStats::default();
        self.disk.events.emit(Event::PoolResized { frames });
        Ok(())
    }

    /// Drops every frame without writing (used by `reset`, which deletes the file anyway).
    pub fn clear(&mut self) {
        for f in &mut self.frames {
            *f = Frame::default();
        }
        self.table.clear();
        self.pinned.clear();
        self.hand = 0;
    }

    /// The cached copy of a page, if it is in a frame: `(bytes, frame, dirty)`.
    pub fn cached(&self, id: PageId) -> Option<(&[u8; PAGE_SIZE], usize, bool)> {
        let &f = self.table.get(&id)?;
        let frame = &self.frames[f];
        frame.page.as_ref().map(|p| (p.as_bytes(), f, frame.dirty))
    }

    pub fn view(&self) -> PoolView {
        PoolView {
            frames: self
                .frames
                .iter()
                .enumerate()
                .map(|(i, f)| FrameView {
                    frame: i,
                    page_id: f.page.as_ref().map(|p| p.id()),
                    pins: f.pins,
                    dirty: f.dirty,
                    ref_bit: f.ref_bit,
                })
                .collect(),
            hand: self.hand,
            stats: self.stats,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::Logged;
    use crate::storage::MemStorage;

    /// A pool over `n` empty pages already on disk.
    fn pool(frames: usize, pages: u32) -> BufferPool<MemStorage> {
        let mut storage = MemStorage::new();
        for id in 0..pages {
            let mut p = Page::new(id);
            p.seal();
            storage.write_page(id, p.as_bytes()).unwrap();
        }
        BufferPool::new(storage, frames)
    }

    fn events(bp: &mut BufferPool<MemStorage>) -> Vec<Logged> {
        bp.disk.events.drain()
    }

    fn use_page(bp: &mut BufferPool<MemStorage>, id: PageId) {
        bp.fetch(id).unwrap();
        bp.unpin_all();
    }

    #[test]
    fn second_fetch_is_a_hit() {
        let mut bp = pool(2, 1);
        use_page(&mut bp, 0);
        use_page(&mut bp, 0);
        let st = bp.view().stats;
        assert_eq!((st.hits, st.misses), (1, 1));
        let reads = events(&mut bp)
            .iter()
            .filter(|e| matches!(e.event, Event::PageRead { .. }))
            .count();
        assert_eq!(reads, 1, "only the miss touches the disk");
    }

    #[test]
    fn clock_gives_recently_used_pages_a_second_chance() {
        let mut bp = pool(2, 3);
        use_page(&mut bp, 0); // frame 0
        use_page(&mut bp, 1); // frame 1
        events(&mut bp);
        // Both reference bits are set: the hand clears frame 0, clears frame 1,
        // then comes back to frame 0 and evicts page 0.
        use_page(&mut bp, 2);
        let checks: Vec<(usize, String)> = events(&mut bp)
            .into_iter()
            .filter_map(|e| match e.event {
                Event::ClockCheck { frame, outcome, .. } => Some((frame, outcome)),
                _ => None,
            })
            .collect();
        assert_eq!(
            checks,
            [
                (0, "second_chance".to_string()),
                (1, "second_chance".to_string()),
                (0, "victim".to_string())
            ]
        );
        let v = bp.view();
        assert_eq!(v.frames[0].page_id, Some(2));
        assert_eq!(v.frames[1].page_id, Some(1));
        // Page 1's bit was cleared and not set again, so it goes next.
        use_page(&mut bp, 0);
        assert_eq!(bp.view().frames[1].page_id, Some(0));
    }

    #[test]
    fn dirty_pages_reach_disk_only_when_evicted() {
        let mut bp = pool(1, 2);
        let mut p = bp.fetch(0).unwrap();
        p.insert(b"changed").unwrap();
        bp.write(&p).unwrap();
        bp.unpin_all();
        let mut raw = [0u8; PAGE_SIZE];
        bp.disk.read_raw(0).map(|b| raw = *b).unwrap();
        assert_eq!(
            Page::from_bytes(0, &raw).unwrap().slot_count(),
            0,
            "not written yet"
        );

        use_page(&mut bp, 1); // evicts page 0, which is dirty
        let raw = bp.disk.read_raw(0).unwrap();
        let on_disk = Page::from_bytes(0, &raw).unwrap();
        assert_eq!(on_disk.get(0).unwrap(), b"changed");
        assert!(on_disk.verify_checksum().is_ok(), "sealed when written");
        let st = bp.view().stats;
        assert_eq!((st.evictions, st.writes), (1, 1));
    }

    #[test]
    fn clean_pages_are_dropped_without_a_write() {
        let mut bp = pool(1, 2);
        use_page(&mut bp, 0);
        events(&mut bp);
        use_page(&mut bp, 1);
        let ev = events(&mut bp);
        assert!(!ev
            .iter()
            .any(|e| matches!(e.event, Event::PageWritten { .. })));
        assert!(ev.iter().any(|e| matches!(
            e.event,
            Event::PageEvicted {
                page_id: 0,
                dirty: false,
                ..
            }
        )));
    }

    #[test]
    fn pinned_frames_are_never_evicted() {
        let mut bp = pool(2, 3);
        bp.fetch(0).unwrap();
        bp.fetch(1).unwrap();
        assert_eq!(bp.fetch(2).unwrap_err(), Error::BufferFull { frames: 2 });
        bp.unpin(1);
        assert!(bp.fetch(2).is_ok(), "page 1's frame is free to reuse now");
        assert_eq!(
            bp.view().frames[0].page_id,
            Some(0),
            "page 0 is still pinned"
        );
    }

    #[test]
    fn flush_writes_and_keeps_pages_cached() {
        let mut bp = pool(2, 1);
        let mut p = bp.fetch(0).unwrap();
        p.insert(b"x").unwrap();
        bp.write(&p).unwrap();
        bp.unpin_all();
        assert_eq!(bp.flush_all().unwrap(), 1);
        assert_eq!(bp.flush_all().unwrap(), 0, "nothing dirty left");
        let v = bp.view();
        assert!(!v.frames[0].dirty);
        assert_eq!(v.frames[0].page_id, Some(0));
        let raw = bp.disk.read_raw(0).unwrap();
        assert_eq!(Page::from_bytes(0, &raw).unwrap().get(0).unwrap(), b"x");
    }

    #[test]
    fn resize_flushes_and_empties() {
        let mut bp = pool(2, 1);
        let mut p = bp.fetch(0).unwrap();
        p.insert(b"keep").unwrap();
        bp.write(&p).unwrap();
        bp.unpin_all();
        bp.resize(3).unwrap();
        assert_eq!(bp.size(), 3);
        assert!(bp.view().frames.iter().all(|f| f.page_id.is_none()));
        let raw = bp.disk.read_raw(0).unwrap();
        assert_eq!(Page::from_bytes(0, &raw).unwrap().get(0).unwrap(), b"keep");
        assert!(bp.resize(0).is_err());
    }
}
