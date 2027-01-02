// src/hooks/useBackToClose.ts
// Make Android's BACK button dismiss the surface on top instead of leaving the
// app. The behaviour — the stack, the history reconciliation, why it is a
// stack and why history is reconciled rather than pushed inline — is
// hooks/backStack.ts; this is its React face and the app's one instance.

import { useEffect, useRef } from "react";
import { browserPort, createBackStack } from "./backStack";
import { anyDialogUnsaved } from "@/config/pendingEdits";
import { anyFormTyped } from "./openForms";
import type { AppConfig } from "@/config/AppConfig";

const backStack = createBackStack(browserPort);

/**
 * Dismiss the surface on top — THE definition of "what does a dismiss gesture
 * dismiss", for every gesture that means it (Back, and Escape via useModalA11y).
 * @returns false when nothing is registered, so a caller can fall through.
 */
export const dismissTop = (): boolean => backStack.dismissTop();

/**
 * Is ANY surface open — a dialog, a panel, a sheet or a menu? The stack every
 * dismissable surface registers on answers it, so there is one list and not a
 * second, hand-kept one to fall behind (2.496.192).
 */
export const overlayOpen = (): boolean => backStack.overlayOpen();

/** Run `fn` once every surface is closed and history is back at the villa (backStack whenClosed): a reload asked
 *  while a window closes would be cancelled by the close's own step back. */
export const whenAllClosed = (fn: () => void): void => backStack.whenClosed(fn);

/** Close every open window, top first, the way Back would (a window opened over another can reopen the one beneath
 *  as it closes: Advanced Settings goes back to Settings), one per task, at most `max`. Only for windows holding
 *  nothing unsaved: each close is the window's own Cancel. */
export function closeAllWindows(max = 6): void {
  if (max <= 0 || !backStack.dismissTop()) return;
  setTimeout(() => closeAllWindows(max - 1), 0);
}

/** What a person's "show me VESTA afresh" closes on its way: every window, as closeAllWindows, unless one holds a change
 *  still waiting for Save or a form with something typed in it, which stays open (each close is the window's Cancel). False when it kept them open.
 *  ⚠️ ONE RULE FOR EVERY SUCH TAP (owner, 2026-12-07: the "new version" notice "is not clickable" with a menu open): the
 *  update tap asked reopen, which waits for every window to close, so with a menu open the tap did nothing visible;
 *  Upload Model already closed them first. Both now ask here. */
export function closeWindowsForFreshView(config: AppConfig): boolean {
  if (anyDialogUnsaved(config) || anyFormTyped()) return false;
  closeAllWindows();
  return true;
}

/**
 * Swallow one back press to close this surface.
 *
 * Add it to any overlay that should be dismissed by Back rather than have Back
 * leave the app — one line, no markup, no coordination with anything else on
 * screen.
 *
 * `onClose` is called THROUGH a ref, deliberately. Registering it as an effect
 * dependency would push a history entry every time the handler's identity
 * changed — a back press per render — while capturing it once would leave the
 * surface closing through a handler from its first render. The indirection is
 * what lets the registration happen exactly once and still run current code.
 *
 * @param active  Pass false to register nothing (a surface that is mounted but
 *                not currently the thing Back should dismiss).
 */
export function useBackToClose(onClose: () => void, active = true): void {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    if (!active) return;
    return backStack.register(() => latest.current());
  }, [active]);
}

