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
// the bytes each corner carries, plus its triangle list. A drawing buffer (the screen's own, and each picture the
// view draws into: glow, the effects) is its pixels times its bytes a pixel, times its samples when smoothed.

import type { Scene } from "@babylonjs/core/scene";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { InternalTextureSource, type InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture";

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
  /** The drawing buffers, MB: the screen's own and every picture the view draws into (owner, 2026-12-05: Brave's
   *  graphics process held 1.24 GB for 147 MB of pictures and 69 MB of shapes; what the rest was, nothing said). */
  drawMb: number;
  /** The size the view draws at, in device pixels (its width × height). */
  drawPx: string;
  /** Thousands of triangles drawn. */
  ktris: number;
  /** The page's JavaScript memory, MB, where the browser says it (Chromium); null elsewhere. */
  heapMb: number | null;
}

const MB = 1024 * 1024;
const round = (n: number) => Math.round(n * 10) / 10;

type BufferLike = { byteStride: number; getData(): ArrayLike<number> | ArrayBuffer | ArrayBufferView | null; _ownsBuffer?: boolean };

/** Whether a picture sits on the graphics card compressed.
 *
 * ⚠️ NOT ONLY `_compression` (2.496.933): a KTX2 picture never sets it. Babylon's KTX2 upload leaves the picture's
 * `format` as the graphics card's compressed format itself (a GL number such as 0x8E8C for BC7 or 0x93B0 for ASTC),
 * where an uncompressed picture keeps one of Babylon's own small format numbers (RGBA is 5). The first KTX2 villa
 * (owner, 2026-12-05) reported 0 of 166 compressed and 405 MB of pictures, counted at 4 bytes a pixel. */
export function isCompressedPicture(internal: InternalTexture): boolean {
  if ((internal as { _compression?: string | null })._compression) return true;
  return internal.format >= 0x8000;
}

/** What one picture costs on the graphics card, in bytes. */
export function pictureBytes(width: number, height: number, compressed: boolean, mipmaps: boolean): number {
  const base = width * height * (compressed ? 0.75 : 4);
  return mipmaps ? base * 4 / 3 : base;
}

/** Whether the view draws into this picture (a drawing buffer), rather than showing it. */
const DRAWN_INTO = new Set<InternalTextureSource>([
  InternalTextureSource.RenderTarget, InternalTextureSource.MultiRenderTarget,
  InternalTextureSource.Depth, InternalTextureSource.DepthStencil,
]);

/** Bytes a pixel of a drawing buffer: by its kind of number (Babylon's type: 0 a byte a channel, 1 a float, 2 a half
 *  float), four channels; a depth buffer 4. */
function drawPixelBytes(internal: InternalTexture): number {
  if (internal.source === InternalTextureSource.Depth || internal.source === InternalTextureSource.DepthStencil) return 4;
  return internal.type === 1 ? 16 : internal.type === 2 ? 8 : 4;
}

/** What one drawing buffer costs, bytes: its pixels (six faces for a cube) times its bytes, plus its smoothed copy
 *  (its samples) where it has one, plus a depth buffer for a picture drawn into with one. Pure. */
export function drawBufferBytes(b: { width: number; height: number; bytesPerPixel: number; samples: number;
  cube: boolean; depth: boolean }): number {
  const px = b.width * b.height * (b.cube ? 6 : 1);
  const one = px * b.bytesPerPixel;
  const smoothed = b.samples > 1 ? px * b.bytesPerPixel * b.samples : 0;
  const depth = b.depth ? px * 4 * Math.max(1, b.samples) : 0;
  return one + smoothed + depth;
}

/** The villa's memory on this device now. */
export function sceneMemory(scene: Scene): SceneMemory {
  const seen = new Set<InternalTexture>();
  let tex = 0, compressed = 0;
  for (const t of scene.textures) {
    const internal = t.getInternalTexture();
    if (!internal || seen.has(internal) || DRAWN_INTO.has(internal.source)) continue;
    seen.add(internal);
    const isCompressed = isCompressedPicture(internal);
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
    // as wide as it was given (triangleLists.ts): it was counted at 2 bytes while the graphics card held 4
    const wide = (g.getIndexBuffer() as { is32Bits?: boolean } | null)?.is32Bits ?? corners > 65535;
    gpu += count * (wide ? 4 : 2);
    if (indices) cpu += "byteLength" in (indices as object) ? (indices as ArrayBufferView).byteLength : indices.length * 4;
  }
  // the furniture's one light, kept to make its day and night from (vertexLight.ts): in no buffer
  cpu += (scene.metadata as { keptLightBytes?: number } | null)?.keptLightBytes ?? 0;
  // ── the drawing buffers: every one the engine holds, then the screen's own (colour and depth, smoothed when the
  // page asked for it)
  const engine = scene.getEngine();
  let draw = 0;
  for (const internal of engine.getLoadedTexturesCache()) {
    if (!DRAWN_INTO.has(internal.source)) continue;
    draw += drawBufferBytes({ width: internal.width, height: internal.height, bytesPerPixel: drawPixelBytes(internal),
      samples: internal.samples || 1, cube: internal.isCube,
      depth: !!(internal as { _depthStencilTexture?: unknown })._depthStencilTexture });
  }
  const w = engine.getRenderWidth(), h = engine.getRenderHeight();
  const attrs = (engine as { _gl?: { getContextAttributes?: () => { antialias?: boolean } | null } })._gl?.getContextAttributes?.();
  draw += drawBufferBytes({ width: w, height: h, bytesPerPixel: 4, samples: attrs?.antialias ? 4 : 1, cube: false, depth: true });
  const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return {
    texMb: round(tex / MB), texImgs: seen.size, texCompressed: compressed,
    geoGpuMb: round(gpu / MB), geoCpuMb: round(cpu / MB), drawMb: round(draw / MB), drawPx: `${w}x${h}`,
    ktris: Math.round(tris / 1000),
    heapMb: mem ? round(mem.usedJSHeapSize / MB) : null,
  };
}

/** The kinds only the graphics card reads once the villa is up: how a corner is shaded and where it samples its
 *  pictures. Nothing in VESTA reads them after the load (glass sheets, the vertex-light setup read them DURING it). */
const DRAW_ONLY_KINDS = [
  VertexBuffer.NormalKind, VertexBuffer.TangentKind, VertexBuffer.UVKind, VertexBuffer.UV2Kind,
  VertexBuffer.UV3Kind, VertexBuffer.UV4Kind,
];

/** Lets go of the page's copy of every shape's draw-only data (normals, picture coordinates) and of the bytes the
 *  pictures were made from; returns the shapes' bytes.
 *
 * ⚠️ POSITIONS AND TRIANGLE LISTS STAY (step 3 of the memory plan, owner 2026-12-05). Every ray VESTA casts (a tap,
 * the floor under the walker, the camera's view lines, the room map) and every collision reads them, and the
 * furniture and plants are part of the villa's structure for all of those: letting them go would let a person walk
 * and tap through a table. The vertex-lit furniture's colours are already gone: its
 * light is made again at the swap from the file's own numbers (vertexLight.ts).
 *
 * ⚠️ A LOST GRAPHICS CONTEXT CAN NO LONGER BE REBUILT FROM THE PAGE: Babylon re-uploads every buffer from this copy.
 * SceneManager reopens VESTA UI on a restore after this ran (`drawOnlyReleased`).
 *
 * ⚠️ A buffer shared with the positions (interleaved) is kept whole. */
export function releaseDrawOnlyData(scene: Scene): number {
  let freed = 0;
  for (const g of scene.geometries) {
    const buffers = g.getVertexBuffers() ?? {};
    const keep = new Set<unknown>();
    for (const [kind, vb] of Object.entries(buffers)) {
      if (!DRAW_ONLY_KINDS.includes(kind)) keep.add((vb as unknown as { _buffer?: unknown })._buffer);
    }
    for (const kind of DRAW_ONLY_KINDS) {
      const vb = buffers[kind] as unknown as { _buffer?: { _data: ArrayBufferView | number[] | null } } | undefined;
      const buf = vb?._buffer;
      if (!buf || !buf._data || keep.has(buf)) continue;
      freed += "byteLength" in buf._data ? buf._data.byteLength : buf._data.length * 4;
      buf._data = null;
    }
  }
  // ⚠️ THE PICTURES' SOURCE BYTES (owner, 2026-12-07, memory review fix 3): a picture from the GLB keeps the bytes
  // it was made from (Texture._buffer), a view into the whole model file, so 159 of them held the 21 MB file for the
  // life of the page. Nothing reads them once the picture is on the graphics card: Babylon's own copy for a lost
  // context is never kept (SceneManager: doNotHandleContextLost), and a material copied later (EntityVisuals) finds
  // the picture already uploaded, by its address. A picture still loading keeps its bytes.
  for (const t of scene.textures) {
    const tex = t as unknown as { _buffer?: unknown };
    if (tex._buffer && t.getInternalTexture()?.isReady) tex._buffer = null;
  }
  (scene.metadata ??= {}).drawOnlyReleased = true;
  return freed;
}
