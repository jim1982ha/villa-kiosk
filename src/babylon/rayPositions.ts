// src/babylon/rayPositions.ts
// Every ray VESTA casts (a tap, the floor under the walker, a badge's view line, the ceiling probes, the room map) and
// every walker collision reads a shape's corners from the page's own typed copy of them, never from a list of one
// object per corner.
//
// ⚠️ OWNER, 2026-12-07 (memory review, fix 1: "proceed to all recommended optimisations"): the page climbed from about
// 240 MB to about 350 MB over a night. Babylon answers "what does this ray hit" from Geometry._positionsCache, one
// Vector3 per corner, built the first time a shape is ray-tested and kept for the life of the page: 654,179 of them
// in a heap snapshot after normal use (about 68 bytes a corner), up to 1.49 million once every shape is touched.
// The corners are already in the page as one Float32Array per shape (the positions sceneMemory.releaseDrawOnlyData
// keeps), so the tests read them there: three scratch vectors, no per-corner object, nothing kept.
//
// ONE WAY FOR EVERY CALLER: Babylon's ray tests (Ray.intersectsMesh, scene.pick / pickWithRay / multiPickWithRay)
// all go through AbstractMesh.intersects → SubMesh.intersects, and collisions through _collideForSubMesh; this file
// replaces the four places those read the corner list, once for the whole page (installTypedRayPositions). No caller
// changes, and none is an exception.
//
// What stays as Babylon has it: a collision keeps its submesh's corners in world space (_lastColliderWorldVertices,
// with its triangle planes) while the walker is near it, as before; that is built from the typed copy too.
// A triangle predicate (none in VESTA) receives the scratch vectors: valid during its call only.

import { Geometry } from "@babylonjs/core/Meshes/geometry";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Vector3, type Matrix } from "@babylonjs/core/Maths/math.vector";
import type { Ray } from "@babylonjs/core/Culling/ray";
import { IntersectionInfo } from "@babylonjs/core/Collisions/intersectionInfo";
import type { Collider } from "@babylonjs/core/Collisions/collider";

/** A shape's corners as Babylon would have kept them (Vector3s) or as VESTA keeps them (x, y, z, x, y, z, ...). */
type Corners = ArrayLike<number> | Vector3[];
type Indices = ArrayLike<number>;
type Predicate = (p0: Vector3, p1: Vector3, p2: Vector3, ray: Ray, a: number, b: number, c: number) => boolean;

const P0 = new Vector3(), P1 = new Vector3(), P2 = new Vector3();

/** Whether these corners are the typed copy (numbers), not Babylon's list of Vector3s. */
function isFlat(positions: Corners): positions is ArrayLike<number> {
  return !Array.isArray(positions) || typeof positions[0] === "number" || positions.length === 0;
}

/** Corner `i` of a flat copy into `out`; false when the shape has no such corner (Babylon skips those triangles). */
function corner(positions: ArrayLike<number>, i: number, out: Vector3): boolean {
  const k = i * 3;
  if (!(k >= 0 && k + 2 < positions.length)) return false;
  out.set(positions[k], positions[k + 1], positions[k + 2]);
  return true;
}

// ── A LARGE SHAPE IS READ RUN BY RUN (speed pass, 2026-12-23): a ray that met the box around a wall or a floor tested
// every one of its triangles, tens of thousands for one ray (each shape is one piece: Babylon's own octree sorts
// pieces, so it had nothing to sort). Each run of RUN_TRIANGLES triangles, in the shape's own order, now has the box
// around its corners; a ray that misses the box skips the run. The answer is the same triangle at the same distance: nothing is tested in another
// order, and a box is only ever a reason NOT to look. Kept per piece, for the corners it was built from: a shape whose
// corners are replaced gets new boxes, and one whose corners may be rewritten in place (an "updatable" buffer) has none.
const RUN_TRIANGLES = 256;
/** A piece smaller than this many triangles is read whole, as before. */
const RUN_MIN_TRIANGLES = 1024;
type RunBoxes = { buffer: unknown; indices: Indices; start: number; count: number; boxes: Float64Array | null };
const runBoxesOf = new WeakMap<object, RunBoxes>();

function runBoxes(sub: SubMeshInternals, p: ArrayLike<number>, ix: Indices): Float64Array | null {
  if (sub.indexCount < RUN_MIN_TRIANGLES * 3) return null;
  const mesh = (sub as unknown as SubMesh).getMesh() as AbstractMesh & { geometry?: Geometry | null };
  const buffer = mesh.geometry?.getVertexBuffer(VertexBuffer.PositionKind) ?? null;
  const held = runBoxesOf.get(sub);
  if (held && held.buffer === buffer && held.indices === ix && held.start === sub.indexStart && held.count === sub.indexCount) return held.boxes;
  let boxes: Float64Array | null = null;
  if (buffer && !buffer.isUpdatable()) {
    const runs = Math.ceil(sub.indexCount / (RUN_TRIANGLES * 3));
    boxes = new Float64Array(runs * 6);
    const end = sub.indexStart + sub.indexCount;
    for (let run = 0, from = sub.indexStart; from < end; run++, from += RUN_TRIANGLES * 3) {
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      const to = Math.min(end, from + RUN_TRIANGLES * 3);
      for (let index = from; index < to; index++) {
        const k = ix[index] * 3;
        if (!(k >= 0 && k + 2 < p.length)) continue;
        const x = p[k], y = p[k + 1], z = p[k + 2];
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      // a hair wider than the corners: the box test and the triangle test round differently
      const pad = 1e-6 * (1 + Math.max(Math.abs(x0), Math.abs(x1), Math.abs(y0), Math.abs(y1), Math.abs(z0), Math.abs(z1)));
      boxes.set([x0 - pad, y0 - pad, z0 - pad, x1 + pad, y1 + pad, z1 + pad], run * 6);
    }
  }
  runBoxesOf.set(sub, { buffer, indices: ix, start: sub.indexStart, count: sub.indexCount, boxes });
  return boxes;
}

/** Whether the ray (from its origin onward, however far) passes through the box at `k`. */
function rayMeetsBox(ray: Ray, b: Float64Array, k: number): boolean {
  const o = ray.origin, d = ray.direction;
  let near = 0, far = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const from = axis === 0 ? o.x : axis === 1 ? o.y : o.z, dir = axis === 0 ? d.x : axis === 1 ? d.y : d.z;
    const lo = b[k + axis], hi = b[k + 3 + axis];
    if (dir === 0) { if (from < lo || from > hi) return false; continue; }
    let t0 = (lo - from) / dir, t1 = (hi - from) / dir;
    if (t0 > t1) { const t = t0; t0 = t1; t1 = t; }
    if (t0 > near) near = t0;
    if (t1 < far) far = t1;
    if (near > far) return false;
  }
  return true;
}

type SubMeshInternals = {
  indexStart: number; indexCount: number; verticesStart: number; verticesCount: number;
  _lastColliderWorldVertices: Vector3[] | null; _lastColliderTransformMatrix: Matrix | null; _trianglePlanes: unknown[];
};
type SubMeshProto = Record<string, (...args: unknown[]) => unknown>;

let installed = false;

/** Makes every ray test and collision of the page read the typed corners (see the file's head). Once per page. */
export function installTypedRayPositions(): void {
  if (installed) return;
  installed = true;

  // ── the corners a ray reads: the typed copy itself (a view, no copy, for the GLB's float corners)
  type GeometryInternals = { _generatePointsArray(): boolean; _positions: Corners | null; _positionsCache: Vector3[];
    getVerticesData(kind: string): ArrayLike<number> | null };
  const geo = Geometry.prototype as unknown as GeometryInternals;
  geo._generatePointsArray = function (this: GeometryInternals): boolean {
    if (this._positions) return true;
    const data = this.getVerticesData(VertexBuffer.PositionKind);
    if (!data || data.length === 0) return false;
    this._positions = data;
    this._positionsCache = [];
    return true;
  };

  // ── the four triangle and line tests, on the typed copy (Babylon's own loops, reading three scratch corners)
  const sm = SubMesh.prototype as unknown as SubMeshProto;
  const origTriangles = sm._intersectTriangles, origUnTriangles = sm._intersectUnIndexedTriangles;
  const origLines = sm._intersectLines, origUnLines = sm._intersectUnIndexedLines;

  const keep = (best: IntersectionInfo | null, cur: IntersectionInfo | null, faceId: number): IntersectionInfo | null => {
    if (!cur || cur.distance < 0) return best;
    if (best && cur.distance >= best.distance) return best;
    cur.faceId = faceId;
    return cur;
  };

  sm._intersectTriangles = function (this: SubMeshInternals, ray: unknown, positions: unknown, indices: unknown, step: unknown,
    checkStopper: unknown, fastCheck: unknown, trianglePredicate: unknown) {
    if (!isFlat(positions as Corners)) return origTriangles.apply(this, [ray, positions, indices, step, checkStopper, fastCheck, trianglePredicate]);
    const r = ray as Ray, p = positions as ArrayLike<number>, ix = indices as Indices, s = step as number;
    const pred = trianglePredicate as Predicate | undefined;
    let best: IntersectionInfo | null = null;
    let faceId = -1;
    const boxes = s === 3 && !checkStopper ? runBoxes(this, p, ix) : null;
    if (boxes) {
      // the same triangles in the same order, a whole run skipped when the ray misses the box around it
      const end = this.indexStart + this.indexCount;
      for (let run = 0, from = this.indexStart; from < end; run++, from += RUN_TRIANGLES * 3) {
        const to = Math.min(end, from + RUN_TRIANGLES * 3);
        if (!rayMeetsBox(r, boxes, run * 6)) { faceId += Math.floor((to - from) / 3); continue; }
        for (let index = from; index + 2 < to; index += 3) {
          faceId++;
          const a = ix[index], b = ix[index + 1], c = ix[index + 2];
          if (!corner(p, a, P0) || !corner(p, b, P1) || !corner(p, c, P2)) continue;
          if (pred && !pred(P0, P1, P2, r, a, b, c)) continue;
          const next = keep(best, r.intersectsTriangle(P0, P1, P2), faceId);
          if (next !== best) { best = next; if (fastCheck) return best; }
        }
      }
      return best;
    }
    for (let index = this.indexStart; index < this.indexStart + this.indexCount - (3 - s); index += s) {
      faceId++;
      const a = ix[index], b = ix[index + 1], c = ix[index + 2];
      if (checkStopper && c === 0xffffffff) { index += 2; continue; }
      if (!corner(p, a, P0) || !corner(p, b, P1) || !corner(p, c, P2)) continue;
      if (pred && !pred(P0, P1, P2, r, a, b, c)) continue;
      const cur = r.intersectsTriangle(P0, P1, P2);
      const next = keep(best, cur, faceId);
      if (next !== best) { best = next; if (fastCheck) break; }
    }
    return best;
  };

  sm._intersectUnIndexedTriangles = function (this: SubMeshInternals, ray: unknown, positions: unknown, indices: unknown,
    fastCheck: unknown, trianglePredicate: unknown) {
    if (!isFlat(positions as Corners)) return origUnTriangles.apply(this, [ray, positions, indices, fastCheck, trianglePredicate]);
    const r = ray as Ray, p = positions as ArrayLike<number>, pred = trianglePredicate as Predicate | undefined;
    let best: IntersectionInfo | null = null;
    for (let index = this.verticesStart; index < this.verticesStart + this.verticesCount; index += 3) {
      if (!corner(p, index, P0) || !corner(p, index + 1, P1) || !corner(p, index + 2, P2)) continue;
      if (pred && !pred(P0, P1, P2, r, -1, -1, -1)) continue;
      const next = keep(best, r.intersectsTriangle(P0, P1, P2), index / 3);
      if (next !== best) { best = next; if (fastCheck) break; }
    }
    return best;
  };

  const lines = (indexed: boolean, orig: (...args: unknown[]) => unknown) => function (this: SubMeshInternals,
    ray: unknown, positions: unknown, indices: unknown, threshold: unknown, fastCheck: unknown) {
    if (!isFlat(positions as Corners)) return orig.apply(this, [ray, positions, indices, threshold, fastCheck]);
    const r = ray as Ray, p = positions as ArrayLike<number>, ix = indices as Indices;
    const from = indexed ? this.indexStart : this.verticesStart;
    const to = from + (indexed ? this.indexCount : this.verticesCount);
    let best: IntersectionInfo | null = null;
    for (let index = from; index < to; index += 2) {
      if (!corner(p, indexed ? ix[index] : index, P0) || !corner(p, indexed ? ix[index + 1] : index + 1, P1)) continue;
      const length = r.intersectionSegment(P0, P1, threshold as number);
      if (length < 0 || (best && !fastCheck && length >= best.distance)) continue;
      best = new IntersectionInfo(null, null, length);
      best.faceId = index / 2;
      if (fastCheck) break;
    }
    return best;
  };
  sm._intersectLines = lines(true, origLines);
  sm._intersectUnIndexedLines = lines(false, origUnLines);

  // ── a walker collision (its copies stay for the life of the page: collisionCopies): the submesh's corners in world space, built from the typed copy
  const am = AbstractMesh.prototype as unknown as {
    _collideForSubMesh(subMesh: SubMeshInternals, transformMatrix: Matrix, collider: Collider): AbstractMesh;
    _generatePointsArray(): boolean; _positions: Corners | null;
  };
  const origCollide = am._collideForSubMesh;
  am._collideForSubMesh = function (this: AbstractMesh & typeof am, subMesh, transformMatrix, collider) {
    this._generatePointsArray();
    const positions = this._positions;
    if (!positions) return this;
    if (!isFlat(positions)) return origCollide.call(this, subMesh, transformMatrix, collider);
    if (!subMesh._lastColliderWorldVertices || !subMesh._lastColliderTransformMatrix?.equals(transformMatrix)) {
      subMesh._lastColliderTransformMatrix = transformMatrix.clone();
      const world: Vector3[] = [];
      subMesh._trianglePlanes = [];
      for (let i = subMesh.verticesStart; i < subMesh.verticesStart + subMesh.verticesCount; i++) {
        const k = i * 3;
        world.push(Vector3.TransformCoordinatesFromFloatsToRef(positions[k], positions[k + 1], positions[k + 2], transformMatrix, new Vector3()));
      }
      subMesh._lastColliderWorldVertices = world;
    }
    const mat = (subMesh as unknown as SubMesh).getMaterial();
    const c = collider as unknown as { _collide(planes: unknown[], pts: Vector3[], indices: Indices | null, start: number, end: number,
      decal: number, hasMaterial: boolean, host: AbstractMesh, invert: boolean, strip: boolean): void };
    const sub = subMesh as unknown as SubMeshInternals;
    c._collide(sub._trianglePlanes, sub._lastColliderWorldVertices!, this.getIndices(), sub.indexStart, sub.indexStart + sub.indexCount,
      sub.verticesStart, !!mat, this, (this as unknown as { _shouldConvertRHS(): boolean })._shouldConvertRHS(), mat?.fillMode === 7);
    return this;
  };
}

/** The corners held for the walker's collisions, each an object of its own beside one per triangle: made for a whole
 *  shape the first time the walker comes near it, and let go by nothing. */
export function collisionCopies(meshes: readonly AbstractMesh[]): number {
  let corners = 0;
  for (const m of meshes) {
    for (const sub of (m.subMeshes ?? []) as unknown as SubMeshInternals[]) corners += sub._lastColliderWorldVertices?.length ?? 0;
  }
  return corners;
}
