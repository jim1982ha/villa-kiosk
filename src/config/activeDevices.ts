// src/config/activeDevices.ts
// "Turn them all on or off" — ONE bulk switch for the device lists' "Turn all off/on" (2.496.229), and its words.
//
// ⚠️ "IS IT ON" IS NOT ANSWERED HERE (architecture review, 2026-12-07): the badge, its dot, Only on and the counts ask
// deviceActivity.isOnNow, the app's one answer. This module counted "active" by devicePower once (the Cockpit's tiles
// counted anything not "off": a LOCKED lock, a CLOSED blind, a sensor reading "24"); only the switch is left. It sends
// each device its own domain's service, never the first row's to every row (a light command to a switch).

import { domainOf } from "@/utils/entityDomain";
import { flipService, hasRowSwitch, unlockedMeans } from "@/utils/domainRules";
import { countOf } from "@/utils/countOf";


/** One service call of a bulk switch. */
interface BulkCall { domain: string; service: "turn_on" | "turn_off" | "lock" | "unlock"; entityIds: string[] }

/**
 * Switch a mixed list all on or all off: ONE call PER DOMAIN, each with its
 * own ids — `light.turn_off` for the lights, `switch.turn_off` for the
 * switches; a lock is "on" while unlocked, so turning on UNLOCKS and off LOCKS. Only devices whose list row carries a
 * switch are included (domainRules.hasRowSwitch), each sent its own domain's service (domainRules.flipService).
 */
export function bulkSwitchPlan(entityIds: readonly string[], turnOn: boolean): BulkCall[] {
  const byDomain = new Map<string, string[]>();
  for (const id of entityIds) {
    const d = domainOf(id);
    if (!hasRowSwitch(id)) continue;
    byDomain.set(d, [...(byDomain.get(d) ?? []), id]);
  }
  return [...byDomain].map(([domain, ids]) => ({
    domain,
    service: flipService(domain, turnOn, true).service as BulkCall["service"],
    entityIds: ids,
  }));
}

/** What a bulk switch is about to do, in words (owner, 2026-10-20: the button said "Turn all off" over a list of
 *  temperatures and curtains it never touches): the devices it switches, counted by kind — "Turn off 1 fan",
 *  "Turn on 4 lights and 2 fans", "Lock 1 lock", "Turn off 2 lights and lock 1 lock". `ids`: exactly the ones it
 *  will switch, in a domain this names. */
const KIND: Readonly<Record<string, [string, string]>> = {
  light: ["light", "lights"], fan: ["fan", "fans"], switch: ["switch", "switches"], input_boolean: ["switch", "switches"],
  lock: ["lock", "locks"],
};
export function bulkWords(ids: readonly string[], turnOn: boolean): string {
  const counts = new Map<string, number>();
  for (const id of ids) {
    const kind = KIND[domainOf(id)];
    if (!kind) continue;
    counts.set(kind[0], (counts.get(kind[0]) ?? 0) + 1);
  }
  const said = (one: string) => {
    const n = counts.get(one)!;
    const many = Object.values(KIND).find(([o]) => o === one)![1];
    return countOf(n, one, many);
  };
  const switched = [...counts.keys()].filter((k) => k !== "lock").map(said);
  const phrases = [
    ...(switched.length ? [`turn ${turnOn ? "on" : "off"} ${listed(switched)}`] : []),
    ...(counts.has("lock") ? [`${turnOn ? "unlock" : "lock"} ${said("lock")}`] : []),
  ];
  const text = phrases.length ? phrases.join(" and ") : `turn ${turnOn ? "on" : "off"} nothing`;
  return text[0].toUpperCase() + text.slice(1);
}

/** "a", "a and b", "a, b and c". */
const listed = (parts: readonly string[]): string =>
  (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0] ?? "");

/** What its question adds (utils/question `message`): which devices, by name, the first three then how many more. The
 *  locks it unlocks are all named, in the sentence that says what it means, never folded into "2 more". `ids` and
 *  `turnOn` as bulkWords; `nameOf` the name on screen; `isLock` what the device is placed as. */
export function bulkMessage(ids: readonly string[], turnOn: boolean, nameOf: (entityId: string) => string,
  isLock: (entityId: string) => boolean): string {
  const unlocked = turnOn ? ids.filter(isLock).map(nameOf) : [];
  const names = ids.filter((id) => !turnOn || !isLock(id)).map(nameOf);
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return [...(shown.length ? [`${listed(shown)}.`] : []), ...(unlocked.length ? [unlockedMeans(unlocked)] : [])].join(" ");
}
