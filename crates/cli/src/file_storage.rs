//! Pages stored in a single file: page `n` lives at byte `n * 8192`.

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

use glassdb_engine::error::{Error, Result};
use glassdb_engine::page::{PageId, PAGE_SIZE};
use glassdb_engine::storage::{check_write_bounds, Storage};

pub struct FileStorage {
    file: File,
}

impl FileStorage {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)
            .map_err(io)?;
        let len = file.metadata().map_err(io)?.len();
        if !len.is_multiple_of(PAGE_SIZE as u64) {
            return Err(Error::Io(format!(
                "file size {len} is not a multiple of the {PAGE_SIZE}-byte page size"
            )));
        }
        Ok(FileStorage { file })
    }
}

fn io(e: std::io::Error) -> Error {
    Error::Io(e.to_string())
}

impl Storage for FileStorage {
    fn num_pages(&self) -> Result<u32> {
        Ok((self.file.metadata().map_err(io)?.len() / PAGE_SIZE as u64) as u32)
    }

    fn read_page(&mut self, id: PageId, buf: &mut [u8; PAGE_SIZE]) -> Result<()> {
        if id >= self.num_pages()? {
            return Err(Error::PageNotFound(id));
        }
        self.file
            .seek(SeekFrom::Start(id as u64 * PAGE_SIZE as u64))
            .map_err(io)?;
        self.file.read_exact(buf).map_err(io)
    }

    fn write_page(&mut self, id: PageId, buf: &[u8; PAGE_SIZE]) -> Result<()> {
        check_write_bounds(id, self.num_pages()?)?;
        self.file
            .seek(SeekFrom::Start(id as u64 * PAGE_SIZE as u64))
            .map_err(io)?;
        self.file.write_all(buf).map_err(io)
    }

    fn sync(&mut self) -> Result<()> {
        self.file.sync_all().map_err(io)
    }

    fn truncate(&mut self) -> Result<()> {
        self.file.set_len(0).map_err(io)
    }

    fn kind(&self) -> &'static str {
        "file"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use glassdb_engine::Database;

    #[test]
    fn data_survives_reopening_the_file() {
        let path = std::env::temp_dir().join(format!("glassdb-test-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        {
            let mut db = Database::new(FileStorage::open(&path).unwrap());
            assert!(db.execute("fill 600").ok);
            assert!(db.execute("delete 0 1").ok);
            // Changes live in the buffer pool until flushed.
            db.flush_quietly().unwrap();
        }
        {
            let mut db = Database::new(FileStorage::open(&path).unwrap());
            let snap = db.snapshot().unwrap();
            assert!(snap.pages.len() >= 2);
            assert_eq!(
                snap.pages.iter().map(|p| p.live_tuples as u32).sum::<u32>(),
                599
            );
            assert!(snap.pages.iter().all(|p| p.checksum_ok));
            assert!(db.execute("get 0 0").ok);
            assert!(!db.execute("get 0 1").ok);
        }
        std::fs::remove_file(&path).unwrap();
    }
}
