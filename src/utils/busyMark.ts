// src/utils/busyMark.ts
// What was busy during a reading window, so a `frames` reading names the cause of its longest stall by itself (owner,
// 2026-12-24: a stutter while walking was read as "a stall happened", and its cause, work growing with the villa's
// records, was found only by comparing two installations by hand).
//
// Two sources, both read and cleared where a `frames` window ends (SceneManager.flushFrameSamples):
//   * the page's own marks: busy(name, fn) times one call (two clock reads, nothing per frame) and the window keeps the
//     longest, as `busyName` / `busyMs`. The spans of utils/perfSpans count too (beginSpan's ender notes them here), so a
//     piece of work is timed once;
//   * the browser's: the window's longest long animation frame and its top script (`laf*`), where the browser reports
//     them (Chromium); elsewhere the longest long task's attribution (`longBy`); neither on Safari and Firefox, where
//     only the page's own marks speak.
// Imports nothing: the 3D code and the stores both read it.

/** The longest marked call since the window was last taken. */
let longest: { name: string; ms: number } | null = null;

/** A marked piece of work took `ms`: kept when it is the window's longest. */
export function noteBusy(name: string, ms: number): void {
  if (!longest || ms > longest.ms) longest = { name, ms };
}

/** Run `fn`, timed under `name`. What it returns is returned and what it throws is thrown, timed all the same. */
export function busy<T>(name: string, fn: () => T): T {
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    noteBusy(name, performance.now() - t0);
  }
}

/** A name short enough for a reading and naming no host and no path: an address, wherever it stands in the name, is
 *  said by its file's name alone (`index-a1b2.js`), and by nothing when it ends on no file (a page's own address, whose
 *  last part can be a session's path). */
const NAME_MAX = 60;
const ADDRESS = /[a-z][a-z0-9+.-]*:\/\/[^\s"'\])>]*/gi;
const FILE = /^[\w.-]+\.[a-z0-9]{1,5}$/i;
export function shortName(s: unknown): string | undefined {
  if (typeof s !== "string" || !s) return undefined;
  const noAddress = s.replace(ADDRESS, (address) => {
    const path = address.replace(/^[^:]+:\/\/[^/?#]*/, "").split(/[?#]/)[0];
    const last = path.slice(path.lastIndexOf("/") + 1);
    return FILE.test(last) ? last : "";
  });
  const bare = noAddress.split(/[?#]/)[0];
  const base = bare.includes("/") ? bare.slice(bare.lastIndexOf("/") + 1) : bare;
  return base.slice(0, NAME_MAX) || undefined;
}

/** The window's longest marked work so far, left in place (the `freeze` reading reads it; `frames` takes the window). */
export function busySoFar(): { busyName?: string; busyMs?: number } {
  return { busyName: longest?.name, busyMs: longest ? Math.round(longest.ms * 10) / 10 : undefined };
}

/** What the browser says of one long animation frame (PerformanceLongAnimationFrameTiming, as far as it is read). */
export interface LongFrameEntry {
  startTime: number;
  duration: number;
  styleAndLayoutStart?: number;
  scripts?: ReadonlyArray<{
    duration: number; invokerType?: string; invoker?: string; sourceFunctionName?: string; sourceURL?: string;
  }>;
}

/** The fields a reading carries about its longest long animation frame. */
export interface LongFrameCause {
  /** The frame, start to end. */
  lafMs: number;
  /** Its longest script: how long it ran, what started it (a timer, an event, a promise), on what, the function and
   *  the file's name. Absent when the frame ran no script (the time is the browser's own: style, layout, paint). */
  lafScriptMs?: number;
  lafBy?: string;
  lafAt?: string;
  lafFn?: string;
  lafSrc?: string;
  /** The end of the frame spent on style and layout. */
  lafLayoutMs?: number;
}

const tenth = (x: number) => Math.round(x * 10) / 10;

/** One long animation frame as a reading's fields. Pure. */
export function longFrameCause(e: LongFrameEntry): LongFrameCause {
  let top: NonNullable<LongFrameEntry["scripts"]>[number] | undefined;
  for (const s of e.scripts ?? []) if (!top || s.duration > top.duration) top = s;
  const layout = e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0;
  return {
    lafMs: tenth(e.duration),
    lafScriptMs: top ? tenth(top.duration) : undefined,
    lafBy: shortName(top?.invokerType),
    lafAt: shortName(top?.invoker),
    lafFn: shortName(top?.sourceFunctionName),
    lafSrc: shortName(top?.sourceURL),
    lafLayoutMs: layout > 0 ? tenth(layout) : undefined,
  };
}

let longFrame: LongFrameEntry | null = null;
let longTask: { duration: number; by?: string } | null = null;

/** The browser reported a long animation frame: kept when it is the window's longest. */
export function noteLongFrame(e: LongFrameEntry): void {
  if (!longFrame || e.duration > longFrame.duration) longFrame = e;
}

/** The browser reported a long task and who it lays it on (its attribution's name, else the task's own): kept when it
 *  is the window's longest. Read only where the browser reports no long animation frames. */
export function noteLongTask(duration: number, by: unknown): void {
  if (!longTask || duration > longTask.duration) longTask = { duration, by: shortName(by) };
}

/** What a reading says was busy: every field absent when nothing spoke. */
export type BusyReading = Partial<LongFrameCause> & { busyName?: string; busyMs?: number; longBy?: string };

/** The window that ends here, as a reading's fields; the next one starts empty. */
export function takeBusy(): BusyReading {
  const reading: BusyReading = {
    busyName: longest?.name,
    busyMs: longest ? tenth(longest.ms) : undefined,
    ...(longFrame ? longFrameCause(longFrame) : { longBy: longTask?.by }),
  };
  longest = null; longFrame = null; longTask = null;
  return reading;
}
