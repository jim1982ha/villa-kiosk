// src/utils/hiddenPark.ts
// The villa put away while nobody looks (owner, 2026-12-05: "proceed, i think it's sound"). A VESTA UI tab left in
// the background on a computer kept its whole 3D villa: about 1.8 GB of the MacBook's 8 GB (Activity Monitor, the
// tab's renderer plus Brave's graphics process), while the owner worked in other tabs. After PARK_AFTER_MS hidden
// the canvas lets go of its scene (BabylonCanvas); on return VESTA UI opens itself again (reopen), and the villa is
// back from the model kept on the device in about 4 s.
// Only on a computer (a fine pointer: mouse or trackpad): a wall tablet and the TV are never hidden, and a phone
// already reclaims a background app itself; owners reported the map rebuilding on every return to a phone
// (SceneManager.handlePageHide). Never while a window is open or work waits to be sent (reopen.canReopenNow): what
// the owner left open stays as it was.

/** How long a computer's VESTA UI stays hidden before its villa is put away. */
export const PARK_AFTER_MS = 5 * 60_000;

export interface ParkFacts {
  /** How long the page has been hidden, without a break. */
  hiddenMs: number;
  /** A mouse or trackpad is the main pointer (matchMedia "(pointer: fine)"). */
  finePointer: boolean;
  /** No window open and no unsent work (reopen.canReopenNow). */
  canReopen: boolean;
}

export function shouldPark(f: ParkFacts): boolean {
  return f.finePointer && f.canReopen && f.hiddenMs >= PARK_AFTER_MS;
}
