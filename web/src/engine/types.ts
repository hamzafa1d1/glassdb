// TypeScript mirrors of the JSON the Rust engine produces.
// Keep in sync with crates/engine/src/{events,db,snapshot}.rs.

export const PAGE_SIZE = 8192;
export const HEADER_SIZE = 24;
export const SLOT_SIZE = 4;

export type EngineEvent = { seq: number } & (
  | { type: "CommandStarted"; command: string }
  | { type: "CommandFinished"; ok: boolean }
  | { type: "PageAllocated"; page_id: number }
  | { type: "PageRead"; page_id: number; checksum: number; checksum_ok: boolean }
  | { type: "PageWritten"; page_id: number; checksum: number }
  | { type: "StorageSynced" }
  | { type: "StorageReset" }
  | { type: "SlotAllocated"; page_id: number; slot: number; reused: boolean }
  | { type: "TupleWritten"; page_id: number; slot: number; offset: number; len: number; preview: string }
  | { type: "HeaderUpdated"; page_id: number; lower: number; upper: number; free_space: number }
  | { type: "TupleDeleted"; page_id: number; slot: number; offset: number; len: number }
  | { type: "TupleMoved"; page_id: number; slot: number; from: number; to: number; len: number }
  | { type: "PageCompacted"; page_id: number; reclaimed: number }
  | { type: "PageFull"; page_id: number; needed: number; free: number }
  | { type: "ChecksumFailed"; page_id: number; stored: number; computed: number }
  | { type: "PageCorrupted"; page_id: number; byte_offset: number }
);

export type EventType = EngineEvent["type"];

export type Output =
  | { kind: "None" }
  | { kind: "Message"; text: string }
  | { kind: "Inserted"; page_id: number; slot: number; offset: number; len: number }
  | { kind: "Tuple"; page_id: number; slot: number; text: string; len: number }
  | { kind: "Deleted"; page_id: number; slot: number; garbage_bytes: number }
  | { kind: "Compacted"; page_id: number; moved: number; reclaimed: number }
  | { kind: "Verified"; page_id: number; checksum: number };

export interface Response {
  command: string;
  ok: boolean;
  output: Output;
  error: string | null;
  events: EngineEvent[];
}

export interface Region {
  offset: number;
  len: number;
}

export interface SlotView {
  slot: number;
  offset: number;
  len: number;
  live: boolean;
  preview: string;
}

export interface PageSummary {
  page_id: number;
  valid: boolean;
  checksum_ok: boolean;
  lower: number;
  upper: number;
  free_space: number;
  slot_count: number;
  live_tuples: number;
  slots: SlotView[];
  dead_regions: Region[];
  error: string | null;
}

export interface PageDetail extends PageSummary {
  lsn: number;
  flags: number;
  version: number;
  stored_checksum: number;
  computed_checksum: number;
  header_size: number;
  slot_size: number;
  bytes: number[];
}

export interface DbSnapshot {
  storage: string;
  page_size: number;
  pages: PageSummary[];
}

/** One-line text for a command result, like the native CLI prints. */
export function describeOutput(out: Output): string {
  switch (out.kind) {
    case "None":
      return "ok";
    case "Message":
      return out.text;
    case "Inserted":
      return `inserted at (${out.page_id},${out.slot}): ${out.len} bytes at offset ${out.offset}`;
    case "Tuple":
      return `(${out.page_id},${out.slot}) ${out.len} bytes: ${out.text}`;
    case "Deleted":
      return `deleted (${out.page_id},${out.slot}); ${out.garbage_bytes} bytes are garbage until \`compact ${out.page_id}\``;
    case "Compacted":
      return `page ${out.page_id}: moved ${out.moved} tuple(s), reclaimed ${out.reclaimed} bytes`;
    case "Verified":
      return `page ${out.page_id} OK (checksum ${hex32(out.checksum)})`;
  }
}

export const hex32 = (n: number) => (n >>> 0).toString(16).padStart(8, "0");

/** Plain-language description of an event, shown in the timeline and the 3D labels. */
export function describeEvent(e: EngineEvent): string {
  switch (e.type) {
    case "CommandStarted":
      return `▶ ${e.command}`;
    case "CommandFinished":
      return e.ok ? "✓ done" : "✗ failed";
    case "PageAllocated":
      return `new empty page ${e.page_id}`;
    case "PageRead":
      return `read page ${e.page_id} (8 KB) · checksum ${e.checksum_ok ? "ok" : "BAD"}`;
    case "PageWritten":
      return `write page ${e.page_id} (8 KB) · checksum ${hex32(e.checksum)}`;
    case "StorageSynced":
      return "sync to durable storage";
    case "StorageReset":
      return "all pages deleted";
    case "SlotAllocated":
      return `${e.reused ? "reuse dead" : "new"} slot ${e.slot} on page ${e.page_id}`;
    case "TupleWritten":
      return `write ${e.len} B "${e.preview}" at offset ${e.offset}`;
    case "HeaderUpdated":
      return `header: lower=${e.lower} upper=${e.upper} → ${e.free_space} B free`;
    case "TupleDeleted":
      return `slot ${e.slot} marked dead; ${e.len} B left behind as garbage`;
    case "TupleMoved":
      return `slot ${e.slot}: move ${e.len} B from ${e.from} to ${e.to}`;
    case "PageCompacted":
      return `page ${e.page_id} compacted, ${e.reclaimed} B reclaimed`;
    case "PageFull":
      return `page ${e.page_id} full: need ${e.needed} B, have ${e.free} B`;
    case "ChecksumFailed":
      return `CHECKSUM FAILED on page ${e.page_id}: stored ${hex32(e.stored)} ≠ ${hex32(e.computed)}`;
    case "PageCorrupted":
      return `bits flipped in byte ${e.byte_offset} of page ${e.page_id}`;
  }
}

export function pageOf(e: EngineEvent): number | null {
  return "page_id" in e ? e.page_id : null;
}

export function slotOf(e: EngineEvent): number | null {
  return "slot" in e ? e.slot : null;
}
