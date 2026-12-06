// src/utils/lazyReloading.ts
// React's `lazy`, for a file of this build fetched the first time it is shown (the 3D view, the pictures, Settings,
// the Cockpit…).
//
// ⚠️ A PAGE LEFT OPEN ACROSS AN UPDATE ASKS FOR FILES THAT ARE GONE: each build names its files by their content, and
// the add-on serves only the new build's. The import fails and the page's error screen ("Something went wrong") was
// the answer, on a screen that only needed opening again. A failed import now reopens the page once (reopen: when
// nothing is open, never over unsent work), which reads the new build. The flag keeps it to once per tab: a file
// that fails again after that is a real fault, and the error screen shows it. A successful import clears it, so the
// next update gets its own reopen.

import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import { reopen } from "./reopen";

const REOPENED_KEY = "vk-reopened-for-missing-file";

/** Mark this tab as reopened for a missing file; false where the browser keeps no session storage. */
function markReopened(): boolean {
  try {
    if (sessionStorage.getItem(REOPENED_KEY) !== null) return false;
    sessionStorage.setItem(REOPENED_KEY, "1");
    return true;
  } catch {
    // ⚠️ NO STORAGE, NO REOPEN: with nothing to remember it by, a file that is really broken would reopen forever.
    return false;
  }
}
function clearReopened(): void {
  try { sessionStorage.removeItem(REOPENED_KEY); } catch { /* nothing kept, nothing to clear */ }
}

export function lazyReloading<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(() =>
    load().then(
      (mod) => { clearReopened(); return mod; },
      (e: unknown) => {
        if (markReopened()) reopen();
        throw e;
      },
    ),
  );
}
