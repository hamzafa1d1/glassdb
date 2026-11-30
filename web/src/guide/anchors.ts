// Where things are in the 3D scene, so Glim can point at them.
//
// 3D parts register themselves under a key ("page:0", "row:0:3", "reg:upper"...).
// The guide picks a key for whatever it's talking about; the pointer overlay
// looks the object up every frame and draws a line to it.

import { useEffect, type RefObject } from "react";
import type { Object3D } from "three";

import type { EngineEvent, MicroOp } from "../engine/types";
import type { Focus } from "../nav";

export const anchors = new Map<string, Object3D>();

export function useAnchor(key: string | null | undefined, ref: RefObject<Object3D | null>) {
  useEffect(() => {
    const obj = ref.current;
    if (!key || !obj) return;
    anchors.set(key, obj);
    return () => {
      if (anchors.get(key) === obj) anchors.delete(key);
    };
  }, [key, ref]);
}

/** Looks a key up, falling back to the enclosing page ("row:0:3" → "page:0"). */
export function resolveAnchor(key: string): Object3D | null {
  const direct = anchors.get(key);
  if (direct) return direct;
  const m = /^(?:row|slot|header):(\d+)/.exec(key);
  if (m) return anchors.get(`page:${m[1]}`) ?? null;
  if (key.startsWith("frame:")) return anchors.get("pool") ?? null;
  return null;
}

export function eventAnchor(e: EngineEvent): string | null {
  switch (e.type) {
    case "PageRead":
    case "PageWritten":
    case "PageAllocated":
    case "PageFull":
    case "PageCompacted":
    case "ChecksumFailed":
    case "PageCorrupted":
      return `page:${e.page_id}`;
    case "HeaderUpdated":
      return `header:${e.page_id}`;
    case "BufferHit":
    case "PageLoaded":
    case "FramePinned":
    case "FrameUnpinned":
    case "FrameDirtied":
    case "PageEvicted":
    case "FrameFlushed":
    case "ClockCheck":
      return `frame:${e.frame}`;
    case "BufferMiss":
      return `page:${e.page_id}`;
    case "PoolResized":
      return "pool";
    case "SlotAllocated":
    case "TupleDeleted":
      return `slot:${e.page_id}:${e.slot}`;
    case "TupleWritten":
    case "TupleMoved":
      return `row:${e.page_id}:${e.slot}`;
    default:
      return null;
  }
}

export function opAnchor(op: MicroOp): string {
  switch (op.kind) {
    case "set":
    case "load":
      return `reg:${op.reg}`;
    case "store":
    case "copy":
    case "read_bytes":
      return "mem-active";
    default:
      return "alu";
  }
}

export function levelAnchor(f: Focus): string | null {
  switch (f.level) {
    case "db":
      return "db";
    case "pool":
      return "pool";
    case "disk":
      return "disk";
    case "page":
      return `page:${f.pageId}`;
    case "row":
      return f.slot !== null ? `row:${f.pageId}:${f.slot}` : null;
    case "bytes":
      return "bytes";
    case "bit":
      return "bits";
    case "cpu":
      return "alu";
  }
}
