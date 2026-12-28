// src/utils/pushCounts.ts
// How often the villa's reports redraw the page, and how many of those redraws carry no device of the map (owner,
// 2026-12-28: "optimise the memory and CPU usage"): technical sensors (network traffic, power phases) report every
// second, and each batch of reports makes the page's device model again. Counted, not changed: whether holding them back
// is worth it is decided from these. Imports nothing: the store writes it, a `frames` reading carries it.

let mapped: ReadonlySet<string> = new Set();
let pushes = 0, quiet = 0, seenMs = 0, last = 0;
/** Between two batches further apart than this the page was hidden or the villa silent: not time on screen. */
const APART_MS = 10_000;

/** The devices of the map now. */
export function setMapped(ids: Iterable<string>): void { mapped = new Set(ids); }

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
