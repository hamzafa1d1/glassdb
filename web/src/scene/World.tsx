// The 3D world. Phase 1 has two areas: the engine (top) and the disk (pages).
// Later phases add the buffer pool, B-trees, the WAL... as new areas.

import { Html, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { Vector3, type Mesh, type MeshStandardMaterial, type PerspectiveCamera } from "three";

import { useDb } from "../store";
import { PAGE_D, PAGE_H, pageX, SPACING } from "./layout";
import { PageBlock } from "./PageBlock";

const ENGINE_Y = PAGE_H + 2.4;

function EngineCore({ x }: { x: number }) {
  const ref = useRef<Mesh>(null);
  const current = useDb((s) => s.current);
  const queued = useDb((s) => s.queue.length);
  useFrame((state, dt) => {
    const m = ref.current;
    if (!m) return;
    m.rotation.y += dt * (queued > 0 ? 1.6 : 0.3);
    const mat = m.material as MeshStandardMaterial;
    const busy = current && performance.now() - useDb.getState().currentAt < useDb.getState().speedMs;
    const target = busy ? 0.9 + Math.sin(state.clock.elapsedTime * 10) * 0.2 : 0.25;
    mat.emissiveIntensity += (target - mat.emissiveIntensity) * (1 - Math.exp(-dt * 6));
  });
  return (
    <group position={[x, ENGINE_Y, 0]}>
      <mesh ref={ref}>
        <icosahedronGeometry args={[0.45, 1]} />
        <meshStandardMaterial color="#9b7bff" emissive="#9b7bff" emissiveIntensity={0.25} flatShading />
      </mesh>
      <Html zIndexRange={[10, 0]} position={[0, 0.85, 0]} center className="zone-label" pointerEvents="none">
        <div>
          ENGINE <span>Rust → WebAssembly</span>
        </div>
      </Html>
    </group>
  );
}

/** An 8 KB block travelling between the engine and a page on every read and write. */
function IoPacket() {
  const ref = useRef<Mesh>(null);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    const { current, currentAt, speedMs } = useDb.getState();
    const io = current && (current.type === "PageRead" || current.type === "PageWritten");
    if (!io) {
      m.visible = false;
      return;
    }
    const t = Math.min((performance.now() - currentAt) / Math.max(speedMs * 0.85, 1), 1);
    if (t >= 1) {
      m.visible = false;
      return;
    }
    m.visible = true;
    const px = pageX(current.page_id);
    const n = Object.keys(useDb.getState().pages).length;
    const ex = ((n - 1) * SPACING) / 2;
    const [from, to] =
      current.type === "PageRead"
        ? [[px, PAGE_H, 0], [ex, ENGINE_Y, 0]]
        : [[ex, ENGINE_Y, 0], [px, PAGE_H, 0]];
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    m.position.set(from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e + Math.sin(Math.PI * e) * 0.6, 0);
    m.rotation.set(t * 4, t * 6, 0);
    (m.material as MeshStandardMaterial).color.set(current.type === "PageRead" ? "#4da3ff" : "#ffa64d");
  });
  return (
    <mesh ref={ref} visible={false}>
      <boxGeometry args={[0.32, 0.42, 0.12]} />
      <meshStandardMaterial color="#4da3ff" emissive="#ffffff" emissiveIntensity={0.3} />
    </mesh>
  );
}

/** Re-frames the camera when pages are added or removed, keeping the user's viewing angle. */
function AutoFrame({ count }: { count: number }) {
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const controls = useThree((s) => s.controls) as unknown as { target: Vector3; update(): void } | null;
  const size = useThree((s) => s.size);
  useEffect(() => {
    if (!controls) return;
    const n = Math.max(count, 1);
    const width = n * SPACING + 1.5;
    const height = ENGINE_Y + 1.4;
    const half = (camera.fov * Math.PI) / 360;
    const fitH = height / 2 / Math.tan(half);
    const fitW = width / 2 / Math.tan(half) / camera.aspect;
    const dist = Math.min(Math.max(fitH, fitW) * 1.12, 40);
    const target = new Vector3(((n - 1) * SPACING) / 2, height / 2 - 0.4, 0);
    const dir = camera.position.clone().sub(controls.target).normalize();
    controls.target.copy(target);
    camera.position.copy(target).add(dir.multiplyScalar(dist));
    controls.update();
  }, [count, controls, camera, size.width, size.height]);
  return null;
}

function Disk({ count, storage }: { count: number; storage: string }) {
  const width = Math.max(count, 1) * SPACING + 0.6;
  const cx = ((Math.max(count, 1) - 1) * SPACING) / 2;
  return (
    <group position={[cx, -0.06, 0]}>
      <mesh>
        <boxGeometry args={[width, 0.1, PAGE_D + 1.2]} />
        <meshStandardMaterial color="#141b2e" />
      </mesh>
      <Html zIndexRange={[10, 0]} position={[0, -0.35, PAGE_D / 2 + 0.7]} center className="zone-label" pointerEvents="none">
        <div>
          DISK <span>{storage} · {count} page{count === 1 ? "" : "s"} × 8 KB</span>
        </div>
      </Html>
    </group>
  );
}

export function World() {
  const pages = useDb((s) => s.pages);
  const storage = useDb((s) => s.storage);
  const select = useDb((s) => s.select);
  const list = Object.values(pages).sort((a, b) => a.pageId - b.pageId);
  const cx = ((Math.max(list.length, 1) - 1) * SPACING) / 2;

  return (
    <Canvas camera={{ position: [0, 3.2, 10], fov: 45 }} onPointerMissed={() => select(null)} dpr={[1, 2]}>
      <color attach="background" args={["#0a0e18"]} />
      <fog attach="fog" args={["#0a0e18", 18, 45]} />
      <ambientLight intensity={0.55} />
      <directionalLight position={[5, 10, 6]} intensity={1.1} />
      <directionalLight position={[-6, 4, -4]} intensity={0.35} color="#88aaff" />
      <gridHelper args={[80, 80, "#1c2540", "#121a2e"]} position={[cx, -0.12, 0]} />

      <EngineCore x={cx} />
      <IoPacket />
      <Disk count={list.length} storage={storage} />
      {list.map((p) => (
        <PageBlock key={p.pageId} page={p} x={pageX(p.pageId)} />
      ))}
      {list.length === 0 && (
        <Html zIndexRange={[10, 0]} position={[0, 1.5, 0]} center className="empty-hint" pointerEvents="none">
          <div>
            The disk is empty.
            <br />
            Try <code>insert hello</code> in the console.
          </div>
        </Html>
      )}

      <AutoFrame count={list.length} />
      <OrbitControls makeDefault enableDamping maxPolarAngle={Math.PI * 0.55} minDistance={3} maxDistance={40} />
    </Canvas>
  );
}
