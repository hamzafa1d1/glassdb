// The UI's own model of the database, rebuilt one event at a time.
//
// The scene draws this model, never the snapshot directly, so the picture changes
// exactly when (and because) the engine reports a step. After each batch of events
// we compare the model to a snapshot read from storage: any difference means an
// event is missing or wrong, and it is reported as "drift".

import { HEADER_SIZE, PAGE_SIZE, SLOT_SIZE, type DbSnapshot, type EngineEvent, type Region } from "../engine/types";

export interface VSlot {
  slot: number;
  offset: number;
  len: number;
  live: boolean;
  preview: string;
}

export interface VPage {
  pageId: number;
  lower: number;
  upper: number;
  freeSpace: number;
  slots: VSlot[];
  checksumOk: boolean;
  valid: boolean;
  error: string | null;
}

export type Pages = Record<number, VPage>;

export function emptyPage(pageId: number): VPage {
  return {
    pageId,
    lower: HEADER_SIZE,
    upper: PAGE_SIZE,
    freeSpace: PAGE_SIZE - HEADER_SIZE,
    slots: [],
    checksumOk: true,
    valid: true,
    error: null,
  };
}

export function fromSnapshot(snap: DbSnapshot): Pages {
  const pages: Pages = {};
  for (const p of snap.pages) {
    pages[p.page_id] = {
      pageId: p.page_id,
      lower: p.lower,
      upper: p.upper,
      freeSpace: p.free_space,
      slots: p.slots.map((s) => ({ ...s })),
      checksumOk: p.checksum_ok,
      valid: p.valid,
      error: p.error,
    };
  }
  return pages;
}

function updatePage(pages: Pages, id: number, f: (p: VPage) => VPage): Pages {
  const p = pages[id];
  return p ? { ...pages, [id]: f(p) } : pages;
}

function updateSlot(p: VPage, slot: number, f: (s: VSlot) => VSlot): VPage {
  return { ...p, slots: p.slots.map((s) => (s.slot === slot ? f(s) : s)) };
}

/** Applies one engine event to the model. Pure: returns a new object. */
export function applyEvent(pages: Pages, e: EngineEvent): Pages {
  switch (e.type) {
    case "PageAllocated":
      return { ...pages, [e.page_id]: emptyPage(e.page_id) };
    case "PageRead":
      return updatePage(pages, e.page_id, (p) => ({ ...p, checksumOk: e.checksum_ok }));
    case "PageWritten":
      return updatePage(pages, e.page_id, (p) => ({ ...p, checksumOk: true }));
    case "SlotAllocated":
      return updatePage(pages, e.page_id, (p) =>
        e.reused || p.slots.some((s) => s.slot === e.slot)
          ? p
          : { ...p, slots: [...p.slots, { slot: e.slot, offset: 0, len: 0, live: false, preview: "" }] },
      );
    case "TupleWritten":
      return updatePage(pages, e.page_id, (p) =>
        updateSlot(p, e.slot, (s) => ({ ...s, offset: e.offset, len: e.len, live: true, preview: e.preview })),
      );
    case "HeaderUpdated":
      return updatePage(pages, e.page_id, (p) => ({ ...p, lower: e.lower, upper: e.upper, freeSpace: e.free_space }));
    case "TupleDeleted":
      return updatePage(pages, e.page_id, (p) =>
        updateSlot(p, e.slot, (s) => ({ ...s, offset: 0, len: 0, live: false, preview: "" })),
      );
    case "TupleMoved":
      return updatePage(pages, e.page_id, (p) => updateSlot(p, e.slot, (s) => ({ ...s, offset: e.to })));
    case "ChecksumFailed":
    case "PageCorrupted":
      return updatePage(pages, e.page_id, (p) => ({ ...p, checksumOk: false }));
    case "StorageReset":
      return {};
    default:
      return pages;
  }
}

/** Byte ranges in the tuple area that no live slot points to (same rule as the engine). */
export function deadRegions(p: VPage): Region[] {
  const live = p.slots
    .filter((s) => s.live)
    .map((s) => [s.offset, s.offset + s.len] as const)
    .sort((a, b) => a[0] - b[0]);
  const out: Region[] = [];
  let cursor = p.upper;
  for (const [start, end] of live) {
    if (start > cursor) out.push({ offset: cursor, len: start - cursor });
    cursor = Math.max(cursor, end);
  }
  if (cursor < PAGE_SIZE) out.push({ offset: cursor, len: PAGE_SIZE - cursor });
  return out;
}

export const slotCount = (p: VPage) => (p.lower - HEADER_SIZE) / SLOT_SIZE;

/** Differences between the event-built model and the snapshot from storage. */
export function diff(model: Pages, snap: DbSnapshot): string[] {
  const problems: string[] = [];
  const snapIds = new Set(snap.pages.map((p) => p.page_id));
  for (const id of Object.keys(model).map(Number)) {
    if (!snapIds.has(id)) problems.push(`page ${id} is shown but not on disk`);
  }
  for (const s of snap.pages) {
    const m = model[s.page_id];
    if (!m) {
      problems.push(`page ${s.page_id} is on disk but not shown`);
      continue;
    }
    if (!s.valid) continue; // header damaged by `corrupt`: nothing structural to compare
    if (m.lower !== s.lower || m.upper !== s.upper) {
      problems.push(`page ${s.page_id}: bounds ${m.lower}/${m.upper} shown, ${s.lower}/${s.upper} on disk`);
    }
    if (m.slots.length !== s.slots.length) {
      problems.push(`page ${s.page_id}: ${m.slots.length} slots shown, ${s.slots.length} on disk`);
      continue;
    }
    s.slots.forEach((ss, i) => {
      const ms = m.slots[i];
      if (ms.offset !== ss.offset || ms.len !== ss.len || ms.live !== ss.live) {
        problems.push(`page ${s.page_id} slot ${ss.slot}: shown (${ms.offset},${ms.len}), on disk (${ss.offset},${ss.len})`);
      }
    });
  }
  return problems;
}
