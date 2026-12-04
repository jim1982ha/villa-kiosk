// src/utils/deviceWake.ts
// ONE "the device just came back — is what we show stale?" signal, and what every reader does with it.
//
// A tablet that slept, an iPhone that roamed Wi-Fi, a tab that was in the
// background: the socket may be dead without an onclose for minutes, and a
// store read an hour ago may be stale. Three browser events say "now is the
// moment to re-check": the tab becoming visible, the window regaining focus,
// and the network coming back.
//
// ⚠️ TWO COPIES WITH DIFFERENT SIGNALS (2.496.196). The HA socket listened
// for visibility + online; the store refresh (config, FM data) for focus +
// visibility. So the stores never re-read when the network returned, and the
// socket never health-checked on focus. One subscription, both callers.
//
// ⚠️ ONE RETURN, ONE OWNER (owner, 2026-12-05: "the connection is taking ages to come back"; architecture review the
// same day). Only the socket and the stores heard the return; the message feeds (announcements, VESTA's messages, the
// conversation, Ask VESTA's readiness) kept their 5 s wait and a read the background had left dead (up to 35 s); a
// store's one read on return, met by a network still waking, waited for its 1 to 5 minute timer; and a return fired
// twice (focus and visible), so every store read twice. Now:
//   onWake        one call per return (a burst of the three events within WAKE_BURST_MS is one), never while hidden
//   lastWake      when the page last came back (a feed retries a failed read at once, once per return)
//   wakeablePause a wait that ends early when the page comes back
//   AFTER_WAKE_MS when a store reads again after a return, in case the first read met a network still waking
// Pure of React; tests/oracles/device_wake.mjs drives it with a fake document and window.

type Unsubscribe = () => void;

/** The three events of one return arrive within this (focus and visibilitychange together, online a moment later). */
export const WAKE_BURST_MS = 300;
/** After a return, a store reads again at these delays: the first read may meet the phone's network still waking. */
export const AFTER_WAKE_MS: readonly number[] = [2000, 8000];

let wokeAt = -Infinity;

/** Call `fn` once each time the page comes back: visible again, focused, or online (the three events of one return,
 *  within WAKE_BURST_MS, are one call). Each subscriber listens itself, so a page (or a check) that replaces its
 *  window's listeners is heard. Nothing is registered where there is no document/window (the oracles). */
export function onWake(fn: () => void): Unsubscribe {
  let called = -Infinity;
  const woke = () => {
    if (typeof document !== "undefined" && document.hidden) return;
    const now = Date.now();
    if (now - wokeAt >= WAKE_BURST_MS) wokeAt = now;
    if (now - called < WAKE_BURST_MS) return;
    called = now;
    fn();
  };
  const doc = typeof document !== "undefined" && typeof document.addEventListener === "function" ? document : null;
  const win = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null;
  doc?.addEventListener("visibilitychange", woke);
  win?.addEventListener("focus", woke);
  win?.addEventListener("online", woke);
  return () => {
    doc?.removeEventListener("visibilitychange", woke);
    win?.removeEventListener("focus", woke);
    win?.removeEventListener("online", woke);
  };
}

/** When the page last came back (Date.now()), as any subscriber heard it; -Infinity before it ever did. */
export const lastWake = (): number => wokeAt;

/** Waits `ms`, or less when `stop` comes first or the page comes back. */
export function wakeablePause(ms: number, stop: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let off: Unsubscribe = () => {};
    const done = () => {
      clearTimeout(t);
      off();
      stop.removeEventListener("abort", done);
      resolve();
    };
    const t = setTimeout(done, ms);
    off = onWake(done);
    stop.addEventListener("abort", done);
  });
}
