// src/config/reading.ts
// WHAT A SENSOR'S READING IS, IN EVERY WINDOW — one answer (2.496.305). Pure:
// tests/oracles/reading.mjs drives it by value.
//
// The sensor window, the grouped device window and "Also on this device" each
// used to assemble a reading from the same pieces — readingKind, readingLevel,
// binaryLook, the formatter, isUnavailable — and each assembled it differently:
//   · a grouped detector in alarm lost the capitals and the warning icon;
//   · the rows coloured binary sensors only.
// Six releases in one day (2.496.279–297) each re-fixed one of those windows.
// Now every window asks here and only lays the answer out.
//
// ⚠️ AND THE LISTS ASK HERE TOO (architecture review 2026-10-16, step 1). The
// device lists and the Cockpit's alarm line each reached past
// this module into entityValue and BinarySensorClasses for their words, so a
// change of wording made here reached the windows alone. They ask rowText,
// alarmText and stateWords now — the same words they printed before
// (tests/oracles/reading_surfaces.mjs compares them with the old helpers).
//
// ⚠️ AND THE PANEL PILLS AND THE HISTORY BAR (step 2). The lock and cover
// windows took their pill's words and tone from stateColors and panelRules,
// the history bar its default words and its offline colour from entityValue
// and stateColors. They ask lockPill, coverPill and
// chartColours now — same words, same tones (same oracle).

import type { HassEntity } from "@/types/ha.types";
import { readingKind, readingLevel, type AlertLevel, type ReadingKind } from "./sensorReading";
import { binaryLook } from "./binaryLook";
import { stateLabelFor } from "./BinarySensorClasses";
import { deviceRowText, formatSensorParts } from "@/utils/entityValue";
import { domainOf } from "@/utils/entityDomain";
import { isNoHistory, NO_RECORD, NO_RECORD_WORDS, NOT_KEPT, NOT_KEPT_COLOR, NOT_KEPT_WORDS, paintState, powerStatus, statusKeyFor, lockState, STATUS_COLOR, STATUS_PILL_CLASS, type StatusKey, type StatusRule } from "@/utils/stateColors";
import { contactOf, isUnavailable, NOT_IN_HA } from "@/utils/deviceHealth";

/** The stretch older than the villa's system keeps, as a history bar reads it (historySource.keptFrom). */
export { NOT_KEPT, NOT_KEPT_WORDS, NO_RECORD, NO_RECORD_WORDS };
import { coverState, coverStateLabel } from "@/utils/panelRules";

/** The colour a measurement's number (and its chart) takes at each level. */
const LEVEL_COLOR: Record<AlertLevel, string> = {
  normal: STATUS_COLOR.usual,
  danger: STATUS_COLOR.warn,
};

export interface Reading {
  kind: ReadingKind;
  /** No value can be shown (deviceHealth.isUnavailable: lost contact OR "unknown"). */
  unavailable: boolean;
  /** Where the entity stands with its device (deviceHealth.contactOf): "lost" — the device is offline, the window
   *  says so; "no-value" — the device reports but this entity has nothing to say ("unknown": a wind chill on a warm
   *  day); "ok". ⚠️ UNKNOWN IS NOT LOST CONTACT (owner, 2026-10-18; architecture review 2026-10-19): the window
   *  shouted UNAVAILABLE and "Contact with this device is lost" for a sensor whose device was answering. */
  contact: "lost" | "no-value" | "ok";
  /** How alarming: a binary sensor in its problem state. */
  level: AlertLevel;
  /** What to print: the number, the words — in CAPITALS when it is an alarm
   *  or offline, as a pill shouts them. */
  value: string;
  /** The number's unit, already scaled with it ("kW"); "" otherwise. */
  unit: string;
  /** The meaning of its pill (binary, or offline), its device's rule already applied (stateColors.statusRule), or null for a number
   *  or words printed in `color`. */
  status: StatusKey | null;
  /** Drawn as a `.status-pill` of this tone: `status` painted (STATUS_PILL_CLASS), null with it. */
  pill: string | null;
  /** An alarm: the warning icon goes with it. */
  alarm: boolean;
  /** The colour of the printed number or words (and a measurement's chart). */
  color: string;
  /** A measurement's chart line: its level's colour (offline included —
   *  the chart's shaded outage says that). */
  seriesColor: string;
  /** Each state's colour in its history bar — binary sensors only. */
  stateColor: ((state: string) => string) | null;
}

/**
 * The reading of `id`. `mappingType` is how the villa maps it ("binary_sensor"
 * for an on/off sensor).
 *
 * Offline always wins: an unavailable sensor never shows its class's "Clear"
 * or "No leak", which would claim a reading that was never taken. An entity
 * with NO VALUE ("unknown") shows UNKNOWN in the quiet pill — not an alarm,
 * not lost contact: its device is answering (deviceHealth.contactOf).
 *
 * `rule`: its device's rule (DeviceLook.statusRule, the window's PanelActions.badge.statusRule): a critical device's
 * lost contact and "needs a look" are red, in its pill and its colour; a hidden one's never red or amber.
 */
export function readingOf(
  id: string,
  entity: HassEntity | undefined,
  mappingType: string,
  rule: StatusRule,
): Reading {
  const kind = readingKind(entity, mappingType);
  const unavailable = isUnavailable(entity);
  const contact = contactOf(entity?.state);
  const lost = contact === "lost";
  // ⚠️ MISSING IS NOT "UNAVAILABLE" (architecture review 2026-10-31 round 12 #1): an entity the villa's system does not
  // have at all is lost contact too (no controls, no claim), but said in the word every surface uses for it
  const lostWord = entity === undefined ? NOT_IN_HA : "Unavailable";
  const noValue = contact === "no-value";
  const deviceClass = entity?.attributes.device_class as string | undefined;
  if (kind === "binary") {
    const look = binaryLook(id, deviceClass);
    const level = readingLevel(entity, kind, look.problem);
    const state = entity?.state === "on" ? "on" : "off";
    const alarm = !unavailable && level === "danger";
    const words = look.word(state);
    // no value is the empty track's tone (stateColors noValue): nothing to say, nothing wrong
    const status = rule(lost ? "unavailable" : noValue ? "noValue" : alarm ? "warn" : look.status(state));
    return {
      kind, unavailable, contact, level, status,
      // ⚠️ SAID ONCE, SHOUTED BY ITS PILL (owner, 2026-11-13: one style in every window): an alarm's and a lost
      // device's pill is in capitals by its tone (03-panels .status-pill.danger/.unavailable), never by its words
      value: lost ? lostWord : noValue ? "Unknown" : words,
      unit: "",
      pill: STATUS_PILL_CLASS[status],
      alarm: lost || alarm,
      color: lost ? STATUS_COLOR[status] : "var(--text-primary)",
      seriesColor: LEVEL_COLOR[level],
      // its history's states by its class's colours, its lost contact by its device's rule as its pill (a critical
      // device's silence amber in its band too: colour code rule 4, a device speaks with one voice)
      stateColor: (s) => (statusKeyFor(s, id) === "unavailable" ? STATUS_COLOR[rule("unavailable")] : look.color(s)),
    };
  }
  const level = readingLevel(entity, kind, undefined);
  const parts = entity ? formatSensorParts(entity) : { value: "", unit: "" };
  const status = lost ? rule("unavailable") : noValue ? "noValue" : null;
  return {
    kind, unavailable, contact, level, status,
    value: lost ? lostWord : noValue ? "Unknown" : parts.value || (entity?.state ?? "—"),
    unit: unavailable ? "" : parts.unit,
    pill: status && STATUS_PILL_CLASS[status],
    alarm: lost || level === "danger",
    // lost contact is its light grey, as everywhere (it was amber, a fault's colour, to 2026-11-13)
    color: lost ? STATUS_COLOR[rule("unavailable")] : noValue || kind === "text" ? "var(--text-primary)" : LEVEL_COLOR[level],
    seriesColor: LEVEL_COLOR[level],
    stateColor: null,
  };
}

/** The `.status-pill`-style tone for a reading shown as a ROW's value ("Also
 *  on this device"): its pill tone; a number keeps the row's quiet colour (undefined). */
export function rowTone(r: Reading): string | undefined {
  return r.pill ?? undefined;
}

/** Which history goes under a reading: the states of an on/off sensor, the
 *  words of a words sensor (with a legend, its states being open-ended), or
 *  the numbers of a measurement — offline included, whose chart shades the
 *  outage. A numeric parse of a words sensor would drop every row.
 *
 *  ⚠️ ONE RULE FOR EVERY WINDOW (architecture review 11, 2026-10-09). The
 *  sensor window and the grouped device window each chose for themselves, and
 *  drifted: a words sensor in a group showed no history at all. */
export type ReadingHistory = "states" | "words" | "numbers";
export function historyOf(r: Reading): ReadingHistory {
  return r.kind === "binary" ? "states" : r.kind === "text" ? "words" : "numbers";
}

/** What a ROW prints beside a device — the device lists and "Also on this
 *  device": the number scaled as the badge writes it, a climate's current →
 *  target, a binary sensor in its class's words, "Unavailable" when offline.
 *  Not shouted: a row is not a pill. */
export function rowText(id: string, entity: HassEntity): string {
  return deviceRowText(entity, domainOf(id));
}

/** How a state of this entity is worded — for a state that is not its current
 *  one (a history bar's tooltip): a binary sensor's "on" and
 *  "off" in its class's words, every other state readable ("Not home"). */
export function stateWords(id: string, deviceClass: string | undefined): (state: string) => string {
  return stateLabelFor(id, deviceClass);
}

/** The Cockpit's alarm line: a binary sensor's own words for its state
 *  ("Leak detected", "Disconnected"); anything else, what its row says
 *  ("Unlocked", "Jammed", "92%"). */
export function alarmText(id: string, entity: HassEntity): string {
  return domainOf(id) === "binary_sensor"
    ? stateWords(id, entity.attributes.device_class as string | undefined)(entity.state)
    : rowText(id, entity);
}

/** A control window's state pill: its words and its `.status-pill` tone. */
export interface StatePill {
  text: string;
  /** The `.status-pill` modifier class ("on", "danger", "transitional"…). */
  tone: string;
  /** A device that is on and reports what it shows: that source, and what it is doing with it ("Playing", "Paused")
   *  in that state's own tone. The window draws it as its "Now on" row (panels/NowOn), with the app's logo. */
  showing?: { source: string; activity: string; activityTone: string };
}

/* ⚠️ `statusOf`, `lostPillTone` AND `lostColor` ARE GONE (architecture review item 5, 2026-11-14): three pass-throughs
   to stateColors.criticalStatus, each handed the window's "on the critical list" flag, while the badge, the room's
   number and the Cockpit's alarms read "critical" a second way (only once contact was lost), so a critical door
   unlocked was red in its window and a plain "in use" dot on its badge. A window now takes its device's ONE rule from
   its look (DeviceLook.statusRule, stateColors.statusRule) and applies it, as every other surface does. */

/** The tone of a state's pill — the same reading of the state that colours
 *  its history bar (stateColors.statusKeyFor, by the entity's domain), its device's rule applied. */
const pillTone = (id: string, state: string | undefined, rule: StatusRule): string =>
  // no entity at all is lost contact (contactOf), never the empty track of a blank state
  STATUS_PILL_CLASS[rule(state === undefined ? "unavailable" : statusKeyFor(state, id))];

/** Where a lock's bolt is (stateColors.lockBolt): the one reading a panel asks here, with its pill. */
export { lockBolt } from "@/utils/stateColors";

/** The lock window's buttons, the first drawn large (owner, 2026-10-21: "why do we see the button to unlock the door
 *  as the door is already …" and "the unlock button shall look the same as this Lock button"): the ONE action its
 *  bolt calls for — locked: Unlock; unlocked or open: Lock — and, while the lock cannot say where its bolt is (jammed,
 *  on its way, no word), both, Lock first. It showed "Lock door" AND "Unlock door…" on an unlocked door, and an
 *  "Already locked — re-lock" button on a locked one. */
export function lockButtons(bolt: "thrown" | "open" | "jammed" | "moving" | "unknown"): ("lock" | "unlock")[] {
  if (bolt === "thrown") return ["unlock"];
  if (bolt === "open") return ["lock"];
  return ["lock", "unlock"];
}


/** The lock window's pill: the state the lock actually reported ("Unlocking", "Jammed"), "Unknown" when there is no
 *  lock entity at all. A lock reporting "unknown" (no value, its device answering) takes the empty track's tone, never
 *  the grey of a lost lock (statusKeyFor). ⚠️ NOT SHOUTED BY ITS WORDS (owner, 2026-11-13: "LOCKED" beside a blind's
 *  "Open"): an alarm's pill is in capitals by its tone, every window alike (03-panels .status-pill). */
export function lockPill(id: string, state: string | undefined, rule: StatusRule): StatePill {
  // in a lock's words, a switch placed as a lock too (stateColors.lockState: "on" Unlocked, "off" Locked); its tone
  // its own domain's, which colours on as unlocked and off as locked
  const words = (lockState(state) ?? "unknown").replace(/_/g, " ");
  return { text: words.charAt(0).toUpperCase() + words.slice(1), tone: pillTone(id, state, rule) };
}

/** What a device that is on shows, as the owner says it: its `source` (a TV's app or input), "YouTube AdFree" as
 *  "YouTube"; undefined when it reports none. */
export function playerSource(entity: HassEntity | undefined): string | undefined {
  const raw = entity?.attributes.source;
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) return undefined;
  return /^youtube adfree$/i.test(name) ? "YouTube" : name;
}

/** A device window's state pill when its panel gives none of its own (ControlFrame): a device with a switch says On
 *  or Off (its power, as its history bar colours it: stateColors.powerStatus), any other its state in its words
 *  ("Cool", "Playing"). ⚠️ EVERY WINDOW SAYS ITS STATE THE SAME WAY (owner, 2026-11-13: "there is no pill showing the
 *  current state for the Fan as it appear for other device"): a light, a fan, a switch, a player and an A/C said it
 *  only on their power button, a lock and a blind in a pill above their buttons. */
export function controlPill(id: string, entity: HassEntity | undefined, power: "on" | "off" | "unknown" | null, rule: StatusRule): StatePill {
  if (power && power !== "unknown") {
    // ⚠️ A PLAYER THAT IS ON SAYS WHAT IT SHOWS (owner, 2026-12-11): its source ("YouTube", "HDMI 1"), "On" when it
    // reports none
    const source = power === "on" ? playerSource(entity) : undefined;
    const tone = STATUS_PILL_CLASS[rule(powerStatus(power, entity?.state, id))];
    if (!source || !entity) return { text: power === "on" ? "On" : "Off", tone };
    const activity = stateWords(id, entity.attributes.device_class as string | undefined)(entity.state);
    return { text: source, tone, showing: { source, activity, activityTone: pillTone(id, entity.state, rule) } };
  }
  const dc = entity?.attributes.device_class as string | undefined;
  return { text: entity ? stateWords(id, dc)(entity.state) : NOT_IN_HA, tone: pillTone(id, entity?.state, rule) };
}

/** The cover window's pill: "Open", "Partially open (40%)", "Closed" —
 *  `position` is the slider's (it follows a drag), undefined when the cover
 *  reports none; any other state as the villa's system sent it. */
export function coverPill(id: string, state: string | undefined, position: number | undefined, rule: StatusRule): StatePill {
  // part of the way open: the moving colour, as its history bar (panelRules.PARTIALLY_OPEN)
  return { text: coverStateLabel(state, position), tone: pillTone(id, coverState(state, position), rule) };
}

/** A history bar's colours: the window's own, except that an unavailable
 *  stretch is ALWAYS the legend's offline colour and an unknown one the empty
 *  track (stateColors.paintState), as a stretch no longer kept. */
export function chartColours(colorFor: (state: string) => string): (state: string) => string {
  const paint = paintState(colorFor);
  return (state: string) => (isNoHistory(state) ? NOT_KEPT_COLOR : paint(state));
}
