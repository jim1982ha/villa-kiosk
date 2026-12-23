// src/utils/swUpdate.ts
// How a new build reaches the installed app (2.496.256).
//
// The service worker serves the page from its own saved copy (public/sw.js),
// so opening the app no longer waits on the network — and a new build arrives
// as a new WORKER, which the browser installs in the background and then
// leaves WAITING (the worker never skips waiting on its own: seizing a running
// page from the cache holding its chunks once blanked the kiosk). Two moments
// move the page onto it, both followed by an immediate reload:
//
//   * the page STARTS while a new worker is waiting — reopening the app, the
//     wall tablet's 04:00 reload (autoReload): switch at once, before the villa
//     has done any work worth keeping. Without this the wall tablet, which
//     never closes the app, would stay on the old build indefinitely;
//   * a new worker finishes installing while the app is OPEN — the update
//     notice offers it (components/hud/UpdateBanner), and switches on a tap.
//
// The worker parts are passed in, so a check can drive this with
// fakes; the browser's are the default.

import { reopen } from "./reopen";

type Worker = {
  state: string;
  postMessage(message: unknown): void;
  addEventListener(type: "statechange", listener: () => void): void;
};
export type Registration = {
  waiting: Worker | null;
  installing: Worker | null;
  addEventListener(type: "updatefound", listener: () => void): void;
};
/** The one call that asks the server for a newer worker (ServiceWorkerRegistration.update). */
type Checkable = { update(): Promise<unknown> };

/** How often an OPEN app asks whether a new build was published. ⚠️ 2 MIN, WAS 10 (owner, 2026-12-06: "the popup
 *  claiming a new version is available is taking quite some time to appear"): a check is one small request (the
 *  worker script), and the new build then still downloads in the background before the notice shows. */
export const CHECK_EVERY_MS = 2 * 60_000;

/**
 * Keep asking, while the app stays open, whether a new build was published.
 *
 * ⚠️ THE BROWSER ONLY ASKS WHEN THE PAGE LOADS (owner, 2026-10-12: "I need to
 * refresh at least once before seeing the popup"). A worker is re-checked on a
 * navigation, never on a timer, so a wall tablet that never reloads learned of
 * an update only at the next refresh — which is what the notice is there to
 * spare. Every CHECK_EVERY_MS, and each time the app comes back on screen; a
 * new worker found this way installs in the background and whenUpdateReady
 * offers it. Offline (no route to the add-on), a check simply fails, silently.
 *
 * The timer and the "back on screen" hook are passed in (tests drive them);
 * startServiceWorker wraps the browser's — never pass `setInterval` bare.
 */
export function keepCheckingForUpdates(
  reg: Checkable,
  every: (check: () => void, ms: number) => void,
  onShown: (check: () => void) => void,
  ms = CHECK_EVERY_MS,
): void {
  const check = () => { reg.update().catch(() => {}); };
  every(check, ms);
  onShown(check);
}

/** How long to wait for the new worker to activate before reloading anyway:
 *  a reload alone still lands on the new build once the old page is gone. */
const ACTIVATE_TIMEOUT_MS = 4000;

/** Move onto the waiting worker, then reload. Resolves false (doing nothing)
 *  when nothing is waiting. */
export async function switchToWaiting(
  reg: Registration, reload: () => void, timeoutMs = ACTIVATE_TIMEOUT_MS,
): Promise<boolean> {
  const next = reg.waiting;
  if (!next) return false;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    next.addEventListener("statechange", () => {
      if (next.state === "activated") { clearTimeout(timer); resolve(); }
    });
    next.postMessage({ type: "SKIP_WAITING" });
  });
  reload();
  return true;
}

/** Call `ready` once a new worker has finished installing while this page is
 *  controlled by an older one — an update the person can switch to now. The
 *  very first install (no controller yet) is not an update and says nothing. */
export function whenUpdateReady(reg: Registration, controlled: () => boolean, ready: () => void): void {
  const watch = (w: Worker | null) => {
    if (!w) return;
    w.addEventListener("statechange", () => {
      if (w.state === "installed" && controlled()) ready();
    });
  };
  if (reg.waiting && controlled()) ready();
  watch(reg.installing);
  reg.addEventListener("updatefound", () => watch(reg.installing));
}

// ── The page's one update state, for the notice ─────────────────────────────
let readyReg: Registration | null = null;
const listeners = new Set<() => void>();

/** Whether an update is ready to switch to (the notice shows while true). */
export const updateReady = (): boolean => readyReg !== null;

export function subscribeUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The notice's tap: switch to the update now. */
export function applyUpdate(): void {
  if (readyReg) void switchToWaiting(readyReg, reopen);
}

/**
 * Wire the installed app to its service worker: register it, switch at once
 * to an update that is already waiting, and report one that arrives later.
 * Called by main.tsx (never under Home Assistant, where no worker is used).
 *
 * ⚠️ ON A FIRST VISIT, AFTER THE VILLA IS SHOWN (`villaShown`; audit, 2026-12-23): a new worker saves every file of
 * the app (about 2 MB on the wire), and it did so while the same link was still bringing the model. Nothing is lost
 * by waiting: a first worker does not serve the page that installs it. A device that already has one registers at once.
 */
export function startServiceWorker(url: string, villaShown: Promise<unknown> = Promise.resolve()): void {
  const sw = navigator.serviceWorker;
  const controlled = () => !!sw.controller;
  // As early as possible: a waiting worker means the app is about to restart
  // anyway, so it should do so before the villa starts loading.
  void sw.getRegistration().then((reg) => {
    if (reg && reg.waiting && controlled()) void switchToWaiting(reg, reopen);
  }).catch(() => {});
  const register = () => {
    sw.register(url).then((reg) => {
      whenUpdateReady(reg, controlled, () => {
        readyReg = reg;
        listeners.forEach((l) => l());
      });
      keepCheckingForUpdates(
        reg,
        (check, ms) => { window.setInterval(check, ms); },
        (check) => {
          document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
          // also when the window gets focus back and when the network returns (a laptop waking, a tablet's Wi-Fi)
          window.addEventListener("focus", check);
          window.addEventListener("online", check);
        },
      );
    }).catch((err) => {
      console.warn("[SW] registration failed", err);
    });
  };
  window.addEventListener("load", () => { void whenToRegister(controlled(), villaShown).then(register); });
}

/** The longest a first visit waits for its villa: a page left on the passcode still gets its worker. */
export const FIRST_VISIT_WAIT_MS = 60_000;

/** Resolves when the worker may be registered: at once on a device that has one, else once the villa is shown, or
 *  after `limitMs` whatever happens. */
export function whenToRegister(controlled: boolean, villaShown: Promise<unknown>, limitMs = FIRST_VISIT_WAIT_MS): Promise<void> {
  if (controlled) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, limitMs);
    const go = () => { clearTimeout(timer); resolve(); };
    villaShown.then(go, go);
  });
}
