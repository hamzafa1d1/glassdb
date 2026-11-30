// Small building blocks shared by the level scenes.

import { Html } from "@react-three/drei";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useRef, useState, type ReactNode } from "react";
import type { Mesh, MeshStandardMaterial } from "three";

import { pageOf, type EngineEvent } from "../engine/types";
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

/** Pointer-cursor and hover state for clickable meshes. */
export function useHover() {
  const [hovered, setHovered] = useState(false);
  return {
    hovered,
    bind: {
      onPointerOver: (e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation();
        setHovered(true);
        document.body.style.cursor = "pointer";
      },
      onPointerOut: () => {
        setHovered(false);
        document.body.style.cursor = "";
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
}: {
  size: [number, number, number];
  position?: [number, number, number];
  color: string;
  glow?: number;
  opacity?: number;
  onClick?: () => void;
  hoverable?: boolean;
}) {
  const ref = useRef<Mesh>(null);
  const { hovered, bind } = useHover();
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
        onClick &&
        ((e) => {
          e.stopPropagation();
          document.body.style.cursor = "";
          onClick();
        })
      }
      {...(hoverable || onClick ? bind : {})}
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
