// The 3D world: one scene per zoom level, and a camera that flies between them.

import { OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { Vector3, type PerspectiveCamera } from "three";

import { parent, type Focus } from "../nav";
import { useDb } from "../store";
import { CpuLevel } from "./levels/Cpu";
import { BitLevel, BytesLevel, PageLevel, RowLevel } from "./levels/Inner";
import { DbLevel, DISK_SPACING, DiskLevel } from "./levels/Outer";
import { PoolLevel, poolRadius } from "./levels/Pool";
import { Pointer } from "./Pointer";
import { Space } from "./Space";

interface Shot {
  target: [number, number, number];
  /** Camera position relative to the target. */
  offset: [number, number, number];
  /** Rough width and height of what must stay in view (used on narrow screens). */
  fit?: [number, number];
}

/** Adds the content size each level must keep in view. */
function withFit(f: Focus, shot: Shot, pageCount: number, frames: number): Shot {
  const n = Math.max(pageCount, 1);
  const fit: Record<Focus["level"], [number, number]> = {
    db: [4.2, 5.2],
    pool: [2 * poolRadius(frames) + 1.8, 2 * poolRadius(frames) + 5.6],
    disk: [n * DISK_SPACING + 0.8, 6.8],
    page: [3.6, 5.4],
    row: [6.4, 4.4],
    bytes: [window.innerWidth <= 700 ? 5.4 : 7.5, 6],
    bit: [5.8, 5],
    cpu: [9.5, 6.8],
  };
  return { ...shot, fit: fit[f.level] };
}

function shotFor(f: Focus, pageCount: number, filming: boolean, frames: number): Shot {
  switch (f.level) {
    case "pool": {
      const r = poolRadius(frames);
      return { target: [0, -0.7, 0], offset: [0, 0.4, 8.5 + r * 2.4] };
    }
    case "db":
      return { target: [0, 1.6, 0], offset: [2.2, 1.4, 7.2] };
    case "disk": {
      const n = Math.max(pageCount, 1);
      const dist = Math.max(8.5, n * DISK_SPACING * 1.05);
      return { target: [((n - 1) * DISK_SPACING) / 2, 2.2, 0], offset: [0, 1.6, dist] };
    }
    case "page":
      return filming && window.innerWidth > 700 ? { target: [2.1, 0, 0], offset: [0.4, 0.5, 10.2] } : { target: [0.2, 0, 0], offset: [1.0, 0.9, 8.4] };
    case "row":
      return { target: [-0.5, 0.4, 0], offset: [0, 0.5, 7] };
    case "bytes":
      return { target: [0, 0.4, 0], offset: [0, 0.4, 10.5] };
    case "bit":
      return { target: [0, 0.2, 0], offset: [0, 0.5, 8.6] };
    case "cpu":
      return { target: [-0.6, -0.6, 0], offset: [0, 0.3, 13.5] };
  }
}

/** Flies the camera to the current level's shot whenever the level changes. */
function CameraRig() {
  const focus = useDb((s) => s.focus);
  const pageCount = useDb((s) => Object.keys(s.pages).length);
  const filming = useDb((s) => s.movie !== null);
  const frames = useDb((s) => s.pool.frames.length);
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as { target: Vector3; update(): void } | null;
  const aspectKey = useThree((s) => Math.round((s.size.width / Math.max(s.size.height, 1)) * 10));
  const flight = useRef<{ t: number; fromPos: Vector3; fromTarget: Vector3; toPos: Vector3; toTarget: Vector3 } | null>(null);
  const key = JSON.stringify(focus) + (focus.level === "disk" ? pageCount : "") + (focus.level === "page" && filming ? "film" : "") + (focus.level === "pool" ? frames : "");

  useEffect(() => {
    if (!controls) return;
    const shot = withFit(focus, shotFor(focus, pageCount, filming, frames), pageCount, frames);
    const toTarget = new Vector3(...shot.target);
    const offset = new Vector3(...shot.offset);
    // On narrow (portrait) screens, back off until the level's content fits across.
    const cam = camera as PerspectiveCamera;
    if (shot.fit && cam.aspect < 1.2) {
      const t = Math.tan((cam.fov * Math.PI) / 360);
      const need = Math.max(shot.fit[1] / (2 * t), shot.fit[0] / (2 * t * cam.aspect)) * 1.05;
      if (need > offset.length()) offset.setLength(need);
    }
    flight.current = {
      t: 0,
      fromPos: camera.position.clone(),
      fromTarget: controls.target.clone(),
      toPos: toTarget.clone().add(offset),
      toTarget,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, controls, aspectKey]);

  useFrame((_, dt) => {
    const f = flight.current;
    if (!f || !controls) return;
    f.t = Math.min(f.t + dt / 0.7, 1);
    const e = 1 - (1 - f.t) ** 3;
    camera.position.lerpVectors(f.fromPos, f.toPos, e);
    controls.target.lerpVectors(f.fromTarget, f.toTarget, e);
    controls.update();
    if (f.t >= 1) flight.current = null;
  });
  return null;
}

/** Shifts the picture left so the context card on the right doesn't cover it. */
function ViewShift() {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  useEffect(() => {
    // Desktop: move the picture left of the card. Phone: move it up, clear of the bottom controls.
    const shiftX = size.width > 900 ? 175 : 0;
    const shiftY = size.width <= 700 ? 70 : 0;
    camera.setViewOffset(size.width, size.height, shiftX, shiftY, size.width, size.height);
    camera.updateProjectionMatrix();
  }, [camera, size.width, size.height]);
  return null;
}

function Level() {
  const focus = useDb((s) => s.focus);
  switch (focus.level) {
    case "db":
      return <DbLevel />;
    case "pool":
      return <PoolLevel />;
    case "disk":
      return <DiskLevel />;
    case "page":
      return <PageLevel pageId={focus.pageId} />;
    case "row":
      return <RowLevel pageId={focus.pageId} slot={focus.slot} />;
    case "bytes":
      return <BytesLevel pageId={focus.pageId} slot={focus.slot} />;
    case "bit":
      return <BitLevel pageId={focus.pageId} addr={focus.addr} />;
    case "cpu":
      return <CpuLevel />;
  }
}

export function World() {
  const go = useDb((s) => s.go);
  const outer = useDb((s) => s.focus.level === "db" || s.focus.level === "disk");
  const poolLevel = useDb((s) => s.focus.level === "pool");
  // drei's <Html> picks its DOM parent when it mounts; mounting labels before the
  // canvas is fully connected leaves them attached to the wrong parent.
  const [created, setCreated] = useState(false);
  return (
    <Canvas
      camera={{ position: [2.2, 3, 8.8], fov: 45 }}
      dpr={[1, 2]}
      onCreated={() => requestAnimationFrame(() => setCreated(true))}
      onPointerMissed={(e) => {
        useDb.getState().setHover(null);
        // Double-click on empty space goes up one level.
        if (e.detail === 2) {
          const up = parent(useDb.getState().focus);
          if (up) go(up);
        }
      }}
    >
      <color attach="background" args={["#020309"]} />
      <fog attach="fog" args={["#020309", 24, 60]} />
      <Space />
      <ambientLight intensity={0.6} />
      <directionalLight position={[5, 10, 6]} intensity={1.1} />
      <directionalLight position={[-6, 4, -4]} intensity={0.35} color="#88aaff" />
      <gridHelper args={[80, 80, "#123a44", "#0a1a20"]} position={[0, outer ? -0.12 : poolLevel ? -7.5 : -2.6, 0]} />
      {created && <Level />}
      <CameraRig />
      <ViewShift />
      <Pointer />
      <OrbitControls makeDefault enableDamping maxPolarAngle={Math.PI * 0.6} minDistance={2} maxDistance={45} />
    </Canvas>
  );
}
