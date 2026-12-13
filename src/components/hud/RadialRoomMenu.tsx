// src/components/hud/RadialRoomMenu.tsx
// The overlay half of the Rooms ring: floating chips laid out on semi-circular
// arcs beside the Rooms button that opened it (the floors on the inner arc,
// the rooms of the floor chosen on the outer arc, or in rows of compact pills
// when they do not fit: a phone). Where each chip goes is roomDial's; this
// draws them.
//
// The ring opens on the Rooms button's CLICK (HUD; owner, 2026-12-06: a tap opens it, a hold the Rooms window), so
// the press that opened it is over before it shows. A room on the arc is picked on POINTERDOWN, not click: a fresh
// pointerdown here is always a new, deliberate press, and no synthesized "ghost click" can land on the just-mounted
// backdrop and dismiss it.
// What each press does is roomRing's: this reports them, raw (a floor chip's press steps by useTapOrHold, a room
// picked, a key, a press beside the chips), and draws the state it is given.

import { useEffect, useRef } from "react";

import { ROW_PILL_H } from "./roomDial";
import type { RadialItem, RoomRows } from "./roomDial";
import { ringAtOf, ringChipKey, type RingAt, type RingEvent } from "./roomRing";
import { useTapOrHold } from "@/hooks/useTapOrHold";
import { FLOOR, holdHint, holdTip } from "@/config/holdActions";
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
  /** The rooms of the floor listed; none until a floor is. */
  rooms: RadialItem[];
  open: boolean;
  /** A press, a pick, a key or a press beside the chips (roomRing.ringStep): true when the ring took it. */
  onEvent: (e: RingEvent) => boolean;
  /** The chip the keyboard is on; null: the first floor. */
  focus: RingAt | null;
  /** The box the rooms flow in, in rows, when they do not fit the arc on this screen (roomDial.ringRoomItems); null:
   *  the arc. */
  rows?: RoomRows | null;
}

/** A keyboard's Enter or Space on a button: a click no pointer made (`detail` 0). The arc's chips pick on pointerdown,
 *  so a pointer's own click after it is not a second pick. */
const keyed = (e: React.MouseEvent) => e.detail === 0;

export default function RadialRoomMenu({ floors, rooms, open, onEvent, focus, rows = null }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  // a floor chip is a tap or a hold (roomRing): its press is its own, never the backdrop's
  const floorPress = useTapOrHold({ own: true });
  const focusKey = focus ? ringChipKey(focus) : null;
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
  // On the arc a room is picked on POINTERDOWN (see the header). In the rows
  // a finger that lands on a name may be starting a SCROLL: there a room is
  // picked by a completed tap (click), never by the touch that begins a drag.
  const pick = (it: RadialItem) => onEvent({ type: "pick", floor: it.floor, name: it.label });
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
            "data-tip": holdTip(FLOOR) }
        : {})}
      {...(it.kind === "floor" ? floorPress((press) => onEvent({ type: "press", on: { kind: "floor", floor: it.floor }, press }))
        : inList
        ? { onClick: () => pick(it) }
        : { onPointerDown: (e: React.PointerEvent) => { e.stopPropagation(); pick(it); },
            onClick: (e: React.MouseEvent) => { if (keyed(e)) pick(it); } })}
    >
      <span>{it.label}</span>
    </button>
  );
  return (
    <div
      ref={menu}
      className="radial-room-menu"
      onPointerDown={() => onEvent({ type: "close" })}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        // Enter held on a chip is one press, not one per repeat
        if (e.repeat && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); return; }
        const key = (e.target as HTMLElement).closest<HTMLElement>("[data-ring-key]")?.dataset.ringKey ?? null;
        const chip = [...floors, ...rooms].find((c) => c.key === key);
        if (onEvent({ type: "key", key: e.key, at: chip ? ringAtOf(chip) : null })) { e.preventDefault(); e.stopPropagation(); }
      }}
    >
      {floors.length > 0 && <span id="ring-floor-hint" className="sr-only">{holdHint(FLOOR)}</span>}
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
