// src/components/hud/useTapOrHold.ts
// A button that is a tap or a hold (the Rooms button, the Rooms ring's floor chips): the screen's half of the press,
// once. It times the hold (useLongPress: the HUD hold time, a finger's drift tolerance, Enter or Space held) and
// reports each step as a roomRing PressEvent; what the press then does is the caller's reducer's (roomRing.ringStep).
//
// ⚠️ IT WAS WRITTEN TWICE (architecture review, 2026-12-06): the Rooms button's pointer, Enter, Space and click wiring
// in HUD, the floor chips' in RadialRoomMenu, each with its own idea of the hold's end.

import { useRef } from "react";
import { useLongPress, HOLD_MS_HUD } from "@/hooks/useLongPress";
import type { PressEvent } from "./roomRing";

export interface TapOrHoldOptions {
  /** Let go is the button's CLICK, not its pointerup (the Rooms button: the press that opens the ring is over before it
   *  shows, and a finger's pointerleave after its pointerup is not a slide off). A click no pointer made (assistive
   *  technology) is a let go too. */
  letGoOnClick?: boolean;
  /** The press is the button's alone (a chip over the ring's backdrop, which closes on a pointerdown). */
  own?: boolean;
}

const isPressKey = (k: string) => k === "Enter" || k === " ";

/** `press(report)`: the props of one button, its steps reported to `report` (the hold time to the last one pressed). */
export function useTapOrHold({ letGoOnClick = false, own = false }: TapOrHoldOptions = {}) {
  const last = useRef<((p: PressEvent) => void) | null>(null);
  const hold = useLongPress(() => last.current?.({ type: "holdTime" }), { holdMs: HOLD_MS_HUD });
  const down = (report: (p: PressEvent) => void, keyed: boolean) => {
    last.current = report;
    report({ type: "down", keyed });
  };
  return (report: (p: PressEvent) => void) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (own) e.stopPropagation();
      if (e.button !== 0) return;
      hold.onPointerDown(e);
      down(report, false);
    },
    onPointerMove: hold.onPointerMove,
    onPointerUp: () => { hold.onPointerUp(); if (!letGoOnClick) report({ type: "up", keyed: false }); },
    onPointerLeave: () => { hold.onPointerLeave(); if (!letGoOnClick) report({ type: "off" }); },
    onPointerCancel: () => { hold.onPointerCancel(); if (!letGoOnClick) report({ type: "off" }); },
    // the press is timed on the keys: no click of the browser's own on Enter, nor on Space's release
    onKeyDown: (e: React.KeyboardEvent) => {
      if (!isPressKey(e.key)) return;
      e.preventDefault();
      if (own) e.stopPropagation();
      if (e.repeat) return;
      hold.onKeyDown(e);
      down(report, true);
    },
    onKeyUp: (e: React.KeyboardEvent) => {
      if (!isPressKey(e.key)) return;
      e.preventDefault();
      hold.onKeyUp();
      report({ type: "up", keyed: true });
    },
    ...(letGoOnClick ? { onClick: () => report({ type: "up", keyed: false }) } : {}),
  });
}
