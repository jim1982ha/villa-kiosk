// src/babylon/pickTimer.ts
// How long the scene's ray picks took, for the `frames` telemetry record (SceneManager.flushFrameSamples).
//
// ⚠️ OWNER, 2026-12-23: "I feel the navigation is pretty laggy in FPS mode". Every `frames` record, on every device
// and version, held one frame of 103-188 ms among frames at 60 fps, and nothing in the record said where that frame
// went: `renderMs` is the middle scene.render(), not the largest, and a pick runs between two frames, outside it.
// Every pick asked of the scene (a tap, the hover cursor, Babylon's own pointer picks, the floor and view-line
// probes) goes through the four methods wrapped here, on this scene alone: two clock reads and two additions a pick.

import type { Scene } from "@babylonjs/core/scene";

const PICKS = ["pick", "pickWithRay", "multiPick", "multiPickWithRay"] as const;

export class PickTimer {
  /** Picks since the last reset. */
  picks = 0;
  /** The longest of them, ms. */
  worstMs = 0;

  constructor(scene: Scene) {
    const methods = scene as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of PICKS) {
      const stock = methods[name];
      methods[name] = (...args: unknown[]) => {
        const t0 = performance.now();
        try {
          return stock.apply(scene, args);
        } finally {
          const ms = performance.now() - t0;
          this.picks += 1;
          if (ms > this.worstMs) this.worstMs = ms;
        }
      };
    }
  }

  /** A new window starts: called where the frames window ends. */
  reset(): void {
    this.picks = 0;
    this.worstMs = 0;
  }
}
