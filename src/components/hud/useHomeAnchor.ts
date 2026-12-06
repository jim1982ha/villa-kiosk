// src/components/hud/useHomeAnchor.ts
// Interaction + confirmation-flash state behind the brand icon's "go home"
// gesture — tap jumps to this device's saved default overview framing (see
// HUD.tsx's .hud-brand); long-press or right-click (re)defines it as the
// current overview framing. Used to live on its own "anchor" button in the
// left-column floor stack (overview mode only) — moved onto the always-
// visible brand icon so returning home doesn't depend on which mode you're
// already in. A hook, not inline JSX state, because the confirmation flash
// has to render OUTSIDE .hud-brand (which clips overflow to stop a long
// villa name from wrapping) while the button itself renders INSIDE it.
//
// The press is the one press reader (hooks/useTapOrHold): a finger, the mouse, OK or Space, held, saves.
// ⚠️ OK HELD JUMPED HOME (architecture review, 2026-12-07: "Hold OK on the home icon a tap, never saves the view"): the
// hold was armed on Space only, Enter clicking at once.

import { useRef, useState } from "react";
import { useTapOrHold, type PressProps } from "@/hooks/useTapOrHold";
import { SHORT_NOTICE_MS } from "@/messages/announcements";

type HomeAnchorFlash = "applied" | "none" | "saved" | "unavailable";

interface HomeAnchorButtonProps extends PressProps {
  onContextMenu: (e: React.MouseEvent) => void;
}

/**
 * @param onApply Tap: jump to the saved default (switching into overview
 *   first if needed). Returns false when there isn't one saved.
 * @param onSave Long-press / right-click: save the current overview framing
 *   as the default. Returns false when not currently in overview (nothing to
 *   capture) — same guard SceneManager.saveOverviewDefault enforces.
 */
export function useHomeAnchor(onApply: () => boolean, onSave: () => boolean) {
  const [flash, setFlash] = useState<HomeAnchorFlash | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashView = (kind: HomeAnchorFlash) => {
    setFlash(kind);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), SHORT_NOTICE_MS);
  };
  const doSave = () => flashView(onSave() ? "saved" : "unavailable");
  const press = useTapOrHold();

  const buttonProps: HomeAnchorButtonProps = {
    ...press.acts({ tap: () => flashView(onApply() ? "applied" : "none"), hold: doSave }),
    onContextMenu: (e) => { e.preventDefault(); doSave(); },
  };

  return { flash, buttonProps };
}
