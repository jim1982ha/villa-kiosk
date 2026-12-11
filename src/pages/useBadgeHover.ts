// src/pages/useBadgeHover.ts
// ── Hover tooltip: what is this badge? ────────────────────────────────
// Mouse only. A touch device has no hover state, and the same gesture there
// is already a tap that opens the panel, so a tooltip would either never
// show or fight the tap. Throttled to one hit-test per animation frame:
// pointermove fires far more often than the answer can change.

import { useEffect, useRef, useState } from "react";
import type { SceneManager } from "@/babylon/SceneManager";

/** The badge under the mouse, and where: null when none (or no scene). */
export function useBadgeHover(manager: SceneManager | null): { id: string; x: number; y: number } | null {
  const [hoverBadge, setHoverBadge] = useState<{ id: string; x: number; y: number } | null>(null);
  const hoverRaf = useRef(0);
  useEffect(() => {
    if (!manager) return;
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      // Only while the pointer is genuinely over the 3D view. The listener is
      // on the window (a badge is a GUI control on the canvas, not a DOM node,
      // so there is no element to hover), which means it also hears about the
      // camera feed, every panel and every modal — and it was naming badges
      // that happen to sit behind whatever the user is actually looking at.
      // Anything drawn OVER the villa is a different surface with its own
      // labelling, so the tooltip stops at the canvas.
      if (!(e.target instanceof Element) || !e.target.classList.contains("babylon-canvas")) {
        setHoverBadge(null);
        return;
      }
      const { clientX, clientY } = e;
      if (hoverRaf.current) return;
      hoverRaf.current = requestAnimationFrame(() => {
        hoverRaf.current = 0;
        const id = manager.hoverBadgeAt(clientX, clientY);
        setHoverBadge(id ? { id, x: clientX, y: clientY } : null);
      });
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(hoverRaf.current);
      hoverRaf.current = 0;
    };
  }, [manager]);
  return hoverBadge;
}
