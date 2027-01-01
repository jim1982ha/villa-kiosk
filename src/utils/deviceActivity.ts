// src/utils/deviceActivity.ts
// THE module that owns how a device, and a group of devices, looks: the rule
// below (classifyDeviceActivity / badgeKindFor / badgeFace / badgeMarkOf /
// linkPillOf / meshLookFor), and since 2.496.245 its inputs too — `deviceLook(id, source)`
// and `groupLook(looks)` at the end of this file, which every badge, list row,
// room chip, group card and the "Needs attention" list ask.
//
// One place that turns a live HA entity into "on"/"off"/"alert"/"info" —
// used everywhere a device needs a coloured badge/ring: the 3D map badge
// (babylon/EntityVisuals.ts), the panel header icon (Dashboard.tsx) and the
// device-group list (SummaryGroupPanel.tsx) — all three through deviceLook.
// Exhaustive over EntityType: every domain must resolve its OWN "on" from
// its own state vocabulary — camera and assist_satellite are never
// literally "on". Does NOT handle "unavailable"/"unknown" — callers check
// that first (see isUnavailable), since it outranks this classification
// everywhere it's used.

import type { HassEntity } from "@/types/ha.types";
import type { EntityMapping, EntityType } from "@/types/scene.types";
import type { DeviceSurfaceState } from "@/config/EntityCategories";
import { conditionOf, windowStatusOf, type DeviceCondition } from "@/config/deviceCondition";
import { deviceTypeOf } from "@/config/EntityMap";
import { statusRule, TRANSITIONAL_STATES, type StatusKey, type StatusRule } from "@/utils/stateColors";
import { devicePower } from "@/utils/devicePower";
import { lockBolt, type SwitchPosition } from "@/utils/entityState";
import { phantomEntity } from "@/utils/phantomEntity";
import { isPicture } from "./entityDomain";
import { countsAsOn } from "./domainRules";
import { shownAsleep } from "@/ha/unavailableByDesign";
import { lostParts, NO_PARTS, type PartsOf } from "./deviceHealth";

type DeviceActivity = "on" | "off" | "alert" | "info";

/**
 * Everything a badge is painted from, as ONE argument.
 *
 * ⚠️ IT WAS THREE POSITIONAL PARAMETERS AND A MISSING FOURTH. Whether a
 * binary_sensor's reading is a problem depends on its `device_class` — which the old
 * `(type, entity, linkedOn)` could not express, so the badge answered a different
 * question from the panel that opens when you tap it. Adding a fourth optional
 * parameter would have reproduced the defect this repo keeps paying for: an
 * omission that looks exactly like "there is nothing to pass".
 *
 * ⚠️ `condition` IS REQUIRED: "this reading is at rest" is a statement the
 * caller makes; forgetting to look is not. It is resolved by deviceReadingOf (below)
 * from a LookSource, through config/deviceCondition — no caller builds a
 * DeviceReading by hand any more.
 */
export interface DeviceReading {
  type: EntityType;
  entity: HassEntity;
  /** Does this device have a LINKED entity at all (EntityMapping.linkedEntityId) — its badge then carries the
   *  bottom-right pill (linkPillOf). */
  linked: boolean;
  /** Is the entity this one is LINKED to on now (isOnNow) — the pump behind a pump-power sensor. The bottom-right pill
   *  says it (owner, 2026-10-22) — never the face. */
  linkedOn: boolean;
  /** The LINKED entity's own reading (its own link never followed: one step, never a loop), or null — no linked
   *  entity, or one never reported. Its problem is the badge's BOTTOM-RIGHT pill, judged by the same badgeMarkOf
   *  (owner, 2026-10-22: "one corner per device" — a lock's door sensor reading Open put a red "!" in the lock's own
   *  top-right corner, and made the lock "alert"; it is the sensor's, and the sensor lists itself in "Needs
   *  attention"). */
  link: DeviceReading | null;
  /** Is this device in trouble, in use or at rest (config/deviceCondition.conditionOf): what its face, its corner mark,
   *  its mesh and every summary project. ⚠️ IT WAS `alertState`, a class's problem state (to 2.496.542): the reading
   *  said what was wrong, and in use was worked out again beside it (inUseNow), a lock a third way. */
  condition: DeviceCondition;
  /** On the villa's critical list (LookSource.config.isCritical — the list its "critical devices offline" rule
   *  watches, folded onto the device): its rule (`rule`) makes its "needs a look" and its lost contact red. */
  critical: boolean;
  /** Hidden in the villa's system (LookSource.config.isHidden — VillaDevices.isHidden): no device, so never red, never
   *  lost (badgeKindFor), and not on the map at all (config/onTheMap: no badge). Required, like alertState: "not hidden" is
   *  said, never forgotten. */
  hidden: boolean;
  /** The device has an open Cockpit fault (LookSource.config.hasFault — attention kind "fault", folded onto the
   *  device): the amber "!" (owner, 2026-10-22: badge proposal 2 — the map showed nothing for it). */
  fault: boolean;
  /** Asleep by design and shown with its last report (ha/unavailableByDesign.shownAsleep): the grey "z". */
  asleep: boolean;
  /** It answers while a part of it does not (deviceHealth.lostParts, its linked entity aside: that is its own corner):
   *  the "?" on a face that still says what it does. */
  partLost: boolean;
  /** Its device's rule for every status it shows (stateColors.statusRule: critical and hidden applied). */
  rule: StatusRule;
  /** The COLOUR of its state, its rule applied: what its window's pill says (deviceCondition.windowStatusOf), lost
   *  contact and no value first — its pill, history bar, buttons and 3D object paint it. */
  colour: StatusKey;
  /** Its status as the ALERTS read it: `colour`, except a critical door left unlocked, the alarm (owner, 2026-11-15:
   *  green like any unlocked door, its alarm unchanged). Its badge's "!", its room's number and the Cockpit's alarms. */
  status: StatusKey;
  /** The status of its lost parts, its rule applied: "warn" for a critical device's (its amber "?", pulsing),
   *  "unavailable" else (the grey "?"); null when no part is lost. */
  partStatus: StatusKey | null;
}

/** What a badge's KIND and FACE are read from: what the device is drawn as, its state, its condition, and whether it
 *  is hidden (the rest of a reading only says what is wrong, in its corners). */
type ActivityReading = Pick<DeviceReading, "type" | "entity" | "condition" | "hidden">;

/** The five-way live-state reading a badge is painted from: this module's own
 *  four, plus "unavailable", which outranks all of them. */
export type BadgeKind = DeviceActivity | "unavailable";

/**
 * What is wrong with a device, as the badge's CORNER MARK says it — one at most, the first that is true, in this
 * order (owner, 2026-10-22: badge proposal 2, "Corner dot": the square says what the device does, the dot says what is
 * wrong):
 *
 *   critical  a critical device has lost contact, with it or with a part of it   amber "?", pulsing
 *   alarm     its status is the alarm (DeviceReading.status: a leak, a low battery, a jammed lock, a critical door
 *             unlocked)   amber "!", pulsing
 *   fault     an open Cockpit fault                 amber "!"
 *   lost      contact lost, with it or with a part of it (DeviceReading.partLost)   grey "?"
 *   asleep    asleep by design, its last report shown   grey "z"
 *   moving    on its way between two rest states (TRANSITIONAL_STATES)   teal "…"
 *   active    in use, the condition "inUse": a detection, a door or window open, a lock unlocked   a plain dot in
 *             the badge's colour (pillOf: the linked entity's "on")
 *
 * ⚠️ IN USE IS NOT AN ERROR (owner, 2026-10-26: "reserve the ! for devices that are really in error"): a motion sensor
 * that saw someone, a lock unlocked, wore the red "!" of a leak. They take the plain dot the linked entity's "on" pill
 * is (linkPillOf), last in the order, and no dot when at rest.
 * No mark: all fine. The colours are one vocabulary with every other surface: amber needs attention, grey no contact,
 * blue moving (EntityCategories.markSurface paints them); what needs acting on now PULSES (URGENT_MARKS, owner
 * 2026-11-15: the alarm's own colour merged into amber, urgency is a pulse, never a colour).
 */
export type BadgeMark = "critical" | "alarm" | "fault" | "lost" | "asleep" | "moving" | "active";
export const MARK_ORDER: readonly BadgeMark[] = ["critical", "alarm", "fault", "lost", "asleep", "moving", "active"];

/** The marks that say "act now": an alarm, a critical device silent. Their badge pulses on the map, their room's
 *  number, their line in the lists and their pill pulse too; an open fault ("!", check soon) is amber and still. */
export const URGENT_MARKS: ReadonlySet<BadgeMark | LinkPill> = new Set<BadgeMark | LinkPill>(["alarm", "critical"]);

/** Whether a badge with these corners says "act now" (URGENT_MARKS on either corner): it pulses. */
export function isUrgent(look: { mark: BadgeMark | null; linkPill: LinkPill }): boolean {
  return URGENT_MARKS.has(look.mark) || URGENT_MARKS.has(look.linkPill);
}

/** The facts a mark is chosen from — each one independent, the ORDER decides (badgeMarkFor). */
type MarkFacts = Record<BadgeMark, boolean>;

/** The one corner mark: the first true fact in MARK_ORDER, or null. Pure — tests/oracles/badge_mark.mjs. */
export function badgeMarkFor(f: MarkFacts): BadgeMark | null {
  for (const m of MARK_ORDER) if (f[m]) return m;
  return null;
}

/** The BOTTOM-RIGHT pill — everything about the linked entity in one place: its own problem (a BadgeMark, the same
 *  symbols and order as the top-right), else "on" (filled in the badge's colour: in use too, pillOf) or "off"
 *  (hollow); null — no linked entity. */
export type LinkPill = Exclude<BadgeMark, "active"> | "on" | "off" | null;

/**
 * What a badge for this entity should be painted as — the ONE definition, for
 * the 3D map badge and for every DOM list that draws the same squircle.
 *
 * ── Why this is shared (2.206.0) ─────────────────────────────────────────
 * The map and the device-list panels drew the same badge from two different
 * rules. Both called classifyDeviceActivity, but only the map then applied
 * the LINKED-ENTITY override, so tapping a group of four pump-power sensors
 * showed four identical grey rows for badges that were coloured on the map two
 * pixels earlier — reported with exactly that pair of screenshots.
 *
 * ⚠️ A LINKED SWITCH ON NO LONGER MAKES THE DEVICE "ON" (owner, 2026-10-22: badge proposal 2). It did since
 * 2.496.240, so a pump-power sensor read "on" — face, room chip and all — whenever its relay ran. The badge's
 * bottom-right pill says that now (linkPillOf); the face and the kind are the device's own.
 * ⚠️ NOR DOES A LINKED ENTITY'S ALARM MAKE IT "ALERT" (owner, 2026-10-22: "one corner per device"): the kind is the
 * device's OWN reading; the linked entity's alarm is the bottom-right pill, and its own line in "Needs attention".
 */
export function badgeKindFor(r: ActivityReading): BadgeKind {
  // ⚠️ HIDDEN IS NO DEVICE, ON EVERY SURFACE (architecture review, 2026-10-21): the Cockpit, its counts and the update
  // pill leave a hidden device out, so nothing may paint it red or lost. The map now draws no badge for it
  // at all (config/onTheMap, owner 2026-10-22: badge proposal 2); this quiet kind is what its 3D object (meshLookFor) and a
  // list that still names it read: what it does, never an alarm, never "contact lost".
  if (r.hidden) {
    const k = badgeKindFor({ ...r, hidden: false });
    return k === "alert" || k === "unavailable" ? "off" : k;
  }
  if (r.condition === "lost") return "unavailable";
  // nothing to say (unknown): quiet, as a device at rest — never "contact lost", never a lock's red
  if (r.condition === "noValue") return "off";
  return classifyDeviceActivity(r);
}

/**
 * The badge's FACE: what the device DOES, and nothing else — "off" (resting: neutral fill, glyph in its colour),
 * "active" (working: its colour's tint and ring) or "unavailable" (no trustworthy state: the resting look, faded, its
 * glyph grey — EntityCategories.categorySurface).
 *
 * ⚠️ A PROBLEM IS NEVER THE FACE (owner, 2026-10-22: badge proposal 2). An alarm painted the whole square red and lost
 * contact a dashed amber ring, so the face said "problem" and no longer what the device was doing; the corner mark
 * (badgeMarkOf) says the problem now. An alarming device keeps its activity look: a jammed lock is not secured ("active"),
 * a leak sensor reading wet is on, a low battery reading is a reading (resting).
 */
export function badgeFace(r: ActivityReading): DeviceSurfaceState {
  const own = badgeKindFor(r);
  if (own === "unavailable") return "unavailable";
  if (own === "on") return "active";
  if (own !== "alert") return "off";
  // what an alarming device is DOING: a lock not locked is open; a binary_sensor reports on or off
  if (r.type === "lock") return "active";
  return r.entity.state === "on" ? "active" : "off";
}

/** The mark of ONE reading — its own facts only (badgeMarkFor over them). The badge's top-right pill is this applied to
 *  the device's reading; its bottom-right pill is this applied to its LINKED entity's (linkPillOf) — one precedence for
 *  both corners. A hidden device has none: it is no device. */
export function badgeMarkOf(r: DeviceReading): BadgeMark | null {
  if (r.hidden) return null;
  const kind = badgeKindFor(r);
  const lost = kind === "unavailable";
  return badgeMarkFor({
    // ⚠️ THE STATUS, READ ONCE (architecture review item 5, 2026-11-14): the mark asked "critical" of lost contact only
    // and "alarm" of the condition, so a critical door unlocked, red in its window and in 3D, wore the plain "in use"
    // dot, and a critical camera's lost motion part the grey "?". Both are the device's one status now.
    critical: (lost && r.status === "warn") || r.partStatus === "warn",
    alarm: !lost && r.status === "warn",
    fault: r.fault,
    // ⚠️ A DEAD PART IS SAID TOO (architecture review item 4, 2026-11-13): a camera streaming with its person detection
    // unavailable for days wore no mark; its face still says what it does, its corner the grey "?"
    lost: lost || r.partLost,
    asleep: r.asleep,
    moving: TRANSITIONAL_STATES.has(r.entity.state),
    // in use, as the condition says it (a third reading of a lock lived here, inUseNow, to 2.496.542)
    active: r.condition === "inUse",
  });
}

/** A corner's pill as drawn: a mark, but in use is the plain filled dot a linked entity "on" is (owner, 2026-10-26),
 *  for both corners — the one place "active" becomes "on" (the badge's bake drew it a second way). */
export function pillOf(mark: BadgeMark): Exclude<LinkPill, null> {
  return mark === "active" ? "on" : mark;
}

/** The badge's BOTTOM-RIGHT pill: its linked entity's own problem (badgeMarkOf over the linked reading — the same
 *  function as the top-right), else filled when it is on, hollow when off; none without a linked entity. */
export function linkPillOf(r: DeviceReading): LinkPill {
  if (!r.linked) return null;
  // ⚠️ ONE "!" PER DEVICE (owner, 2026-11-07, #148-P1: a camera wore two amber "!", top-right and bottom-right): a
  // fault names an entity AND its device (attention.deviceIssues), so a fault on the linked entity was drawn in both
  // corners. The top-right already says it; this corner then says what the linked entity does.
  const link = r.link && r.fault ? { ...r.link, fault: false } : r.link;
  const mark = link ? badgeMarkOf(link) : null;
  // in use is the linked entity "on": the one filled dot, both corners (pillOf)
  return mark ? pillOf(mark) : r.linkedOn ? "on" : "off";
}

/* ⚠️ `badgeSurfaceFor` IS GONE (had zero callers). It resolved `badgeKindFor`
   straight to a surface row for "callers that only ever want the painted
   state", and every one of them had since moved to `badgeFaceAndRing` for the
   ring. Deletion test: complexity did not even move. */

/* ⚠️ `SENSOR_ALERT_STATES` IS GONE, AND ITS DELETION IS THE FIX. It was a
   private set of thirteen words, sitting beside a comment in `stateColors`
   claiming the two lists were "deliberately the same". They were not: the
   status table also carries `jammed` and `triggered`, which this one lacked,
   so a sensor reporting `triggered` drew a red history segment under a badge
   that did not ring. One table now answers, and it is the one the Map-colours
   legend documents. */

export function classifyDeviceActivity({ type, entity: s, condition }: Pick<DeviceReading, "type" | "entity" | "condition">): DeviceActivity {
  // what is wrong is the condition's (config/deviceCondition: a jammed lock, a binary sensor's problem state, a
  // sensor's fault word); this says only what the device does
  if (condition === "wrong") return "alert";
  switch (type) {
    // Locked is the normal, secure state — quiet, no signal.
    //
    // "Not locked" is NOT the same question as "unlocked", though, and
    // conflating them made the badge flash a red alert for the second or two
    // a motorised lock spends reporting "locking" — an alarm raised by the
    // door securing itself. A lock in motion is quiet (lockBolt "moving"): it
    // is on its way to a rest state and the map already shows the movement
    // through its pose variant (see meshVariants, which shares
    // TRANSITIONAL_STATES with the status palette).
    // ⚠️ AN UNLOCKED DOOR IS IN USE, NOT AN ALARM (owner, 2026-10-26: calm everywhere): "on", its plain dot (the
    // condition); only a jammed lock — the bolt failed — is a fault. What it does is where its bolt is (the one reading
    // of a lock, entityState.lockBolt): quiet while thrown or moving, else open (a switch drawn as a lock: "off"
    // locked, "on" open, entityState.lockState).
    case "lock": {
      const bolt = lockBolt(s.state);
      return bolt === "thrown" || bolt === "moving" ? "off" : "on";
    }
    // Its problem state is the condition's, by the device_class, NOT a bare `state === "on"`: a leak sensor alerts,
    // `connectivity` alerts when it goes OFF, a motion PIR is in use and reads as plain "on".
    case "binary_sensor":
      return s.state === "on" ? "on" : "off";
    case "climate":       return s.state === "off" ? "off" : "on";
    case "cover": {
      // ⚠️ A CURTAIN AT REST IS OFF, OPEN OR CLOSED (owner, 2026-12-06: "for the curtains, you can consider them OFF when
      // they are either 0% or 100%"): only one left part-way (81%) is on — its badge lit, in Only on and the counts.
      // What a tap sends is the switch's own position (domainRules.cover), unchanged: open opens, closed closes.
      const pos = s.attributes.current_position as number | undefined;
      if (pos != null) return pos > 0 && pos < 100 ? "on" : "off";
      return "off";
    }
    case "media_player":  return s.state === "playing" || s.state === "buffering" ? "on" : "off";
    // A camera reporting "idle" is CONNECTED and capturing — idle is Home
    // Assistant's word for "streaming on demand rather than continuously", not
    // for "off". Treating it as off left every working camera drawn in the
    // resting grey, so the map never showed its cameras as live. A camera that
    // is genuinely down is `unavailable`, which callers resolve before this.
    // A picture (isPicture) reads the time it was taken: one there is in use, none yet ("unknown") rests.
    case "camera":
      if (isPicture(s.entity_id)) return s.state === "unknown" ? "off" : "on";
      return s.state === "idle" || s.state === "recording" || s.state === "streaming"
        ? "on" : "off";
    case "assist_satellite": return s.state === "idle" ? "off" : "on"; // listening/processing/responding
    // The status vocabulary owns which readings are faults (the condition asks
    // `statusKeyFor`, the same table the history bar and the legend read).
    // Anything else, an unrecognised value (a weather "sunny") too, is "info":
    // shown, un-ringed, never silently swallowed.
    case "sensor":
      return "info";
    default:              return s.state === "on" ? "on" : "off"; // light/fan/switch/input_boolean
  }
}

/**
 * How a device's own 3D MESH shows its reading — derived from the SAME
 * classification the badge is painted from, never from a second reading of
 * the state.
 *
 * ⚠️ THE MESH HAD ITS OWN COPY AND ONLY THE BADGE WAS FIXED (to 2.496.95).
 * EntityVisuals.applyToMesh tested the raw state itself: a lock was green when
 * `locked` and red otherwise, so it flashed red for the second a motorised
 * lock reports `locking` — the exact alarm the badge's TRANSITIONAL_STATES rule
 * had removed; a binary_sensor pulsed red on `on` whatever its device_class, so
 * every motion PIR pulsed like a leak while a `connectivity` sensor that went
 * OFF — its real alert — never did; a media_player glowed on `on` but not on
 * `buffering`. Now the mesh asks classifyDeviceActivity, as the badge does.
 *
 *   * `tint` — a lock's whole-mesh colour: its window's status colour (red locked, green unlocked, blue on its way,
 *     amber jammed, grey out of contact, amber for a critical one), breathing while amber (colour code rule 5, owner
 *     2026-11-22: urgent pulses wherever it shows);
 *   * `pulse` — a sensor's pulse, in its window's colour, while it is on (a detection: detected, a door open: active; a leak,
 *     smoke: the alarm's amber), and a critical sensor gone silent, amber as its pill (colour code rule 4, owner
 *     2026-11-22: a device speaks with one voice; it was a still grey). ⚠️ IT PULSED ONLY RED (owner, 2026-11-13: "I used to see it blinking"): a detection was
 *     red in its window until the colour code made it "on, nothing wrong", and its object went still;
 *   * `glow` — an active switch/player's soft glow, in its window's status colour;
 *
 * ⚠️ THE WINDOW'S STATUS, NEVER A CALMER ONE (owner, 2026-11-04: "remove all notion of stays calm and always align it
 * with assigned device state"): from 2026-10-26 an unlocked lock was the teal "in use" glow on the map while its
 * window said a red Unlocked, and an open door or a detection did not pulse while its window was red. The mesh reads
 * deviceCondition.windowStatusOf, what the window's pill and history bar read, through its device's rule
 * (DeviceReading.status).
 *   * `dark` — no emissive at all (the baked marker glow must not show);
 *   * `none` — nothing to paint here (lights: BulbSet; covers: their pose).
 */
type MeshLook =
  | { kind: "none" }
  | { kind: "dark"; outline?: StatusKey }
  | { kind: "glow"; on: boolean; tone: StatusKey }
  | { kind: "pulse"; on: boolean; unavailable: boolean; tone?: StatusKey }
  | { kind: "tint"; tone: StatusKey };

export function meshLookFor(entityId: string, source: LookSource): MeshLook {
  const r = deviceReadingOf(entityId, source);
  const kind = badgeKindFor(r);
  // what its window's pill says (a critical door unlocked green, its alarm raised elsewhere: DeviceReading.colour)
  const status = r.colour;
  // ⚠️ HIDDEN MEANS HIDDEN (architecture review item 6, 2026-11-14): its object read the raw state, so a hidden leak
  // sensor pulsed red and a hidden lock unlocked glowed amber while no list, badge or card named it. Its object shows no
  // status at all now: no pulse, no glow, no outline, a lock its rest tint. Lights and covers show what they physically
  // do (a lamp lit, a blind's pose), never a status.
  const quiet = r.hidden;
  switch (r.type) {
    case "light":
    case "cover":
      return { kind: "none" };
    case "lock":
      return { kind: "tint", tone: quiet ? "rest" : status };
    case "binary_sensor":
      return { kind: "pulse", on: !quiet && (status === "warn" || (kind !== "unavailable" && (status === "active" || status === "detected"))),
        unavailable: !quiet && kind === "unavailable" && status !== "warn", tone: status };
    case "switch":
    case "media_player":
      return { kind: "glow", on: !quiet && kind === "on", tone: status };
    // a running climate device's outline, in its window's colour ("Cool" green), off when its window says off
    case "climate":
      return kind === "on" && !quiet ? { kind: "dark", outline: status } : { kind: "dark" };
    case "fan":
    case "sensor":
      return { kind: "dark" };
    default:
      return { kind: "none" };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// THE LOOK OF A DEVICE, AND OF A GROUP OF DEVICES (2.496.245)
// ═══════════════════════════════════════════════════════════════════════════
//
// ⚠️ THE RULE ABOVE WAS SHARED; ITS INPUTS WERE NOT. Every caller assembled its
// own DeviceReading, and `linkedOn` was resolved three ways: the map through
// devicePower (a linked lock UNLOCKED, a cover OPEN is on), the panel header
// through its optimistic switch, the device lists through a raw
// `state === "on"` — so a pump-power sensor whose linked lock was unlocked
// rang on the map and sat plain grey in the list one tap away. The alert
// override was looked up three times with three copies of the same call.
// `deviceLook` resolves BOTH itself, from a LookSource: the one thing a caller
// still supplies is where it keeps state (the map: a live cache fed by state
// events; a panel: the React store).
//
// ⚠️ THREE QUESTIONS, ALL OWNED HERE, NEVER MERGED:
//   ACTIVITY  `active` / `face` — the device is doing something: what the badge
//             face, its ring and a room chip's ring say. An idle camera is
//             active (connected, capturing); a paused TV is not.
//   ON NOW    isOnNow / onOrLinkedOn — a device WITH A SWITCH whose badge is
//             lit: Only on (with what is wrong: onOrInTrouble), the "N lights on" counts,
//             the badge's linked dot and the map's re-layout all ask it. A
//             sensor, a camera, a weather station are never on.
//   POWER     `power` / a group's `onCount` — which way its switch sits
//             (devicePower): which way a tap throws it, its window's On/Off,
//             "Turn all". A fully open curtain sits "on" here and closes on a tap.
// A summary names which one it asks, by the function or field it reads.
//
// Pure: tests/oracles/device_look_source.mjs, tests/oracles/group_look.mjs.

/** POWER: whether this device has an on/off at all. */
export function hasOnOff(entityId: string): boolean {
  // power switches, locks (unlocked), covers (open), climate (running), speakers, sirens: domainRules.countsAsOn.
  // ⚠️ NOT SENSORS (owner, 2.496.238): a motion sensor "on" is someone passing, not something left on.
  return countsAsOn(entityId);
}

/** Where "is it on now" reads: the state as the caller holds it, how it draws a device (its badge's type) and the
 *  entity map (its linked entity). A LookSource is one; a caller that draws nothing takes onSource. */
export interface OnSource {
  state(entityId: string): HassEntity | undefined;
  typeOf(entityId: string): EntityType;
  config: { entityMap: Record<string, EntityMapping> };
}

/** An OnSource for a caller that draws no badge: a device is drawn as the entity map says, else as its domain. */
export function onSource(
  state: (entityId: string) => HassEntity | undefined, entityMap: Record<string, EntityMapping> = {},
): OnSource {
  return { state, typeOf: (id) => deviceTypeOf(id, null, entityMap[id]), config: { entityMap } };
}

/**
 * IS THIS DEVICE ON NOW: THE one answer, the device alone (its linked entity: onOrLinkedOn). A device with an on/off
 * (hasOnOff) whose badge face is lit, read by the badge's own rule (badgeFace) from the same state and drawn type.
 * Never reported, out of contact or without a value: not on.
 *
 * ⚠️ FIVE READERS, THREE RULES (architecture review round 3, 2026-12-06): the badge face read activity, Only on and the
 * counts a mix (isSwitchedOn: activity for covers and players, the switch's position for the rest), the badge's linked
 * dot the switch's position, the map's re-layout its own copy, the Only on check a fourth. A linked curtain fully open
 * filled the dot while Only on hid the device. Every one asks this now.
 * ⚠️ ON IS WHAT THE BADGE SHOWS LIT (owner, 2026-12-06: "for the curtains, you can consider them OFF when they are
 * either 0% or 100%"; a TV at rest, "how come I see the TV while it is off"): a curtain only part-way, a TV or speaker
 * only while it plays; a lock unlocked, a climate running, a siren sounding, a light, switch or fan on. Which way a
 * tap throws it stays its switch's own position (devicePower): a fully open curtain still closes on a tap.
 */
export function isOnNow(entityId: string, source: Omit<OnSource, "config">): boolean {
  // ⚠️ NOT SENSORS (owner, 2.496.238): a motion sensor "on" is someone passing, not something left on.
  if (!hasOnOff(entityId)) return false;
  const entity = source.state(entityId);
  if (!entity) return false;
  const type = source.typeOf(entityId);
  return badgeFace({ type, entity, condition: conditionOf(type, entity), hidden: false }) === "active";
}

/** On, or its linked entity on (owner, 2026-12-06: "I expect the badge visible with Only on, since the linked entity is ON …
 *  for all linked entity states"): the device is on, or the entity linked to it is (a pump's power sensor whose relay
 *  is on: its badge's bottom-right dot filled, by the same isOnNow). */
export function onOrLinkedOn(entityId: string, source: OnSource): boolean {
  if (isOnNow(entityId, source)) return true;
  const link = source.config.entityMap[entityId]?.linkedEntityId;
  return !!link && link !== entityId && isOnNow(link, source);
}

/** The marks that ask a person to look: what blinks (URGENT_MARKS), an open fault's or ticket's "!", contact lost ("?"). */
const TROUBLE_MARKS: ReadonlySet<BadgeMark | LinkPill> = new Set<BadgeMark | LinkPill>([...URGENT_MARKS, "fault", "lost"]);

/** Only on's question: on or its linked entity on (onOrLinkedOn), or its badge says something is wrong, in either corner
 *  (TROUBLE_MARKS), whatever kind of device it is: an alarm or a critical device silent (owner, 2026-12-30), the "!" of an
 *  open fault, a ticket or a late maintenance task, and the grey "?" of lost contact (owner, 2026-12-31: "it definitely needs attention from the
 *  user"; the still "!" and "?" were left out the day before). A device asleep by design (the "z") is no trouble. */
export function onOrInTrouble(entityId: string, source: LookSource): boolean {
  if (onOrLinkedOn(entityId, source)) return true;
  const look = deviceLook(entityId, source);
  return TROUBLE_MARKS.has(look.mark) || TROUBLE_MARKS.has(look.linkPill);
}

/** A device's POWER as a summary counts it: devicePower's position, or "none"
 *  for a device that has no switch (hasOnOff). */
export type PowerState = SwitchPosition | "none";

/**
 * Where a caller keeps what a look is made of. Implemented ONCE for the React
 * store (storeLookSource, below) and once for the map's live cache
 * (EntityVisuals.lookSource) — every other caller takes one of the two.
 */
export interface LookSource {
  /** The entity's live state as this caller holds it; undefined = never
   *  reported (painted as unavailable, the phantom convention). */
  state(entityId: string): HassEntity | undefined;
  /** What the caller DRAWS this device as (the map: the mesh's resolved
   *  mapping; a list: the entity map, else the id's domain). */
  typeOf(entityId: string): EntityType;
  /** The entity map (for `linkedEntityId`) — resolved here, never by a caller — and what the villa says of each device
   *  (DeviceMarks, through lookMarks). `isCritical`: is this device on the villa's critical list, folded onto its
   *  device (deviceGroups `devices.isCritical`, the predicate the Cockpit's red reads).
   *  ⚠️ ALL FOUR REQUIRED (architecture review item 5, 2026-11-14): three were optional, and a caller that forgot one
   *  drew a device with no critical red (the Cockpit's alarms read a critical door unlocked as no alarm), no fault or no
   *  dead part. A caller with nothing to say passes lookMarks(NO_MARKS). */
  config: {
    entityMap: Record<string, EntityMapping>;
    isCritical: (entityId: string) => boolean;
    /** Hidden in the villa's system (VillaDevices.isHidden, deviceGroups.hiddenIn): a caller that forgot it painted a
     *  hidden device red where every other surface had dropped it. */
    isHidden: (entityId: string) => boolean;
    /** The device has an amber Cockpit issue, a fault or late maintenance (attention.deviceIssues, onto the device too):
     *  its amber "!" (owner, 2026-10-22: badge proposal 2). */
    hasFault: (entityId: string) => boolean;
    /** Each device's parts its health asks (deviceGroups.LookFacts.partsOf): a dead one is its "?". */
    partsOf: PartsOf;
  };
  /** A linked switch the person has just thrown and Home Assistant has not yet
   *  confirmed: true/false while it is pending, undefined otherwise. Only the
   *  device panel's header passes it (useOptimisticToggle) — the header sits
   *  directly above that switch and a ring lagging its own switch looks broken;
   *  the map stays on confirmed state. */
  pendingPower?(entityId: string): boolean | undefined;
}

/**
 * What the villa says of each device besides its state, folded onto its device: on the critical list, hidden in the
 * villa's system, an amber Cockpit issue. ONE value, built by the villa model (VillaModel `marks`) and handed as it is
 * to every drawing of a device: the map, the room lists, the open window, the room chooser (architecture review N,
 * 2026-10-27: each gathered the three itself, and six releases each repaired one that had forgotten one).
 * The two lists are sets, so a drawing repaints only when one really changed (sameMarks).
 */
export interface DeviceMarks {
  /** Placed on the map (config/onTheMap `placed`): the badges the map may draw (auth/deviceAccess.mapShows). */
  placed: ReadonlySet<string>;
  critical: ReadonlySet<string>;
  isHidden: (entityId: string) => boolean;
  faults: ReadonlySet<string>;
  /** Each device's parts (deviceGroups.LookFacts.partsOf): config only, so a drawing repaints a dead part with its state. */
  partsOf: PartsOf;
}

/** The marks of the villa's look facts (deviceGroups.lookFacts, the ones its devices answer from) and the devices with an
 *  amber issue: the facts themselves, never rebuilt, so the map and the lists read the same answer. Pure. */
export function marksOf(
  facts: Pick<DeviceMarks, "critical" | "isHidden" | "partsOf">, placed: ReadonlySet<string>, faults: ReadonlySet<string>,
): DeviceMarks {
  return { placed, critical: facts.critical, isHidden: facts.isHidden, faults, partsOf: facts.partsOf };
}

/** The marks as a LookSource reads them (`config` with its entity map: `{ entityMap, ...lookMarks(marks) }`). */
export function lookMarks(m: DeviceMarks): Pick<LookSource["config"], "isCritical" | "isHidden" | "hasFault" | "partsOf"> {
  return { isCritical: (id) => m.critical.has(id), isHidden: m.isHidden, hasFault: (id) => m.faults.has(id), partsOf: m.partsOf };
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a === b || (a.size === b.size && [...a].every((id) => b.has(id)));

/** Two marks that draw the same: the same lists (what is placed among them), the same hidden test, the same parts. */
export function sameMarks(a: DeviceMarks, b: DeviceMarks): boolean {
  return a.isHidden === b.isHidden && a.partsOf === b.partsOf && sameSet(a.placed, b.placed) && sameSet(a.critical, b.critical)
    && sameSet(a.faults, b.faults);
}

/** Before the villa is read: nothing placed, critical, hidden or at fault, every device its own entity. */
export const NO_MARKS: DeviceMarks = { placed: new Set(), critical: new Set(), isHidden: () => false, faults: new Set(), partsOf: NO_PARTS };

/** Everything a device looks like, from one place. */
export interface DeviceLook {
  type: EntityType;
  /** The badge FACE: what the device does (badgeFace) — never a problem colour. */
  face: DeviceSurfaceState;
  /** The badge's corner mark: what is wrong, one at most (badgeMarkOf). */
  mark: BadgeMark | null;
  /** The badge's bottom-right pill: its linked entity — its problem, else on/off (linkPillOf). */
  linkPill: LinkPill;
  /** badgeKindFor — the device's own five-way reading (a linked entity is never folded in since 2026-10-22: its
   *  problem reaches a summary through `linkPill`, see groupLook). */
  kind: BadgeKind;
  /** The device's own reading — what its mesh shows (the same as `kind` since 2026-10-22). */
  own: BadgeKind;
  /** ACTIVITY: doing something (kind "on"). An idle camera is active. */
  active: boolean;
  /** Its OWN status is the alarm while it answers (DeviceReading.status: a leak, a jammed lock, a critical door
   *  unlocked; the red "!" — a linked entity's alarm is the linked entity's line): what "Needs attention" lists. */
  alert: boolean;
  /** Home Assistant has lost it (or never reported it). */
  unavailable: boolean;
  /** A CRITICAL device that has lost contact (its status the alarm AND `unavailable`): red, never grey — its badge's
   *  mark, its room chip's number, its list row and its window's pill. */
  critical: boolean;
  /** THE device's status, its rule applied (DeviceReading.status): what its 3D object paints, its "!" and its line in
   *  the Cockpit read. */
  status: StatusKey;
  /** Its device's rule (stateColors.statusRule: on the villa's critical list its "needs a look" and lost contact are
   *  red, hidden never red or amber): every pill of its window applies it (PanelActions.badge.statusRule). */
  statusRule: StatusRule;
  /** It has an open Cockpit fault (LookSource.config.hasFault) — its room chip's number is amber for it. */
  fault: boolean;
  /** It answers, and a part of it does not (DeviceReading.partLost): its "?" (red for a critical device: its mark),
   *  its room's number. */
  partLost: boolean;

  /** Hidden in the villa's system: not on the map, so no badge (config/onTheMap). */
  hidden: boolean;
  /** POWER: its switch's position, "none" when it has no switch: which way a tap throws it, never "is it on now"
   *  (isOnNow: a fully open curtain sits "on" here and its badge rests). */
  power: PowerState;
  /** Whether the entity it is LINKED to is on now (isOnNow: an unlocked lock, a curtain part-way, a TV playing): its
   *  bottom-right dot filled, and Only on keeps it (onOrInTrouble). */
  linkedOn: boolean;
}

/** The one DeviceReading for this device, its linked entity
 *  resolved from the source — what deviceLook and the mesh rule (meshLookFor) read. ⚠️ NOT EXPORTED (architecture
 *  review item 6, 2026-11-13): it was a second public `readingOf` beside config/reading's, a sensor's reading in a
 *  window; a device's reading is only ever read through its look. */
function deviceReadingOf(entityId: string, source: LookSource): DeviceReading {
  const linkedId = source.config.entityMap[entityId]?.linkedEntityId;
  const own = ownReadingOf(entityId, source, linkedId);
  let linkedOn = false;
  let link: DeviceReading | null = null;
  if (linkedId) {
    const pending = source.pendingPower?.(linkedId);
    // ⚠️ THE DOT IS ONLY ON'S ANSWER (owner, 2026-12-06: a curtain at 0% or 100% is off, a TV on while it plays): it
    // read the switch's position, so a linked curtain fully open or a linked paused TV filled it while Only on hid the
    // device. The switch the person has just thrown (pending) shows at once, as before.
    linkedOn = pending !== undefined ? pending : isOnNow(linkedId, source);
    // the linked entity's OWN reading, by the one rule — its own link not followed (one step, never a loop). Never
    // reported: no reading, so its pill is a plain hollow one, not a "?" for an entity the map has not heard from yet.
    if (source.state(linkedId)) {
      // a detection on a camera's bottom-right pill is the camera doing its job (owner, 2026-10-22): filled while motion
      // is on, its other problems (lost, a fault…) kept — in use is its plain dot (pillOf), so it is "on"
      // ⚠️ A PART OF A CRITICAL DEVICE IS CRITICAL (architecture review item 5, 2026-11-14): a critical camera's lost motion
      // detection, its linked entity, was red in its window and the grey "?" on its badge's bottom-right pill
      link = ownReadingOf(linkedId, source, undefined, own.critical);
    }
  }
  return { ...own, linked: !!linkedId, linkedOn, link };
}

/** One entity's reading on its own facts, its link not followed (`linkedId`: its linked entity, never one of its lost
 *  parts here: its own corner says it). `ofCritical`: it is the linked entity of a critical device, critical with it. */
function ownReadingOf(entityId: string, source: LookSource, linkedId?: string, ofCritical = false): DeviceReading {
  const own = source.state(entityId);
  const entity = own ?? phantomEntity(entityId);
  const condition = conditionOf(source.typeOf(entityId), entity);
  const critical = ofCritical || source.config.isCritical(entityId);

  const hidden = source.config.isHidden(entityId);
  const rule = statusRule({ critical, hidden });
  // contact first, whatever the state says (a lost lock is no "unlocked"), then what its window's pill says
  const colour = rule(condition === "lost" ? "unavailable" : condition === "noValue" ? "noValue" : windowStatusOf(entity));
  // ⚠️ A CRITICAL DOOR LEFT UNLOCKED: ITS COLOUR IS AN UNLOCKED DOOR'S, ITS ALARM STILL RAISED (owner, 2026-11-15).
  // Unlocked is in use (active, green) on every lock — its pill, its history bar, its button, its 3D tint (`colour`);
  // on the critical list it is still the alarm (owner, 2026-11-13) for what raises one — the Cockpit's card, the
  // villa's health, the Recap's "Doors locked", the badge's "!" (`status`).
  const status: StatusKey = critical && !hidden && source.typeOf(entityId) === "lock" && colour === "active" ? "warn" : colour;
  const partLost = condition !== "lost"
    && lostParts(entityId, source.config.partsOf, (id) => source.state(id)).some((p) => p !== linkedId);
  return {
    type: source.typeOf(entityId),
    entity,
    linked: false,
    linkedOn: false,
    link: null,
    condition,
    critical,
    hidden,
    fault: source.config.hasFault(entityId),
    asleep: shownAsleep(own),
    partLost,
    rule,
    colour,
    status,
    partStatus: partLost ? rule("unavailable") : null,
  };
}

/** How this device looks — face, top-right mark, bottom-right pill, kind, ACTIVITY and POWER. */
export function deviceLook(entityId: string, source: LookSource): DeviceLook {
  const r = deviceReadingOf(entityId, source);
  const kind = badgeKindFor(r);
  const own = kind;
  const switchable = hasOnOff(entityId);
  return {
    type: r.type, face: badgeFace(r), mark: badgeMarkOf(r), linkPill: linkPillOf(r), kind, own,
    active: kind === "on",
    alert: own !== "unavailable" && r.status === "warn",
    unavailable: own === "unavailable",
    critical: own === "unavailable" && r.status === "warn",
    status: r.status,
    statusRule: r.rule,
    fault: r.fault && !r.hidden,
    partLost: r.partLost && !r.hidden,
    hidden: r.hidden,
    power: switchable ? devicePower(source.state(entityId), entityId).position : "none",
    linkedOn: r.linkedOn,
  };
}

/**
 * The device whose badge `entityId` wears: the device it is the LINKED entity of (EntityMapping.linkedEntityId — a
 * pump's relay, a camera's detection switch), else itself. A linked entity placed on the map on its own draws the SAME
 * badge as its device — its pictogram, category and badge colour — its face from its own on/off, so the owner sees
 * what it controls (owner, 2026-10-22: badge proposal 2). The first device in the entity map that names it, when
 * several do (the order every link index here reads).
 */
export function badgeOwnerOf(entityId: string, entityMap: Readonly<Record<string, EntityMapping>>): string {
  for (const [id, m] of Object.entries(entityMap)) if (m.linkedEntityId === entityId && id !== entityId) return id;
  return entityId;
}

/** The React store's adapter: `entities` is HAStateStore's, `config` the
 *  live AppConfig. A device's type is its entity-map type, else its domain.
 *
 *  Two optional facts only the device panel's header holds: `drawnAs`, the
 *  type of the mapping the panel was opened with (a mesh binding may draw a
 *  device as something its entity map does not say), and `pendingPower`
 *  (see LookSource). */
export function storeLookSource(
  entities: Record<string, HassEntity>,
  config: LookSource["config"],
  opts: { drawnAs?: { entityId: string; type: EntityType }; pendingPower?: LookSource["pendingPower"] } = {},
): LookSource {
  const { drawnAs, pendingPower } = opts;
  return {
    state: (id) => entities[id],
    typeOf: (id) => deviceTypeOf(id, drawnAs?.entityId === id ? drawnAs : null, config.entityMap[id]),
    config,
    pendingPower,
  };
}

/** The map's adapter: EntityVisuals' live cache (every entity's last state,
 *  fed by state events — including entities with no badge of their own, like
 *  a linked switch) and the mapping each mesh resolved to. `config` is read
 *  through a getter because the map's config object is replaced on every edit. */
export function mapLookSource(
  cache: ReadonlyMap<string, HassEntity>,
  mapping: ReadonlyMap<string, { type: EntityType }>,
  config: () => LookSource["config"],
): LookSource {
  return {
    state: (id) => cache.get(id),
    typeOf: (id) => deviceTypeOf(id, mapping.get(id), config().entityMap[id]),
    get config() { return config(); },
  };
}

/** What a summary of several devices — a room chip, a group card, a Cockpit
 *  tile, a device list's header — shows. */
interface GroupLook {
  /** Red ring: needs attention — a member whose status is the alarm (a leak, a critical door unlocked) or a CRITICAL
   *  member that lost contact, itself or a part (its red corner mark). Never for "on" (owner, 2026-10-01: red is the
   *  Map-colours legend's "Needs attention"). */
  ringRed: boolean;
  /** The neutral "a member is on" ring (ACTIVITY), only when nothing is red. */
  ringOn: boolean;
  /** A member is on, whatever else is true — a ROOM CHIP's border, which no
   *  longer carries "needs attention" (that moved to its count, see
   *  summaryLook.roomHealth), so it must not lose "on" to a red it never draws. */
  anyOn: boolean;
  /** A member is unavailable, or a part of one (DeviceLook.partLost) — dimming is its own signal, never a ring. */
  unavailable: boolean;
  /** A member has an open Cockpit fault (DeviceLook.fault): a room's number is amber for it (summaryLook.roomHealth). */
  fault: boolean;
  /** POWER: how many are switched on ("N on"). */
  onCount: number;
  /** ACTIVITY: how many are doing something. */
  activeCount: number;
  /** How many Home Assistant has lost. */
  offline: number;
}

/**
 * The look of a group, from its members' looks. A member `null` / undefined is
 * one Home Assistant has not reported to this caller (the map's cache): it
 * rings nothing and counts nothing.
 *
 * The ring means two things, by what the summary draws:
 *   SHOWING ITS DEVICES  each cell carries its own mark, so the summary's may
 *     say only what is true of the WHOLE set: red iff every member's own mark
 *     is red (a card that went red because ONE of two cameras was armed
 *     claimed the pair was), and no "on" ring at all.
 *   DRAWING A COUNT      nothing inside says anything, so: red if ANY member's
 *     kind alerts; else the neutral "on" ring if any member is active.
 */

export function groupLook(
  members: readonly (DeviceLook | null | undefined)[],
  opts: { showingDevices: boolean },
): GroupLook {
  let anyAlert = false, everyRingAlert = members.length > 0, anyActive = false, unavailable = false, fault = false;
  let onCount = 0, activeCount = 0, offline = 0;
  for (const m of members) {
    if (!m) { everyRingAlert = false; continue; }
    // ⚠️ THE WORST OF BOTH CORNERS (owner, 2026-10-22: "one corner per device"): a linked entity's problem is the
    // badge's bottom-right pill, no longer folded into the device's own kind — but the room it sits in still says it
    // (a pump's relay lost: the room's number grey), as it did when the linked alarm rang the device itself.
    const link = m.linkPill;
    // ⚠️ RED, READ ONCE (architecture review, 2026-10-26): a member needing attention was read three ways here (its
    // kind, its critical flag, its pills). It is a red pill on either corner: an alarm (its status the alarm), or a
    // critical device that lost contact (owner, 2026-10-19), its own, a part's or its linked entity's. In use is never red.
    const red = isUrgent(m);
    if (red) anyAlert = true;
    else everyRingAlert = false;
    if (m.kind === "on") anyActive = true;
    if (m.kind === "unavailable" || m.partLost || link === "lost") unavailable = true;
    if (m.fault || link === "fault") fault = true;
    if (m.power === "on") onCount++;
    if (m.active) activeCount++;
    if (m.unavailable) offline++;
  }
  const ringRed = opts.showingDevices ? everyRingAlert : anyAlert;
  return {
    ringRed,
    ringOn: !opts.showingDevices && !ringRed && anyActive,
    anyOn: anyActive,
    unavailable, fault, onCount, activeCount, offline,
  };
}
