// One 8 KB page drawn as a glass box: header on top, slot array below it,
// free space in the middle, tuples packed at the bottom.

import { Edges, Html, Line } from "@react-three/drei";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useMemo, useRef, useState } from "react";
import type { Mesh, MeshStandardMaterial } from "three";

import { describeEvent, pageOf, slotOf } from "../engine/types";
import { slotCount, type VPage } from "../model/visual";
import { useAnchor } from "../guide/anchors";
import type { TopicId } from "../guide/topics";
import { useDb } from "../store";
import { tapToExplain } from "./common";
import { depthOfByte, layoutPage, PAGE_D, PAGE_H, PAGE_W, slotColor, type Band, type TupleBand } from "./layout";

const yOf = (d: number) => PAGE_H - d;

const FLASH: Record<string, string> = {
  PageRead: "#4da3ff",
  PageWritten: "#ffa64d",
  PageAllocated: "#4dff9a",
  PageFull: "#ffd84d",
  ChecksumFailed: "#ff4d4d",
  PageCorrupted: "#ff4d4d",
  PageCompacted: "#b38cff",
};

/** A box that glides to its target band, so moves (compaction) are visible. */
function AnimatedBand({
  band,
  width,
  depth,
  color,
  opacity = 1,
  highlight = 0,
  onClick,
  onHover,
  topic,
  detail,
  anchor,
}: {
  band: Band;
  width: number;
  depth: number;
  color: string;
  opacity?: number;
  highlight?: number;
  onClick?: (e: ThreeEvent<MouseEvent>) => void;
  onHover?: (over: boolean) => void;
  topic?: TopicId;
  detail?: string;
  anchor?: string;
}) {
  const ref = useRef<Mesh>(null);
  useAnchor(anchor, ref);
  const targetY = yOf((band.d0 + band.d1) / 2);
  const targetH = Math.max(band.d1 - band.d0 - 0.006, 0.002);
  useFrame((_, dt) => {
    const m = ref.current;
    if (!m) return;
    const a = 1 - Math.exp(-dt * 10);
    m.position.y += (targetY - m.position.y) * a;
    m.scale.y += (targetH - m.scale.y) * a;
    const mat = m.material as MeshStandardMaterial;
    mat.emissiveIntensity += (highlight - mat.emissiveIntensity) * a;
  });
  return (
    <mesh
      ref={ref}
      position={[0, targetY, 0]}
      scale={[1, targetH, 1]}
      onClick={
        onClick || topic
          ? (e) => {
              e.stopPropagation();
              if (tapToExplain(e, topic, detail)) return;
              onClick?.(e);
            }
          : undefined
      }
      onPointerOver={
        onHover || topic
          ? (e) => {
              e.stopPropagation();
              onHover?.(true);
              if (topic) useDb.getState().setHover(topic, detail, e.object);
            }
          : undefined
      }
      onPointerOut={
        onHover || topic
          ? () => {
              onHover?.(false);
              if (topic && useDb.getState().hover?.topic === topic) useDb.getState().setHover(null);
            }
          : undefined
      }
    >
      <boxGeometry args={[width, 1, depth]} />
      <meshStandardMaterial
        color={color}
        emissive={color}
        emissiveIntensity={0}
        transparent={opacity < 1}
        opacity={opacity}
        roughness={0.5}
      />
    </mesh>
  );
}

export function PageBlock({
  page,
  x,
  selectedSlot = null,
  onSlot,
  onHeader,
}: {
  page: VPage;
  x: number;
  selectedSlot?: number | null;
  onSlot?: (slot: number) => void;
  onHeader?: () => void;
}) {
  const scaleMode = useDb((s) => s.scaleMode);
  const current = useDb((s) => s.current);
  const [hovered, setHovered] = useState<number | null>(null);
  const hover = (v: number | null) => {
    setHovered(v);
    document.body.style.cursor = v === null ? "" : "pointer";
  };
  const glass = useRef<MeshStandardMaterial>(null);
  const shell = useRef<Mesh>(null);
  useAnchor(`page:${page.pageId}`, shell);

  const layout = useMemo(() => layoutPage(page, scaleMode), [page, scaleMode]);
  const isCurrent = current !== null && pageOf(current) === page.pageId;
  const curSlot = isCurrent && current ? slotOf(current) : null;
  const isSelected = selectedSlot !== null;
  const flash = isCurrent && current ? FLASH[current.type] : undefined;

  useFrame((_, dt) => {
    const m = glass.current;
    if (!m) return;
    const target = flash ? 0.9 : 0;
    m.emissiveIntensity += (target - m.emissiveIntensity) * (1 - Math.exp(-dt * 8));
    if (flash) m.emissive.set(flash);
  });

  const broken = !page.checksumOk || !page.valid;
  const edge = broken ? "#ff4d4d" : isSelected ? "#ffffff" : "#3f7f95";
  const selSlot = selectedSlot;
  const pointerSlot = curSlot ?? selSlot ?? hovered;
  const slotBand = layout.slots.find((s) => s.slot === pointerSlot);
  const tupleBand = layout.segments.find((s): s is TupleBand => s.kind === "tuple" && s.slot === pointerSlot);
  const hoveredTuple = layout.segments.find((s): s is TupleBand => s.kind === "tuple" && s.slot === hovered);
  const corruptAt =
    isCurrent && current?.type === "PageCorrupted" ? depthOfByte(layout, page, current.byte_offset) : null;
  const usedPct = Math.round((1 - page.freeSpace / 8168) * 100);

  return (
    <group position={[x, 0, 0]}>
      {/* the page itself */}
      <mesh ref={shell} position={[0, PAGE_H / 2, 0]}>
        <boxGeometry args={[PAGE_W + 0.08, PAGE_H + 0.08, PAGE_D + 0.08]} />
        <meshStandardMaterial
          ref={glass}
          color={broken ? "#3a1010" : "#0f1a24"}
          emissive="#000000"
          transparent
          opacity={0.18}
          depthWrite={false}
        />
        <Edges color={edge} />
      </mesh>

      {/* header (24 bytes) */}
      <AnimatedBand
        band={layout.header}
        width={PAGE_W}
        depth={PAGE_D}
        color={broken ? "#ff4d4d" : "#6c7cff"}
        highlight={isCurrent && current?.type === "HeaderUpdated" ? 1.2 : hovered === -1 ? 0.6 : 0}
        onClick={
          onHeader &&
          ((e) => {
            e.stopPropagation();
            document.body.style.cursor = "";
            onHeader();
          })
        }
        onHover={onHeader && ((over) => hover(over ? -1 : null))}
        topic="header"
        detail={`lower = ${page.lower}, upper = ${page.upper}`}
        anchor={`header:${page.pageId}`}
      />

      {/* slot array: one 4-byte entry per tuple */}
      {layout.slots.map((s) => (
        <AnimatedBand
          key={`s${s.slot}`}
          band={s}
          width={PAGE_W * 0.94}
          depth={PAGE_D * 0.9}
          color={s.live ? slotColor(s.slot) : "#3a3f4b"}
          topic="slot_array"
          anchor={`slot:${page.pageId}:${s.slot}`}
          detail={`slot ${s.slot} at byte ${24 + s.slot * 4}: ${s.live ? "live" : "deleted (zeroed)"}`}
          highlight={curSlot === s.slot && current?.type === "SlotAllocated" ? 1.5 : pointerSlot === s.slot ? 0.5 : 0}
        />
      ))}

      {/* free space */}
      <AnimatedBand
        band={layout.free}
        width={PAGE_W * 0.9}
        depth={PAGE_D * 0.8}
        color="#1f8f5a"
        opacity={0.1}
        topic="free_space"
        detail={`${page.upper} − ${page.lower} = ${page.freeSpace} bytes free`}
      />

      {/* tuples and garbage */}
      {layout.segments.map((seg) =>
        seg.kind === "tuple" ? (
          <AnimatedBand
            key={`t${seg.slot}`}
            band={seg}
            width={PAGE_W}
            depth={PAGE_D}
            color={slotColor(seg.slot)}
            highlight={curSlot === seg.slot ? 1.6 : pointerSlot === seg.slot ? 0.6 : 0}
            onClick={
              onSlot &&
              ((e) => {
                e.stopPropagation();
                document.body.style.cursor = "";
                onSlot(seg.slot);
              })
            }
            onHover={(over) => hover(over ? seg.slot : null)}
            topic="row"
            anchor={`row:${page.pageId}:${seg.slot}`}
            detail={`(${page.pageId},${seg.slot}): ${seg.len} bytes at offset ${seg.offset}, "${seg.preview}"`}
          />
        ) : (
          <AnimatedBand
            key={`d${seg.offset}`}
            band={seg}
            width={PAGE_W * 0.98}
            depth={PAGE_D * 0.98}
            color="#5b2b2b"
            opacity={0.85}
            topic="garbage"
            detail={`${seg.len} bytes at offset ${seg.offset}`}
            highlight={isCurrent && current?.type === "TupleDeleted" && current.offset === seg.offset ? 1.2 : 0}
          />
        ),
      )}

      {/* slot → tuple pointer */}
      {slotBand && tupleBand && (
        <Line
          points={[
            [PAGE_W / 2, yOf((slotBand.d0 + slotBand.d1) / 2), 0],
            [PAGE_W / 2 + 0.28, yOf((slotBand.d0 + slotBand.d1) / 2), 0],
            [PAGE_W / 2 + 0.28, yOf((tupleBand.d0 + tupleBand.d1) / 2), 0],
            [PAGE_W / 2, yOf((tupleBand.d0 + tupleBand.d1) / 2), 0],
          ]}
          color={slotColor(tupleBand.slot)}
          lineWidth={2}
        />
      )}

      {/* corrupted byte marker */}
      {corruptAt !== null && (
        <mesh position={[0, yOf(corruptAt), PAGE_D / 2 + 0.05]}>
          <torusGeometry args={[0.22, 0.03, 8, 32]} />
          <meshBasicMaterial color="#ff4d4d" />
        </mesh>
      )}

      {/* labels */}
      <Html zIndexRange={[10, 0]} position={[0, PAGE_H + 0.45, 0]} center className="page-label" pointerEvents="none">
        <div className={broken ? "bad" : ""}>
          <b>page {page.pageId}</b>
          <span>
            {page.valid
              ? `${page.slots.filter((s) => s.live).length}/${slotCount(page)} rows · ${usedPct}%`
              : "unreadable header"}
          </span>
        </div>
      </Html>

      {isCurrent && current && current.type !== "CommandStarted" && current.type !== "CommandFinished" && (
        <Html zIndexRange={[10, 0]} position={[0, PAGE_H + 1.05, 0]} center className="event-bubble" pointerEvents="none">
          <div style={{ borderColor: flash ?? "#8aa0d6" }}>{describeEvent(current)}</div>
        </Html>
      )}

      {hoveredTuple && (
        <Html
          position={[-PAGE_W / 2 - 0.1, yOf((hoveredTuple.d0 + hoveredTuple.d1) / 2), 0]}
          className="tuple-tip"
          pointerEvents="none"
        >
          <div>
            <b>
              ({page.pageId},{hoveredTuple.slot})
            </b>{" "}
            {hoveredTuple.len} B @ {hoveredTuple.offset}
            <br />“{hoveredTuple.preview}”
          </div>
        </Html>
      )}
    </group>
  );
}
