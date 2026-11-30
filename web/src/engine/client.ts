// Promise-based wrapper around the database worker.

import type { WorkerReply, WorkerRequest } from "./protocol";
import type { DbSnapshot, PageDetail, Response } from "./types";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

// Distributes Omit over each member of a union (plain Omit collapses unions).
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export class DbClient {
  private worker = new Worker(new URL("./db.worker.ts", import.meta.url), { type: "module" });
  private nextId = 1;
  private pending = new Map<number, Pending>();

  constructor() {
    this.worker.onmessage = (msg: MessageEvent<WorkerReply>) => {
      const reply = msg.data;
      const p = this.pending.get(reply.id);
      if (!p) return;
      this.pending.delete(reply.id);
      if (reply.ok) p.resolve(reply.data);
      else p.reject(new Error(reply.error));
    };
    this.worker.onerror = (e) => {
      for (const p of this.pending.values()) p.reject(new Error(e.message || "worker crashed"));
      this.pending.clear();
    };
  }

  private call<T>(req: DistributiveOmit<WorkerRequest, "id">): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...req, id } as WorkerRequest);
    });
  }

  open(persist: boolean) {
    return this.call<{ storage: string; note: string }>({ kind: "open", persist });
  }
  execute(command: string) {
    return this.call<Response>({ kind: "execute", command });
  }
  snapshot() {
    return this.call<DbSnapshot>({ kind: "snapshot" });
  }
  inspect(pageId: number) {
    return this.call<PageDetail>({ kind: "inspect", pageId });
  }
  /** Writes dirty buffer-pool pages to storage (no events). */
  flush() {
    return this.call<null>({ kind: "flush" });
  }
}
