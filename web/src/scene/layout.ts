// Turns a page's byte layout into vertical positions for the 3D box.
//
// Offset 0 is the top of the box, offset 8192 the bottom. Two modes:
// * "true":      every byte gets the same height (honest, but a 12-byte tuple is a hairline);
// * "magnified": the header, each slot and each tuple get a minimum height so you can see
//                and click them. Order and adjacency are always exact; only sizes are stretched.

import { PAGE_SIZE } from "../engine/types";
import { deadRegions, type VPage } from "../model/visual";
import type { ScaleMode } from "../store";

export const PAGE_W = 1.5;
export const PAGE_H = 4;
export const PAGE_D = 0.6;
export const SPACING = 2.4;

export const pageX = (pageId: number) => pageId * SPACING;

export interface Band {
  /** Distance from the top of the page, in scene units. */
  d0: number;
  d1: number;
}

export interface TupleBand extends Band {
  kind: "tuple";
  slot: number;
  offset: number;
  len: number;
  preview: string;
}

export interface DeadBand extends Band {
  kind: "dead";
  offset: number;
  len: number;
}

export interface SlotBand extends Band {
  slot: number;
  live: boolean;
}

export interface PageLayout {
  header: Band;
  slots: SlotBand[];
  free: Band;
  segments: (TupleBand | DeadBand)[];
}

const HEADER_V = 0.16;
const MIN_SEGMENT = 0.045;

export function layoutPage(p: VPage, mode: ScaleMode): PageLayout {
  const n = p.slots.length;
  const slotV = Math.min(0.06, 1.0 / Math.max(n, 1));
  const header: Band = { d0: 0, d1: HEADER_V };
  const slots: SlotBand[] = p.slots.map((s, i) => ({
    slot: s.slot,
    live: s.live,
    d0: HEADER_V + i * slotV,
    d1: HEADER_V + (i + 1) * slotV,
  }));
  const top = HEADER_V + n * slotV;
  const rest = PAGE_H - top;
  const span = Math.max(PAGE_SIZE - p.lower, 1);
  const k = rest / span;

  const raw: (Omit<TupleBand, "d0" | "d1"> | Omit<DeadBand, "d0" | "d1">)[] = [
    ...p.slots
      .filter((s) => s.live)
      .map((s) => ({ kind: "tuple" as const, slot: s.slot, offset: s.offset, len: s.len, preview: s.preview })),
    ...deadRegions(p).map((r) => ({ kind: "dead" as const, offset: r.offset, len: r.len })),
  ].sort((a, b) => a.offset - b.offset);

  let heights = raw.map((seg) => seg.len * k);
  let freeH = (p.upper - p.lower) * k;
  if (mode === "magnified") {
    heights = heights.map((h) => Math.max(h, MIN_SEGMENT));
    const used = heights.reduce((a, b) => a + b, 0);
    const maxUsed = p.upper - p.lower > 0 ? rest * 0.9 : rest;
    if (used > maxUsed) heights = heights.map((h) => (h * maxUsed) / used);
    freeH = rest - heights.reduce((a, b) => a + b, 0);
  }

  const free: Band = { d0: top, d1: top + freeH };
  let d = free.d1;
  const segments = raw.map((seg, i) => {
    const band = { ...seg, d0: d, d1: d + heights[i] };
    d = band.d1;
    return band as TupleBand | DeadBand;
  });
  return { header, slots, free, segments };
}

/** Where a byte offset is drawn (distance from the top), for markers like `corrupt`. */
export function depthOfByte(layout: PageLayout, p: VPage, offset: number): number {
  if (offset < 24) return (offset / 24) * (layout.header.d1 - layout.header.d0);
  if (offset < p.lower) {
    const i = Math.floor((offset - 24) / 4);
    const s = layout.slots[i];
    return s ? (s.d0 + s.d1) / 2 : layout.header.d1;
  }
  if (offset < p.upper) {
    const t = (offset - p.lower) / Math.max(p.upper - p.lower, 1);
    return layout.free.d0 + t * (layout.free.d1 - layout.free.d0);
  }
  for (const seg of layout.segments) {
    if (offset >= seg.offset && offset < seg.offset + seg.len) {
      const t = (offset - seg.offset) / seg.len;
      return seg.d0 + t * (seg.d1 - seg.d0);
    }
  }
  return PAGE_H;
}

/** Stable colour per slot. */
export const slotColor = (slot: number) => `hsl(${(slot * 47 + 190) % 360}, 70%, 58%)`;
