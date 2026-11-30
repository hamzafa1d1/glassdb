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
  | { type: "Cpu"; page_id: number; op: MicroOp }
  | { type: "BufferHit"; page_id: number; frame: number }
  | { type: "BufferMiss"; page_id: number }
  | { type: "PageLoaded"; page_id: number; frame: number }
  | { type: "FramePinned"; page_id: number; frame: number; pins: number }
  | { type: "FrameUnpinned"; page_id: number; frame: number; pins: number }
  | { type: "FrameDirtied"; page_id: number; frame: number }
  | { type: "ClockCheck"; frame: number; page_id: number | null; outcome: "pinned" | "second_chance" | "victim"; hand: number }
  | { type: "PageEvicted"; page_id: number; frame: number; dirty: boolean }
  | { type: "FrameFlushed"; page_id: number; frame: number }
  | { type: "PoolResized"; frames: number }
);

export interface FrameView {
  frame: number;
  page_id: number | null;
  pins: number;
  dirty: boolean;
  ref_bit: boolean;
}

export interface PoolStats {
  hits: number;
  misses: number;
  evictions: number;
  writes: number;
  writes_deferred: number;
}

export interface PoolView {
  frames: FrameView[];
  hand: number;
  stats: PoolStats;
}

/** One primitive step recorded by the engine (crates/engine/src/trace.rs). */
export type MicroOp =
  | { kind: "load"; reg: string; what: string; addr: number; bytes: number[]; value: number }
  | { kind: "set"; reg: string; what: string; value: number }
  | { kind: "alu"; op: "add" | "sub" | "mul" | "xor" | "and" | "shr" | "not"; a: number; b: number; result: number; dst: string; why: string }
  | { kind: "branch"; test: string; a: number; b: number; taken: boolean; why: string }
  | { kind: "store"; what: string; addr: number; value: number; bytes: number[] }
  | { kind: "copy"; what: string; dst: number; len: number; bytes: number[] }
  | { kind: "read_bytes"; what: string; src: number; len: number; bytes: number[] }
  | { kind: "crc_step"; index: number; byte: number; crc_in: number; table_index: number; table_value: number; crc_out: number }
  | { kind: "repeat"; what: string; count: number };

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
  frame: number | null;
  dirty: boolean;
}

export interface DbSnapshot {
  storage: string;
  page_size: number;
  pages: PageSummary[];
  pool: PoolView;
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
    case "Cpu":
      return describeOp(e.op);
    case "BufferHit":
      return `page ${e.page_id} found in frame ${e.frame}: no disk read`;
    case "BufferMiss":
      return `page ${e.page_id} is not in the pool: read it from disk`;
    case "PageLoaded":
      return `page ${e.page_id} loaded into frame ${e.frame}`;
    case "FramePinned":
      return `pin page ${e.page_id} (frame ${e.frame}, pins ${e.pins})`;
    case "FrameUnpinned":
      return `unpin page ${e.page_id} (frame ${e.frame}, pins ${e.pins})`;
    case "FrameDirtied":
      return `page ${e.page_id} is dirty: changed in memory, not on disk yet`;
    case "ClockCheck":
      return e.outcome === "pinned"
        ? `clock: frame ${e.frame} is pinned, skip`
        : e.outcome === "second_chance"
          ? `clock: frame ${e.frame} was used recently, clear its bit (second chance)`
          : `clock: frame ${e.frame} is the victim`;
    case "PageEvicted":
      return `evict page ${e.page_id} from frame ${e.frame}${e.dirty ? " (dirty: written to disk first)" : " (clean: just dropped)"}`;
    case "FrameFlushed":
      return `flushed page ${e.page_id} (frame ${e.frame}) to disk`;
    case "PoolResized":
      return `buffer pool rebuilt with ${e.frames} frames`;
  }
}

export const hex8 = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
export const hexBytes = (b: number[]) => b.map(hex8).join(" ");
const big = (n: number) => (n > 0xffff ? `0x${hex32(n).toUpperCase()}` : String(n));
const ALU_SYM = { add: "+", sub: "−", mul: "×", xor: "XOR", and: "AND", shr: ">>", not: "NOT" } as const;

/** Plain-language description of one CPU-level step. */
export function describeOp(op: MicroOp): string {
  switch (op.kind) {
    case "set":
      return `${op.reg} ← ${big(op.value)}  (${op.what})`;
    case "load":
      return `load ${op.what} from address ${op.addr}: bytes [${hexBytes(op.bytes)}] → ${op.reg} = ${big(op.value)}`;
    case "alu":
      return op.op === "not"
        ? `${op.dst} = NOT ${big(op.a)} = ${big(op.result)}  (${op.why})`
        : `${op.dst} = ${big(op.a)} ${ALU_SYM[op.op]} ${big(op.b)} = ${big(op.result)}  (${op.why})`;
    case "branch":
      return `test ${op.test}: ${big(op.a)} vs ${big(op.b)} → ${op.taken ? "yes" : "no"}, ${op.why}`;
    case "store":
      return `store ${big(op.value)} into ${op.what} at address ${op.addr} as bytes [${hexBytes(op.bytes)}] (low byte first)`;
    case "copy":
      return `copy ${op.len} bytes of ${op.what} into memory at address ${op.dst}`;
    case "read_bytes":
      return `read ${op.len} bytes (${op.what}) from address ${op.src}`;
    case "crc_step":
      return `CRC round ${op.index}: byte 0x${hex8(op.byte)} → index (crc XOR byte) AND 0xFF = ${op.table_index} → crc = TABLE[${op.table_index}] XOR (crc >> 8) = 0x${hex32(op.crc_out).toUpperCase()}`;
    case "repeat":
      return `… the same round repeats ${op.count.toLocaleString()} more times (${op.what})`;
  }
}

export function pageOf(e: EngineEvent): number | null {
  return "page_id" in e ? e.page_id : null;
}

export function slotOf(e: EngineEvent): number | null {
  return "slot" in e ? e.slot : null;
}
