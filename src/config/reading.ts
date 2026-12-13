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
// ⚠️ AND THE HISTORY BAR (step 2). It took its default words and its offline
// colour from entityValue and stateColors; it asks chartColours now. The lock
// and cover windows' pills, asked here then, are config/windowState's since
// 2026-12-11, with every window's state.

import type { HassEntity } from "@/types/ha.types";
import { readingKind, readingLevel, type AlertLevel, type ReadingKind } from "./sensorReading";
import { binaryLook } from "./binaryLook";
import { stateLabelFor } from "./BinarySensorClasses";
import { deviceRowText, formatSensorParts } from "@/utils/entityValue";
import { domainOf } from "@/utils/entityDomain";
import { historyStateColor, isNoHistory, NO_RECORD, NO_RECORD_WORDS, NOT_KEPT, NOT_KEPT_COLOR, NOT_KEPT_WORDS, paintState, statusKeyFor, STATUS_COLOR, STATUS_PILL_CLASS, type StatusKey, type StatusRule } from "@/utils/stateColors";
import { contactOf, isUnavailable, NOT_IN_HA } from "@/utils/deviceHealth";
import type { LockBolt } from "@/utils/entityState";

/** The stretch older than the villa's system keeps, as a history bar reads it (historySource.keptFrom). */
export { NOT_KEPT, NOT_KEPT_WORDS, NO_RECORD, NO_RECORD_WORDS };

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
  /** The villa's system does not have it (VillaDevices.missing, the villa model's one answer): false until the villa has
   *  been read whole, so a state not in yet reads as no value ("Unknown", quiet), never Missing. */
  missing: boolean,
): Reading {
  const kind = readingKind(entity, mappingType);
  const unavailable = isUnavailable(entity);
  // ⚠️ A SECOND "MISSING" (review of the villa read, 2026-12-14): an absent state was Missing here whatever the read,
  // so a window opened during a half read said "Missing" of a device whose state had simply not come yet
  const contact = entity || missing ? contactOf(entity?.state) : "no-value";
  const lost = contact === "lost";
  // ⚠️ MISSING IS NOT "UNAVAILABLE" (architecture review 2026-10-31 round 12 #1): an entity the villa's system does not
  // have at all is lost contact too (no controls, no claim), but said in the word every surface uses for it
  const lostWord = missing ? NOT_IN_HA : "Unavailable";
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

/** AN ENTITY'S HISTORY BAND, AS EVERY BAND PAINTS AND SAYS IT, under its device's rule (architecture review, 2026-12-13:
 *  a device's band, its rows' bands and the strip under the camera's bar each worked it out): its states' colours
 *  (`paint` when its band has its own, a sensor in words' palette or a caller's; else a binary sensor's by its class,
 *  readingOf.stateColor, and any other entity's by the status table, historyStateColor), its words (stateWords), and
 *  ⚠️ ITS LOST CONTACT BY ITS DEVICE'S RULE, WHATEVER PAINTS THE REST (owner, 2026-11-22, colour code rule 4: a device
 *  speaks with one voice): a critical device's silence amber in its band as in its pill. */
export function entityBand(id: string, entity: HassEntity | undefined, rule: StatusRule, paint?: (state: string) => string): {
  colorFor: (state: string) => string; labelFor: (state: string) => string;
} {
  // only its history's colours are read, which never depend on whether it is missing
  const own = paint ?? (domainOf(id) === "binary_sensor" ? readingOf(id, entity, "binary_sensor", rule, false).stateColor : null)
    ?? historyStateColor(id, rule);
  return {
    colorFor: (s) => (statusKeyFor(s, id) === "unavailable" ? STATUS_COLOR[rule("unavailable")] : own(s)),
    labelFor: stateWords(id, entity?.attributes.device_class as string | undefined),
  };
}

/** The Cockpit's alarm line: a binary sensor's own words for its state
 *  ("Leak detected", "Disconnected"); anything else, what its row says
 *  ("Unlocked", "Jammed", "92%"). */
export function alarmText(id: string, entity: HassEntity): string {
  return domainOf(id) === "binary_sensor"
    ? stateWords(id, entity.attributes.device_class as string | undefined)(entity.state)
    : rowText(id, entity);
}

/* ⚠️ A WINDOW'S PILL IS NO LONGER MADE HERE (architecture review, owner 2026-12-11): controlPill, lockPill, coverPill and
   playerSource moved into config/windowState, the one reading of what a device's window says about its state (its
   switch, its pill, what it shows, its controls' fill), which every window asks. `statusOf`, `lostPillTone` and
   `lostColor` went before them (architecture review item 5, 2026-11-14): a window takes its device's ONE rule from its
   look (DeviceLook.statusRule, stateColors.statusRule) and applies it, as every other surface does. */

/** The lock window's buttons, the first drawn large (owner, 2026-10-21: "why do we see the button to unlock the door
 *  as the door is already …" and "the unlock button shall look the same as this Lock button"): the ONE action its
 *  bolt calls for — locked: Unlock; unlocked or open: Lock — and, while the lock cannot say where its bolt is (jammed,
 *  on its way, no word), both, Lock first. It showed "Lock door" AND "Unlock door…" on an unlocked door, and an
 *  "Already locked — re-lock" button on a locked one. */
export function lockButtons(bolt: LockBolt): ("lock" | "unlock")[] {
  if (bolt === "thrown") return ["unlock"];
  if (bolt === "open") return ["lock"];
  return ["lock", "unlock"];
}


/** A history bar's colours: the window's own, except that an unavailable
 *  stretch is ALWAYS the legend's offline colour and an unknown one the empty
 *  track (stateColors.paintState), as a stretch no longer kept. */
export function chartColours(colorFor: (state: string) => string): (state: string) => string {
  const paint = paintState(colorFor);
  return (state: string) => (isNoHistory(state) ? NOT_KEPT_COLOR : paint(state));
}
