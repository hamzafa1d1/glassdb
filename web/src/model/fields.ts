// What a byte of a page means: which header field, slot entry or row it belongs to.
// Mirrors the layout in crates/engine/src/page.rs.

import { HEADER_SIZE, PAGE_SIZE, SLOT_SIZE, type PageDetail } from "../engine/types";

export interface Field {
  /** e.g. "header.upper", "slot[3].offset", "row (0,3)". */
  name: string;
  start: number;
  /** Size in bytes. Integer fields are 2, 4 or 8 bytes, little-endian. */
  size: number;
  kind: "int" | "text" | "free" | "garbage";
  color: string;
  /** For integers: the value the bytes encode. */
  value?: number;
  help: string;
}

export const HEADER_FIELDS: Omit<Field, "value">[] = [
  { name: "header.page_id", start: 0, size: 4, kind: "int", color: "#6c7cff", help: "which page this is" },
  { name: "header.lsn", start: 4, size: 8, kind: "int", color: "#7f8aa8", help: "log sequence number (used once the WAL exists, phase 9)" },
  { name: "header.checksum", start: 12, size: 4, kind: "int", color: "#e0a63a", help: "CRC32 of the whole page, to detect damage" },
  { name: "header.lower", start: 16, size: 2, kind: "int", color: "#3dc6b8", help: "where the slot array ends (free space starts)" },
  { name: "header.upper", start: 18, size: 2, kind: "int", color: "#4dbf6a", help: "where row data starts (free space ends)" },
  { name: "header.flags", start: 20, size: 2, kind: "int", color: "#7f8aa8", help: "reserved for later phases" },
  { name: "header.version", start: 22, size: 2, kind: "int", color: "#a07cff", help: "page format version" },
];

/** Reads a little-endian unsigned integer. Uses multiplication, so 8-byte values stay exact up to 2^53. */
export function readLE(bytes: number[], start: number, size: number): number {
  let v = 0;
  for (let i = size - 1; i >= 0; i--) v = v * 256 + (bytes[start + i] ?? 0);
  return v;
}

export function slotEntry(d: PageDetail, slot: number) {
  return d.slots.find((s) => s.slot === slot) ?? null;
}

export function fieldAt(d: PageDetail, addr: number): Field {
  const b = d.bytes;
  if (addr < HEADER_SIZE) {
    const f = HEADER_FIELDS.find((f) => addr >= f.start && addr < f.start + f.size)!;
    return { ...f, value: readLE(b, f.start, f.size) };
  }
  if (addr < d.lower) {
    const slot = Math.floor((addr - HEADER_SIZE) / SLOT_SIZE);
    const base = HEADER_SIZE + slot * SLOT_SIZE;
    const isLen = addr - base >= 2;
    const start = base + (isLen ? 2 : 0);
    return {
      name: `slot[${slot}].${isLen ? "len" : "offset"}`,
      start,
      size: 2,
      kind: "int",
      color: isLen ? "#c77dff" : "#5fa8ff",
      value: readLE(b, start, 2),
      help: isLen ? `length of row (${d.page_id},${slot}) in bytes; 0 means deleted` : `where row (${d.page_id},${slot}) starts`,
    };
  }
  if (addr < d.upper) {
    return { name: "free space", start: d.lower, size: d.upper - d.lower, kind: "free", color: "#1f8f5a", help: "unused bytes between the slot array and the rows" };
  }
  const owner = d.slots.find((s) => s.live && addr >= s.offset && addr < s.offset + s.len);
  if (owner) {
    return {
      name: `row (${d.page_id},${owner.slot})`,
      start: owner.offset,
      size: owner.len,
      kind: "text",
      color: "#4dbf6a",
      help: "row data: here, the characters of the text you inserted",
    };
  }
  return { name: "garbage", start: addr, size: 1, kind: "garbage", color: "#8a3b3b", help: "bytes of a deleted row, left behind until compact" };
}

export const isPrintable = (n: number) => n >= 32 && n < 127;
export const charOf = (n: number) => (isPrintable(n) ? String.fromCharCode(n) : "·");
export const textOf = (bytes: number[]) => bytes.map((n) => (isPrintable(n) ? String.fromCharCode(n) : "·")).join("");
export const inPage = (addr: number) => addr >= 0 && addr < PAGE_SIZE;
