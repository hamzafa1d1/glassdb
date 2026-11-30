// Draws the line from Glim's hand to the 3D part Glim is talking about,
// and turns Glim's arm and eyes towards it. Runs every frame; touches the
// DOM directly so it never re-renders React.

import { useFrame, useThree } from "@react-three/fiber";
import { useMemo } from "react";
import { Vector3 } from "three";

import { resolveAnchor } from "../guide/anchors";
import { useDb } from "../store";

const SHOULDER = { x: 64 / 80, y: 46 / 80 };
const ARM = 16 / 80;
const REST_ANGLE = 1.1;

export function Pointer() {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const tmp = useMemo(() => new Vector3(), []);
  const shown = useMemo(() => ({ x: 0, y: 0, ready: false }), []);

  useFrame((_, dt) => {
    const line = document.getElementById("glim-line");
    const ring = document.getElementById("glim-ring");
    const avatar = document.querySelector<HTMLElement>(".guide .avatar");
    if (!line || !ring || !avatar) return;
    const { pointTarget, guideOpen } = useDb.getState();
    const obj = pointTarget?.object ?? (pointTarget?.key ? resolveAnchor(pointTarget.key) : null);

    const a = avatar.getBoundingClientRect();
    const sx = a.left + a.width * SHOULDER.x;
    const sy = a.top + a.height * SHOULDER.y;

    let visible = false;
    let tx = 0;
    let ty = 0;
    if (guideOpen && obj && obj.parent) {
      obj.getWorldPosition(tmp).project(camera);
      if (tmp.z < 1 && Math.abs(tmp.x) < 1.15 && Math.abs(tmp.y) < 1.15) {
        const c = gl.domElement.getBoundingClientRect();
        tx = c.left + ((tmp.x + 1) / 2) * c.width;
        ty = c.top + ((1 - tmp.y) / 2) * c.height;
        visible = true;
      }
    }

    if (!visible) {
      line.setAttribute("opacity", "0");
      ring.setAttribute("opacity", "0");
      avatar.style.setProperty("--arm", `${REST_ANGLE}rad`);
      avatar.style.setProperty("--lx", "0px");
      avatar.style.setProperty("--ly", "0px");
      shown.ready = false;
      return;
    }

    // Glide towards the new target instead of jumping.
    const k = shown.ready ? 1 - Math.exp(-dt * 14) : 1;
    shown.x += (tx - shown.x) * k;
    shown.y += (ty - shown.y) * k;
    shown.ready = true;

    const angle = Math.atan2(shown.y - sy, shown.x - sx);
    const hx = sx + Math.cos(angle) * a.width * ARM;
    const hy = sy + Math.sin(angle) * a.width * ARM;
    avatar.style.setProperty("--arm", `${angle}rad`);
    avatar.style.setProperty("--lx", `${Math.cos(angle) * 2.5}px`);
    avatar.style.setProperty("--ly", `${Math.sin(angle) * 2.5}px`);

    // stop the line at the ring's edge
    const dx = shown.x - hx;
    const dy = shown.y - hy;
    const d = Math.hypot(dx, dy) || 1;
    const r = 14;
    line.setAttribute("x1", `${hx}`);
    line.setAttribute("y1", `${hy}`);
    line.setAttribute("x2", `${shown.x - (dx / d) * r}`);
    line.setAttribute("y2", `${shown.y - (dy / d) * r}`);
    line.setAttribute("opacity", "1");
    ring.setAttribute("cx", `${shown.x}`);
    ring.setAttribute("cy", `${shown.y}`);
    ring.setAttribute("opacity", "1");
  });
  return null;
}
