// What Glim says about each part of GlassDB: what it is, what it does, and why
// it's built that way. Kept in one place so the explanations stay consistent
// with the engine (crates/engine/src/page.rs, trace.rs).

import { hex32, type EngineEvent, type MicroOp } from "../engine/types";
import type { Level } from "../nav";

export interface Say {
  title: string;
  what?: string;
  does?: string;
  why?: string;
  /** A live value, e.g. "value: 7632". */
  detail?: string;
}

export type TopicId =
  | "db"
  | "engine"
  | "disk"
  | "page"
  | "header"
  | "slot_array"
  | "free_space"
  | "row"
  | "garbage"
  | "slot_offset"
  | "slot_len"
  | "row_bytes"
  | "byte"
  | "little_endian"
  | "ascii"
  | "bit"
  | "field_page_id"
  | "field_lsn"
  | "field_checksum"
  | "field_lower"
  | "field_upper"
  | "field_flags"
  | "field_version"
  | "cpu"
  | "registers"
  | "alu"
  | "memory";

export const TOPICS: Record<TopicId, Say> = {
  db: {
    title: "The database",
    what: "The whole system, seen from the outside: a box you send text commands to.",
    does: "Takes commands like insert, get and delete, and answers them.",
    why: "Programs shouldn't care how data is laid out. They talk to one interface, and the engine hides the rest.",
  },
  engine: {
    title: "The engine",
    what: "Real Rust code, compiled to WebAssembly, running in a background thread (a Web Worker) of your browser.",
    does: "Parses each command, finds the right page, changes its bytes, checks checksums, and reports every step as an event.",
    why: "The background thread keeps the 3D view smooth while it works. WebAssembly lets the exact same code also run natively.",
  },
  disk: {
    title: "The disk file",
    what: "One file holding every page back to back. Page n starts at byte n × 8192. Here it lives in your browser's private storage (OPFS).",
    does: "Keeps pages safe between visits.",
    why: "Fixed-size pages make finding data trivial: no searching, just one multiplication to get the position.",
  },
  page: {
    title: "A page",
    what: "An 8 KB block: the unit the engine reads and writes.",
    does: "Holds a header, a slot array growing down, and rows growing up.",
    why: "Storage moves data in blocks. Reading 8 KB costs about the same as reading 8 bytes, so databases work a page at a time. PostgreSQL uses 8 KB pages too.",
  },
  header: {
    title: "Page header",
    what: "The first 24 bytes of every page.",
    does: "Stores the page number, a checksum, and two pointers: lower (end of the slots) and upper (start of the rows).",
    why: "Each page must make sense on its own. The header lets the engine understand a page without reading anything else.",
  },
  slot_array: {
    title: "Slot array",
    what: "A list of 4-byte entries right after the header, one per row, growing downward.",
    does: "Each entry says where its row starts (offset) and how long it is (len).",
    why: "Rows have different lengths, but slot entries are all 4 bytes, so slot n is always at byte 24 + 4n. Rows can then move inside the page without their address changing.",
  },
  free_space: {
    title: "Free space",
    what: "The gap between the slot array (lower) and the rows (upper).",
    does: "Both sides grow into it. The page is full when they meet.",
    why: "Growing from opposite ends means no space has to be reserved up front for either side.",
  },
  row: {
    title: "A row",
    what: "The bytes of one thing you inserted.",
    does: "Click it to see its slot entry and its bytes.",
    why: "Its address (page, slot) never changes, even when compaction moves the bytes.",
  },
  garbage: {
    title: "Garbage",
    what: "Bytes of a deleted row, still physically on the page.",
    does: "Nothing: no slot points to them any more.",
    why: "Deleting only zeroes a 4-byte slot entry, which is cheap. Reclaiming the space means moving other rows, so it's done later and in bulk by compact (PostgreSQL's VACUUM does the same).",
  },
  slot_offset: {
    title: "offset",
    what: "A 2-byte number: where the row's bytes start inside the page.",
    does: "Points from the slot array to the row.",
    why: "2 bytes hold 0–65,535, enough for any position in an 8,192-byte page.",
  },
  slot_len: {
    title: "len",
    what: "A 2-byte number: the row's length in bytes.",
    does: "Tells the engine how many bytes to read. 0 means the row was deleted.",
    why: "Empty rows aren't allowed, so 0 is free to mean \"deleted\" and no extra flag is needed.",
  },
  row_bytes: {
    title: "Row bytes",
    what: "The raw bytes of the row.",
    does: "In phase 1 a row is plain text: one byte per character.",
    why: "Typed columns (numbers, true/false) arrive in phase 3, but underneath they're still just bytes like these.",
  },
  byte: {
    title: "A byte",
    what: "8 bits: a number from 0 to 255, shown in hexadecimal (00–FF).",
    does: "Everything the database stores is a sequence of bytes.",
    why: "Hex shows every byte as exactly two digits, so you can see where one byte ends and the next begins.",
  },
  little_endian: {
    title: "Little-endian",
    what: "A number bigger than 255 split over several bytes, lowest byte first.",
    does: "7632 (0x1DD0) is stored as D0 then 1D. To read it back: 0x1D × 256 + 0xD0.",
    why: "x86 and ARM processors keep numbers low byte first in memory, so the engine can copy them without rearranging. PostgreSQL does the same on those machines.",
  },
  ascii: {
    title: "A character",
    what: "One text character stored as one byte (its ASCII code).",
    does: "'h' is 0x68 = 104, a space is 0x20 = 32.",
    why: "The engine stores text as raw bytes, so multi-byte UTF-8 characters work too. They just take more than one cube.",
  },
  bit: {
    title: "A bit",
    what: "The smallest unit: 0 or 1.",
    does: "Each position is worth a power of two (128, 64 … 1). The byte's value is the sum of the positions that are 1.",
    why: "Hardware can store two states reliably and fast. Everything above is built from them.",
  },
  field_page_id: {
    title: "header.page_id",
    what: "Which page this is (4 bytes).",
    does: "Checked on every read.",
    why: "If a page were ever written to the wrong spot in the file, this catches it.",
  },
  field_lsn: {
    title: "header.lsn",
    what: "Log sequence number (8 bytes). Always 0 for now.",
    does: "From phase 9 it records the last write-ahead-log entry applied to this page.",
    why: "After a crash, recovery uses it to know which logged changes already reached the page.",
  },
  field_checksum: {
    title: "header.checksum",
    what: "A CRC32 fingerprint of the whole page (4 bytes).",
    does: "Recomputed on every write, verified on every read.",
    why: "Disks and bugs can silently flip bits. A checksum turns silent corruption into a loud error (try corrupt, then verify).",
  },
  field_lower: {
    title: "header.lower",
    what: "Where the slot array ends (2 bytes).",
    does: "Grows by 4 each time a new slot is added.",
    why: "The number of slots is (lower − 24) ÷ 4, so no separate counter is needed.",
  },
  field_upper: {
    title: "header.upper",
    what: "Where the row data starts (2 bytes).",
    does: "A new row goes at upper − len, then upper moves down to it.",
    why: "With lower, it bounds the free space: free = upper − lower.",
  },
  field_flags: {
    title: "header.flags",
    what: "2 bytes reserved for later phases.",
    why: "Reserving room now means the page format doesn't have to change later.",
  },
  field_version: {
    title: "header.version",
    what: "The page format version (2 bytes).",
    why: "If the layout ever changes, the engine can tell old pages from new ones instead of misreading them.",
  },
  cpu: {
    title: "The CPU view",
    what: "The engine's primitive steps for one command, recorded as it ran.",
    does: "Shows registers, arithmetic, and bytes moving in and out of memory. Use ← → to step.",
    why: "Every database operation boils down to loads, arithmetic and stores. Seeing them shows there's no magic.",
  },
  registers: {
    title: "Registers",
    what: "The named values the code is working with right now, like a CPU's registers or a function's local variables.",
    does: "Light up when a step changes them.",
    why: "Arithmetic happens on values held in registers, not directly on memory.",
  },
  alu: {
    title: "ALU",
    what: "The arithmetic logic unit: +, −, ×, XOR, shifts and comparisons.",
    does: "Computes things like free = upper − lower, and answers yes/no questions like \"does the row fit?\".",
    why: "Every decision the engine makes is a comparison done here.",
  },
  memory: {
    title: "Page memory",
    what: "The page's bytes in memory, by address.",
    does: "Orange cells are being written, blue cells are being read.",
    why: "Changes happen in memory first; then the whole page is written to the file in one go.",
  },
};

export const LEVEL_TOPIC: Record<Level, TopicId> = {
  db: "db",
  disk: "disk",
  page: "page",
  row: "row",
  bytes: "byte",
  bit: "bit",
  cpu: "cpu",
};

export const HEADER_FIELD_TOPIC: Record<string, TopicId> = {
  "header.page_id": "field_page_id",
  "header.lsn": "field_lsn",
  "header.checksum": "field_checksum",
  "header.lower": "field_lower",
  "header.upper": "field_upper",
  "header.flags": "field_flags",
  "header.version": "field_version",
};

/** What Glim says while an engine event is being shown. */
export function sayEvent(e: EngineEvent): Say | null {
  switch (e.type) {
    case "PageRead":
      return {
        title: `Reading page ${e.page_id}`,
        does: `I load all 8 KB of page ${e.page_id} from the file, then recompute its checksum: ${e.checksum_ok ? "it matches, the page is intact" : "it does NOT match"}.`,
        why: "There's no memory cache yet, so every command goes to storage. Phase 2 (the buffer pool) fixes that.",
      };
    case "PageWritten":
      return {
        title: `Writing page ${e.page_id}`,
        does: `I recompute the checksum (${hex32(e.checksum)}) and write the whole 8 KB page back.`,
        why: "Writing whole pages keeps the checksum and the data in step. Storage writes blocks anyway.",
      };
    case "PageAllocated":
      return {
        title: `New page ${e.page_id}`,
        does: "I add an empty page at the end of the file: header only, all free space.",
        why: "The last page had no room, and pages never grow. The file grows by one page instead.",
      };
    case "PageFull":
      return {
        title: `Page ${e.page_id} is full`,
        does: `The row needs ${e.needed} bytes but only ${e.free} are free.`,
        why: "A row must fit inside one page, so I move on to a new page.",
      };
    case "SlotAllocated":
      return {
        title: `Slot ${e.slot}`,
        does: e.reused ? `I reuse dead slot ${e.slot} instead of growing the slot array.` : `I add slot ${e.slot} at the end of the slot array (4 more bytes).`,
        why: "The slot number becomes the row's permanent address: (page, slot).",
      };
    case "TupleWritten":
      return {
        title: "Copying the row",
        does: `I copy ${e.len} bytes ("${e.preview}") to offset ${e.offset}, just below the previous rows.`,
        why: "Rows are packed from the end of the page so they share one free gap with the slot array.",
      };
    case "HeaderUpdated":
      return {
        title: "Updating the header",
        does: `lower = ${e.lower}, upper = ${e.upper}, so ${e.free_space} bytes are free.`,
        why: "The next insert reads these two numbers to know where free space is.",
      };
    case "TupleDeleted":
      return {
        title: `Deleting slot ${e.slot}`,
        does: `I zero the slot entry. Its ${e.len} bytes stay on the page as garbage.`,
        why: "Zeroing 4 bytes is cheap. Space is reclaimed later by compact.",
      };
    case "TupleMoved":
      return {
        title: `Moving row ${e.slot}`,
        does: `I slide its ${e.len} bytes from ${e.from} to ${e.to} and update its offset.`,
        why: "Packing live rows together turns scattered garbage back into one free gap.",
      };
    case "PageCompacted":
      return {
        title: `Page ${e.page_id} compacted`,
        does: `${e.reclaimed} bytes of garbage are free space again.`,
        why: "Slot numbers didn't change, so every row address is still valid.",
      };
    case "ChecksumFailed":
      return {
        title: "Corruption detected!",
        does: `The stored checksum ${hex32(e.stored)} doesn't match the one I computed, ${hex32(e.computed)}. I refuse to use this page.`,
        why: "Using a damaged page could return wrong data. Failing loudly is safer.",
      };
    case "PageCorrupted":
      return {
        title: "Sabotage",
        does: `Bits in byte ${e.byte_offset} were flipped directly in the file, behind my back, without updating the checksum.`,
        why: "This simulates a failing disk. Now verify the page and watch me catch it.",
      };
    case "StorageReset":
      return { title: "Reset", does: "Every page is gone. The file is empty." };
    default:
      return null;
  }
}

/** What Glim says about one CPU step. */
export function sayOp(op: MicroOp): Say {
  switch (op.kind) {
    case "set":
      return { title: "Set a register", does: `${op.reg} = ${op.value}: ${op.what}.`, why: "Values the code needs are kept in registers." };
    case "load":
      return {
        title: "Load",
        does: `Read ${op.bytes.length} bytes at address ${op.addr} (${op.what}) and combine them, low byte first, into ${op.reg} = ${op.value}.`,
        why: "The CPU can only do arithmetic on values in registers, so numbers are loaded from memory first.",
      };
    case "alu":
      return { title: "Compute", does: `${op.dst} = ${op.result}: ${op.why}.`, why: "The ALU does all the arithmetic and logic." };
    case "branch":
      return {
        title: "Decide",
        does: `Is ${op.test}? ${op.taken ? "Yes" : "No"}: ${op.why}.`,
        why: "Every decision is a comparison. The answer picks which code runs next.",
      };
    case "store":
      return {
        title: "Store",
        does: `Write ${op.value} into ${op.what} at address ${op.addr}, as ${op.bytes.length} bytes, lowest first.`,
        why: "Numbers bigger than 255 don't fit in one byte, so they're split (little-endian).",
      };
    case "copy":
      return { title: "Copy", does: `Copy ${op.len} bytes (${op.what}) into memory at address ${op.dst}.`, why: "Text needs no conversion: its bytes go in as they are." };
    case "read_bytes":
      return { title: "Read", does: `Read ${op.len} bytes (${op.what}) starting at address ${op.src}.`, why: "The slot entry told us exactly where to look, so no searching." };
    case "crc_step":
      return {
        title: `Checksum round ${op.index}`,
        does: "Mix one byte into the CRC: XOR it in, look up a precomputed table entry, shift, XOR again.",
        why: "The table makes CRC32 fast: one lookup per byte instead of 8 bit-by-bit steps.",
      };
    case "repeat":
      return { title: "…and repeat", does: `The same round runs ${op.count.toLocaleString()} more times, once per remaining byte.`, why: "A checksum has to cover every byte, or damage could hide in the bytes it skipped." };
  }
}
