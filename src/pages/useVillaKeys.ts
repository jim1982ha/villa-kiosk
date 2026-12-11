// src/pages/useVillaKeys.ts
// The villa view's own keys, on a laptop or a TV: Escape leaves walking, "/" opens Search. Each only when nothing
// else takes the key (no window open, no field focused: `free`); the rules are by value (tests/oracles/scene_bridge.mjs).

import { useEffect, useRef } from "react";
import { overlayOpen } from "@/hooks/useBackToClose";
import { keyIsForCamera } from "@/babylon/overviewKeys";

export interface KeyPress { key: string; repeat: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }

/** ⚠️ ESCAPE LEAVES FPS MODE (owner, 2026-11-12), back to the overview, only when nothing is open. `free` is asked
 *  last, and only for this key. */
export function leavesWalk(k: KeyPress, free: () => boolean): boolean {
  return k.key === "Escape" && !k.repeat && free();
}

/** ⚠️ "/" OPENS SEARCH (owner, 2026-12-06), only when no window is open and no field has the key; never with a
 *  modifier held. `free` is asked last, and only for this key. */
export function opensSearch(k: KeyPress, free: () => boolean): boolean {
  return k.key === "/" && !k.repeat && !k.ctrlKey && !k.metaKey && !k.altKey && free();
}

/** No window, menu or field takes the key (useBackToClose's stack, then the key's own target). */
const freeFor = (e: KeyboardEvent) => () => !overlayOpen() && keyIsForCamera(e);

export function useVillaKeys({ walking, leaveWalk, openSearch }: {
  /** first-person walking: Escape is listened to only then */
  walking: boolean;
  leaveWalk: () => void;
  openSearch: () => void;
}): void {
  // Escape is read FIRST (window, capture) so a window, menu or field the press is for still takes it, and is not
  // counted closed before this looks.
  useEffect(() => {
    if (!walking) return;
    const onKey = (e: KeyboardEvent) => { if (leavesWalk(e, freeFor(e))) leaveWalk(); };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [walking, leaveWalk]);

  const search = useRef(openSearch);
  search.current = openSearch;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!opensSearch(e, freeFor(e))) return;
      e.preventDefault();
      search.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
