import { useEffect, useRef } from "react";

import { unlockAudio } from "./audio/sfx";
import { parent } from "./nav";
import { World } from "./scene/World";
import { useDb } from "./store";
import { Breadcrumb, CommandBar, LogDrawer, PlaybackPill, Settings } from "./ui/Chrome";
import { ContextCard } from "./ui/ContextCard";
import { Guide } from "./guide/Guide";

/** Plays queued engine events one at a time. */
function usePlayback() {
  const playing = useDb((s) => s.playing);
  const queue = useDb((s) => s.queue);
  const speedMs = useDb((s) => s.speedMs);
  const step = useDb((s) => s.step);
  const reconcile = useDb((s) => s.reconcile);
  const pending = useDb((s) => s.pendingSnapshot);

  useEffect(() => {
    if (!playing || queue.length === 0) return;
    const next = queue[0].type;
    const quick = next === "CommandStarted" || next === "CommandFinished" || next === "StorageSynced";
    // Big batches (fill) speed up so they never take minutes.
    const ms = queue.length > 200 ? Math.min(speedMs, 15) : speedMs;
    const t = setTimeout(step, quick ? ms * 0.3 : ms);
    return () => clearTimeout(t);
  }, [playing, queue, speedMs, step]);

  useEffect(() => {
    if (queue.length === 0 && pending) reconcile();
  }, [queue.length, pending, reconcile]);
}

/** Browsers only allow audio after a user gesture. */
function useAudioUnlock() {
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);
}

/** Esc / Backspace go up one level (when not typing). */
function useKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      if (e.key === "Escape" || e.key === "Backspace") {
        const up = parent(useDb.getState().focus);
        if (up) {
          useDb.getState().go(up);
          e.preventDefault();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export default function App() {
  const boot = useDb((s) => s.boot);
  const booted = useRef(false);
  const guideOpen = useDb((s) => s.guideOpen);
  usePlayback();
  useKeys();
  useAudioUnlock();

  useEffect(() => {
    if (booted.current) return; // React StrictMode runs effects twice in development
    booted.current = true;
    void boot(true);
  }, [boot]);

  return (
    <div className={`app${guideOpen ? " guide-open" : ""}`}>
      <div className="stage">
        <World />
      </div>
      <header className="top">
        <Breadcrumb />
        <PlaybackPill />
        <Settings />
      </header>
      <ContextCard />
      <svg className="glim-pointer" aria-hidden>
        <defs>
          <linearGradient id="glim-grad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#c38bff" />
            <stop offset="1" stopColor="#6ef3ff" />
          </linearGradient>
        </defs>
        <line id="glim-line" opacity="0" />
        <circle id="glim-ring" r="12" opacity="0" />
      </svg>
      <LogDrawer />
      <CommandBar />
      <Guide />
    </div>
  );
}
