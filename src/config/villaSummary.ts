// src/config/villaSummary.ts
// The facts behind "the villa at a glance": per domain, which devices are in
// which state. The summary bar's tiles and the Facility readiness report both
// read these, so they can no longer disagree about the same door.
//
// ⚠️ THEY DID DISAGREE. An unavailable or jammed lock read "1 Unknown" on the
// summary tile — whose own comment calls counting it as unlocked "a plain lie
// about a door" — and "1 not locked" in the owner's readiness report, which
// used `state !== "locked"`. Both are true of the lock; only one is the fact.
// The tile rules also lived inside SummaryBar.tsx, where no test can import
// them (a 1000x kW error sat there for releases — 28a3144a).
//
// ⚠️ A LIGHT IS WHAT YOU PLACED AS A LIGHT (review approved by the owner, 2026-12-07). The facts sorted devices by the villa system's kind (an id starting "light."), while the map, the family
// buttons and Only on read the kind the owner placed them as: a wall switch placed as a light, on, lit its badge and
// the Lights family button while this tile said "All Off". Each device is now read as it is drawn (placedKinds): the
// lights are the Lights family's (the family button's own answer, effectiveCategory), the locks and AC units what is
// drawn as a lock or an A/C (the badge's own type, onSource.typeOf), the power sensors what is drawn as a sensor.
//
// Locks, lights and AC count only the villa's own devices (villaDevices): a helper, a neighbouring integration or a
// dismissed entity is not one of this villa's doors. They count each PART of those devices (VillaDevices.hasPart),
// not the entity a device stands under: three lamps on one wall switch are one device, and only the first was counted
// (owner, 2026-11-25). POWER SENSORS count every sensor, on purpose — the villa device set is FOLDED (a multi-entity
// device appears once, under its primary), so a plug's or a pump's power sensor is usually a member, not a device,
// and scoping by it would silently drop real draw from the Energy total.

import type { HassEntity } from "@/types/ha.types";
import type { Category, EntityMapping, EntityType } from "@/types/scene.types";
import { effectiveCategory, subjectOf } from "./EntityCategories";
// ON NOW, by name: "N On" counts a device whose badge is lit (deviceActivity owns the three meanings of "on").
import { isOnNow, onSource, type OnSource } from "@/utils/deviceActivity";
import { lockBolt, type LockBolt } from "@/utils/entityState";
import { contactOf, isOffline } from "@/utils/deviceHealth";
import { effectiveSensorClass, toBaseUnit } from "./SensorClasses";

/** Only `.has` is called — villaDevices(...) satisfies it, and so does a Set. */
type Allowed = { has(entityId: string): boolean };

/** Every lock, in exactly ONE of the five lists after `ids` — the bolt as entityState.lockBolt reads it, and lost
 *  contact as contactOf says it. ⚠️ `unknown` HELD FOUR FACTS (architecture review, 2026-10-19): jammed, moving,
 *  unavailable and "no value" were one list, so the readiness check said "not reporting" of a lock that had just
 *  said "jammed", and an unavailable lock was counted under Doors AND under "All devices reporting". */
export interface LockFacts {
  ids: string[];
  locked: string[];
  unlocked: string[];
  /** The lock said so: not secured, the retry stays offered. */
  jammed: string[];
  /** Locking or unlocking: on its way, neither rest state observed. */
  moving: string[];
  /** Contact lost (unavailable): on the devices-online list too, and a door nobody can confirm here. */
  lost: string[];
  /** The device answers but the lock gives no value ("unknown") — never counted as unlocked, because that is a claim
   *  about a door. */
  unknown: string[];
}

/** The tile's and the checks' word for each lock fact that is not a rest state — one word per fact, everywhere. */
export const LOCK_FACT_WORDS: Record<"jammed" | "moving" | "lost" | "unknown", string> = {
  jammed: "Jammed", moving: "Moving", lost: "Unavailable", unknown: "Unknown",
};
export interface OnOffFacts {
  ids: string[];
  on: string[];
  /** Contact lost (isOffline), or no value ("unknown"), as LockFacts splits them: nobody knows whether it is on, so it
   *  is never counted as off. */
  lost: string[];
  unknown: string[];
}
interface ClimateFacts {
  ids: string[];
  /** Running (not off, not unavailable). */
  active: string[];
  /** Not responding at all. */
  unreachable: string[];
  /** Mean CURRENT temperature of the running units — never a setpoint: two
   *  units aimed at 26° and 18° do not average to a 22° that means anything. */
  avgCurrentTemp: number | null;
}
interface PowerFacts {
  ids: string[];
  /** Total draw, normalised to watts BEFORE summing (a 3.2 kW mains meter
   *  once contributed 3.2). A member whose unit cannot be scaled adds 0. */
  totalW: number;
}
interface VillaSummary {
  locks: LockFacts | null;
  lights: OnOffFacts | null;
  climate: ClimateFacts | null;
  power: PowerFacts | null;
}

/** Every entity, by the kind it is placed as and by its family — ONE pass over the store — and the one "on now"
 *  reading of it. */
export interface PlacedKinds {
  of(kind: EntityType): readonly HassEntity[];
  /** Its family button's devices: the family its badge is in (effectiveCategory, as the top bar's buttons sort). */
  inFamily(family: Category): readonly HassEntity[];
  /** The badge's own source: its drawn type is the entity map's, else its domain's (onSource). */
  source: OnSource;
}
/** The entities by the kind each is drawn as (onSource.typeOf: the badge's, the family buttons' and Only on's type).
 *  ⚠️ THE ENTITY MAP IS REQUIRED: without it a device is its domain's kind again (owner, 2026-12-07). */
export function placedKinds(entities: Record<string, HassEntity>, entityMap: Record<string, EntityMapping>): PlacedKinds {
  const source = onSource((id) => entities[id], entityMap);
  const kinds = new Map<EntityType, HassEntity[]>(), families = new Map<Category, HassEntity[]>();
  const add = <K>(m: Map<K, HassEntity[]>, k: K, e: HassEntity) => { const l = m.get(k); if (l) l.push(e); else m.set(k, [e]); };
  for (const e of Object.values(entities)) {
    const id = e.entity_id, kind = source.typeOf(id);
    add(kinds, kind, e);
    add(families, effectiveCategory(subjectOf(id, entityMap[id], e, kind)), e);
  }
  return { of: (kind) => kinds.get(kind) ?? [], inFamily: (family) => families.get(family) ?? [], source };
}
const scoped = (all: readonly HassEntity[], allowed?: Allowed) => (allowed ? all.filter((e) => allowed.has(e.entity_id)) : [...all]);
const idsOf = (es: readonly HassEntity[]) => es.map((e) => e.entity_id);
/** On now, by the one answer the badges, Only on and the map read (deviceActivity.isOnNow), drawn as placed. */
const onNow = (placed: PlacedKinds) => (e: HassEntity) => isOnNow(e.entity_id, placed.source);

export function lockFacts(placed: PlacedKinds, allowed?: Allowed): LockFacts | null {
  const locks = scoped(placed.of("lock"), allowed);
  if (!locks.length) return null;
  // the one reading of a lock (entityState.lockBolt): an "open" lock is unlocked too; jammed, moving, unknown are
  // neither — and "unknown" is split by contact (contactOf): lost, or answering with no value
  const bolt = (b: LockBolt) => idsOf(locks.filter((l) => lockBolt(l.state) === b));
  return {
    ids: idsOf(locks),
    locked: bolt("thrown"),
    unlocked: bolt("open"),
    jammed: bolt("jammed"),
    moving: bolt("moving"),
    lost: idsOf(locks.filter((l) => lockBolt(l.state) === "unknown" && contactOf(l.state) === "lost")),
    unknown: idsOf(locks.filter((l) => lockBolt(l.state) === "unknown" && contactOf(l.state) !== "lost")),
  };
}

export function lightFacts(placed: PlacedKinds, allowed?: Allowed): OnOffFacts | null {
  const lights = scoped(placed.inFamily("light"), allowed);
  return lights.length
    ? { ids: idsOf(lights), on: idsOf(lights.filter(onNow(placed))), lost: idsOf(lights.filter((e) => isOffline(e))),
        unknown: idsOf(lights.filter((e) => contactOf(e.state) === "no-value")) } : null;
}

export function climateFacts(placed: PlacedKinds, allowed?: Allowed): ClimateFacts | null {
  const units = scoped(placed.of("climate"), allowed);
  if (!units.length) return null;
  const active = units.filter(onNow(placed));
  const temps = active
    .map((e) => e.attributes.current_temperature)
    .filter((t): t is number => typeof t === "number");
  return {
    ids: idsOf(units),
    active: idsOf(active),
    // unreachable = lost contact (isOffline), one meaning with every offline list (2026-10-18)
    unreachable: idsOf(units.filter((e) => isOffline(e))),
    avgCurrentTemp: temps.length ? Math.round(temps.reduce((a, b) => a + b, 0) / temps.length) : null,
  };
}

export function powerFacts(placed: PlacedKinds, allowed?: Allowed): PowerFacts | null {
  // By CLASS, not a regex over the unit — "kW" is power too (SensorClasses).
  const sensors = scoped(placed.of("sensor"), allowed).filter(
    (e) => effectiveSensorClass(e.attributes.device_class as string | undefined,
                                e.attributes.unit_of_measurement as string | undefined) === "power");
  if (!sensors.length) return null;
  return {
    ids: idsOf(sensors),
    totalW: sensors.reduce(
      (sum, e) => sum + (toBaseUnit(e.state, e.attributes.unit_of_measurement as string | undefined) ?? 0), 0),
  };
}

export function villaSummary(input: {
  entities: Record<string, HassEntity>;
  /** The owner's placements (config.entityMap): what kind each device is (see header). */
  entityMap: Record<string, EntityMapping>;
  /** The villa's own devices' parts (VillaDevices.hasPart) — scopes locks, lights and AC (see header). */
  devices: Allowed;
  resolvedRooms: Record<string, string>;
}): VillaSummary {
  const { devices } = input;
  const placed = placedKinds(input.entities, input.entityMap);
  return {
    locks: lockFacts(placed, devices),
    lights: lightFacts(placed, devices),
    climate: climateFacts(placed, devices),
    power: powerFacts(placed),
  };
}
