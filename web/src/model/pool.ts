// The UI's model of the buffer pool, rebuilt one event at a time (like the
// page model in visual.ts) and checked against the engine's snapshot.

import type { DbSnapshot, EngineEvent, PoolStats } from "../engine/types";

export interface VFrame {
  pageId: number | null;
  pins: number;
  dirty: boolean;
  ref: boolean;
}

export interface VPool {
  frames: VFrame[];
  hand: number;
  stats: PoolStats;
  /** Frame the clock hand is looking at right now (for the animation). */
  checking: number | null;
}

const EMPTY: VFrame = { pageId: null, pins: 0, dirty: false, ref: false };
const ZERO: PoolStats = { hits: 0, misses: 0, evictions: 0, writes: 0, writes_deferred: 0 };

export function emptyPool(n = 4): VPool {
  return { frames: Array.from({ length: n }, () => ({ ...EMPTY })), hand: 0, stats: { ...ZERO }, checking: null };
}

export function poolFromSnapshot(snap: DbSnapshot): VPool {
  return {
    frames: snap.pool.frames.map((f) => ({ pageId: f.page_id, pins: f.pins, dirty: f.dirty, ref: f.ref_bit })),
    hand: snap.pool.hand,
    stats: { ...snap.pool.stats },
    checking: null,
  };
}

function setFrame(p: VPool, f: number, up: (fr: VFrame) => VFrame): VPool {
  if (!p.frames[f]) return p;
  return { ...p, frames: p.frames.map((fr, i) => (i === f ? up(fr) : fr)) };
}

export function applyPoolEvent(p: VPool, e: EngineEvent): VPool {
  switch (e.type) {
    case "BufferHit":
      return { ...setFrame(p, e.frame, (fr) => ({ ...fr, ref: true })), stats: { ...p.stats, hits: p.stats.hits + 1 }, checking: null };
    case "BufferMiss":
      return { ...p, stats: { ...p.stats, misses: p.stats.misses + 1 } };
    case "PageLoaded":
      return { ...setFrame(p, e.frame, () => ({ pageId: e.page_id, pins: 0, dirty: false, ref: true })), checking: null };
    case "FramePinned":
      return setFrame(p, e.frame, (fr) => ({ ...fr, pins: e.pins, ref: true }));
    case "FrameUnpinned":
      return setFrame(p, e.frame, (fr) => ({ ...fr, pins: e.pins }));
    case "FrameDirtied":
      return setFrame(p, e.frame, (fr) => ({ ...fr, dirty: true }));
    case "ClockCheck":
      return {
        ...setFrame(p, e.frame, (fr) => (e.outcome === "second_chance" ? { ...fr, ref: false } : fr)),
        hand: e.hand,
        checking: e.frame,
      };
    case "PageEvicted":
      return {
        ...setFrame(p, e.frame, () => ({ ...EMPTY })),
        stats: { ...p.stats, evictions: p.stats.evictions + 1, writes: p.stats.writes + (e.dirty ? 1 : 0) },
      };
    case "FrameFlushed":
      return { ...setFrame(p, e.frame, (fr) => ({ ...fr, dirty: false })), stats: { ...p.stats, writes: p.stats.writes + 1 } };
    case "PoolResized":
      return emptyPool(e.frames);
    case "StorageReset":
      return { ...p, frames: p.frames.map(() => ({ ...EMPTY })), hand: 0, checking: null };
    default:
      return p;
  }
}

export function diffPool(m: VPool, snap: DbSnapshot): string[] {
  const out: string[] = [];
  if (m.frames.length !== snap.pool.frames.length) return [`pool: ${m.frames.length} frames shown, ${snap.pool.frames.length} in the engine`];
  if (m.hand !== snap.pool.hand) out.push(`pool: clock hand shown at ${m.hand}, engine at ${snap.pool.hand}`);
  snap.pool.frames.forEach((f, i) => {
    const s = m.frames[i];
    if (s.pageId !== f.page_id || s.dirty !== f.dirty || s.pins !== f.pins || s.ref !== f.ref_bit)
      out.push(`frame ${i}: shown page ${s.pageId} dirty=${s.dirty} pins=${s.pins} ref=${s.ref}, engine page ${f.page_id} dirty=${f.dirty} pins=${f.pins} ref=${f.ref_bit}`);
  });
  return out;
}
