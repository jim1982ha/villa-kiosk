// src/utils/pushCounts.ts
// How often the villa's reports redraw the page, and how many of those redraws carry no device of the map (owner,
// 2026-12-28: "optimise the memory and CPU usage"): technical sensors (network traffic, power phases) report every
// second, and each batch of reports makes the page's device model again: 81 of 102 on his Mac carried no device of the
// map. The sensors' figures among those wait (canWait); every batch is still counted, for a `frames` reading to carry.

import { isFigure } from "./pushBatch";

let mapped: ReadonlySet<string> = new Set();
let pushes = 0, quiet = 0, seenMs = 0, last = 0;
/** Between two batches further apart than this the page was hidden or the villa silent: not time on screen. */
const APART_MS = 10_000;

/** The devices of the map now. */
export function setMapped(ids: Iterable<string>): void { mapped = new Set(ids); }

/**
 * Whether React may be told of this report a little later (PushBatch PATIENT_MS): one more reading of a sensor the map
 * does not show. ⚠️ ONLY A SENSOR'S FIGURE AFTER ANOTHER FIGURE: a word (on, open, locked, unavailable) is news, and a
 * figure a person sets (a slider's `number`) answers the finger. Before the map is read, nothing waits.
 */
export const canWait = (id: string, was: string | undefined, now: string): boolean =>
  mapped.size > 0 && !mapped.has(id) && id.startsWith("sensor.") && isFigure(was) && isFigure(now);

/** One batch of reports reached the page at `now`. */
export function notePush(ids: Iterable<string>, now: number): void {
  if (!mapped.size) return;                 // the map not read yet: every batch would look like none of its devices
  pushes += 1;
  let any = false;
  for (const id of ids) if (mapped.has(id)) { any = true; break; }
  if (!any) quiet += 1;
  if (last && now - last <= APART_MS) seenMs += now - last;
  last = now;
}

/** For a reading: absent until a batch came. */
export function pushCounts(): { pushes?: number; pushQuiet?: number; pushMin?: number } {
  return pushes ? { pushes, pushQuiet: quiet, pushMin: Math.round(seenMs / 6000) / 10 } : {};
}
