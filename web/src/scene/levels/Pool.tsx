// Level 1: the buffer pool. Frames sit around a clock face; the hand is the
// clock eviction algorithm's pointer. The disk is the shelf underneath, and
// pages travel between the two on misses, evictions and flushes.

import { Edges, Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import type { Group, Mesh, MeshStandardMaterial } from "three";

import { useAnchor } from "../../guide/anchors";
import type { VFrame } from "../../model/pool";
import { useDb } from "../../store";
import { GlowBox, Label, useHover } from "../common";

const pageHue = (id: number) => `hsl(${(id * 67 + 200) % 360}, 65%, 58%)`;

export function poolRadius(n: number) {
  return Math.max(2.1, n * 0.42);
}

/** Frame i sits at clock position i, starting at 12 o'clock and going clockwise. */
function frameAngle(i: number, n: number) {
  return Math.PI / 2 - (i / n) * Math.PI * 2;
}

export function framePos(i: number, n: number): [number, number, number] {
  const r = poolRadius(n);
  const a = frameAngle(i, n);
  return [Math.cos(a) * r, Math.sin(a) * r, 0];
}

const SHELF_GAP = 0.75;
export const shelfY = (n: number) => -poolRadius(n) - 1.9;
export const shelfX = (id: number, count: number) => (id - (count - 1) / 2) * SHELF_GAP;

function FrameBox({ i, n, f }: { i: number; n: number; f: VFrame }) {
  const go = useDb((s) => s.go);
  const current = useDb((s) => s.current);
  const checking = useDb((s) => s.pool.checking);
  const ref = useRef<Group>(null);
  useAnchor(`frame:${i}`, ref);
  const [x, y] = framePos(i, n);
  const evFrame = current && "frame" in current ? current.frame : null;
  const here = evFrame === i;
  const flash =
    here && current
      ? current.type === "BufferHit"
        ? "#5effa8"
        : current.type === "PageLoaded"
          ? "#4da3ff"
          : current.type === "PageEvicted"
            ? "#ff6b6b"
            : current.type === "ClockCheck"
              ? current.outcome === "victim"
                ? "#ff6b6b"
                : current.outcome === "pinned"
                  ? "#c38bff"
                  : "#ffd84d"
              : current.type === "FrameDirtied" || current.type === "FrameFlushed"
                ? "#ffa64d"
                : undefined
      : undefined;
  const detail = f.pageId === null ? `frame ${i}: empty` : `frame ${i}: page ${f.pageId}${f.dirty ? ", dirty" : ", clean"}${f.pins ? `, pinned ×${f.pins}` : ""}, reference bit ${f.ref ? 1 : 0}`;

  return (
    <group ref={ref} position={[x, y, 0]}>
      {/* the frame itself */}
      <mesh>
        <boxGeometry args={[1.08, 1.28, 0.48]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        <Edges color={flash ?? (checking === i ? "#ffd84d" : f.pageId === null ? "#3f5f75" : "#6ef3ff")} />
      </mesh>
      <GlowBox
        size={[1.05, 1.25, 0.45]}
        color={flash ?? (checking === i ? "#ffd84d" : "#1c2b40")}
        glow={flash ? 0.9 : checking === i ? 0.4 : 0.1}
        opacity={0.45}
        topic={f.pageId === null ? "empty_frame" : "frame"}
        detail={detail}
        onClick={f.pageId !== null ? () => go({ level: "page", pageId: f.pageId! }) : undefined}
      />
      {/* the page it holds */}
      {f.pageId !== null && (
        <GlowBox
          size={[0.7, 0.95, 0.3]}
          color={pageHue(f.pageId)}
          glow={f.dirty ? 0.9 : 0.15}
          topic={f.dirty ? "dirty_frame" : "frame"}
          detail={detail}
          onClick={() => go({ level: "page", pageId: f.pageId! })}
        />
      )}
      {f.dirty && (
        <mesh>
          <boxGeometry args={[1.12, 1.32, 0.5]} />
          <meshBasicMaterial color="#ffa64d" wireframe />
        </mesh>
      )}
      {/* reference bit */}
      <GlowBox
        size={[0.16, 0.16, 0.16]}
        position={[0.38, 0.75, 0.2]}
        color={f.ref ? "#6ef3ff" : "#273142"}
        glow={f.ref ? 1 : 0}
        topic="ref_bit"
        detail={`reference bit = ${f.ref ? 1 : 0}`}
      />
      {/* pins */}
      {Array.from({ length: Math.min(f.pins, 4) }, (_, k) => (
        <GlowBox key={k} size={[0.08, 0.3, 0.08]} position={[-0.36 + k * 0.14, 0.82, 0.2]} color="#c38bff" glow={0.8} topic="pin" detail={`pinned ×${f.pins}`} />
      ))}
      <Label position={[0, -0.88, 0]} className="label3d cap">
        frame {i}
      </Label>
      <Label position={[0, 0, 0.3]} className="label3d framepage">
        {f.pageId === null ? <span className="empty">empty</span> : <b>p{f.pageId}</b>}
        {f.dirty && <i>dirty</i>}
      </Label>
    </group>
  );
}

function ClockHand({ n }: { n: number }) {
  const hand = useDb((s) => s.pool.hand);
  const checking = useDb((s) => s.pool.checking);
  const group = useRef<Group>(null);
  const tip = useRef<Mesh>(null);
  useAnchor("clock", tip);
  const { bind } = useHover("clock_hand", `pointing at frame ${checking ?? hand}`, false);
  const r = poolRadius(n) - 0.75;
  useFrame((_, dt) => {
    const g = group.current;
    if (!g) return;
    const target = frameAngle(checking ?? hand, n) - Math.PI / 2;
    // rotate the short way round, clockwise preferred
    let d = target - g.rotation.z;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    g.rotation.z += d * (1 - Math.exp(-dt * 8));
  });
  return (
    <group ref={group}>
      <mesh position={[0, r / 2, 0.05]} {...bind}>
        <boxGeometry args={[0.09, r, 0.06]} />
        <meshStandardMaterial color="#ffd84d" emissive="#ffd84d" emissiveIntensity={0.8} />
      </mesh>
      <mesh ref={tip} position={[0, r, 0.05]} rotation={[0, 0, Math.PI]}>
        <coneGeometry args={[0.14, 0.3, 3]} />
        <meshStandardMaterial color="#ffd84d" emissive="#ffd84d" emissiveIntensity={0.8} />
      </mesh>
    </group>
  );
}

function Hub() {
  const ref = useRef<Mesh>(null);
  useAnchor("pool", ref);
  const { bind } = useHover("pool", undefined, false);
  useFrame((state) => {
    const m = ref.current;
    if (!m) return;
    const busy = useDb.getState().queue.length > 0;
    (m.material as MeshStandardMaterial).emissiveIntensity = busy ? 0.7 + Math.sin(state.clock.elapsedTime * 8) * 0.2 : 0.4;
  });
  return (
    <mesh ref={ref} {...bind}>
      <sphereGeometry args={[0.28, 24, 16]} />
      <meshStandardMaterial color="#9b7bff" emissive="#9b7bff" emissiveIntensity={0.4} />
    </mesh>
  );
}

function Shelf({ n }: { n: number }) {
  const pages = useDb((s) => s.pages);
  const frames = useDb((s) => s.pool.frames);
  const go = useDb((s) => s.go);
  const ids = Object.keys(pages)
    .map(Number)
    .sort((a, b) => a - b);
  const y = shelfY(n);
  const width = Math.max(ids.length, 1) * SHELF_GAP + 0.6;
  const platform = useRef<Mesh>(null);
  useAnchor("disk", platform);
  const { bind, explain } = useHover("disk", `${ids.length} pages on disk`, true);
  return (
    <group>
      <mesh
        ref={platform}
        position={[0, y - 0.42, 0]}
        {...bind}
        onClick={(e) => {
          e.stopPropagation();
          if (explain(e)) return;
          document.body.style.cursor = "";
          go({ level: "disk" });
        }}
      >
        <boxGeometry args={[width, 0.08, 0.9]} />
        <meshStandardMaterial color="#0a0f16" />
        <Edges color="#3f7f95" />
      </mesh>
      {ids.map((id) => (
        <ShelfPage key={id} id={id} x={shelfX(id, ids.length)} y={y} cachedIn={frames.findIndex((f) => f.pageId === id)} />
      ))}
      <Label position={[0, y - 0.8, 0]} className="label3d dim">
        disk · {ids.length} page{ids.length === 1 ? "" : "s"} · lit = currently in a frame
      </Label>
    </group>
  );
}

function ShelfPage({ id, x, y, cachedIn }: { id: number; x: number; y: number; cachedIn: number }) {
  const ref = useRef<Group>(null);
  useAnchor(`page:${id}`, ref);
  return (
    <group ref={ref} position={[x, y, 0]}>
      <GlowBox
        size={[0.5, 0.7, 0.3]}
        color={cachedIn >= 0 ? pageHue(id) : "#273142"}
        glow={cachedIn >= 0 ? 0.35 : 0}
        topic="page"
        detail={`page ${id} on disk${cachedIn >= 0 ? `, also in frame ${cachedIn}` : ", not in memory"}`}
      />
      <Label position={[0, 0, 0.2]} className="label3d cap">
        {id}
      </Label>
    </group>
  );
}

/** A page travelling between the disk shelf and a frame. */
function Transfer({ n }: { n: number }) {
  const ref = useRef<Mesh>(null);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const { current, currentAt, speedMs, pages } = useDb.getState();
    const count = Object.keys(pages).length;
    let from: [number, number, number] | null = null;
    let to: [number, number, number] | null = null;
    let color = "#4da3ff";
    if (current?.type === "PageLoaded") {
      from = [shelfX(current.page_id, count), shelfY(n), 0];
      to = framePos(current.frame, n);
    } else if ((current?.type === "PageEvicted" && current.dirty) || current?.type === "FrameFlushed") {
      from = framePos(current.frame, n);
      to = [shelfX(current.page_id, count), shelfY(n), 0];
      color = "#ffa64d";
    }
    if (!from || !to) {
      m.visible = false;
      return;
    }
    const t = Math.min((performance.now() - currentAt) / Math.max(speedMs * 0.9, 1), 1);
    m.visible = t < 1;
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    m.position.set(from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e, 0.6 + Math.sin(Math.PI * e) * 0.8);
    (m.material as MeshStandardMaterial).color.set(color);
    (m.material as MeshStandardMaterial).emissive.set(color);
  });
  return (
    <mesh ref={ref} visible={false}>
      <boxGeometry args={[0.5, 0.65, 0.12]} />
      <meshStandardMaterial color="#4da3ff" emissive="#4da3ff" emissiveIntensity={0.7} />
    </mesh>
  );
}

export function PoolLevel() {
  const pool = useDb((s) => s.pool);
  const n = pool.frames.length;
  const r = poolRadius(n);
  const total = pool.stats.hits + pool.stats.misses;
  return (
    <group>
      {/* clock face ring */}
      <Line
        points={Array.from({ length: 97 }, (_, k) => {
          const a = (k / 96) * Math.PI * 2;
          return [Math.cos(a) * (r - 0.75), Math.sin(a) * (r - 0.75), -0.05] as [number, number, number];
        })}
        color="#3f7f95"
        lineWidth={1}
        transparent
        opacity={0.5}
      />
      <Hub />
      <ClockHand n={n} />
      {pool.frames.map((f, i) => (
        <FrameBox key={i} i={i} n={n} f={f} />
      ))}
      <Label position={[0, r + 1.25, 0]} className="label3d title">
        <b>Buffer pool · {n} frames</b>
        <span>
          hit rate {total ? Math.round((pool.stats.hits * 100) / total) : 0}% · {pool.stats.hits} hits · {pool.stats.misses} misses · {pool.stats.evictions} evictions
        </span>
      </Label>
      <Shelf n={n} />
      <Transfer n={n} />
    </group>
  );
}
