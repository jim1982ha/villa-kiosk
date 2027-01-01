// src/components/panels/cameraChrome.ts
//
// When the camera window's controls (the cameras' names, the bar, the buttons: its "chrome") show and hide. The rules
// are pure and take the time as a number, so tests/oracles/camera_chrome.mjs drives them by value; the hook under them
// is the only place that holds a timer.
//
// ── Why this file exists (architecture review 2026-12-13, item 2) ──────────
// The rule was spread over the camera window and the frame around it: a countdown, a show, a hide, a hold, a lookup
// of the picture's element, a tap test, and every new control over the picture had to restart the countdown by hand.
// When that was forgotten the controls went away mid-use (owner, 2026-12-11, of the names row: "each touch or click is
// not taking into account into the timer to display the button, so it disappears until the moment I re-click on the
// video stream itself"). Now a caller says only WHAT was pressed, and that is decided once (`pressedOn`): the picture
// is the element marked `data-chrome-picture`, and anything a person can press inside it (a button, a link) is a
// control. A new button over the picture restarts the countdown with no wiring of its own.

import { useCallback, useEffect, useRef, useState } from "react";
import { LONG_PRESS_MS, TAP_MOVE_TOL_PX } from "@/utils/tapThresholds";

/** How long the controls stay up after the last activity.
 *  ⚠️ 10 s (owner, 2026-10-21: "keep the buttons visible for 10 sec instead of 3 sec"): 2 s left no time to find a
 *  camera's moves, siren and sound before they faded. */
export const CHROME_IDLE_MS = 10_000;

/** A press on the picture is a TAP (and so shows or hides the controls) only if the finger neither travelled nor
 *  lingered: otherwise a pan or pinch of a zoomed feed, or a swipe to the next camera, would flip them on every
 *  gesture. ⚠️ THE SHARED ANSWER, NOT A SECOND ONE: these were 12px/400ms against the 3D villa's 14px/500ms, so the
 *  same finger was a tap there and a drag here. `utils/tapThresholds.ts` is the one place. */
export const TAP_SLOP_PX = TAP_MOVE_TOL_PX;
export const TAP_MAX_MS = LONG_PRESS_MS;

/** What a press landed on: the picture itself (the feed, a motion mark's picture, the spinner), or anything else in the
 *  window (a button over the picture, a camera's name, the bar, the buttons under it). */
export type PressedOn = "picture" | "control";

export type ChromeInput =
  | { kind: "move"; pointer: string }
  | { kind: "down"; pointer: string; on: PressedOn; x: number; y: number }
  | { kind: "up"; pointer: string; on: PressedOn; x: number; y: number }
  | { kind: "cancel" }
  | { kind: "key" }
  /** Something holds the controls up (the mouse over the buttons, a menu or the issue cards open), or lets go. */
  | { kind: "hold"; held: boolean }
  /** Time passed: the countdown may have run out. */
  | { kind: "time" };

export interface ChromeState {
  visible: boolean;
  held: boolean;
  /** When the countdown hides the controls; null while none runs (hidden, or held). */
  hideAt: number | null;
  /** A finger or pen down on the picture, waiting to be read as a tap or not. */
  tap: { x: number; y: number; t: number } | null;
}

/** ⚠️ STARTS HIDDEN, with nothing counting: opening the window shows the picture and nothing else. A first move of the
 *  mouse or tap on the picture brings the controls (an earlier version showed them for a few seconds on every open). */
export const CHROME_START: ChromeState = { visible: false, held: false, hideAt: null, tap: null };

/** Are the controls on screen? A hold keeps them up even when the countdown has run out. */
export const chromeShown = (s: ChromeState): boolean => s.visible || s.held;

/** Show, and restart the countdown unless something holds the controls. */
function bump(s: ChromeState, now: number): ChromeState {
  return { ...s, visible: true, hideAt: s.held ? null : now + CHROME_IDLE_MS };
}

/**
 * The next state after one input at time `now` (ms).
 *
 * MOUSE: movement shows, idling hides, a hold over the buttons freezes the countdown. TOUCH and PEN: a tap on the
 * picture TOGGLES, since a finger has no hover and "any touch shows" left the controls only dismissible by waiting.
 * The keyboard counts like the mouse. ⚠️ A PRESS ON ANY CONTROL RESTARTS THE COUNTDOWN, whatever presses it (owner,
 * 2026-12-11): a touch on a name or a button counted for nothing and the row went away mid-use.
 */
export function chromeNext(s: ChromeState, input: ChromeInput, now: number): ChromeState {
  switch (input.kind) {
    case "move":
      return input.pointer === "mouse" ? bump(s, now) : s;
    case "key":
      return bump(s, now);
    case "down":
      if (input.on === "control") return bump(s, now);
      // a mouse press on the picture does nothing: its movement already showed the controls
      if (input.pointer === "mouse") return s;
      return { ...s, tap: { x: input.x, y: input.y, t: now } };
    case "up": {
      if (input.pointer === "mouse") return s;
      const start = s.tap;
      if (!start) return s;
      const after = { ...s, tap: null };
      // a swipe to the next camera, a pan or a pinch is not a tap: it travelled, or it lingered
      if (input.on !== "picture") return after;
      if (Math.hypot(input.x - start.x, input.y - start.y) > TAP_SLOP_PX) return after;
      if (now - start.t > TAP_MAX_MS) return after;
      return after.visible ? { ...after, visible: false, hideAt: null } : bump(after, now);
    }
    case "cancel":
      return s.tap ? { ...s, tap: null } : s;
    case "hold":
      if (input.held === s.held) return s;
      // holding freezes the countdown; letting go shows and re-arms it
      return input.held ? { ...s, held: true, hideAt: null } : bump({ ...s, held: false }, now);
    case "time":
      return s.hideAt !== null && now >= s.hideAt ? { ...s, visible: false, hideAt: null } : s;
  }
}

/** Marks the picture's element: a press inside it, not on a control of its own, is a press on the picture. */
export const CHROME_PICTURE_ATTR = "data-chrome-picture";
/** What a person can press: inside the picture, a press on one of these is the control's, never the picture's. */
const PRESSABLE = "button, a[href], input, select, textarea, [role='button']";

/** What a press landed on, decided here only. */
function pressedOn(target: EventTarget | null): PressedOn {
  if (!(target instanceof Element)) return "control";
  const picture = target.closest(`[${CHROME_PICTURE_ATTR}]`);
  if (!picture) return "control";
  const pressable = target.closest(PRESSABLE);
  return pressable && picture.contains(pressable) ? "control" : "picture";
}

/**
 * The controls of a window over a full-screen video: `shown`, and what its root element listens to. `held` is
 * whatever holds the controls up; the countdown is this hook's alone.
 */
export function useCameraChrome(held: boolean) {
  const state = useRef(CHROME_START);
  const timer = useRef<number | undefined>(undefined);
  const [shown, setShown] = useState(false);
  const send = useCallback(function send(input: ChromeInput, now = performance.now()) {
    const before = state.current;
    const next = chromeNext(before, input, now);
    if (next === before) return;
    state.current = next;
    setShown(chromeShown(next));
    if (next.hideAt === before.hideAt) return;
    window.clearTimeout(timer.current);
    const at = next.hideAt;
    // fired at the time it was set for, so the clocks of the timer and of performance.now() never disagree
    if (at !== null) timer.current = window.setTimeout(() => send({ kind: "time" }, at), Math.max(0, at - now));
  }, []);
  useEffect(() => { send({ kind: "hold", held }); }, [held, send]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const rootProps = {
    onPointerMove: (e: React.PointerEvent) => send({ kind: "move", pointer: e.pointerType }),
    onPointerDown: (e: React.PointerEvent) =>
      send({ kind: "down", pointer: e.pointerType, on: pressedOn(e.target), x: e.clientX, y: e.clientY }),
    onPointerUp: (e: React.PointerEvent) =>
      send({ kind: "up", pointer: e.pointerType, on: pressedOn(e.target), x: e.clientX, y: e.clientY }),
    onPointerCancel: () => send({ kind: "cancel" }),
    onKeyDown: () => send({ kind: "key" }),
  };
  return { shown, rootProps };
}
