// What the slow-motion view knows at step k of a trace: every value computed so
// far (len, upper, lower, free, needed, offset, slot address…), what the header
// holds after each store, and what the current step is doing. All of it comes
// from the engine's recorded micro-ops.

import { eventAnchor } from "../guide/anchors";
import type { MicroOp } from "../engine/types";
import type { Trace, TraceStep } from "../store";

export interface CalcState {
  step: TraceStep | null;
  pageId: number | null;
  /** Register-like values computed so far. */
  v: Record<string, number>;
  /** Header values as stored in page memory so far. */
  hdrLower?: number;
  hdrUpper?: number;
  /** The row bytes copied into the page, if that happened yet. */
  copy?: { dst: number; len: number; bytes: number[] };
  /** Slot entry address being worked on. */
  addr?: number;
  /** A checksum is being computed at this step. */
  crc: "none" | "start" | "sweep" | "done";
  /** Did the latest "does it fit / is it live / stored == computed" test pass? */
  verdict?: { test: string; ok: boolean };
}

export function calcState(trace: Trace | null, k: number): CalcState {
  const out: CalcState = { step: null, pageId: null, v: {}, crc: "none" };
  if (!trace || !trace.steps.length) return out;
  const last = Math.min(k, trace.steps.length - 1);
  out.step = trace.steps[last];
  out.pageId = out.step.pageId;
  for (let i = 0; i <= last; i++) {
    const s = trace.steps[i];
    if (s.kind !== "op") continue;
    const op = s.op;
    switch (op.kind) {
      case "set":
      case "load":
        out.v[op.reg] = op.value;
        break;
      case "alu":
        out.v[op.dst] = op.result;
        if (op.dst === "addr") out.addr = op.result;
        break;
      case "store":
        if (op.what.startsWith("header.upper")) out.hdrUpper = op.value;
        if (op.what.startsWith("header.lower")) out.hdrLower = op.value;
        break;
      case "copy":
        out.copy = { dst: op.dst, len: op.len, bytes: op.bytes };
        break;
      case "branch":
        out.verdict = { test: op.test, ok: op.taken };
        break;
      case "crc_step":
        out.v.crc = op.crc_out;
        break;
    }
  }
  if (out.step.kind === "op") {
    const op = out.step.op;
    if (op.kind === "crc_step" || (op.kind === "set" && op.reg === "crc")) out.crc = "start";
    else if (op.kind === "repeat") out.crc = "sweep";
    else if (op.kind === "alu" && op.dst === "crc") out.crc = "done";
  }
  return out;
}

/** Where Glim should point during a slow-motion step. */
export function movieAnchor(s: TraceStep): string | null {
  if (s.kind === "mark") return eventAnchor(s.event);
  const op: MicroOp = s.op;
  const p = s.pageId;
  switch (op.kind) {
    case "set":
    case "load":
      if (op.reg === "upper") return "calc:upper";
      if (op.reg === "lower") return "calc:lower";
      if (op.reg === "offset" || op.reg === "len") return op.kind === "load" ? "calc:addr" : "calc:card";
      if (op.reg === "slot") return "calc:card";
      if (op.reg === "stored" || op.reg === "crc") return `header:${p}`;
      return "calc:card";
    case "alu":
      if (op.dst === "offset") return "calc:offset";
      if (op.dst === "lower") return "calc:lower";
      if (op.dst === "free") return "calc:free";
      if (op.dst === "addr" || op.dst === "tmp") return "calc:addr";
      if (op.dst === "crc") return "calc:scan";
      return "calc:card";
    case "branch":
      return "calc:card";
    case "store":
      if (op.what.startsWith("header.upper")) return "calc:upper";
      if (op.what.startsWith("header.lower")) return "calc:lower";
      if (op.what.startsWith("header.checksum")) return `header:${p}`;
      return "calc:addr";
    case "copy":
      return "calc:ghost";
    case "read_bytes":
      return "calc:offset";
    case "crc_step":
    case "repeat":
      return "calc:scan";
  }
}

const SYM = { add: "+", sub: "−", mul: "×", xor: "XOR", and: "AND", shr: ">>", not: "NOT" } as const;
const n = (x: number) => (x > 0xffff ? `0x${x.toString(16).toUpperCase()}` : String(x));

/** The step written as an equation, for the math card. */
export function equation(s: TraceStep): string {
  if (s.kind === "mark") return s.text;
  const op = s.op;
  switch (op.kind) {
    case "set":
      return `${op.reg} = ${n(op.value)}`;
    case "load":
      return `${op.reg} = ${op.what.split(" (")[0]} = ${n(op.value)}`;
    case "alu":
      return op.op === "not" ? `${op.dst} = NOT ${n(op.a)} = ${n(op.result)}` : `${op.dst} = ${n(op.a)} ${SYM[op.op]} ${n(op.b)} = ${n(op.result)}`;
    case "branch":
      return `${op.test} ? → ${op.taken ? "YES" : "NO"}`;
    case "store":
      return `${op.what} ← ${n(op.value)}   [${op.bytes.map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ")}]`;
    case "copy":
      return `page[${op.dst} … ${op.dst + op.len - 1}] ← "${String.fromCharCode(...op.bytes.filter((b) => b >= 32 && b < 127))}"`;
    case "read_bytes":
      return `read page[${op.src} … ${op.src + op.len - 1}]`;
    case "crc_step":
      return `crc = TABLE[(crc XOR 0x${op.byte.toString(16).padStart(2, "0")}) AND 0xFF] XOR (crc >> 8) = ${n(op.crc_out)}`;
    case "repeat":
      return `× ${op.count.toLocaleString()} more bytes…`;
  }
}

/** Human names for the values the card lists, in a sensible order. */
export const VALUE_ORDER: [string, string][] = [
  ["len", "row length"],
  ["slot", "slot"],
  ["upper", "upper"],
  ["lower", "lower"],
  ["free", "free"],
  ["needed", "needed"],
  ["offset", "offset"],
  ["addr", "slot entry @"],
  ["stored", "stored crc"],
  ["crc", "computed crc"],
];
