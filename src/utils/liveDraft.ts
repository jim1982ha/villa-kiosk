// src/utils/liveDraft.ts
// The rules of a control whose value FOLLOWS the device until a person takes
// hold of it — a slider, a stepper — as a pure step function, so the Node
// oracles can drive it (the React half is hooks/useLiveDraft.ts).
//
// ⚠️ THE SEND USED TO LIVE IN EACH PANEL, ON `onPointerUp` ONLY (fixed
// 2.496.231). So: a slider moved with the KEYBOARD changed on screen and sent
// nothing; a touch the browser CANCELLED (it became a scroll) left the
// control held forever, no longer following the device; and a REFUSED
// command left the dragged value showing as if it had been applied.

export interface DraftState<T> {
  /** What the control shows. */
  value: T;
  /** The device's last reported value (what a refusal or a cancel returns to). */
  live: T;
  /** A finger (or mouse) is on the control: device updates do not move it. */
  held: boolean;
  /** A move waits to be sent (keys or taps not yet stopped): device updates do not move it either. */
  waiting: boolean;
}

export type DraftEvent<T> =
  | { type: "live"; value: T }        // the device reported
  | { type: "press" }                  // pointer down
  | { type: "move"; value: T }         // the control moved (pointer, keyboard, a stepper's tap)
  | { type: "release" }                // pointer up
  | { type: "cancel" }                 // the browser took the touch over
  | { type: "sent" }                   // the hook sent the shown value
  | { type: "refused" };               // the command for the last value failed

/** What the hook must do after a step: send the value now, send it once the
 *  keys or taps stop (a burst is one command), or nothing. */
type DraftEffect = "send-now" | "send-soon" | null;

export function draftStep<T>(s: DraftState<T>, e: DraftEvent<T>): { state: DraftState<T>; effect: DraftEffect } {
  switch (e.type) {
    case "live":
      // ⚠️ NOT WHILE A MOVE WAITS (owner, 2026-12-06): the answer to the last burst, arriving during the next one,
      // put the target back and the taps since were lost.
      return { state: { ...s, live: e.value, value: s.held || s.waiting ? s.value : e.value }, effect: null };
    case "press":
      return { state: { ...s, held: true }, effect: null };
    case "move":
      // Held: the release sends. Not held: the keyboard or a stepper's tap moved it, sent once they stop.
      return s.held ? { state: { ...s, value: e.value }, effect: null }
        : { state: { ...s, value: e.value, waiting: true }, effect: "send-soon" };
    case "release":
      return s.held ? { state: { ...s, held: false }, effect: "send-now" } : { state: s, effect: null };
    case "cancel":
      // The person did not finish a change: back to the device's value.
      return { state: { ...s, held: false, waiting: false, value: s.live }, effect: null };
    case "sent":
      return { state: { ...s, waiting: false }, effect: null };
    case "refused":
      // a newer value still waiting to be sent stays: it is sent as it is
      return { state: s.held || s.waiting ? s : { ...s, value: s.live }, effect: null };
  }
}
