// src/config/EntityMap.ts
//
// Maps GLB mesh names -> HA entity metadata.
//
// The convention: interactive objects are named in SweetHome 3D *with their
// full HA entity_id* (e.g. "camera.hallway_cam"), which is what the Blender
// pipeline emits. So the primary key is the entity_id itself, and
// `resolveMeshToMapping()` (below) matches a tapped mesh by entity_id, by a
// "[type]_[room]" alias, or by a sanitised form (dots -> underscores, which
// some glTF exporters emit).
//
// This file ships NO device data. Both tables below are deliberately empty —
// the map is built at runtime by auto-detection + Advanced Settings and lives
// in the stored config, which is the single source of truth. Nothing specific
// to one villa belongs in shipped code; see the tables' own comments.

import type { Category, EntityMapping, EntityType } from "@/types/scene.types";
import { ENTITY_DOMAINS } from "@/types/ha.types";
import { domainOf, isDomain, isPicture } from "@/utils/entityDomain";
import { GUARDED_DOMAINS } from "@/utils/domainRules";

export type { EntityMapping, EntityType };

/**
 * Seed entity map — intentionally EMPTY.
 *
 * This used to ship ~22 literal entries for the ONE villa this app was first
 * built against (real entity_ids, labels and room names). That predated the
 * Config Editor and auto-detection, and once those existed nobody removed the
 * seed — so every install, on any villa, started with two dozen devices that
 * belong to somebody else's house. Worse, DEFAULT_CONFIG is spread UNDER
 * stored config on load (AppConfig's loadConfig did), so deleting one of
 * those entries in the UI silently came back on the next reload — a real bug
 * users hit as "stale entities I can't get rid of".
 *
 * The map is populated at runtime instead: auto-detection binds meshes named
 * with their entity_id, and anything else is bound by hand in Advanced
 * Settings. Both write to the stored config, which is the single source of
 * truth. Keep this empty — nothing specific to any one villa belongs in the
 * shipped code.
 */
export const ENTITY_MAP: Record<string, EntityMapping> = {};

/**
 * Alias table for the "[type]_[room]" Blender naming convention — also
 * intentionally EMPTY, and for the same reason: the entries it used to hold
 * were hand-written for one specific villa's devices.
 *
 * The lookup that consumes it (resolveMeshUnchecked strategy 2) is kept, so a
 * future villa can reintroduce aliases as DATA if its model ever uses that
 * convention. Meshes named with a real entity_id — what the pipeline actually
 * emits — are matched by strategies 1 and 3 and never needed this.
 */
const MESH_ALIASES: Record<string, string> = {};

/** Infer a panel/entity type from an entity_id domain prefix. */
/** What kind of device `entityId` is: as the map drew it (`drawn`, its mesh's mapping), else as saved in Advanced
 *  Settings (`saved`), else from its id, else a sensor. ⚠️ ONE ANSWER (architecture review A, 2026-10-22): written out
 *  at four places, one of which skipped the map's own mapping — the room of a sensor found in the 3D model stayed
 *  dark (2.496.479), a device group's member read as its saved type only. */
export function deviceTypeOf(entityId: string, drawn?: { type: EntityType } | null, saved?: { type?: EntityType } | null): EntityType {
  return drawn?.type ?? saved?.type ?? inferTypeFromEntityId(entityId) ?? "sensor";
}

/** What a profile is denied the sight of: a drawn type, or a whole domain it lacks the capability for
 *  (domainRules.GUARDED_DOMAINS: a siren, the owner's). In a role's `deniedTypes`. */
export type DeniedKind = EntityType | string;

/** Is `entityId` in a guarded domain this denial list names. Only a guarded domain is denied as a whole: a denied
 *  TYPE ("binary_sensor" for a guest) still lets a device of that domain drawn as another type through, as before. */
export function isDeniedDomain(entityId: string, denied: readonly DeniedKind[]): boolean {
  const domain = domainOf(entityId);
  return denied.includes(domain) && GUARDED_DOMAINS.some(([d]) => d === domain);
}

export function inferTypeFromEntityId(entityId: string): EntityType | null {
  if (isPicture(entityId)) return "camera";
  // ⚠️ A SIREN IS DRAWN AS A SWITCH (owner, 2026-12-04: a siren placed in the model did not show at all): on or off,
  // its window the switch's. Sounding it always asks, and it is the owner's only (devicePower.switchAsk, permissions).
  if (isDomain(entityId, "siren")) return "switch";
  const domain = domainOf(entityId);
  return (ENTITY_DOMAINS as readonly string[]).includes(domain) ? (domain as EntityType) : null;
}

/** Collapse an immediately-repeated leading word-group — "master bedroom
 *  master bedroom light ceiling" → "master bedroom light ceiling". This
 *  villa's HA integration names several devices <area>_<area>_<domain>_
 *  <fixture>: the area prefix HA itself adds is ALSO already baked into the
 *  device's own configured name, so the raw entity_id doubles it verbatim.
 *  Longest possible repeat wins first, so a 2-word area name ("master
 *  bedroom") dedupes as one unit rather than leaving one copy of "bedroom"
 *  behind. */
function dedupeRepeatedPrefix(words: string[]): string[] {
  for (let len = Math.floor(words.length / 2); len >= 1; len--) {
    const a = words.slice(0, len).join(" ").toLowerCase();
    const b = words.slice(len, 2 * len).join(" ").toLowerCase();
    if (a === b) return [...words.slice(0, len), ...words.slice(2 * len)];
  }
  return words;
}

/** Underscore→space, dedupe a repeated leading phrase (see
 *  dedupeRepeatedPrefix), then Title Case each remaining word — the shared
 *  core of prettifyEntitySlug (derives its raw string from an entity_id) and
 *  displayLabelFor's own guard against a raw-slug HA friendly_name (some
 *  integrations/YAML entities default friendly_name to the bare object_id
 *  verbatim, which otherwise reached a panel title unprettified). Falls back
 *  to the original string if it somehow dedupes/splits to nothing. */
function prettifyRaw(raw: string): string {
  const words = dedupeRepeatedPrefix(raw.replace(/_/g, " ").split(/\s+/).filter(Boolean));
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") || raw;
}

/** True when `s` reads as a raw machine slug (snake_case, no spaces, no
 *  uppercase) rather than something a person wrote — the shape a bare
 *  object_id has, and what an unnamed HA entity's friendly_name sometimes
 *  defaults to verbatim. */
function looksLikeRawSlug(s: string): boolean {
  return /^[a-z0-9]+(_[a-z0-9]+)+$/.test(s);
}

/** Turn a raw entity_id local part into a readable label when no HA
 *  friendly_name is available — instead of the all-lowercase, doubled-up
 *  raw slug ("master bedroom master bedroom light ceiling center") that
 *  used to be the permanent fallback. */
function prettifyEntitySlug(entityId: string): string {
  const raw = entityId.split(".")[1] ?? entityId;
  return prettifyRaw(raw);
}

/**
 * Human label from an entity_id: the friendly name if supplied, else the
 * prettified local part ("light.living_room" → "Living Room"). One place so the
 * same derivation isn't re-implemented in every binding/marker/config site.
 */
function labelFromEntityId(entityId: string, friendlyName?: string): string {
  return friendlyName?.trim() || prettifyEntitySlug(entityId);
}

/** True when `label` is still the untouched raw fallback labelFromEntityId()
 *  produces when no friendly_name is available yet — NOT a real HA
 *  friendly_name and NOT something a user actually typed in Advanced
 *  Settings (both of those are virtually always capitalised; the raw
 *  entity_id-derived fallback never is). Devices bound to a mesh during
 *  model load often get auto-created BEFORE their HA state (and so their
 *  friendly_name) has arrived over the websocket — this label then sits
 *  permanently in config, indistinguishable from a deliberate customisation,
 *  even though a proper name was available moments later. */
/** A label the OWNER gave (or Home Assistant's own name, as stored) — not the
 *  fallback the Kiosk made from this entity id. */
export function isOwnLabel(entityId: string, label: string | undefined): boolean {
  return !!label && !looksLikeRawFallbackLabel(entityId, label);
}

function looksLikeRawFallbackLabel(entityId: string, label: string): boolean {
  // Compare NORMALISED forms (underscores → spaces, whitespace collapsed,
  // lower-cased) on BOTH sides. Normalising only the entity_id — as this did
  // originally — missed the very common case of a label that is the raw slug
  // still carrying its UNDERSCORES ("ceiling_fan_master_bedroom"): it differs
  // from the space-separated id form by punctuation alone, so it was read as
  // a deliberate user customisation and shown verbatim as a panel title,
  // while the visually identical space-separated variant was correctly
  // upgraded to the friendly name. Same string, two different outcomes,
  // depending only on whether an underscore survived — which is exactly the
  // inconsistency reported ("the name is wrong now… sometimes it works").
  const norm = (s: string) => s.replace(/_/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  const raw = entityId.split(".")[1] ?? "";
  return norm(label) === norm(raw);
}

/**
 * THE single place every display surface (device panel titles, the bottom-bar
 * group modal, device-group rows, the motion toast…) resolves "what to call
 * this entity" — a REAL stored customisation always wins, but a label that's
 * still the untouched raw auto-fallback (see looksLikeRawFallbackLabel) is
 * upgraded live to the current HA friendly_name, or failing that a properly
 * Title-Cased/deduped version of the id — so an entity bound early in model
 * load doesn't stay stuck with an ugly name forever even once a perfectly
 * good one is available. Advanced Settings' own Label EDIT FIELD does not go
 * through this either — it shows what is STORED (labelField), and the
 * auto-fallback as what it is: no name of the owner's.
 *
 * A live HA friendly_name is normally trusted verbatim (assumed already
 * human-written) — but some integrations, and any YAML/UI entity with no
 * explicit name configured, leave friendly_name as the bare object_id
 * itself, e.g. "ceiling_fan_gym_room". Reported as a panel title/badge that
 * "still looks like a technical name" for exactly those entities. Caught the
 * same way a raw stored label is (looksLikeRawSlug) and prettified rather
 * than shown as-is, same as the no-friendly-name fallback below it always was.
 */
export function displayLabelFor(
  entityId: string, storedLabel: string | undefined, friendlyName?: string,
): string {
  if (storedLabel && !looksLikeRawFallbackLabel(entityId, storedLabel)) return withoutFileMarker(entityId, storedLabel);
  const fn = friendlyName?.trim();
  const automation = fn && entityId.startsWith("automation.") ? automationName(fn, entityId) : "";
  if (automation) return automation;
  if (fn) return looksLikeRawSlug(fn) ? prettifyRaw(fn) : fn;
  return prettifyEntitySlug(entityId);
}

/** What separates a blueprint's prefix from an automation's own name ("critical_condition---master_bedroom_unlocked"). */
const PREFIX = "---";

/** An automation's name without the " [package]" its list in the villa's system ends it with (it is kept in a package
 *  file: of no use to a person reading VESTA); any other entity's name as it is. Every name shown passes here. */
export function withoutFileMarker(entityId: string, name: string): string {
  return entityId.startsWith("automation.") ? name.replace(/\s*\[package\]\s*$/i, "") : name;
}

/** An automation's own name, as a person reads it: its friendly name after a blueprint's prefix, "_" read as spaces,
 *  its first letter a capital ("critical_condition---master_bedroom_unlocked" → "Master bedroom unlocked"); none: its
 *  entity id's object id so read. The one reading of it: an alert's origin (fm/faultOrigin) and every screen naming
 *  the automation (displayLabelFor; owner, 2026-12-12: "hide the part of the automation name before the `---`",
 *  "and replace the `_` by space"). */
export function automationName(friendly: string | undefined, entityId: string): string {
  let text = withoutFileMarker(entityId, friendly ?? "").trim() || entityId.split(".").slice(1).join(".");
  if (text.includes(PREFIX)) text = text.slice(text.indexOf(PREFIX) + PREFIX.length);
  text = text.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * What Advanced Settings' Label field shows: the name the owner typed, if any,
 * else an empty field whose grey placeholder is the name actually shown, and
 * where it comes from.
 *
 * ⚠️ THE FIELD SHOWED A NAME NOBODY TYPED (owner, 2026-10-12: "the Label
 * is wrong — was it edited by hand?"). A mapping made before Home Assistant's name arrived stores the
 * entity-id fallback; every screen replaces it with HA's name (displayLabelFor),
 * but the field printed it as if it were the owner's choice, contradicting the
 * title above it. Typing still stores the owner's own name, as before.
 */
export function labelField(
  entityId: string, storedLabel: string | undefined, friendlyName?: string,
): { value: string; placeholder: string } {
  if (storedLabel && !looksLikeRawFallbackLabel(entityId, storedLabel)) {
    return { value: withoutFileMarker(entityId, storedLabel), placeholder: "Name" };
  }
  const shown = displayLabelFor(entityId, undefined, friendlyName);
  return { value: "", placeholder: `${shown}, from ${friendlyName?.trim() ? "its device name" : "its entity id"}` };
}

/**
 * THE name a device is shown by: displayLabelFor fed from the entity map and
 * the live entity table — the two lookups every screen kept writing out
 * (2.496.263). useEntityLabel is this, for components.
 */
export function labelOf(
  entityId: string,
  entityMap: Record<string, { label?: string } | undefined>,
  entities: Record<string, { attributes: Record<string, unknown> } | undefined>,
): string {
  return displayLabelFor(entityId, entityMap[entityId]?.label, entities[entityId]?.attributes.friendly_name as string | undefined);
}

/**
 * The names a search finds an entity by: its name as every screen shows it (labelOf), and the villa's system's own
 * name for it. ⚠️ BOTH NAMES (owner, 2026-10-28): the device pickers showed the platform's name; they show VESTA's
 * now, and a device renamed in VESTA is still found by the name the villa's system knows it by. Every device search
 * reads them through deviceRecord.deviceSearchTexts.
 */
export function searchNames(
  entityId: string,
  entityMap: Parameters<typeof labelOf>[1],
  entities: Parameters<typeof labelOf>[2],
): string[] {
  const platform = entities[entityId]?.attributes.friendly_name;
  return [labelOf(entityId, entityMap, entities), typeof platform === "string" ? platform : ""];
}

/**
 * THE authoritative factory for a default EntityMapping when we have no stored
 * metadata yet. Tap-to-bind, marker-drop, the Config Editor and the mesh
 * resolver all funnel through here, so the default rules — inferred type,
 * derived label, default category — live in exactly one place (DDD).
 */
export function createDefaultMapping(
  entityId: string,
  opts: { friendlyName?: string; type?: EntityType; category?: Category } = {},
): EntityMapping {
  const type = opts.type ?? inferTypeFromEntityId(entityId) ?? "sensor";
  return {
    entityId,
    type,
    label: labelFromEntityId(entityId, opts.friendlyName),
    // Category is NOT pinned per entity — it's derived from device type +
    // device_class at read time (see effectiveCategory / EntityCategories.ts).
    // Only a value the user explicitly picks in the Config Editor is stored.
    category: opts.category,
  };
}

/* "Which room is this device in" — the rule (resolveEntityRoom, resolveRooms), the id set it runs over, the clean-up
   and the no-room label — is config/devicePlace.ts (architecture review 2026-10-16), with the floor of a room. */


/** Build a usable EntityMapping for an entity_id, falling back to inference.
 *
 *  A mapping's `category` is left exactly as stored — undefined for an auto
 *  device, set only when the user picked one — because categories are DERIVED
 *  at read time from device type + device_class (see effectiveCategory in
 *  EntityCategories.ts) rather than pinned on here. That fact used to be
 *  carried by a `withCategory()` wrapper around all five returns below whose
 *  whole body was `return m`; the note survives, the identity function does
 *  not. */
export function mappingForEntityId(
  entityId: string,
  map: Record<string, EntityMapping>,
): EntityMapping | null {
  // A stored mapping is returned AS STORED: the stale-"sensor" type upgrade
  // this used to apply is a load-time migration now (AppConfig
  // .upgradeStaleTypes), so every reader — the eleven raw `entityMap[id]`
  // reads in the 3D layer included — sees the same type.
  if (map[entityId]) return map[entityId];
  const inferred = inferTypeFromEntityId(entityId);
  if (!inferred) return null;
  return createDefaultMapping(entityId, { type: inferred });
}

/** Strip glTF/Blender export artifacts ONLY — ".001" (Blender's own
 *  duplicate-object suffix), "_primitive0" (glTF's per-primitive child
 *  suffix), "(clone)", and a bare trailing " (2)"/"_2" numeric duplicate —
 *  but NOT the optional "__<variant>" visual-state suffix (see
 *  extractVariantSuffix below). Shared by normaliseMeshName (which also strips
 *  the variant suffix, for entity resolution) and extractVariantSuffix (which
 *  reads it, for visual-state grouping) so both start from the exact same
 *  export-artifact-free name.
 *
 *  LOOPS until stable rather than stripping each pattern once: a mesh can pick
 *  up SEVERAL of these at once and in either order — Babylon appends
 *  "_primitive<N>" when it splits a multi-material mesh, Blender appends
 *  ".00N" for a duplicate object, and depending on which happened first the
 *  tail can read "__open.001_primitive0" OR "__open_primitive0.001". A single
 *  fixed-order pass caught the first but left the "__open" un-strippable on
 *  the second — so that pose's meshes resolved to their OWN entity
 *  ("cover.x__open") instead of the base ("cover.x"), never joined the base's
 *  variant group, and thus never got toggled: the exact "one pose (usually
 *  the default) is always visible while the others toggle fine" symptom.
 *  Looping removes whatever's on the tail regardless of order or how many. */
function stripExportArtifacts(meshName: string): string {
  let s = meshName.trim();
  for (;;) {
    const next = s
      .replace(/_primitive\d+$/i, "")
      .replace(/\.\d{3,}$/, "")
      .replace(/\s*\(clone\)$/i, "")
      .replace(/\s*\(\d+\)$/, "")
      .trim();
    if (next === s) return s;
    s = next;
  }
}

/**
 * Normalise a Babylon/glTF mesh name for ENTITY resolution: strips export
 * artifacts (see stripExportArtifacts) AND an optional trailing
 * "__<variant>" visual-state suffix, so e.g. "cover.curtain_big__closed" and
 * "cover.curtain_big__open" both resolve to the exact same entity as a plain
 * "cover.curtain_big" would — see extractVariantSuffix's docstring for what
 * that suffix means and why "__" was chosen as its delimiter.
 */
export function normaliseMeshName(meshName: string): string {
  return stripExportArtifacts(meshName).replace(/__[a-z0-9]+$/i, "").trim();
}

/**
 * An OPTIONAL "__<variant>" suffix on an object's SweetHome3D/Blender name
 * marks it as one of several alternate meshes standing in for the SAME
 * entity, each a different discrete visual pose — e.g. a curtain modelled
 * three times as "cover.curtain_big__closed" / "__half" / "__open", with
 * EntityVisuals showing whichever one matches the entity's live state and
 * hiding the other two (see VARIANT_VOCAB / applyMeshVariant there). "__"
 * (double underscore) is deliberately the delimiter: HA entity_ids and every
 * other naming convention this app already recognises (MESH_ALIASES) only
 * ever use a SINGLE underscore, so "__" is a distinctive, low-collision
 * marker a real entity_id essentially never contains naturally. If one ever
 * did, resolution for that one entity would need a manual mesh binding
 * (a device's "3D object" field in Advanced Settings) as a fallback — an accepted, documented trade-off
 * for keeping this convention simple rather than threading per-type
 * vocabulary knowledge into name resolution, which happens before an
 * entity's type is even known.
 *
 * Returns null when the mesh has no such suffix — by far the common case,
 * and the ENTIRE point of this being opt-in: a mesh with no variant suffix
 * keeps its type's configured default meaning (see VARIANT_VOCAB), and until
 * a SECOND variant is ever authored for the same entity, that default mesh
 * behaves exactly as if this mechanism didn't exist — always visible, never
 * hidden by state. A villa that never uses this convention is completely
 * unaffected by it.
 */
/** Does this name carry a "__<variant>" suffix? The yes/no form of
 *  {@link extractVariantSuffix}, and the ONLY one anything outside this file
 *  should ask.
 *
 *  ⚠️ IT EXISTS BECAUSE TWO CALLERS HAND-WROTE THE REGEX. AppConfig's stale-
 *  variant migration and EntityVisuals' orphan sweep each tested
 *  `/__[a-z0-9]+$/i` directly — and both therefore skipped the
 *  `stripExportArtifacts` pass this file applies first, so a Blender-duplicated
 *  `cover.x__open.001` was a variant to the authority and NOT a variant to
 *  either of them. The looping-strip fix that made that work was live in one of
 *  the three copies. */
export function hasVariantSuffix(name: string): boolean {
  return extractVariantSuffix(name) !== null;
}

export function extractVariantSuffix(meshName: string): string | null {
  const m = /__([a-z0-9]+)$/i.exec(stripExportArtifacts(meshName));
  return m ? m[1].toLowerCase() : null;
}

/**
 * ⚠️ A 3D OBJECT TAKEN OFF ITS DEVICE (owner, 2026-11-06: the same ✕ for every object in a device's "3D object" field,
 * one linked by its name too): its binding is this empty id, which no entity has. As every binding it wins over the
 * object's name, so the map shows nothing on it although the name still matches a device. An older Kiosk reads it as
 * no binding at all (its `if (boundId)`): there the object shows the device its name matches again, nothing breaks.
 */
export const SHOWS_NOTHING = "";

/** The device a 3D object shows (its entity id), or null: the resolver's answer before a profile's denied types and a
 *  device's "shown" box, which hide a device without changing which object is its (Advanced Settings' "3D object"). */
export function meshEntityOf(
  meshName: string, map: Record<string, EntityMapping>, bindings: Record<string, string>,
): string | null {
  return resolveMeshUnchecked(meshName, map, bindings)?.entityId ?? null;
}

/**
 * Resolve a tapped mesh name to an EntityMapping using several strategies, in
 * priority order. Returns null for non-interactive meshes (walls, furniture).
 *
 * Strategy order:
 *   0) explicit user binding (meshName -> entity_id, or SHOWS_NOTHING) — the turnkey path,
 *   1-4) name-based matching (mesh named with the entity_id / alias / inferred).
 */
export function resolveMeshToMapping(
  meshName: string,
  map: Record<string, EntityMapping> = ENTITY_MAP,
  bindings: Record<string, string> = {},
  deniedTypes: readonly DeniedKind[] = [],
): EntityMapping | null {
  const mapping = resolveMeshUnchecked(meshName, map, bindings);
  // RBAC backstop (AppConfig.deniedTypes). map/bindings arrive role-filtered,
  // but strategy 4 below fabricates a mapping from the mesh NAME alone — a
  // pipeline GLB names entity meshes with their entity_id, so "camera.gate"
  // self-binds and a guest got camera badges/highlights the permission matrix
  // denies. A denied type resolves to null: no badge, no blue highlight, not
  // tappable — the mesh itself stays visible as plain geometry.
  if (mapping && deniedTypes.includes(mapping.type)) return null;
  // ...and a domain the profile lacks the capability for (a siren: permissions.filterConfigForRole): no badge for a
  // profile the add-on sends none of its state
  if (mapping && isDeniedDomain(mapping.entityId, deniedTypes)) return null;
  // Per-device disable (Advanced Settings): same effect as a denied type — the
  // device drops out of every UI surface but the mesh stays as plain geometry.
  if (mapping?.disabled) return null;
  return mapping;
}

function resolveMeshUnchecked(
  meshName: string,
  map: Record<string, EntityMapping>,
  bindings: Record<string, string>,
): EntityMapping | null {
  if (!meshName) return null;

  const base = normaliseMeshName(meshName);

  // 0) Explicit binding wins (raw name or normalised name), "shows nothing" too: over the name, which may still match.
  // mappingForEntityId already handles type-upgrade for old "sensor" fallbacks.
  const boundId = bindings[meshName] ?? bindings[base];
  if (boundId === SHOWS_NOTHING) return null;
  if (boundId) return mappingForEntityId(boundId, map);

  // 1) Exact entity_id match (mesh named with the entity_id).
  if (map[base]) return map[base];

  // 2) Spec alias "[type]_[room]".
  if (MESH_ALIASES[base] && map[MESH_ALIASES[base]]) return map[MESH_ALIASES[base]];

  // 3) Sanitised form: some exporters turn "camera.<room>_cam" into
  //    "camera_<room>_cam". Re-insert the first underscore as a dot.
  const firstUnderscore = base.indexOf("_");
  if (firstUnderscore > 0) {
    const candidate = base.slice(0, firstUnderscore) + "." + base.slice(firstUnderscore + 1);
    if (map[candidate]) return map[candidate];
  }

  // 4) Looks like an entity_id we simply don't have metadata for yet — build a
  //    minimal mapping so it is still tappable (graceful unknown-entity handling).
  const inferred = inferTypeFromEntityId(base);
  if (inferred) return createDefaultMapping(base, { type: inferred });

  return null;
}
