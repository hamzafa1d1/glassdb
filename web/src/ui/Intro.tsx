import { slotColor } from "../scene/layout";
import { useDb } from "../store";

export function Legend() {
  return (
    <div className="legend">
      <span>
        <i style={{ background: "#6c7cff" }} /> header (24 B)
      </span>
      <span>
        <i style={{ background: slotColor(0) }} />
        <i style={{ background: slotColor(1) }} /> slot entry &amp; its tuple
      </span>
      <span>
        <i style={{ background: "#1f8f5a", opacity: 0.5 }} /> free space
      </span>
      <span>
        <i style={{ background: "#5b2b2b" }} /> garbage
      </span>
      <span>
        <i style={{ background: "#4da3ff" }} /> read <i style={{ background: "#ffa64d" }} /> write
      </span>
    </div>
  );
}

export function Intro({ onTour }: { onTour: () => void }) {
  const show = useDb((s) => s.showIntro);
  const setShow = useDb((s) => s.setShowIntro);
  if (!show) return null;
  return (
    <div className="intro-backdrop" onClick={() => setShow(false)}>
      <div className="panel intro" onClick={(e) => e.stopPropagation()}>
        <h1>Phase 1 · Pages &amp; Disk</h1>
        <p>
          Every database stores data in fixed-size blocks called <b>pages</b>. GlassDB uses 8 KB pages, like PostgreSQL. The engine is real Rust code, compiled to
          WebAssembly and running in your browser. Every box, flash and movement you see is driven by an event the engine reports. Nothing is faked.
        </p>
        <ul>
          <li>
            <b>Header</b> (top): page id, checksum, and two pointers, <code>lower</code> and <code>upper</code>.
          </li>
          <li>
            <b>Slot array</b> grows downward: one 4-byte entry <code>(offset, length)</code> per row.
          </li>
          <li>
            <b>Tuples</b> (row data) grow upward from the bottom. Free space is what's left in the middle.
          </li>
          <li>
            A row's address is <code>(page, slot)</code>, so rows can move inside the page without their address changing.
          </li>
        </ul>
        <p className="muted">
          Things to try: <code>delete</code> a row and see its bytes stay behind as garbage, then <code>compact</code>. Use <code>corrupt</code> to flip a byte on
          disk and watch the checksum catch it. Click a page to inspect its raw bytes.
        </p>
        <div className="intro-actions">
          <button
            className="primary"
            onClick={() => {
              setShow(false);
              onTour();
            }}
          >
            ▶ Take the guided tour
          </button>
          <button onClick={() => setShow(false)}>Explore on my own</button>
        </div>
      </div>
    </div>
  );
}
