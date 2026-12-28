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
// A collision reads them there too, and keeps nothing (below, since 2026-12-28).
// A triangle predicate (none in VESTA) receives the scratch vectors: valid during its call only.

import { Geometry } from "@babylonjs/core/Meshes/geometry";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Plane } from "@babylonjs/core/Maths/math.plane";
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
};
type SubMeshProto = Record<string, (...args: unknown[]) => unknown>;

/** What Babylon's collider is asked for here: the step (its sphere's centre and its move, the sphere being 1 across its
 *  radius in this space) and the test of one triangle. */
type ColliderInternals = { _basePoint: Vector3; _velocity: Vector3;
  _testTriangle(face: number, planes: Plane[], p1: Vector3, p2: Vector3, p3: Vector3, hasMaterial: boolean, host: AbstractMesh): void };
const PLANE = [new Plane(0, 0, 0, 0)];
/** The box a step can reach, in the shape's own space (stepReach): low x, y, z, high x, y, z. */
const REACH = new Float64Array(6);
const BACK = new Matrix(), AT = new Vector3();

/** Puts in REACH the box around everything the step can touch, in the space `toStep` comes from; false when that space is
 *  flat (a shape scaled to nothing: every triangle is then tested). A hair wide: two ways of rounding meet here. */
function stepReach(c: ColliderInternals, toStep: Matrix): boolean {
  const det = toStep.determinant();
  if (!Number.isFinite(det) || det === 0) return false;
  toStep.invertToRef(BACK);
  REACH.fill(Infinity, 0, 3); REACH.fill(-Infinity, 3, 6);
  const b = c._basePoint, v = c._velocity, wide = 1 + 1e-3;
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? Math.max(b.x, b.x + v.x) + wide : Math.min(b.x, b.x + v.x) - wide;
    const y = i & 2 ? Math.max(b.y, b.y + v.y) + wide : Math.min(b.y, b.y + v.y) - wide;
    const z = i & 4 ? Math.max(b.z, b.z + v.z) + wide : Math.min(b.z, b.z + v.z) - wide;
    Vector3.TransformCoordinatesFromFloatsToRef(x, y, z, BACK, AT);
    REACH[0] = Math.min(REACH[0], AT.x); REACH[3] = Math.max(REACH[3], AT.x);
    REACH[1] = Math.min(REACH[1], AT.y); REACH[4] = Math.max(REACH[4], AT.y);
    REACH[2] = Math.min(REACH[2], AT.z); REACH[5] = Math.max(REACH[5], AT.z);
  }
  return REACH.every(Number.isFinite);
}
const boxInReach = (b: Float64Array, k: number): boolean => b[k] <= REACH[3] && b[k + 3] >= REACH[0]
  && b[k + 1] <= REACH[4] && b[k + 4] >= REACH[1] && b[k + 2] <= REACH[5] && b[k + 5] >= REACH[2];
/** False only when the triangle lies wholly on one side of the box. */
function triangleInReach(p: ArrayLike<number>, a: number, b: number, c: number): boolean {
  for (let axis = 0; axis < 3; axis++) {
    const u = p[a * 3 + axis], v = p[b * 3 + axis], w = p[c * 3 + axis], lo = REACH[axis], hi = REACH[axis + 3];
    if ((u < lo && v < lo && w < lo) || (u > hi && v > hi && w > hi)) return false;
  }
  return true;
}
/** Corner `i` in the walker's space, as Babylon puts it there; false when the shape has no such corner. */
function cornerIn(p: ArrayLike<number>, i: number, m: Matrix, out: Vector3): boolean {
  const k = i * 3;
  if (!(k >= 0 && k + 2 < p.length)) return false;
  Vector3.TransformCoordinatesFromFloatsToRef(p[k], p[k + 1], p[k + 2], m, out);
  return true;
}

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

  // ── a walker collision: only the triangles the step can reach, their corners put in the walker's space one at a time
  //
  // ⚠️ NOTHING IS KEPT (owner, 2026-12-28: "yes" to "stop building and keeping a full copy of each wall you come near").
  // Babylon keeps, for every shape the walker has ever come near, each corner in the walker's space (an object each) and
  // each triangle's plane: 368,000 corners after two short walks on his Mac, never let go, and every step tested every
  // triangle of the shape. A step reaches a box: the walker's sphere from where it stands to where it goes. A triangle
  // outside it cannot stop the step, so it is not looked at; the others are tested in the shape's own order, by Babylon's
  // own test, on the same numbers: the walker stops at the same place.
  const am = AbstractMesh.prototype as unknown as {
    _collideForSubMesh(subMesh: SubMeshInternals, transformMatrix: Matrix, collider: Collider): AbstractMesh;
    _generatePointsArray(): boolean; _positions: Corners | null;
  };
  const origCollide = am._collideForSubMesh;
  am._collideForSubMesh = function (this: AbstractMesh & typeof am, subMesh, transformMatrix, collider) {
    this._generatePointsArray();
    let p: Corners | null = this._positions as Corners | null;
    if (!p) return this;
    // a piece whose box was measured again holds a list of objects of its own (Babylon's refreshBoundingInfo): the same
    // corners as its shape's, unless a skeleton or a morph moves them
    if (!isFlat(p) && !this.skeleton && !this.morphTargetManager) p = (this.getVerticesData(VertexBuffer.PositionKind) as Corners | null) ?? p;
    const mat = (subMesh as unknown as SubMesh).getMaterial();
    if (!isFlat(p) || mat?.fillMode === 7) return origCollide.call(this, subMesh, transformMatrix, collider);
    const c = collider as unknown as ColliderInternals;
    const invert = (this as unknown as { _shouldConvertRHS(): boolean })._shouldConvertRHS();
    const held = this.getIndices();
    const ix = held && held.length > 0 ? held as Indices : null;
    const reach = stepReach(c, transformMatrix);
    const flat = p;
    const test = (a: number, b: number, d: number): void => {
      if (reach && !triangleInReach(flat, a, b, d)) return;
      if (!cornerIn(flat, a, transformMatrix, P0) || !cornerIn(flat, b, transformMatrix, P1) || !cornerIn(flat, d, transformMatrix, P2)) return;
      const first = invert ? P0 : P2, last = invert ? P2 : P0;
      PLANE[0].copyFromPoints(first, P1, last);
      c._testTriangle(0, PLANE, first, P1, last, !!mat, this);
    };
    if (!ix) {
      const end = subMesh.verticesStart + subMesh.verticesCount;
      for (let k = subMesh.verticesStart; k + 2 < end; k += 3) test(k, k + 1, k + 2);
      return this;
    }
    const end = subMesh.indexStart + subMesh.indexCount;
    const boxes = reach ? runBoxes(subMesh, p, ix) : null;
    for (let run = 0, from = subMesh.indexStart; from < end; run++, from += RUN_TRIANGLES * 3) {
      if (boxes && !boxInReach(boxes, run * 6)) continue;
      const to = Math.min(end, from + RUN_TRIANGLES * 3);
      for (let k = from; k + 2 < to; k += 3) test(ix[k], ix[k + 1], ix[k + 2]);
    }
    return this;
  };
}
