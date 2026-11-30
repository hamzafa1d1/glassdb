import { useCallback, useEffect, useRef } from "react";

import { World } from "./scene/World";
import { useDb } from "./store";
import { Console } from "./ui/Console";
import { Inspector } from "./ui/Inspector";
import { Intro, Legend } from "./ui/Intro";
import { Timeline } from "./ui/Timeline";
import { TopBar } from "./ui/TopBar";

/** Commands of the guided tour, each with what to notice. */
const TOUR: { cmd: string; say: string }[] = [
  { cmd: "reset", say: "Start from an empty disk." },
  { cmd: "insert hello", say: "The first insert allocates page 0, then reads it, adds a slot and a tuple, and writes the whole 8 KB page back." },
  { cmd: "insert world", say: "Slots grow down from the header; tuples grow up from the bottom." },
  { cmd: "fill 6", say: "More rows. Each one is a full read + write of the page: there's no cache yet (that's Phase 2)." },
  { cmd: "delete 0 2", say: "Deleting only marks the slot dead. The bytes stay as garbage (dark red)." },
  { cmd: "compact 0", say: "Compaction slides live tuples together. Slot numbers don't change, so row addresses stay valid." },
  { cmd: "corrupt 0", say: "Now flip a byte directly on disk, behind the engine's back…" },
  { cmd: "verify 0", say: "…and the CRC32 checksum catches it on the next read." },
];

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
    const t = setTimeout(step, quick ? speedMs * 0.3 : speedMs);
    return () => clearTimeout(t);
  }, [playing, queue, speedMs, step]);

  useEffect(() => {
    if (queue.length === 0 && pending) reconcile();
  }, [queue.length, pending, reconcile]);
}

const waitForIdle = () =>
  new Promise<void>((resolve) => {
    const check = () => {
      const s = useDb.getState();
      if (!s.busy && s.queue.length === 0) resolve();
      else setTimeout(check, 100);
    };
    check();
  });

export default function App() {
  const boot = useDb((s) => s.boot);
  const inspecting = useDb((s) => s.selected !== null);
  const touring = useRef(false);
  const booted = useRef(false);
  usePlayback();

  useEffect(() => {
    if (booted.current) return; // React StrictMode runs effects twice in development
    booted.current = true;
    void boot(true);
  }, [boot]);

  const tour = useCallback(async () => {
    if (touring.current) return;
    touring.current = true;
    const { print, run, setPlaying } = useDb.getState();
    setPlaying(true);
    try {
      for (const { cmd, say } of TOUR) {
        await waitForIdle();
        print({ kind: "info", text: `tour · ${say}` });
        await run(cmd);
        await waitForIdle();
        await new Promise((r) => setTimeout(r, 900));
      }
      print({ kind: "info", text: "tour · done. Click page 0 and open “Raw bytes” to see the damage." });
    } finally {
      touring.current = false;
    }
  }, []);

  return (
    <div className={`app${inspecting ? " inspecting" : ""}`}>
      <div className="stage">
        <World />
      </div>
      <TopBar onTour={() => void tour()} />
      <Legend />
      <Inspector />
      <div className="bottom">
        <Console />
        <Timeline />
      </div>
      <Intro onTour={() => void tour()} />
    </div>
  );
}
