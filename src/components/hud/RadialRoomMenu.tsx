// src/components/hud/RadialRoomMenu.tsx
// The overlay half of the Rooms ring: floating chips laid out on semi-circular
// arcs beside the Rooms button that opened it (the floors on the inner arc,
// the rooms of the floor chosen on the outer arc, or in rows of compact pills
// when they do not fit: a phone). Where each chip goes and what each tap does
// is roomDial's; this draws them.
//
// The ring opens on the Rooms button's CLICK (HUD; owner, 2026-12-06: a tap opens it, a hold the Rooms window), so
// the press that opened it is over before it shows. A chip on the arc acts on POINTERDOWN, not click: a fresh
// pointerdown here is always a new, deliberate press, and no synthesized "ghost click" can land on the just-mounted
// backdrop and dismiss it.
// ⚠️ A FLOOR CHIP IS A TAP OR A HOLD (owner, 2026-12-06: "The room details shall only appear when the user long-presses
// 1F / 2F"): it acts when let go before the hold time (a tap, onPick) or when that time is reached (onHold): the Rooms
// button's own hold (useLongPress, HOLD_MS_HUD), Enter held too. The hold only lists that floor's rooms (owner,
// 2026-12-06: "don't show the 2F floor without selecting a 2F room or confirming the end of the long press"): the chip
// is outlined, the villa stays on the floor it shows (roomDial.ringTap).

import { useEffect, useRef } from "react";
import { useLongPress, HOLD_MS_HUD } from "@/hooks/useLongPress";

import { ROW_PILL_H } from "./roomDial";
import type { RadialItem, RoomRows } from "./roomDial";
export type { RadialItem };

/** A room name's drawn width in a row pill (its font: 02-hud.css .radial-rows .radial-item, the page's UI font at
 *  --text-2xs, weight 600), for roomDial.ringRows; a few pixels over, so a font still loading never cuts a name. */
let pen: CanvasRenderingContext2D | null = null;
export function rowLabelWidth(label: string): number {
  if (!pen) pen = document.createElement("canvas").getContext("2d");
  if (!pen) return label.length * 7;
  const css = getComputedStyle(document.documentElement);
  pen.font = `600 ${css.getPropertyValue("--text-2xs").trim() || "11px"} ${css.getPropertyValue("--font-ui").trim() || "sans-serif"}`;
  return pen.measureText(label).width + 3;
}

interface Props {
  floors: RadialItem[];
  /** The rooms of the floor chosen; none until a floor is. */
  rooms: RadialItem[];
  open: boolean;
  /** A chip pressed (a floor: tapped), or a key's Enter/Space on it. */
  onPick: (item: RadialItem) => void;
  /** A floor chip held (the HUD hold time), or Enter held on it: its rooms listed, the floor unchanged. */
  onHold: (item: RadialItem) => void;
  /** Press outside any chip → dismiss. */
  onBackdrop: () => void;
  /** A key on the chip `at` (its key): true when the ring took it (roomDial.ringKey). */
  onKey: (key: string, at: string | null) => boolean;
  /** The chip the keyboard is on (its key); null: the first floor. */
  focusKey: string | null;
  /** The box the rooms flow in, in rows, when they do not fit the arc on this screen (roomDial.ringRoomItems); null:
   *  the arc. */
  rows?: RoomRows | null;
  /** A floor chip's hold let go on that chip: the villa shows that floor, its rooms still listed. */
  onHoldEnd?: (item: RadialItem) => void;
}

/** A keyboard's Enter or Space on a button: a click no pointer made (`detail` 0). The arc's chips pick on pointerdown,
 *  so a pointer's own click after it is not a second pick. */
const keyed = (e: React.MouseEvent) => e.detail === 0;

export default function RadialRoomMenu({ floors, rooms, open, onPick, onHold, onHoldEnd, onBackdrop, onKey, focusKey, rows = null }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  /** The floor chip being pressed (a finger, or Enter/Space down on it), for the hold's end. */
  const pressed = useRef<RadialItem | null>(null);
  const floorHold = useLongPress(() => { if (pressed.current) onHold(pressed.current); }, { holdMs: HOLD_MS_HUD });
  /** A floor chip let go: a tap, unless its hold already acted. */
  const release = (it: RadialItem) => {
    const was = pressed.current;
    pressed.current = null;
    const held = floorHold.consumeClick();
    if (was?.key !== it.key) return;
    // ⚠️ THE HOLD ENDED ON ITS CHIP SHOWS THAT FLOOR (owner, 2026-12-06: "the selected floor shall update on the map only
    // if I simply click 1F/2F or leave the long press on the long-pressed button"): while held the rooms are listed and
    // the villa stays; lifted on the chip, the villa shows that floor, its rooms still listed. Slid off: nothing moves.
    if (held) onHoldEnd?.(it);
    else onPick(it);
  };
  // ⚠️ THE KEYBOARD STARTS ON THE RING (a11y audit): opened, its first floor holds the focus, so the arrows and Enter
  // reach the chips without walking the whole page; then the chip the arrows moved to
  useEffect(() => {
    if (!open) return;
    const at = focusKey ? `[data-ring-key="${CSS.escape(focusKey)}"]` : "button";
    const el = menu.current?.querySelector<HTMLButtonElement>(at);
    el?.focus({ preventScroll: true });
    // rows that scroll inside themselves bring the keyboard's room into view (the page itself never scrolls)
    if (el?.closest(".radial-rows.scrolls")) el.scrollIntoView({ block: "nearest" });
  }, [open, focusKey]);
  if (!open) return null;
  // On the arc a chip is picked on POINTERDOWN (see the header). In the rows
  // a finger that lands on a name may be starting a SCROLL: there a room is
  // picked by a completed tap (click), never by the touch that begins a drag.
  const floorPress = (it: RadialItem) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      floorHold.consumeClick();              // a hold whose release never came is not this press's
      pressed.current = it;
      floorHold.onPointerDown(e);
    },
    onPointerMove: floorHold.onPointerMove,
    onPointerUp: () => { floorHold.onPointerUp(); release(it); },
    onPointerLeave: () => { floorHold.onPointerLeave(); pressed.current = null; },
    onPointerCancel: () => { floorHold.onPointerCancel(); pressed.current = null; },
    // the press is timed on the keys: no click of the browser's own on Enter, nor on Space's release
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault(); e.stopPropagation();
      if (e.repeat) return;
      floorHold.consumeClick();
      pressed.current = it;
      floorHold.onKeyDown(e);
    },
    onKeyUp: (e: React.KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      floorHold.onKeyUp();
      release(it);
    },
  });
  const chip = (it: RadialItem, inList: boolean) => (
    <button
      key={it.key}
      data-ring-key={it.key}
      className={`radial-item radial-${it.kind}${it.active ? " active" : ""}${it.open ? " open" : ""}`}
      style={inList && rows
        ? { left: `${it.x - rows.left}px`, top: `${it.y - ROW_PILL_H / 2 - rows.top}px`, width: `${it.w}px` }
        : { left: `${it.x}px`, top: `${it.y}px` }}
      {...(it.kind === "floor"
        ? { "aria-label": `Floor ${it.floor}`, "aria-pressed": it.active, "aria-describedby": "ring-floor-hint",
            "data-tip": "Tap to show this floor, hold for its rooms" }
        : {})}
      {...(it.kind === "floor" ? floorPress(it)
        : inList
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
      {floors.length > 0 && <span id="ring-floor-hint" className="sr-only">Tap to show this floor, hold for its rooms</span>}
      {floors.map((it) => chip(it, false))}
      {rows != null ? (
        // The rows' box lets a press through to the backdrop (it closes the ring) unless it scrolls: then a pointerdown
        // on its empty space or while scrolling must not dismiss, only the backdrop around it does. A pill's own
        // pointerdown never reaches the backdrop.
        <div className={`radial-rows${rows.scrolls ? " scrolls" : ""}`}
          style={{ left: `${rows.left}px`, top: `${rows.top}px`, width: `${rows.width}px`, height: `${rows.height}px` }}
          onPointerDown={(e) => e.stopPropagation()}>
          {rooms.map((it) => chip(it, true))}
        </div>
      ) : (
        rooms.map((it) => chip(it, false))
      )}
    </div>
  );
}
