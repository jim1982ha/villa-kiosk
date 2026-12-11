// src/hooks/useDailyReload.ts
// Once-a-day auto-reload safety net (see utils/autoReload.ts) against a slow
// background memory drift — only fires during its quiet overnight hour AND
// when nothing's open AND no one's touched the kiosk recently, so it never
// interrupts real use. "Nothing's open" is utils/reopen's (canReopenNow),
// asked by autoReload itself; this says only whether anyone is near it.

import { useEffect, useRef } from "react";
import { installDailyAutoReload } from "@/utils/autoReload";

/** Nobody near it for 5 min (an open window and unsent work are utils/reopen's to wait for). */
const IDLE_BEFORE_RELOAD_MS = 5 * 60_000;

export function useDailyReload(): void {
  const lastInteractionRef = useRef(Date.now());
  useEffect(() => {
    const mark = () => { lastInteractionRef.current = Date.now(); };
    document.addEventListener("pointerdown", mark);
    document.addEventListener("keydown", mark);
    document.addEventListener("wheel", mark, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", mark);
      document.removeEventListener("keydown", mark);
      document.removeEventListener("wheel", mark);
    };
  }, []);
  useEffect(() => installDailyAutoReload(() => Date.now() - lastInteractionRef.current > IDLE_BEFORE_RELOAD_MS), []);
}
