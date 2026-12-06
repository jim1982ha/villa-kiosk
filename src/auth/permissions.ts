// src/auth/permissions.ts
// THE role-based access control resolvers. The table itself is
// rootfs/usr/share/vesta/roles.json, shared with the add-on's proxy (which
// reads it for what each profile may DO) — edit a profile's rights THERE.
// Components never read the table directly; they ask the resolver functions
// at the bottom, so the table's shape can evolve freely.
//
// Categories are the existing map-filter categories (config/EntityCategories.ts
// — comfort / light / network / energy / access_control / others) and the
// existing category→device-type assignment is preserved: RBAC composes ON TOP
// of it. `deniedTypes` handles the case where a category is allowed but one
// device type inside it is not (e.g. guests may see wifi — category "network" —
// but never cameras, which share that category).

import type { Category, EntityMapping, EntityType } from "@/types/scene.types";
import type { AppConfig } from "@/config/AppConfig";
import { CATEGORY_ORDER, effectiveCategory, subjectOf } from "@/config/EntityCategories";
import { deviceTypeOf, mappingForEntityId, type DeniedKind } from "@/config/EntityMap";
import { capabilityNeeded, GUARDED_DOMAINS } from "@/utils/domainRules";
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
   *  see, so it is neither listed nor counted (listedDevices). */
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

/**
 * The devices a profile's LISTS and COUNTS cover — ONE rule for a summary
 * tile's count and the list the tile opens, and for the attention badge and
 * the Cockpit list (2.496.191). They used to be decided apart: the room list
 * dropped off-map devices for a guest while the tile still counted them
 * ("3 On" over a list of two). A null role (no profile yet) covers nothing.
 */
export function listedDevices(
  role: Role | null, devices: { has(id: string): boolean }, mapped: { has(id: string): boolean },
): { has(id: string): boolean } {
  if (role === null) return { has: () => false };
  if (hasCapability(role, "listUnmappedDevices")) return devices;
  return { has: (id) => devices.has(id) && mapped.has(id) };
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

/** Categories the role must never see — merged into the scene's hidden set. */
function deniedCategories(role: Role): Category[] {
  return CATEGORY_ORDER.filter((c) => !isCategoryAllowed(role, c));
}

/** Full per-entity check: category allowed AND type not denied. */
function isEntityAllowed(role: Role, type: EntityType, category: Category): boolean {
  return isCategoryAllowed(role, category) && isTypeAllowed(role, type);
}

/**
 * Per-entity check using its stored mapping and its LIVE entity.
 *
 * ⚠️ THE ENTITY IS A REQUIRED ARGUMENT, AND ITS ABSENCE WAS THE DEFECT. This
 * resolved the category from three of the four signals — it could not see
 * `device_class` — while the badge, the map filter and the settings row all
 * resolved it from four. The comment that used to sit here claimed the call
 * was deliberately aligned with "the category the badge/filter actually uses"
 * and warned that disagreement "is an RBAC hole, not cosmetic". It was not
 * aligned: two consecutive lines of one filter in `Dashboard` computed the
 * same entity's category two different ways.
 *
 * Pass `undefined` for an entity Home Assistant has not loaded. That is a
 * statement; omitting it was an accident nothing could see.
 */
/** A device whose domain needs a capability the profile lacks (domainRules: a siren is the owner's, as a camera's own
 *  siren; the add-on sends its state to no other profile and refuses them its services) is neither listed nor drawn. */
function domainAllowed(role: Role, entityId: string): boolean {
  const needs = capabilityNeeded(entityId);
  return !needs || hasCapability(role, needs);
}

export function isMappingAllowed(
  role: Role, entityId: string, mapping: EntityMapping,
  entity: { attributes?: { device_class?: unknown } } | undefined,
): boolean {
  if (!domainAllowed(role, entityId)) return false;
  const category = effectiveCategory(subjectOf(entityId, mapping, entity));
  return isEntityAllowed(role, mapping.type, category);
}

/** Whether this profile may WATCH a camera (a stream, or a picture placed as one: panelRules.cameraChoices). It is
 *  watched as a camera, so a profile denied cameras (a guest: roles.json deniedTypes) watches none whatever its
 *  categories allow; and the device passes isMappingAllowed's rule (its domain, its category, its stored type). A
 *  camera with no stored mapping is a camera. No role: none.
 *
 *  ⚠️ THE CAMERAS TILE ASKED THE CATEGORY ALONE (architecture review, 2026-12-06): a guest's categories include
 *  access_control, so a doorbell camera counted on a guest's tile, and the camera window's own list asked nothing. */
export function mayWatchCamera(
  role: Role | null, entityId: string, mapping: EntityMapping | undefined,
  entity: { attributes?: { device_class?: unknown } } | undefined,
): boolean {
  if (!role || !isTypeAllowed(role, "camera") || !domainAllowed(role, entityId)) return false;
  return isEntityAllowed(role, mapping?.type ?? "camera", effectiveCategory(subjectOf(entityId, mapping, entity, "camera")));
}

/** Whether this profile may SWITCH this device from a list (Search): it controls devices at all, and the device's
 *  category and type are its own (isMappingAllowed's rule; a device with no stored mapping is typed from its id,
 *  EntityMap.deviceTypeOf). No role: nothing. */
export function mayControlDevice(
  role: Role | null, entityId: string, mapping: EntityMapping | undefined,
  entity: { attributes?: { device_class?: unknown } } | undefined,
): boolean {
  if (!role || !hasCapability(role, "controlEntities") || !domainAllowed(role, entityId)) return false;
  const type = deviceTypeOf(entityId, null, mapping);
  return isEntityAllowed(role, type, effectiveCategory(subjectOf(entityId, mapping, entity, type)));
}

/**
 * The mapping whose panel this profile may open for `entityId`, or null — the
 * ONE gate for every way a device panel opens (round 10, 2.496.159). The 3D
 * tap and long-press each repeated mappingForEntityId + isMappingAllowed (the
 * long-press against a stale entity snapshot), and the summary tile's opener
 * checked nothing at all, relying on the tile having checked first.
 *
 * `control`: opening from the 3D model is an ACTION on the device (a tap may
 * toggle it), so it needs the controlEntities capability too; a summary tile
 * opens the panel to LOOK, which the category alone decides — the panel's own
 * controls enforce control rights for anything done inside it.
 */
export function panelMapping(
  entityId: string,
  map: Record<string, EntityMapping>,
  role: Role | null,
  entity: { attributes?: { device_class?: unknown } } | undefined,
  opts: { control: boolean },
): EntityMapping | null {
  const mapping = mappingForEntityId(entityId, map);
  if (!mapping || !role) return null;
  if (opts.control && !hasCapability(role, "controlEntities")) return null;
  return isMappingAllowed(role, entityId, mapping, entity) ? mapping : null;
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
 * and applyHighlight both re-run on a bare hiddenCategories change with no
 * structural flag needed, and resolveMeshToMapping (used by both indexMeshes
 * and PickHandler) already nullifies any mapping whose type is in deniedTypes
 * regardless of what's in entityMap. Leaving entityMap/meshBindings untouched
 * keeps those references `===` stable across a role switch, so the structural
 * checks correctly see "nothing changed" and skip the expensive rebuild, while
 * hiding behaves identically either way.
 */
export function filterConfigForRole(config: AppConfig, role: Role): AppConfig {
  const perms = PERMISSION_MATRIX[role];
  const denied = deniedCategories(role);
  // a domain needing a capability the profile lacks (a siren) is denied as a whole (domainRules.GUARDED_DOMAINS)
  const kinds: DeniedKind[] = [...perms.deniedTypes, ...GUARDED_DOMAINS.filter(([, cap]) => !hasCapability(role, cap)).map(([d]) => d)];
  if (denied.length === 0 && kinds.length === 0) return config;

  return {
    ...config,
    hiddenCategories: [...new Set([...config.hiddenCategories, ...denied])],
    deniedTypes: kinds,
  };
}
