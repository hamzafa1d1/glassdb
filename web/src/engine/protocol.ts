// Messages between the UI thread and the database worker.

export type WorkerRequest = { id: number } & (
  | { kind: "open"; persist: boolean }
  | { kind: "execute"; command: string }
  | { kind: "snapshot" }
  | { kind: "inspect"; pageId: number }
  | { kind: "flush" }
);

export type WorkerReply =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };
