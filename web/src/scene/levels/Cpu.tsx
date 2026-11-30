// Level 6: the CPU. Registers on the left, the ALU in the middle, page memory below.
// Everything shown comes from the engine's trace of a real command.

import { Line } from "@react-three/drei";

import { hex8 } from "../../engine/types";
import { cpuState } from "../../model/cpu";
import { useDb } from "../../store";
import { useRef } from "react";
import type { Mesh } from "three";

import { useAnchor } from "../../guide/anchors";
import { GlowBox, Label, useHover } from "../common";

const MEM_CELLS = 16;
const CELL = 0.46;
const memX = (i: number) => (i - (MEM_CELLS - 1) / 2) * (CELL + 0.06);
const REG_X = -5.6;
const regPos = (i: number): [number, number, number] => [REG_X + (i % 2) * 2.05, 1.9 - Math.floor(i / 2) * 0.5, 0];
const MEM_Y = -1.7;
const ALU_X = 1.6;

export function CpuLevel() {
  const trace = useDb((s) => s.cpuTrace);
  const k = useDb((s) => s.cpuStep);
  const detail = useDb((s) => s.detail);
  const st = cpuState(trace, k);
  const { bind: aluBind } = useHover("alu", undefined, false);
  const alu = useRef<Mesh>(null);
  useAnchor("alu", alu);

  if (!trace)
    return (
      <Label position={[0, 0.5, 0]} className="label3d hint">
        No CPU trace yet. Run a traced command from the panel on the right
        <br />
        (insert, get, delete or verify).
      </Label>
    );

  // Memory window: 16 bytes around the touched address.
  const touch = st.mem;
  const base = touch ? Math.max(0, Math.min(8192 - MEM_CELLS, touch.addr - (touch.addr % 8 === 0 ? 0 : touch.addr % 8))) : 0;
  const cells = Array.from({ length: MEM_CELLS }, (_, i) => {
    const addr = base + i;
    const off = touch ? addr - touch.addr : -1;
    const active = touch !== null && off >= 0 && off < touch.bytes.length;
    const value = active ? touch.bytes[off] : detail && detail.page_id === st.pageId ? detail.bytes[addr] : undefined;
    return { addr, active, value };
  });
  const firstActive = cells.findIndex((c) => c.active);
  const reg = touch?.reg ? st.regs.findIndex((r) => r.name === touch.reg) : -1;
  const memColor = touch?.dir === "write" ? "#ffa64d" : "#4da3ff";
  const isMark = st.step?.kind === "mark";

  return (
    <group>
      {/* caption */}
      <Label position={[0, 3.1, 0]} className={`label3d caption${isMark ? " mark" : ""}`}>
        <span className="stepno">
          step {k + 1} / {trace.steps.length}
        </span>
        {st.caption}
      </Label>

      {/* registers */}
      <Label position={[REG_X + 1.0, 2.45, 0]} className="label3d dim">
        registers
      </Label>
      {st.regs.map((r, i) => (
        <group key={r.name} position={regPos(i)}>
          <GlowBox
            size={[1.9, 0.4, 0.3]}
            color={r.changed ? "#9b7bff" : "#1a2130"}
            glow={r.changed ? 0.8 : 0.05}
            topic="registers"
            detail={`${r.name} = ${r.value}`}
            anchor={`reg:${r.name}`}
          />
          <Label position={[0, 0, 0.25]} className="label3d reg">
            {r.name} <b>{r.value > 0xffff ? `0x${r.value.toString(16).toUpperCase()}` : r.value}</b>
          </Label>
        </group>
      ))}

      {/* ALU */}
      <group position={[ALU_X, 0.7, 0]}>
        <mesh ref={alu} rotation={[0, 0, Math.PI]} {...aluBind}>
          <cylinderGeometry args={[1.25, 0.7, 0.9, 4, 1]} />
          <meshStandardMaterial
            color={st.alu ? (st.alu.ok === false ? "#8a3b3b" : "#1fb7c9") : "#1d2a3a"}
            emissive={st.alu ? "#1fb7c9" : "#000000"}
            emissiveIntensity={st.alu ? 0.5 : 0}
            flatShading
          />
        </mesh>
        <Label position={[0, 0.95, 0]} className="label3d dim">
          ALU
        </Label>
        {st.alu && (
          <Label position={[0, -0.05, 0.9]} className="label3d alu">
            {st.alu.expr}
            <b>{st.alu.result}</b>
          </Label>
        )}
      </group>

      {/* memory */}
      <Label position={[0, MEM_Y + 0.65, 0]} className="label3d dim">
        page {st.pageId ?? "?"} memory · addresses {base} … {base + MEM_CELLS - 1}
      </Label>
      {cells.map((c, i) => (
        <group key={c.addr} position={[memX(i), MEM_Y, 0]}>
          <GlowBox
            size={[CELL, CELL, 0.3]}
            color={c.active ? memColor : "#111722"}
            glow={c.active ? 0.9 : 0}
            topic="memory"
            anchor={i === firstActive ? "mem-active" : undefined}
            detail={`address ${c.addr}${c.value === undefined ? "" : ` = 0x${hex8(c.value)}`}`}
          />
          <Label position={[0, 0, 0.22]} className={`label3d byte${c.active ? "" : " faint"}`}>
            {c.value === undefined ? "··" : hex8(c.value)}
          </Label>
          {(i % 4 === 0 || c.active) && (
            <Label position={[0, -0.42, 0]} className="label3d cap">
              {c.addr}
            </Label>
          )}
        </group>
      ))}
      {touch && touch.bytes.length > MEM_CELLS && (
        <Label position={[memX(MEM_CELLS - 1) + 0.6, MEM_Y, 0]} className="label3d dim">
          +{touch.bytes.length - MEM_CELLS}
        </Label>
      )}

      {/* data path between a register and memory */}
      {reg >= 0 && firstActive >= 0 && (
        <Line
          points={[
            [regPos(reg)[0], regPos(reg)[1] - 0.2, 0],
            [regPos(reg)[0], MEM_Y + 0.9, 0],
            [memX(firstActive), MEM_Y + 0.9, 0],
            [memX(firstActive), MEM_Y + 0.25, 0],
          ]}
          color={memColor}
          lineWidth={2.5}
        />
      )}
      {touch && !touch.reg && firstActive >= 0 && (
        <Line
          points={[
            [ALU_X, 0.25, 0],
            [memX(firstActive), MEM_Y + 0.25, 0],
          ]}
          color={memColor}
          lineWidth={2.5}
        />
      )}
    </group>
  );
}
