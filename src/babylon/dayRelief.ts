// src/babylon/dayRelief.ts
// THE LIGHTMAPPED WALLS LIT BY THE SUN BY DAY (owner, 2026-12-22, comparing the same GLB in his other app: "the quality
// is less good on VESTA (especially the 3D wall structure)"; the dev2 trial he asked for, "all in 1 release on DEV2 so
// we can revert easily"). A lightmapped structure renders `albedo × baked light` under a uniform white fill
// (ModelLoader): every face of a wall the same, no sun, no shadow, so the stone reads flat. By day this replaces that
// with what the other app draws: the sun on each face as it turns to it, with soft shadows, and the baked light as the
// soft light of the sky — darker in corners and under roofs, as baked:
//
//     day:   finalColor = albedo × sun × N·L × shadow  +  albedo × bakedLight × FILL
//     night: finalColor = albedo × bakedLight            (unchanged: the night atlas, the lamp glow)
//
// ⚠️ THE WHITE FILL STAYS ON (review, 2026-12-22): the structure is more than its lightmapped walls — the ceilings shown
// in their own colour, a mesh without bake UVs, the panes, the vertex-lit furniture — and the fill is their only light;
// off by day, a ceiling's underside went black. It stays at 1 for all of them, and the day line takes its `albedo × 1`
// back out on the lightmapped walls alone. The sun reaches those walls and the vertex-lit structure (the stones) only.
//
// ⚠️ NO NEW PICTURE, AND NOTHING IN THE GLB: the baked light is the day lightmap the structure already wears (one upload);
// the one thing added is the sun's shadow map, 1024 px on a touch screen (about 4 MB), 2048 elsewhere, drawn again only
// when the sun moves or what casts changes (a floor shown or hidden, the ceilings), never per frame.
//
// ⚠️ THE HOOK IS THE LIGHTMAP LINE, KEPT (as lampGlow's): the snippet wraps `finalColor.rgb*=lightmapColor.rgb;` and adds
// its difference after it, so the lamp glow, which appends to the same line, keeps adding in either order.

import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { Scene } from "@babylonjs/core/scene";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { tapDebug } from "@/utils/tapDebug";
import { isCeilingMesh } from "./meshRoles";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";

/** The line the day light is wrapped around (pbrBlockFinalColorComposition): lampGlow's anchor, spelt with an empty
 *  group. ⚠️ A KEY OF ITS OWN: Babylon joins every plugin's code for one key and fills only the first `$0`, so the
 *  same key as lampGlow's would leave a bare `$0` in the shader; two keys are two passes, each wrapping the line. */
const ANCHOR = "finalColor\\.rgb\\*=lightmapColor\\.rgb;()";
/** The strengths, one place: the sun on the structure (times the scene sun's intensity), the sky's soft light on a
 *  lightmapped wall (times its baked light), and on the vertex-lit structure (times its vertex light, which also
 *  scales the sun there, as the other app does: the gaps between stones stay dark). A field so the render rig can
 *  try others; the app never writes it. */
// ⚠️ THE SHADOW OFFSET IS SMALL ON PURPOSE (owner, 2026-12-22): 0.0005/0.01 drew stripes on the white walls (the walls
// shading themselves); 0.003/0.05 cured them but opened a gap where a wall meets its ceiling, and the sun drew a band
// of light along the 2F walls. 0.001/0.02 was measured in the render rig with his GLB to do neither.
export const RELIEF = { sun: 0.8, fill: 0.8, vertexFill: 0.7, bias: 0.001, normalBias: 0.02, backFaces: false, ceilingOverlap: 0.03 };
export const RELIEF_LIGHT = "structureSun";

const GLSL = `
#ifdef DAYRELIEF
  vec3 drPre = finalColor.rgb;
#endif
$0
#ifdef DAYRELIEF
  finalColor.rgb += dayRelief.x * (drPre * (vec3(1.0) - lightmapColor.rgb) - surfaceAlbedo + surfaceAlbedo * lightmapColor.rgb * dayRelief.y);
#endif
`;

/** The VERTEX-LIT structure (ModelLoader: the baked light in each vertex's colour, the stones of a wall built as real
 *  stones among them — owner, 2026-12-22, "the 3D wall structure"): the white fill made its diffuse
 *  `albedo × vertexLight × 1`; by day it is `albedo × vertexLight × (sun + soft fill)` — the sun's part being the
 *  diffuse light less the fill's 1 — so each stone is lit on the side that faces the sun and the gaps keep their
 *  baked dark. */
const GLSL_VLIT = `
#if defined(DAYRELIEF_VLIT) && defined(VERTEXCOLOR)
  finalDiffuse = mix(finalDiffuse, surfaceAlbedo * (max(diffuseBase - vec3(1.0), vec3(0.0)) + vec3(dayRelief.z)), dayRelief.x);
#endif
`;

/** What the plugin reads per draw: 1 by day, 0 at night. */
class ReliefState { on = 0; }

class DayReliefPlugin extends MaterialPluginBase {
  constructor(material: Material, private readonly state: ReliefState, private readonly vertexLit: boolean) {
    super(material, "DayRelief", 150, { DAYRELIEF: false, DAYRELIEF_VLIT: false });
    this._enable(true);
  }
  override getClassName(): string { return "DayReliefPlugin"; }
  override isCompatible(shaderLanguage: number): boolean { return shaderLanguage === 0; }
  override prepareDefines(defines: MaterialDefines): void { defines.DAYRELIEF = true; defines.DAYRELIEF_VLIT = this.vertexLit; }
  override getUniforms() {
    return { ubo: [{ name: "dayRelief", size: 4, type: "vec4" }], fragment: "#ifdef DAYRELIEF\nuniform vec4 dayRelief;\n#endif" };
  }
  override bindForSubMesh(ubo: UniformBuffer): void { ubo.updateFloat4("dayRelief", this.state.on, RELIEF.fill, RELIEF.vertexFill, 0); }
  override getCustomCode(shaderType: string): { [pointName: string]: string } | null {
    if (shaderType !== "fragment") return null;
    return this.vertexLit ? { CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: GLSL_VLIT } : { [`!${ANCHOR}`]: GLSL };
  }
}

/** A ceiling's shadow twin made a little wider than its rooms, each piece (vertices joined by triangles: a room, or part of one) by `by` of its own size, at most a wall's thickness, away from its
 *  middle in the ceiling's plane (owner, 2026-12-22: thin lines of light across the 2F walls — the sun through the
 *  hair-thin crack the shadow map leaves where a ceiling's edge meets its wall). Its own geometry: the ceiling seen
 *  keeps its own. The ceiling's flat axis is the one it spans least. */
function widen(twin: Mesh, by: number): void {
  const pos = twin.getVerticesData(VertexBuffer.PositionKind);
  const idx = twin.getIndices();
  if (!pos || !idx || by <= 0) return;
  twin.makeGeometryUnique();
  const n = pos.length / 3;
  const span = [0, 1, 2].map((a) => { let lo = Infinity, hi = -Infinity; for (let i = a; i < pos.length; i += 3) { lo = Math.min(lo, pos[i]); hi = Math.max(hi, pos[i]); } return hi - lo; });
  const flat = span.indexOf(Math.min(...span));
  const [u, v] = [0, 1, 2].filter((a) => a !== flat);
  // never more than a wall's thickness: 0.3% of the whole ceiling (6-12 cm on a 20-40 m villa), so a large piece does
  // not stick out past the outer wall like an eave and shade its top (review, 2026-12-22)
  const cap = 0.003 * Math.max(span[u], span[v]);
  // the rooms' pieces: vertices joined by a triangle
  const root = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => { while (root[i] !== i) { root[i] = root[root[i]]; i = root[i]; } return i; };
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = find(idx[t]), b = find(idx[t + 1]), c = find(idx[t + 2]);
    root[b] = a; root[c] = a;
  }
  const sum = new Map<number, [number, number, number, number, number, number, number]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const s0 = sum.get(r) ?? [0, 0, 0, Infinity, -Infinity, Infinity, -Infinity];
    const pu = pos[i * 3 + u], pv = pos[i * 3 + v];
    sum.set(r, [s0[0] + pu, s0[1] + pv, s0[2] + 1, Math.min(s0[3], pu), Math.max(s0[4], pu), Math.min(s0[5], pv), Math.max(s0[6], pv)]);
  }
  const out = Float32Array.from(pos);
  for (let i = 0; i < n; i++) {
    const [su, sv, k, ulo, uhi, vlo, vhi] = sum.get(find(i))!;
    const cu = su / k, cv = sv / k;
    const grow = Math.min(by * Math.max(uhi - ulo, vhi - vlo), cap);
    const du = pos[i * 3 + u] - cu, dv = pos[i * 3 + v] - cv, d = Math.hypot(du, dv);
    if (d > 0) { out[i * 3 + u] += (du / d) * grow; out[i * 3 + v] += (dv / d) * grow; }
  }
  twin.setVerticesData(VertexBuffer.PositionKind, out, false);
  twin.refreshBoundingInfo();
}

/** Take a scene's day light off (a model reload, whatever the new model is). */
export function disposeDayRelief(scene: Scene): void { live.get(scene)?.dispose(); }

/** Whether a night value (0 day … 1 night) is lit by the sun: the same instant the night atlas swaps in (ModelLoader). */
export const reliefOn = (nightT: number): boolean => nightT < 0.5;

/** The scene's one DayRelief: a reload disposes the one before. */
const live = new WeakMap<Scene, DayRelief>();

export class DayRelief {
  private readonly state = new ReliefState();
  private readonly sun: DirectionalLight;
  private readonly shadows: ShadowGenerator;
  private readonly watch: Observer<Scene> | null;
  private castKey = 0;
  /** The ceilings' shadow-only twins. */
  private casters: AbstractMesh[];
  private readonly structureSet: Set<AbstractMesh>;
  private sunKey = "";

  constructor(private readonly scene: Scene, private readonly structure: AbstractMesh[],
    materials: Set<Material>, vertexLit: Set<Material> = new Set()) {
    // a model reload: the previous model's sun, shadows and watch go first
    live.get(scene)?.dispose();
    live.set(scene, this);
    this.structureSet = new Set(structure);
    for (const m of materials) new DayReliefPlugin(m, this.state, false);
    for (const m of vertexLit) new DayReliefPlugin(m, this.state, true);
    // the sun on the lightmapped walls and the vertex-lit structure alone; everything of the structure casts
    const lit = structure.filter((m) => !!m.material && (materials.has(m.material) || vertexLit.has(m.material)));
    this.sun = new DirectionalLight(RELIEF_LIGHT, new Vector3(-0.4, -1, -0.6), scene);
    this.sun.specular = new Color3(0, 0, 0);
    this.sun.intensity = 0;
    this.sun.includedOnlyMeshes = lit;
    this.sun.autoUpdateExtends = true;
    this.sun.autoCalcShadowZBounds = true;
    const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
    this.shadows = new ShadowGenerator(touch ? 1024 : 2048, this.sun);
    this.shadows.usePercentageCloserFiltering = true;
    this.shadows.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
    this.shadows.bias = RELIEF.bias;
    this.shadows.normalBias = RELIEF.normalBias;
    this.shadows.forceBackFacesOnly = RELIEF.backFaces;
    // ⚠️ A ROOM UNDER ITS CEILING STAYS IN THE SHADE (owner, 2026-12-22: "i see shadow of the palm tree on the interior
    // wall … there should be a virtual (not-visible) ceiling"): the overview hides the ceilings to show the rooms, and a
    // hidden mesh casts nothing, so the sun reached every room. Each ceiling gets a twin that only the shadow draws —
    // the same geometry (a clone shares it), no layer the cameras draw, never picked — always casting.
    this.casters = [];
    for (const m of structure) {
      if (!isCeilingMesh(m) || !(m as Mesh).clone) continue;
      const twin = (m as Mesh).clone(`${m.name}__shadow`, m.parent, true);
      if (!twin) continue;
      widen(twin as Mesh, RELIEF.ceilingOverlap);
      twin.layerMask = 0;
      twin.isPickable = false;
      twin.setEnabled(true);
      twin.isVisible = true;
      this.casters.push(twin);
    }
    const map = this.shadows.getShadowMap();
    if (map) {
      map.renderList = [...structure, ...this.casters];
      map.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
    }
    for (const m of lit) m.receiveShadows = true;
    tapDebug(`day relief: the sun on ${lit.length} of ${structure.length} structure mesh(es) by day, shadow map ${touch ? 1024 : 2048} px, fill ${RELIEF.fill}/${RELIEF.vertexFill}, sun x${RELIEF.sun}`);
    // what casts changes with the floor shown and the ceilings (overview hides them): drawn again only then
    this.watch = scene.onBeforeRenderObservable.add(() => {
      if (!this.state.on) return;
      let key = 0;
      for (let i = 0; i < this.structure.length; i++) {
        const m = this.structure[i];
        if (m.isEnabled() && m.isVisible) key = (key * 31 + i + 1) | 0;
      }
      if (key !== this.castKey) { this.castKey = key; this.redraw(); }
    });
  }

  /** The sun and the time of day, from SunController's pass. */
  update(nightT: number, sunDir: readonly [number, number, number], sunIntensity: number): void {
    const on = reliefOn(nightT);
    this.state.on = on ? 1 : 0;
    this.sun.intensity = on ? sunIntensity * RELIEF.sun : 0;
    const dir = new Vector3(...sunDir);
    this.sun.direction = dir;
    const key = `${on}|${sunDir.map((v) => v.toFixed(3)).join(",")}`;
    if (on && key !== this.sunKey) { this.sunKey = key; this.redraw(); }
  }

  private redraw(): void {
    const box = this.scene.getWorldExtends((m) => this.structureSet.has(m as AbstractMesh) && m.isEnabled());
    const centre = box.min.add(box.max).scale(0.5);
    const radius = box.max.subtract(box.min).length() / 2 || 10;
    this.sun.position = centre.subtract(this.sun.direction.normalizeToNew().scale(radius * 2));
    this.shadows.getShadowMap()?.resetRefreshCounter();
  }

  dispose(): void {
    if (live.get(this.scene) === this) live.delete(this.scene);
    if (this.watch) this.scene.onBeforeRenderObservable.remove(this.watch);
    this.sun.dispose();
    for (const c of this.casters) c.dispose(false, false);
  }
}
