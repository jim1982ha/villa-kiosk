// src/ha/registryResolve.ts
// What Home Assistant's registries say about each entity: whether it is kept
// out of the kiosk's auto-built lists, which device it belongs to, and — by
// HA's own inheritance (entity → its device → area → floor) — its area name
// and floor number.
//
// ⚠️ ≈60 LINES INLINE IN THE STATE PROVIDER (round 10, 2.496.160), deriving
// an entity's area twice (once for the name, once for the floor) and setting
// five pieces of state, with no test; tests/oracles/storeys.mjs reached only
// resolveEntityFloor. Pure now: tests/oracles/registry_resolve.mjs.

import { haFloorNumber } from "@/config/devicePlace";
import type {
  HassAreaRegistryEntry, HassDeviceRegistryEntry, HassEntityRegistryEntry, HassFloorRegistryEntry,
} from "@/types/ha.types";

interface EntityRegistryFacts {
  /** Kept out of every auto-built list, as HA's own dashboards do: hidden by
   *  the user, or filed by HA under entity_category config/diagnostic. */
  suppressed: Set<string>;
  /** Hidden by the user in HA (Settings › Entities › Visible). */
  hiddenInHa: Set<string>;
  /** entity_id → device_id, straight off the entity row — needs no other
   *  registry, so it survives a profile that cannot read devices. */
  deviceIds: Record<string, string>;
}

export function entityRegistryFacts(rows: readonly HassEntityRegistryEntry[]): EntityRegistryFacts {
  const deviceIds: Record<string, string> = {};
  for (const r of rows) if (r.device_id) deviceIds[r.entity_id] = r.device_id;
  return {
    suppressed: new Set(rows
      .filter((r) => r.hidden_by != null || r.entity_category === "config" || r.entity_category === "diagnostic")
      .map((r) => r.entity_id)),
    hiddenInHa: new Set(rows.filter((r) => r.hidden_by != null).map((r) => r.entity_id)),
    deviceIds,
  };
}

/**
 * Each entity's area NAME and floor NUMBER, by HA's inheritance: its own
 * area_id, else its device's; the area's floor (named, see
 * devicePlace.haFloorNumber for why the name beats HA's optional `level`).
 * Entities with neither are left out, not guessed.
 */
export function entityPlaces(
  rows: readonly HassEntityRegistryEntry[],
  devices: readonly HassDeviceRegistryEntry[],
  areas: readonly HassAreaRegistryEntry[],
  floors: readonly HassFloorRegistryEntry[],
): { areaNames: Record<string, string>; floorNumbers: Record<string, number> } {
  const deviceArea = new Map(devices.map((d) => [d.id, d.area_id]));
  const areaById = new Map(areas.map((a) => [a.area_id, a]));
  const floorById = new Map(floors.map((f) => [f.floor_id, f]));
  const areaNames: Record<string, string> = {};
  const floorNumbers: Record<string, number> = {};
  for (const r of rows) {
    const areaId = r.area_id ?? (r.device_id ? deviceArea.get(r.device_id) : null);
    const area = areaId ? areaById.get(areaId) : undefined;
    if (!area) continue;
    if (area.name) areaNames[r.entity_id] = area.name;
    const floor = area.floor_id ? floorById.get(area.floor_id) : undefined;
    if (floor) {
      const n = haFloorNumber(floor.name, floor.level);
      if (n != null) floorNumbers[r.entity_id] = n;
    }
  }
  return { areaNames, floorNumbers };
}

/**
 * Each device that is a PART of another — Home Assistant lists a three-phase meter as the meter and one device per
 * phase "via" it — mapped to the whole device it belongs to (followed to the top). Devices of their own are absent.
 *
 * ⚠️ ONE METER, TWO CARDS (owner, 2026-10-18 — architecture review "One problem, one card" #3): the VESTA Agent counts a
 * meter and its phases as one device (KnowledgePack.physical_device_of); the Cockpit put a fault on a phase's reading
 * on a card of its own beside the meter's alert. The same rule, from the same registry, on both sides.
 *
 * ⚠️ A BRIDGE IS NOT ITS SENSORS (owner, 2026-10-22: "that's really bad to see other devices' sensors in this window"):
 * every Zigbee sensor hangs under the Zigbee bridge the same way, and read as parts of ONE device, a motion sensor's
 * window listed a leak sensor's battery and tamper and another motion sensor's battery under "Also on this device".
 * The VESTA Agent tells them apart since 2026-10-19 (KnowledgePack.part_of) and the Kiosk never did: a part is the
 * same product as the device above it (partOf).
 */
export function deviceUnits(devices: readonly HassDeviceRegistryEntry[]): Record<string, string> {
  const byId = new Map(devices.map((d) => [d.id, d]));
  const up = new Map(devices.filter((d) => d.via_device_id && partOf(d, byId.get(d.via_device_id)))
    .map((d) => [d.id, d.via_device_id as string]));
  const known = new Set(devices.map((d) => d.id));
  const out: Record<string, string> = {};
  for (const id of up.keys()) {
    const seen = new Set([id]);
    let cur = id;
    for (let next = up.get(cur); next && known.has(next) && !seen.has(next); next = up.get(cur)) {
      seen.add(next);
      cur = next;
    }
    if (cur !== id) out[id] = cur;
  }
  return out;
}

/**
 * Each device that shares a hardware address (a MAC) with another, mapped to the first of them by id: one machine seen
 * by two integrations, a TV whose player comes from one and whose remote's buttons from another (owner, 2026-12-21:
 * the TV's remote). Devices with an address of their own are absent. Only the remote reads it (tvRemote): a device's
 * cards and counts stay as they are.
 */
export function deviceTwins(devices: readonly HassDeviceRegistryEntry[]): Record<string, string> {
  const byAddress = new Map<string, string[]>();
  for (const d of devices) for (const c of d.connections ?? []) {
    if (!Array.isArray(c) || c.length < 2 || !c[1]) continue;
    const key = `${c[0]}|${String(c[1]).toLowerCase()}`;
    byAddress.set(key, [...(byAddress.get(key) ?? []), d.id]);
  }
  // one machine may show several addresses: joined through any of them (each to the first of its whole set by id)
  const root = new Map<string, string>();
  const find = (id: string): string => { let r = id; while (root.get(r) && root.get(r) !== r) r = root.get(r)!; return r; };
  for (const ids of byAddress.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) if (!root.has(id)) root.set(id, id);
    for (const id of ids.slice(1)) {
      const a = find(ids[0]), b = find(id);
      if (a !== b) root.set(a < b ? b : a, a < b ? a : b);
    }
  }
  const out: Record<string, string> = {};
  for (const id of root.keys()) out[id] = find(id);
  return out;
}

/** Is `child` a PART of `parent` (a meter's phase, a relay's channel) rather than a device of its own that talks
 *  through it (a sensor behind its radio bridge)? A part is the same product: a device of its own has a model of its own
 *  (both given, and they differ). The VESTA Agent's rule, word for word (KnowledgePack.part_of): read from the
 *  registry, never a list of makes; a registry that gives no model is not judged (a part, as before). */
export function partOf(child: HassDeviceRegistryEntry, parent: HassDeviceRegistryEntry | undefined): boolean {
  if (!parent) return false;
  if (child.model && parent.model) return child.manufacturer === parent.manufacturer && child.model === parent.model;
  return true;
}

/** One registry fact the store holds: a set of entity ids, or a map from an id to a name, number or id. */
type RegistryFact = ReadonlySet<string> | Readonly<Record<string, string | number>>;

/**
 * Do two answers of the same fact say the same thing? The store keeps the one it holds when they do.
 *
 * ⚠️ A REFRESH THAT CHANGED NOTHING REDREW EVERY BADGE: each one built new sets and maps, a new object is a change to
 * whatever folds them (the villa's look facts, sameMarks), and every badge was built again for a registry event about
 * another device, or an integration reload that moved nothing.
 */
export function sameFact(a: RegistryFact, b: RegistryFact): boolean {
  if (a === b) return true;
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    for (const id of a) if (!b.has(id)) return false;
    return true;
  }
  const ra = a as Readonly<Record<string, string | number>>, rb = b as Readonly<Record<string, string | number>>;
  const keys = Object.keys(ra);
  if (keys.length !== Object.keys(rb).length) return false;
  for (const k of keys) if (ra[k] !== rb[k]) return false;
  return true;
}

/** The three registries a refresh asks for — `null` for one whose request
 *  FAILED (as opposed to answering with nothing). */
interface RegistryAnswers {
  devices: readonly HassDeviceRegistryEntry[] | null;
  areas: readonly HassAreaRegistryEntry[] | null;
  floors: readonly HassFloorRegistryEntry[] | null;
}

/**
 * The area names and floor numbers to hold AFTER a refresh: a derived map is
 * replaced only when every registry it derives from answered; otherwise the
 * previous one is kept. Area names need devices + areas; floor numbers need
 * floors as well.
 *
 * ⚠️ THE GUARD USED TO BE `devices.length === 0 && areas.length === 0`
 * (2.496.194). Each fetch was "best effort" (`.catch(() => [])`), so one
 * transient failure of the AREA registry alone — devices fine — passed the
 * guard and re-derived every place from an empty area map: every room name
 * and floor number in the villa blank until the next registry event
 * happened to succeed. The pure resolver (entityPlaces) was under test; the
 * wiring that fed it was not.
 */
export function placesAfterRefresh(
  prev: { areaNames: Record<string, string>; floorNumbers: Record<string, number> },
  rows: readonly HassEntityRegistryEntry[],
  got: RegistryAnswers,
): { areaNames: Record<string, string>; floorNumbers: Record<string, number> } {
  if (got.devices === null || got.areas === null) return prev;
  const next = entityPlaces(rows, got.devices, got.areas, got.floors ?? []);
  return { areaNames: next.areaNames, floorNumbers: got.floors === null ? prev.floorNumbers : next.floorNumbers };
}
