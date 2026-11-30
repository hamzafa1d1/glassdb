//! Storage on the browser's Origin Private File System (OPFS).
//!
//! OPFS gives each website a private folder. Inside a Web Worker, a
//! `FileSystemSyncAccessHandle` allows synchronous, positioned reads and writes,
//! which is exactly the shape a page-based engine wants: page `n` lives at byte
//! `n * 8192`, like in the native file backend. Data survives page reloads.
//!
//! The handle is opened in JavaScript (that part is async) and passed in here.

use glassdb_engine::error::{Error, Result};
use glassdb_engine::page::{PageId, PAGE_SIZE};
use glassdb_engine::storage::{check_write_bounds, Storage};
use wasm_bindgen::JsValue;
use web_sys::{FileSystemReadWriteOptions, FileSystemSyncAccessHandle};

pub struct OpfsStorage {
    handle: FileSystemSyncAccessHandle,
}

impl OpfsStorage {
    pub fn new(handle: FileSystemSyncAccessHandle) -> Result<Self> {
        let s = OpfsStorage { handle };
        let size = s.size()?;
        if !size.is_multiple_of(PAGE_SIZE as u64) {
            return Err(Error::Io(format!(
                "OPFS file size {size} is not a multiple of {PAGE_SIZE}; run `reset`"
            )));
        }
        Ok(s)
    }

    fn size(&self) -> Result<u64> {
        Ok(self.handle.get_size().map_err(js)? as u64)
    }

    fn at(id: PageId) -> FileSystemReadWriteOptions {
        let opts = FileSystemReadWriteOptions::new();
        opts.set_at(id as f64 * PAGE_SIZE as f64);
        opts
    }
}

fn js(e: JsValue) -> Error {
    Error::Io(format!("OPFS: {e:?}"))
}

impl Storage for OpfsStorage {
    fn num_pages(&self) -> Result<u32> {
        Ok((self.size()? / PAGE_SIZE as u64) as u32)
    }

    fn read_page(&mut self, id: PageId, buf: &mut [u8; PAGE_SIZE]) -> Result<()> {
        if id >= self.num_pages()? {
            return Err(Error::PageNotFound(id));
        }
        let n = self
            .handle
            .read_with_u8_array_and_options(&mut buf[..], &Self::at(id))
            .map_err(js)?;
        if n as usize != PAGE_SIZE {
            return Err(Error::Io(format!("short read on page {id}: {n} bytes")));
        }
        Ok(())
    }

    fn write_page(&mut self, id: PageId, buf: &[u8; PAGE_SIZE]) -> Result<()> {
        check_write_bounds(id, self.num_pages()?)?;
        let n = self
            .handle
            .write_with_u8_array_and_options(&buf[..], &Self::at(id))
            .map_err(js)?;
        if n as usize != PAGE_SIZE {
            return Err(Error::Io(format!("short write on page {id}: {n} bytes")));
        }
        Ok(())
    }

    fn sync(&mut self) -> Result<()> {
        self.handle.flush().map_err(js)
    }

    fn truncate(&mut self) -> Result<()> {
        self.handle.truncate_with_u32(0).map_err(js)?;
        self.handle.flush().map_err(js)
    }

    fn kind(&self) -> &'static str {
        "opfs"
    }
}
