// src/components/hud/TapRipple.tsx
// Instant, non-committal "your tap registered" feedback for the in-scene
// quick-toggle gesture (tap a light/switch mesh -> instant on/off with no
// panel). That gesture calls Home Assistant over the network and waits for
// the real state_changed event before anything on screen changes — on a slow
// link that gap reads as "did that even work?". An optimistic on/off
// PREDICTION was tried here before and reverted (see CHANGELOG ~v2.32.7-20:
// mispredicted state on rapid taps, e.g. a fast ON then OFF). This sidesteps
// that failure mode entirely: it never predicts the outcome, just acknowledges
// the tap itself with a brief expanding ring at the tap point, purely in the
// DOM (zero Babylon/material involvement, so it can't race or desync from the
// real 3D state).
//
// The page owns the ripple list (useTapRipples: spawn on each quick-toggle tap,
// auto-expire after the animation).

import { useCallback, useRef, useState } from "react";

export interface Ripple {
  id: number;
  x: number;
  y: number;
}

const RIPPLE_LIFETIME_MS = 500;

export { RIPPLE_LIFETIME_MS };

/** The ripples on screen, and `spawn` for a new one at a tap point (gone after RIPPLE_LIFETIME_MS). */
export function useTapRipples(): { ripples: Ripple[]; spawn: (x: number, y: number) => void } {
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const rippleIdRef = useRef(0);
  const spawn = useCallback((x: number, y: number) => {
    const id = ++rippleIdRef.current;
    setRipples((prev) => [...prev, { id, x, y }]);
    setTimeout(() => setRipples((prev) => prev.filter((r) => r.id !== id)), RIPPLE_LIFETIME_MS);
  }, []);
  return { ripples, spawn };
}

export default function TapRipple({ ripples }: { ripples: Ripple[] }) {
  if (ripples.length === 0) return null;
  return (
    <div className="tap-ripple-layer" aria-hidden="true">
      {ripples.map((r) => (
        <span key={r.id} className="tap-ripple" style={{ left: r.x, top: r.y }} />
      ))}
    </div>
  );
}
