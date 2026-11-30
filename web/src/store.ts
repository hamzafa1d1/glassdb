import { create } from "zustand";

import { DbClient } from "./engine/client";
import { describeOutput, type DbSnapshot, type EngineEvent, type PageDetail } from "./engine/types";
import { applyEvent, diff, fromSnapshot, type Pages } from "./model/visual";

export type ConsoleLine = { kind: "in" | "out" | "err" | "info"; text: string };
export type ScaleMode = "magnified" | "true";

interface State {
  client: DbClient | null;
  ready: boolean;
  storage: string;
  storageNote: string;
  persist: boolean;

  /** The model the scene draws. Changes only when an event is played. */
  pages: Pages;

  /** Events reported by the engine, waiting to be shown. */
  queue: EngineEvent[];
  /** The event being shown right now, and when it started (ms, performance.now()). */
  current: EngineEvent | null;
  currentAt: number;
  /** Events already shown, newest last. */
  history: EngineEvent[];
  playing: boolean;
  /** Milliseconds per event. */
  speedMs: number;

  /** Ground truth read from storage after the latest command; checked once the queue drains. */
  pendingSnapshot: DbSnapshot | null;
  drift: string[];

  consoleLines: ConsoleLine[];
  busy: boolean;

  selected: { pageId: number; slot: number | null } | null;
  detail: PageDetail | null;
  scaleMode: ScaleMode;
  showIntro: boolean;

  boot: (persist: boolean) => Promise<void>;
  run: (command: string) => Promise<void>;
  step: () => void;
  skip: () => void;
  reconcile: () => void;
  setPlaying: (p: boolean) => void;
  setSpeed: (ms: number) => void;
  select: (pageId: number | null, slot?: number | null) => void;
  refreshDetail: () => Promise<void>;
  setScaleMode: (m: ScaleMode) => void;
  setShowIntro: (v: boolean) => void;
  print: (line: ConsoleLine) => void;
}

const MAX_HISTORY = 400;
const MAX_CONSOLE = 300;

export const useDb = create<State>((set, get) => ({
  client: null,
  ready: false,
  storage: "…",
  storageNote: "",
  persist: true,
  pages: {},
  queue: [],
  current: null,
  currentAt: 0,
  history: [],
  playing: true,
  speedMs: 450,
  pendingSnapshot: null,
  drift: [],
  consoleLines: [{ kind: "info", text: "GlassDB phase 1 · type `help`, or try `insert hello`" }],
  busy: false,
  selected: null,
  detail: null,
  scaleMode: "magnified",
  showIntro: true,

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
        queue: [],
        current: null,
        pendingSnapshot: null,
        drift: [],
      });
      if (note) get().print({ kind: "info", text: note });
      const n = snap.pages.length;
      get().print({
        kind: "info",
        text: `storage: ${storage}${n ? ` · ${n} page(s) loaded from a previous session` : ""}`,
      });
    } catch (err) {
      set({ ready: false, storage: "error" });
      get().print({ kind: "err", text: `could not start the engine: ${String(err)}` });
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
      get().print(resp.ok ? { kind: "out", text: describeOutput(resp.output) } : { kind: "err", text: resp.error ?? "error" });
      const snap = await client.snapshot();
      set((s) => ({ queue: [...s.queue, ...resp.events], pendingSnapshot: snap }));
    } catch (err) {
      get().print({ kind: "err", text: String(err) });
    } finally {
      set({ busy: false });
    }
  },

  step: () => {
    const { queue } = get();
    if (queue.length === 0) return;
    const [ev, ...rest] = queue;
    set((s) => ({
      queue: rest,
      current: ev,
      currentAt: performance.now(),
      pages: applyEvent(s.pages, ev),
      history: [...s.history, ev].slice(-MAX_HISTORY),
    }));
    if (rest.length === 0) get().reconcile();
  },

  skip: () => {
    const { queue } = get();
    if (queue.length === 0) return;
    let pages = get().pages;
    for (const ev of queue) pages = applyEvent(pages, ev);
    const last = queue[queue.length - 1];
    set((s) => ({
      queue: [],
      pages,
      current: last,
      currentAt: performance.now(),
      history: [...s.history, ...queue].slice(-MAX_HISTORY),
    }));
    get().reconcile();
  },

  reconcile: () => {
    const snap = get().pendingSnapshot;
    if (!snap || get().queue.length > 0) return;
    const problems = diff(get().pages, snap);
    if (problems.length) console.warn("[glassdb] UI drift", problems);
    set({ pages: fromSnapshot(snap), pendingSnapshot: null, drift: problems, storage: snap.storage });
    void get().refreshDetail();
  },

  setPlaying: (playing) => set({ playing }),
  setSpeed: (speedMs) => set({ speedMs }),

  select: (pageId, slot = null) => {
    set({ selected: pageId === null ? null : { pageId, slot }, detail: pageId === null ? null : get().detail });
    void get().refreshDetail();
  },

  refreshDetail: async () => {
    const { client, selected } = get();
    if (!client || !selected) return;
    if (!(selected.pageId in get().pages)) {
      set({ selected: null, detail: null });
      return;
    }
    try {
      set({ detail: await client.inspect(selected.pageId) });
    } catch {
      set({ detail: null });
    }
  },

  setScaleMode: (scaleMode) => set({ scaleMode }),
  setShowIntro: (showIntro) => set({ showIntro }),
}));
