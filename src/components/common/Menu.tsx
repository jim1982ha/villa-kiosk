// src/components/common/Menu.tsx
// THE menu a button opens over the villa: the gear's, the account's, a bottom-bar tile's (hud/TileMenu), Diagnose's.
// Its rows are `.menu-item` (02-hud.css); its opener draws, places and closes it (useOutsideClose).
//
// ⚠️ IT ACTS AS THE MENU IT SAYS IT IS (owner, 2026-12-23): each said role="menu" and none took the keyboard. Opened,
// its chosen row or its first takes the focus; the arrows, Home and End move along the rows; Tab closes it; closed, the
// focus goes back to the button it opened from (never when a row opened something that took the focus meanwhile).

import { useImperativeHandle, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from "react";

export default function Menu({ label, onClose, className, style, menuRef, children }: {
  label: string;
  onClose: () => void;
  /** Its box's own class: where it stands. */
  className: string;
  style?: CSSProperties;
  menuRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useImperativeHandle(menuRef, () => box.current as HTMLDivElement);
  const rows = () => [...(box.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];

  // the opener is read before the first row takes the focus, and only when the menu opens
  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const menu = box.current;
    const all = rows();
    (all.find((r) => r.getAttribute("aria-checked") === "true") ?? all[0])?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (opener && document.contains(opener) && (!now || now === document.body || menu?.contains(now))) opener.focus({ preventScroll: true });
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Tab") { onClose(); return; }
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 };
    if (!(e.key in to) || !all.length) return;
    e.preventDefault();
    e.stopPropagation();   // the map's own arrow keys move the camera
    all[(to[e.key] + all.length) % all.length].focus();
  };

  return (
    <div ref={box} className={className} role="menu" aria-label={label} style={style} onKeyDown={onKeyDown}>{children}</div>
  );
}
