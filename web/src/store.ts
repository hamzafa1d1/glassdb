import { create } from "zustand";

import { DbClient } from "./engine/client";
import { describeEvent, describeOutput, type DbSnapshot, type EngineEvent, type MicroOp, type PageDetail } from "./engine/types";
import { applyPoolEvent, diffPool, emptyPool, poolFromSnapshot, type VPool } from "./model/pool";
import { applyEvent, diff, fromSnapshot, type Pages } from "./model/visual";
import type { Object3D } from "three";

import type { TopicId } from "./guide/topics";
import { playEvent, playOp, sfx } from "./audio/sfx";
import { focusPage, LEVELS, type Focus } from "./nav";

export type ConsoleLine = { kind: "in" | "out" | "err" | "info"; text: string };
export type ScaleMode = "magnified" | "true";

/** One step of a CPU-level trace: a micro-op, or a marker for a higher-level event. */
export type TraceStep =
  | { kind: "op"; pageId: number; op: MicroOp }
  | { kind: "mark"; pageId: number | null; text: string; event: EngineEvent };

export interface Trace {
  command: string;
  ok: boolean;
  steps: TraceStep[];
}

interface State {
  client: DbClient | null;
  ready: boolean;
  storage: string;
  storageNote: string;
  persist: boolean;

  /** Where the user is on the zoom ladder. */
  focus: Focus;
  /** Raw bytes of the focused page, read from storage. */
  detail: PageDetail | null;

  /** The model the scene draws. Changes only when an event is played. */
  pages: Pages;
  pool: VPool;
  /** High-level events waiting to be shown (CPU steps are kept in traces instead). */
  queue: EngineEvent[];
  current: EngineEvent | null;
  currentAt: number;
  history: EngineEvent[];
  playing: boolean;
  speedMs: number;

  pendingSnapshot: DbSnapshot | null;
  drift: string[];

  /** CPU traces: the latest traced command, and the insert that wrote each row. */
  lastTrace: Trace | null;
  rowTraces: Record<string, Trace>;
  /** Which trace the CPU level is showing, and the current step in it. */
  cpuTrace: Trace | null;
  cpuStep: number;

  /** Slow motion: replay traced commands step by step on the page. */
  slowmo: boolean;
  movie: { trace: Trace; step: number; playing: boolean; applied: number } | null;
  movieMs: number;

  consoleLines: ConsoleLine[];
  lastResult: ConsoleLine | null;
  busy: boolean;
  scaleMode: ScaleMode;
  showLog: boolean;

  /** The 3D part under the pointer, for the guide. */
  hover: { topic: TopicId; detail?: string; object?: Object3D } | null;
  /** What Glim is pointing at: an anchor key or a hovered object. */
  pointTarget: { key?: string; object?: Object3D } | null;
  /** Guide settings. */
  guideOpen: boolean;
  narrate: boolean;

  boot: (persist: boolean) => Promise<void>;
  run: (command: string) => Promise<void>;
  go: (focus: Focus) => void;
  step: () => void;
  skip: () => void;
  reconcile: () => void;
  setPlaying: (p: boolean) => void;
  setSpeed: (ms: number) => void;
  refreshDetail: () => Promise<void>;
  setCpu: (trace: Trace | null, step?: number) => void;
  setCpuStep: (step: number) => void;
  startMovie: (trace: Trace) => void;
  movieGo: (step: number) => void;
  movieFinish: () => void;
  applyUpTo: (seq: number) => void;
  setShowLog: (v: boolean) => void;
  setHover: (topic: TopicId | null, detail?: string, object?: Object3D) => void;
  print: (line: ConsoleLine) => void;
}

const MAX_HISTORY = 400;
const MAX_CONSOLE = 300;
export const rowKey = (pageId: number, slot: number) => `${pageId}:${slot}`;

const MARKED: EngineEvent["type"][] = [
  "PageRead",
  "PageWritten",
  "PageAllocated",
  "TupleWritten",
  "TupleDeleted",
  "SlotAllocated",
  "HeaderUpdated",
  "BufferHit",
  "BufferMiss",
  "PageLoaded",
  "PageEvicted",
  "FrameDirtied",
  "PageFull",
  "ChecksumFailed",
];

/** Turns a command's events into a CPU trace, or null if nothing was traced. */
function toTrace(command: string, ok: boolean, events: EngineEvent[]): Trace | null {
  if (!events.some((e) => e.type === "Cpu")) return null;
  const steps: TraceStep[] = [];
  for (const e of events) {
    if (e.type === "Cpu") steps.push({ kind: "op", pageId: e.page_id, op: e.op });
    else if (MARKED.includes(e.type))
      steps.push({ kind: "mark", pageId: "page_id" in e ? e.page_id : null, text: describeEvent(e), event: e });
  }
  return { command, ok, steps };
}

export const useDb = create<State>((set, get) => ({
  client: null,
  ready: false,
  storage: "…",
  storageNote: "",
  persist: true,
  focus: { level: "db" },
  detail: null,
  pages: {},
  pool: emptyPool(),
  queue: [],
  current: null,
  currentAt: 0,
  history: [],
  playing: true,
  speedMs: 300,
  pendingSnapshot: null,
  drift: [],
  lastTrace: null,
  rowTraces: {},
  cpuTrace: null,
  cpuStep: 0,
  slowmo: true,
  movie: null,
  movieMs: 1300,
  consoleLines: [],
  lastResult: null,
  busy: false,
  scaleMode: "magnified",
  showLog: false,
  hover: null,
  pointTarget: null,
  guideOpen: true,
  narrate: true,

  print: (line) => set((s) => ({ consoleLines: [...s.consoleLines, line].slice(-MAX_CONSOLE) })),

  boot: async (persist) => {
    const client = get().client ?? new DbClient();
    set({ client, ready: false, persist });
    try {
      const { storage, note } = await client.open(persist);
      const snap = await client.snapshot();
      set({
        ready: true,
        storage,
        storageNote: note,
        pages: fromSnapshot(snap),
        pool: poolFromSnapshot(snap),
        queue: [],
        current: null,
        pendingSnapshot: null,
        drift: [],
        focus: { level: "db" },
        rowTraces: {},
        lastTrace: null,
        cpuTrace: null,
      });
      if (note) get().print({ kind: "info", text: note });
      get().print({ kind: "info", text: `storage: ${storage} · ${snap.pages.length} page(s)` });
    } catch (err) {
      set({ ready: false, storage: "error" });
      const line: ConsoleLine = { kind: "err", text: `could not start the engine: ${String(err)}` };
      get().print(line);
      set({ lastResult: line });
    }
  },

  run: async (command) => {
    const { client, ready } = get();
    const cmd = command.trim();
    if (!client || !ready || !cmd) return;
    get().print({ kind: "in", text: cmd });
    set({ busy: true });
    try {
      const resp = await client.execute(cmd);
      const line: ConsoleLine = resp.ok
        ? { kind: "out", text: describeOutput(resp.output) }
        : { kind: "err", text: resp.error ?? "error" };
      get().print(line);
      const snap = await client.snapshot();
      const trace = toTrace(cmd, resp.ok, resp.events);
      const rowTraces = { ...get().rowTraces };
      if (trace && resp.output.kind === "Inserted") rowTraces[rowKey(resp.output.page_id, resp.output.slot)] = trace;
      if (/^\s*reset\b/i.test(cmd)) for (const k of Object.keys(rowTraces)) delete rowTraces[k];
      set((s) => ({
        queue: [...s.queue, ...resp.events.filter((e) => e.type !== "Cpu")],
        pendingSnapshot: snap,
        lastResult: line,
        rowTraces,
        lastTrace: trace ?? s.lastTrace,
        // At the CPU level, a traced command replaces what is shown.
        ...(trace && s.focus.level === "cpu" ? { cpuTrace: trace, cpuStep: 0 } : {}),
      }));
      if (trace && get().slowmo && get().focus.level !== "cpu") get().startMovie(trace);
    } catch (err) {
      const line: ConsoleLine = { kind: "err", text: String(err) };
      get().print(line);
      set({ lastResult: line });
    } finally {
      set({ busy: false });
    }
  },

  go: (focus) => {
    const prevPage = focusPage(get().focus);
    const from = LEVELS.indexOf(get().focus.level);
    const to = LEVELS.indexOf(focus.level);
    if (to > from) sfx.zoomIn();
    else if (to < from) sfx.zoomOut();
    else sfx.click();
    document.body.style.cursor = "";
    set({ focus, hover: null });
    if (focus.level === "cpu" && !get().cpuTrace) {
      const own = focus.slot !== null ? get().rowTraces[rowKey(focus.pageId, focus.slot)] : undefined;
      set({ cpuTrace: own ?? get().lastTrace ?? null, cpuStep: 0 });
    }
    if (focus.level !== "cpu") set({ cpuTrace: null, cpuStep: 0 });
    if (focusPage(focus) !== prevPage || !get().detail) void get().refreshDetail();
  },

  step: () => {
    const { queue } = get();
    if (queue.length === 0) return;
    const [ev, ...rest] = queue;
    playEvent(ev, rest.length > 60 || get().speedMs <= 40);
    set((s) => ({
      queue: rest,
      current: ev,
      currentAt: performance.now(),
      pages: applyEvent(s.pages, ev),
      pool: applyPoolEvent(s.pool, ev),
      history: [...s.history, ev].slice(-MAX_HISTORY),
    }));
    if (rest.length === 0) get().reconcile();
  },

  skip: () => {
    const { queue } = get();
    if (queue.length === 0) return;
    sfx.skip();
    if (queue.some((e) => e.type === "ChecksumFailed")) playEvent(queue.find((e) => e.type === "ChecksumFailed")!, false);
    let pages = get().pages;
    let pool = get().pool;
    for (const ev of queue) {
      pages = applyEvent(pages, ev);
      pool = applyPoolEvent(pool, ev);
    }
    set((s) => ({
      queue: [],
      pages,
      pool,
      current: null,
      currentAt: performance.now(),
      history: [...s.history, ...queue].slice(-MAX_HISTORY),
    }));
    get().reconcile();
  },

  reconcile: () => {
    const snap = get().pendingSnapshot;
    if (!snap || get().queue.length > 0) return;
    const problems = [...diff(get().pages, snap), ...diffPool(get().pool, snap)];
    if (problems.length) console.warn("[glassdb] UI drift", problems);
    const pages = fromSnapshot(snap);
    set({ pages, pool: poolFromSnapshot(snap), pendingSnapshot: null, drift: problems, storage: snap.storage });
    // If the focused page or row no longer exists (reset, delete), step back up.
    const f = get().focus;
    if ("pageId" in f && !(f.pageId in pages)) set({ focus: { level: "disk" } });
    void get().refreshDetail();
  },

  setPlaying: (playing) => set({ playing }),
  setSpeed: (speedMs) => set({ speedMs }),

  refreshDetail: async () => {
    const { client, focus } = get();
    const pageId = focusPage(focus);
    if (!client || pageId === null || !(pageId in get().pages)) {
      set({ detail: null });
      return;
    }
    try {
      const detail = await client.inspect(pageId);
      if (focusPage(get().focus) === pageId) set({ detail });
    } catch {
      set({ detail: null });
    }
  },

  setCpu: (cpuTrace, cpuStep = 0) => set({ cpuTrace, cpuStep }),

  applyUpTo: (seq) => {
    let { queue, pages, history, pool } = get();
    let cur: EngineEvent | null = null;
    while (queue.length && queue[0].seq <= seq) {
      const ev = queue[0];
      queue = queue.slice(1);
      pages = applyEvent(pages, ev);
      pool = applyPoolEvent(pool, ev);
      history = [...history, ev];
      cur = ev;
    }
    if (cur) {
      playEvent(cur, false);
      set({ queue, pages, pool, history: history.slice(-MAX_HISTORY), current: cur, currentAt: performance.now() });
    }
  },

  startMovie: (trace) => {
    const first = trace.steps.find((s) => s.pageId !== null);
    const pageId = first?.pageId ?? 0;
    set({ movie: { trace, step: -1, playing: true, applied: -1 } });
    get().movieGo(0);
    const f = get().focus;
    if (!(f.level === "page" && f.pageId === pageId)) get().go({ level: "page", pageId });
  },

  movieGo: (step) => {
    const m = get().movie;
    if (!m) return;
    const next = Math.max(0, Math.min(step, m.trace.steps.length - 1));
    // The page model only moves forward: engine events are applied when their marker is reached.
    let applied = m.applied;
    for (let i = applied + 1; i <= next; i++) {
      const s = m.trace.steps[i];
      if (s.kind === "mark") get().applyUpTo(s.event.seq);
      applied = i;
    }
    if (next !== m.step) {
      const s = m.trace.steps[next];
      playOp(s.kind === "op" ? s.op : null);
    }
    set({ movie: { ...m, step: next, applied: Math.max(applied, m.applied) } });
  },

  movieFinish: () => {
    if (!get().movie) return;
    get().applyUpTo(Number.MAX_SAFE_INTEGER);
    set({ movie: null });
    get().reconcile();
  },
  setCpuStep: (cpuStep) => {
    const trace = get().cpuTrace;
    const n = trace?.steps.length ?? 0;
    const next = Math.max(0, Math.min(cpuStep, n - 1));
    if (next !== get().cpuStep && trace) {
      const s = trace.steps[next];
      playOp(s.kind === "op" ? s.op : null);
    }
    set({ cpuStep: next });
  },
  setShowLog: (showLog) => set({ showLog }),
  setHover: (topic, detail, object) => {
    if (topic && get().hover?.object !== object) sfx.hover();
    set({ hover: topic ? { topic, detail, object } : null });
  },
}));
