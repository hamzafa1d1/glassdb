//! JavaScript bindings for GlassDB.
//!
//! Every method returns JSON text. The front end runs this inside a Web Worker
//! so long commands never freeze the 3D scene.
//!
//! ```js
//! import init, { GlassDb } from "./pkg/glassdb_wasm.js";
//! await init();
//! const db = GlassDb.inMemory();
//! const response = JSON.parse(db.execute("insert hello"));
//! ```

mod opfs;

use glassdb_engine::{Database, MemStorage, Storage};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct GlassDb {
    db: Database<Box<dyn Storage>>,
    kind: &'static str,
}

#[wasm_bindgen]
impl GlassDb {
    /// A database that lives only in memory (lost on reload).
    #[wasm_bindgen(js_name = inMemory)]
    pub fn in_memory() -> GlassDb {
        console_error_panic_hook::set_once();
        GlassDb {
            db: Database::new(Box::new(MemStorage::new())),
            kind: "memory",
        }
    }

    /// A database persisted in the browser's Origin Private File System.
    /// `handle` comes from `fileHandle.createSyncAccessHandle()` in a worker.
    #[wasm_bindgen(js_name = withOpfs)]
    pub fn with_opfs(handle: web_sys::FileSystemSyncAccessHandle) -> Result<GlassDb, JsError> {
        console_error_panic_hook::set_once();
        let storage = opfs::OpfsStorage::new(handle).map_err(|e| JsError::new(&e.to_string()))?;
        Ok(GlassDb {
            db: Database::new(Box::new(storage)),
            kind: "opfs",
        })
    }

    /// Runs a command. Returns a JSON `Response` with the output and every event.
    pub fn execute(&mut self, command: &str) -> String {
        let mut resp = self.db.execute(command);
        if let Err(e) = self.db.sync() {
            resp.ok = false;
            resp.error = Some(format!("sync failed: {e}"));
        }
        serde_json::to_string(&resp).expect("responses always serialize")
    }

    /// JSON `DbSnapshot`: every page, read straight from storage. Emits no events.
    pub fn snapshot(&mut self) -> Result<String, JsError> {
        let snap = self
            .db
            .snapshot()
            .map_err(|e| JsError::new(&e.to_string()))?;
        Ok(serde_json::to_string(&snap).expect("snapshots always serialize"))
    }

    /// JSON `PageDetail` for one page, including its raw bytes. Emits no events.
    pub fn inspect(&mut self, page_id: u32) -> Result<String, JsError> {
        let detail = self
            .db
            .inspect(page_id)
            .map_err(|e| JsError::new(&e.to_string()))?;
        Ok(serde_json::to_string(&detail).expect("details always serialize"))
    }

    /// Writes every dirty buffer-pool page to storage, without recording a command.
    /// Called when the browser tab is hidden or closed.
    pub fn flush(&mut self) -> Result<(), JsError> {
        self.db
            .flush_quietly()
            .map_err(|e| JsError::new(&e.to_string()))
    }

    #[wasm_bindgen(getter, js_name = storageKind)]
    pub fn storage_kind(&self) -> String {
        self.kind.to_string()
    }

    pub fn help() -> String {
        glassdb_engine::HELP.to_string()
    }
}
