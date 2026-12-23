// src/babylon/drawnChange.ts
// What a device's new state changed ON THE SCREEN, and the frames that needs.
//
// ⚠️ EVERY STATE EVENT BOUGHT A 350 ms REPAINT WINDOW, about 11 full frames, whether or not anything drawn had changed
// (audit, 2026-12-23): a power meter counting behind a room chip, or a sensor whose new reading rounds to the same
// text, kept the whole villa drawing. Three answers now:
//   * nothing drawn changed: no frame;
//   * only the badge changed (its face, its reading): FrameRequests.once, the frames that draw it;
//   * the device's own object changed (a lamp, a pose, a tint, a fan): the full window, as before, because a lamp
//     switched on compiles shaders and is drawn some frames later.
// Pure, so tests/oracles/drawn_change.mjs drives it by value.

import type { FrameRequests } from "./frameScheduler";

/** One badge as drawn. */
export interface BadgePaint {
  /** Its picture, surface and ink: everything but the reading. */
  face: string;
  /** Its reading, "" when the reading is not shown. */
  reading: string;
  /** Whether the badge itself is on the map (not folded into a group or a chip, not filtered out). */
  shown: boolean;
}

/** What repainting one badge needs. "layout": it is not drawn itself, but a group card or a room chip draws its face,
 *  and those are painted by the layout pass alone. */
export function badgeChange(before: BadgePaint, after: BadgePaint): "none" | "frame" | "layout" {
  if (before.face !== after.face) return after.shown ? "frame" : "layout";
  return after.shown && before.reading !== after.reading ? "frame" : "none";
}

/** What each device's object last showed, as a key of everything its look is made from. */
export class ObjectLooks {
  private readonly shown = new Map<string, string>();

  /** Whether `look` differs from what `id` showed last; it is what it shows from now on. */
  changed(id: string, look: string): boolean {
    if (this.shown.get(id) === look) return false;
    this.shown.set(id, look);
    return true;
  }

  /** The objects were indexed again: every look is new. */
  clear(): void { this.shown.clear(); }
}

/** Ask for what a device's update needs: its object's change outweighs its badge's. */
export function askFrames(frames: FrameRequests, change: { object: boolean; badge: boolean }): void {
  if (change.object) frames.repaint();
  else if (change.badge) frames.once();
}
