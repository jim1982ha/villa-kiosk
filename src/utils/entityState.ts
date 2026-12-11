// src/utils/entityState.ts
// The generic "is this entity on?" / "how many of these are on?" rules,
// shared by anything that needs a coarse cross-domain summary rather than a
// per-domain-precise one (SummaryBar's tiles, the Cockpit page's category
// grid). Extracted from SummaryBar.tsx, which had both first — see there for
// the domain-SPECIFIC summaries (locks, climate averaging, energy) this
// deliberately doesn't attempt; this file is only the generic fallback.

import type { HassEntity } from "@/types/ha.types";
import { TRANSITIONAL_STATES } from "@/utils/stateColors";
import { contactOf, isUnavailable } from "@/utils/deviceHealth";
import { domainOf } from "./entityDomain";

/** A state in a lock's words, for any device drawn as a lock (here since 2026-12-11: words, not a colour). ⚠️ A SWITCH PLACED AS A LOCK READ "UNKNOWN" (review
 *  approved by the owner, 2026-12-07: "a light is what you placed as a light", so a relay placed as a lock is a lock):
 *  it says "on" or "off", no lock word, so the Locks tile said "1 Unknown" and readiness "not reporting" while its
 *  badge drew it open. One rule for every lock-drawn device: "on" is unlocked, "off" locked; anything else as said. */
export function lockState<S extends string | undefined | null>(state: S): S | "unlocked" | "locked" {
  return state === "on" ? "unlocked" : state === "off" ? "locked" : state;
}

/** Where a lock's bolt is, as every reader of a lock asks it: "thrown" (locked — the quiet, secure rest state), "open"
 *  (unlocked, or open: not secured, as the lock itself says), "jammed" (it said so: not secured, the retry stays
 *  offered), "moving" (locking / unlocking: on its way, nobody observed either rest state) or "unknown" (contact lost, or
 *  no value). Never "open" on anything short of the lock saying so.
 *
 *  ⚠️ FIVE ANSWERS (architecture review scan 2, 2026-10-19): the switch (entityState.switchPosition), the summary's
 *  counts (villaSummary), the lock window's header icon, its pill icon and its button each read the raw state their
 *  own way — the header showed an OPEN padlock for a jammed, locking or unavailable lock while the pill beside it
 *  showed a closed one, and the summary counted an "open" lock as neither locked nor unlocked. */
export type LockBolt = "thrown" | "open" | "jammed" | "moving" | "unknown";
export function lockBolt(raw: string | undefined | null): LockBolt {
  const state = lockState(raw);
  if (contactOf(state) !== "ok") return "unknown";
  if (state === "locked") return "thrown";
  if (state === "unlocked" || state === "open") return "open";
  if (state === "jammed") return "jammed";
  return TRANSITIONAL_STATES.has(state as string) ? "moving" : "unknown";
}

export const OFF_STATES = new Set(["off", "unavailable", "unknown", ""]);

/** Where a row's inline switch should sit. ⚠️ THREE ANSWERS, NOT TWO — see
 *  `switchPosition`. */
export type SwitchPosition = "on" | "off" | "unknown";

/**
 * Which way a two-position switch should be thrown for this entity, or that it
 * must not be thrown at all.
 *
 * ⚠️ THE THIRD ANSWER IS THE WHOLE POINT, AND ITS ABSENCE SHIPPED A LIE ABOUT
 * A DOOR. The device-group row computed `isLock ? e.state !== "locked" : …`,
 * and `!== "locked"` is also true for `unavailable`, `unknown` and `jammed`.
 * A lock Home Assistant had lost contact with therefore rendered its switch in
 * the UNLOCKED position, `aria-checked="true"`, announced as "on" — while the
 * same row's text said "Unavailable" and its badge was amber. `stateColors`'
 * own header forbids exactly this, naming the identical past defect: "silently
 * treating 'unavailable' as 'not locked' rendered a lock HA has lost contact
 * with as a confirmed, alarming UNLOCKED".
 *
 * A boolean has nowhere to put "not known", so the caller was forced to invent
 * a position. Returning three answers removes the choice: there is no switch
 * state for `unknown`, so the control is withheld instead of guessed.
 *
 * A lock in MOTION is `unknown` too, deliberately. It is between two rest
 * states and on its way to one of them; asserting either would be a claim
 * nobody observed, and the map already shows the movement through its pose.
 */
export function switchPosition(e: HassEntity | undefined, domain?: string): SwitchPosition {
  if (isUnavailable(e) || e == null) return "unknown";
  const d = domainOf(domain ?? e.entity_id);
  if (d === "lock") {
    const bolt = lockBolt(e.state);                    // the one reading of a lock (lockBolt, above)
    if (bolt === "moving" || bolt === "unknown") return "unknown";
    // ⚠️ `jammed` IS NOT `unknown`, AND THE DIFFERENCE IS WHETHER ANYTHING WAS
    // OBSERVED. A jammed lock reported its state: the bolt did not throw, so
    // the door is definitely NOT secured, and falling through to "on" says
    // exactly that. Withholding the switch would also withhold the retry,
    // which is the one thing a person wants at a jammed door. `unavailable`
    // is the opposite case — nothing was observed at all, so there is nothing
    // to put on a switch.
    // Inverted on purpose: the switch reads "unlocked = on", because that is
    // the state a person acts on. `locked` is the quiet, secure rest state.
    return bolt === "thrown" ? "off" : "on";
  }
  return OFF_STATES.has(e.state) ? "off" : "on";
}

// `isOn` (anything not off/unavailable/unknown) is GONE (2.496.229): it
// counted a locked lock, a closed blind and a sensor reading as "on". "Is this
// device active" is config/activeDevices.isActive.

/** The ONE phrasing every "how many of these are on?" summary uses:
 *    all on   -> "All On"      none on -> "All Off"
 *    some on  -> "3 On"        single  -> plain "On" / "Off"
 *
 *  Written once because these are read side by side and any drift between
 *  them looks like a bug: AC saying a bare "Off" while Lights right next to
 *  it says "All Off" for the identical situation. A single device says just
 *  "On"/"Off" — "All Off" for one AC unit would be odd. */
export function onOffSummary(onCount: number, total: number): string {
  if (total === 0) return "None";
  if (onCount === 0) return total === 1 ? "Off" : "All Off";
  if (onCount === total) return total === 1 ? "On" : "All On";
  return `${onCount} On`;
}
