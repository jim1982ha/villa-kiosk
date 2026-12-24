// src/utils/viewPrefs.ts
// Per-device view preferences kept in localStorage: the saved overview camera
// pose and whether the first-run tips were seen. Split out of utils/storage.ts
// (round 10, 2.496.162).

import { readJson, readString, writeJson, writeString } from "./storedJson";
import { storageWorks } from "@/utils/storedJson";
// ── Per-device overview camera default ──────────────────────────────────────
// Deliberately NOT part of AppConfig, which is shared across devices: the
// whole reason a saved overview pose is needed is that different devices (a
// wall tablet vs. a phone in portrait) need different framing for the same
// villa. Keeping it in its own localStorage key means it always reflects
// THIS device/browser's own screen.

// ── First-run tips ───────────────────────────────────────────────────────────
// The icon-only HUD chrome plus several tap/long-press gestures (Rooms button,
// the overview "save default view" anchor) have no discovery path for someone
// using the kiosk for the first time — hover tooltips explain them, but never
// reach a touchscreen. FirstRunTips shows a one-time card covering both, gated
// per-BROWSER (not per-profile): whichever profile is first to log in on a
// given kiosk/device sees it, and it never reappears there afterward, even for
// a different profile signing in later (a guest apart: below). Simple default; villa staff can reset
// it (along with everything else per-device) by clearing site data.

const FIRST_RUN_TIPS_KEY = "villa-kiosk:first-run-tips-seen";

export function hasSeenFirstRunTips(): boolean {
  // Storage disabled reads as SEEN — don't show a tips card that can never be
  // dismissed-and-remembered. (readString is null for both absent and
  // disabled, so the write is probed instead.)
  return readString(FIRST_RUN_TIPS_KEY) === "1" || !storageWorks();
}

export function markFirstRunTipsSeen(): void {
  writeString(FIRST_RUN_TIPS_KEY, "1");
}

// ⚠️ A GUEST IS SHOWN THE TIPS AT EACH SIGN-IN (owner, 2026-12-06: "a guest's first minute teaches the tasks"): a
// villa's guests change, and the device's one-time mark was spent by whoever signed in first. Until a guest ticks
// "Don't show again", kept for this device. Storage disabled reads as off, as above: a card that can never be turned
// off is not shown. "This sign-in" is the tab's own (sessionStorage, like the signed-in profile itself), so a reload
// is not a new sign-in.
const GUEST_TIPS_OFF_KEY = "villa-kiosk:guest-tips-off";
const GUEST_TIPS_SHOWN_KEY = "villa-kiosk:guest-tips-shown";

export function guestTipsOff(): boolean {
  return readString(GUEST_TIPS_OFF_KEY) === "1" || !storageWorks();
}

export function turnGuestTipsOff(): void {
  writeString(GUEST_TIPS_OFF_KEY, "1");
}

/** Whether this sign-in already showed a guest the tips; `shown` records it (true) or forgets it (false: signed out). */
export function guestTipsShownThisSignIn(shown?: boolean): boolean {
  try {
    if (shown === true) sessionStorage.setItem(GUEST_TIPS_SHOWN_KEY, "1");
    else if (shown === false) sessionStorage.removeItem(GUEST_TIPS_SHOWN_KEY);
    return sessionStorage.getItem(GUEST_TIPS_SHOWN_KEY) === "1";
  } catch { return false; }
}

const OVERVIEW_VIEW_KEY = "villa-kiosk:overview-view";

interface OverviewViewSnapshot {
  alpha: number;
  beta: number;
  radius: number;
  targetX: number;
  targetY: number;
  targetZ: number;
}

export function saveOverviewView(view: OverviewViewSnapshot): void {
  if (!writeJson(OVERVIEW_VIEW_KEY, view)) console.error("[storage] failed to save overview view");
}

export function loadOverviewView(): OverviewViewSnapshot | null {
  return readJson<OverviewViewSnapshot>(OVERVIEW_VIEW_KEY, (v): v is OverviewViewSnapshot =>
    typeof v === "object" && v !== null && ["alpha", "beta", "radius", "targetX", "targetY", "targetZ"].every((k) => Number.isFinite((v as Record<string, unknown>)[k])));
}

// ── How every chart's axis is fitted ────────────────────────────────────────
// ⚠️ A TREND READS FROM 0 (owner, 2026-10-26: "show the 0 in the Y axis … so it is easier to read trends charts";
// opening from 0, one tap on any chart's Y axis fits every chart, and back): a battery that went from 40 to 91 % read
// as a cliff on a 40-90 axis. Two fits, one per tablet for every line chart: "zero" holds 0 (its top for negative
// readings), "fitted" fits the values, or a range filter's limits when one is set (chartGeometry). Absent (or no
// storage): from 0.
// The key keeps its name and its values: "1" was "from 0", "0" was "zoomed to the values", which is "fitted" with no
// range set, so a tablet's choice reads the same as before.

const CHART_FIT_KEY = "villa-kiosk:charts-from-zero";
const chartFitListeners = new Set<() => void>();

export type ChartFit = "zero" | "fitted";
let chartFitNow: ChartFit | null = null;

/** The fit a stored value means: "0" fitted, anything else (absent: "1" or nothing) from 0. */
export function fitOfStored(v: string | null): ChartFit {
  return v === "0" ? "fitted" : "zero";
}

/** How every line chart's y-axis is fitted on this tablet: from 0 (the default), or fitted. */
export function chartFit(): ChartFit {
  if (chartFitNow === null) chartFitNow = fitOfStored(readString(CHART_FIT_KEY));
  return chartFitNow;
}

/** Sets it for every chart on this tablet, and tells each chart shown now. */
export function setChartFit(fit: ChartFit): void {
  chartFitNow = fit;
  writeString(CHART_FIT_KEY, fit === "zero" ? "1" : "0");
  chartFitListeners.forEach((l) => l());
}

/** What a tap on a line chart's axis numbers or its fit mark does: "from 0" and "fitted" swap, for every chart. */
export function toggleChartFit(): void {
  setChartFit(chartFit() === "zero" ? "fitted" : "zero");
}

/** Calls `listener` whenever it changes; returns the unsubscribe (useSyncExternalStore's shape). */
export function onChartFit(listener: () => void): () => void {
  chartFitListeners.add(listener);
  return () => { chartFitListeners.delete(listener); };
}

const CAMERA_FIT_KEY = "villa-kiosk:camera-fit";

/** Whether a camera's picture is fitted to its view on this device (scaled up as large as the view allows, its shape
 *  kept), or shown at its own size, never larger (the default). The camera window's "Fit to screen" button. */
export function cameraFitsView(): boolean {
  return readString(CAMERA_FIT_KEY) === "1";
}

export function setCameraFitsView(fit: boolean): void {
  writeString(CAMERA_FIT_KEY, fit ? "1" : "0");
}

const LAST_CAMERA_KEY = "villa-kiosk:last-camera";

/** The camera last watched on this device: marked in the bottom bar's Cameras list (panelRules.cameraMenu). */
export function lastCamera(): string | null {
  return readString(LAST_CAMERA_KEY);
}

export function setLastCamera(entityId: string): void {
  if (readString(LAST_CAMERA_KEY) !== entityId) writeString(LAST_CAMERA_KEY, entityId);
}

const FEED_SHAPES_KEY = "villa-kiosk:camera-shapes";
const isShapes = (v: unknown): v is Record<string, number> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The shape (width over height) of a camera's live video, as this device last played it; null when it never did. Its
 *  saved pictures are drawn in it (CameraPanel): a camera may hand a still squeezed, and the video may not be playing. */
export function feedShape(cameraId: string): number | null {
  const shape = readJson<Record<string, number>>(FEED_SHAPES_KEY, isShapes)?.[cameraId];
  return typeof shape === "number" && Number.isFinite(shape) && shape > 0 ? shape : null;
}

export function rememberFeedShape(cameraId: string, width: number, height: number): void {
  if (!(width > 0 && height > 0) || feedShape(cameraId) === width / height) return;
  writeJson(FEED_SHAPES_KEY, { ...readJson<Record<string, number>>(FEED_SHAPES_KEY, isShapes), [cameraId]: width / height });
}
