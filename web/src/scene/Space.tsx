// The backdrop: stars, two nebulas, a banded planet with a ring and a small moon.
// Everything is generated in code (canvas textures), no image files.

import { Stars } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import { AdditiveBlending, CanvasTexture, DoubleSide, SRGBColorSpace, type Group } from "three";

/** Small deterministic random generator, so the planets look the same on every visit. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

function bandedTexture(colors: string[], seed: number) {
  const r = rng(seed);
  return canvasTexture(512, 256, (g) => {
    let y = 0;
    while (y < 256) {
      const h = 6 + r() * 26;
      g.fillStyle = colors[Math.floor(r() * colors.length)];
      g.fillRect(0, y, 512, h + 1);
      y += h;
    }
    // soft turbulence
    for (let i = 0; i < 900; i++) {
      g.fillStyle = `rgba(255,255,255,${r() * 0.05})`;
      g.fillRect(r() * 512, r() * 256, 20 + r() * 60, 1 + r() * 2);
    }
  });
}

function glowTexture(color: string) {
  return canvasTexture(256, 256, (g) => {
    const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, color);
    grad.addColorStop(0.35, color.replace(/[\d.]+\)$/, "0.25)"));
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
  });
}

function ringTexture() {
  const r = rng(7);
  return canvasTexture(512, 8, (g) => {
    for (let x = 0; x < 512; x++) {
      const a = (0.15 + r() * 0.5) * Math.sin((x / 512) * Math.PI);
      g.fillStyle = `rgba(${200 + r() * 40},${180 + r() * 40},${255},${a})`;
      g.fillRect(x, 0, 1, 8);
    }
  });
}

function Nebula({ position, color, size }: { position: [number, number, number]; color: string; size: number }) {
  const map = useMemo(() => glowTexture(color), [color]);
  return (
    <sprite position={position} scale={[size, size, 1]}>
      <spriteMaterial map={map} blending={AdditiveBlending} depthWrite={false} transparent fog={false} />
    </sprite>
  );
}

function Planet({
  position,
  radius,
  colors,
  seed,
  ring = false,
  spin = 0.02,
}: {
  position: [number, number, number];
  radius: number;
  colors: string[];
  seed: number;
  ring?: boolean;
  spin?: number;
}) {
  const map = useMemo(() => bandedTexture(colors, seed), [colors, seed]);
  const ringMap = useMemo(() => (ring ? ringTexture() : null), [ring]);
  const ref = useRef<Group>(null);
  useFrame((_, dt) => {
    if (ref.current) ref.current.rotation.y += dt * spin;
  });
  return (
    <group position={position} rotation={[0.35, 0, 0.25]}>
      <group ref={ref}>
        <mesh>
          <sphereGeometry args={[radius, 48, 32]} />
          <meshStandardMaterial map={map} roughness={0.9} fog={false} />
        </mesh>
      </group>
      {/* atmosphere glow */}
      <mesh scale={1.08}>
        <sphereGeometry args={[radius, 32, 16]} />
        <meshBasicMaterial color={colors[0]} transparent opacity={0.08} blending={AdditiveBlending} fog={false} depthWrite={false} />
      </mesh>
      {ringMap && (
        <mesh rotation={[Math.PI / 2.3, 0, 0]}>
          <ringGeometry args={[radius * 1.35, radius * 2.1, 96]} />
          <meshBasicMaterial map={ringMap} transparent side={DoubleSide} fog={false} depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}

export function Space() {
  const sky = useRef<Group>(null);
  useFrame((_, dt) => {
    if (sky.current) sky.current.rotation.y += dt * 0.004;
  });
  return (
    <group ref={sky}>
      <Stars radius={140} depth={80} count={7000} factor={5} saturation={0.5} fade speed={0.5} />
      <Nebula position={[-90, 30, -150]} color="rgba(150,70,255,0.55)" size={170} />
      <Nebula position={[110, -25, -170]} color="rgba(0,190,255,0.45)" size={150} />
      <Nebula position={[20, 70, -190]} color="rgba(255,90,170,0.25)" size={120} />
      <Planet position={[-100, 38, -180]} radius={15} colors={["#e9a66b", "#c4744a", "#8a4b3c", "#f3d2a2", "#6b3a4a"]} seed={3} ring />
      <Planet position={[120, 50, -200]} radius={7} colors={["#7fd3ff", "#3a7bd5", "#1d3f8a", "#b8ecff"]} seed={11} spin={0.04} />
      <Planet position={[70, 26, -130]} radius={2.4} colors={["#b9b3c9", "#8c87a0", "#6d6880"]} seed={5} spin={0.06} />
      {/* a distant sun lighting the planets from the side */}
      <directionalLight position={[120, 60, 40]} intensity={0.9} color="#fff1dc" />
    </group>
  );
}
