// Sound effects, synthesized live with the Web Audio API (no audio files).
//
// Browsers only allow sound after the user interacts with the page, so the
// audio context is created on the first click or key press.

import type { EngineEvent, MicroOp } from "../engine/types";

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let muted = readMuted();
const last = new Map<string, number>();

function readMuted(): boolean {
  try {
    return localStorage.getItem("glassdb.muted") === "1";
  } catch {
    return false;
  }
}

export function isMuted() {
  return muted;
}

export function setMuted(m: boolean) {
  muted = m;
  try {
    localStorage.setItem("glassdb.muted", m ? "1" : "0");
  } catch {
    /* storage can be unavailable; the setting just won't be remembered */
  }
  if (master && ctx) master.gain.setTargetAtTime(m ? 0 : 0.5, ctx.currentTime, 0.02);
}

export function unlockAudio() {
  if (ctx) {
    if (ctx.state === "suspended") void ctx.resume();
    return;
  }
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return;
  ctx = new Ctor();
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.5;
  // gentle compressor so stacked sounds never clip
  const comp = ctx.createDynamicsCompressor();
  master.connect(comp);
  comp.connect(ctx.destination);
}

/** Plays `fn` unless the same sound played less than `gapMs` ago. */
function throttled(name: string, gapMs: number, fn: (c: AudioContext, out: GainNode) => void) {
  if (!ctx || !master || muted) return;
  const now = performance.now();
  if (now - (last.get(name) ?? 0) < gapMs) return;
  last.set(name, now);
  fn(ctx, master);
}

interface Tone {
  freq: number;
  to?: number;
  dur: number;
  type?: OscillatorType;
  gain?: number;
  delay?: number;
  attack?: number;
}

function tone(c: AudioContext, out: AudioNode, t: Tone) {
  const start = c.currentTime + (t.delay ?? 0);
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = t.type ?? "sine";
  osc.frequency.setValueAtTime(t.freq, start);
  if (t.to) osc.frequency.exponentialRampToValueAtTime(t.to, start + t.dur);
  const peak = t.gain ?? 0.2;
  const attack = t.attack ?? 0.005;
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(peak, start + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, start + t.dur);
  osc.connect(g);
  g.connect(out);
  osc.start(start);
  osc.stop(start + t.dur + 0.02);
}

function whoosh(c: AudioContext, out: AudioNode, from: number, to: number, dur: number, gain = 0.25) {
  const len = Math.floor(c.sampleRate * dur);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buf;
  const bp = c.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = 1.2;
  bp.frequency.setValueAtTime(from, c.currentTime);
  bp.frequency.exponentialRampToValueAtTime(to, c.currentTime + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, c.currentTime);
  g.gain.exponentialRampToValueAtTime(gain, c.currentTime + dur * 0.3);
  g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
  src.connect(bp);
  bp.connect(g);
  g.connect(out);
  src.start();
}

export const sfx = {
  hover: () => throttled("hover", 70, (c, o) => tone(c, o, { freq: 2200, dur: 0.035, gain: 0.03 })),
  click: () => throttled("click", 40, (c, o) => tone(c, o, { freq: 900, to: 600, dur: 0.06, type: "triangle", gain: 0.12 })),
  zoomIn: () =>
    throttled("zoom", 120, (c, o) => {
      whoosh(c, o, 300, 2400, 0.45, 0.18);
      tone(c, o, { freq: 330, to: 660, dur: 0.35, type: "sine", gain: 0.07 });
    }),
  zoomOut: () =>
    throttled("zoom", 120, (c, o) => {
      whoosh(c, o, 2400, 300, 0.45, 0.18);
      tone(c, o, { freq: 660, to: 330, dur: 0.35, type: "sine", gain: 0.07 });
    }),
  skip: () => throttled("skip", 200, (c, o) => whoosh(c, o, 500, 4000, 0.25, 0.15)),
  error: () =>
    throttled("error", 200, (c, o) => {
      tone(c, o, { freq: 220, dur: 0.12, type: "square", gain: 0.06 });
      tone(c, o, { freq: 180, dur: 0.16, type: "square", gain: 0.06, delay: 0.12 });
    }),
  /** Glim speaking: a few soft chirps. */
  talk: () =>
    throttled("talk", 350, (c, o) => {
      for (let i = 0; i < 3; i++) {
        const f = 520 + Math.random() * 380;
        tone(c, o, { freq: f, to: f * (0.85 + Math.random() * 0.3), dur: 0.06, type: "triangle", gain: 0.05, delay: i * 0.07 });
      }
    }),
};

/** Sound for one engine event as it plays. `busy` = many events queued, keep it quiet. */
export function playEvent(e: EngineEvent, busy: boolean) {
  if (busy && e.type !== "PageAllocated" && e.type !== "ChecksumFailed" && e.type !== "PageEvicted") return;
  switch (e.type) {
    case "PageRead":
      return throttled("read", 50, (c, o) => tone(c, o, { freq: 520, to: 700, dur: 0.09, type: "triangle", gain: 0.1 }));
    case "PageWritten":
      return throttled("write", 50, (c, o) => tone(c, o, { freq: 700, to: 420, dur: 0.1, type: "triangle", gain: 0.1 }));
    case "PageAllocated":
      return throttled("alloc", 80, (c, o) => {
        tone(c, o, { freq: 300, to: 900, dur: 0.14, gain: 0.15 });
        tone(c, o, { freq: 1200, dur: 0.12, gain: 0.06, delay: 0.1 });
      });
    case "SlotAllocated":
      return throttled("slot", 40, (c, o) => tone(c, o, { freq: 1320, dur: 0.05, gain: 0.07 }));
    case "TupleWritten":
      return throttled("tuple", 40, (c, o) => {
        tone(c, o, { freq: 660, dur: 0.18, gain: 0.08 });
        tone(c, o, { freq: 990, dur: 0.22, gain: 0.06, delay: 0.05 });
      });
    case "TupleDeleted":
      return throttled("delete", 60, (c, o) => tone(c, o, { freq: 600, to: 160, dur: 0.25, type: "sawtooth", gain: 0.05 }));
    case "TupleMoved":
      return throttled("move", 30, (c, o) => tone(c, o, { freq: 440, to: 620, dur: 0.05, gain: 0.04 }));
    case "PageCompacted":
      return throttled("compact", 100, (c, o) => [523, 659, 784].forEach((f, i) => tone(c, o, { freq: f, dur: 0.15, gain: 0.07, delay: i * 0.06 })));
    case "PageFull":
      return throttled("full", 100, (c, o) => tone(c, o, { freq: 300, dur: 0.15, type: "square", gain: 0.04 }));
    case "ChecksumFailed":
      return throttled("alarm", 300, (c, o) => {
        for (let i = 0; i < 3; i++) {
          tone(c, o, { freq: 880, dur: 0.12, type: "square", gain: 0.06, delay: i * 0.26 });
          tone(c, o, { freq: 660, dur: 0.12, type: "square", gain: 0.06, delay: i * 0.26 + 0.13 });
        }
      });
    case "PageCorrupted":
      return throttled("corrupt", 200, (c, o) => {
        whoosh(c, o, 3000, 200, 0.3, 0.2);
        tone(c, o, { freq: 140, to: 60, dur: 0.3, type: "sawtooth", gain: 0.06 });
      });
    case "BufferHit":
      return throttled("hit", 50, (c, o) => {
        tone(c, o, { freq: 1318, dur: 0.12, gain: 0.08 });
        tone(c, o, { freq: 1760, dur: 0.16, gain: 0.06, delay: 0.05 });
      });
    case "BufferMiss":
      return throttled("miss", 60, (c, o) => tone(c, o, { freq: 196, to: 130, dur: 0.18, type: "triangle", gain: 0.12 }));
    case "ClockCheck":
      return throttled("clock", 40, (c, o) =>
        e.outcome === "victim"
          ? tone(c, o, { freq: 220, dur: 0.14, type: "square", gain: 0.05 })
          : tone(c, o, { freq: e.outcome === "pinned" ? 900 : 1500, dur: 0.03, type: "square", gain: 0.035 }),
      );
    case "PageEvicted":
      return throttled("evict", 60, (c, o) => whoosh(c, o, 1800, 250, 0.3, 0.14));
    case "PageLoaded":
      return throttled("load", 50, (c, o) => tone(c, o, { freq: 440, to: 880, dur: 0.12, gain: 0.07 }));
    case "FrameDirtied":
      return throttled("dirty", 50, (c, o) => tone(c, o, { freq: 740, dur: 0.06, type: "triangle", gain: 0.06 }));
    case "FrameFlushed":
      return throttled("flush", 50, (c, o) => tone(c, o, { freq: 700, to: 420, dur: 0.1, type: "triangle", gain: 0.1 }));
    case "PoolResized":
      return throttled("resize", 100, (c, o) => whoosh(c, o, 400, 2000, 0.4, 0.15));
    case "CommandFinished":
      return e.ok ? undefined : sfx.error();
    default:
      return;
  }
}

const OP_PITCH: Record<MicroOp["kind"], number> = {
  set: 600,
  load: 520,
  alu: 880,
  branch: 740,
  store: 440,
  copy: 400,
  read_bytes: 560,
  crc_step: 1000,
  repeat: 1200,
};

/** A short tick for one CPU step, pitched by what kind of step it is. */
export function playOp(op: MicroOp | null) {
  throttled("op", 40, (c, o) => {
    if (!op) return tone(c, o, { freq: 330, dur: 0.08, type: "triangle", gain: 0.08 });
    tone(c, o, { freq: OP_PITCH[op.kind], dur: 0.06, type: op.kind === "branch" ? "square" : "triangle", gain: 0.07 });
    if (op.kind === "branch") tone(c, o, { freq: op.taken ? 990 : 330, dur: 0.08, gain: 0.05, delay: 0.06 });
    if (op.kind === "repeat") whoosh(c, o, 800, 5000, 0.3, 0.1);
  });
}
