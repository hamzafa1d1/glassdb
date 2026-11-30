// Slow-motion overlay on a page: the numbers the engine is computing, drawn
// where they live. Lines mark lower, upper, the new row's offset and the slot
// entry address; a bracket shows the free space; a ghost shows where the row
// will land; a scan line sweeps the page while the checksum is computed.

import { Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import type { Mesh } from "three";

import { useAnchor } from "../../guide/anchors";
import { calcState, equation, VALUE_ORDER } from "../../model/calc";
import type { VPage } from "../../model/visual";
import { useDb } from "../../store";
import { Label } from "../common";
import { depthOfByte, layoutPage, PAGE_H, PAGE_W, slotColor } from "../layout";

const yOf = (d: number) => PAGE_H - d;
const LEFT = -PAGE_W / 2 - 0.15;
const RIGHT = PAGE_W / 2 + 0.15;

/** An invisible point Glim can point at. */
function Anchor({ name, position }: { name: string; position: [number, number, number] }) {
  const ref = useRef<Mesh>(null);
  useAnchor(name, ref);
  return (
    <mesh ref={ref} position={position} visible={false}>
      <sphereGeometry args={[0.01]} />
    </mesh>
  );
}

function Marker({
  y,
  color,
  label,
  side,
  anchor,
  active,
}: {
  y: number;
  color: string;
  label: string;
  side: "left" | "right";
  anchor: string;
  active: boolean;
}) {
  const x0 = -PAGE_W / 2 - 0.05;
  const x1 = PAGE_W / 2 + 0.05;
  const lx = side === "right" ? RIGHT + 0.95 : LEFT - 0.95;
  return (
    <group>
      <Line points={[[side === "right" ? x0 : x1, y, PAGE_W * 0.3], [side === "right" ? RIGHT + 0.25 : LEFT - 0.25, y, PAGE_W * 0.3]]} color={color} lineWidth={active ? 3.5 : 1.8} dashed={!active} dashSize={0.08} gapSize={0.05} />
      <Label position={[lx, y, PAGE_W * 0.3]} className={`label3d marker${active ? " on" : ""}`}>
        <span style={{ borderColor: color, color }}>{label}</span>
      </Label>
      <Anchor name={anchor} position={[side === "right" ? RIGHT + 0.25 : LEFT - 0.25, y, PAGE_W * 0.3]} />
    </group>
  );
}

function ScanLine({ active, sweep, ms }: { active: boolean; sweep: boolean; ms: number }) {
  const ref = useRef<Mesh>(null);
  const t0 = useRef(performance.now());
  const was = useRef(false);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    if (sweep && !was.current) t0.current = performance.now();
    was.current = sweep;
    m.visible = active;
    if (!active) return;
    const t = sweep ? Math.min((performance.now() - t0.current) / (ms * 1.3), 1) : 0.02;
    m.position.y = PAGE_H - t * PAGE_H;
  });
  return (
    <mesh ref={ref} visible={false}>
      <boxGeometry args={[PAGE_W + 0.3, 0.035, 0.9]} />
      <meshBasicMaterial color="#ffd84d" transparent opacity={0.85} />
    </mesh>
  );
}

export const isPhone = () => window.matchMedia("(max-width: 700px)").matches;

/** Equation of the current step plus every value computed so far. */
export function MathCard() {
  const movie = useDb((s) => s.movie);
  if (!movie) return null;
  const c = calcState(movie.trace, movie.step);
  const step = c.step;
  const op = step?.kind === "op" ? step.op : null;
  const is = (...regs: string[]) =>
    !!op &&
    (op.kind === "load" || op.kind === "set"
      ? regs.includes(op.reg)
      : op.kind === "alu"
        ? regs.includes(op.dst)
        : op.kind === "store"
          ? regs.some((r) => op.what.includes(r))
          : false);
  return (
    <div className="mc">
      <div className="mc-head">
        🐢 slow motion · <code>{movie.trace.command}</code> · step {movie.step + 1}/{movie.trace.steps.length}
      </div>
      {step && <div className={`mc-eq ${step.kind}`}>{equation(step)}</div>}
      {c.verdict && (
        <div className={`mc-verdict ${c.verdict.ok ? "ok" : "bad"}`}>
          {c.verdict.ok ? "✓" : "✗"} {c.verdict.test}
        </div>
      )}
      <table>
        <tbody>
          {VALUE_ORDER.filter(([k]) => c.v[k] !== undefined).map(([k, name]) => (
            <tr key={k} className={is(k) ? "hot" : ""}>
              <td>{name}</td>
              <td>{c.v[k] > 0xffff ? `0x${c.v[k].toString(16).toUpperCase()}` : c.v[k]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CalcOverlay({ page }: { page: VPage }) {
  const movie = useDb((s) => s.movie);
  const ms = useDb((s) => s.movieMs);
  const scaleMode = useDb((s) => s.scaleMode);
  const layout = useMemo(() => layoutPage(page, scaleMode), [page, scaleMode]);
  if (!movie) return null;
  const c = calcState(movie.trace, movie.step);
  if (c.pageId !== null && c.pageId !== page.pageId) return null;
  const step = c.step;
  const op = step?.kind === "op" ? step.op : null;

  const lower = c.hdrLower ?? c.v.lower;
  const upper = c.hdrUpper ?? c.v.upper;
  const at = (byte: number) => yOf(depthOfByte(layout, page, byte));
  const is = (...regs: string[]) =>
    !!op && ((op.kind === "load" || op.kind === "set") ? regs.includes(op.reg) : op.kind === "alu" ? regs.includes(op.dst) : op.kind === "store" ? regs.some((r) => op.what.includes(r)) : false);

  // ghost row: copied but not yet part of the model
  const ghost =
    c.copy && !page.slots.some((s) => s.live && s.offset === c.copy!.dst)
      ? { top: at(c.copy.dst) + 0.12, bottom: at(c.copy.dst + c.copy.len) }
      : null;
  const offsetShown = c.v.offset !== undefined && c.hdrUpper !== c.v.offset;
  const showFree = lower !== undefined && upper !== undefined && c.v.free !== undefined;
  const slotNo = c.addr !== undefined ? (c.addr - 24) / 4 : undefined;

  return (
    <group>
      {/* markers */}
      {lower !== undefined && <Marker y={at(lower) - 0.01} color="#3dc6b8" label={`lower = ${lower}`} side="left" anchor="calc:lower" active={is("lower")} />}
      {upper !== undefined && <Marker y={at(upper) + 0.01} color="#4dbf6a" label={`upper = ${upper}`} side="right" anchor="calc:upper" active={is("upper")} />}
      {offsetShown && c.v.offset !== undefined && (
        <Marker y={at(c.v.offset) + 0.12} color="#ffd84d" label={`offset = ${c.v.offset}`} side="left" anchor="calc:offset" active={is("offset")} />
      )}
      {c.addr !== undefined && (
        <Marker y={at(c.addr)} color="#c77dff" label={`slot ${slotNo} @ byte ${c.addr}`} side="right" anchor="calc:addr" active={is("addr", "tmp", "slot[")} />
      )}

      {/* free-space bracket */}
      {showFree && (
        <group>
          <Line
            points={[
              [RIGHT + 0.05, at(lower!) - 0.02, 0],
              [RIGHT + 0.12, at(lower!) - 0.02, 0],
              [RIGHT + 0.12, at(upper!) + 0.04, 0],
              [RIGHT + 0.05, at(upper!) + 0.04, 0],
            ]}
            color="#5effa8"
            lineWidth={is("free") ? 3.5 : 1.5}
          />
          <Label position={[RIGHT + 0.75, (at(lower!) + at(upper!)) / 2, 0]} className={`label3d marker${is("free") ? " on" : ""}`}>
            <span style={{ borderColor: "#5effa8", color: "#5effa8" }}>free = {c.v.free} B</span>
          </Label>
          <Anchor name="calc:free" position={[RIGHT + 0.12, (at(lower!) + at(upper!)) / 2, 0]} />
        </group>
      )}

      {/* where the row will land */}
      {ghost && (
        <group>
          <mesh position={[0, (ghost.top + ghost.bottom) / 2, 0]}>
            <boxGeometry args={[PAGE_W * 1.02, Math.max(ghost.top - ghost.bottom, 0.1), 0.7]} />
            <meshStandardMaterial color={slotColor(slotNo ?? 0)} emissive="#ffd84d" emissiveIntensity={0.6} transparent opacity={0.75} />
          </mesh>
          <Anchor name="calc:ghost" position={[0, ghost.top, 0.35]} />
        </group>
      )}

      <ScanLine active={c.crc !== "none"} sweep={c.crc === "sweep"} ms={ms} />
      <Anchor name="calc:scan" position={[PAGE_W / 2, PAGE_H / 2, 0]} />

      {/* the math card, to the right of the page (phones show it as a panel instead) */}
      {!isPhone() && (
        <Label position={[RIGHT + 3.7, PAGE_H - 0.3, 0]} className="label3d mathcard">
          <MathCard />
        </Label>
      )}
      <Anchor name="calc:card" position={[RIGHT + 2.4, PAGE_H - 0.6, 0]} />
    </group>
  );
}
