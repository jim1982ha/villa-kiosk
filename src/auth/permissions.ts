// src/auth/permissions.ts
// THE role-based access control resolvers. The table itself is
// rootfs/usr/share/vesta/roles.json, shared with the add-on's proxy (which
// reads it for what each profile may DO) — edit a profile's rights THERE.
// Components never read the table directly; they ask the resolver functions
// at the bottom, so the table's shape can evolve freely.
//
// ⚠️ THE TABLE AND ITS PRIMITIVES ONLY (architecture review round 3, 2026-12-06). "May this profile see / use this
// device?" had seven answers here (isMappingAllowed, mayWatchCamera, mayControlDevice, panelMapping, listedDevices…),
// each callers picked from with its own inputs: a tile asked the category alone. It is ONE answer now, over a device:
// auth/deviceAccess.ts.
//
// Categories are the existing map-filter categories (config/EntityCategories.ts
// — comfort / light / network / energy / access_control / others) and the
// existing category→device-type assignment is preserved: RBAC composes ON TOP
// of it. `deniedTypes` handles the case where a category is allowed but one
// device type inside it is not (e.g. guests may see wifi — category "network" —
// but never cameras, which share that category).

import type { Category, EntityType } from "@/types/scene.types";
import type { AppConfig } from "@/config/AppConfig";
import { CATEGORY_ORDER } from "@/config/EntityCategories";
import type { DeniedKind } from "@/config/EntityMap";
import { GUARDED_DOMAINS, capabilityNeeded } from "@/utils/domainRules";
import type { Role } from "./roles";
import ROLE_TABLE from "../../rootfs/usr/share/vesta/roles.json" with { type: "json" };

/** Things a profile can DO (beyond seeing devices). roles.json may name
 *  only these (tests/oracles/role_table.mjs); the proxy's own `administer`
 *  sits here too so the one table stays one list. */
export const CAPABILITIES = [
  /** The proxy's: exempt from its Home Assistant allow-lists, may read telemetry and sign every device out. The app
   *  asks it only to draw those two (Advanced Settings), so they show to exactly the profiles the server answers. */
  "administer",
  /** Toggle / drive devices from the map and panels. */
  "controlEntities",
  /** Open the Settings modal at all. */
  "openSettings",
  /** Appearance / behaviour tweaks inside Settings (theme, quality, icons…). */
  "customizeAppearance",
  /** The full Config Editor modal: villa coordinates, bindings, entity metadata. */
  "editConfig",
  /** Upload / replace / reset the central 3D model and SH3D plan. */
  "manageModel",
  /** The Facility Manager workspace: maintenance schedule, completions with
   *  photo evidence, maintenance spend against the configured Minor
   *  Maintenance cap, and fault tickets. Held by BOTH the facility manager
   *  (whose job it is) and
   *  the owner (who is accountable for the property and signs off the monthly
   *  report), so this is not simply "ops-only". */
  "manageFacility",
  /** May file a fault report. Held by EVERY profile, guests included: the
   *  person living in the villa is the one most likely to notice something
   *  broken, and a report they cannot file is a fault nobody records. It is
   *  NOT manageFacility — a guest files a report and can do nothing else with
   *  it; triage, status, cost and resolution stay with owner/ops, and the
   *  add-on enforces that shape server-side (_fm_guest_write_ok). */
  "reportFault",
  /** Lists and counts cover the villa's devices that are NOT on the 3D map
   *  too. A guest's do not: an off-map device has no presence a guest could
   *  see, so it is neither listed nor counted (deviceAccess: `has`). */
  "listUnmappedDevices",
  /** The count of firmware/add-on updates Home Assistant has waiting — a
   *  maintenance signal for whoever administers the kiosk. */
  "seeUpdates",
  /** The VESTA Agent's status, messages and reports, and its buttons where a
   *  message allows this profile (docs/agent-integration/PLAN.md A8). Never a
   *  guest's: a guest does not see the agent at all. The add-on holds the same
   *  name (ROLE_CAPABILITIES) and refuses /agent-* to a session without it. */
  "viewAgent",
  /** Who is home and since when (the presence window's People). The owner's only: the add-on never relays a person
   *  to a guest or ops session either (ha-commands.json readDomains), so this only matches what they can read. */
  "seePeople",
  /** Turn a camera that moves and sound its siren, from its video (panelRules.cameraControlsOf). The owner's only:
   *  the add-on refuses a button or a siren to every other profile (ha-commands.json serviceDomains), so this only
   *  matches what they can do. */
  "controlCameras",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

interface RolePermissions {
  /** Device categories this profile sees on the map. "all" = every category. */
  allowedCategories: Category[] | "all";
  /** Device types hidden even inside an allowed category. */
  deniedTypes: EntityType[];
  capabilities: Capability[];
  /** How its top bar works (roles.json `_topBar`): "simple" or "full". */
  topBar: "simple" | "full";
}

/**
 * Who sees what:
 *  - guest  — comfort, lights, wifi, doors. Never energy, monitoring or
 *             security devices (cameras / motion sensors share the "network"
 *             and "others" buckets, hence the type denials).
 *             May open Settings for the visual/UI options (theme, render
 *             quality, icons, movement feel) — never connection, calibration,
 *             model or config administration.
 *  - owner  — sees everything and administers the kiosk (the owner is the
 *             only profile that validates and customises).
 *  - ops    — the facility manager. Sees everything to find their way around
 *             on site, controls devices, and owns the Facility workspace
 *             (maintenance schedule, evidence, spend, faults). Still no
 *             config/model administration — that stays with the owner.
 */
const PERMISSION_MATRIX = ROLE_TABLE.profiles as Record<Role, RolePermissions>;

export function hasCapability(role: Role, cap: Capability): boolean {
  return PERMISSION_MATRIX[role].capabilities.includes(cap);
}

/** hasCapability for a profile that may not be chosen yet: no role, no
 *  rights. EVERY role question outside this file goes through the table —
 *  five files compared role names directly (`role === "owner"`), which a
 *  new profile or a changed row of the matrix could not reach. */
export function roleCan(role: Role | null | undefined, cap: Capability): boolean {
  return role != null && hasCapability(role, cap);
}

/** May this profile throw the switch of `entityId`: it controls devices, and holds what the entity's domain needs
 *  (domainRules.capabilityNeeded: a siren, a device's automation, the owner's). */
export function maySwitch(role: Role | null | undefined, entityId: string): boolean {
  const needs = capabilityNeeded(entityId);
  return roleCan(role, "controlEntities") && (!needs || roleCan(role, needs));
}

/** The same answer for every entity of a domain (a settings tip naming who sees a device's automation). */
export function maySwitchDomain(role: Role | null | undefined, domain: string): boolean {
  const needs = GUARDED_DOMAINS.find(([d]) => d === domain)?.[1] ?? null;
  return roleCan(role, "controlEntities") && (!needs || roleCan(role, needs));
}

/** ⚠️ THE SIMPLE TOP BAR (roles.json `topBar`; owner, 2026-11-21, review P3-01): a word under each icon, no Smaller and
 *  Bigger (the badges' size is in Settings › Map keys). A family's button works as on every bar (owner, 2026-12-06: a tap
 *  hides it, a hold lists it). The ONE answer to "which top bar", read from the table (a guest's today), never by a
 *  profile's name. No role: the full. */
export function simpleTopBar(role: Role | null | undefined): boolean {
  return role != null && PERMISSION_MATRIX[role].topBar === "simple";
}

export function isCategoryAllowed(role: Role, category: Category): boolean {
  const allowed = PERMISSION_MATRIX[role].allowedCategories;
  return allowed === "all" || allowed.includes(category);
}

/** Whether the role may see entities of this type at all (its deniedTypes).
 *  The surfaces that are not an entity's own panel — the motion toast, the
 *  room glow — ask this, so a guest's profile ("no motion sensors") holds
 *  there too (2.496.210). */
export function isTypeAllowed(role: Role, type: EntityType): boolean {
  return !PERMISSION_MATRIX[role].deniedTypes.includes(type);
}

/** What a profile may be shown of the villa beyond its devices' own badges — ONE answer every surface asks: the
 *  motion toast, the presence window's people and latest movement, the scene's motion beams (through its role-filtered
 *  config's deniedTypes, filterConfigForRole).
 *
 *  ⚠️ ASKED SITE BY SITE (architecture review scan 2, 2026-10-19): 2.496.210 hid motion from a guest in the toast and
 *  the beams, each with its own test of "binary_sensor"; the presence window (2.496.415) asked neither and told a
 *  guest "Latest movement · Living room motion · moving now". These are UI rules: the proxy enforces only what its
 *  readDomains say (a person's whereabouts, the cameras). No role: nothing. */
interface ProfileView {
  /** Motion and presence detectors: the toast, a beam, "Latest movement". */
  motion: boolean;
  /** A person's whereabouts (the `seePeople` capability: the proxy never relays a person to the others). */
  people: boolean;
}

export function profileView(role: Role | null | undefined): ProfileView {
  if (role == null) return { motion: false, people: false };
  return { motion: isTypeAllowed(role, "binary_sensor"), people: hasCapability(role, "seePeople") };
}

/** What the role table lets a profile be shown, as the 3D map holds it (AppConfig hiddenCategories / deniedTypes): the
 *  families it may not see joined to the map filter (`filter`, the top bar's family buttons), and the kinds it is
 *  denied — its deniedTypes and every guarded domain whose capability it lacks (domainRules.GUARDED_DOMAINS: a siren).
 *  The one rule over a device is auth/deviceAccess.admits; this is only the table, projected. */
export interface Allowance {
  hiddenCategories: readonly Category[];
  deniedTypes: readonly DeniedKind[];
}

export function allowanceOf(role: Role, filter: readonly Category[] = []): Allowance {
  const denied = CATEGORY_ORDER.filter((c) => !isCategoryAllowed(role, c));
  const kinds: DeniedKind[] = [...PERMISSION_MATRIX[role].deniedTypes,
    ...GUARDED_DOMAINS.filter(([, cap]) => !hasCapability(role, cap)).map(([d]) => d)];
  return { hiddenCategories: denied.length ? [...new Set([...filter, ...denied])] : filter, deniedTypes: kinds };
}

/**
 * The config the 3D scene should see for this role: denied categories merged
 * into the hidden set, denied types passed through as deniedTypes. This is
 * the single choke point that keeps the whole Babylon layer RBAC-unaware —
 * it just renders the config it's given.
 * Returns the input unchanged (same reference) for unrestricted roles, so the
 * scene's config-diffing sees no phantom updates.
 *
 * entityMap/meshBindings are passed through BY REFERENCE, not filtered — this
 * used to rebuild both as new, denied-entries-stripped objects, which meant
 * switching profile (Owner -> Guest, say) always looked STRUCTURALLY
 * different to SceneManager.updateConfig's entityMapDelta/meshBindingsChanged
 * checks, forcing a full multi-second structural re-index (material re-clone,
 * per-light PointLight recreation — the "villa map is reloading" a profile
 * switch visibly triggered) purely to hide a few badges. That rebuild bought
 * nothing: every consumer that actually needs to hide a denied entity already
 * independently re-checks hiddenCategories/deniedTypes on its own — cullLabels
 * and the clickable glow (clickableGlow.ts) both re-run on a bare hiddenCategories/deniedTypes change with no
 * structural flag needed, and resolveMeshToMapping (used by both indexMeshes
 * and PickHandler) already nullifies any mapping whose type is in deniedTypes
 * regardless of what's in entityMap. Leaving entityMap/meshBindings untouched
 * keeps those references `===` stable across a role switch, so the structural
 * checks correctly see "nothing changed" and skip the expensive rebuild, while
 * hiding behaves identically either way.
 */
export function filterConfigForRole(config: AppConfig, role: Role): AppConfig {
  const allowed = allowanceOf(role, config.hiddenCategories);
  if (allowed.hiddenCategories === config.hiddenCategories && allowed.deniedTypes.length === 0) return config;
  return { ...config, hiddenCategories: [...allowed.hiddenCategories], deniedTypes: [...allowed.deniedTypes] };
}
