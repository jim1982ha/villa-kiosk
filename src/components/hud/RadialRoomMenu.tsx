// src/components/hud/RadialRoomMenu.tsx
// The overlay half of the Rooms ring: floating chips laid out on semi-circular
// arcs beside the Rooms button that opened it (the floors on the inner arc,
// the rooms of the floor chosen on the outer arc, or one column when they do
// not fit). Where each chip goes and what each tap does is roomDial's; this
// draws them.
//
// The ring opens on the Rooms button's CLICK (HUD; owner, 2026-12-06: a tap opens it, a hold the Rooms window), so
// the press that opened it is over before it shows. A chip on the arc acts on POINTERDOWN, not click: a fresh
// pointerdown here is always a new, deliberate press, and no synthesized "ghost click" can land on the just-mounted
// backdrop and dismiss it.

import { useEffect, useRef } from "react";

import type { RadialItem } from "./roomDial";
export type { RadialItem };

interface Props {
  floors: RadialItem[];
  /** The rooms of the floor chosen; none until a floor is. */
  rooms: RadialItem[];
  open: boolean;
  /** A chip pressed, or a key's Enter/Space on it. */
  onPick: (item: RadialItem) => void;
  /** Press outside any chip → dismiss. */
  onBackdrop: () => void;
  /** A key on the chip `at` (its key): true when the ring took it (roomDial.ringKey). */
  onKey: (key: string, at: string | null) => boolean;
  /** The chip the keyboard is on (its key); null: the first floor. */
  focusKey: string | null;
  /** Left edge (px) of the one-column list shown when the rooms do not fit the
   *  arc on this screen (roomDial.ringRoomItems); null: the arc. */
  listAt?: number | null;
}

/** A keyboard's Enter or Space on a button: a click no pointer made (`detail` 0). The arc's chips pick on pointerdown,
 *  so a pointer's own click after it is not a second pick. */
const keyed = (e: React.MouseEvent) => e.detail === 0;

export default function RadialRoomMenu({ floors, rooms, open, onPick, onBackdrop, onKey, focusKey, listAt = null }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  // ⚠️ THE KEYBOARD STARTS ON THE RING (a11y audit): opened, its first floor holds the focus, so the arrows and Enter
  // reach the chips without walking the whole page; then the chip the arrows moved to
  useEffect(() => {
    if (!open) return;
    const at = focusKey ? `[data-ring-key="${CSS.escape(focusKey)}"]` : "button";
    menu.current?.querySelector<HTMLButtonElement>(at)?.focus({ preventScroll: true });
  }, [open, focusKey]);
  if (!open) return null;
  // On the arc a chip is picked on POINTERDOWN (see the header). In the column
  // a finger that lands on a name may be starting a SCROLL: there a room is
  // picked by a completed tap (click), never by the touch that begins a drag.
  const chip = (it: RadialItem, inList: boolean) => (
    <button
      key={it.key}
      data-ring-key={it.key}
      className={`radial-item radial-${it.kind}${it.active ? " active" : ""}${it.open ? " open" : ""}`}
      style={inList ? undefined : { left: `${it.x}px`, top: `${it.y}px` }}
      {...(it.kind === "floor"
        ? { "aria-label": `Floor ${it.floor}`, "aria-pressed": it.active }
        : {})}
      {...(inList
        ? { onClick: () => onPick(it) }
        : { onPointerDown: (e: React.PointerEvent) => { e.stopPropagation(); onPick(it); },
            onClick: (e: React.MouseEvent) => { if (keyed(e)) onPick(it); } })}
    >
      <span>{it.label}</span>
    </button>
  );
  return (
    <div
      ref={menu}
      className="radial-room-menu"
      onPointerDown={onBackdrop}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        // Enter held on a chip is one press, not one per repeat
        if (e.repeat && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); return; }
        const at = (e.target as HTMLElement).closest<HTMLElement>("[data-ring-key]")?.dataset.ringKey ?? null;
        if (onKey(e.key, at)) { e.preventDefault(); e.stopPropagation(); }
      }}
    >
      {floors.map((it) => chip(it, false))}
      {listAt != null ? (
        // A pointerdown on the column's empty space or while scrolling must not
        // dismiss: only the backdrop around it does.
        <div className="radial-list" style={{ left: `${listAt}px`, maxWidth: `calc(100vw - ${listAt + 8}px)` }}
          onPointerDown={(e) => e.stopPropagation()}>
          {rooms.map((it) => chip(it, true))}
        </div>
      ) : (
        rooms.map((it) => chip(it, false))
      )}
    </div>
  );
}
