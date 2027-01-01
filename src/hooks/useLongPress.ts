// src/hooks/useLongPress.ts
// Press-and-hold on a DOM element, as reusable props: the Facility rows' erase gate (useSuperadminDelete), a
// deliberately slower hold on a role="button" row. A BUTTON WITH A TAP AND A HOLD IS NOT THIS: it is the one press
// reader, hooks/useTapOrHold (architecture review, 2026-12-07).
//
// The HUD hand-rolled this twice (category icons, floor buttons) with
// its own timers and its own idea of how far a finger may drift. This exists so
// the next place that needs it — starting with the superadmin delete gate on
// Facility rows — does not become a third copy with slightly different
// behaviour. Both are gone: the category icons moved onto this, and the
// rooms hold left the floor buttons for the Rooms button, which uses this.
//
// Deliberate details:
//   * pointer events, so one path covers touch, mouse and pen;
//   * a movement threshold, so SCROLLING a list never fires the action — on a
//     phone the whole Facility screen is a scroller, and a long-press that
//     triggers mid-flick would be worse than no gesture at all;
//   * cancel on pointercancel/leave, which is what the browser sends when it
//     decides the gesture became a scroll;
//   * keyboard parity via Enter/Space held down, so the capability is not
//     mouse-and-finger only.

import { useCallback, useEffect, useRef } from "react";
import { HOLD_MS_DESTRUCTIVE, HOLD_SCROLL_TOL_PX } from "@/utils/tapThresholds";

// Every hold's timing is in utils/tapThresholds.ts, one table (2.496.252).
// It is the DESTRUCTIVE hold, because the gate this hook is for should not be
// easy to trip.

export interface LongPressHandlers {
  /** Swallows the click the browser fires after a completed hold. Without it
   *  a row that is BOTH tappable (open it) and holdable (erase it) would run
   *  its tap action the moment the hold's own dialog appeared. Call this
   *  first in your own onClick and bail if it returns true. */
  consumeClick: () => boolean;
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerUp: () => void;
  onPointerLeave: () => void;
  onPointerCancel: () => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  onKeyUp: () => void;
}

/** @param onLongPress fired once, when the hold completes. */
export function useLongPress(
  onLongPress: () => void,
): LongPressHandlers {
  const holdMs = HOLD_MS_DESTRUCTIVE;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  /** Set when a hold completes, cleared by the click that follows it. */
  const justFired = useRef(false);

  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  }, []);
  // a press that takes its row away (its form opens in its place) is over: no key or finger lifts on it any more
  useEffect(() => cancel, [cancel]);

  const start = useCallback((x: number, y: number) => {
    cancel();
    origin.current = { x, y };
    timer.current = setTimeout(() => {
      timer.current = null;
      origin.current = null;
      justFired.current = true;
      onLongPress();
    }, holdMs);
  }, [cancel, onLongPress, holdMs]);

  return {
    consumeClick: () => {
      if (!justFired.current) return false;
      justFired.current = false;
      return true;
    },
    // a press in a dialog the row asked from is not on the row (React hands it on: common/DialogLayer)
    onPointerDown: (e) => { if (e.currentTarget.contains(e.target as Node)) start(e.clientX, e.clientY); },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onPointerMove: (e) => {
      const from = origin.current;
      if (!from) return;
      if (Math.abs(e.clientX - from.x) > HOLD_SCROLL_TOL_PX
        || Math.abs(e.clientY - from.y) > HOLD_SCROLL_TOL_PX) cancel();
    },
    // Holding Enter/Space auto-repeats, so ignore the repeats and let the
    // first press start the same timer a finger would.
    onKeyDown: (e) => {
      if (e.repeat) return;
      if (e.target !== e.currentTarget) return;     // a button inside the row: its own press, never the row's hold
      if (e.key !== " " && e.key !== "Enter") return;
      start(0, 0);
    },
    onKeyUp: cancel,
  };
}
