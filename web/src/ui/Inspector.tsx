// Side panel: everything about the selected page, read straight from storage.

import { useMemo, useState } from "react";

import { hex32, PAGE_SIZE, type PageDetail } from "../engine/types";
import { slotColor } from "../scene/layout";
import { useDb } from "../store";

type ByteKind = { kind: "header" | "slot" | "free" | "tuple" | "dead"; slot?: number };

function classify(d: PageDetail): ByteKind[] {
  const out: ByteKind[] = new Array(PAGE_SIZE);
  const lower = d.valid ? d.lower : d.header_size;
  const upper = d.valid ? d.upper : PAGE_SIZE;
  for (let i = 0; i < PAGE_SIZE; i++) {
    out[i] = i < d.header_size ? { kind: "header" } : i < lower ? { kind: "slot", slot: Math.floor((i - d.header_size) / d.slot_size) } : i < upper ? { kind: "free" } : { kind: "dead" };
  }
  for (const s of d.slots) {
    if (!s.live) continue;
    for (let i = s.offset; i < s.offset + s.len && i < PAGE_SIZE; i++) out[i] = { kind: "tuple", slot: s.slot };
  }
  return out;
}

const hex2 = (b: number) => b.toString(16).padStart(2, "0");
const ascii = (b: number) => (b >= 32 && b < 127 ? String.fromCharCode(b) : "·");

function HexDump({ detail, focusSlot }: { detail: PageDetail; focusSlot: number | null }) {
  const [hover, setHover] = useState<number | null>(null);
  const kinds = useMemo(() => classify(detail), [detail]);
  const rows = useMemo(() => {
    const items: ({ type: "row"; start: number } | { type: "gap"; rows: number })[] = [];
    let zeroRun = 0;
    for (let start = 0; start < PAGE_SIZE; start += 16) {
      const allZeroFree = detail.bytes.slice(start, start + 16).every((b) => b === 0) && kinds.slice(start, start + 16).every((k) => k.kind === "free");
      if (allZeroFree) {
        zeroRun++;
        continue;
      }
      if (zeroRun) items.push({ type: "gap", rows: zeroRun });
      zeroRun = 0;
      items.push({ type: "row", start });
    }
    if (zeroRun) items.push({ type: "gap", rows: zeroRun });
    return items;
  }, [detail, kinds]);

  const describe = (i: number) => {
    const k = kinds[i];
    const where =
      k.kind === "header" ? headerField(i) : k.kind === "slot" ? `slot ${k.slot} entry (${(i - 24) % 4 < 2 ? "offset" : "length"})` : k.kind === "tuple" ? `tuple in slot ${k.slot}` : k.kind === "dead" ? "garbage (deleted tuple bytes)" : "free space";
    return `byte ${i} = 0x${hex2(detail.bytes[i])} · ${where}`;
  };

  return (
    <div className="hex">
      <div className="hex-status">{hover !== null ? describe(hover) : "hover a byte to see what it is"}</div>
      <div className="hex-body" onMouseLeave={() => setHover(null)}>
        {rows.map((r, idx) =>
          r.type === "gap" ? (
            <div key={`g${idx}`} className="hex-gap">
              ··· {r.rows * 16} zero bytes of free space ···
            </div>
          ) : (
            <div key={r.start} className="hex-row">
              <span className="hex-addr">{r.start.toString().padStart(4, "0")}</span>
              <span className="hex-bytes">
                {detail.bytes.slice(r.start, r.start + 16).map((b, j) => {
                  const i = r.start + j;
                  const k = kinds[i];
                  const style = k.kind === "tuple" || k.kind === "slot" ? { color: slotColor(k.slot ?? 0) } : undefined;
                  const focus = focusSlot !== null && k.slot === focusSlot && (k.kind === "tuple" || k.kind === "slot");
                  return (
                    <span key={j} className={`b-${k.kind}${focus ? " focus" : ""}${hover === i ? " hov" : ""}`} style={style} onMouseEnter={() => setHover(i)}>
                      {hex2(b)}
                    </span>
                  );
                })}
              </span>
              <span className="hex-ascii">{detail.bytes.slice(r.start, r.start + 16).map(ascii).join("")}</span>
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function headerField(i: number) {
  if (i < 4) return "header · page_id (u32)";
  if (i < 12) return "header · lsn (u64, used from the WAL phase)";
  if (i < 16) return "header · checksum (crc32)";
  if (i < 18) return "header · lower (end of slot array)";
  if (i < 20) return "header · upper (start of tuples)";
  if (i < 22) return "header · flags";
  return "header · format version";
}

export function Inspector() {
  const detail = useDb((s) => s.detail);
  const selected = useDb((s) => s.selected);
  const select = useDb((s) => s.select);
  const run = useDb((s) => s.run);
  const [tab, setTab] = useState<"layout" | "hex">("layout");
  if (!selected) return null;
  if (!detail) return <aside className="panel inspector">Loading page {selected.pageId}…</aside>;

  const checksumOk = detail.stored_checksum === detail.computed_checksum;
  const garbage = detail.dead_regions.reduce((a, r) => a + r.len, 0);

  return (
    <aside className="panel inspector">
      <header>
        <h2>Page {detail.page_id}</h2>
        <button className="ghost" onClick={() => select(null)} aria-label="Close">
          ✕
        </button>
      </header>
      {!detail.valid && <p className="warn">Header unreadable: {detail.error}</p>}

      <table className="kv">
        <tbody>
          <tr>
            <td>checksum</td>
            <td className={checksumOk ? "ok" : "bad"}>
              {hex32(detail.stored_checksum)} {checksumOk ? "✓ matches" : `✗ contents hash to ${hex32(detail.computed_checksum)}`}
            </td>
          </tr>
          <tr>
            <td>lower / upper</td>
            <td>
              {detail.lower} / {detail.upper}
            </td>
          </tr>
          <tr>
            <td>free space</td>
            <td>{detail.free_space} B</td>
          </tr>
          <tr>
            <td>garbage</td>
            <td>
              {garbage} B{" "}
              {garbage > 0 && (
                <button className="link" onClick={() => run(`compact ${detail.page_id}`)}>
                  compact
                </button>
              )}
            </td>
          </tr>
          <tr>
            <td>slots</td>
            <td>
              {detail.live_tuples} live / {detail.slot_count}
            </td>
          </tr>
          <tr>
            <td>lsn · version</td>
            <td>
              {detail.lsn} · v{detail.version}
            </td>
          </tr>
        </tbody>
      </table>

      <div className="tabs">
        <button className={tab === "layout" ? "on" : ""} onClick={() => setTab("layout")}>
          Slots
        </button>
        <button className={tab === "hex" ? "on" : ""} onClick={() => setTab("hex")}>
          Raw bytes
        </button>
      </div>

      {tab === "layout" ? (
        <table className="slots">
          <thead>
            <tr>
              <th>slot</th>
              <th>offset</th>
              <th>len</th>
              <th>data</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {detail.slots.map((s) => (
              <tr key={s.slot} className={`${s.live ? "" : "dead"}${selected.slot === s.slot ? " sel" : ""}`} onClick={() => select(detail.page_id, s.slot)}>
                <td>
                  <i className="swatch" style={{ background: s.live ? slotColor(s.slot) : "#3a3f4b" }} />
                  {s.slot}
                </td>
                <td>{s.live ? s.offset : "—"}</td>
                <td>{s.live ? s.len : "—"}</td>
                <td className="preview">{s.live ? s.preview : "dead"}</td>
                <td>
                  {s.live && (
                    <button
                      className="link"
                      onClick={(e) => {
                        e.stopPropagation();
                        void run(`delete ${detail.page_id} ${s.slot}`);
                      }}
                    >
                      delete
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {detail.slots.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  No tuples yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      ) : (
        <HexDump detail={detail} focusSlot={selected.slot} />
      )}
    </aside>
  );
}
