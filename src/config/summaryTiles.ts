// src/config/summaryTiles.ts
// The bottom bar's tiles — which ones a profile gets, what each says, its
// tone, what a tap opens — as a plain module the Node oracles can call
// (2.496.232). It lived inside SummaryBar.tsx, where four oracles could only
// match its source text; the bar now only draws what this returns.

import type { ComponentType } from "react";
import { Snowflake, Zap, CloudSun, Video } from "lucide-react";
import { isOffline } from "@/utils/deviceHealth";
import { locksGroup, lightsGroup } from "./summaryGroups";
import { LOCK_FACT_WORDS, villaSummary, placedKinds, powerFacts } from "./villaSummary";
import { fmtTemp } from "@/utils/panelRules";
import { formatUnitValue, formatSensorParts } from "@/utils/entityValue";
import type { WeatherStation } from "./weatherStation";
import { onOffSummary } from "@/utils/entityState";
import type { HassEntity } from "@/types/ha.types";
import type { Category, EntityMapping } from "@/types/scene.types";
import { CATEGORY_ORDER } from "./EntityCategories";
import type { DeviceAccess } from "@/auth/deviceAccess";

type IconType = ComponentType<{ size?: number | string }>;

export type TileKind = "locks" | "weather" | "lights" | "climate" | "energy" | "cameras";

/** One rendered tile. Clicking it opens a SummaryGroupPanel listing (and
 *  controlling) the `entityIds` it represents. `value`/`tone` are the at-a-
 *  glance summary; `title`/`icon` head the modal; `canControl` gates the
 *  modal's inline controls for the active profile. */
export interface SummaryTile {
  id: string;
  /** What a tap opens: the Weather window, the Energy window, or (every
   *  other kind) the group list of `entityIds`. Was three string compares
   *  on hidden ids ("__weather", "__energy") in the bar. */
  kind: TileKind;
  icon: IconType;
  label: string;
  value: string;
  tone: "on" | "off" | "warn" | "neutral";
  category: Category;
  entityIds: string[];
  title: string;
  canControl: boolean;
}

/** The device a tap on this tile opens at once: its only one. Null: the tile opens its list, its menu (cameras) or its
 *  own window (weather, energy). ⚠️ A LIST OF ONE WAS A TAP FOR NOTHING (owner, 2026-12-23: "do this when there is only 1
 *  devices, but keep the dropdown list as soon as there is more than 1 device"). Opening a device never switches it. */
export function loneDevice(t: Pick<SummaryTile, "kind" | "entityIds">): string | null {
  return t.kind !== "weather" && t.kind !== "energy" && t.entityIds.length === 1 ? t.entityIds[0] : null;
}

/** Build the ordered tile list from the live entity snapshot. Pure (no side
 *  effects) so it's cheap to recompute on every state push via useMemo. */
export function deriveTiles(
  entities: Record<string, HassEntity>,
  entityMap: Record<string, EntityMapping>,
  resolvedRooms: Record<string, string>,
  /** What the signed-in profile may do with each device (auth/deviceAccess): a tile counts only what it lists (`has`)
   *  and offers its switches only where it may switch them (`controls`).
   *  ⚠️ IT ASKED THE FAMILY ALONE (architecture review round 3, 2026-12-06): `can(category)`, so a guest's tile could
   *  count a device whose window refused the guest, the mistake ae42cc3ab fixed for the Cameras tile. */
  access: Pick<DeviceAccess, "has" | "controls">,
  /** HA's device registry (entity_id → device_id) — how the weather station's
   *  sensors are grouped into one station. */
  /** The villa's weather station, found ONCE by the caller (it is O(entities
   *  × devices) and used to be searched twice per render). */
  station: WeatherStation | null,
  /** The villa's own devices. ⚠️ THREADED THROUGH RATHER THAN RECOMPUTED: the
   *  tile counts and the list a tap opens must come from one set, or the tile
   *  says "3 On" and the panel shows four rows. Only `.has` is called. */
  allowed?: { has(entityId: string): boolean },
  /** Home Assistant's temperature unit ("°C", "°F"), when known. */
  tempUnit?: string,
  /** The villa's cameras this profile may watch, in the camera window's order (panelRules.cameraOrder). */
  cameras?: string[],
): SummaryTile[] {
  const tiles: SummaryTile[] = [];
  // The FACTS are villaSummary's — shared with the readiness report, so the
  // tile and the report can no longer disagree about the same door. This
  // function only chooses the words, the tone and what a tap opens.
  const facts = villaSummary({
    entities, entityMap, devices: { has: (id) => (allowed?.has(id) ?? true) && access.has(id) }, resolvedRooms,
  });
  // the tile's switches: offered when the profile may switch every device it lists
  const can = (ids: readonly string[]) => ids.length > 0 && ids.every(access.controls);

  // ── Door locks ───────────────────────────────────────────────────────
  // What the owner placed as a lock (villaSummary's header), never a switch that merely LOOKS like a door relay by
  // name (tried once, matched every "outdoor" light switch via an unanchored "door" substring — reverted). Shared
  // with the Facility Readiness tab's "View doors" shortcut (see summaryGroups.ts) so both open the identical group.
  const locksG = locksGroup(facts.locks, entities, entityMap);
  if (locksG && facts.locks) {
    const f = facts.locks;
    const allLocked = f.locked.length === f.ids.length;
    const single = f.ids.length === 1;
    // The one number that matters first — how many are open — then each fact the lock itself said, one word per fact
    // (villaSummary.LOCK_FACT_WORDS, the readiness check's too): "1 Jammed", "1 Moving", "1 Unavailable", "1 Unknown".
    // ⚠️ "N UNKNOWN" STOOD FOR FOUR FACTS (architecture review, 2026-10-19): a jammed lock, one locking, one lost and
    // one with no value all read "Unknown" here while the alarm beside it said "Jammed".
    const worst = (["unlocked", "jammed", "moving", "lost", "unknown"] as const).find((k) => f[k].length > 0);
    const word = (k: NonNullable<typeof worst>) => (k === "unlocked" ? "Unlocked" : LOCK_FACT_WORDS[k]);
    tiles.push({
      id: "__locks", kind: "locks",
      icon: locksG.icon,
      // Short + generic on purpose, even for a single lock: the tile's real
      // constraint is horizontal space in the bar, and "Outdoor Entrance
      // Lock" (the lock's own HA friendly_name) was one of the widest tiles
      // in it. "Door Lock" also reads sensibly once a second lock exists (the
      // tile already becomes the even-more-generic "Locks" at that point —
      // see the `single` branch below). The MODAL this tile opens still uses
      // the real per-device name (title, further down) — it has the room.
      label: single ? "Door Lock" : "Locks",
      // Reads as a STATE, not as a score. "2/2 locked" makes you do the
      // arithmetic before you know whether anything is wrong, and the one
      // number that matters — how many are open — is the one it never prints.
      // "Locked" needs no reading at all, and "1 Unlocked" names the problem
      // and its size in fewer characters than the fraction used — which is the
      // point: the bar's real constraint is horizontal space, so the all-good
      // case says the same word the single-lock tile says and no more.
      // Same shape as the single-lock branch above and the light tile's "2 On".
      // The single lock's word is lockFacts' too — which list it is in — never
      // a second reading of its raw state beside the facts the tile already has.
      // Not all locked, yet none actually UNLOCKED: every remainder is jammed,
      // moving, lost or without a value. Counting those as unlocked would be a
      // plain lie about a door, on the tile whose whole job is to be trusted at
      // a glance — so they are reported as what they are.
      value: allLocked || !worst ? "Locked" : single ? word(worst) : `${f[worst].length} ${word(worst)}`,
      tone: allLocked ? "neutral" : "warn",
      category: "access_control",
      entityIds: locksG.entityIds,
      title: locksG.title,
      canControl: can(f.ids),
    });
  }

  // ── Weather (the villa's own station) ────────────────────────────────
  // Replaced the Pool tile, which counted pool switches the map already
  // shows. What the station IS is config/weatherStation.ts's — found by what
  // only a weather station reports, never by a name — and the tile opens the
  // Weather modal rather than a group list. Read-only: nothing to control.
  if (station?.roles.temperature) {
    const t = entities[station.roles.temperature];
    const p = t ? formatSensorParts(t) : { value: "", unit: "" };
    tiles.push({
      id: "__weather", kind: "weather", icon: CloudSun, label: "Weather",
      value: p.value ? `${p.value}${p.unit}` : "—",
      tone: "neutral", category: "comfort",
      entityIds: station.entityIds, title: "Weather", canControl: false,
    });
  }

  // ── All lights ───────────────────────────────────────────────────────
  // Shared with the Facility Readiness tab's "View lights" shortcut (see
  // summaryGroups.ts) so both open the identical full list of lights, not
  // just the ones a readiness check happens to flag as still lit.
  const lightsG = lightsGroup(facts.lights);
  if (lightsG && facts.lights) {
    // none on, yet some nobody can read: never "All Off" (architecture review, 2027-01-01), the doors' words and tone
    const n = facts.lights.on.length, f = facts.lights;
    const unread = n > 0 ? undefined : (["lost", "unknown"] as const).find((k) => f[k].length > 0);
    tiles.push({
      id: "__lights", kind: "lights", icon: lightsG.icon, label: "Lights",
      value: !unread ? onOffSummary(n, f.ids.length) : f.ids.length === 1 ? LOCK_FACT_WORDS[unread] : `${f[unread].length} ${LOCK_FACT_WORDS[unread]}`,
      tone: n > 0 ? "on" : unread ? "warn" : "off", category: "light",
      entityIds: lightsG.entityIds, title: lightsG.title, canControl: can(facts.lights.ids),
    });
  }

  // ── Climate ("AC") ───────────────────────────────────────────────────
  // ⚠️ SCOPED TO THE VILLA'S DEVICES since 2.496.63, as the readiness report
  // already was — a dismissed or foreign AC unit is not this villa's. The
  // temperature is the mean CURRENT reading of running units, never a
  // setpoint (see villaSummary.climateFacts for why).
  if (facts.climate) {
    const f = facts.climate;
    const active = f.active;
    const avg = f.avgCurrentTemp;
    tiles.push({
      id: "__climate", kind: "climate", icon: Snowflake, label: "AC",
      // Average CURRENT temperature is the more useful glance value while
      // anything is running and actually reporting one; otherwise defer to
      // the shared phrasing so "All Off" here matches "All Off" on the Lights
      // tile beside it (and "3 On" with no reading reads the same way too).
      // In Home Assistant's own unit (its unit_system) — the readings are in
      // it; this said "°C" on every install, a °F one included.
      value: active.length && avg !== null
        ? fmtTemp(avg, tempUnit)
        : onOffSummary(active.length, f.ids.length),
      tone: active.length ? "on" : "off", category: "comfort",
      entityIds: f.ids, title: "Climate", canControl: can(f.ids),
    });
  }

  // ── Energy → total instantaneous power across power sensors (read-only) ─
  // ⚠️ BY CLASS, NOT BY A REGEX OVER THE UNIT. The old predicate was
  // `/(^|_)w$|watt/i` — an entity-id-shaped pattern applied to a unit string,
  // so it matched "W" and could not match "kW" — OR'd with a device_class test
  // that DID admit kilowatts. `SensorClasses` has mapped "kw" → "power" all
  // along, three files away; this now asks it.
  // Every power sensor, not only the villa's devices — a plug's or a pump's
  // power sensor is a FOLDED member, not a device (see villaSummary's header).
  // Only the power sensors the profile lists — the tile opens the Energy window, and the guest profile excludes
  // energy (2.496.210); one it may not see is neither counted nor summed.
  const power = facts.power && powerFacts(placedKinds(entities, entityMap), access);
  if (power) {
    const totalW = power.totalW;
    tiles.push({
      id: "__energy", kind: "energy", icon: Zap, label: "Energy",
      // ⚠️ ASKED, NOT RESTATED. This was a third copy of the ≥1000 → kW rule,
      // alongside the badge's and (by omission) the panel's. `formatUnitValue`
      // also drops a trailing zero, so 3000 W now reads "3 kW" rather than
      // "3.0 kW" — the same spelling the badge has always used.
      value: formatUnitValue(totalW, "W"),
      // Informational: the app has no basis for calling any wattage high in a villa it has never seen (a hardcoded
      // `totalW > 3000` once made the tile permanently red on one install and never lit on another).
      tone: "neutral",
      category: "energy",
      entityIds: power.ids, title: "Energy", canControl: false,
    });
  }

  // ── Cameras ──────────────────────────────────────────────────────────
  // ⚠️ A WAY TO THE CAMERAS (owner, 2026-12-06): they were reached only from a map badge, Search or a hold. Only for a
  // villa that has cameras; a tap lists them, the one picked opens in the camera window (SummaryBar.CameraMenu).
  if (cameras?.length) {
    // ⚠️ A HIDDEN PLACED CAMERA IS IN NO LIST (owner, 2026-12-07): the camera window's list (camerasToWatch) leaves it
    // out; one not among the entities this bar counts is never counted lost
    const lost = cameras.filter((id) => id in entities && isOffline(entities[id])).length;
    tiles.push({
      id: "__cameras", kind: "cameras", icon: Video, label: "Cameras",
      value: !lost ? "Online" : cameras.length === 1 ? LOCK_FACT_WORDS.lost : `${lost} ${LOCK_FACT_WORDS.lost}`,
      tone: lost ? "warn" : "neutral", category: "access_control",
      entityIds: cameras, title: "Cameras", canControl: false,
    });
  }

  // ⚠️ IN THE TOP BAR'S FAMILY ORDER (owner, 2026-11-14): comfort, light, network, energy, access control, others —
  // the same CATEGORY_ORDER, so a new tile lands in its family's place; within a family, in the order built above
  // (Weather before AC). A family not in the order goes last. Scenes stay after them all (SummaryBar).
  const rank = (c: Category) => { const i = CATEGORY_ORDER.indexOf(c); return i < 0 ? CATEGORY_ORDER.length : i; };
  return tiles.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t.category) - rank(b.t.category) || a.i - b.i).map((x) => x.t);
}
