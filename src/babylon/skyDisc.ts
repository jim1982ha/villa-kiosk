// src/babylon/skyDisc.ts
// What the sun (SkyDome) and the moon (NightSky) share to be painted where
// skyBodies.placeBodies says: at sky distance, with a soft light round them.

import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Vec3 } from "./skyBodies";

/** How far from the camera a body is drawn, in world units: inside the sky
 *  dome (radius 500), beyond the villa at every zoom, so the villa hides it. */
const SKY_DIST = 380;
/** The glow's width at that distance, about a third of the view's height. */
const GLOW_SIZE = 220;

/** A soft additive light round a body, so the sky is brightest on its side.
 *  Procedural (no image: the wall may have no internet). */
export interface Glow { mesh: Mesh; mat: StandardMaterial; tex: DynamicTexture }

export function makeGlow(scene: Scene, name: string, color: Color3): Glow {
  const tex = new DynamicTexture(`${name}Tex`, { width: 256, height: 256 }, scene, true);
  const g = tex.getContext() as CanvasRenderingContext2D;
  const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, "rgba(255,255,255,1)");
  gr.addColorStop(0.25, "rgba(255,255,255,0.45)");
  gr.addColorStop(0.6, "rgba(255,255,255,0.12)");
  gr.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 256, 256);
  tex.hasAlpha = true;
  tex.update();
  const mat = new StandardMaterial(`${name}Mat`, scene);
  mat.emissiveTexture = tex;
  mat.opacityTexture = tex;
  mat.emissiveColor = color;
  mat.disableLighting = true;
  mat.diffuseColor = Color3.Black();
  mat.specularColor = Color3.Black();
  mat.alphaMode = Constants.ALPHA_ADD;   // light added to the sky, never a grey film over it
  mat.backFaceCulling = false;
  mat.alpha = 0;
  const mesh = MeshBuilder.CreatePlane(name, { size: GLOW_SIZE }, scene);
  mesh.material = mat;
  mesh.billboardMode = Mesh.BILLBOARDMODE_ALL;
  mesh.infiniteDistance = true;
  mesh.isPickable = false;
  mesh.applyFog = false;
  mesh.checkCollisions = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.setEnabled(false);
  return { mesh, mat, tex };
}

export function disposeGlow(g: Glow): void {
  g.mesh.dispose();
  g.mat.dispose();
  g.tex.dispose();
}

const FORWARD = new Vector3(0, 0, 1);
const ahead = new Vector3(), toVilla = new Vector3(), inView = new Vector3();

/** Past the view's edge, over how much of a half view the bodies fade out with the villa's centre. */
const LEAVING = 0.25;

/**
 * How far the overview's sky is turned for the villa slid under the view, into
 * `turn`: by the angle from the middle of the view to the villa's centre, so
 * sliding the villa slides the moon, the sun and the stars with it, all
 * together (owner, 2026-12-24). None while the villa is centred, whatever the
 * tilt, the heading and the zoom; none without a villa, or walking. The centre
 * is taken at the height looked at: only a slide counts.
 *
 * Returns how much of the sun and the moon to show, 1..0: they leave with the
 * villa's centre. Further off (zoomed in on a room at one end), the turn is so
 * wide that a body would come up on a wrong side, or under the villa.
 */
export function skyTurn(cam: Camera | null, villa: { x: number; z: number } | null, turn: Quaternion): number {
  turn.set(0, 0, 0, 1);
  if (!villa || !(cam instanceof ArcRotateCamera)) return 1;
  cam.getDirectionToRef(FORWARD, ahead);
  toVilla.set(villa.x, cam.target.y, villa.z);
  Vector3.TransformCoordinatesToRef(toVilla, cam.getViewMatrix(), inView);
  toVilla.subtractInPlace(cam.globalPosition).normalize();
  Quaternion.FromUnitVectorsToRef(ahead, toVilla, turn);
  if (!(inView.z > 0)) return 0;
  // 1 at the view's edge (the projection's own widths), more beyond it
  const m = cam.getProjectionMatrix().m;
  const off = Math.max(Math.abs(inView.x) * m[0], Math.abs(inView.y) * m[5]) / inView.z;
  return Math.max(0, Math.min(1, 1 - (off - 1) / LEAVING));
}

/** A body is drawn 8° to 24° below eye level (skyBodies.ts). A slide seen from
 *  almost straight above can turn it down into the ground under a room: it is
 *  gone by 45° below, whole at 36°. Returns how much of it to show, 1..0. */
const LOW = Math.sin((-36 * Math.PI) / 180), LOWEST = Math.sin((-45 * Math.PI) / 180);
const turned = new Vector3();

export function aboveGround(dir: Vec3, turn: Quaternion): number {
  turned.set(dir.x, dir.y, dir.z).applyRotationQuaternionInPlace(turn);
  return Math.max(0, Math.min(1, (turned.y - LOWEST) / (LOW - LOWEST)));
}

/** Draw a body in direction `dir` of the sky turned by `turn`. The mesh follows the camera
 *  (infiniteDistance), so its position is an offset from it. */
export function drawInSky(mesh: Mesh, dir: Vec3, turn: Quaternion, scale = 1): void {
  mesh.position.set(dir.x * SKY_DIST, dir.y * SKY_DIST, dir.z * SKY_DIST).applyRotationQuaternionInPlace(turn);
  mesh.scaling.setAll(scale);
}
