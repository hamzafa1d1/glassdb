// Time controls and the event log.

import { describeEvent } from "../engine/types";
import { useDb } from "../store";

// Slider position (0..100) <-> milliseconds per event, on a log scale.
const MIN_MS = 5;
const MAX_MS = 2000;
const toMs = (v: number) => Math.round(MIN_MS * (MAX_MS / MIN_MS) ** (v / 100));
const toSlider = (ms: number) => (100 * Math.log(ms / MIN_MS)) / Math.log(MAX_MS / MIN_MS);

export function Timeline() {
  const playing = useDb((s) => s.playing);
  const setPlaying = useDb((s) => s.setPlaying);
  const step = useDb((s) => s.step);
  const skip = useDb((s) => s.skip);
  const speedMs = useDb((s) => s.speedMs);
  const setSpeed = useDb((s) => s.setSpeed);
  const queue = useDb((s) => s.queue);
  const history = useDb((s) => s.history);
  const current = useDb((s) => s.current);
  const drift = useDb((s) => s.drift);

  const recent = history.slice(-80).reverse();

  return (
    <section className="panel timeline">
      <div className="controls">
        <button onClick={() => setPlaying(!playing)} title={playing ? "Pause" : "Play"}>
          {playing ? "❚❚" : "▶"}
        </button>
        <button onClick={step} disabled={queue.length === 0} title="Show the next event">
          step
        </button>
        <button onClick={skip} disabled={queue.length === 0} title="Apply every queued event now">
          skip ⏭
        </button>
        <label className="speed" title="Time per event">
          <input type="range" min={0} max={100} value={toSlider(speedMs)} onChange={(e) => setSpeed(toMs(Number(e.target.value)))} />
          <span>{speedMs < 1000 ? `${speedMs} ms` : `${(speedMs / 1000).toFixed(1)} s`}</span>
        </label>
        <span className={`queued ${queue.length ? "on" : ""}`}>{queue.length} queued</span>
      </div>

      {drift.length > 0 && (
        <div className="drift" title={drift.join("\n")}>
          ⚠ UI drift: the picture disagreed with storage ({drift.length}). Corrected from storage; see console for details.
        </div>
      )}

      <ol className="events">
        {queue.slice(0, 3).reverse().map((e) => (
          <li key={`q${e.seq}`} className="queued-ev">
            <span className="seq">#{e.seq}</span> {describeEvent(e)}
          </li>
        ))}
        {recent.map((e) => (
          <li key={e.seq} className={`${e === current ? "now" : ""} t-${e.type}`}>
            <span className="seq">#{e.seq}</span> {describeEvent(e)}
          </li>
        ))}
      </ol>
    </section>
  );
}
