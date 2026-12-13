// src/babylon/clickableGlow.ts
// How a device's 3D object shows it can be tapped: the blue "clickable" glow
// (Settings' Clickable Glow), and the one rule that says which objects a tap
// opens. EntityVisuals owns one ClickableGlow beside its other live device
// looks and hands it every input as it moves (the config, the floor, a pose
// swap, a re-index, the room plan); the glow decides itself what each change
// re-judges. The PickHandler asks the same `tapTarget`, so every object that
// glows is one a tap opens.
//
// ⚠️ IT WAS JUDGED ONLY AT LOAD, ON A FLOOR CHANGE AND ON A FEW SETTINGS
// (SceneManager.applyHighlight, owner 2026-12-14): a curtain, shutter or door
// that moved after load lost its glow, its new pose having been hidden when the
// glow was put on, until the floor or a setting changed. A profile switch that
// only denied a kind never re-judged it. PickHandler "mirrored" the rule in its
// own copy.
//
// ⚠️ THE GLOW IS SCOPED TO THE FLOOR LOOKED AT, A TAP IS NOT. Floors are
// cumulative downward: from the upper floor the ground floor's garden lights,
// gate, pool, facade shutters and outdoor cameras are drawn and answer a tap.
// The glow adds the active floor to the tap rule (`glows`), so 1F devices do
// not glow while 2F is looked at; they still open.
//
// ⚠️ ONE PAINTER FOR THE OUTLINE AND OVERLAY. A climate device's running
// outline (its window's status colour) writes the same mesh fields as the blue
// glow; it skipped climate entirely so the two would not fight, and an AC unit
// that was off never glowed (owner, 2026-12-14: it glows blue like everything
// else you can tap, and keeps its outline while running). Both looks are
// painted here: the status outline wins, the blue shows otherwise. The villa
// pictures take them off through `suspend`, never by hand.
//
// By value on NullEngine: tests/oracles/clickable_glow.mjs.

import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Node } from "@babylonjs/core/node";
import type { AppConfig } from "@/config/AppConfig";
import { resolveMeshToMapping } from "@/config/EntityMap";
import type { EntityMapping, EntityType } from "@/types/scene.types";
import { sliceChanged } from "./entityMapDiff";
import { onActiveFloor, stampedFloor } from "./floorOf";
import { axisWorldScale } from "./meshUnits";
// Mesh.renderOutline / renderOverlay — see babylonSideEffects.
import "./babylonSideEffects";

/** What the glow and the tap read from the config: the setting, which mesh is which device, the profile's denied
 *  kinds and families folded in (permissions.filterConfigForRole), the family filter. */
export type GlowConfig = Pick<AppConfig, "highlightInteractive" | "entityMap" | "meshBindings" | "deniedTypes" | "hiddenCategories">;

/** A node and up to this many minus one of its parents are asked: the GLB splits one object into parts. */
const TAP_DEPTH = 4;

/** The device behind this node: its own name, else its parents' (TAP_DEPTH), the first that `accept` takes. */
export function deviceOf(
  node: Node | null,
  resolve: (name: string) => EntityMapping | null,
  accept: (mapping: EntityMapping) => boolean = () => true,
): EntityMapping | null {
  let n: Node | null = node;
  for (let depth = 0; n && depth < TAP_DEPTH; depth++, n = n.parent) {
    const mapping = resolve(n.name);
    if (mapping && accept(mapping)) return mapping;
  }
  return null;
}

// The blue glow's look, unchanged since 2.4xx (SceneManager.applyHighlight): an
// outline rim for close-up views and a translucent tint over the whole object,
// which is what stays visible from the whole-villa overview. Both are drawn by
// the forward-pass outline renderer, never an EffectLayer: it was a
// HighlightLayer once, and two EffectLayers at once corrupt each other where
// their meshes overlap on screen (BabylonJS/Babylon.js#4463; an LED strip
// printed cut segments near a highlighted curtain).
const BLUE = new Color3(0.25, 0.55, 1.0);
const BLUE_ALPHA = 0.3;
/** Metres: the rim, for both looks. A LOCAL offset in the shader, so converted through axisWorldScale (the GLB keeps
 *  centimetre vertex data under a 0.01 root). */
const OUTLINE_WORLD_WIDTH = 0.04;
// 0.3 blended so faintly with the device's own (often light-coloured) material
// that a running AC read as pale pink rather than red — see colors.ts.
const STATUS_ALPHA = 0.55;

export type GlowLook = "blue" | "status" | "none";

export class ClickableGlow {
  private config: GlowConfig;
  private floor = 1;
  private suspended = false;
  /** Every object of the loaded model, as the last re-index handed them. */
  private meshes: readonly AbstractMesh[] = [];
  /** The objects that glow now (tappable, drawn, on the floor looked at, the setting on). */
  private readonly blue = new Set<Mesh>();
  /** A running climate device's outline colour, per mesh: it wins over the blue. */
  private readonly status = new Map<Mesh, Color3>();
  /** Does the map admit this device now (EntityVisuals.admitted: it holds the live device_class a family reads). */
  private readonly admitted: (entityId: string, type: EntityType) => boolean;

  constructor(config: GlowConfig, admitted: (entityId: string, type: EntityType) => boolean) {
    this.config = config;
    this.admitted = admitted;
  }

  /** The device this object belongs to under this config, whatever the floor and the filters (the PickHandler makes
   *  such objects pickable once, at load). */
  deviceOf(node: Node | null): EntityMapping | null {
    return deviceOf(node, this.resolve);
  }

  /** The device a tap on this object opens, or null: a device of a kind the profile may see, admitted by the family
   *  filter, on any floor drawn (the raycast only hits drawn objects). THE rule: an object glows only when this
   *  answers, and every object that glows answers a tap. */
  tapTarget(node: Node | null): EntityMapping | null {
    return deviceOf(node, this.resolve, (m) => this.admitted(m.entityId, m.type));
  }

  /** A new config (a setting, an edit, a profile switch): the glow is judged again when what it reads changed. Returns
   *  whether anything was judged. */
  setConfig(config: GlowConfig): boolean {
    const prev = this.config;
    this.config = config;
    const changed = config.highlightInteractive !== prev.highlightInteractive
      || config.entityMap !== prev.entityMap
      || sliceChanged(config.meshBindings, prev.meshBindings)
      || sliceChanged(config.deniedTypes, prev.deniedTypes)
      || sliceChanged(config.hiddenCategories, prev.hiddenCategories);
    if (changed) this.judge();
    return changed;
  }

  /** The floor looked at (FloorManager). */
  setFloor(floor: number): void {
    if (floor === this.floor) return;
    this.floor = floor;
    this.judge();
  }

  /** Show one pose of a device and hide the others (`isVisible`; FloorManager owns `setEnabled`): the shown pose glows,
   *  the hidden ones stop. Returns whether any pose changed. */
  showPose(byWord: ReadonlyMap<string, readonly AbstractMesh[]>, chosen: string): boolean {
    let changed = false;
    for (const [word, meshes] of byWord) {
      const show = word === chosen;
      for (const mesh of meshes) {
        if (mesh.isVisible !== show) changed = true;
        mesh.isVisible = show;
      }
    }
    if (changed) for (const meshes of byWord.values()) for (const m of meshes) this.judgeOne(m);
    return changed;
  }

  /** A new model or a re-index: these are the objects judged from now on. */
  setMeshes(meshes: readonly AbstractMesh[]): void {
    const kept = new Set(meshes);
    for (const m of this.blue) if (!kept.has(m)) { this.blue.delete(m); this.paint(m); }
    for (const m of this.status.keys()) if (!kept.has(m)) { this.status.delete(m); this.paint(m); }
    this.meshes = meshes;
    this.judge();
  }

  /** Judge every object again (the room plan was fitted: the floors' stamps). */
  judge(): void {
    for (const m of this.meshes) this.judgeOne(m);
  }

  /** A climate device's running outline in its status colour, or null when it stops. */
  setStatusOutline(mesh: AbstractMesh, color: Color3 | null): void {
    if (!(mesh instanceof Mesh)) return;
    if (color) this.status.set(mesh, color);
    else if (!this.status.delete(mesh)) return;
    this.paint(mesh);
  }

  /** The villa pictures: every outline off while one is taken (`true`), back as judged meanwhile (`false`). */
  suspend(on: boolean): void {
    if (on === this.suspended) return;
    this.suspended = on;
    for (const m of new Set([...this.blue, ...this.status.keys()])) this.paint(m);
  }

  /** What this object shows now. */
  look(mesh: AbstractMesh): GlowLook {
    if (!(mesh instanceof Mesh)) return "none";
    return this.status.has(mesh) ? "status" : this.blue.has(mesh) ? "blue" : "none";
  }

  /** The objects judged to glow (a running AC's among them, painted its status colour). */
  glowing(): ReadonlySet<AbstractMesh> {
    return this.blue;
  }

  dispose(): void {
    this.blue.clear();
    this.status.clear();
    this.meshes = [];
  }

  private readonly resolve = (name: string): EntityMapping | null =>
    resolveMeshToMapping(name, this.config.entityMap, this.config.meshBindings, this.config.deniedTypes);

  /** The tap rule, drawn, on the floor looked at, the setting on. */
  private glows(m: AbstractMesh): m is Mesh {
    return this.config.highlightInteractive && m instanceof Mesh && m.isEnabled() && m.isVisible
      && onActiveFloor(stampedFloor(m), this.floor) && !!this.tapTarget(m);
  }

  private judgeOne(m: AbstractMesh): void {
    const want = this.glows(m);
    if (!(m instanceof Mesh) || want === this.blue.has(m)) return;
    if (want) this.blue.add(m); else this.blue.delete(m);
    this.paint(m);
  }

  /** The one writer of a device mesh's outline and overlay. */
  private paint(m: Mesh): void {
    const color = this.suspended ? null : this.status.get(m) ?? (this.blue.has(m) ? BLUE : null);
    if (!color) {
      if (m.renderOutline) m.renderOutline = false;
      if (m.renderOverlay) m.renderOverlay = false;
      return;
    }
    // Outline offset follows the vertex normal, so one scalar; the model scales x/y/z together.
    const unit = axisWorldScale(m);
    const localScale = unit.x || unit.y || unit.z || 1;
    m.outlineColor = color;
    m.outlineWidth = OUTLINE_WORLD_WIDTH / localScale;
    m.renderOutline = true;
    m.overlayColor = color;
    m.overlayAlpha = color === BLUE ? BLUE_ALPHA : STATUS_ALPHA;
    m.renderOverlay = true;
  }
}
