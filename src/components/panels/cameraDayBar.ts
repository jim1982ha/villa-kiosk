// src/components/panels/cameraDayBar.ts
// THE CAMERA'S DAY BAR, AS VALUES (architecture review, 2026-12-13: "the camera's bar in its own part"): its history,
// its words and colours, the player look's line and hours, the slice a tap picks, where a picture's moment stands, and
// its height. Three camera features (0670666d1, c912f090c, a311c1671) each changed the history band every device window
// uses; the band (StateTimeline) is the band again, and the bar is drawn by CameraBar.tsx from what this says.
// Pure: tests/oracles/camera_bar.mjs.
//
// ⚠️ THIS BAR'S SUBJECT IS REACHABILITY, so an `unavailable` row is the signal, not noise: the camera's own is what
// "offline" is for, and the motion sensor's stops a sensor that went offline while reading `on` from painting motion for
// the whole outage. Its history is the camera's own reachability layered with its MOTION sensor's on/off (its linked
// entity when that detects presence, BinarySensorClasses.cameraMotionId): offline / online / motion /
// motion-unavailable. It was an inline closure in CameraPanel.tsx, where 2.496.179 painted a lost motion sensor green.

import { contactOf } from "@/utils/deviceHealth";
import type { StateHistoryPoint } from "@/types/ha.types";
import { STATUS_COLOR, type StatusRule } from "@/utils/stateColors";
import { cellAt, cellBackground, type Cell } from "@/utils/timelineCells";
import { villaTime, wallClock } from "@/utils/villaClock";
import { fmtChartStamp, mergeStateHistories } from "./chartUtils";

type CameraBarState = "offline" | "online" | "motion" | "motion-unavailable";

/** The hours the bar spans: its history, and the red marks' pictures a tap can open. */
export const CAMERA_BAR_HOURS = 24;

/** The bar's height (px) and the strip's under it: ⚠️ ONE SUM (it was two files tied by a comment). The buttons beside
 *  the bar are 56 px; a linked sensor's strip (the frame's, BasePanel) takes 16 of them and the gap above it 4 (its
 *  margin, `.camera-status-bar .camera-linked-strip` in 03-panels.css), the bar the rest. */
const CONTROLS_PX = 56;
export const LINKED_STRIP_PX = 16;
export const LINKED_STRIP_GAP_PX = 4;
export const cameraBarPx = (withLinkedStrip: boolean): number =>
  (withLinkedStrip ? CONTROLS_PX - LINKED_STRIP_PX - LINKED_STRIP_GAP_PX : CONTROLS_PX);

/** `online` is the resting state: the camera being fine is not news, so it is neither painted nor listed. */
export const CAMERA_BAR_BASELINE = ["online"];

/** The bar's state at one instant, from each series' state then. */
function cameraBarState(camera: string | undefined, motion: string | undefined, hasMotion: boolean): CameraBarState {
  if (contactOf(camera) === "lost") return "offline";
  if (hasMotion && motion === "on") return "motion";
  // ⚠️ A LOST MOTION SENSOR IS NOT "ONLINE" (2.496.179): it resolved to the
  // camera's resting state and was painted green — an outage of the thing
  // this bar exists to report, shown as all-clear.
  if (hasMotion && contactOf(motion) === "lost") return "motion-unavailable";
  return "online";
}

/** The bar's whole history, from the two raw state histories. */
export function cameraBarHistory(
  camera: readonly StateHistoryPoint[], motion: readonly StateHistoryPoint[] | undefined,
): StateHistoryPoint[] {
  return mergeStateHistories(
    { camera: [...camera], motion: [...(motion ?? [])] },
    (cur) => cameraBarState(cur.camera, cur.motion, motion !== undefined),
  );
}

/** The bar's states, as its tooltip says them: these states are synthesized here. */
const WORDS: Record<string, string> = {
  online: "Online", offline: "Camera unavailable", motion: "Motion", "motion-unavailable": "Motion sensor unavailable",
};
export const cameraBarWords = (s: string): string => WORDS[s] ?? s;

/** The bar's colours, under its device's rule. From the shared vocabulary the "Map colours" legend documents
 *  (STATUS_COLOR). Written out rather than routed through statusKeyFor: these words are SYNTHESIZED here ("offline" is
 *  us failing to reach the camera, while an entity whose STATE is "offline" is a device reporting a fault). Same word,
 *  two vocabularies. */
export const cameraBarColour = (rule: StatusRule) => (s: string): string => (
  // ⚠️ MOTION IS ACTIVE (owner, 2026-11-13: one colour code for every status)
  s === "motion" ? STATUS_COLOR.active
    // the camera unreachable, or its motion part lost: its device's rule (amber for a critical one)
    : s === "offline" || s === "motion-unavailable" ? STATUS_COLOR[rule("unavailable")]
      // a camera up and recording is alive in its usual state: the usual green, never the empty track
      : STATUS_COLOR.usual
);

/** What stands on the player look's line: what the camera SAW. Its own reachability colours the line. */
const raisedOnBar = (s: string): boolean => s === "motion";
const cellRaised = (c: Cell | undefined): boolean => !!c && c.states.some(raisedOnBar);

/** ⚠️ THE VIDEO PLAYER'S LOOK (owner, 2026-12-07, the approved mock-up: "keeping the timeline coloured with the status
 *  colours … use rectangles … as in #1"): a thin line in the colour of each moment, what the camera saw standing on it
 *  as rectangles as wide as they lasted. A run is raised when any state in it is; the line under it keeps its resting
 *  colour. Adjacent cells of the same look are one run. */
export function playerRuns(
  cells: readonly Cell[], colorFor: (s: string) => string,
): { left: number; width: number; bg: string; line: string; up: boolean }[] {
  const out: { left: number; width: number; bg: string; line: string; up: boolean }[] = [];
  for (const c of cells) {
    const up = cellRaised(c);
    const rest = colorFor(c.baseline ?? "");
    const bg = c.states.length ? cellBackground(c.states, colorFor) : rest;
    const line = up ? rest : bg;
    const last = out[out.length - 1];
    if (last && last.bg === bg && last.up === up && last.line === line && Math.abs(last.left + last.width - c.left) < 1e-6) last.width += c.width;
    else out.push({ left: c.left, width: c.width, bg, line, up });
  }
  return out;
}

/** The hours marked under the player look's line: 00h, 06h, 12h, 18h on the villa's clock in the window, as fractions
 *  (0–1) of it. */
export function playerHours(start: number, end: number): { label: string; frac: number }[] {
  const out: { label: string; frac: number }[] = [];
  const w = wallClock(start);
  // the villa's next full hour after the start, then hour by hour
  for (let t = villaTime(w.year, w.month, w.day, w.hour + 1); t <= end; t += 3_600_000) {
    const { hour, minute } = wallClock(t);
    if (minute === 0 && hour % 6 === 0) out.push({ label: `${String(hour).padStart(2, "0")}h`, frac: (t - start) / (end - start) });
  }
  return out;
}

/** What a tap at a fraction (0–1) of the player look's line picks: [from, to) in epoch ms, the slice under it, reaching
 *  back to where its run of raised slices began (one red rectangle, one moment seen: the picture of what the camera saw
 *  then, cameraMarks.markIn); null over bare track.
 *  ⚠️ A FINGER'S REACH (owner, 2026-12-14: "It's hard to click on a red rectangle in the bar"): a tap beside a red
 *  rectangle, within `reach` (a fraction of the line: a fingertip's width), picks the nearest one, as if tapped on it. */
export function pickOnBar(cells: readonly Cell[], frac: number, reach: number): { from: number; to: number } | null {
  let i = cellAt(cells, frac);
  if (i < 0) return null;
  if (!cellRaised(cells[i]) && reach > 0) {
    const at = frac * 100, within = reach * 100;
    let best = -1, bestGap = Infinity;
    cells.forEach((c, k) => {
      if (!cellRaised(c)) return;
      const gap = Math.max(0, c.left - at, at - (c.left + c.width));
      if (gap <= within && gap < bestGap) { best = k; bestGap = gap; }
    });
    if (best >= 0) i = best;
  }
  let first = i;
  while (cellRaised(cells[i]) && first > 0 && cellRaised(cells[first - 1]) && Math.abs(cells[first - 1].to - cells[first].from) < 1) first -= 1;
  return { from: cells[first].from, to: cells[i].to };
}

/** Where a picture's moment stands on the bar, as a fraction (0–1) of the window [start, end], held on the bar at either
 *  end (owner, 2026-12-13: "highlight … what snapshot are we looking at … show the timestamp of the snapshot"). */
export const momentFrac = (at: number, start: number, end: number): number =>
  Math.min(1, Math.max(0, (at - start) / (end - start)));

/** A picture's moment in words, wherever it is said (the bar, the "Seen …" pill, the picture's name): the bar's clock. */
export const momentWords = (at: number): string => fmtChartStamp(at, CAMERA_BAR_HOURS);
