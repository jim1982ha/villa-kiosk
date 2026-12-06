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
// ⚠️ SCOPE IS A PER-DOMAIN RULE, AND "THE VILLA'S DEVICES" IS NOT ALWAYS IT.
// Locks, lights and AC count only the villa's own devices (villaDevices): a
// helper, a neighbouring integration or a dismissed entity is not one of this
// villa's doors. They count each PART of those devices (VillaDevices.hasPart),
// not the entity a device stands under: three lamps on one wall switch are one
// device, and only the first was counted (owner, 2026-11-25). POWER SENSORS count every entity, on
// purpose — the villa device set is FOLDED (a multi-entity device appears once,
// under its primary), so a plug's or a pump's power sensor is usually a member,
// not a device, and scoping by it would silently drop real draw from the
// Energy total.

import type { HassEntity } from "@/types/ha.types";
// POWER, by name: "N on" counts a device switched on (deviceActivity owns both
// meanings of "on"; a lights/AC tile counts this one).
import { isOnNow, onSource } from "@/utils/deviceActivity";
import { lockBolt, type LockBolt } from "@/utils/stateColors";
import { contactOf, isOffline } from "@/utils/deviceHealth";
import { effectiveSensorClass, toBaseUnit } from "./SensorClasses";
import { domainOf, isDomain } from "@/utils/entityDomain";

/** Only `.has` is called — villaDevices(...) satisfies it, and so does a Set. */
type Allowed = { has(entityId: string): boolean };

/** Every lock, in exactly ONE of the five lists after `ids` — the bolt as stateColors.lockBolt reads it, and lost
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
  /** Contact lost (unavailable): the devices-online list's — never counted as a door fact as well. */
  lost: string[];
  /** The device answers but the lock gives no value ("unknown") — never counted as unlocked, because that is a claim
   *  about a door. */
  unknown: string[];
}

/** The tile's and the checks' word for each lock fact that is not a rest state — one word per fact, everywhere. */
export const LOCK_FACT_WORDS: Record<"jammed" | "moving" | "lost" | "unknown", string> = {
  jammed: "Jammed", moving: "Moving", lost: "Unavailable", unknown: "Unknown",
};
export interface OnOffFacts { ids: string[]; on: string[] }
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

/** Every entity, by domain — ONE pass over the store. The four fact
 *  functions each scanned every entity for their own domain (2.496.197). */
type DomainIndex = ReadonlyMap<string, readonly HassEntity[]>;
export function domainIndex(entities: Record<string, HassEntity>): DomainIndex {
  const out = new Map<string, HassEntity[]>();
  for (const e of Object.values(entities)) {
    const d = domainOf(e.entity_id);
    const list = out.get(d);
    if (list) list.push(e); else out.set(d, [e]);
  }
  return out;
}
const ofDomain = (entities: Record<string, HassEntity>, d: string, allowed?: Allowed, index?: DomainIndex) => {
  const all = index ? (index.get(d) ?? []) : Object.values(entities).filter((e) => isDomain(e.entity_id, d));
  return allowed ? all.filter((e) => allowed.has(e.entity_id)) : [...all];
};
const idsOf = (es: readonly HassEntity[]) => es.map((e) => e.entity_id);
/** On now, by the one answer the badges, Only on and the map read (deviceActivity.isOnNow). */
const onNow = (e: HassEntity) => isOnNow(e.entity_id, onSource(() => e));

export function lockFacts(entities: Record<string, HassEntity>, allowed?: Allowed, index?: DomainIndex): LockFacts | null {
  const locks = ofDomain(entities, "lock", allowed, index);
  if (!locks.length) return null;
  // the one reading of a lock (stateColors.lockBolt): an "open" lock is unlocked too; jammed, moving, unknown are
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

export function lightFacts(entities: Record<string, HassEntity>, allowed?: Allowed, index?: DomainIndex): OnOffFacts | null {
  const lights = ofDomain(entities, "light", allowed, index);
  return lights.length ? { ids: idsOf(lights), on: idsOf(lights.filter(onNow)) } : null;
}

export function climateFacts(entities: Record<string, HassEntity>, allowed?: Allowed, index?: DomainIndex): ClimateFacts | null {
  const units = ofDomain(entities, "climate", allowed, index);
  if (!units.length) return null;
  const active = units.filter(onNow);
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

export function powerFacts(entities: Record<string, HassEntity>, index?: DomainIndex): PowerFacts | null {
  // By CLASS, not a regex over the unit — "kW" is power too (SensorClasses).
  const sensors = ofDomain(entities, "sensor", undefined, index).filter(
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
  /** The villa's own devices' parts (VillaDevices.hasPart) — scopes locks, lights and AC (see header). */
  devices: Allowed;
  resolvedRooms: Record<string, string>;
}): VillaSummary {
  const { entities, devices } = input;
  const index = domainIndex(entities);
  return {
    locks: lockFacts(entities, devices, index),
    lights: lightFacts(entities, devices, index),
    climate: climateFacts(entities, devices, index),
    power: powerFacts(entities, index),
  };
}
