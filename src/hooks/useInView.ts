// src/hooks/useInView.ts
// What a tap opened brings itself into view as it opens: a form, an Inbox card. One gesture, so nothing opens off screen.

import { useEffect, useRef } from "react";

/** How a scroll the app makes moves: at once where reduced motion is asked for. The one place that reads it. */
export const scrollBehaviour = (): ScrollBehavior =>
  (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

/** The ref of what scrolls into view whenever `active` turns true. */
export function useInView<T extends HTMLElement>(active = true, block: ScrollLogicalPosition = "start") {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!active) return;
    ref.current?.scrollIntoView?.({ block, behavior: scrollBehaviour() });
  }, [active, block]);
  return ref;
}
