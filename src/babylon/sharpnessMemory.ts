// src/babylon/sharpnessMemory.ts
// What the fair test of sharpness found on this device, kept for its next visits (owner, 2026-12-28: "Remember it: moves
// start soft from the first one, and the test still runs again to correct it"). The test needs the villa left still, and a
// person who opens VESTA to walk never gives it that before the first walk, the slowest of all.
//
// Only an answer that softens is kept, by view ("overview", "first-person"), for the screen it was made on: another
// screen's density is another number of dots. One that finds softer no faster takes the kept one away.
// PURE but for the device's own storage (utils/storedJson: absent and unreadable are "nothing kept").

import { readJson, removeStored, writeJson } from "@/utils/storedJson";
import { clearlyFaster, type TrialResult } from "./resolutionTrial";

export const SHARPNESS_KEY = "villa:sharpness";
interface Kept { dpr: number; views: Record<string, TrialResult> }

const good = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const isResult = (r: unknown): r is TrialResult => {
  const x = r as TrialResult | null;
  return !!x && good(x.sharpMs) && good(x.softMs) && good(x.sharp) && good(x.soft) && x.sharp < x.soft;
};
const isKept = (v: unknown): v is Kept => {
  const x = v as Kept | null;
  return !!x && good(x.dpr) && typeof x.views === "object" && x.views !== null && !Array.isArray(x.views);
};
const read = (dpr: number): Record<string, TrialResult> => {
  const k = readJson(SHARPNESS_KEY, isKept);
  return k && k.dpr === dpr ? Object.fromEntries(Object.entries(k.views).filter(([, r]) => isResult(r))) : {};
};

/** The answers kept for a screen of `dpr`, by view. */
export const keptSharpness = (dpr: number): Map<string, TrialResult> => new Map(Object.entries(read(dpr)));

/** `view` was tested, and its moves are drawn softer or not since: `r` kept when it says softer is faster, the one kept
 *  before left as it is when `r` could not tell, and forgotten when the moves are sharp again. */
export function keepSharpness(dpr: number, view: string, r: TrialResult, softened: boolean): void {
  const views = read(dpr);
  if (!softened) delete views[view]; else if (clearlyFaster(r)) views[view] = r;
  if (Object.keys(views).length) writeJson(SHARPNESS_KEY, { dpr, views } satisfies Kept); else removeStored(SHARPNESS_KEY);
}
