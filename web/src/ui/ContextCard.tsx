// The card on the right: what this level is, a few facts, and where you can go next.

import { useEffect, useRef, useState, type ReactNode } from "react";

import { hex32, hex8, HEADER_SIZE, SLOT_SIZE } from "../engine/types";
import { stepWriting } from "../model/cpu";
import { fieldAt, slotEntry, textOf } from "../model/fields";
import { LEVEL_IDEA, LEVEL_NAME, type Focus } from "../nav";
import { rowKey, useDb } from "../store";

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <table className="facts">
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <td>{k}</td>
            <td>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Deeper({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button className="deeper" onClick={onClick} disabled={disabled}>
      {children} <span>▸</span>
    </button>
  );
}

/** Opens the CPU level, showing `trace` (if given) and jumping to the step that wrote `addr`. */
function useOpenCpu() {
  const go = useDb((s) => s.go);
  const setCpu = useDb((s) => s.setCpu);
  return (focus: Extract<Focus, { level: "cpu" }>, preferRowTrace = true) => {
    const { rowTraces, lastTrace } = useDb.getState();
    const own = focus.slot !== null && preferRowTrace ? rowTraces[rowKey(focus.pageId, focus.slot)] : undefined;
    const trace = own ?? lastTrace ?? null;
    const at = focus.addr !== null ? stepWriting(trace, focus.pageId, focus.addr) : -1;
    setCpu(trace, Math.max(at, 0));
    go(focus);
  };
}

function DbCard() {
  const pages = useDb((s) => s.pages);
  const storage = useDb((s) => s.storage);
  const go = useDb((s) => s.go);
  const list = Object.values(pages);
  return (
    <>
      <Facts
        rows={[
          ["pages", list.length],
          ["rows", list.reduce((n, p) => n + p.slots.filter((s) => s.live).length, 0)],
          ["stored", storage === "opfs" ? "in your browser (survives reload)" : storage],
        ]}
      />
      <p className="hint">
        Send it a command below (try <code>insert hello</code>), or click the box to look inside.
      </p>
      <Deeper onClick={() => go({ level: "pool" })}>Open the buffer pool</Deeper>
    </>
  );
}

function PoolCard() {
  const pool = useDb((s) => s.pool);
  const go = useDb((s) => s.go);
  const run = useDb((s) => s.run);
  const busy = useDb((s) => s.busy);
  const st = pool.stats;
  const total = st.hits + st.misses;
  const used = pool.frames.filter((f) => f.pageId !== null).length;
  const dirty = pool.frames.filter((f) => f.dirty).length;
  return (
    <>
      <Facts
        rows={[
          ["frames", `${used} used of ${pool.frames.length} · ${dirty} dirty`],
          ["hits / misses", `${st.hits} / ${st.misses}${total ? ` (${Math.round((st.hits * 100) / total)}% hits)` : ""}`],
          ["evictions", st.evictions],
          ["disk writes", `${st.writes}${st.writes_deferred ? ` (${st.writes_deferred} changes kept in memory)` : ""}`],
          ["clock hand", `frame ${pool.hand}`],
        ]}
      />
      <p className="hint">
        Try <code>scan</code> twice: the second time every page is a hit. Then shrink the pool to 2 frames and scan again
        to watch the clock hand evict.
      </p>
      <div className="sizes">
        <span className="muted small">frames:</span>
        {[1, 2, 4, 8].map((n) => (
          <button key={n} className={pool.frames.length === n ? "on" : ""} disabled={busy} onClick={() => void run(`pool ${n}`)}>
            {n}
          </button>
        ))}
        <button disabled={busy} onClick={() => void run("scan")}>
          scan
        </button>
        <button disabled={busy || dirty === 0} onClick={() => void run("flush")}>
          flush
        </button>
      </div>
      <Deeper onClick={() => go({ level: "disk" })}>Open the disk</Deeper>
    </>
  );
}

function DiskCard() {
  const pages = useDb((s) => s.pages);
  const go = useDb((s) => s.go);
  const list = Object.values(pages).sort((a, b) => a.pageId - b.pageId);
  return (
    <>
      <Facts
        rows={[
          ["file size", `${list.length} × 8 KB = ${list.length * 8} KB`],
          ["rows", list.reduce((n, p) => n + p.slots.filter((s) => s.live).length, 0)],
        ]}
      />
      <p className="hint">
        Pages are read from this file only on a buffer-pool miss (blue), and written back only when a dirty page is
        evicted or flushed (orange). <code>fill 400</code> fills page 0 and starts page 1.
      </p>
      {list.slice(0, 8).map((p) => (
        <Deeper key={p.pageId} onClick={() => go({ level: "page", pageId: p.pageId })}>
          Page {p.pageId}
        </Deeper>
      ))}
    </>
  );
}

function PageCard({ pageId }: { pageId: number }) {
  const page = useDb((s) => s.pages[pageId]);
  const detail = useDb((s) => s.detail);
  const count = useDb((s) => Object.keys(s.pages).length);
  const go = useDb((s) => s.go);
  if (!page) return null;
  const live = page.slots.filter((s) => s.live).length;
  const d = detail?.page_id === pageId ? detail : null;
  return (
    <>
      <Facts
        rows={[
          ["lower / upper", `${page.lower} / ${page.upper}`],
          ["free space", `${page.freeSpace} B (upper − lower)`],
          ["rows", `${live} live, ${page.slots.length - live} deleted`],
          [
            "checksum",
            d ? (
              d.dirty ? (
                <span className="warn-soft">dirty in frame {d.frame}: recomputed when written</span>
              ) : (
                <span className={d.stored_checksum === d.computed_checksum ? "ok" : "bad"}>
                  {hex32(d.stored_checksum)} {d.stored_checksum === d.computed_checksum ? "✓ intact" : "✗ damaged"}
                </span>
              )
            ) : (
              "…"
            ),
          ],
        ]}
      />
      <p className="hint">Click a coloured row to open it, or the blue header at the top.</p>
      <Deeper onClick={() => go({ level: "bytes", pageId, slot: null })}>Header bytes</Deeper>
      {count > 1 && (
        <div className="pager">
          {pageId > 0 ? <button onClick={() => go({ level: "page", pageId: pageId - 1 })}>◀ page {pageId - 1}</button> : <span />}
          {pageId < count - 1 && <button onClick={() => go({ level: "page", pageId: pageId + 1 })}>page {pageId + 1} ▶</button>}
        </div>
      )}
    </>
  );
}

function RowCard({ pageId, slot }: { pageId: number; slot: number }) {
  const detail = useDb((s) => s.detail);
  const hasTrace = useDb((s) => rowKey(pageId, slot) in s.rowTraces);
  const go = useDb((s) => s.go);
  const run = useDb((s) => s.run);
  const openCpu = useOpenCpu();
  const s = detail?.page_id === pageId ? slotEntry(detail, slot) : null;
  if (!detail || !s) return <p className="hint">reading…</p>;
  return (
    <>
      <Facts
        rows={[
          ["address", `(page ${pageId}, slot ${slot})`],
          ["slot entry at", `byte ${HEADER_SIZE + slot * SLOT_SIZE}`],
          ["offset, len", s.live ? `${s.offset}, ${s.len}` : "0, 0 (deleted)"],
          ["text", s.live ? `“${textOf(detail.bytes.slice(s.offset, s.offset + s.len))}”` : "—"],
        ]}
      />
      <Deeper onClick={() => go({ level: "bytes", pageId, slot })}>Its bytes</Deeper>
      {hasTrace ? (
        <Deeper onClick={() => openCpu({ level: "cpu", pageId, slot, addr: null })}>CPU: how it was written</Deeper>
      ) : (
        <Deeper
          disabled={!s.live}
          onClick={async () => {
            openCpu({ level: "cpu", pageId, slot, addr: null }, false);
            await run(`get ${pageId} ${slot}`);
          }}
        >
          CPU: watch it being read
        </Deeper>
      )}
      {!hasTrace && (
        <p className="hint small">
          Rows from <code>fill</code> aren't traced (too many steps). Rows you <code>insert</code> are.
        </p>
      )}
    </>
  );
}

function BytesCard({ pageId, slot }: { pageId: number; slot: number | null }) {
  return (
    <>
      <p className="hint">
        Each cube is one byte, shown in hexadecimal (base 16: <code>00</code>–<code>FF</code> = 0–255).
        {slot !== null
          ? " The slot entry is two 2-byte numbers. Row bytes are the characters of your text."
          : " Each colour is one header field."}
      </p>
      <p className="hint">
        Numbers bigger than 255 need several bytes. GlassDB stores the <b>low byte first</b> (little-endian), like
        PostgreSQL on x86 and ARM.
      </p>
      <p className="hint">Click any byte to see its bits.</p>
      {slot !== null && <p className="hint small">Page {pageId}, row {slot}.</p>}
    </>
  );
}

function BitCard({ pageId, slot, addr }: { pageId: number; slot: number | null; addr: number }) {
  const detail = useDb((s) => s.detail);
  const run = useDb((s) => s.run);
  const openCpu = useOpenCpu();
  const rowTrace = useDb((s) => (slot !== null ? s.rowTraces[rowKey(pageId, slot)] : undefined));
  const lastTrace = useDb((s) => s.lastTrace);
  if (!detail || detail.page_id !== pageId) return null;
  const f = fieldAt(detail, addr);
  const writer = stepWriting(rowTrace ?? lastTrace, pageId, addr);
  return (
    <>
      <Facts
        rows={[
          ["address", addr],
          ["value", `0x${hex8(detail.bytes[addr])} = ${detail.bytes[addr]}`],
          ["belongs to", f.name],
          ...(f.value !== undefined ? ([["field value", f.value]] as [string, ReactNode][]) : []),
        ]}
      />
      <p className="hint">{f.help}.</p>
      {writer >= 0 ? (
        <Deeper onClick={() => openCpu({ level: "cpu", pageId, slot, addr })}>CPU: the step that wrote this byte</Deeper>
      ) : (
        <>
          <Deeper
            onClick={async () => {
              openCpu({ level: "cpu", pageId, slot, addr: null }, false);
              await run(slot !== null ? `get ${pageId} ${slot}` : `verify ${pageId}`);
            }}
          >
            CPU: watch the engine read it
          </Deeper>
          <p className="hint small">
            No recorded write for this byte. Insert a new row and drill into it to see the exact step that writes each
            byte.
          </p>
        </>
      )}
    </>
  );
}

function CpuCard({ focus }: { focus: Extract<Focus, { level: "cpu" }> }) {
  const trace = useDb((s) => s.cpuTrace);
  const k = useDb((s) => s.cpuStep);
  const setStep = useDb((s) => s.setCpuStep);
  const run = useDb((s) => s.run);
  const [auto, setAuto] = useState(false);
  const [text, setText] = useState("hi");
  const list = useRef<HTMLOListElement>(null);
  const n = trace?.steps.length ?? 0;

  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => {
      const { cpuStep } = useDb.getState();
      if (cpuStep >= n - 1) setAuto(false);
      else setStep(cpuStep + 1);
    }, 900);
    return () => clearInterval(t);
  }, [auto, n, setStep]);

  useEffect(() => {
    list.current?.querySelector(".now")?.scrollIntoView({ block: "nearest" });
  }, [k]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      if (e.key === "ArrowRight") setStep(useDb.getState().cpuStep + 1);
      if (e.key === "ArrowLeft") setStep(useDb.getState().cpuStep - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setStep]);

  const { pageId, slot } = focus;
  return (
    <>
      {trace ? (
        <>
          <div className="muted small">
            trace of <code>{trace.command}</code>
            {trace.ok ? "" : " (failed)"}
          </div>
          <div className="stepper">
            <button onClick={() => setStep(0)}>⏮</button>
            <button onClick={() => setStep(k - 1)}>◀</button>
            <button className="primary" onClick={() => setAuto(!auto)}>
              {auto ? "❚❚" : "▶ play"}
            </button>
            <button onClick={() => setStep(k + 1)}>▶</button>
            <button onClick={() => setStep(n - 1)}>⏭</button>
            <span>
              {k + 1}/{n}
            </span>
          </div>
          <ol className="steps" ref={list}>
            {trace.steps.map((s, i) => (
              <li key={i} className={`${i === k ? "now" : ""} ${s.kind}`} onClick={() => setStep(i)}>
                {s.kind === "op" ? s.op.kind.replace("_", " ") : "●"} <span>{s.kind === "op" ? opShort(s.op) : s.text}</span>
              </li>
            ))}
          </ol>
          <p className="hint small">← → keys step. These are the engine's real steps, recorded as it ran.</p>
        </>
      ) : (
        <p className="hint">Run one of these to record it at CPU level:</p>
      )}
      <div className="trace-actions">
        {slot !== null && <button onClick={() => void run(`get ${pageId} ${slot}`)}>trace: get {pageId} {slot}</button>}
        <button onClick={() => void run(`verify ${pageId}`)}>trace: verify {pageId}</button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) void run(`insert ${text}`);
          }}
        >
          <button type="submit">trace: insert</button>
          <input value={text} onChange={(e) => setText(e.target.value)} />
        </form>
      </div>
    </>
  );
}

function opShort(op: import("../engine/types").MicroOp): string {
  switch (op.kind) {
    case "set":
    case "load":
      return `${op.reg} = ${op.value > 0xffff ? "0x" + op.value.toString(16) : op.value}`;
    case "alu":
      return `${op.dst} = ${op.result > 0xffff ? "0x" + op.result.toString(16) : op.result}`;
    case "branch":
      return `${op.test} → ${op.taken ? "yes" : "no"}`;
    case "store":
      return `${op.what} @${op.addr}`;
    case "copy":
      return `${op.len} B → @${op.dst}`;
    case "read_bytes":
      return `${op.len} B @${op.src}`;
    case "crc_step":
      return `round ${op.index}`;
    case "repeat":
      return `×${op.count}`;
  }
}

export function ContextCard() {
  const focus = useDb((s) => s.focus);
  // On phones the card starts folded so the 3D view has room; tap its title to open it.
  const [collapsed, setCollapsed] = useState(() => window.matchMedia("(max-width: 700px)").matches);
  let body: ReactNode;
  switch (focus.level) {
    case "db":
      body = <DbCard />;
      break;
    case "pool":
      body = <PoolCard />;
      break;
    case "disk":
      body = <DiskCard />;
      break;
    case "page":
      body = <PageCard pageId={focus.pageId} />;
      break;
    case "row":
      body = <RowCard pageId={focus.pageId} slot={focus.slot} />;
      break;
    case "bytes":
      body = <BytesCard pageId={focus.pageId} slot={focus.slot} />;
      break;
    case "bit":
      body = <BitCard pageId={focus.pageId} slot={focus.slot} addr={focus.addr} />;
      break;
    case "cpu":
      body = <CpuCard focus={focus} />;
      break;
  }
  return (
    <aside className={`card ${collapsed ? "collapsed" : ""} level-${focus.level}`}>
      <header onClick={() => setCollapsed(!collapsed)}>
        <span className="lvl">{LEVEL_NAME[focus.level]}</span>
        <span className="toggle">{collapsed ? "▴" : "▾"}</span>
      </header>
      {!collapsed && (
        <>
          <p className="idea">{LEVEL_IDEA[focus.level]}</p>
          {body}
        </>
      )}
    </aside>
  );
}
