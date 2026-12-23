// src/babylon/meshRoles.ts
// "What IS this mesh?" — asked of the mesh's own DATA first, and only then
// guessed from its name.
//
// THE PROBLEM THIS SOLVES
// The app has to know which meshes are the villa's structure (walls, slabs,
// ceilings), which storey each belongs to, and which are the always-visible
// exterior. That knowledge is produced by the Blender pipeline, which computes
// it exactly and then — historically — encoded it ONLY in the object's NAME:
// "Structure", "Structure_L2", "Structure_Exterior". Five separate places in
// this app re-derived it by regex-matching those literal English strings.
//
// That coupled the whole app to one pipeline's naming CONVENTION rather than to
// data. Any villa whose structural meshes were named differently — a different
// exporter, a hand-authored GLB, a plan authored in a language other than
// English — would load with no floor switching, no exterior group and no
// structural occluders for camera beams, with nothing on screen to explain why.
// The same applied to the wall/curtain/stair vocabulary lists elsewhere: they
// were English-and-French word lists masquerading as geometry classification.
//
// THE FIX
// blender_pipeline.py ≥2.13.0 stamps the semantics it already knows into the
// glTF `extras` of each structural node (vk_role / vk_level / vk_exterior).
// Babylon surfaces those as `mesh.metadata.gltf.extras`. This module reads that
// FIRST, and falls back to the legacy name patterns only when a GLB carries no
// metadata — so an older GLB keeps working unchanged, while any newly-built
// villa is self-describing regardless of what its meshes happen to be called.
//
// Adding a new structural fact should mean adding a `vk_*` key here and in the
// pipeline — never another word list.

import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { normaliseMeshName, inferTypeFromEntityId } from "../config/EntityMap";

/** glTF `extras` keys written by blender_pipeline.py's _stamp_structure_roles.
 *  Kept in one place so the pipeline contract is greppable from both sides. */
const ROLE_KEY = "vk_role";
const LEVEL_KEY = "vk_level";
const EXTERIOR_KEY = "vk_exterior";
/** The pipeline's word that this file's materials carry physical shine values: a real roughness and reflection
 *  strength, written from the author's own settings (pipeline 2.60.0). A file without it carries an importer's
 *  leftovers there, and the app draws no reflection from them (surfaceShine.ts). */
const MATERIALS_KEY = "vk_materials";
/** How the bake LIT this ceiling — see StructureRole.ceilingLight. */
const CEILING_LIGHT_KEY = "vk_ceiling_light";
/** Colour of a vertex-lit mesh's NIGHT light, which COLOR_0's fourth channel
 *  carries as a luminance only — see vertexLitNightTint. */
const VLIT_NIGHT_TINT_KEY = "vk_vlit_night_tint";

/** LEGACY fallback only — the pre-2.13.0 pipeline's naming convention. Used
 *  exclusively when a mesh carries no `vk_role`, so a GLB built before the
 *  metadata existed still loads with working floors and occluders. New
 *  behaviour must never be added here; add it to the metadata instead. */
const LEGACY_STRUCTURE_RE = /^Structure(?:_L(\d+)|_Exterior)?$/i;
const LEGACY_EXTERIOR_RE = /^Structure_Exterior$/i;

interface StructureRole {
  /** True when this mesh is villa structure (walls/slabs/ceilings), as opposed
   *  to furniture, an entity-bound prop, or a helper mesh. */
  isStructure: boolean;
  /**
   * True for a CEILING that the pipeline shipped as its own object
   * (`vk_role: "ceiling"`, pipeline ≥2.23.0) — the one structural part the app
   * has to hide per VIEW: a walk-through needs a lid overhead, the top-down
   * overview is a cut-away that a lid turns into a picture of the lid.
   *
   * ⚠️ Still `isStructure: true`. A ceiling occludes, belongs to a storey, and
   * must keep taking part in floor indexing, camera-beam clipping and the badge
   * wall cull — everything that asks "is this the villa's shell". Only its
   * VISIBILITY is special, so only visibility reads this flag. A GLB older than
   * 2.23.0 has no such object and every field here reads exactly as before.
   */
  isCeiling: boolean;
  /** Storey index: 0 = ground floor / exterior, 1.. = upper storeys. Note the
   *  pipeline's own convention — "Structure" (no suffix) and
   *  "Structure_Exterior" are both level 0; "Structure_L2" is level 2. */
  level: number;
  /** The always-visible outdoor group (ground, plot, ground-rooted planting),
   *  which is never hidden by floor switching. */
  isExterior: boolean;
  /**
   * How the BAKE treated this ceiling's lighting, stamped by the pipeline's
   * `--ceiling-lighting` option. The app must match it or the ceiling is lit
   * twice or not at all:
   *
   *   "exempt"  (default, and what every GLB before this stamp did) — the
   *             ceiling was baked under the open-sky split, where its underside
   *             is the face the fiction removes and therefore receives almost
   *             nothing. Its lightmap is near-black and must be WITHHELD; the
   *             surface shows its authored colour, flat, toned to sit among the
   *             lit walls.
   *   "ambient" — the ceiling group was baked under a uniform ambient instead,
   *             so its lightmap carries real, usable light. Withholding it
   *             there would throw that away and flatten the very thing the
   *             option exists to produce, so the ceiling is lit like any other
   *             surface and gets no tone.
   */
  ceilingLight: "exempt" | "ambient";
}

const NOT_STRUCTURE: StructureRole = {
  isStructure: false, isCeiling: false, level: 0, isExterior: false,
  ceilingLight: "exempt",
};

function ownExtras(node: { metadata?: unknown }): Record<string, unknown> | null {
  const meta = node.metadata as { gltf?: { extras?: Record<string, unknown> } } | undefined;
  const extras = meta?.gltf?.extras;
  return extras && typeof extras === "object" ? extras : null;
}

/**
 * The `extras` object Babylon attached from the glTF node, if any.
 *
 * ⚠️ **THE STAMP LIVES ON THE PARENT, AND UNTIL 2.471.0 NOTHING EVER READ IT.**
 * Babylon's glTF loader splits a multi-primitive mesh into `<name>_primitive<N>`
 * CHILDREN and leaves the node's `extras` on the parent — and a baked villa's
 * `Structure` carries ~190 primitives, so essentially every structural mesh in
 * the scene is one of those children. This function asked the child, found
 * nothing, and every caller fell through to the legacy NAME convention.
 *
 * Proven from the shipped GLB, not inferred: its `Structure_Ceiling_L0` node
 * carries `{"vk_role":"ceiling","vk_level":0,"vk_exterior":false}`, while the
 * app's own census printed `0 stamped vk_role=ceiling` on every single capture.
 *
 * That made the whole `vk_*` contract decorative. meshRoles' header calls the
 * stamp the mechanism a new structural fact should use — and it could not work,
 * so the app has been inferring structure from names all along. That is not a
 * cosmetic gap: the name path is why `fan.ceiling_fan_*` was classified as a
 * CEILING (2.457.0), and it is what breaks first on a villa whose author names
 * things differently, which is exactly the case this add-on has to survive.
 *
 * The hop is deliberately narrow — one level, and only when the child's name is
 * the parent's plus `_primitive<N>`. That is precisely Babylon's split
 * convention, so a mesh cannot inherit a role from an unrelated ancestor it
 * merely happens to be parented under.
 */
function gltfExtras(mesh: AbstractMesh): Record<string, unknown> | null {
  const own = ownExtras(mesh);
  if (own) return own;
  const parent = mesh.parent;
  if (!parent) return null;
  const stem = mesh.name.replace(/_primitive\d+$/, "");
  if (stem === mesh.name || parent.name !== stem) return null;
  return ownExtras(parent);
}

/**
 * Classify a mesh. Metadata wins; the name is only consulted when the GLB
 * predates the metadata.
 */
/** A stair, in the languages the plans and models have used. ONE list:
 *  storeys.ts (rooms and meshes) and structureSet.ts (collision, climbing)
 *  each had their own and they had drifted — escalera/steps in one,
 *  step/marche in the other (2.496.200). */
export const STAIR_NAME_RE = /stair|steps?\b|escalier|escalera|marche|scala|treppe|stufe|trap\b/i;

/** Whether the pipeline stamped this structure mesh's materials as carrying physical shine values. */
export function hasPhysicalMaterials(mesh: AbstractMesh): boolean {
  return gltfExtras(mesh)?.[MATERIALS_KEY] === "physical";
}

export function structureRole(mesh: AbstractMesh): StructureRole {
  const extras = gltfExtras(mesh);
  const role = extras?.[ROLE_KEY];
  // "ceiling" is structure that the app must be able to hide per view — see
  // StructureRole.isCeiling. Both roles read the same level/exterior keys.
  if (role === "structure" || role === "ceiling") {
    const rawLevel = extras![LEVEL_KEY];
    const level = typeof rawLevel === "number" && Number.isFinite(rawLevel)
      ? Math.max(0, Math.trunc(rawLevel))
      : 0;
    return {
      isStructure: true,
      isCeiling: role === "ceiling",
      level,
      isExterior: extras![EXTERIOR_KEY] === true,
      ceilingLight: extras![CEILING_LIGHT_KEY] === "ambient" ? "ambient" : "exempt",
    };
  }

  // Legacy GLB: fall back to the old naming convention.
  const name = normaliseMeshName(mesh.name);
  const m = LEGACY_STRUCTURE_RE.exec(name);
  if (!m) return NOT_STRUCTURE;
  return {
    isStructure: true,
    // The legacy name convention predates ceiling objects entirely, so a GLB
    // that reaches this fallback has none — `applyStructure`'s name/height
    // heuristic is what classifies a ceiling there, exactly as before.
    isCeiling: false,
    level: m[1] ? Number(m[1]) : 0,
    isExterior: LEGACY_EXTERIOR_RE.test(name),
    // A GLB old enough to need the name fallback predates the stamp, and every
    // one of them was baked the only way that existed then.
    ceilingLight: "exempt",
  };
}

/**
 * Is this mesh a ceiling, as far as anything running AFTER `applyStructure` is
 * concerned — stamp first, then the resolved metadata flag.
 *
 * ⚠️ THE SECOND ANSWER TO A QUESTION CLAUDE.md SAYS HAS ONE, converged here by
 * /dry-audit (2.479.0). `isCeilingMesh` below is the CLASSIFIER: stamp or name,
 * minus devices, and it is what ModelLoader and `applyStructure` use to DECIDE.
 * By the time anything else asks, that decision has already been made and
 * written to `metadata.isCeiling` — including the height heuristic, which lives
 * at its call site because it needs a computed world bbox and which the
 * classifier therefore cannot see.
 *
 * So consumers need the RESOLVED answer, not the classifier, and between
 * 2.474.0 and 2.478.0 seven of them wrote it inline as
 * `structureRole(m).isCeiling || m.metadata?.isCeiling === true`. One wrote only
 * half of it. Seven copies of one predicate is the shape of bug this project
 * has paid for twice; this is the one reader they now share.
 *
 * ⚠️ NOT interchangeable with `isCeilingMesh`. Use that to CLASSIFY (before the
 * stamp exists), this to ASK (after). A caller that picks the wrong one gets a
 * height-detected ceiling wrong in one direction or a device wrong in the other.
 */
export function isResolvedCeiling(mesh: AbstractMesh): boolean {
  if (structureRole(mesh).isCeiling) return true;
  return (mesh.metadata as { isCeiling?: boolean } | null)?.isCeiling === true;
}

/**
 * A CEILING/ROOF surface — pipeline stamp first, name second.
 *
 * ONE predicate, because three subsystems have to agree about it and two of them
 * cannot see each other's work: `SceneManager.applyStructure` decides its
 * VISIBILITY per view, and `ModelLoader` decides its LIGHTING — and ModelLoader
 * runs FIRST, before any tag applyStructure could leave behind. They were
 * disagreeing in exactly that gap (2.448.0): a villa whose SweetHome rooms have
 * "Display ceiling" on exports its ceilings as their own NAMED objects, which
 * the pipeline never fuses into `Structure`, so `isStructureMesh` is false for
 * them — and ModelLoader's lightmap pass skips every non-structure mesh. The
 * result was eleven ceilings that `applyStructure` dutifully made visible and
 * that rendered BLACK, because they got no lightmap, no uniform fill light, and
 * no exclusion from the scene's other lights. Reported as "I still don't see the
 * ceiling in FPS" against a debug line that said eleven were shown.
 *
 * The NAME list is the legacy half and stays deliberately short — see this
 * file's header on why new behaviour goes in a `vk_*` key instead. Height-based
 * detection is NOT here: it needs a computed world bounding box, so it stays at
 * its one call site in applyStructure.
 */
const CEILING_NAME_RE = /ceiling|plafond|toiture|toit(?!ure)/i;

export function isCeilingMesh(mesh: AbstractMesh): boolean {
  if (structureRole(mesh).isCeiling) return true;
  // ⚠️ A DEVICE IS NEVER A CEILING, however it is named (2.457.0). The name
  // pattern above is an unanchored substring — this codebase's own recurring
  // false-positive source — and "ceiling" is a word HA users put in device
  // names constantly: an owner capture listed nineteen of these, every
  // `fan.ceiling_fan_*` and every `light.*_light_ceiling_center*` in the villa.
  //
  // The consequence was not cosmetic. ModelLoader treats a ceiling as exempt
  // from the lightmap, zeroes its environment and specular intensity and scales
  // its albedo by CEILING_TONE (0.45), so every ceiling FAN and ceiling LIGHT in
  // the model was being darkened to 45% and stripped of its lighting — which is
  // why they render near-black. It also explains a 19-mesh disagreement between
  // this predicate's two callers that had been open for three releases:
  // `applyStructure` happens to test `inferTypeFromEntityId` earlier in its own
  // loop and `continue`s, so it never reached the ceiling branch for these;
  // ModelLoader has no such guard and took all of them.
  //
  // The guard belongs HERE rather than in either caller, for the reason 2.448.0
  // made this one predicate: two subsystems that must agree cannot each carry
  // their own half of the rule. Generic by construction — it asks the shared
  // entity-id convention what this mesh IS, and names no device and no villa.
  if (inferTypeFromEntityId(normaliseMeshName(mesh.name))) return false;
  return CEILING_NAME_RE.test(normaliseMeshName(mesh.name));
}

/**
 * THE ceiling rule, from facts about one mesh — pure, value-tested
 * (tests/oracles/mesh_roles_rules.mjs).
 *
 * ⚠️ IT WAS HALF IN meshRoles AND HALF INLINE IN structureSet (round 11,
 * 2.496.170): the stamp and the name here (`isCeilingMesh`), the height
 * heuristic and the degenerate-carrier exclusion inside StructureSet.apply's
 * loop, where no test could reach them without building a scene.
 *
 * `named` is isCeilingMesh (the pipeline stamp or the legacy name). The
 * height guess applies only to a mesh that is NOT pipeline structure (a
 * pipeline slab is thin and high by design — the 2F floor hole). A mesh
 * with no area, or the pipeline's own BAKED_ carrier, is never a ceiling.
 * Heights are METRES — the scene after normalizeScale.
 *
 * ModelLoader asks only `named`, on purpose: it runs BEFORE normalizeScale,
 * in the GLB's own units, so the height guess cannot be asked there — and
 * the two ceiling branches it has (the lightmap exemption, CEILING_TONE) act
 * on pipeline-stamped ceilings, which a height-guessed mesh never is.
 */
export function ceilingVerdict(f: {
  named: boolean;
  pipelineStructure: boolean;
  name: string;
  /** Larger horizontal side of the world bounding box, metres. */
  footMax: number;
  minY: number;
  height: number;
}): boolean {
  if (f.footMax < 0.01 || f.name.startsWith("BAKED_")) return false;
  return f.named || (!f.pipelineStructure && f.minY > 2.5 && f.height < 0.35);
}

/**
 * Whether a mesh the glass rules did not take LOOKS like a window pane — two
 * large sides and one thin — for the load record's "pane candidates" list.
 * `size` is the mesh's bounding box in the GLB's OWN units and `modelHeight`
 * the whole model's, since this runs before normalizeScale.
 *
 * ⚠️ IT SAID `> 40` (round 11, 2.496.170): forty CENTIMETRES on a SweetHome
 * export, forty METRES on a GLB authored in metres — where the list could
 * then never name anything. The unit is inferred from the model's height as
 * a power of ten (a building is under 60 m tall): a pane is at least 40 cm
 * on both large sides.
 */
export function looksLikePane(size: readonly [number, number, number], modelHeight: number): boolean {
  let unitsPerMetre = 1;
  while (modelHeight / unitsPerMetre > 60) unitsPerMetre *= 10;
  const [thin, mid, big] = [...size].sort((a, b) => a - b);
  const min = 0.4 * unitsPerMetre;
  return big > min && mid > min && thin < mid * 0.2;
}

/**
 * The colour a vertex-lit mesh's night light is drawn in. Small furniture can
 * carry its baked light PER VERTEX instead of in the lightmap (COLOR_0: RGB is
 * the day light, the fourth channel the night light as a LUMINANCE, not an
 * alpha); the pipeline stamps the night light's colour beside it, so the night
 * colour is this tint times that luminance. A mesh without the stamp gets
 * white: the night light keeps its brightness, merely without its colour.
 */
export function vertexLitNightTint(mesh: AbstractMesh): [number, number, number] {
  const raw = gltfExtras(mesh)?.[VLIT_NIGHT_TINT_KEY];
  if (Array.isArray(raw) && raw.length >= 3 && raw.slice(0, 3).every((v) => typeof v === "number" && Number.isFinite(v))) {
    return [raw[0], raw[1], raw[2]];
  }
  return [1, 1, 1];
}

/** Convenience: is this mesh part of the villa's structure at all? */
export function isStructureMesh(mesh: AbstractMesh): boolean {
  return structureRole(mesh).isStructure;
}

/**
 * Whether a mesh should BLOCK a camera's motion beam.
 *
 * Structure only — deliberately NOT the full shadow-caster set. A beam's reach
 * is the minimum across several rays sampled around the cone's surface (see
 * CameraBeams.clippedLength), so letting furniture, curtains or door trim
 * count as occluders collapses the whole cone to a stub whenever any one of
 * those rays clips a nearby object, even with a clear view straight ahead.
 * Walls, slabs and the exterior shell are the things a camera genuinely cannot
 * see through.
 */
export function blocksCameraBeam(mesh: AbstractMesh): boolean {
  return isStructureMesh(mesh);
}

/**
 * A mesh this app added to the scene — a badge halo, a room-glow surface, a
 * camera beam, a light pool. Not part of the villa, and never an answer to any
 * ray.
 *
 * ⚠️ TWO CONVENTIONS, ONE MEANING, AND SIX CALLERS EACH REMEMBERING A DIFFERENT
 * SUBSET. `metadata.isMarker` is what the current helpers stamp themselves
 * with; the `halo_`/`label_` name prefixes are the older convention and still
 * in the tree. Three of the six ray predicates tested both, two tested only the
 * stamp, and one tested only the names.
 */
export function isHelperMesh(mesh: AbstractMesh): boolean {
  if ((mesh.metadata as { isMarker?: boolean } | null)?.isMarker === true) return true;
  return /^(halo_|label_|marker)/i.test(mesh.name);
}

/** Which meshes a ray may answer with. See `rayTargets`. */
interface RayFilter {
  /** Require `isPickable`. Default true — pass false for a set resolved ONCE
   *  at load time, where liveness is the caller's own business. */
  pickable?: boolean;
  /** Require `isVisible`. Default true. */
  visible?: boolean;
  /** Require `isEnabled()`. Default true. */
  enabled?: boolean;
  /** Only the structural shell — floor slabs, walls — so a ray lands on the
   *  floor rather than on a table top. */
  structural?: boolean;
  /** Only meshes that take part in collision. */
  collidable?: boolean;
}

/**
 * THE predicate for "what may this ray hit", built once.
 *
 * ⚠️ IT WAS COMPOSED SIX TIMES FROM THE SAME FIVE TERMS, AND TWO OF THE SIX
 * WERE MISSING THE CEILING RULE. `groundCamera`'s own comment records the
 * story: a ceiling IS structure — it occludes and belongs to a storey — so the
 * moment the pipeline started peeling real ceilings, a downward ray grounded
 * the walker ON TOP of the one over the living room, an eye at 4.1 m above a
 * floor measured at 0.00. 2.474.0 fixed two entry points, 2.476.0 fixed a
 * third and fourth, and `walkToScreen` — wired live from the tap handler — was
 * still the fifth asker with no ceiling term at all.
 *
 * ⚠️ THE CEILING AND HELPER EXCLUSIONS ARE NOT FLAGS. Every flag here can only
 * ever NARROW the set; nothing a caller passes or forgets can widen it back
 * onto a ceiling. That is the opposite arrangement from the optional argument
 * this codebase removed from `effectiveCategory`, where an omission silently
 * RELAXED the rule — and the difference is deliberate: an omission here costs
 * precision, never safety.
 *
 * ⚠️ THE THREE LIVENESS TERMS DEFAULT TO REQUIRED and each existing caller
 * states the ones it deliberately does without, so no site's behaviour moved
 * except the two that gained the ceiling rule.
 */
export function rayTargets(filter: RayFilter = {}): (mesh: AbstractMesh) => boolean {
  const { pickable = true, visible = true, enabled = true,
          structural = false, collidable = false } = filter;
  return (mesh: AbstractMesh): boolean => {
    if (pickable && !mesh.isPickable) return false;
    if (visible && !mesh.isVisible) return false;
    if (enabled && !mesh.isEnabled()) return false;
    if (structural && (mesh.metadata as { isStructure?: boolean } | null)?.isStructure !== true) {
      return false;
    }
    if (collidable && !mesh.checkCollisions) return false;
    if (isHelperMesh(mesh)) return false;
    // ⚠️ LAST AND UNCONDITIONAL. You cannot walk on a ceiling, stand under one
    // by raycast, or be grounded onto one.
    return !isResolvedCeiling(mesh);
  };
}
