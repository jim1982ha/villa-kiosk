// src/babylon/meshUnits.ts
// Shared local<->world unit conversion for mesh-geometry edits.
//
// The GLB keeps SweetHome's CENTIMETRE vertex data; SceneManager.normalizeScale
// converts to metres by scaling only the ROOT node (~0.01) — so any mesh's
// LOCAL vertex/bounding-box data stays ~100x its WORLD (metre) size. Any code
// that edits local vertex data, or a local-space shader offset (e.g. outline
// width), using a METRE constant directly is comparing/applying the wrong
// unit — see EntityVisuals' strip-repair fixes (v2.5.2) and the outline-width
// fix that found the same bug in the blue clickable outline (now clickableGlow.ts). Centralised here so the next
// piece of mesh-geometry code doesn't have to rediscover this the hard way.

import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { BoundingBox } from "@babylonjs/core/Culling/boundingBox";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";

/** World length (metres) of one LOCAL unit along each of a mesh's local axes.
 *  Divide a target WORLD size by the relevant axis to get the LOCAL value to
 *  write into vertex data or a local-space shader parameter; multiply a LOCAL
 *  size by it to compare against a WORLD/metre constant. */
export function axisWorldScale(mesh: AbstractMesh): { x: number; y: number; z: number } {
  const m = mesh.getWorldMatrix().m;
  return {
    x: Math.hypot(m[0], m[1], m[2]),
    y: Math.hypot(m[4], m[5], m[6]),
    z: Math.hypot(m[8], m[9], m[10]),
  };
}

/** A mesh's bounding box, its per-axis world scale, its size in WORLD metres
 *  and its longest world axis — what both LED-strip fixes in EntityVisuals
 *  measure a piece by (written out in each until 2.496.263). `bb` is LOCAL
 *  (the model's own units), for a vertex edit along `longAxis`. */
export function stripExtent(mesh: AbstractMesh): {
  bb: BoundingBox; unit: { x: number; y: number; z: number };
  worldSize: { x: number; y: number; z: number }; longAxis: "x" | "y" | "z";
} {
  const bb = mesh.getBoundingInfo().boundingBox;
  const size = bb.maximum.subtract(bb.minimum);
  const unit = axisWorldScale(mesh);
  const worldSize = { x: size.x * unit.x, y: size.y * unit.y, z: size.z * unit.z };
  const axes: Array<"x" | "y" | "z"> = ["x", "y", "z"];
  const longAxis = axes.reduce((a, b) => (worldSize[b] > worldSize[a] ? b : a));
  return { bb, unit, worldSize, longAxis };
}

/** Whether a mesh is one thin straight line in WORLD space, at any slant: every vertex within `thickness`/2 metres
 *  of its axis (through its middle, along the direction it spreads most), at least ten times longer than `thickness`. A slanted
 *  LED strip (laid along a staircase) is thin on no axis of its box, so the axis test (stripExtent) never sees it.
 *  ⚠️ OWNER, 2026-12-18: the staircase strip's slanted line stayed drawn with the light off. A mesh of more than
 *  512 vertices is never a line (a fixture's body). */
export function isSlantedLine(mesh: AbstractMesh, thickness: number): boolean {
  const local = mesh.getVerticesData(VertexBuffer.PositionKind);
  if (!local || local.length < 6 || local.length > 512 * 3) return false;
  const world = mesh.getWorldMatrix();
  const pts: Vector3[] = [];
  for (let i = 0; i < local.length; i += 3) {
    pts.push(Vector3.TransformCoordinates(new Vector3(local[i], local[i + 1], local[i + 2]), world));
  }
  // its axis: through its middle, along the direction its vertices spread the most (the covariance's main axis)
  const mid = pts.reduce((sum, p) => sum.addInPlace(p), Vector3.Zero()).scale(1 / pts.length);
  const c = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz
  for (const p of pts) {
    const x = p.x - mid.x, y = p.y - mid.y, z = p.z - mid.z;
    c[0] += x * x; c[1] += x * y; c[2] += x * z; c[3] += y * y; c[4] += y * z; c[5] += z * z;
  }
  let dir = new Vector3(1, 1, 1);
  for (let k = 0; k < 32; k++) {
    const next = new Vector3(c[0] * dir.x + c[1] * dir.y + c[2] * dir.z,
      c[1] * dir.x + c[3] * dir.y + c[4] * dir.z, c[2] * dir.x + c[4] * dir.y + c[5] * dir.z);
    const n = next.length();
    if (n === 0) return false;
    dir = next.scale(1 / n);
  }
  let lo = Infinity, hi = -Infinity, off = 0;
  for (const p of pts) {
    const rel = p.subtract(mid), t = Vector3.Dot(rel, dir);
    lo = Math.min(lo, t); hi = Math.max(hi, t);
    off = Math.max(off, rel.subtract(dir.scale(t)).length());
  }
  return hi - lo >= thickness * 10 && off <= thickness / 2;
}
