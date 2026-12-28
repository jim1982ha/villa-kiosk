// src/babylon/triangleLists.ts
// A shape's triangle list, in the smallest numbers that can tell its corners apart.
//
// ⚠️ TWICE AS WIDE AS NEEDED (owner, 2026-12-28: "optimise the memory"): the model file's lists are 2 bytes a number, but
// the unpacker (Draco) always hands back 4, and that is what the page kept and the graphics card was given: 21 MB each
// for a villa of 5.5 million, where half does. A list is made again in 2 bytes when its shape has few enough corners.
// 65535 itself is never a corner's number there: the graphics card reads it as "a new strip starts".

import type { Scene } from "@babylonjs/core/scene";

/** The most corners a shape may have for a 2-byte list: the last one is number 65534. */
export const CORNERS_MAX = 65535;

/** `list` in 2-byte numbers, or null when it is so already, or its shape has too many corners. */
export function narrowed(list: ArrayLike<number> | null | undefined, corners: number): Uint16Array | null {
  if (!list || corners > CORNERS_MAX || list instanceof Uint16Array) return null;
  return Uint16Array.from(list);
}

/** Every shape of `scene` given its list in the smallest numbers; how many were made again. Right after the import,
 *  before anything is kept about a shape: Babylon makes the piece it draws (SubMesh) again with its list. A shape drawn
 *  in several pieces is left as it is. */
export function narrowTriangleLists(scene: Scene): number {
  let made = 0;
  for (const g of scene.geometries) {
    const list = narrowed(g.getIndices(), g.getTotalVertices());
    const meshes = (g as unknown as { _meshes: { subMeshes?: unknown[] }[] })._meshes;
    if (!list || meshes.some((m) => (m.subMeshes?.length ?? 0) > 1)) continue;
    g.setIndices(list, g.getTotalVertices());
    made++;
  }
  return made;
}
