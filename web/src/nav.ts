// The zoom ladder. Each level removes one abstraction:
//
//   Database → Buffer pool → Disk → Page → Row → Bytes → Bit → CPU
//
// `focus` says where you are; everything on screen is derived from it.

export type Focus =
  | { level: "db" }
  | { level: "pool" }
  | { level: "disk" }
  | { level: "page"; pageId: number }
  | { level: "row"; pageId: number; slot: number }
  /** `slot: null` means the page header. */
  | { level: "bytes"; pageId: number; slot: number | null }
  | { level: "bit"; pageId: number; slot: number | null; addr: number }
  | { level: "cpu"; pageId: number; slot: number | null; addr: number | null };

export type Level = Focus["level"];

export const LEVELS: Level[] = ["db", "pool", "disk", "page", "row", "bytes", "bit", "cpu"];

export const LEVEL_NAME: Record<Level, string> = {
  db: "Database",
  pool: "Buffer pool",
  disk: "Disk",
  page: "Page",
  row: "Row",
  bytes: "Bytes",
  bit: "Bits",
  cpu: "CPU",
};

/** One sentence per level: what abstraction was just removed. */
export const LEVEL_IDEA: Record<Level, string> = {
  db: "From the outside, a database is a box you send commands to.",
  pool: "Reading the disk is slow, so the engine keeps a few pages in memory frames and works on those.",
  disk: "Underneath, all data lives in fixed-size 8 KB blocks called pages, stored in one file.",
  page: "A page holds a header, an array of slots growing down, and rows growing up.",
  row: "A row's address is (page, slot). The slot entry says where its bytes start and how long they are.",
  bytes: "Underneath, everything is just numbered bytes. Numbers are stored low byte first (little-endian).",
  bit: "Each byte is 8 bits. Each bit is worth a power of two.",
  cpu: "Every change is a series of tiny steps: load a number, do arithmetic, store bytes, copy memory.",
};

export function parent(f: Focus): Focus | null {
  switch (f.level) {
    case "db":
      return null;
    case "pool":
      return { level: "db" };
    case "disk":
      return { level: "pool" };
    case "page":
      return { level: "disk" };
    case "row":
      return { level: "page", pageId: f.pageId };
    case "bytes":
      return f.slot === null ? { level: "page", pageId: f.pageId } : { level: "row", pageId: f.pageId, slot: f.slot };
    case "bit":
      return { level: "bytes", pageId: f.pageId, slot: f.slot };
    case "cpu":
      return f.addr !== null
        ? { level: "bit", pageId: f.pageId, slot: f.slot, addr: f.addr }
        : f.slot !== null
          ? { level: "row", pageId: f.pageId, slot: f.slot }
          : { level: "page", pageId: f.pageId };
  }
}

/** Breadcrumb trail from the top down to `f`. */
export function trail(f: Focus): { focus: Focus; label: string }[] {
  const out: { focus: Focus; label: string }[] = [];
  for (let cur: Focus | null = f; cur; cur = parent(cur)) out.unshift({ focus: cur, label: crumbLabel(cur) });
  return out;
}

function crumbLabel(f: Focus): string {
  switch (f.level) {
    case "db":
      return "GlassDB";
    case "pool":
      return "Buffer pool";
    case "disk":
      return "Disk";
    case "page":
      return `Page ${f.pageId}`;
    case "row":
      return `Row (${f.pageId},${f.slot})`;
    case "bytes":
      return f.slot === null ? "Header bytes" : "Bytes";
    case "bit":
      return `Byte @${f.addr}`;
    case "cpu":
      return "CPU";
  }
}

export const focusPage = (f: Focus): number | null => ("pageId" in f ? f.pageId : null);
export const sameFocus = (a: Focus, b: Focus) => JSON.stringify(a) === JSON.stringify(b);
