// Derives what the CPU view shows at step `k` of a trace: register values so far,
// the memory cells being touched, and what the ALU is computing.

import { describeOp, hex32, type MicroOp } from "../engine/types";
import type { Trace, TraceStep } from "../store";

export interface Reg {
  name: string;
  value: number;
  changed: boolean;
}

export interface MemTouch {
  addr: number;
  bytes: number[];
  /** "write" for store/copy, "read" for load/read_bytes. */
  dir: "read" | "write";
  /** Register on the other end of the transfer, if any. */
  reg: string | null;
}

export interface CpuState {
  step: TraceStep | null;
  regs: Reg[];
  mem: MemTouch | null;
  alu: { expr: string; result: string; ok?: boolean } | null;
  caption: string;
  pageId: number | null;
}

const fmt = (n: number) => (n > 0xffff ? `0x${hex32(n).toUpperCase()}` : String(n));
const SYM = { add: "+", sub: "−", mul: "×", xor: "⊕", and: "&", shr: ">>", not: "NOT" } as const;

function regWrites(op: MicroOp): [string, number][] {
  switch (op.kind) {
    case "set":
    case "load":
      return [[op.reg, op.value]];
    case "alu":
      return [[op.dst, op.result]];
    case "crc_step":
      return [["crc", op.crc_out]];
    default:
      return [];
  }
}

export function cpuState(trace: Trace | null, k: number): CpuState {
  if (!trace || trace.steps.length === 0)
    return { step: null, regs: [], mem: null, alu: null, caption: "", pageId: null };
  const step = trace.steps[Math.min(k, trace.steps.length - 1)];

  // Registers: replay every write up to and including this step.
  const regs = new Map<string, Reg>();
  trace.steps.slice(0, k + 1).forEach((s, i) => {
    if (s.kind !== "op") return;
    for (const [name, value] of regWrites(s.op)) regs.set(name, { name, value, changed: i === k });
  });
  if (step.kind === "op") for (const r of regs.values()) r.changed = regWrites(step.op).some(([n]) => n === r.name);

  let mem: MemTouch | null = null;
  let alu: CpuState["alu"] = null;
  if (step.kind === "op") {
    const op = step.op;
    switch (op.kind) {
      case "load":
        mem = { addr: op.addr, bytes: op.bytes, dir: "read", reg: op.reg };
        break;
      case "store":
        mem = { addr: op.addr, bytes: op.bytes, dir: "write", reg: null };
        break;
      case "copy":
        mem = { addr: op.dst, bytes: op.bytes, dir: "write", reg: null };
        break;
      case "read_bytes":
        mem = { addr: op.src, bytes: op.bytes, dir: "read", reg: null };
        break;
      case "alu":
        alu = {
          expr: op.op === "not" ? `NOT ${fmt(op.a)}` : `${fmt(op.a)} ${SYM[op.op]} ${fmt(op.b)}`,
          result: `${op.dst} = ${fmt(op.result)}`,
        };
        break;
      case "branch":
        alu = { expr: `${fmt(op.a)} vs ${fmt(op.b)}`, result: op.taken ? "yes" : "no", ok: op.taken };
        break;
      case "crc_step":
        alu = {
          expr: `TABLE[(${fmt(op.crc_in)} ⊕ 0x${op.byte.toString(16).padStart(2, "0")}) & 0xFF] ⊕ (crc >> 8)`,
          result: `crc = ${fmt(op.crc_out)}`,
        };
        break;
    }
  }
  return {
    step,
    regs: [...regs.values()],
    mem,
    alu,
    caption: step.kind === "op" ? describeOp(step.op) : step.text,
    pageId: step.pageId,
  };
}

/** Index of the step that last wrote byte `addr` of `pageId`, or -1. */
export function stepWriting(trace: Trace | null, pageId: number, addr: number): number {
  if (!trace) return -1;
  for (let i = trace.steps.length - 1; i >= 0; i--) {
    const s = trace.steps[i];
    if (s.kind !== "op" || s.pageId !== pageId) continue;
    const op = s.op;
    if (op.kind === "store" && addr >= op.addr && addr < op.addr + op.bytes.length) return i;
    if (op.kind === "copy" && addr >= op.dst && addr < op.dst + op.len) return i;
  }
  return -1;
}
