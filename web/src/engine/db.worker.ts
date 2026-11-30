/// <reference lib="webworker" />
// Runs the Rust engine (compiled to WebAssembly) off the main thread.
// Storage: the Origin Private File System when available, memory otherwise.

import init, { GlassDb } from "../wasm/glassdb_wasm.js";
import type { WorkerRequest, WorkerReply } from "./protocol";

const FILE_NAME = "glassdb.pages";

let db: GlassDb | null = null;
let handle: FileSystemSyncAccessHandle | null = null;
let note = "";

async function open(persist: boolean): Promise<{ storage: string; note: string }> {
  await init();
  if (handle) {
    handle.close();
    handle = null;
  }
  db?.free();
  db = null;
  note = "";

  if (persist && "storage" in navigator && "getDirectory" in navigator.storage) {
    try {
      const dir = await navigator.storage.getDirectory();
      const file = await dir.getFileHandle(FILE_NAME, { create: true });
      handle = await file.createSyncAccessHandle();
      db = GlassDb.withOpfs(handle);
    } catch (err) {
      // Most common cause: the database is already open in another tab
      // (only one sync handle per file is allowed).
      handle?.close();
      handle = null;
      note = `OPFS unavailable (${String(err)}); using memory instead.`;
    }
  } else if (persist) {
    note = "This browser has no OPFS; using memory instead.";
  }
  db ??= GlassDb.inMemory();
  return { storage: db.storageKind, note };
}

function need(): GlassDb {
  if (!db) throw new Error("database not opened");
  return db;
}

// Handle one message at a time, in order: `open` is async, and two overlapping
// opens would fight over the OPFS file lock.
let chain: Promise<void> = Promise.resolve();
self.onmessage = (msg: MessageEvent<WorkerRequest>) => {
  chain = chain.then(() => handleRequest(msg.data));
};

async function handleRequest(req: WorkerRequest) {
  let reply: WorkerReply;
  try {
    let data: unknown;
    switch (req.kind) {
      case "open":
        data = await open(req.persist);
        break;
      case "execute":
        data = JSON.parse(need().execute(req.command));
        break;
      case "snapshot":
        data = JSON.parse(need().snapshot());
        break;
      case "inspect":
        data = JSON.parse(need().inspect(req.pageId));
        break;
      case "flush":
        need().flush();
        data = null;
        break;
    }
    reply = { id: req.id, ok: true, data };
  } catch (err) {
    reply = { id: req.id, ok: false, error: String(err) };
  }
  (self as DedicatedWorkerGlobalScope).postMessage(reply);
}
