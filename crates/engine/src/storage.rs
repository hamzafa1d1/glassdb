//! Where pages physically live.
//!
//! The engine only ever talks to the [`Storage`] trait, so the same code runs on:
//! * [`MemStorage`]: a `Vec` in memory (tests, and the browser fallback),
//! * a real file (`glassdb-cli`, native server),
//! * the browser's Origin Private File System (`glassdb-wasm`).
//!
//! Storage is deliberately dumb: it moves 8 KB blocks and knows nothing about
//! what is inside them. Checksums and validation happen one layer up, in the disk manager.

use crate::error::{Error, Result};
use crate::page::{PageId, PAGE_SIZE};

pub trait Storage {
    /// Number of pages currently stored.
    fn num_pages(&self) -> Result<u32>;
    /// Reads page `id` into `buf`.
    fn read_page(&mut self, id: PageId, buf: &mut [u8; PAGE_SIZE]) -> Result<()>;
    /// Writes page `id`. Writing `id == num_pages()` appends a new page.
    fn write_page(&mut self, id: PageId, buf: &[u8; PAGE_SIZE]) -> Result<()>;
    /// Makes previous writes durable (fsync, OPFS flush...).
    fn sync(&mut self) -> Result<()>;
    /// Deletes every page.
    fn truncate(&mut self) -> Result<()>;
    /// Human-readable name shown in the UI ("memory", "file", "opfs").
    fn kind(&self) -> &'static str;
}

impl<S: Storage + ?Sized> Storage for Box<S> {
    fn num_pages(&self) -> Result<u32> {
        (**self).num_pages()
    }
    fn read_page(&mut self, id: PageId, buf: &mut [u8; PAGE_SIZE]) -> Result<()> {
        (**self).read_page(id, buf)
    }
    fn write_page(&mut self, id: PageId, buf: &[u8; PAGE_SIZE]) -> Result<()> {
        (**self).write_page(id, buf)
    }
    fn sync(&mut self) -> Result<()> {
        (**self).sync()
    }
    fn truncate(&mut self) -> Result<()> {
        (**self).truncate()
    }
    fn kind(&self) -> &'static str {
        (**self).kind()
    }
}

/// Helper for backends: rejects writes that would leave a hole in the file.
pub fn check_write_bounds(id: PageId, num_pages: u32) -> Result<()> {
    if id > num_pages {
        Err(Error::Io(format!(
            "cannot write page {id}: only {num_pages} pages exist (no holes allowed)"
        )))
    } else {
        Ok(())
    }
}

/// Pages kept in memory. Lost when the process ends.
#[derive(Default)]
pub struct MemStorage {
    pages: Vec<Box<[u8; PAGE_SIZE]>>,
}

impl MemStorage {
    pub fn new() -> Self {
        Self::default()
    }
}

impl Storage for MemStorage {
    fn num_pages(&self) -> Result<u32> {
        Ok(self.pages.len() as u32)
    }

    fn read_page(&mut self, id: PageId, buf: &mut [u8; PAGE_SIZE]) -> Result<()> {
        let page = self.pages.get(id as usize).ok_or(Error::PageNotFound(id))?;
        buf.copy_from_slice(&page[..]);
        Ok(())
    }

    fn write_page(&mut self, id: PageId, buf: &[u8; PAGE_SIZE]) -> Result<()> {
        check_write_bounds(id, self.pages.len() as u32)?;
        if id as usize == self.pages.len() {
            self.pages.push(Box::new(*buf));
        } else {
            self.pages[id as usize].copy_from_slice(buf);
        }
        Ok(())
    }

    fn sync(&mut self) -> Result<()> {
        Ok(())
    }

    fn truncate(&mut self) -> Result<()> {
        self.pages.clear();
        Ok(())
    }

    fn kind(&self) -> &'static str {
        "memory"
    }
}
