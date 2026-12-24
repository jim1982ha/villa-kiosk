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

/** Draw a body in direction `dir` from the eye. The mesh follows the camera
 *  (infiniteDistance), so its position is an offset from it. */
export function drawInSky(mesh: Mesh, dir: Vec3, scale: number): void {
  mesh.position.set(dir.x * SKY_DIST, dir.y * SKY_DIST, dir.z * SKY_DIST);
  mesh.scaling.setAll(scale);
}
