// src/babylon/bulbSet.ts
// Every bulb in the villa and every light it gives — one module.
//
// ⚠️ ONE BULB'S LIGHT WAS DECIDED IN FIFTEEN PLACES IN EntityVisuals, AND THEY
// DISAGREED. Its brightness had four rules (the PointLight, written twice and
// divided among the entity's bulbs; the floor pool and the furniture light,
// not divided; the emissive); "is it a strip" had three tests; its on/off had
// two — a pool went dark with its hidden storey, the PointLight did not; the
// slider's value was held twice. 2.496.73, .75 and .77 were each that
// disagreement surfacing somewhere new. Architecture review, round 3.
//
// A bulb is one fixture mesh. Its OWN look, in every mode: it glows its light's
// colour while on; off, a real lamp stays the solid object it is, and a
// stand-in (a strip's filament, a marker for a light with no body) is not
// drawn at all (showFixture).
// What it gives, by render mode:
//   * a PointLight (every mode) — the room's real light on an unbaked villa;
//     on a lightmapped one it is kept off every glowing mesh (glowEverythingLit)
//     and lights only what the glow leaves out: glass, the fixtures, non-PBR;
//   * floor pools (baked villas — LightPoolSet);
//   * the furniture light (lightmapped villas — lampGlow.ts, fed from the pools);
//   * a cube shadow map, while on, where the walls' shadows are not baked
//     (setCastShadows) — one per entity, on its first bulb's light.
//
// ⚠️ THE LOOK AND THE SHADOW STAYED IN EntityVisuals AFTER ROUND 3, and the two
// repaint paths there disagreed: a state change set the fixture's glow, the
// light and the shadow map; the first paint set the glow and the light and
// forgot the shadow — a light already on at load cast none until it was
// toggled. A floor switch had to remember two calls. `show` is all of it now.
//
// The rules, once:
//  * a bulb is ON when its entity is on AND its storey is shown (the mesh is
//    enabled) — for every output, and again after every floor switch;
//  * a bulb is a STRIP when its longest side is STRIP_MIN_LENGTH or more; a
//    strip's light is lowered toward what is below (so it prints no hotspot
//    on its own ceiling) and, when horizontal, its pools are an even row
//    along it (LightPoolSet);
//  * an entity whose every bulb is a strip shares ONE PointLight (a cove is
//    one wash, not four hotspots);
//  * a PointLight is one fixture's worth of light shared among the entity's
//    distinct PointLights (twelve markers must not blow out to white); a pool,
//    and the furniture light it feeds, is per bulb (poolStrength);
//  * the slider scales all of them, and is held here once.
//
// Interface: addFixture (load), mergeStrips + glowEverythingLit (end of the
// load), show (a state change, and the first paint), setStrength (slider),
// resync (floor switch, or anything else that changes an input without a state
// event — it redraws the shadow maps too), invalidateShadows (a pose swap
// changed what occludes), setRooms (calibration), syncGlow (before a frame),
// clear (unload). Which rooms each lamp lights is lampRooms.ts's: it keeps up
// with the fixtures and the plan by itself, in whatever order they come.

import { WARM_GLOW_RGB } from "@/utils/lampLook";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Material } from "@babylonjs/core/Materials/material";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
// ⚠️ THE SIDE EFFECT ShadowGenerator NEEDS, AND NOTHING IMPORTED IT: `new
// ShadowGenerator` throws "ShadowGeneratorSceneComponent needs to be imported"
// without it, and tsc cannot see that. No file in src had it, so on a villa
// whose walls' shadows are not baked (lightingMode.lightShadows) the first
// light turned on threw out of EntityVisuals.apply — latent on this villa,
// which is baked. Found by driving BulbSet on Babylon's NullEngine.
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
// For its REFRESHRATE_* constants (see castShadow). Adds nothing to the bundle
// — ShadowGenerator already pulls this module in.
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import { fixtureSpots, LightPoolSet, type FixtureBounds, type LightReading, type PoolFloorProbe, type PoolRoom } from "./lightPoolSet";
import { attachLampGlow, hasLampGlow, lampGlowFor, BULB_REACH_M } from "./lampGlow";
import { isHelperMesh, structureRole } from "./meshRoles";
import type { Storeys } from "./storeys";
import type { TriangleVisitor } from "./roomLightMask";
import { LampRooms } from "./lampRooms";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";

/** The bulbs' own warm white — a fixture's baseline glow and a PointLight's
 *  colour before a state has named one. */
export const WARM_GLOW = new Color3(WARM_GLOW_RGB.r, WARM_GLOW_RGB.g, WARM_GLOW_RGB.b);
/** One fixture's worth of PointLight, at full brightness and slider 1. */
const MAX_LIGHT_INTENSITY = 1.3;
/** Metres — a fixture mesh with a side this long is a strip. */
export const STRIP_MIN_LENGTH = 1.5;
/** A strip's PointLight is lowered this fraction of the way to what is below… */
const STRIP_DROP_FRACTION = 0.45;
/** …by at most this much, so a tall room does not put it at knee height. */
const STRIP_DROP_MAX = 1.1;
/** Below this, a strip is already near what it lights and is not lowered. */
const STRIP_DROP_MIN_GAP = 0.3;
/** One cube shadow map's face size, per lit entity. */
const SHADOW_MAP_SIZE = 256;

/** One light entity's current reading and its bulbs. `reading.on` is the
 *  entity's own — the storey is folded in here, per bulb. */
export interface BulbReading { meshes: readonly AbstractMesh[]; reading: LightReading }

/** What the bulbs need from the floor: one downward probe. FloorProbe. */
type BulbFloorProbe = PoolFloorProbe;

interface StripShape { strip: boolean; horizontal: boolean }

/** THE strip rule, on a fixture's box (a mesh's, or its lamp's parts'). */
function stripShape(mesh: AbstractMesh, box: { min: Vector3; max: Vector3 } = worldBox([mesh])): StripShape {
  const size = box.max.subtract(box.min);
  return {
    strip: Math.max(size.x, size.y, size.z) >= STRIP_MIN_LENGTH,
    horizontal: Math.max(size.x, size.z) >= STRIP_MIN_LENGTH,
  };
}

/** A glTF node's mesh of several materials, as the loader names its pieces. */
const PRIMITIVE_PART = /^(.*)_primitive\d+$/;

/**
 * The meshes one lamp is made of: the mesh itself, or every piece of its glTF
 * node. A node drawn in three materials (a pendant's rod, canopy and shade)
 * imports as three meshes, "<node>_primitive0..2", children of the node.
 *
 * ⚠️ ONE LAMP, ONE FIXTURE (owner, 2026-11-19: the bright patches on the
 * balcony floor did not match the row of lamps). Each piece was a fixture of
 * its own: three pools stacked on one spot, three PointLights and three lamps
 * for the furniture light, so a pendant of three materials lit its floor three
 * times as brightly as a plain bulb beside it.
 */
function lampParts(mesh: AbstractMesh): AbstractMesh[] {
  const base = PRIMITIVE_PART.exec(mesh.name)?.[1];
  const parent = mesh.parent;
  if (base === undefined || !parent) return [mesh];
  const parts = parent.getChildMeshes(true)
    .filter((c) => c.getTotalVertices() > 0 && PRIMITIVE_PART.exec(c.name)?.[1] === base);
  return parts.includes(mesh) ? parts : [mesh];
}

/** Whether this mesh is one piece of a lamp drawn in several materials (a
 *  pendant's cord, rod or shade): a body, never a strip, however thin. */
export function isLampPiece(mesh: AbstractMesh): boolean {
  return lampParts(mesh).length > 1;
}

/** The world box around these meshes. */
function worldBox(meshes: readonly AbstractMesh[]): { min: Vector3; max: Vector3 } {
  let min: Vector3 | null = null, max: Vector3 | null = null;
  for (const m of meshes) {
    m.computeWorldMatrix(true);
    const b = m.getBoundingInfo().boundingBox;
    min = min ? Vector3.Minimize(min, b.minimumWorld) : b.minimumWorld.clone();
    max = max ? Vector3.Maximize(max, b.maximumWorld) : b.maximumWorld.clone();
  }
  return { min: min!, max: max! };
}

/**
 * Whether one bulb's light reaches the scene: the entity is on AND its mesh's
 * storey is shown (FloorManager). ONE copy for the PointLight, the pools and
 * the shadow map (2.496.185) — it was written three times, and the shadow map
 * read the entity's on alone. The fixture's own look is the exception, on
 * purpose (showFixture): a hidden storey is not drawn at all.
 */
export function litHere(r: Pick<LightReading, "on">, mesh: Pick<AbstractMesh, "isEnabled">): boolean {
  return r.on && mesh.isEnabled();
}

export class BulbSet {
  /** Keyed by fixture MESH uniqueId, so every piece of a multi-piece entity
   *  (two bedside lamps, a strip's markers) has a light. A merged strip
   *  entity stores the SAME light under several keys. */
  private readonly lights = new Map<number, PointLight>();
  /** Every fixture's box and whether it lights as a strip, whatever the villa's flavour: where its pools stand
   *  (fixtureSpots), for the villa pictures (lampSpots). A further piece of a lamp has none. */
  private readonly fixtures = new Map<number, { mesh: AbstractMesh; box: FixtureBounds; strip: boolean }>();
  /** The fixtures that are only where a light is, not a body (see addFixture). */
  private readonly standIns = new Set<number>();
  /** Clickable Glow is on: off stand-ins are drawn for their glow alone (setOffStandInsDrawn). */
  private offStandInsDrawn = false;
  // Private: BulbSet's interface is the test surface — tests reached through
  // it into the pools (round 7). What the bulbs give the glow is `lamps()`.
  private readonly pools: LightPoolSet;
  private strength = 1;
  private glowMeshes: AbstractMesh[] = [];
  /** Live cube shadow maps, keyed by the entity's representative light. */
  private readonly shadows = new Map<PointLight, ShadowGenerator>();
  private castShadows = false;
  private readonly scene: Scene;
  private readonly probe: BulbFloorProbe;
  private readonly readings: () => Iterable<BulbReading>;
  private readonly casters: () => readonly AbstractMesh[];
  private readonly rooms: LampRooms<PoolRoom>;
  /** The closed curtains' meshes: walls for the room map. */
  private closed: readonly AbstractMesh[] = [];

  constructor(
    scene: Scene,
    probe: BulbFloorProbe,
    readings: () => Iterable<BulbReading>,
    log: (line: string) => void = () => {},
    /** What a lamp's shadow map draws: the villa's static occluders. */
    casters: () => readonly AbstractMesh[] = () => [],
  ) {
    this.scene = scene;
    this.probe = probe;
    this.readings = readings;
    this.casters = casters;
    this.pools = new LightPoolSet(scene, probe, () => this.poolReadings(), log, (room) => this.rooms.bitsOf(room));
    // Each lamp lights its own room and the rooms open to it — only where the
    // glow is (a lightmapped villa).
    this.rooms = new LampRooms<PoolRoom>({
      place: (plan, openTo) => this.pools.setRooms(plan, openTo),
      walls: () => (this.glowMeshes.length ? structureTriangles(scene) : null),
      shut: () => (this.closed.length ? meshTriangles(this.closed) : null),
      draw: (mask) => lampGlowFor(scene).setMask(scene, mask),
      log,
    });
  }

  /** Whether a lit entity casts a cube shadow map (lightingMode.lightShadows:
   *  only where the walls' shadows are not already in a bake — they cost). */
  setCastShadows(on: boolean): void {
    if (on === this.castShadows) return;
    this.castShadows = on;
    if (!on) this.disposeShadows();
    else this.resync();
  }

  /** A fixture mesh found on the load path: its PointLight (off until a state
   *  turns it on) and, on a baked villa, its floor pools. A `standIn` is a
   *  shape the model has only to say where a light is (a strip's filament, a
   *  marker for a light with no body): it is drawn while its light is on, and
   *  not at all while it is off.
   *
   *  ⚠️ NOT SEE-THROUGH WHILE OFF (owner, 2026-12-05: "wouldn't the solution
   *  rather be to not generate it in the first place?"). Until 2.496.928 every
   *  off fixture went translucent (OFF_ALPHA 0.25): a lamp became a glass ghost
   *  and a strip a pale bar floating under the ceiling. */
  addFixture(mesh: AbstractMesh, withPools: boolean, standIn = false): void {
    if (standIn) this.standIns.add(mesh.uniqueId);
    // A further piece of a lamp already added shares its light; its pools
    // and its lamp for the furniture light are the first piece's (lampParts).
    const parts = lampParts(mesh);
    const shared = parts.map((p) => this.lights.get(p.uniqueId)).find(Boolean);
    if (shared) { this.lights.set(mesh.uniqueId, shared); return; }
    const box = worldBox(parts);
    const shape = stripShape(mesh, box);
    const pos = Vector3.Center(box.min, box.max);
    if (shape.strip) this.lowerStripLight(pos, mesh);
    this.lights.set(mesh.uniqueId, this.newLight(`elight_${mesh.name}_${mesh.uniqueId}`, pos));
    const bounds = { min: box.min, max: box.max, centerY: pos.y }, strip = shape.strip && shape.horizontal;
    this.fixtures.set(mesh.uniqueId, { mesh, box: bounds, strip });
    if (withPools) {
      this.pools.addFixture(mesh, bounds, strip);
      this.rooms.lampsChanged();
    }
  }

  /** Every light entity's bulbs, after the load: an entity whose every bulb is
   *  a strip shares ONE PointLight at the middle of them all. Pools stay per
   *  bulb, and learn which bulbs are one light's. */
  mergeStrips(entities: Iterable<readonly AbstractMesh[]>): void {
    const lights = [...entities];
    // Which bulbs are one light's: a lamp on a room's edge lights the room
    // its light's other lamps stand in (lightPlacement.edgeRoom).
    this.pools.setGroups(lights);
    this.rooms.lampsChanged();
    for (const meshes of lights) {
      if (meshes.length < 2 || !meshes.every((m) => stripShape(m).strip)) continue;
      let min: Vector3 | null = null, max: Vector3 | null = null;
      for (const m of meshes) {
        m.computeWorldMatrix(true);
        const b = m.getBoundingInfo().boundingBox;
        min = min ? Vector3.Minimize(min, b.minimumWorld) : b.minimumWorld.clone();
        max = max ? Vector3.Maximize(max, b.maximumWorld) : b.maximumWorld.clone();
      }
      if (!min || !max) continue;
      const pos = Vector3.Center(min, max);
      this.lowerStripLight(pos, meshes[0]);
      const gone = new Set<PointLight>();
      for (const m of meshes) {
        const l = this.lights.get(m.uniqueId);
        if (l && !gone.has(l)) { gone.add(l); l.dispose(); }
      }
      const shared = this.newLight(`elight_${meshes[0].name}_merged`, pos);
      for (const m of meshes) this.lights.set(m.uniqueId, shared);
    }
  }

  /**
   * On a lightmapped villa, EVERY lit surface takes the bulbs' light from the
   * furniture light (lampGlow.ts) — the lightmapped structure ModelLoader gave
   * it to, and here everything else lit: a curtain, a door leaf, the TV, free
   * furniture. Then every PointLight is taken off every glowing mesh: there it
   * was multiplied away, or a duplicate. Left out on purpose: the
   * stand-ins (drawn only while they glow), anything transparent (glass
   * would turn milky), unlit and non-PBR materials (markers, pools, badges).
   * Runs after the strips are merged, so it sees every light that exists.
   */
  glowEverythingLit(): void {
    // Only on a lightmapped villa — the caller asks (lightingMode.ts); it is
    // no longer inferred from whether some material already carries the glow.
    this.glowMeshes = [];
    for (const m of this.scene.meshes) {
      const mat = m.material as (PBRMaterial & { unlit?: boolean }) | null;
      if (!(mat instanceof PBRMaterial) || hasLampGlow(mat) || mat.unlit) continue;
      // A real lamp is furniture while off: lit as the chair beside it (it was
      // left out, and an off lamp drew black at night).
      if (this.standIns.has(m.uniqueId) || isHelperMesh(m)) continue;
      if (mat.alpha < 1 || mat.transparencyMode === Material.MATERIAL_ALPHABLEND) continue;
      attachLampGlow(mat);
    }
    this.glowMeshes = this.scene.meshes.filter((m) => hasLampGlow(m.material));
    for (const l of new Set(this.lights.values())) l.excludedMeshes.push(...this.glowMeshes);
    this.rooms.lampsChanged();
  }

  /** One light entity's state: every output of every bulb it has — its own
   *  glow (and, a stand-in, whether it is drawn), its light, its pools and its shadow map. */
  show(meshes: readonly AbstractMesh[], r: LightReading): void {
    for (const mesh of meshes) {
      this.showFixture(mesh, r);
      this.pools.setLight(mesh.uniqueId, { on: litHere(r, mesh), colour: r.colour, frac: r.frac });
    }
    this.paintLights(meshes, r);
    // Its storey too, as every other output (it read the entity's on alone).
    this.castShadow(meshes, meshes.some((m) => litHere(r, m)));
  }

  /** One entity's PointLights: colour, and its brightness divided among its
   *  bulbs × the strength setting. */
  private paintLights(meshes: readonly AbstractMesh[], r: LightReading): void {
    const share = new Set(meshes.map((m) => this.lights.get(m.uniqueId)).filter(Boolean)).size || 1;
    for (const mesh of meshes) {
      const on = litHere(r, mesh);
      const light = this.lights.get(mesh.uniqueId);
      if (!light) continue;
      light.diffuse = r.colour;
      light.intensity = on ? (MAX_LIGHT_INTENSITY * r.frac * this.strength) / share : 0;
      // Off lights leave every shader's light loop entirely — an all-off villa
      // pays nothing for them.
      light.setEnabled(on);
    }
  }

  /**
   * Every bulb of `entities` dark for a villa picture (villaPictureCapture), until the returned function: no glow of
   * its own, no light from its PointLight, no furniture light. The pools are not drawn in a picture at all.
   * ⚠️ HELD AT ZERO, NEVER SWITCHED OFF: a light switched off or on, and a fixture's opaque/blended switch, recompile
   * every shader they reach, and a mesh whose shader is compiling is not drawn: the fixtures would blink out on screen
   * once the picture is taken. Brightness, glow colour and the furniture light's lamp count are uniforms.
   */
  darkForPicture(entities: Iterable<readonly AbstractMesh[]>): () => void {
    const kept: { mat: PBRMaterial | StandardMaterial; emissive: Color3 }[] = [];
    for (const meshes of entities) {
      for (const m of meshes) {
        const mat = m.material;
        if (!(mat instanceof PBRMaterial || mat instanceof StandardMaterial)) continue;
        kept.push({ mat, emissive: mat.emissiveColor.clone() });
        mat.emissiveColor = Color3.Black();
      }
    }
    const lit = [...new Set(this.lights.values())].map((l) => ({ l, intensity: l.intensity }));
    for (const { l } of lit) l.intensity = 0;
    const glowBack = lampGlowFor(this.scene).suspend();
    return () => {
      for (const { mat, emissive } of kept) mat.emissiveColor = emissive;
      for (const { l, intensity } of lit) l.intensity = intensity;
      glowBack();
      // a state that arrived meanwhile wins over what was kept
      this.resync();
    };
  }

  /** Re-render every live shadow map ONCE on the next frame — the set of
   *  VISIBLE occluders changed (a floor switch, a door or curtain pose).
   *  Never for the camera or a light's brightness: a depth map drawn from the
   *  light's position cannot change with either. */
  invalidateShadows(): void {
    for (const gen of this.shadows.values()) gen.getShadowMap()?.resetRefreshCounter();
  }

  /** The curtains now closed (their shown closed pose): lamp light stops at
   *  them as at a wall. Only a change redraws the room map. */
  setClosedCurtains(meshes: readonly AbstractMesh[]): void {
    if (meshes.length === this.closed.length && meshes.every((m, i) => m === this.closed[i])) return;
    this.closed = meshes;
    this.rooms.curtainsMoved();
  }

  /** Settings' "Light effect strength". Returns whether it changed. */
  setStrength(value: number): boolean {
    if (value === this.strength) return false;
    this.strength = value;
    // Strength is brightness only: the pools repaint themselves (once), the
    // PointLights here. It used to resync everything — the pools a second
    // time, every fixture's look, and every shadow map, which a light's
    // brightness cannot change (see invalidateShadows).
    this.pools.setStrength(value);
    for (const { meshes, reading } of this.readings()) this.paintLights(meshes, reading);
    return true;
  }

  /** Settings' Clickable Glow: an off strip or marker stays drawn, writing no colour and no depth, so its blue glow
   *  shows and nothing of the strip itself. Returns whether it changed.
   *
   *  ⚠️ AN OFF STRIP HAD NO CLICKABLE GLOW (owner, 2026-12-06: "the lights bulbs and lines are not appearing when the
   *  user select the glow clickable object feature … the LED line here, when it's turned off"). An off stand-in is
   *  `visibility` 0 (14fc54b58, the translucent stand-ins removed), and Babylon does not draw a mesh at 0 at all:
   *  its blue overlay and outline (SceneManager.applyHighlight) went with it.
   *
   *  ⚠️ NOT A FAINT VISIBILITY (owner, 2026-12-06, 2.496.944 on the laptop: black bars and dots). A visibility of
   *  0.001 is see-through only while the material blends, and a lamp material forced opaque drew it solid, emissive
   *  black. Colour and depth writes off hide it on every material; Babylon restores both before it draws the glow. */
  setOffStandInsDrawn(on: boolean): boolean {
    if (on === this.offStandInsDrawn) return false;
    this.offStandInsDrawn = on;
    this.resync();
    return true;
  }

  /** Repaint every bulb from the current readings — after a floor switch (a
   *  hidden storey's bulbs go dark, PointLights included) or anything else
   *  that changes an input without a state event. */
  resync(): void {
    for (const { meshes, reading } of this.readings()) this.show(meshes, reading);
    // What occludes a lamp changed with whatever called this (a storey hidden
    // or shown); the maps render once and then hold.
    this.invalidateShadows();
  }

  /** The calibrated villa plan: the pools take their rooms' shapes and
   *  floors, and the lamps their rooms — now, or once fixtures exist. */
  setRooms(plan: Storeys<PoolRoom>): void { this.rooms.setPlan(plan); }

  /** How this device holds its lights to their rooms, for the `render` report. */
  roomReport(): { roomMap: boolean; lamps: number; lampsNoRoom: number } {
    this.rooms.settle();
    const { lamps, noRoom } = this.pools.roomCounts();
    return { roomMap: this.rooms.hasMap, lamps, lampsNoRoom: noRoom };
  }

  /** Where each fixture's pools stand and each one's share of its light (fixtureSpots), on every villa, pools or
   *  not: the villa pictures light a lamp exactly where the 3D view's pool would be (EntityVisuals.lampSpots). */
  lampSpots(): { mesh: AbstractMesh; x: number; z: number; scale: number }[] {
    return [...this.fixtures.values()].flatMap(({ mesh, box, strip }) => fixtureSpots(box, strip).map((s) => ({ mesh, ...s })));
  }

  /** Where every lamp's light stands, settled first: the render rig's read. */
  placements(): ReturnType<LightPoolSet["placed"]> {
    this.rooms.settle();
    return this.pools.placed();
  }

  /** The versioned model URL the room map's wall answers are kept under;
   *  null keeps nothing. */
  setCacheKey(key: string | null): void { this.rooms.setCacheKey(key); }

  /** The light the bulbs that are on give the furniture light (lampGlow):
   *  one lamp per pool, where its placement says it stands. */
  lamps(): ReturnType<LightPoolSet["glowLamps"]> {
    this.rooms.settle();
    return this.pools.glowLamps();
  }

  /** Before EVERY frame: hand the pools that are on to the furniture light,
   *  which merges them only when they changed (LampGlowState.set). Never with
   *  the camera: more lamps than it holds are merged the same way from every
   *  view (lampGlow.fitLamps).
   *
   *  ⚠️ NOT GATED ON THE POOLS' VERSION (owner's screenshot, 2026-10-17,
   *  2.496.407). Until 2.496.406 this villa (51 lamps on, 32 shown) re-sent the
   *  lamps every frame for the camera; 2.496.407 sent them only when the
   *  version moved, and the furniture went unlit — some change to the lamps
   *  does not move it. The lamps themselves are the key now. */
  syncGlow(): void {
    // Ungated: the pools take their rooms' shapes on every villa.
    this.rooms.settle();
    if (!this.glowMeshes.length) return;
    lampGlowFor(this.scene).set(this.lamps());
  }

  /** Unload: every light and pool of the outgoing model. */
  clear(): void {
    this.disposeShadows();
    new Set(this.lights.values()).forEach((l) => l.dispose());
    this.lights.clear();
    this.fixtures.clear();
    this.standIns.clear();
    this.pools.clear();
    this.glowMeshes = [];
    this.closed = [];
    this.rooms.lampsChanged();
  }

  /** Every bulb's reading as the pools want it: per mesh, the storey folded in. */
  private *poolReadings(): Iterable<[number, LightReading]> {
    for (const { meshes, reading } of this.readings()) {
      for (const mesh of meshes) yield [mesh.uniqueId, { ...reading, on: litHere(reading, mesh) }];
    }
  }

  /** The fixture's own look: its light's colour as glow while on; off, a lamp
   *  as it is made and a stand-in not drawn. The ENTITY's on, not the
   *  storey's — a hidden storey's meshes are not drawn at all.
   *  `visibility` 0, not isVisible: Babylon skips drawing it, and a tap on
   *  where the strip runs still finds it (picking reads isVisible). */
  private showFixture(mesh: AbstractMesh, r: LightReading): void {
    const mat = mesh.material;
    if (this.standIns.has(mesh.uniqueId)) {
      // off under Clickable Glow: drawn with no colour and no depth, so only its blue glow shows (setOffStandInsDrawn)
      const glowOnly = !r.on && this.offStandInsDrawn;
      mesh.visibility = r.on || glowOnly ? 1 : 0;
      if (mat) { mat.disableColorWrite = glowOnly; mat.disableDepthWrite = glowOnly; }
    }
    const glow = r.on ? r.colour.scale(r.frac) : Color3.Black();
    if (mat instanceof PBRMaterial || mat instanceof StandardMaterial) mat.emissiveColor = glow;
  }

  /**
   * Make walls block a lamp's light, where they are not baked: ONE cube shadow
   * map per light ENTITY, on its first bulb's light — a strip's markers are
   * clustered and one occluder covers them, so twelve markers cost one map.
   * Created when the entity turns on, disposed when it turns off: an off light
   * costs nothing.
   *
   * ⚠️ RENDERED ONCE, NOT EVERY FRAME. Babylon's default refresh is every
   * frame, and a PointLight's map is a CUBE — six full-geometry depth passes a
   * frame per lit fixture, forever, since lights-on is a house's resting state
   * (reported as the device heating slowly while the app stayed open). A map
   * drawn from a fixed light over static casters changes only when the visible
   * occluders do, which is what invalidateShadows is for.
   */
  private castShadow(meshes: readonly AbstractMesh[], on: boolean): void {
    let light: PointLight | undefined;
    for (const m of meshes) { light = this.lights.get(m.uniqueId); if (light) break; }
    if (!light) return;
    const existing = this.shadows.get(light);
    if (!on || !this.castShadows) {
      if (existing) { existing.dispose(); this.shadows.delete(light); }
      return;
    }
    if (existing) return;
    const gen = new ShadowGenerator(SHADOW_MAP_SIZE, light);
    gen.usePoissonSampling = true; // cheap soft edge; blur-ESM isn't supported for cube maps
    const map = gen.getShadowMap();
    if (map) {
      const casters = this.casters();
      map.renderList = casters.slice();
      for (const c of casters) c.receiveShadows = true;
      map.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
    }
    this.shadows.set(light, gen);
  }

  private disposeShadows(): void {
    for (const gen of this.shadows.values()) gen.dispose();
    this.shadows.clear();
  }

  /** A strip mounted flush against a ceiling or wall: a light AT it prints a
   *  hard hotspot on that surface, so lower it partway toward what is below —
   *  the visible "LED line" stays the mesh's own emissive. */
  private lowerStripLight(pos: Vector3, exclude: AbstractMesh): void {
    const surfaceY = this.probe.below(pos.x, pos.y, pos.z, exclude);
    const gap = surfaceY === null ? 0 : pos.y - surfaceY;
    if (gap > STRIP_DROP_MIN_GAP) pos.y -= Math.min(STRIP_DROP_MAX, gap * STRIP_DROP_FRACTION);
  }

  /** A diffuse-only, shadowless PointLight, created OFF. No specular: on a
   *  glossy floor its lobe is a glint that slides with the camera. */
  private newLight(name: string, pos: Vector3): PointLight {
    const light = new PointLight(name, pos, this.scene);
    light.intensity = 0;
    light.range = BULB_REACH_M;
    light.diffuse = WARM_GLOW.clone();
    light.specular = Color3.Black();
    light.setEnabled(false);
    return light;
  }
}

/** The villa's opaque walls and slabs as world-space triangles: what the room
 *  map reads the walls from. Never a ceiling, glass, furniture or a helper. */
function structureTriangles(scene: Scene): TriangleVisitor {
  return meshTriangles(scene.meshes.filter((m) => {
    if (isHelperMesh(m)) return false;
    const role = structureRole(m);
    if (!role.isStructure || role.isCeiling) return false;
    const mat = m.material;
    return !(mat && (mat.alpha < 1 || mat.transparencyMode === Material.MATERIAL_ALPHABLEND));
  }));
}

/** These meshes as world-space triangles. */
function meshTriangles(meshes: readonly AbstractMesh[]): TriangleVisitor {
  return (visit) => {
    const world = new Matrix();
    for (const m of meshes) {
      const pos = m.getVerticesData(VertexBuffer.PositionKind);
      const idx = m.getIndices();
      if (!pos || !idx) continue;
      world.copyFrom(m.computeWorldMatrix(true));
      const w = world.m;
      const wp = new Float32Array(pos.length);
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2];
        wp[i] = x * w[0] + y * w[4] + z * w[8] + w[12];
        wp[i + 1] = x * w[1] + y * w[5] + z * w[9] + w[13];
        wp[i + 2] = x * w[2] + y * w[6] + z * w[10] + w[14];
      }
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
        visit(wp[a], wp[a + 1], wp[a + 2], wp[b], wp[b + 1], wp[b + 2], wp[c], wp[c + 1], wp[c + 2]);
      }
    }
  };
}
