// src/utils/domainRules.ts
// WHAT A DOMAIN IS: every answer VESTA UI gives about a device from the part of its id before the dot (a "siren" of
// "siren.gate"): how its switch is read, what throws it, whether a person is asked first, whether a tap acts at once,
// whether a device list gives its row a switch (and "Turn all" sends to it), whether it counts in "N on", and which
// capability a profile needs to see it at all.
//
// ⚠️ FOURTEEN SMALL LISTS ANSWERED THIS (architecture review, 2026-12-04). A siren placed on the map took six files
// and two releases (2.496.918, 2.496.921), and the lists disagreed: a siren passed the quick-tap list by its drawn type
// but missed the row-switch list by its domain; its card offered "Confirm before toggling", which a siren ignores (it
// always asks); and "Turn all" had its own flip rule, `turn_on` for anything but a lock, a cover's wrong service had
// one ever reached it. A new domain is one row here.
//
// Outside, on purpose: how a device is DRAWN (its panel, icon, badge look) follows its EntityType, a different key
// (EntityMap.inferTypeFromEntityId: a siren is drawn as a switch); the rich services of one panel (brightness, hvac)
// are that panel's (HAServiceCalls); and what the add-on lets through is its own table (ha-commands.json), held to
// this one by tests/oracles/device_power.mjs and ha_commands.mjs.
//
// Pure: tests/oracles/domain_rules.mjs.

import type { HassEntity } from "@/types/ha.types";
import type { Capability } from "@/auth/permissions";
import { isUnavailable } from "@/utils/deviceHealth";
import { switchPosition, type SwitchPosition } from "@/utils/entityState";
import { domainOf } from "./entityDomain";
import type { Question } from "./question";

interface DomainRule {
  /** Which way its switch sits. Default: entityState.switchPosition (off states off, anything else on). */
  position?: (e: HassEntity | undefined) => SwitchPosition;
  /** The services that throw it on and off, or "toggle" for a domain with its own toggle. Default: the villa's
   *  system's generic toggle (homeassistant.toggle). */
  flip?: { on: string; off: string } | "toggle";
  /** For the service about to be sent: a question asked whatever the device's own setting says, null to never ask
   *  (whatever it says), or undefined to leave it to the setting ("Confirm before toggling"). */
  alwaysAsks?: (service: string, name: string) => Question | null | undefined;
  /** A tap on its badge throws its switch at once (a long press opens its window). */
  quickTap?: boolean;
  /** A device list's row carries its switch, and a heading's "Turn all on/off" sends to it. */
  rowSwitch?: boolean;
  /** Counted in "N on": a person switched it and may have left it so. Never a sensor (owner, 2.496.238). */
  counted?: boolean;
  /** Its card in Settings offers "Confirm before toggling" (a tap would otherwise act at once, or its window's
   *  switch would). Not where a question is always asked. */
  askSetting?: boolean;
  /** A profile without it neither sees nor touches the device (the add-on sends that profile none of its state). */
  needs?: Capability;
}

/** A media player is powered in any of these (a paused or idle TV is ON). */
const MEDIA_POWERED = new Set(["on", "idle", "playing", "paused", "buffering"]);

/** What unlocking means, said before it is done; `names` when the question does not name them. */
export const unlockedMeans = (names: readonly string[] = []): string => (names.length < 2
  ? `${names[0] ?? "The door"} can be opened by any person until it is locked again.`
  : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} can be opened by any person until they are locked again.`);

const ON_OFF = { quickTap: true, rowSwitch: true, counted: true, askSetting: true, flip: "toggle" } as const;

const RULES: Readonly<Record<string, DomainRule>> = {
  light: ON_OFF,
  switch: ON_OFF,
  fan: ON_OFF,
  input_boolean: ON_OFF,
  media_player: {
    position: (e) => (isUnavailable(e) || !e ? "unknown" : MEDIA_POWERED.has(e.state) ? "on" : "off"),
    flip: "toggle", counted: true, askSetting: true,
  },
  lock: {
    // unlocked is "on", the state a person acts on (entityState.switchPosition reads the bolt)
    flip: { on: "unlock", off: "lock" }, rowSwitch: true, counted: true,
    // Unlocking always asks: it opens a door, and nothing on screen shows whether anyone is standing there. The
    // question says what; the answer is "Confirm" (owner, 2026-11-15).
    alwaysAsks: (service, name) => (service === "unlock" || service === "open" ? { question: `Unlock ${name}?`, message: unlockedMeans(), confirmLabel: "Confirm" } : undefined),
  },
  cover: {
    // Open (or partly open) is "on", the state a person acts on; a cover in motion is unknown, like a lock.
    position: (e) => (isUnavailable(e) || !e ? "unknown"
      : e.state === "opening" || e.state === "closing" ? "unknown"
      : e.state === "closed" ? "off" : "on"),
    flip: { on: "open_cover", off: "close_cover" }, counted: true,
  },
  siren: {
    // ⚠️ A SIREN THAT HAS NEVER SAID WHETHER IT SOUNDS IS NOT SOUNDING (owner, 2026-12-04: a tap on one did nothing).
    // Many report nothing until first sounded, so the villa's system holds "unknown": read as a missing position it
    // left no service to send. Only lost contact ("unavailable", no entity) leaves no switch.
    position: (e) => (!e || e.state === "unavailable" ? "unknown" : e.state === "on" ? "on" : "off"),
    flip: { on: "turn_on", off: "turn_off" }, counted: true,
    // ⚠️ A SIREN NEEDS A PERSON'S OWN PRESS MADE FOR THAT SOUNDING (CLAUDE.md): sounding one always asks, whatever
    // the device's setting says; stopping it never does (as the camera's own siren button).
    alwaysAsks: (service, name) => (service === "turn_on" ? { question: `Activate ${name}?`, message: "The siren sounds at its location.", confirmLabel: "Activate Siren" } : null),
    // the owner's, as a camera's own siren (ha-commands.json cameraControls)
    needs: "controlCameras",
  },
  climate: { counted: true },
  // A device's automation (EntityMapping.automationId, owner 2026-12-11): enabled is "on", switched by its own services
  // from its device's window. The owner's only (ha-commands.json `automations`): the add-on neither relays an
  // automation's state to another profile nor lets one switch it.
  automation: { flip: { on: "turn_on", off: "turn_off" }, needs: "editConfig" },
};

const NONE: DomainRule = {};
const ruleOf = (entityId: string): DomainRule => RULES[domainOf(entityId)] ?? NONE;

/** Which way the switch of `entityId` sits. "unknown": not observed (out of contact, a lock or cover in motion). */
export function powerPosition(e: HassEntity | undefined, entityId: string): SwitchPosition {
  const rule = ruleOf(entityId);
  return rule.position ? rule.position(e) : switchPosition(e, domainOf(entityId));
}

/** The one service that throws the switch of `entityId` toward `on`. `exact`: a turn_on/turn_off where the domain
 *  has its own toggle (a bulk switch, a question's wording), rather than "toggle". */
export function flipService(entityId: string, on: boolean, exact = false): { domain: string; service: string } {
  const domain = domainOf(entityId);
  const flip = ruleOf(entityId).flip;
  if (flip === "toggle") return { domain, service: exact ? (on ? "turn_on" : "turn_off") : "toggle" };
  if (flip) return { domain, service: on ? flip.on : flip.off };
  return exact ? { domain, service: on ? "turn_on" : "turn_off" } : { domain: "homeassistant", service: "toggle" };
}

/** The question asked before sending `action` whatever the device's own setting says; null: never asked, whatever
 *  it says; undefined: the setting decides. */
export function alwaysAsks(action: { domain: string; service: string }, name: string): Question | null | undefined {
  return RULES[action.domain]?.alwaysAsks?.(action.service, name);
}

/** A tap on this device's badge throws its switch (unless it must ask first). */
export const tapsAtOnce = (entityId: string): boolean => !!ruleOf(entityId).quickTap;
/** A device list's row carries this device's switch, and "Turn all on/off" sends to it. */
export const hasRowSwitch = (entityId: string): boolean => !!ruleOf(entityId).rowSwitch;
/** This device counts in "N on". */
export const countsAsOn = (entityId: string): boolean => !!ruleOf(entityId).counted;
/** Its Settings card offers "Confirm before toggling". */
export const offersAskSetting = (entityId: string): boolean => !!ruleOf(entityId).askSetting;
/** The capability a profile needs to see or touch this device at all, or null. */
export const capabilityNeeded = (entityId: string): Capability | null => ruleOf(entityId).needs ?? null;

/** Every domain that needs a capability, with it: a profile lacking it is denied the domain (filterConfigForRole). */
export const GUARDED_DOMAINS: ReadonlyArray<readonly [string, Capability]> =
  Object.entries(RULES).flatMap(([d, r]) => (r.needs ? [[d, r.needs] as const] : []));

/** Every domain a switch's service may be sent to: held to what the add-on lets through (ha-commands.json) by
 *  tests/oracles/device_power.mjs. */
export const POWER_DOMAINS: readonly string[] = [
  ...Object.entries(RULES).filter(([, r]) => r.flip).map(([d]) => d), "homeassistant",
];

/** Every domain a tap or a row switch sends to by a variable: held to ha-commands.json by ha_commands.mjs. */
export const SWITCHED_DOMAINS: readonly string[] =
  Object.entries(RULES).filter(([, r]) => r.quickTap || r.rowSwitch).map(([d]) => d);
