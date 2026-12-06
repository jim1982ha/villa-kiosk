// src/hooks/useTapOrHold.ts
// THE ONE PRESS READER: a button that does one thing on a tap and another on a hold (the Rooms button and its floor
// chips, the top bar's family buttons, the home icon, the villa pictures' badges, cells and chips). A finger, a mouse,
// OK (Enter) or Space down on it starts the press; held LONG_PRESS_MS it is a hold; let go before, a tap; slid off,
// drifted past HOLD_SCROLL_TOL_PX, or taken by the browser (a scroll), nothing. A click no pointer nor key made
// (assistive technology) is a tap. Its callers say only what a tap and a hold do (`press.acts`), or take each step of
// the press (`press(report)`: the Rooms ring, whose reducer roomRing.ringStep decides).
//
// ⚠️ IT WAS WIRED FOUR WAYS (architecture review, 2026-12-07: "On every button with a tap and a hold, a finger, a
// mouse, OK or Space all tap and hold alike, with one hold time"): the family buttons and the home icon armed the hold
// on Space only, so OK held on a TV remote toggled the family and jumped home instead of listing it and saving the
// view; the pictures timed Enter with a timer of their own; 0.48s on the top bar, 0.5s on the map and the pictures.
// The keys are timed here, both of them: their own click is kept from the button (Enter's comes on its keydown).
//
// Pure under the hook: `pressReader` takes its clock, so tests/oracles/tap_or_hold.mjs plays presses through the same
// props a button gets.

import { useEffect, useState } from "react";
import { HOLD_SCROLL_TOL_PX, LONG_PRESS_MS } from "@/utils/tapThresholds";

/** One press, as the button reports it: a finger, a mouse button or Enter/Space down on it (`keyed`: a key); the hold
 *  time reached, the press still on it; let go on it; slid off it (drifted, or the browser took the press). */
export type PressEvent =
  | { type: "down"; keyed: boolean } | { type: "holdTime" } | { type: "up"; keyed: boolean } | { type: "off" };

export interface TapOrHoldOptions {
  /** Let go is the button's CLICK, not its pointerup (the Rooms button: the press that opens the ring is over before it
   *  shows, and a finger's pointerleave after its pointerup is not a slide off). */
  letGoOnClick?: boolean;
  /** The press is the button's alone (a chip over the ring's backdrop, which closes on a pointerdown). */
  own?: boolean;
}

/** The clock the reader times holds with: the page's timers, or a check's. ⚠️ Called, never stored browser functions
 *  (kiosk-code: "Node green, browser dead"). */
export interface PressClock {
  after: (ms: number, fn: () => void) => unknown;
  cancel: (timer: unknown) => void;
}

/** What a tap and a hold do. */
export interface TapOrHoldActs { tap: () => void; hold: () => void }

/** A button's props (spread them onto it; a handler of the caller's own goes after, calling the one it replaces). */
export interface PressProps {
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: (e: React.PointerEvent) => void;
  onPointerLeave: (e: React.PointerEvent) => void;
  onPointerCancel: (e: React.PointerEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  onKeyUp: (e: React.KeyboardEvent) => void;
  onClick: (e: React.MouseEvent) => void;
}

export interface PressReader {
  /** The props of one button, its steps reported to `report` (the hold time to the last one pressed). */
  (report: (p: PressEvent) => void): PressProps;
  /** The props of one button that does `tap` on a tap and `hold` when the hold time is reached. */
  acts: (acts: TapOrHoldActs) => PressProps;
  /** Forget the press in progress (the button gone). */
  stop: () => void;
}

const isPressKey = (k: string) => k === "Enter" || k === " ";

/** One reader for one button, or for a row of them pressed one at a time (the family buttons). */
export function pressReader({ letGoOnClick = false, own = false }: TapOrHoldOptions, clock: PressClock): PressReader {
  let report: ((p: PressEvent) => void) | null = null;
  let on: EventTarget | null = null;
  let timer: unknown;
  let origin: { x: number; y: number } | null = null;
  let pressing = false;
  let held = false;
  /** the pointer was lifted, the press waiting for its click (letGoOnClick) */
  let lifted = false;

  const unTime = () => {
    if (timer !== undefined) clock.cancel(timer);
    timer = undefined;
  };
  const begin = (r: (p: PressEvent) => void, target: EventTarget | null, keyed: boolean, at: { x: number; y: number } | null) => {
    unTime();
    report = r; on = target; origin = at; pressing = true; held = false; lifted = false;
    timer = clock.after(LONG_PRESS_MS, () => {
      timer = undefined;
      if (!pressing) return;
      held = true;
      report?.({ type: "holdTime" });
    });
    r({ type: "down", keyed });
  };
  const end = () => { unTime(); pressing = false; origin = null; };
  const letGo = (target: EventTarget | null, keyed: boolean) => {
    if (!pressing || target !== on) return;
    end();
    report?.({ type: "up", keyed });
  };
  const slideOff = () => {
    if (!pressing) return;
    end();
    report?.({ type: "off" });
  };

  const press = ((r: (p: PressEvent) => void): PressProps => ({
    onPointerDown: (e) => {
      if (own) e.stopPropagation();
      if (e.button !== 0) return;
      begin(r, e.currentTarget, false, { x: e.clientX, y: e.clientY });
    },
    onPointerMove: (e) => {
      if (!origin || lifted) return;
      if (Math.abs(e.clientX - origin.x) > HOLD_SCROLL_TOL_PX || Math.abs(e.clientY - origin.y) > HOLD_SCROLL_TOL_PX) slideOff();
    },
    onPointerUp: (e) => {
      if (!letGoOnClick) { letGo(e.currentTarget, false); return; }
      if (pressing) { unTime(); lifted = true; }
    },
    onPointerLeave: () => { if (!lifted) slideOff(); },
    onPointerCancel: () => { if (!lifted) slideOff(); },
    // the press is timed on the keys: no click of the browser's own on Enter, nor on Space's release
    onKeyDown: (e) => {
      if (!isPressKey(e.key)) return;
      e.preventDefault();
      if (own) e.stopPropagation();
      if (e.repeat) return;
      begin(r, e.currentTarget, true, null);
    },
    onKeyUp: (e) => {
      if (!isPressKey(e.key)) return;
      e.preventDefault();
      letGo(e.currentTarget, true);
    },
    onClick: (e) => {
      if (letGoOnClick && pressing && lifted) { letGo(e.currentTarget, false); return; }
      // a click no pointer nor key made (assistive technology): a tap
      if (e.detail === 0 && !pressing) { begin(r, e.currentTarget, false, null); letGo(e.currentTarget, false); }
    },
  })) as PressReader;
  press.acts = ({ tap, hold }) => press((p) => {
    if (p.type === "holdTime") hold();
    else if (p.type === "up" && !held) tap();
  });
  press.stop = end;
  return press;
}

const PAGE_CLOCK: PressClock = {
  after: (ms, fn) => setTimeout(fn, ms),
  cancel: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

/** The press reader of a component's button (or row of buttons): `press(report)` or `press.acts({ tap, hold })`. */
export function useTapOrHold(options: TapOrHoldOptions = {}): PressReader {
  const [press] = useState(() => pressReader(options, PAGE_CLOCK));
  useEffect(() => press.stop, [press]);
  return press;
}
