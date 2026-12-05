// src/babylon/sceneMemory.ts
// How much memory the villa holds on this device, once it is open: its pictures on the graphics card, its shapes on
// the graphics card, the page's own copy of those shapes, and the page's whole JavaScript memory where the browser
// tells it (Chromium only).
//
// ⚠️ MEASURED BEFORE ANYTHING IS CUT (owner, 2026-12-05: VESTA alone took about 2.3 GB in Brave on an 8 GB MacBook;
// "the lightest the better"). The plan is three steps: compressed pictures, simpler plants and smaller pictures on
// small objects in the export; then the page dropping the copies of shapes nothing reads. Each is judged against this
// report, per device, in sensor.vesta_ui_devices under `memory`.
//
// Estimates, from sizes Babylon keeps: an uncompressed picture is 4 bytes a pixel and a third more for its smaller
// copies (mipmaps); a compressed one (KTX2, transcoded) about 1 byte a pixel with them. A shape is its corners times
// the bytes each corner carries, plus its triangle list.

import type { Scene } from "@babylonjs/core/scene";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture";

export interface SceneMemory {
  /** Pictures on the graphics card, MB. */
  texMb: number;
  /** Distinct pictures, and how many of them are compressed. */
  texImgs: number;
  texCompressed: number;
  /** Shapes on the graphics card, MB. */
  geoGpuMb: number;
  /** The page's own copy of the shapes, MB (0 for a shape whose copy was let go). */
  geoCpuMb: number;
  /** Thousands of triangles drawn. */
  ktris: number;
  /** The page's JavaScript memory, MB, where the browser says it (Chromium); null elsewhere. */
  heapMb: number | null;
}

const MB = 1024 * 1024;
const round = (n: number) => Math.round(n * 10) / 10;

type BufferLike = { byteStride: number; getData(): ArrayLike<number> | ArrayBuffer | ArrayBufferView | null; _ownsBuffer?: boolean };

/** What one picture costs on the graphics card, in bytes. */
export function pictureBytes(width: number, height: number, compressed: boolean, mipmaps: boolean): number {
  const base = width * height * (compressed ? 0.75 : 4);
  return mipmaps ? base * 4 / 3 : base;
}

/** The villa's memory on this device now. */
export function sceneMemory(scene: Scene): SceneMemory {
  const seen = new Set<InternalTexture>();
  let tex = 0, compressed = 0;
  for (const t of scene.textures) {
    const internal = t.getInternalTexture();
    if (!internal || seen.has(internal)) continue;
    seen.add(internal);
    const isCompressed = !!(internal as { _compression?: string | null })._compression;
    if (isCompressed) compressed++;
    tex += pictureBytes(internal.width || internal.baseWidth, internal.height || internal.baseHeight, isCompressed,
      internal.generateMipMaps);
  }
  let gpu = 0, cpu = 0, tris = 0;
  for (const g of scene.geometries) {
    const corners = g.getTotalVertices();
    const buffers = g.getVertexBuffers() ?? {};
    for (const vb of Object.values(buffers) as unknown as BufferLike[]) {
      gpu += corners * vb.byteStride;
      const data = vb.getData();
      if (data) cpu += "byteLength" in (data as object) ? (data as ArrayBufferView).byteLength : (data as ArrayLike<number>).length * 4;
    }
    const indices = g.getIndices(false);
    const count = g.getTotalIndices();
    tris += count / 3;
    gpu += count * (corners > 65535 ? 4 : 2);
    if (indices) cpu += "byteLength" in (indices as object) ? (indices as ArrayBufferView).byteLength : indices.length * 4;
  }
  const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return {
    texMb: round(tex / MB), texImgs: seen.size, texCompressed: compressed,
    geoGpuMb: round(gpu / MB), geoCpuMb: round(cpu / MB), ktris: Math.round(tris / 1000),
    heapMb: mem ? round(mem.usedJSHeapSize / MB) : null,
  };
}
