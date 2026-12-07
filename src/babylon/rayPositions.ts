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

  // ── a walker collision: the submesh's corners in world space, built from the typed copy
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
