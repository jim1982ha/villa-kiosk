// src/config/deviceGroups.ts
// Manual device grouping: fold several HA entities that are really one
// physical device (e.g. a combo sensor exposing separate `_temperature`/
// `_humidity` entities) into a single map badge. See AppConfig.DeviceGroup
// for the shape and components/panels/DeviceGroupPanel for the combined view.

import type { AppConfig, DeviceGroup } from "./AppConfig";
import type { EntityMapping } from "@/types/scene.types";
import type { HassEntity } from "@/types/ha.types";
import { deviceHealth, lostContact, missingFromHa, partsOfFolding, type DeviceHealth, type PartsOf } from "@/utils/deviceHealth";
import { domainOf } from "@/utils/entityDomain";
import { recordRoomNow } from "./devicePlace";
import { deviceWorkKey } from "@/fm/deviceWork";
import type { OnTheMap } from "./onTheMap";

/** Every entity_id folded into some group as a (non-primary) member — these
 *  never get their own badge; see EntityVisuals.rebuildLabels. */
export function groupMemberIds(groups: DeviceGroup[]): Set<string> {
  const ids = new Set<string>();
  for (const g of groups) for (const id of g.memberEntityIds) ids.add(id);
  return ids;
}

/** The group this entity_id represents on the map (undefined if it isn't a
 *  group's primary — including if it's a member of one). */
export function groupForPrimary(groups: DeviceGroup[], entityId: string): DeviceGroup | undefined {
  return groups.find((g) => g.primaryEntityId === entityId);
}

/** Every entity_id already spoken for by some group, either role — used to
 *  keep the Advanced Settings editor from adding the same entity twice. */
export function groupedEntityIds(groups: DeviceGroup[]): Set<string> {
  const ids = new Set<string>();
  for (const g of groups) {
    ids.add(g.primaryEntityId);
    for (const id of g.memberEntityIds) ids.add(id);
  }
  return ids;
}

export function newGroupId(): string {
  return typeof crypto?.randomUUID === "function"
    ? crypto.randomUUID()
    : `group-${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

export function upsertGroup(config: AppConfig, group: DeviceGroup): Pick<AppConfig, "deviceGroups"> {
  const i = config.deviceGroups.findIndex((g) => g.id === group.id);
  const deviceGroups = i === -1
    ? [...config.deviceGroups, group]
    : config.deviceGroups.map((g, idx) => (idx === i ? group : g));
  return { deviceGroups };
}

export function removeGroup(config: AppConfig, groupId: string): Pick<AppConfig, "deviceGroups"> {
  return { deviceGroups: config.deviceGroups.filter((g) => g.id !== groupId) };
}

/**
 * Suffix pairs that mark the same physical sensor exposed as two HA
 * entities, e.g. `sensor.living_room_foo_4217_temperature` +
 * `..._humidity`. FALLBACK only — see suggestDeviceGroups: HA's own device
 * registry (entityDeviceIds) is the authoritative signal wherever it's
 * available, since it needs no naming convention and isn't limited to one
 * hardcoded pair of suffixes. This only still matters for an entity HA
 * doesn't (or can't) link to a device — a virtual/template helper, say. The
 * FIRST suffix in a pair becomes the suggested primary (its badge is the one
 * that stays on the map) — temperature reads as the more map-relevant glance
 * value of the two.
 */
const PAIRABLE_SUFFIXES: readonly [string, string][] = [
  ["_temperature", "_humidity"],
];

interface DeviceGroupSuggestion {
  primaryEntityId: string;
  memberEntityId: string;
}

/**
 * Scan entityMap for same-device entities that aren't grouped yet —
 * surfaced in Advanced Settings as one-click "Group these" suggestions
 * rather than applied automatically, so an unrelated pair (or a name that
 * just happens to share a prefix) never silently disappears from the map.
 *
 * Two signals, in priority order:
 *   1. HA's own device registry (entityDeviceIds: entity_id -> device_id) —
 *      authoritative, needs no name matching, and naturally covers however
 *      many sibling entities one physical device exposes (a combo sensor's
 *      temperature/humidity/battery/battery_voltage/…, not just a
 *      hardcoded pair). A `_temperature` sibling is preferred as the
 *      suggested primary when one exists (same reasoning as the suffix
 *      fallback below); otherwise the one the owner placed first (the
 *      device settings' own order, PLACED_ORDER), never the name that sorts
 *      first, so the choice is deterministic rather than registry-fetch-order
 *      noise.
 *   2. The PAIRABLE_SUFFIXES name-matching fallback, for anything signal 1
 *      didn't cover — no device_id available at all (a profile without
 *      registry read access), or an entity HA itself doesn't attribute to
 *      any device.
 * Entities signal 1 already suggested a pairing for are skipped by signal 2,
 * so a device_id-linked pair is never suggested twice.
 */
export function suggestDeviceGroups(
  /** What is placed on the map, in PLACED_ORDER (config/onTheMap `placed`). */
  placed: ReadonlySet<string>,
  existingGroups: DeviceGroup[],
  entityDeviceIds: Record<string, string>,
): DeviceGroupSuggestion[] {
  const already = groupedEntityIds(existingGroups);
  // ⚠️ ONLY WHAT IS ON THE MAP IS MERGED (owner, 2026-12-06: "I don't want any exceptions: this rule shall be the
  // generic one for all devices"): a row switched off or hidden in the villa's system has no badge; it is a part like
  // any the owner never placed, and deviceFolding gathers it under its device. So the row standing for a device is
  // always one on the map, with no rule of its own for a switched-off or hidden row (the parking lock's hidden relay).
  // What is placed is the one answer's (config/onTheMap): a 3D object named after a device with no row is placed too.
  const ids = [...placed];
  const idSet = new Set(ids);
  const suggestions: DeviceGroupSuggestion[] = [];
  const coveredByDeviceId = new Set<string>();

  const byDevice = new Map<string, string[]>();
  for (const id of ids) {
    const deviceId = entityDeviceIds[id];
    if (!deviceId || already.has(id)) continue;
    const list = byDevice.get(deviceId) ?? [];
    list.push(id);
    byDevice.set(deviceId, list);
  }
  for (const members of byDevice.values()) {
    if (members.length < 2) continue;
    // in the order the owner placed them (the entity map's own order: PLACED_ORDER)
    const primary = members.find((id) => id.endsWith("_temperature")) ?? members[0];
    for (const id of members) {
      if (id === primary) continue;
      suggestions.push({ primaryEntityId: primary, memberEntityId: id });
      coveredByDeviceId.add(id);
    }
  }

  for (const [primarySuffix, memberSuffix] of PAIRABLE_SUFFIXES) {
    for (const id of ids) {
      if (!id.endsWith(primarySuffix) || already.has(id) || coveredByDeviceId.has(id)) continue;
      const base = id.slice(0, -primarySuffix.length);
      const memberId = `${base}${memberSuffix}`;
      if (idSet.has(memberId) && !already.has(memberId) && !coveredByDeviceId.has(memberId)) {
        suggestions.push({ primaryEntityId: id, memberEntityId: memberId });
      }
    }
  }
  return suggestions;
}

/**
 * Every DEVICE Home Assistant currently reports as unavailable/unknown/
 * never-reported — "device", not "entity": multi-entity physical devices
 * (see PAIRABLE_SUFFIXES/DeviceGroup above) fold to ONE representative id,
 * and entries HA has never heard of and that have no map geometry are
 * dropped as config debris rather than counted as broken devices.
 *
 * THE single source of truth for this count/list — it used to be computed
 * twice (once inline in HUD's unavailable-devices button, once independently
 * in fm/readiness.ts's "All devices reporting" check), and the two
 * implementations disagreed: readiness counted raw entityMap candidates with
 * no folding or debris filtering, so a two-entity combo sensor could count as
 * two broken devices there while HUD's badge — reading straight off this
 * function — said one. An operator seeing "3 offline" on the Facility tab and
 * "1 offline" on the HUD badge has no way to know which number is real. Both
 * callers now go through this one function, so they cannot disagree again.
 */
/**
 * Every device the villa actually has, as ONE list: real, not hidden, not
 * dismissed, and folded so a multi-entity device appears once.
 *
 * This is the answer to "what may a person be shown or asked to pick", and it
 * exists because two surfaces disagreed about it in the field. The Facility
 * fault picker listed raw `entityMap` keys with only `disabled` filtered, so
 * it offered rows Home Assistant has never heard of — leftovers from a
 * renamed entity or an older model — presented exactly like real devices.
 * They were invisible everywhere else (Advanced Settings hides bound rows and
 * flags stale ones; the category modal drops dismissed ones), so the owner had
 * no way to reconcile "nothing unmapped in settings" with "unknown rooms in
 * the picker", and no way to tell which entry meant a real thing.
 *
 * Candidates come from the entity map AND the model's own meshes, for the
 * same reason unavailableDeviceIds does it: a device can legitimately be one
 * without the other. The rules:
 *   • `disabled` — the owner hid it;
 *   • CONFIG DEBRIS — no HA entity AND no geometry on the map. Not a device
 *     in error, just a key nothing has ever cleaned up;
 *   • dismissed — the owner removed it and HA still doesn't know it
 *     (see dismissedEntities for why that second half matters);
 *   • group members fold into their primary, so one physical device with
 *     three entities is one row.
 */
/** Hidden in the villa's system: the entity, or the entity its device stands under (the fold) — ONE predicate for the
 *  device list (selectableDeviceIds) and every look (VillaDevices.isHidden → deviceActivity's LookSource), so the map
 *  can never paint red a device the Cockpit no longer lists (architecture review, 2026-10-21).
 *  ⚠️ A PLACED THING IS JUDGED BY ITSELF, WITH NO EXCEPTION (owner, 2026-12-06: "I don't want any exceptions"): the
 *  fold only ever stands a thing on the map under another thing on the map (deviceFolding), never under a hidden row,
 *  so the device's term hides only the parts nobody placed (and the owner's group members, under a hidden badge). */
export function hiddenIn(hidden: ReadonlySet<string>, repOf: ReadonlyMap<string, string>): (entityId: string) => boolean {
  return (id) => hidden.has(id) || hidden.has(repOf.get(id) ?? id);
}

function selectableDeviceIds(
  entityMap: Record<string, EntityMapping>,
  mappedEntityIds: ReadonlySet<string>,
  entities: Record<string, HassEntity>,
  dismissed: ReadonlySet<string>,
  repOf: ReadonlyMap<string, string>,
  isHidden: (entityId: string) => boolean,
): { ids: string[]; parts: Set<string> } {
  const reps = new Set<string>();
  const parts = new Set<string>();
  for (const id of new Set([...mappedEntityIds, ...Object.keys(entityMap)])) {
    if (entityMap[id]?.disabled) continue;
    if (!mappedEntityIds.has(id) && !entities[id]) continue;
    if (dismissed.has(id)) continue;
    const rep = repOf.get(id) ?? id;
    // ⚠️ HIDDEN IN THE VILLA'S SYSTEM IS NOT A DEVICE (owner, 2026-10-21): a template lock the owner stopped using and
    // hid there still made a live "Unlocked" card in the Cockpit — kept in the Kiosk's device config, it was never
    // asked whether the villa's system still shows it. Hidden by anyone (registryResolve.hiddenInHa), it or the
    // entity its device stands under.
    if (isHidden(id)) continue;
    reps.add(rep);
    parts.add(id);
  }
  return { ids: [...reps], parts };
}

/** member entity_id → the entity_id that REPRESENTS it on the map. Covers
 *  both explicit groups and the ones only suggested so far, so a device folds
 *  identically whether or not the owner has confirmed the grouping.
 *
 *  PLACED_ORDER: where a choice is left between the owner's devices, the one placed first — the entity map's own key
 *  order, the order the devices were added in the device settings (a rename keeps its place: mappingEdits) — never
 *  the order their ids sort in. */
export function deviceFolding(
  /** What is placed on the map, in PLACED_ORDER (config/onTheMap `placed`): each stands for itself. */
  placed: ReadonlySet<string>,
  deviceGroups: readonly DeviceGroup[],
  entityDeviceIds: Record<string, string>,
  /** device_id → the whole device it is a part of (registryResolve.deviceUnits); `{}`: each device is its own whole. */
  deviceUnits: Readonly<Record<string, string>>,
): Map<string, string> {
  const repOf = new Map<string, string>();
  for (const g of deviceGroups) {
    for (const memberId of g.memberEntityIds) repOf.set(memberId, g.primaryEntityId);
  }
  // ⚠️ THE REGISTRY IS PASSED NOW, AND IT USED NOT TO BE. This called
  // `suggestDeviceGroups(entityMap, deviceGroups)` with the third argument
  // omitted, so the fold behind the fault picker, the offline count and
  // readiness fell back to matching one hardcoded `_temperature`/`_humidity`
  // suffix pair — while Advanced Settings, which DOES pass it, folded by Home
  // Assistant's own device registry. A combo sensor HA links by `device_id`
  // but whose entities do not match that pair was ONE device in Settings and
  // TWO in the offline count: exactly the drift `unavailableDeviceIds`'
  // docstring claims was paid for and ended.
  for (const s of suggestDeviceGroups(placed, [...deviceGroups], entityDeviceIds)) {
    if (!repOf.has(s.memberEntityId)) repOf.set(s.memberEntityId, s.primaryEntityId);
  }
  // ⚠️ AN ENTITY THAT IS NOT ON THE MAP STILL BELONGS TO ITS DEVICE (2.496.258).
  // The fold used to cover only entityMap keys, so a reading the owner never
  // placed — a pump's energy meter beside its placed power sensor — was a
  // device of its own: the agent's "used 0.09 kWh/day" ticket on it stood
  // alone in Cockpit with no room, and tapping it opened the meter instead of
  // the pump the map shows. Home Assistant's registry says which device it is;
  // it folds to that device's representative. Only unplaced ids are added, and
  // every count (selectableDeviceIds) walks placed ids, so no number moves.
  //
  // ⚠️ A PART OF A DEVICE IS THAT DEVICE (owner, 2026-10-18: "all device / sub-device are seen the same way"): a
  // reading on a meter's phase device, never placed, folds to the meter — one card, as the VESTA Agent counts it.
  // Entities the owner placed keep the device they were placed as: a placement is the owner's own grouping, and
  // two pumps on one relay box stay two pumps on the map.
  //
  // WHERE AN UNPLACED PART GOES, closest link first:
  //   1. the placed devices on its OWN device in the registry (the same device_id);
  //   2. else those of its whole device (deviceUnits): the whole's own placed entity, else a placed part of it;
  //   3. where that still names several devices — the owner's own groups splitting one physical device (a weather
  //      station's indoor and outdoor readings, two groups on the map) — standOf: the owner's group listed first in
  //      Settings, else the device placed first (PLACED_ORDER).
  // ⚠️ NEVER THE ALPHABET (architecture review item 7, 2026-11-13): each step took the placed entity whose id sorted
  // first, so a split station's battery went to whichever group's reading happened to be named "humidity…" or
  // "indoor…", and renaming an entity moved its battery to another card.
  //
  // ⚠️ "PLACED" IS ON THE MAP (config/onTheMap, owner 2026-12-06: no exceptions): a row switched off, or hidden in the
  // villa's system, has no badge; it folds here like any part nobody placed — the parking lock's hidden relay under the
  // lock. A 3D object named after a device with no row is placed: it stands for itself, never under another device.
  const groupOrder = new Map(deviceGroups.map((g, i) => [g.primaryEntityId, i]));
  const placedOrder = new Map([...placed].map((id, i) => [id, i]));
  const rank = (rep: string): [number, number] =>
    [groupOrder.get(rep) ?? Infinity, placedOrder.get(rep) ?? Infinity];
  /** The device standing for a part several of the owner's devices share (step 3 above). */
  const standOf = (reps: ReadonlySet<string> | undefined): string | undefined => {
    if (!reps || reps.size === 0) return undefined;
    return [...reps].reduce((a, b) => {
      const [ga, pa] = rank(a), [gb, pb] = rank(b);
      return gb < ga || (gb === ga && pb < pa) ? b : a;
    });
  };
  const add = (m: Map<string, Set<string>>, key: string, rep: string) => {
    const set = m.get(key) ?? new Set<string>();
    set.add(rep);
    m.set(key, set);
  };
  const onDevice = new Map<string, Set<string>>();
  const unitOwn = new Map<string, Set<string>>();
  const unitParts = new Map<string, Set<string>>();
  for (const id of placed) {
    const deviceId = entityDeviceIds[id];
    if (!deviceId) continue;
    const unit = deviceUnits[deviceId] ?? deviceId;
    const rep = repOf.get(id) ?? id;
    add(onDevice, deviceId, rep);
    add(deviceId === unit ? unitOwn : unitParts, unit, rep);
  }
  for (const [id, deviceId] of Object.entries(entityDeviceIds)) {
    if (placed.has(id) || repOf.has(id)) continue;
    const unit = deviceUnits[deviceId] ?? deviceId;
    const rep = standOf(onDevice.get(deviceId)) ?? standOf(unitOwn.get(unit)) ?? standOf(unitParts.get(unit));
    if (rep && rep !== id) repOf.set(id, rep);
  }
  return repOf;
}

/**
 * THE villa's own devices, as one value.
 *
 * ⚠️ IT WAS A FIVE-POSITIONAL-ARGUMENT TUPLE RESTATED AT TWELVE CALL SITES,
 * and three functions re-ordered the same nouns three different ways
 * (`selectableDeviceIds`, `unavailableDeviceIds`, `buildReadiness`,
 * `buildDeviceOptions`). Four of the five arguments were slices of one config
 * document; the caller had to know as much to ask the question as this module
 * knows to answer it, which is no leverage at all. `FacilityModal` alone
 * reassembled the tuple five times, each with its own matching dependency
 * array.
 *
 * ⚠️ AND TWO OF THOSE ARGUMENTS DEFAULTED TO EMPTY, so a forgotten one
 * silently resurrected dismissed devices rather than failing. Every field here
 * is required. `entityDeviceIds` in particular was not merely defaulted but
 * genuinely dropped on the path the fault picker, the offline count and
 * readiness all take — see primaryByMember.
 */
interface VillaDeviceInput {
  entityMap: Record<string, EntityMapping>;
  deviceGroups: readonly DeviceGroup[];
  /** The dismissed devices, as the villa model computed them ONCE (dismissedEntities.dismissedEntitySet — never an
   *  object the model names). Recomputed here per call until 2.496.351, twice per state push. */
  dismissed: ReadonlySet<string>;
  /** Hidden in the villa's system, by anyone (the store's hiddenInHaEntityIds, registryResolve): never a device. */
  hidden: ReadonlySet<string>;
  /** Filed by the villa's system as configuration or diagnostic, or hidden there (the store's suppressedEntityIds): never
   *  a part a device's health asks (deviceHealth.partsOfFolding), a battery aside. */
  suppressed: ReadonlySet<string>;
  /** The entities that are batteries (device_class "battery", VillaModel useBatteryIds): a part of their device even when
   *  filed as diagnostic (deviceHealth.partsOfFolding). */
  batteries: ReadonlySet<string>;
  /** What is on the map (config/onTheMap, the one answer): a device can be on it without Home Assistant knowing it
   *  (a 3D object), and vice versa. */
  map: OnTheMap;
  entities: Record<string, HassEntity>;
  /** The villa has been read whole (the store's EntityStoreState.villaRead, as the villa model hands it down): until
   *  then a device whose state has not come is not yet known, never Missing (deviceHealth.missingFromHa). */
  villaRead: boolean;
  /** Home Assistant's own device registry, entity_id → device_id. The
   *  AUTHORITATIVE folding signal: it needs no naming convention and covers
   *  however many entities one physical device exposes. */
  entityDeviceIds: Record<string, string>;
  /** deviceFolding(map.placed, deviceGroups, entityDeviceIds, deviceUnits), when the caller
   *  holds it. It depends on CONFIG only, never on a state push, and the
   *  villa model asked for it twice per push (2.496.197). */
  folding?: ReadonlyMap<string, string>;
  /** The villa's critical entities (useCriticalDevices). Absent: none is (the list not read yet, or no such rule). */
  critical?: ReadonlySet<string>;
  /** device_id → the whole device it is a part of (registryResolve.deviceUnits): an unplaced part folds onto its whole
   *  (deviceFolding), a critical part makes the whole's placed devices critical (criticalDevices). Required, as the
   *  registry: `{}` says each device is its own whole, never a forgotten argument. */
  deviceUnits: Readonly<Record<string, string>>;
  /** The villa's marks of each device as the villa model built them ONCE (lookFacts): handed in, they are the very
   *  objects the map's marks hold. Absent: built here from `critical`, `hidden` and the fold. */
  facts?: LookFacts;
}

/** What the villa says of each device besides its state, folded onto its device: on the critical list, hidden in the
 *  villa's system.
 *  ⚠️ ONE BUILDER FOR THE MAP AND THE LISTS (architecture review A card 2, 2026-10-22; owner "do this too", 2026-10-30):
 *  the villa model built the critical set and the hidden test for the map's marks, and villaDevices built them again
 *  for the device list and the Cockpit, from the same inputs: two answers that only agreed because nothing had changed
 *  one of them yet. Built once (VillaModel), handed to villaDevices and to the marks, they are the same objects. */
export interface LookFacts {
  critical: ReadonlySet<string>;
  isHidden: (entityId: string) => boolean;
  /** The parts of each device its health asks (deviceHealth.partsOfFolding): the badge's grey "?" for a dead part and
   *  the offline lists read the same ones. */
  partsOf: PartsOf;
}

/** The villa's look facts (criticalDevices, hiddenIn, each device's parts), from its critical list, its hidden and
 *  suppressed entities, the owner's groups and the fold. They change only with the registry, the critical list and the
 *  config, never per state push (the map repaints on them). */
export function lookFacts(input: Pick<VillaDeviceInput, "critical" | "hidden" | "suppressed" | "batteries" | "entityDeviceIds"
  | "deviceUnits" | "entityMap" | "deviceGroups" | "map">, folding: ReadonlyMap<string, string>): LookFacts {
  return {
    critical: criticalDevices(input.critical, folding, input.entityDeviceIds, input.deviceUnits),
    isHidden: hiddenIn(input.hidden, folding),
    partsOf: devicePartsOf(input, folding),
  };
}

/** Each device's parts (deviceHealth.partsOfFolding) from the villa's inputs: the ONE answer its health, its badge's "?"
 *  and its window's "Also on this device" (deviceReadings) read. Config and registry only, never a state push. */
export function devicePartsOf(input: Pick<VillaDeviceInput, "hidden" | "suppressed" | "batteries" | "entityDeviceIds"
  | "entityMap" | "deviceGroups" | "map">, folding: ReadonlyMap<string, string>): PartsOf {
  return partsOfFolding(folding, { suppressed: input.suppressed, hidden: input.hidden, batteries: input.batteries,
    chosen: new Set(input.deviceGroups.flatMap((g) => g.memberEntityIds)), disabled: (id) => !!input.entityMap[id]?.disabled,
    entityDeviceIds: input.entityDeviceIds, placed: (id) => input.map.placed.has(id) });
}

/** A record the villa files on a card: a fault or a ticket (its `id`), the entity field it names (one id, or several:
 *  recordEntity). */
export interface RecordRef { id?: string; entityId?: string }

/** THE card a record (a fault, a ticket, a line of Open issues) is filed under. */
export interface RecordCard {
  /** One card per device (fm/deviceWork.deviceWorkKey): `device:<opens>`, else the record alone (`item:fault:<id>`). */
  key: string;
  /** The entity it names (recordEntity: the first of a list the villa's system has); undefined: it names none. */
  entityId?: string;
  /** That entity's device (the fold), hidden or not: what its device pill names. */
  deviceId?: string;
  /** The device whose card it is on, and what a tap on it opens; undefined on no device, or on one hidden in the
   *  villa's system (it has no window: the record is a card of its own, saying its room). */
  opens?: string;
}

/**
 * ⚠️ FIVE PLACES DECIDED IT (architecture review item 7, 2026-11-14): VillaDevices.cardOfRecord, the open issues
 * (attention.attentionOf), the Closed and Watch cards (cockpitCard.clearedCard), the Tickets tab's device pill
 * (attention.recordDevicePill, which was handed the hidden test as an option) and its room line each asked "which
 * device, and is it hidden" themselves, and the Recap asked the plain fold (deviceOfRecord): a hidden device's ticket
 * had its own card in Tickets and a pill naming that device, opening nothing, on the Recap. One answer now.
 */
export function recordCardOf(ctx: { deviceOf: (id: string) => string; isHidden: (id: string) => boolean;
  has: (id: string) => boolean }): (r: RecordRef) => RecordCard {
  return (r) => {
    const entityId = recordEntity(r.entityId, ctx.has);
    const deviceId = entityId === undefined ? undefined : ctx.deviceOf(entityId);
    const opens = entityId === undefined || ctx.isHidden(entityId) ? undefined : deviceId;
    return { key: deviceWorkKey(opens, `fault:${r.id ?? ""}`), entityId, deviceId, opens };
  };
}

/** The room line of a record's card (RecordCard): its device's room now (devicePlace.recordRoomNow: the device, else
 *  its entity, else the room stored with the record), the stored room when it names no device. "" for none.
 *  ⚠️ A HIDDEN DEVICE HAS ITS ROOM TOO (owner, 2026-12-18: "why does the room is `other` here", on a card about the
 *  gate's relay, hidden in the villa's system by its integration, whose device is in a room): its card still opens
 *  nothing (no window), but says the room the villa's system gives it, as every other card does. */
export function recordCardRoom(card: RecordCard, stored: string | undefined, rooms: Readonly<Record<string, string | undefined>>): string {
  return recordRoomNow(rooms, card.entityId !== undefined && card.deviceId !== undefined
    ? { key: card.deviceId, entityId: card.entityId } : null, stored);
}

export interface VillaDevices {
  /** Every device the villa actually has — real, not hidden, not dismissed,
   *  folded so a multi-entity device appears once. */
  readonly ids: readonly string[];
  /** The subset that has lost contact (its health "lost": "unavailable", or an entity the villa's system does not
   *  have, "Missing"); never "unknown" (2026-10-18). */
  readonly unavailable: readonly string[];
  /** The subset that answers while some of its parts do not (its health "partly"): alive, never in `unavailable`. */
  readonly partlyLost: readonly string[];
  /** The health of one of `ids` (deviceHealth): alive, partly lost (which parts) or lost. */
  healthOf(entityId: string): DeviceHealth;
  /** The villa's system does not have this entity (deviceHealth.missingFromHa): false until the villa has been read
   *  whole. THE answer the cards, the windows, the Recap and the fault picker ask, never a test of their own. */
  missing(entityId: string): boolean;
  /** This entity has lost contact: its state is lost, or it is missing (deviceHealth.lostContact), on the same moment. */
  lostContact(entityId: string): boolean;
  /** Is this entity one of the villa's devices? Provided so callers stop
   *  building their own `Set` from `ids` — five of them did. */
  has(entityId: string): boolean;
  /** Is this entity one of the placed parts the villa's devices are made of (the same filters as `ids`, before the
   *  fold)? What a count of lamps, locks or AC units on asks.
   *  ⚠️ A LAMP IS NOT ITS DEVICE (owner, 2026-11-25: Patio2F Bottom lit on the map, the Lights tile "All Off"): three
   *  lamps on one wall switch are one device, standing under the one placed first, and the tile read only that one. */
  hasPart(entityId: string): boolean;
  /** The device `entityId` belongs to (the fold, deviceOf below): what every count "per device" counts by. */
  deviceOf(entityId: string): string;
  /** THE card a record is filed under (recordCardOf): its device, or a card of its own for one on no
   *  device or on a device hidden in the villa's system. Open issues, Watch, Closed, the Tickets tab, the counts and the
   *  Recap all ask this. */
  recordCard(r: RecordRef): RecordCard;
  /** The device a record's entity field files it under (recordCard's `opens`): what the counts per card take
   *  (fm/deviceWork). ⚠️ THE TICKETS TAB FILED IT UNDER THE HIDDEN DEVICE (architecture review item 8, 2026-11-13). */
  cardOfRecord(field: string): string | undefined;
  /** Is this device critical — it, or an entity folded onto it, is on the villa's critical list (criticalDevices). */
  isCritical(entityId: string): boolean;
  /** Hidden in the villa's system (hiddenIn): never one of `ids`, and never red or amber anywhere (its look). */
  isHidden(entityId: string): boolean;
  /** The facts both answer from (lookFacts): the map's marks hold the same ones (VillaModel). */
  readonly facts: LookFacts;
}

export function villaDevices(input: VillaDeviceInput): VillaDevices {
  // the villa model's own set-up when no fold is handed in (VillaModel: useDeviceIdentity, lookFacts), sub-devices
  // included: a check builds the villa the way the app does
  const folding = input.folding ?? deviceFolding(input.map.placed, input.deviceGroups, input.entityDeviceIds, input.deviceUnits);
  const facts = input.facts ?? lookFacts(input, folding);
  const { ids, parts } = selectableDeviceIds(input.entityMap, input.map.mapped, input.entities, input.dismissed,
    folding, facts.isHidden);
  const set = new Set(ids);
  const { entities, villaRead } = input;
  const health = new Map(ids.map((id) => [id, deviceHealth(id, entities, facts.partsOf, villaRead)]));
  const healthOf = (id: string) => health.get(id) ?? deviceHealth(id, entities, facts.partsOf, villaRead);
  const recordCard = recordCardOf({ deviceOf: (id) => deviceOf(folding, id), isHidden: facts.isHidden, has: (x) => x in input.entities });
  return {
    ids,
    // "Which real devices are currently offline" — the reality filter
    // (hidden, config debris, dismissed, group folding) is the list above's
    // job, so the two cannot drift apart. They did once: the fault picker had
    // its own, laxer idea of what counted as a device.
    // lost contact, never "unknown": a sensor with no value to give is not offline (2026-10-18); a device the villa's
    // system no longer has is, but never before the villa has been read whole (deviceHealth.lostContact)
    unavailable: ids.filter((id) => healthOf(id).kind === "lost"),
    // ⚠️ A DEAD PART OF A LIVE DEVICE (architecture review item 4, 2026-11-13): only the entity standing for each device
    // was asked, so a camera whose person detection had been unavailable for days was on no list
    partlyLost: ids.filter((id) => healthOf(id).kind === "partly"),
    healthOf,
    missing: (id) => missingFromHa(entities, id, villaRead),
    lostContact: (id) => lostContact(entities, id, villaRead),
    has: (id) => set.has(id),
    hasPart: (id) => parts.has(id),
    deviceOf: (id) => deviceOf(folding, id),
    recordCard,
    cardOfRecord: (field) => recordCard({ entityId: field }).opens,
    isCritical: (id) => facts.critical.has(id),
    isHidden: facts.isHidden,
    facts,
  };
}

/** The devices ONE PROFILE is shown: the villa's, those `may` open (VillaModel.accessFor) — what the Overview, the
 *  top bar and the Recap count (attention.attentionFor). The fold and the critical list are the villa's own. */
export function devicesFor(devices: VillaDevices, may: (entityId: string) => boolean): VillaDevices {
  const ids = devices.ids.filter(may);
  const set = new Set(ids);
  return { ...devices, ids, unavailable: devices.unavailable.filter(may), partlyLost: devices.partlyLost.filter(may),
    has: (id) => set.has(id), hasPart: (id) => devices.hasPart(id) && may(id) };
}

// ── One identity for every opener (2.496.260) ──────────────────────────────
// ⚠️ THREE ANSWERS TO "WHICH DEVICE IS THIS". The panel router and the map
// knew explicit groups only; Cockpit and the counts the full fold above; and
// every other opener — the Agent, Facility, the device lists — the raw entity
// id. So the Onsen pump's energy-meter fault opened the meter in one place
// and the pump in another, Settings listed that meter as "not shown
// anywhere", and accepting a group swapped a lock's controls for a read-only
// summary. These answer it once, from the fold.

/** The entity that stands for `id`'s device — what a tap on anything of that
 *  device opens. Itself when it is its own device. */
export function deviceOf(folding: ReadonlyMap<string, string>, id: string): string {
  return folding.get(id) ?? id;
}

/** The devices that are critical: every critical entity, and the entity standing for its device — the rule may name
 *  a lock's battery sensor, the model the lock. The Overview's red and the Recap's both read this.
 *  ⚠️ EVERY DEVICE PLACED ON THE SAME BOX (owner, 2026-10-21: "these devices are the same Shelly … why is the
 *  reporting not consistent"): a relay box is three devices in the villa's system — its relay, each pump's meter
 *  hanging under it (deviceUnits) — listed by its relay, and its mark went to ONE pump only, the one whose name sorts
 *  first (deviceFolding's representative of the box): one pump red when the box dropped, the other amber. A critical
 *  entity ON THE BOX ITSELF (its device is the whole: nothing above it) marks every entity of the box, folded.
 *  ⚠️ DOWNWARD ONLY (2.496.477 went upward too): a leak sensor hangs under its Zigbee bridge the same way, and a
 *  critical leak sensor made every Zigbee device of the villa critical — red whenever any of them dropped. A critical
 *  part marks only itself and its device's stand-in, as before. */
export function criticalDevices(
  critical: ReadonlySet<string> | undefined, folding: ReadonlyMap<string, string>,
  entityDeviceIds: Readonly<Record<string, string>> = {}, deviceUnits: Readonly<Record<string, string>> = {},
): ReadonlySet<string> {
  const crit = [...(critical ?? [])];
  const unitOf = (id: string) => { const d = entityDeviceIds[id]; return d ? deviceUnits[d] ?? d : undefined; };
  // a box is a critical entity's device when nothing is above it (no unit of its own: deviceUnits lists parts only)
  const boxes = new Set(crit.map((e) => entityDeviceIds[e]).filter((d): d is string => !!d && !(d in deviceUnits)));
  const sharing = Object.keys(entityDeviceIds).filter((id) => { const u = unitOf(id); return !!u && boxes.has(u); });
  return new Set([...crit, ...sharing].flatMap((e) => [e, deviceOf(folding, e)]));
}

/** The entity a fault or ticket names: its entity — or, for a record naming several at once ("sensor.a,sensor.b", a
 *  rule watching three phases), the first of them the villa's system has (`has`), else the first. A list read as one
 *  id was no device at all: its card was titled "… Phase A Voltage,sensor" and filed under "Other" (owner, 2026-10-17).
 *
 *  ⚠️ ONE ANSWER FOR EVERY SCREEN (architecture review "One answer per question" #1, 2026-10-19): the Overview read the
 *  list, the Tickets tab and every count looked the raw list up as one id — the same fault on two different cards. */
export function recordEntity(id: string | undefined, has: (entityId: string) => boolean): string | undefined {
  if (!id || !id.includes(",")) return id;
  const ids = id.split(",").map((x) => x.trim()).filter(Boolean);
  return ids.find(has) ?? ids[0];
}

/** The device a record's card is: its entity (recordEntity), folded (deviceOf). What the Overview, the Tickets tab and
 *  every count "per device" file a record under. */
export function recordDeviceOf(folding: ReadonlyMap<string, string>, has: (entityId: string) => boolean) {
  return (field: string): string => deviceOf(folding, recordEntity(field, has) ?? field);
}

const READING_DOMAINS = new Set(["sensor", "binary_sensor"]);

/** Readings that say most about a device, first: what it draws and uses,
 *  then what it measures. Everything else follows in id order. */
const FIRST_CLASSES = ["power", "energy", "temperature"];

/**
 * What else is on the device of the entity whose panel is OPEN — "Also on this
 * device" (2.496.260; the same for every panel since 2.496.271): its device's parts (`partsOf`, the very ones its
 * health asks: deviceHealth.partsOfFolding) that are readings and the villa's system has, never the open one.
 *
 * ⚠️ IT ONLY EVER SHOWED ON SOME DEVICES (owner, 2026-10-04: "only applied to
 * some specific devices"). Only the device's MAIN entity listed anything, so a
 * reading opened by itself listed nothing; a device nobody placed on the map
 * had no fold and listed nothing; and a battery is filed "diagnostic" by most
 * integrations, so a light or a lock usually listed nothing either.
 *
 * Now, for any open entity `id`:
 *  - NEVER the device's MAIN entity (owner, 2026-10-05: a battery opened from
 *    "Smoke detector Smoke" listed "Smoke detector Smoke" again). Until
 *    2.496.278 a reading's panel listed its main entity first, as the way back
 *    to the device's controls; "‹ Back" (pages/panelNav) is that way now, and
 *    the list is only what ELSE the device has;
 *  - the device's other readings — fold members (groups, registry siblings) and the
 *    registry siblings of an unplaced device alike — power, energy and
 *    temperature first;
 *  - a reading Home Assistant files as hidden or diagnostic only when the owner
 *    grouped it, or when it is a BATTERY HA filed as diagnostic (a level to act
 *    on, not noise) — never one a person hid.
 * Never a restart button, a setting or a network tracker. The panel shows the
 * first few and "Show all" (BasePanel), so a busy plug does not bury its controls.
 */
export function deviceReadings(
  id: string,
  folding: ReadonlyMap<string, string>,
  partsOf: PartsOf,
  entities: Record<string, HassEntity>,
): string[] {
  const readings = partsOf(deviceOf(folding, id)).filter((m) => m !== id && !!entities[m] && READING_DOMAINS.has(domainOf(m)));

  const rank = (m: string) => {
    const k = FIRST_CLASSES.indexOf(String(entities[m]?.attributes?.device_class ?? ""));
    return k < 0 ? FIRST_CLASSES.length : k;
  };
  readings.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return readings;
}

/**
 * Home Assistant entities the villa cannot show ANYWHERE — Advanced
 * Settings' audit. Not one that belongs to a placed device (it is shown, in
 * that device's panel), not one HA hides. (A dismissal applies only to an id
 * Home Assistant no longer knows — dismissedEntitySet — so it can never touch
 * this list, which is built from the entities HA does know.)
 */
export function unshownEntities(input: {
  entities: Record<string, HassEntity>;
  entityMap: Record<string, EntityMapping>;
  folding: ReadonlyMap<string, string>;
  suppressed: ReadonlySet<string>;
  /** A type this app can draw (EntityMap.inferTypeFromEntityId). */
  knownType: (id: string) => boolean;
}): string[] {
  return Object.keys(input.entities)
    .filter((id) => input.knownType(id) && !input.entityMap[id] && !input.suppressed.has(id) && !input.folding.has(id))
    .sort();
}

/** A change to the owner's groups. */
export type GroupEdit =
  | { kind: "create"; primaryEntityId: string; id: string }
  | { kind: "add"; groupId: string; memberEntityId: string }
  | { kind: "accept"; primaryEntityId: string; memberEntityId: string; id: string }
  | { kind: "remove-member"; groupId: string; memberEntityId: string };

/**
 * Apply `edit` to the groups in `c`, or say why not. ONE ENTITY, ONE GROUP is
 * enforced here, against the config the edit is applied to — it lived in the
 * Settings component, checked against the list that render saw, and accepting
 * a suggestion did not check it at all.
 */
export function groupEdit(c: Pick<AppConfig, "deviceGroups">, edit: GroupEdit): Pick<AppConfig, "deviceGroups"> | string {
  const taken = groupedEntityIds(c.deviceGroups);
  const withGroups = (deviceGroups: DeviceGroup[]) => ({ deviceGroups });
  const put = (g: DeviceGroup) => upsertGroup(c as AppConfig, g);
  switch (edit.kind) {
    case "create":
      if (taken.has(edit.primaryEntityId)) return "This entity is already assigned to another group.";
      return put({ id: edit.id, primaryEntityId: edit.primaryEntityId, memberEntityIds: [] });
    case "add": {
      const g = c.deviceGroups.find((x) => x.id === edit.groupId);
      if (!g) return "The group no longer exists.";
      if (!edit.memberEntityId || edit.memberEntityId === g.primaryEntityId) return withGroups([...c.deviceGroups]);
      if (taken.has(edit.memberEntityId)) return "This entity is already assigned to a group.";
      return put({ ...g, memberEntityIds: [...g.memberEntityIds, edit.memberEntityId] });
    }
    case "accept": {
      const existing = c.deviceGroups.find((g) => g.primaryEntityId === edit.primaryEntityId);
      if (taken.has(edit.memberEntityId)) return "This entity is already assigned to a group.";
      if (!existing && taken.has(edit.primaryEntityId)) return "This entity is already assigned to another group.";
      // A primary's second suggestion ADDS to its group rather than making a
      // second, orphaned group under the same primary.
      return put(existing
        ? { ...existing, memberEntityIds: [...existing.memberEntityIds, edit.memberEntityId] }
        : { id: edit.id, primaryEntityId: edit.primaryEntityId, memberEntityIds: [edit.memberEntityId] });
    }
    case "remove-member": {
      const g = c.deviceGroups.find((x) => x.id === edit.groupId);
      if (!g) return withGroups([...c.deviceGroups]);
      return put({ ...g, memberEntityIds: g.memberEntityIds.filter((id) => id !== edit.memberEntityId) });
    }
  }
}

/** The group `entityId` is in, either role (one entity, one group: groupEdit). */
export function groupOf(groups: readonly DeviceGroup[], entityId: string): DeviceGroup | undefined {
  return groups.find((g) => g.primaryEntityId === entityId || g.memberEntityIds.includes(entityId));
}

/**
 * "Show `entityId` together with `other`" (a device's own settings, owner 2026-12-06), as one of groupEdit's edits:
 * `other` joins this device's group; else this device joins `other`'s; else a group is made, this device keeping the
 * badge. groupEdit still refuses what would put an entity in two groups.
 */
export function showTogetherEdit(groups: readonly DeviceGroup[], entityId: string, other: string, id: string): GroupEdit {
  const mine = groupOf(groups, entityId);
  if (mine) return { kind: "add", groupId: mine.id, memberEntityId: other };
  const theirs = groupOf(groups, other);
  if (theirs) return { kind: "add", groupId: theirs.id, memberEntityId: entityId };
  return { kind: "accept", primaryEntityId: entityId, memberEntityId: other, id };
}

/** "No longer show `entityId` with `other`", one of its group's devices: the device keeping the badge lets `other` go;
 *  a member leaves the group itself. null when they are not in one group. */
export function showApartEdit(groups: readonly DeviceGroup[], entityId: string, other: string): GroupEdit | null {
  const g = groupOf(groups, entityId);
  if (!g || groupOf(groups, other) !== g) return null;
  return { kind: "remove-member", groupId: g.id, memberEntityId: g.primaryEntityId === entityId ? other : entityId };
}
