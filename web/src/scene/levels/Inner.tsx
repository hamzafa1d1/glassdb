// Levels 2–5: one page, one row, its bytes, one byte's bits.

import { Line } from "@react-three/drei";
import { useMemo } from "react";

import { hex8, HEADER_SIZE, SLOT_SIZE, type PageDetail } from "../../engine/types";
import { charOf, fieldAt, HEADER_FIELDS, readLE, slotEntry, textOf } from "../../model/fields";
import { HEADER_FIELD_TOPIC, type TopicId } from "../../guide/topics";
import { useDb } from "../../store";
import { GlowBox, Label } from "../common";
import { layoutPage, PAGE_H, PAGE_W, slotColor } from "../layout";
import { PageBlock } from "../PageBlock";
import { CalcOverlay } from "./CalcOverlay";

function Loading() {
  return (
    <Label position={[0, 0, 0]} className="label3d hint">
      reading page…
    </Label>
  );
}

// ----- Level 2: one page ---------------------------------------------------------------

export function PageLevel({ pageId }: { pageId: number }) {
  const page = useDb((s) => s.pages[pageId]);
  const scaleMode = useDb((s) => s.scaleMode);
  const go = useDb((s) => s.go);
  const filming = useDb((s) => s.movie !== null);
  const layout = useMemo(() => (page ? layoutPage(page, scaleMode) : null), [page, scaleMode]);
  if (!page || !layout) return <Loading />;

  const y = (d: number) => PAGE_H - d;
  const ax = -PAGE_W / 2 - 0.5;
  const firstRow = layout.segments[0];
  const lastSlot = layout.slots[layout.slots.length - 1];

  return (
    <group position={[0, -PAGE_H / 2, 0]}>
      <PageBlock
        page={page}
        x={0}
        onSlot={(slot) => go({ level: "row", pageId, slot })}
        onHeader={() => go({ level: "bytes", pageId, slot: null })}
      />
      <CalcOverlay page={page} />
      {!filming && (
        <>
      <Label position={[ax, y(0.08), 0]} className="label3d annot">
        header · 24 B ▸
      </Label>
      {lastSlot && (
        <Label position={[ax, y((layout.header.d1 + lastSlot.d1) / 2), 0]} className="label3d annot">
          slot array ↓ · {page.slots.length} × 4 B ▸
        </Label>
      )}
      <Label position={[ax, y((layout.free.d0 + layout.free.d1) / 2), 0]} className="label3d annot dim">
        free · {page.freeSpace} B ▸
      </Label>
      {firstRow && (
        <Label position={[ax, y((firstRow.d0 + PAGE_H) / 2), 0]} className="label3d annot">
          rows ↑ ▸
        </Label>
      )}
        </>
      )}
    </group>
  );
}

// ----- Level 3: one row ------------------------------------------------------------------

export function RowLevel({ pageId, slot }: { pageId: number; slot: number }) {
  const detail = useDb((s) => s.detail);
  const go = useDb((s) => s.go);
  if (!detail || detail.page_id !== pageId) return <Loading />;
  const s = slotEntry(detail, slot);
  if (!s || !s.live)
    return (
      <Label position={[0, 0, 0]} className="label3d hint">
        Row ({pageId},{slot}) is deleted. Its slot entry is all zeros.
      </Label>
    );

  const color = slotColor(slot);
  const text = textOf(detail.bytes.slice(s.offset, s.offset + s.len));
  const width = Math.min(Math.max(s.len * 0.12, 1.4), 7.5);
  const down = () => go({ level: "bytes", pageId, slot });
  const addr = HEADER_SIZE + slot * SLOT_SIZE;

  return (
    <group>
      {/* slot entry: two numbers */}
      <Label position={[-1.6, 2.05, 0]} className="label3d dim">
        slot[{slot}] entry · address {addr}
      </Label>
      <GlowBox size={[1.5, 0.55, 0.4]} position={[-2.4, 1.4, 0]} color="#5fa8ff" glow={0.2} onClick={down} topic="slot_offset" detail={`offset = ${s.offset}`} anchor={`slot:${pageId}:${slot}`} />
      <Label position={[-2.4, 1.4, 0.3]} className="label3d cell">
        offset = {s.offset}
      </Label>
      <GlowBox size={[1.5, 0.55, 0.4]} position={[-0.8, 1.4, 0]} color="#c77dff" glow={0.2} onClick={down} topic="slot_len" detail={`len = ${s.len}`} />
      <Label position={[-0.8, 1.4, 0.3]} className="label3d cell">
        len = {s.len}
      </Label>

      {/* the pointer */}
      <Line
        points={[
          [-2.4, 1.1, 0],
          [-2.4, 0.2, 0],
          [-width / 2, 0.2, 0],
          [-width / 2, -0.25, 0],
        ]}
        color="#5fa8ff"
        lineWidth={2}
        dashed
        dashSize={0.12}
        gapSize={0.08}
      />

      {/* the row's bytes */}
      <GlowBox size={[width, 0.7, 0.5]} position={[0, -0.6, 0]} color={color} glow={0.25} onClick={down} topic="row_bytes" detail={`${s.len} bytes: "${text}"`} anchor={`row:${pageId}:${slot}`} />
      <Label position={[0, -0.6, 0.35]} className="label3d rowtext">
        “{text}”
      </Label>
      <Label position={[0, -1.25, 0]} className="label3d dim">
        bytes {s.offset} … {s.offset + s.len - 1} of page {pageId} ({s.len} bytes)
      </Label>
    </group>
  );
}

// ----- Level 4: bytes ----------------------------------------------------------------------

const CELL = 0.5;
const GAP = 0.08;
// Phones get 8 bytes per row so each cube stays big enough to read and tap.
const PER_ROW = window.matchMedia("(max-width: 700px)").matches ? 8 : 16;
const MAX_ROW_BYTES = 96;

function ByteCell({
  detail,
  addr,
  x,
  y,
  color,
  caption,
  showChar,
  anchor,
}: {
  detail: PageDetail;
  addr: number;
  x: number;
  y: number;
  color: string;
  caption?: string;
  showChar?: boolean;
  anchor?: string;
}) {
  const go = useDb((s) => s.go);
  const focus = useDb((s) => s.focus);
  const slot = "slot" in focus ? focus.slot : null;
  const v = detail.bytes[addr];
  const f = fieldAt(detail, addr);
  const topic: TopicId =
    HEADER_FIELD_TOPIC[f.name] ?? (f.kind === "int" ? "little_endian" : f.kind === "text" ? "ascii" : "byte");
  const info =
    f.kind === "int"
      ? `byte ${addr} = 0x${hex8(v)} · part of ${f.name} = ${f.value}`
      : `byte ${addr} = 0x${hex8(v)} = ${v} = '${charOf(v)}'`;
  return (
    <group position={[x, y, 0]}>
      <GlowBox
        size={[CELL, CELL, CELL * 0.6]}
        color={color}
        glow={0.15}
        topic={topic}
        detail={info}
        anchor={anchor}
        onClick={() => go({ level: "bit", pageId: detail.page_id, slot, addr })}
      />
      <Label position={[0, 0, CELL * 0.35]} className="label3d byte">
        {hex8(v)}
        {showChar && <small>{charOf(v)}</small>}
      </Label>
      {caption && (
        <Label position={[0, -CELL * 0.85, 0]} className="label3d cap">
          {caption}
        </Label>
      )}
    </group>
  );
}

const rowX = (i: number, n: number) => (i - (Math.min(n, PER_ROW) - 1) / 2) * (CELL + GAP);

export function BytesLevel({ pageId, slot }: { pageId: number; slot: number | null }) {
  const detail = useDb((s) => s.detail);
  if (!detail || detail.page_id !== pageId) return <Loading />;

  if (slot === null) {
    // the 24 header bytes, coloured by field
    return (
      <group>
        <Label position={[0, 1.6, 0]} className="label3d dim">
          page {pageId} header · bytes 0 … 23
        </Label>
        {Array.from({ length: HEADER_SIZE }, (_, a) => {
          const f = HEADER_FIELDS.find((f) => a >= f.start && a < f.start + f.size)!;
          const i = a % 12;
          return (
            <ByteCell
              key={a}
              detail={detail}
              addr={a}
              x={rowX(i, 12)}
              y={a < 12 ? 0.6 : -0.9}
              color={f.color}
              anchor={a === 0 ? "bytes" : undefined}
              caption={
                a === f.start
                  ? `${f.name.replace("header.", "")} = ${
                      f.name === "header.checksum"
                        ? "0x" + readLE(detail.bytes, f.start, f.size).toString(16).toUpperCase().padStart(8, "0")
                        : readLE(detail.bytes, f.start, f.size)
                    }`
                  : undefined
              }
            />
          );
        })}
      </group>
    );
  }

  const s = slotEntry(detail, slot);
  if (!s) return <Loading />;
  const base = HEADER_SIZE + slot * SLOT_SIZE;
  const n = Math.min(s.len, MAX_ROW_BYTES);
  const caps = ["off·lo", "off·hi", "len·lo", "len·hi"];
  return (
    <group>
      <Label position={[0, 2.35, 0]} className="label3d dim">
        slot[{slot}] entry · addresses {base} … {base + 3} · offset = {s.offset}, len = {s.len}
      </Label>
      {caps.map((c, i) => (
        <ByteCell
          key={c}
          detail={detail}
          addr={base + i}
          x={rowX(i, 4)}
          y={1.6}
          color={i < 2 ? "#5fa8ff" : "#c77dff"}
          caption={c}
          anchor={i === 0 ? "bytes" : undefined}
        />
      ))}
      {s.live ? (
        <>
          <Label position={[0, 0.55, 0]} className="label3d dim">
            row bytes · addresses {s.offset} … {s.offset + s.len - 1}
            {s.len > n ? ` (first ${n} shown)` : ""}
          </Label>
          {Array.from({ length: n }, (_, i) => (
            <ByteCell
              key={i}
              detail={detail}
              addr={s.offset + i}
              x={rowX(i % PER_ROW, n)}
              y={-0.15 - Math.floor(i / PER_ROW) * (CELL + 0.45)}
              color={slotColor(slot)}
              showChar
            />
          ))}
        </>
      ) : (
        <Label position={[0, 0.3, 0]} className="label3d hint">
          deleted: both numbers are zero
        </Label>
      )}
    </group>
  );
}

// ----- Level 5: bits -----------------------------------------------------------------------

export function BitLevel({ pageId, addr }: { pageId: number; addr: number }) {
  const detail = useDb((s) => s.detail);
  if (!detail || detail.page_id !== pageId) return <Loading />;
  const v = detail.bytes[addr];
  const field = fieldAt(detail, addr);
  const bits = Array.from({ length: 8 }, (_, i) => 7 - i);
  const on = bits.filter((b) => (v >> b) & 1).map((b) => 1 << b);

  let composition: string | null = null;
  if (field.kind === "int" && field.size > 1) {
    const parts = Array.from({ length: field.size }, (_, i) => detail.bytes[field.start + i]);
    const idx = addr - field.start;
    composition =
      field.size === 2
        ? `${field.name} = hi × 256 + lo = ${parts[1]} × 256 + ${parts[0]} = ${field.value}` +
          `  ·  this is the ${idx === 0 ? "low" : "high"} byte`
        : `${field.name} is ${field.size} bytes [${parts.map(hex8).join(" ")}], lowest byte first = ${field.value}` +
          `  ·  this is byte ${idx}`;
  }

  return (
    <group>
      <Label position={[0, 2.1, 0]} className="label3d title">
        <b>
          byte @{addr} = 0x{hex8(v)} = {v}
        </b>
        <span>
          part of <i>{field.name}</i>: {field.help}
        </span>
      </Label>
      {bits.map((b, i) => {
        const set = (v >> b) & 1;
        const x = (i - 3.5) * 0.7;
        return (
          <group key={b} position={[x, 0, 0]}>
            <GlowBox
              size={[0.55, 1.1, 0.4]}
              position={[0, 0.3, 0]}
              color={set ? "#ffd84d" : "#273142"}
              glow={set ? 0.6 : 0.05}
              topic="bit"
              anchor={i === 3 ? "bits" : undefined}
              detail={`bit ${b} is ${set}, worth ${1 << b} when it's 1`}
            />
            <Label position={[0, 0.3, 0.3]} className={`label3d bit${set ? "" : " off"}`}>
              {set}
            </Label>
            <Label position={[0, -0.55, 0]} className="label3d cap">
              {1 << b}
            </Label>
          </group>
        );
      })}
      <Label position={[0, -1.15, 0]} className="label3d eq">
        {on.length ? on.join(" + ") : "0"} = {v}
        {field.kind === "text" || field.kind === "garbage" ? `  ·  ASCII “${charOf(v)}”` : ""}
      </Label>
      {composition && (
        <Label position={[0, -1.75, 0]} className="label3d dim">
          {composition}
        </Label>
      )}
    </group>
  );
}
