// Small building blocks shared by the level scenes.

import { Html } from "@react-three/drei";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useRef, useState, type ReactNode } from "react";
import type { Mesh, MeshStandardMaterial } from "three";

import { pageOf, type EngineEvent } from "../engine/types";
import { useAnchor } from "../guide/anchors";
import type { TopicId } from "../guide/topics";
import { useDb } from "../store";

export const FLASH: Partial<Record<EngineEvent["type"], string>> = {
  PageRead: "#4da3ff",
  PageWritten: "#ffa64d",
  PageAllocated: "#4dff9a",
  PageFull: "#ffd84d",
  ChecksumFailed: "#ff4d4d",
  PageCorrupted: "#ff4d4d",
  PageCompacted: "#b38cff",
  TupleWritten: "#4dff9a",
  TupleDeleted: "#ff6b6b",
};

/** Colour of the event currently being shown on `pageId`, if any. */
export function useFlash(pageId: number): string | undefined {
  const current = useDb((s) => s.current);
  return current && pageOf(current) === pageId ? FLASH[current.type] : undefined;
}

/** A text label floating in the scene (rendered as HTML, kept under the UI panels). */
export function Label({
  position,
  children,
  className = "label3d",
}: {
  position: [number, number, number];
  children: ReactNode;
  className?: string;
}) {
  return (
    <Html zIndexRange={[10, 0]} position={position} center className={className} pointerEvents="none">
      {children}
    </Html>
  );
}

/** True on phones and tablets, where there is no hover. */
export const isTouch = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

/**
 * Touch screens have no hover, so the first tap on a part asks Glim about it
 * and a second tap on the same part opens it. Returns true if the tap was used
 * to explain (the caller should then do nothing else).
 */
export function tapToExplain(e: ThreeEvent<MouseEvent>, topic?: TopicId, detail?: string): boolean {
  if (!topic || !isTouch()) return false;
  if (useDb.getState().hover?.object === e.object) return false;
  useDb.getState().setHover(topic, detail, e.object);
  return true;
}

/** Hover state for meshes: pointer cursor if clickable, and tells the guide what's under the pointer. */
export function useHover(topic?: TopicId, detail?: string, clickable = true) {
  const [hovered, setHovered] = useState(false);
  return {
    hovered,
    /** For clickable meshes: call first in onClick; if it returns true, stop. */
    explain: (e: ThreeEvent<MouseEvent>) => tapToExplain(e, topic, detail),
    bind: {
      ...(clickable
        ? {}
        : {
            onClick: (e: ThreeEvent<MouseEvent>) => {
              e.stopPropagation();
              tapToExplain(e, topic, detail);
            },
          }),
      onPointerOver: (e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        setHovered(true);
        if (clickable) document.body.style.cursor = "pointer";
        if (topic) useDb.getState().setHover(topic, detail, e.object);
      },
      onPointerOut: () => {
        setHovered(false);
        document.body.style.cursor = "";
        if (topic && useDb.getState().hover?.topic === topic) useDb.getState().setHover(null);
      },
    },
  };
}

/** A box that eases its glow towards `glow` and its colour towards `color`. */
export function GlowBox({
  size,
  position = [0, 0, 0],
  color,
  glow = 0,
  opacity = 1,
  onClick,
  hoverable = false,
  topic,
  detail,
  anchor,
}: {
  size: [number, number, number];
  position?: [number, number, number];
  color: string;
  glow?: number;
  opacity?: number;
  onClick?: () => void;
  hoverable?: boolean;
  topic?: TopicId;
  detail?: string;
  anchor?: string;
}) {
  const ref = useRef<Mesh>(null);
  useAnchor(anchor, ref);
  const { hovered, bind } = useHover(topic, detail, !!onClick);
  useFrame((_, dt) => {
    const mat = ref.current?.material as MeshStandardMaterial | undefined;
    if (!mat) return;
    const target = glow + (hovered ? 0.5 : 0);
    mat.emissiveIntensity += (target - mat.emissiveIntensity) * (1 - Math.exp(-dt * 10));
  });
  return (
    <mesh
      ref={ref}
      position={position}
      onClick={
        onClick || topic
          ? (e) => {
              e.stopPropagation();
              if (tapToExplain(e, topic, detail) || !onClick) return;
              document.body.style.cursor = "";
              onClick();
            }
          : undefined
      }
      {...(hoverable || onClick || topic ? bind : {})}
    >
      <boxGeometry args={size} />
      <meshStandardMaterial
        color={color}
        emissive={color}
        emissiveIntensity={glow}
        transparent={opacity < 1}
        opacity={opacity}
        depthWrite={opacity >= 1}
        roughness={0.5}
      />
    </mesh>
  );
}
