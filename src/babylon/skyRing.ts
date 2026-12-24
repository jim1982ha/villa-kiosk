// src/babylon/skyRing.ts
// The overview's sun path, as an architect's model shows it: a thin ring round
// the garden with north marked, and a dashed line from the sun or the moon to
// the villa. It says the body is a marker of the model, on its true compass
// side, and not a sky seen behind it (owner, 2026-12-25). Placed by SkyDome,
// from skyBodies' own point; everything here stands in the world and moves with
// the villa.

import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import { OUTSIDE, type Vec3, type VillaBox } from "./skyBodies";

const COLOUR = new Color3(0.86, 0.89, 0.95);
const RING_ALPHA = 0.3;
const RAY_ALPHA = 0.45;
const LETTER_ALPHA = 0.75;
/** Widths, in lengths from the villa's centre to its corner (VillaBox.reach). */
const RING_WIDTH = 0.006;
const RAY_WIDTH = 0.007;
const LETTER = 0.13;
const DASHES = 26;
/** They are for the whole villa: with the eye nearer to one than this (gone,
 *  whole; same lengths), as zoomed in on a room, it would be a thick band. */
const RING_NEAR = [0.3, 0.6] as const;
const RAY_NEAR = [0.5, 0.9] as const;
/** Nearer than this the line is drawn thinner, to look no wider. */
const RAY_FULL = 1.6;

const showing = (away: number, [gone, whole]: readonly [number, number]): number =>
  Math.max(0, Math.min(1, (away - gone) / (whole - gone)));

export class SkyRing {
  private readonly ring: Mesh;
  private readonly letter: Mesh;
  private readonly letterTex: DynamicTexture;
  private readonly ray: Mesh;

  constructor(scene: Scene) {
    // Both of unit size, scaled to the villa: a flat ring of radius 1, and
    // dashes along +z from 0 to 1.
    this.ring = this.build(scene, "skyRing", RING_ALPHA, ringShape());
    this.ray = this.build(scene, "skyRay", RAY_ALPHA, dashShape());
    this.ray.rotationQuaternion = Quaternion.Identity();

    this.letterTex = new DynamicTexture("skyNorthTex", { width: 64, height: 64 }, scene, true);
    const ctx = this.letterTex.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 64, 64);
    ctx.fillStyle = "#fff";
    ctx.font = "600 48px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("N", 32, 34);
    this.letterTex.hasAlpha = true;
    this.letterTex.update();
    this.letter = MeshBuilder.CreatePlane("skyNorth", { size: 1 }, scene);
    this.letter.billboardMode = Mesh.BILLBOARDMODE_ALL;
    const mat = this.dress(this.letter, scene, LETTER_ALPHA);
    mat.opacityTexture = this.letterTex;
  }

  private build(scene: Scene, name: string, alpha: number, shape: VertexData): Mesh {
    const mesh = new Mesh(name, scene);
    shape.applyToMesh(mesh);
    this.dress(mesh, scene, alpha);
    return mesh;
  }

  private dress(mesh: Mesh, scene: Scene, alpha: number): StandardMaterial {
    const mat = new StandardMaterial(`${mesh.name}Mat`, scene);
    mat.disableLighting = true;
    mat.emissiveColor = COLOUR;
    mat.diffuseColor = Color3.Black();
    mat.specularColor = Color3.Black();
    mat.backFaceCulling = false;
    mat.alpha = alpha;
    mesh.material = mat;
    mesh.isPickable = false;
    mesh.applyFog = false;
    mesh.checkCollisions = false;
    mesh.setEnabled(false);
    return mat;
  }

  /**
   * Show the ring round `villa` (null: nothing shown), north at the model
   * heading `north` (radians; null: unknown, no letter) and the dashed line
   * from `body`, as opaque as the body, for an eye at `eye`.
   */
  show(villa: VillaBox | null, north: number | null, body: { at: Vec3; alpha: number } | null, eye: Vec3): void {
    if (!villa) {
      for (const m of [this.ring, this.letter, this.ray]) m.setEnabled(false);
      return;
    }
    const r = villa.reach * OUTSIDE;
    const ex = eye.x - villa.x, ey = eye.y - villa.y, ez = eye.z - villa.z;
    const ring = showing(Math.hypot(Math.hypot(ex, ez) - r, ey) / villa.reach, RING_NEAR);
    this.ring.setEnabled(ring > 0.01);
    this.letter.setEnabled(ring > 0.01 && north !== null);
    (this.ring.material as StandardMaterial).alpha = RING_ALPHA * ring;
    (this.letter.material as StandardMaterial).alpha = LETTER_ALPHA * ring;
    this.ring.position.set(villa.x, villa.y, villa.z);
    this.ring.scaling.set(r, 1, r);
    if (north !== null) {
      const out = r + villa.reach * LETTER * 0.7;
      this.letter.position.set(villa.x + out * Math.sin(north), villa.y, villa.z + out * Math.cos(north));
      this.letter.scaling.setAll(villa.reach * LETTER);
    }
    if (!body) { this.ray.setEnabled(false); return; }
    const way = new Vector3(body.at.x - villa.x, body.at.y - villa.y, body.at.z - villa.z);
    const length = way.length();
    // the eye's distance to the line, in the villa's lengths
    const t = Math.max(0, Math.min(1, (ex * way.x + ey * way.y + ez * way.z) / (length * length)));
    const away = Math.hypot(ex - way.x * t, ey - way.y * t, ez - way.z * t) / villa.reach;
    const line = body.alpha * showing(away, RAY_NEAR);
    this.ray.setEnabled(line > 0.01);
    if (!(line > 0.01)) return;
    const w = villa.reach * RAY_WIDTH * Math.min(1, away / RAY_FULL);
    this.ray.position.set(villa.x, villa.y, villa.z);
    this.ray.scaling.set(w, w, length);
    Quaternion.FromUnitVectorsToRef(Vector3.Forward(), way.scaleInPlace(1 / length), this.ray.rotationQuaternion as Quaternion);
    (this.ray.material as StandardMaterial).alpha = RAY_ALPHA * line;
  }

  dispose(): void {
    for (const m of [this.ring, this.letter, this.ray]) { m.material?.dispose(); m.dispose(); }
    this.letterTex.dispose();
  }
}

function ringShape(): VertexData {
  const N = 160, positions: number[] = [], indices: number[] = [], inner = 1 - RING_WIDTH / OUTSIDE;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2, s = Math.sin(a), c = Math.cos(a);
    positions.push(s * inner, 0, c * inner, s, 0, c);
    if (i < N) { const k = i * 2; indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  return shape(positions, indices);
}

/** Dashes as two crossed strips each, so that they show from every side. */
function dashShape(): VertexData {
  const positions: number[] = [], indices: number[] = [];
  for (let i = 0; i < DASHES; i++) {
    const a = i / DASHES, b = a + 0.5 / DASHES;
    for (const [x, y] of [[0.5, 0], [0, 0.5]]) {
      const k = positions.length / 3;
      positions.push(-x, -y, a, x, y, a, -x, -y, b, x, y, b);
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  return shape(positions, indices);
}

function shape(positions: number[], indices: number[]): VertexData {
  const v = new VertexData();
  v.positions = positions;
  v.indices = indices;
  return v;
}
