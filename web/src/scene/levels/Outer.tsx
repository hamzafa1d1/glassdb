// Levels 0 and 1: the database as one object, then the disk full of pages.

import { Edges } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import type { Mesh, MeshStandardMaterial } from "three";

import { slotCount, type VPage } from "../../model/visual";
import { useDb } from "../../store";
import { useAnchor } from "../../guide/anchors";
import { FLASH, GlowBox, isTouch, Label, useFlash, useHover } from "../common";

const PAGE_CAPACITY = 8192 - 24;

function EngineCore({ position, size = 0.4 }: { position: [number, number, number]; size?: number }) {
  const ref = useRef<Mesh>(null);
  useAnchor("engine", ref);
  const { bind } = useHover("engine", undefined, false);
  useFrame((state, dt) => {
    const m = ref.current;
    if (!m) return;
    const { queue, current, currentAt, speedMs } = useDb.getState();
    m.rotation.y += dt * (queue.length > 0 ? 1.8 : 0.3);
    const busy = current && performance.now() - currentAt < speedMs;
    const mat = m.material as MeshStandardMaterial;
    const target = busy ? 0.9 + Math.sin(state.clock.elapsedTime * 10) * 0.2 : 0.3;
    mat.emissiveIntensity += (target - mat.emissiveIntensity) * (1 - Math.exp(-dt * 6));
  });
  return (
    <mesh ref={ref} position={position} {...bind}>
      <icosahedronGeometry args={[size, 1]} />
      <meshStandardMaterial color="#9b7bff" emissive="#9b7bff" emissiveIntensity={0.3} flatShading />
    </mesh>
  );
}

const usedPct = (p: VPage) => Math.round((1 - p.freeSpace / PAGE_CAPACITY) * 100);

// ----- Level 0: the database ------------------------------------------------------

export function DbLevel() {
  const pages = useDb((s) => s.pages);
  const go = useDb((s) => s.go);
  const { hovered, bind, explain } = useHover("db");
  const box = useRef<Mesh>(null);
  useAnchor("db", box);
  const list = Object.values(pages);
  const rows = list.reduce((n, p) => n + p.slots.filter((s) => s.live).length, 0);
  const shown = Math.min(list.length, 10);

  return (
    <group>
      <mesh
        ref={box}
        position={[0, 1.6, 0]}
        {...bind}
        onClick={(e) => {
          e.stopPropagation();
          if (explain(e)) return;
          document.body.style.cursor = "";
          go({ level: "pool" });
        }}
      >
        <boxGeometry args={[2.6, 3.2, 2.6]} />
        <meshStandardMaterial color="#0f1a24" transparent opacity={hovered ? 0.3 : 0.16} depthWrite={false} />
        <Edges color={hovered ? "#ffffff" : "#6ef3ff"} />
      </mesh>
      <EngineCore position={[0, 2.35, 0]} size={0.45} />
      {Array.from({ length: shown }, (_, i) => (
        <GlowBox key={i} size={[1.6, 0.07, 1.2]} position={[0, 0.25 + i * 0.1, 0]} color="#7a5cff" glow={0.25} topic="page" />
      ))}
      <Label position={[0, 3.75, 0]} className="label3d title">
        <b>GlassDB</b>
        <span>
          {list.length} page{list.length === 1 ? "" : "s"} · {rows} row{rows === 1 ? "" : "s"} · {list.length * 8} KB
        </span>
      </Label>
      <Label position={[0, -0.45, 0]} className="label3d hint">
        an engine (top), a memory cache and its pages (bottom) · {isTouch() ? "tap twice" : "click"} to open
      </Label>
    </group>
  );
}

// ----- Level 1: the disk -----------------------------------------------------------

export const DISK_SPACING = 1.9;
const BOX_W = 1.2;
const BOX_H = 3;
const BOX_D = 0.6;

function PageBox({ page, x }: { page: VPage; x: number }) {
  const go = useDb((s) => s.go);
  const flash = useFlash(page.pageId);
  const { hovered, bind, explain } = useHover("page", `page ${page.pageId}: ${usedPct(page)}% used, starts at byte ${page.pageId * 8192} of the file`);
  const pct = usedPct(page);
  const fillH = Math.max((pct / 100) * (BOX_H - 0.2), 0.02);
  const broken = !page.checksumOk || !page.valid;
  const live = page.slots.filter((s) => s.live).length;
  const frame = useDb((s) => s.pool.frames.findIndex((f) => f.pageId === page.pageId));
  const dirty = useDb((s) => s.pool.frames.some((f) => f.pageId === page.pageId && f.dirty));
  const shell = useRef<Mesh>(null);
  useAnchor(`page:${page.pageId}`, shell);

  return (
    <group position={[x, 0, 0]}>
      <mesh
        ref={shell}
        position={[0, BOX_H / 2, 0]}
        {...bind}
        onClick={(e) => {
          e.stopPropagation();
          if (explain(e)) return;
          document.body.style.cursor = "";
          go({ level: "page", pageId: page.pageId });
        }}
      >
        <boxGeometry args={[BOX_W, BOX_H, BOX_D]} />
        <meshStandardMaterial
          color={broken ? "#3a1010" : "#0f1a24"}
          emissive={flash ?? "#000000"}
          emissiveIntensity={flash ? 0.8 : 0}
          transparent
          opacity={hovered ? 0.35 : 0.2}
          depthWrite={false}
        />
        <Edges color={broken ? "#ff4d4d" : hovered ? "#ffffff" : "#3f7f95"} />
      </mesh>
      {/* header strip */}
      <GlowBox size={[BOX_W - 0.08, 0.12, BOX_D - 0.08]} position={[0, BOX_H - 0.1, 0]} color="#6c7cff" topic="header" anchor={`header:${page.pageId}`} />
      {/* used space, filling from the bottom */}
      <GlowBox
        size={[BOX_W - 0.12, fillH, BOX_D - 0.12]}
        position={[0, 0.05 + fillH / 2, 0]}
        color={pct > 90 ? "#c2662d" : "#2fc4d6"}
        glow={flash ? 0.8 : 0.1}
      />
      <Label position={[0, BOX_H + 0.45, 0]} className={`label3d${broken ? " bad" : ""}`}>
        <b>page {page.pageId}</b>
        <span>
          {live}/{slotCount(page)} rows · {pct}%
        </span>
        <span className={dirty ? "cache dirty" : frame >= 0 ? "cache" : "cache off"}>
          {frame >= 0 ? `in frame ${frame}${dirty ? " · dirty" : ""}` : "not in memory"}
        </span>
      </Label>
    </group>
  );
}

/** An 8 KB block flying between the engine and a page on every read and write. */
function IoPacket({ engineY }: { engineY: number }) {
  const ref = useRef<Mesh>(null);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const { current, currentAt, speedMs, pages } = useDb.getState();
    if (!current || (current.type !== "PageRead" && current.type !== "PageWritten")) {
      m.visible = false;
      return;
    }
    const t = Math.min((performance.now() - currentAt) / Math.max(speedMs * 0.85, 1), 1);
    m.visible = t < 1;
    const n = Object.keys(pages).length;
    const ex = ((n - 1) * DISK_SPACING) / 2;
    const px = current.page_id * DISK_SPACING;
    const [a, b] =
      current.type === "PageRead"
        ? [[px, BOX_H, 0], [ex, engineY, 0]]
        : [[ex, engineY, 0], [px, BOX_H, 0]];
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    m.position.set(a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e + Math.sin(Math.PI * e) * 0.5, 0);
    m.rotation.set(t * 4, t * 6, 0);
    (m.material as MeshStandardMaterial).color.set(FLASH[current.type] ?? "#ffffff");
  });
  return (
    <mesh ref={ref} visible={false}>
      <boxGeometry args={[0.3, 0.4, 0.12]} />
      <meshStandardMaterial color="#4da3ff" emissive="#ffffff" emissiveIntensity={0.3} />
    </mesh>
  );
}

export function DiskLevel() {
  const pages = useDb((s) => s.pages);
  const storage = useDb((s) => s.storage);
  const list = Object.values(pages).sort((a, b) => a.pageId - b.pageId);
  const n = Math.max(list.length, 1);
  const cx = ((n - 1) * DISK_SPACING) / 2;
  const engineY = BOX_H + 1.7;
  const platform = useRef<Mesh>(null);
  useAnchor("disk", platform);
  const { bind: diskBind } = useHover("disk", `${list.length} pages = ${list.length * 8192} bytes`, false);

  return (
    <group>
      <EngineCore position={[cx, engineY, 0]} size={0.32} />
      <Label position={[cx, engineY + 0.6, 0]} className="label3d dim">
        engine
      </Label>
      <IoPacket engineY={engineY} />
      <mesh ref={platform} position={[cx, -0.06, 0]} {...diskBind}>
        <boxGeometry args={[n * DISK_SPACING + 0.4, 0.1, BOX_D + 1]} />
        <meshStandardMaterial color="#0a0f16" />
      </mesh>
      <Label position={[cx, -0.5, BOX_D / 2 + 0.5]} className="label3d dim">
        disk file ({storage}) · {list.length} × 8 KB
      </Label>
      {list.map((p) => (
        <PageBox key={p.pageId} page={p} x={p.pageId * DISK_SPACING} />
      ))}
      {list.length === 0 && (
        <Label position={[0, 1.5, 0]} className="label3d hint">
          The disk is empty. Try <code>insert hello</code>.
        </Label>
      )}
    </group>
  );
}
