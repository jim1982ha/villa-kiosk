// src/babylon/screenView.ts
// The 3D camera as the placement pass puts chips and cards on the screen with it (placementPass.ScreenView): the
// scene's transform matrix and viewport, wrapped as a plain projector. The pass itself imports nothing of Babylon,
// so the villa pictures can run it without the 3D engine (owner, 2026-12-06); this adapter is the 3D side's.

import { Vector3, Matrix } from "@babylonjs/core/Maths/math.vector";
import type { Viewport } from "@babylonjs/core/Maths/math.viewport";
import type { ScreenView } from "./placementPass";

/** `tm` and `vp` (global px) as a ScreenView: true perspective, Babylon's own projection. One scratch point per
 *  view, as the pass reads each answer at once. */
export function screenViewOf(tm: Matrix, vp: Viewport): ScreenView {
  const p = new Vector3();
  return { vp, project: (x, y, z) => Vector3.ProjectToRef(p.set(x, y, z), Matrix.IdentityReadOnly, tm, vp, p) };
}
