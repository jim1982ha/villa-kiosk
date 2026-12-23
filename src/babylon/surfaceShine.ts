// src/babylon/surfaceShine.ts
// SHINE ON THE VILLA'S OWN SURFACES (owner, 2026-12-23: "wood, stone, fabric and metal look painted instead of having
// grain and shine"; agreed step 1: "each family of surface ... gets its own right amount of shine, and reflects the
// sun and VESTA's built-in sky. You would see polished floors and metal catch the light, and matt walls stay matt").
//
// ⚠️ WHY NOTHING SHONE. The baked structure (lightmapped walls and floors, vertex-lit furniture) is drawn as
// `colour × baked light` under a white light with no highlight, its environment and highlights set to zero
// (ModelLoader), because the bake already holds all the soft light and the environment would light it twice. That also
// removed the one part the bake cannot hold: what a surface reflects towards the eye, which changes as the view moves.
// 2.496.47 put a better sky in the environment and was taken back (2.496.48): it reached none of these materials.
//
// What this adds, and only this: the reflection. The baked light stays the whole soft light.
//
//     pixel = (as before) + sky (outdoors) or room (indoors) reflected × baked light × how much this surface reflects
//                           at this angle
//                         + sun's highlight × sun reaching the pixel (its shadows, from dayRelief's sun)
//
// ⚠️ HOW SHINY IS THE FILE'S WORD, NEVER A NAME. The amount is the material's own values, as the file carries them
// and Babylon reads them: its roughness, its reflection strength (KHR_materials_specular), its index, its metal part.
// A material the file marks matt (strength 0) reflects exactly nothing. No material, room or villa is named here.
//
// ⚠️ ONLY ON A FILE THAT SAYS ITS VALUES ARE REAL (owner, 2026-12-23: the new look "does nothing until a model file
// with [it] is loaded"). Files made before pipeline 2.60.0 carry an importer's leftovers in those fields (a roughness
// squeezed into 0.64 to 0.97, an index of 1): read as they stand they greyed a cloth table runner and left the wood
// dull. ModelLoader attaches this only when the file carries the pipeline's stamp (meshRoles.hasPhysicalMaterials);
// nothing is guessed or converted here.
//
// ⚠️ INDOORS A SURFACE REFLECTS ITS ROOM, NOT THE SKY (2026-12-23: the open sky reflected through a ceiling laid a
// blue haze on a table). The room is not captured (a capture per room was tried: 0.4 MB and six drawings of the villa
// each, for a picture so blurred by these surfaces' roughness that it was a warm grey): it is the baked light at the
// surface, which is the room's light, brighter towards the walls than towards the ceiling. Indoors is the pipeline's
// own word (meshRoles: structure that is not the exterior group), read per mesh as a shader variant.
//
// ⚠️ NO PICTURE, NO LIGHT, NO EXTRA DRAWING: the sky is its three colours computed per pixel (builtInSky.ts), so
// every device shows the same, the ones without the environment picture too (iOS); the sun's highlight reads the
// sunlight the pixel already received (`diffuseBase − 1`: the structure's only lights are the white fill, exactly 1,
// and dayRelief's sun with its shadows). Nothing is copied: the materials, the draw calls and the pictures are those
// of before.
//
// ⚠️ THE HOOK IS BABYLON'S SHADER: the snippet reads `normalW`, `viewDirectionW`, `roughness`, `specularEnvironmentR0`,
// `specularEnvironmentR90`, `diffuseBase`, `lightmapColor`, `vColor` and adds to `finalColor` at
// CUSTOM_FRAGMENT_BEFORE_FOG. A Babylon upgrade that renames one fails the shader's build, seen at once in the render
// rig (.scratch/render-rig, `shine=`); tests/oracles/surface_shine.mjs runs the arithmetic itself (SHINE_TERM).

import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { Scene } from "@babylonjs/core/scene";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { tapDebug } from "@/utils/tapDebug";
import { hasPhysicalMaterials, structureRole } from "./meshRoles";
import { BUILT_IN_SKY, SKY_CURVE, skyLinear } from "./builtInSky";

const f = (v: number) => v.toFixed(4);

/** The strengths, one place. `night`: how much of the sky's brightness a surface reflects after dark, as a grey (the
 *  built-in sky is a daytime sky; at night what a surface reflects is the room, which the baked night light stands
 *  for). */
export const SHINE = { night: 0.4,
  /** Indoors, how bright the room is in a reflection, as a part of the baked light at the surface: towards its
   *  walls, and straight up or down. */
  roomSide: 0.6, roomAway: 0.35,
  /** The grain: the relief between a picture's black and its white, metres; the length on the surface its slope is
   *  read over, metres (never the screen's pixel: see GRAIN_STEP); the steepest tilt it may give (a tangent); and how
   *  much of the surface one screen pixel may cover (metres) for the grain to be whole, and to be gone. */
  grainDepth: 0.006, grainStep: 0.006, grainMax: 0.2, grainNear: 0.006, grainFar: 0.025 };

/**
 * ⚠️ THE GRAIN IS READ OVER A LENGTH ON THE SURFACE, NEVER OVER A SCREEN PIXEL (owner's phone, 2026-12-23: "it doesn't
 * look very good": a table covered in pale specks). The slope was the picture's change from one screen pixel to the
 * next: on a dense screen (2449 pixels wide) a pixel is smaller than the picture's own dot, so the slope was the
 * picture's compression noise, at its steepest, and every dot flared; a 1000 pixel screen showed streaks. Now the
 * picture is read at two points `grainStep` apart on the surface (or one pixel apart where a pixel covers more), from
 * the picture's copy whose dots are that size, so every screen reads the same relief.
 * In: how the point on the surface moves from one screen pixel to the next, across `aX,aY,aZ` and down `bX,bY,bZ`.
 * Out: `grSa`, `grSb`: how many pixels across and down the two readings are apart.
 */
export const GRAIN_STEP: ReadonlyArray<readonly [string, string]> = [
  ["grLa", "max(sqrt(aX * aX + aY * aY + aZ * aZ), 0.000001)"], ["grLb", "max(sqrt(bX * bX + bY * bY + bZ * bZ), 0.000001)"],
  ["grSa", `clamp(${f(SHINE.grainStep)} / grLa, 1.0, 64.0)`], ["grSb", `clamp(${f(SHINE.grainStep)} / grLb, 1.0, 64.0)`],
];

/**
 * The grain: the normal a reflection is computed with, from the brightness of the surface's own picture (as SHINE_TERM:
 * each line valid as GLSL and as JavaScript; after GRAIN_STEP).
 * In: the surface's normal on the viewer's side `gX,gY,gZ`; the pixel's moves `a`, `b` and GRAIN_STEP's `grSa`,
 * `grSb`; how the picture's brightness changes between the two readings across, `hA`, and down, `hB`.
 * Out: `nX,nY,nZ`, of length 1: the same normal where the picture is flat or far, tilted away from the brighter side
 * elsewhere, never past `grainMax` whatever the picture's contrast; `grTilt`, that tilt (a tangent), which widens the
 * highlight (SHINE_TERM's `rough`) so that no single pixel flares.
 */
export const GRAIN_TERM: ReadonlyArray<readonly [string, string]> = [
  ["sX", "aX * grSa"], ["sY", "aY * grSa"], ["sZ", "aZ * grSa"], ["tX", "bX * grSb"], ["tY", "bY * grSb"], ["tZ", "bZ * grSb"],
  ["grPx", "tY * gZ - tZ * gY"], ["grPy", "tZ * gX - tX * gZ"], ["grPz", "tX * gY - tY * gX"],
  ["grQx", "gY * sZ - gZ * sY"], ["grQy", "gZ * sX - gX * sZ"], ["grQz", "gX * sY - gY * sX"],
  ["grDet", "sX * grPx + sY * grPy + sZ * grPz"],
  ["grSx", "hA * grPx + hB * grQx"], ["grSy", "hA * grPy + hB * grQy"], ["grSz", "hA * grPz + hB * grQz"],
  ["grFoot", "0.5 * (grLa + grLb)"],
  ["grFade", `1.0 - clamp((grFoot - ${f(SHINE.grainNear)}) / ${f(SHINE.grainFar - SHINE.grainNear)}, 0.0, 1.0)`],
  ["grK", `${f(SHINE.grainDepth)} * grFade * sign(grDet)`],
  ["grLen", "abs(grK) * sqrt(grSx * grSx + grSy * grSy + grSz * grSz)"],
  ["grCap", `${f(SHINE.grainMax)} * abs(grDet)`],
  ["grLim", "grLen > grCap ? grCap / grLen : 1.0"],
  ["grTilt", "abs(grDet) > 0.0 ? grLen * grLim / abs(grDet) : 0.0"],
  ["grMx", "abs(grDet) * gX - grK * grLim * grSx"], ["grMy", "abs(grDet) * gY - grK * grLim * grSy"], ["grMz", "abs(grDet) * gZ - grK * grLim * grSz"],
  ["grMl", "sqrt(grMx * grMx + grMy * grMy + grMz * grMz)"],
  ["nX", "grMl > 0.0 ? grMx / grMl : gX"], ["nY", "grMl > 0.0 ? grMy / grMl : gY"], ["nZ", "grMl > 0.0 ? grMz / grMl : gZ"],
];

/** The roughness a grained point reflects with: the file's, wider where the grain tilts the surface (a tilt inside
 *  one pixel is a rougher surface, not a brighter dot). In: the file's `fileRough`, GRAIN_TERM's `grTilt`. */
export const GRAIN_ROUGH = "min(sqrt(fileRough * fileRough + grTilt), 1.0)";

/**
 * How a surface reflects, as plain arithmetic the shader and the tests both run (each line `name = expression`, valid
 * as GLSL and as JavaScript, as lampGlow's GLOW_TERM).
 * In: the surface's normal on the viewer's side `nX,nY,nZ`, the direction to the eye `vX,vY,vZ`, the direction to the
 * sun `lX,lY,lZ` (all of length 1), the file's roughness `rough`.
 * Out: `shT`, how far the reflected sky is from the horizon's colour (towards the sky's when `shRy` ≥ 0, the ground's
 * below); `shA`, `shB`, the parts of the material's head-on and grazing reflectance that reach the eye from the sky
 * (Karis 2014's fit of the environment's response); `shDV` and `shFc`, the sun's highlight (GGX and its height-
 * correlated visibility, as Babylon's own lights) and how far towards the grazing reflectance it is (Schlick).
 */
export const SHINE_TERM: ReadonlyArray<readonly [string, string]> = [
  ["shR", "clamp(rough, 0.05, 1.0)"],
  ["shNV", "max(nX * vX + nY * vY + nZ * vZ, 0.0001)"],
  ["shRy", "2.0 * shNV * nY - vY"],
  ["shT", `pow(abs(shRy), ${f(SKY_CURVE)}) * (1.0 - shR)`],
  ["shK", "min((1.0 - shR) * (1.0 - shR), exp2(-9.28 * shNV)) * (1.0 - shR) + 0.0425 - 0.0275 * shR"],
  ["shA", "1.04 - 0.572 * shR - 1.04 * shK"],
  ["shB", "max(1.04 * shK - 0.04 + 0.022 * shR, 0.0)"],
  ["shHx", "vX + lX"],
  ["shHy", "vY + lY"],
  ["shHz", "vZ + lZ"],
  ["shHl", "max(sqrt(shHx * shHx + shHy * shHy + shHz * shHz), 0.0001)"],
  ["shNH", "clamp((nX * shHx + nY * shHy + nZ * shHz) / shHl, 0.0, 1.0)"],
  ["shVH", "clamp((vX * shHx + vY * shHy + vZ * shHz) / shHl, 0.0, 1.0)"],
  ["shNL", "max(nX * lX + nY * lY + nZ * lZ, 0.0001)"],
  ["shA2", "(shR * shR + 0.0005) * (shR * shR + 0.0005)"],
  ["shDd", "shNH * shNH * (shA2 - 1.0) + 1.0"],
  ["shVis", "0.5 / (shNL * sqrt(shNV * shNV * (1.0 - shA2) + shA2) + shNV * sqrt(shNL * shNL * (1.0 - shA2) + shA2))"],
  ["shDV", "shA2 / (3.14159265 * shDd * shDd) * shVis"],
  ["shFc", "pow(1.0 - shVH, 5.0)"],
];

const vec3 = (c: readonly [number, number, number]) => `vec3(${c.map(f).join(", ")})`;

const GLSL = `
#if defined(SURFACESHINE) && !defined(UNLIT)
// the screen's differences are taken for every pixel (a rule of the shading language); everything else only where the
// file gives the surface any reflection at all: a matt wall or floor costs one comparison
vec3 shDa = dFdx(vPositionW); vec3 shDb = dFdy(vPositionW);
#ifdef ALBEDO
vec2 shUv = vAlbedoUV + uvOffset; vec2 shUa = dFdx(shUv); vec2 shUb = dFdy(shUv);
#endif
if (max(max(specularEnvironmentR90.r, specularEnvironmentR90.g), specularEnvironmentR90.b) + max(max(specularEnvironmentR0.r, specularEnvironmentR0.g), specularEnvironmentR0.b) > 0.0) {
  // the side the viewer sees is the side that reflects (a thin slab can carry its normal the other way)
  vec3 shN = dot(normalW, viewDirectionW) < 0.0 ? -normalW : normalW;
  float gX = shN.x; float gY = shN.y; float gZ = shN.z;
  // the grain: the relief read from the surface's own colour picture (none on a flat colour)
  float aX = shDa.x; float aY = shDa.y; float aZ = shDa.z;
  float bX = shDb.x; float bY = shDb.y; float bZ = shDb.z;
${GRAIN_STEP.map(([name, expr]) => `  float ${name} = ${expr};`).join("\n")}
#ifdef ALBEDO
  // two readings of the picture a fixed length apart on the surface, from its copy whose dots are that length
  vec2 shHa = 0.5 * grSa * shUa; vec2 shHb = 0.5 * grSb * shUb;
  highp vec2 shDots = vec2(textureSize(albedoSampler, 0));
  float shLod = max(log2(max(max(length(shHa * shDots), length(shHb * shDots)) * 2.0, 1.0)), 0.0);
  float hA = dot(textureLod(albedoSampler, shUv + shHa, shLod).rgb - textureLod(albedoSampler, shUv - shHa, shLod).rgb, vec3(0.2126, 0.7152, 0.0722));
  float hB = dot(textureLod(albedoSampler, shUv + shHb, shLod).rgb - textureLod(albedoSampler, shUv - shHb, shLod).rgb, vec3(0.2126, 0.7152, 0.0722));
#else
  float hA = 0.0; float hB = 0.0;
#endif
${GRAIN_TERM.map(([name, expr]) => `  float ${name} = ${expr};`).join("\n")}
  float vX = viewDirectionW.x; float vY = viewDirectionW.y; float vZ = viewDirectionW.z;
  float lX = surfaceShineSun.x; float lY = surfaceShineSun.y; float lZ = surfaceShineSun.z;
  float fileRough = roughness;
  float rough = ${GRAIN_ROUGH};
${SHINE_TERM.map(([name, expr]) => `  float ${name} = ${expr};`).join("\n")}
#ifdef SURFACESHINE_ROOM
  // indoors a surface reflects its room, not the sky above the ceiling: the room's own light (the baked light, below),
  // brightest towards the walls and windows, less towards the ceiling and the floor
  vec3 shSky = vec3(mix(${f(SHINE.roomSide)}, ${f(SHINE.roomAway)}, shT));
#else
  vec3 shSky = mix(${vec3(skyLinear(BUILT_IN_SKY.horizon))}, shRy >= 0.0 ? ${vec3(skyLinear(BUILT_IN_SKY.sky))} : ${vec3(skyLinear(BUILT_IN_SKY.ground))}, shT);
  shSky = mix(shSky, vec3(dot(shSky, vec3(0.2126, 0.7152, 0.0722))), surfaceShine.y) * surfaceShine.x;
#endif
  // the baked light is how much of the sky reaches this point: none in a dark room, none at night where no lamp was baked
#if defined(LIGHTMAP) && defined(USELIGHTMAPASSHADOWMAP)
  shSky *= lightmapColor.rgb;
#elif defined(VERTEXCOLOR)
  shSky *= vColor.rgb;
#endif
  vec3 shOut = shSky * (specularEnvironmentR0 * shA + specularEnvironmentR90 * shB);
  // the sunlight this pixel received (dayRelief's sun, its shadows in it), over the white fill's 1
  vec3 shSunLit = max(diffuseBase - vec3(1.0), vec3(0.0));
  shOut += shSunLit * (specularEnvironmentR0 + (specularEnvironmentR90 - specularEnvironmentR0) * shFc) * shDV;
  finalColor.rgb += shOut;
}
#endif
`;

/** What every shining material reads per draw. */
class ShineState {
  /** The setting: off, the shader is the one of before. */
  on = true;
  /** Which baked light is on: the night one. */
  night = false;
  /** The direction to the sun. */
  sun: [number, number, number] = [0, 1, 0];
}

class SurfaceShinePlugin extends MaterialPluginBase {
  private readonly state: ShineState;
  constructor(material: Material, state: ShineState) {
    super(material, "SurfaceShine", 160, { SURFACESHINE: false, SURFACESHINE_ROOM: false });
    this.state = state;
    this._enable(true);
  }
  override getClassName(): string { return "SurfaceShinePlugin"; }
  override isCompatible(shaderLanguage: number): boolean { return shaderLanguage === 0; }
  override prepareDefines(defines: MaterialDefines, scene: Scene, mesh: AbstractMesh): void {
    // the grain reads the picture's slope (dFdx/dFdy, textureLod): a WebGL1 device keeps today's look instead of a shader that does not build
    const on = this.state.on && ((scene.getEngine() as { webGLVersion?: number }).webGLVersion ?? 1) >= 2;
    defines.SURFACESHINE = on;
    // per mesh, not per material: the same material indoors and outdoors is two shaders, never two materials
    const role = structureRole(mesh);
    defines.SURFACESHINE_ROOM = on && role.isStructure && !role.isExterior;
  }
  override getUniforms() {
    return {
      ubo: [{ name: "surfaceShine", size: 4, type: "vec4" }, { name: "surfaceShineSun", size: 4, type: "vec4" }],
      fragment: "#ifdef SURFACESHINE\nuniform vec4 surfaceShine;\nuniform vec4 surfaceShineSun;\n#endif",
    };
  }
  override bindForSubMesh(ubo: UniformBuffer): void {
    const s = this.state;
    ubo.updateFloat4("surfaceShine", s.night ? SHINE.night : 1, s.night ? 1 : 0, 0, 0);
    ubo.updateFloat4("surfaceShineSun", s.sun[0], s.sun[1], s.sun[2], 0);
  }
  override getCustomCode(shaderType: string): { [pointName: string]: string } | null {
    return shaderType === "fragment" ? { CUSTOM_FRAGMENT_BEFORE_FOG: GLSL } : null;
  }
  /** The setting changed: the shader is built again with or without the reflection. */
  refresh(): void { this.markAllDefinesAsDirty(); }
}

/** A model's reflections, or none: only a structure whose file says its shine values are real has any (the header). */
export function shineFor(structure: readonly AbstractMesh[], materials: Iterable<Material>): SurfaceShine | undefined {
  return structure.some(hasPhysicalMaterials) ? new SurfaceShine(materials) : undefined;
}

/** The reflection on a baked structure's materials: made once per model (ModelLoader), driven by SunController. */
export class SurfaceShine {
  private readonly state = new ShineState();
  private readonly plugins: SurfaceShinePlugin[] = [];

  /** @param materials the structure's lit materials: the lightmapped ones and the vertex-lit ones. */
  constructor(materials: Iterable<Material>) {
    for (const m of materials) this.plugins.push(new SurfaceShinePlugin(m, this.state));
    tapDebug(`surface shine: ${this.plugins.length} material(s) reflect the sun, the sky or their room by the file's own values`);
  }

  /** Whether the reflection is drawn (Settings, "Surface shine"). */
  get on(): boolean { return this.state.on; }

  /** From SunController's pass: the setting, the time of day (0 day … 1 night) and where the sun's light travels. */
  update(on: boolean, nightT: number, sunTravels: readonly [number, number, number]): void {
    const len = Math.hypot(sunTravels[0], sunTravels[1], sunTravels[2]) || 1;
    this.state.sun = [-sunTravels[0] / len, -sunTravels[1] / len, -sunTravels[2] / len];
    // the same instant the night light swaps in (ModelLoader, dayRelief.reliefOn)
    this.state.night = nightT >= 0.5;
    if (on !== this.state.on) {
      this.state.on = on;
      for (const p of this.plugins) p.refresh();
    }
  }
}
