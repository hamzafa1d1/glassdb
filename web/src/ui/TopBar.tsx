import { useDb } from "../store";

export function TopBar({ onTour }: { onTour: () => void }) {
  const storage = useDb((s) => s.storage);
  const persist = useDb((s) => s.persist);
  const boot = useDb((s) => s.boot);
  const scaleMode = useDb((s) => s.scaleMode);
  const setScaleMode = useDb((s) => s.setScaleMode);
  const setShowIntro = useDb((s) => s.setShowIntro);
  const run = useDb((s) => s.run);

  return (
    <header className="topbar">
      <div className="brand">
        <b>GlassDB</b>
        <span className="phase">Phase 1 · Pages &amp; Disk</span>
      </div>
      <div className="actions">
        <span className={`badge s-${storage}`} title={storage === "opfs" ? "Pages are saved in your browser's private file system and survive reloads" : "Pages live in memory and vanish on reload"}>
          {storage === "opfs" ? "💾 persistent (OPFS)" : storage === "memory" ? "🧠 in memory" : storage}
        </span>
        <label className="toggle" title="Store pages in the browser's Origin Private File System">
          <input type="checkbox" checked={persist} onChange={(e) => void boot(e.target.checked)} /> persist
        </label>
        <button onClick={() => setScaleMode(scaleMode === "magnified" ? "true" : "magnified")} title="Magnified: small things are stretched so you can see them. True: every byte is the same height.">
          scale: {scaleMode}
        </button>
        <button onClick={onTour}>▶ guided tour</button>
        <button onClick={() => setShowIntro(true)}>?</button>
        <button className="danger" onClick={() => confirm("Delete every page?") && void run("reset")}>
          reset
        </button>
      </div>
    </header>
  );
}
