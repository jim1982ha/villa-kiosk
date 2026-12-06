// src/components/hud/roomDial.ts
// THE ROOMS RING: what tapping the Rooms button offers (the floors, then the
// rooms of the floor chosen), whether a floor's rooms fit an arc on this
// screen, where each chip goes, and what a tap or a key does there. Pure — the screen size is an argument, so
// tests/oracles/room_ring.mjs drives it at a phone and the wall tablet.
//
// ⚠️ IT LIVED INSIDE THE HUD COMPONENT (until 2.496.268): ~110 lines of polar
// layout redeclared on every render and reading window.innerHeight/innerWidth
// directly, so "does the arc fit, else one column" — adjusted by the owner in
// 2.496.240 and 2.496.263 — could only be checked by a regex over HUD.tsx.
//
// ⚠️ A TAP ON ROOMS OPENS IT, A HOLD THE ROOMS WINDOW (owner, 2026-12-06: "Invert the long / normal press effect
// for the Rooms button: by default it shall open the carousel menu, and if the user long-presses, then the Rooms modal
// appears"). It was held from Rooms, then slid onto a floor and a room; now it stands open for taps. A floor chip does
// what the left column's 1F/2F buttons did (they are gone: "remove the dedicated vertically stacked 1F / 2F buttons");
// a room does what choosing it in the Rooms window does.
// ⚠️ A TAP ON A FLOOR SHOWS IT, A HOLD ITS ROOMS (owner, 2026-12-06: "when simply clicking on the contextual 1F / 2F
// buttons ... don't show the rest of the carousel. The room details shall only appear when the user long-presses
// 1F / 2F"): a tap switches the villa and closes the ring; a hold shows that floor's rooms.
// ⚠️ A HOLD ONLY LISTS THE ROOMS, THE VILLA STAYS (owner, 2026-12-06: "don't show the 2F floor without selecting a 2F
// room or confirming the end of the long press on the 2F button"): the floor changes when one of its rooms is chosen or
// its chip is tapped; closing the ring leaves the villa on the floor it shows.

import type { TeleportPoint } from "@/types/scene.types";

export interface RadialItem {
  key: string;
  label: string;
  /** Viewport coordinates (position: fixed): a floor chip's centre; a room pill's left edge, at its middle height (the
   *  pill grows rightwards, away from the floor chips, whatever its name's length). */
  x: number;
  y: number;
  /** A room pill in rows (a phone): its width, its name's own; on the arc it is ROOM_PILL_W at most. */
  w?: number;
  /** A floor, or a room of the floor `floor`. */
  kind: "floor" | "room";
  floor: number;
  /** Lit (the accent): the floor the villa shows, as the left column's floor buttons marked it. */
  active: boolean;
  /** A floor whose rooms show (outlined when it is not the lit one: the villa stays on its floor until a room of this one
   *  is chosen or this chip tapped). */
  open?: boolean;
}

/** The box a chip covers on screen (a room pill at its widest name), for "nothing overlaps". */
export interface ChipBox { left: number; top: number; right: number; bottom: number }

/** Where an open ring sits: its centre beside the Rooms button, and its floors, lowest first. `mid`, `top`: the Rooms
 *  button's middle and top (a floor's rooms are centred on its middle, never above its top: under the top bar);
 *  `floorCy`: the floors' arc centre (the first level with the Rooms button). */
export interface RoomRing { cx: number; mid: number; top: number; floorCy: number; floors: number[] }

/** The screen, and where its bottom bar (the summary tiles) starts from the top: no room goes below it. Absent: the
 *  screen's foot and a margin. */
export interface Viewport { width: number; height: number; barTop?: number }

/** The rooms in rows (a phone): the box they flow in, a little taller than the rows so a finger's reach round the first
 *  and last row is inside it (viewport coordinates). `scrolls`: too many rooms for the screen, the box scrolls. */
export interface RoomRows { left: number; top: number; width: number; height: number; scrolls: boolean }

const ROOM_R = 228;            // the rooms' arc radius for a few rooms — the original, always-fine size
const ROOM_ARC_MAX_DEG = 72;   // a long list's arc bends at most this far either side, its radius growing instead
const ROOM_VIEWPORT_PAD = 40;  // top/bottom breathing room — matches the cy-clamp margin below
// ⚠️ A ROOM PILL'S BOX (.radial-item: max-width 190px, ~30px tall): the rooms are one row each, this far apart, so no
// two pills ever touch however the arc bends (they used to step 12° along it: near its ends a step was ~20px tall)
export const ROOM_PILL_W = 190;
export const ROOM_PILL_H = 32;
const ROOM_ROW_PX = 40;        // a pill's height and its gap, top to bottom
const ANCHOR_GAP = 16;         // the ring's centre sits this far right of the Rooms button
const FLOOR_R = 72;            // the floors' inner arc
// ⚠️ THE FLOOR CHIPS ARE THE OLD FLOOR BUTTONS' SIZE (owner, 2026-12-06: "Make the contextual 1F / 2F buttons appear
// bigger"): the Rooms button's footprint (--hud-rail-w, 50px; .radial-floor), a finger's 44px and more
const FLOOR_STEP_PX = 58;      // one floor chip's height (50px) and its gap, along that arc
const FLOOR_CHIP_HALF_W = 25;  // half a floor chip ("1F")
// ⚠️ THE ROOMS START RIGHT OF THE FLOOR CHIPS (owner, 2026-12-06: "Show the room carousel more to the right, NOT
// overlapping the 1F/2F buttons"): the arc's leftmost pill and every line of rows beside the chips begin this far right of them
const LIST_GAP = 12;
// ⚠️ ON A PHONE THE ROOMS FLOW IN ROWS (owner, 2026-12-06: "Fix the carousel display on mobile phone, so rooms don't
// appear as a vertical list"): where the arc does not fit, compact pills, several to a line, read left to right, all on
// screen above the bottom bar; they used to be one column of big pills running behind it
export const ROW_PILL_H = 28;  // a row pill's height (02-hud.css .radial-rows .radial-item)
const ROW_PILL_PAD = 10;       // its side padding, each side
const ROW_PILL_MIN_W = 44;     // a finger's width at least (--touch-min)
const ROW_GAP = 8;             // between two pills, across and down
const ROW_HIT_PAD = 8;         // a pill's reach above and below it: 28 + 2 x 8 = a finger's 44px
const EDGE = 8;                // the rows end this far from the screen's right edge
const BAR_GAP = 12;            // the last row ends this far above the bottom bar

/** A room name's drawn width at the rows' size, when the screen cannot measure it (a check): a generous guess. */
const guessWidth = (label: string): number => label.length * 7;

/** A floor's rooms, alphabetical — reads as a deliberately organised list
 *  rather than whatever order rooms happened to be added. */
export function roomsOnFloor(points: readonly TeleportPoint[], floor: number): TeleportPoint[] {
  return points.filter((p) => (p.floor ?? 1) === floor).sort((a, b) => a.name.localeCompare(b.name));
}

/** Half the rooms' height on the arc: their middles, first to last, one row apart. */
const halfSpan = (n: number): number => (Math.max(0, n - 1) * ROOM_ROW_PX) / 2;

/** The rooms' arc radius: the few rooms' size, larger for a long list so it bends at most ROOM_ARC_MAX_DEG. */
const arcRadius = (n: number): number => Math.max(ROOM_R, halfSpan(n) / Math.sin((ROOM_ARC_MAX_DEG * Math.PI) / 180));

/** How far the arc's middle pill sits right of its ends' (the arc's bend). */
const bulge = (n: number): number => {
  const r = arcRadius(n), h = halfSpan(n);
  return r - Math.sqrt(r * r - h * h);
};

/** Where the rooms start (the arc's ends, the rows' lines beside the chips): right of the floor chips and a gap, or, for a villa
 *  of one floor (no chip), the ring's own start beside the Rooms button. */
const roomsLeft = (ring: RoomRing): number =>
  ring.floors.length > 1 ? ring.cx + FLOOR_R + FLOOR_CHIP_HALF_W + LIST_GAP : ring.cx;

/**
 * Whether `n` rooms fit the arc on this screen, top to bottom and across.
 *
 * ⚠️ OVERLAP IS NO LONGER THE FALLBACK (owner, 2026-10-01). Past the viewport
 * cap the arc used to let labels overlap: on a phone held upright, 17 rooms
 * stacked onto each other — unreadable, and a tap could land on the wrong
 * room. When the arc does not fit, the same rooms flow in rows instead (ringRows;
 * they were one column of big pills before); the arc stays wherever it fits (the wall tablet, a laptop).
 */
function arcFits(n: number, ring: RoomRing, vp: Viewport): boolean {
  return 2 * halfSpan(n) + ROOM_PILL_H <= vp.height - ROOM_VIEWPORT_PAD - ring.top
    && roomsLeft(ring) + bulge(n) + ROOM_PILL_W <= vp.width - 8;
}

/** A point of the floors' arc: `n` chips spread ±`half` degrees around the ring's centre. */
function onArc(i: number, n: number, half: number, radius: number, cx: number, cy: number): { x: number; y: number } {
  const deg = n <= 1 ? 0 : -half + (2 * half) * (i / (n - 1));
  const rad = (deg * Math.PI) / 180;
  return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) };
}

/** The box a chip covers on screen: a floor chip's square round its centre; a room pill from its left edge, at its
 *  widest. The arc's pills never meet a floor chip nor each other (tests/oracles/room_ring.mjs). */
export function chipBox(it: Pick<RadialItem, "kind" | "x" | "y" | "w">): ChipBox {
  if (it.kind === "floor") {
    return { left: it.x - FLOOR_CHIP_HALF_W, right: it.x + FLOOR_CHIP_HALF_W, top: it.y - FLOOR_CHIP_HALF_W, bottom: it.y + FLOOR_CHIP_HALF_W };
  }
  if (it.w != null) return { left: it.x, right: it.x + it.w, top: it.y - ROW_PILL_H / 2, bottom: it.y + ROW_PILL_H / 2 };
  return { left: it.x, right: it.x + ROOM_PILL_W, top: it.y - ROOM_PILL_H / 2, bottom: it.y + ROOM_PILL_H / 2 };
}

/** The ring's floors: the model's storeys where there is a 3D view, else (the villa pictures, every floor on screen)
 *  the floors the rooms are on. */
export function ringFloors(has3d: boolean, storeys: readonly number[], points: readonly TeleportPoint[]): number[] {
  if (has3d) return [...storeys];
  return [...new Set(points.map((p) => p.floor ?? 1))].sort((a, b) => a - b);
}

/** Open the ring beside the Rooms button (`anchor`, its client rect). */
export function openRoomRing(
  floors: readonly number[], anchor: { right: number; top: number; height: number }, vp: Viewport,
): RoomRing {
  const cx = anchor.right + ANCHOR_GAP;
  // ⚠️ THE FLOORS LEVEL WITH ROOMS (owner, 2026-12-06: "make sure the contextual 1F / 2F submenu appears at the same
  // height as the Room button, rather than below it"): only the rooms' arc moves to fit the screen. The FIRST floor is
  // level with it and the others go down: centred on it, the bigger chips (owner, 2026-12-06) reached up into the top
  // bar, now that Rooms is the column's first button
  const mid = anchor.top + anchor.height / 2;
  const drop = FLOOR_R * Math.sin(floorHalfAngle(floors.length));   // the arc's centre below its first chip
  const floorCy = Math.min(mid + drop, vp.height - drop - ROOM_VIEWPORT_PAD);
  return { cx, mid, top: anchor.top, floorCy, floors: [...floors] };
}

/** Half the floors' arc (radians): one chip and its gap per floor along it. */
function floorHalfAngle(n: number): number {
  return n <= 1 ? 0 : ((n - 1) * FLOOR_STEP_PX) / FLOOR_R / 2;
}

/** The floors' chips, on the inner arc, top to bottom: `lit` the floor the villa shows (null: none, the villa
 *  pictures show every floor), `open` the floor whose rooms show. A villa of one floor has none: its rooms alone. */
export function ringFloorItems(ring: RoomRing, lit: number | null, open: number | null): RadialItem[] {
  const n = ring.floors.length;
  if (n <= 1) return [];
  const half = floorHalfAngle(n) * (180 / Math.PI);
  return ring.floors.map((f, i) => ({
    key: `f${f}`, label: `${f}F`, kind: "floor" as const, floor: f, ...onArc(i, n, half, FLOOR_R, ring.cx, ring.floorCy),
    active: f === lit, open: f === open,
  }));
}

/** The floor whose rooms show when the ring opens: a villa of one floor shows its rooms at once; a keyboard starts on
 *  the floor the villa shows (else the first), its rooms showing (the arrows' way in); a finger sees the floors alone
 *  (owner, 2026-12-06: "presenting first 1F / 2F sub-menu, then the rooms themselves"), a floor's rooms on a hold. */
export function ringOpensOn(floors: readonly number[], current: number | null, keyed: boolean): number | null {
  if (floors.length === 1) return floors[0];
  if (!keyed || floors.length === 0) return null;
  return current != null && floors.includes(current) ? current : floors[0];
}

/** Floor `floor`'s rooms: on an arc right of the floor chips, one row each, its ends level with the chips' right and a
 *  gap, its middle bent further right; or, when they do not fit it on this screen, in rows (`rows`, the box they flow
 *  in; ringRows). A villa of one floor has no chip: they start beside the Rooms button. `labelWidth`: a name's drawn
 *  width at the rows' size (the screen measures it; a check guesses). */
export function ringRoomItems(
  points: readonly TeleportPoint[], floor: number, ring: RoomRing, vp: Viewport,
  labelWidth: (label: string) => number = guessWidth,
): { items: RadialItem[]; rows: RoomRows | null } {
  const rooms = roomsOnFloor(points, floor);
  const n = rooms.length;
  const item = (p: TeleportPoint, at: { x: number; y: number; w?: number }): RadialItem =>
    ({ key: `r${p.name}`, label: p.name, kind: "room", floor, ...at, active: false });
  const left = roomsLeft(ring);
  if (!arcFits(n, ring, vp)) {
    const { at, rows } = ringRows(rooms.map((p) => p.name), ring, vp, labelWidth);
    return { items: rooms.map((p, i) => item(p, at[i])), rows };
  }
  const r = arcRadius(n), h = halfSpan(n), ends = Math.sqrt(r * r - h * h);
  // centred on the Rooms button, moved down to start no higher than its top, up to end above the screen's foot
  const cy = Math.max(ring.top + h + ROOM_PILL_H / 2, Math.min(ring.mid, vp.height - ROOM_VIEWPORT_PAD - h - ROOM_PILL_H / 2));
  return {
    items: rooms.map((p, i) => {
      const dy = -h + i * ROOM_ROW_PX;
      return item(p, { x: left + Math.sqrt(r * r - dy * dy) - ends, y: cy + dy });
    }),
    rows: null,
  };
}

/**
 * The rooms in rows, where the arc does not fit (a phone, either way up): compact pills flowing left to right, a new
 * line when the next does not fit, from the Rooms button's top down to the bottom bar. A line beside the floor chips
 * starts right of them and a gap; a line below them starts beside the Rooms button's column (an L round the chips).
 * Too many to fit even so: every line right of the chips, the box scrolling inside itself.
 */
function ringRows(
  names: readonly string[], ring: RoomRing, vp: Viewport, labelWidth: (label: string) => number,
): { at: { x: number; y: number; w: number }[]; rows: RoomRows } {
  const chips = ringFloorItems(ring, null, null).map(chipBox);
  const chipsFoot = chips.length ? Math.max(...chips.map((c) => c.bottom)) : -Infinity;
  const right = vp.width - EDGE;
  const top = ring.top;
  const foot = vp.barTop != null ? vp.barTop - BAR_GAP : vp.height - ROOM_VIEWPORT_PAD;
  const widths = names.map((l) => Math.min(ROOM_PILL_W, Math.max(ROW_PILL_MIN_W, Math.ceil(labelWidth(l)) + 2 * ROW_PILL_PAD)));
  const flow = (lineLeft: (y: number) => number) => {
    const at: { x: number; y: number; w: number }[] = [];
    let y = top, from = lineLeft(y), x = from;
    widths.forEach((w0, i) => {
      if (i > 0 && x + w0 > right) { y += ROW_PILL_H + ROW_GAP; from = lineLeft(y); x = from; }
      const w = Math.min(w0, right - from);
      at.push({ x, y: y + ROW_PILL_H / 2, w });
      x += w + ROW_GAP;
    });
    return { at, end: y + ROW_PILL_H };
  };
  const besideChips = roomsLeft(ring);
  // a line meeting the chips' height (and a gap under them) starts right of them; one below, beside the column
  let laid = flow((y) => (y < chipsFoot + ROW_GAP ? besideChips : ring.cx));
  const scrolls = laid.end > foot;
  // scrolling, a line below the chips would pass under them: every line right of them
  if (scrolls) laid = flow(() => besideChips);
  const left = Math.min(...laid.at.map((a) => a.x), besideChips);
  return {
    at: laid.at,
    rows: { left, top: top - ROW_HIT_PAD, width: right - left, height: Math.max(0, foot - top) + 2 * ROW_HIT_PAD, scrolls },
  };
}

// ── WHAT THE RING DOES ──────────────────────────────────────────────────────

/** What a press on the open ring does: switch the villa to a floor as its button did and close; list a floor's rooms,
 *  the villa staying on the floor it shows; choose a room as the Rooms window does (that switches the floor); or close. */
export type RingAct =
  | { do: "floor"; floor: number } | { do: "rooms"; floor: number }
  | { do: "room"; floor: number; name: string } | { do: "close" };

/** A press on the open ring (a tap, a key's Enter or Space; `held`: a hold, the HUD hold time or Enter held): on a
 *  floor, a tap switches the villa to it and closes the ring, a hold lists its rooms (the villa stays); on a room, that
 *  room; anywhere else the ring closes. */
export function ringTap(item: Pick<RadialItem, "kind" | "floor" | "label"> | null, held = false): RingAct {
  if (item?.kind === "room") return { do: "room", floor: item.floor, name: item.label };
  if (item?.kind === "floor") return held ? { do: "rooms", floor: item.floor } : { do: "floor", floor: item.floor };
  return { do: "close" };
}

/** A chip the keyboard is on: a floor, or a room (by name) of a floor. */
export type RingAt = { kind: "floor"; floor: number } | { kind: "room"; floor: number; name: string };

/** A key on the open ring (keyboard, TV remote): Up/Down move along the level, Right enters the floor's rooms, Left
 *  or Escape comes back to the floor, Escape on a floor closes. The floor the keyboard is on shows its rooms, the villa
 *  staying on its own floor (a preview, as a hold). Enter is the chip's own (ringTap: on a floor, a tap, held a hold). null: not the ring's key. */
export function ringKey(
  key: string, at: RingAt | null, floors: readonly number[], roomsOf: (floor: number) => readonly string[],
): { at: RingAt; open: number } | "close" | null {
  if (floors.length === 0) return key === "Escape" ? "close" : null;
  // a villa of one floor has no floor chip: the keys start on its first room, and Left or Escape there closes
  const chips = floors.length > 1;
  const first = roomsOf(floors[0])[0];
  const here: RingAt | null = at ?? (chips ? { kind: "floor", floor: floors[0] }
    : first !== undefined ? { kind: "room", floor: floors[0], name: first } : null);
  if (!here) return key === "Escape" ? "close" : null;
  const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
  if (here.kind === "floor") {
    const i = Math.max(0, floors.indexOf(here.floor));
    if (step) {
      const f = floors[Math.min(floors.length - 1, Math.max(0, i + step))];
      return { at: { kind: "floor", floor: f }, open: f };
    }
    if (key === "ArrowRight") {
      const rooms = roomsOf(here.floor);
      return rooms.length
        ? { at: { kind: "room", floor: here.floor, name: rooms[0] }, open: here.floor }
        : { at: here, open: here.floor };
    }
    return key === "Escape" ? "close" : null;
  }
  const rooms = roomsOf(here.floor);
  if (step) {
    const j = Math.max(0, rooms.indexOf(here.name));
    return { at: { ...here, name: rooms[Math.min(rooms.length - 1, Math.max(0, j + step))] }, open: here.floor };
  }
  if (key === "ArrowLeft" || key === "Escape") {
    return chips ? { at: { kind: "floor", floor: here.floor }, open: here.floor } : key === "Escape" ? "close" : null;
  }
  return null;
}

/** A chip's key, as the menu marks it (data-ring-key) for the keyboard's focus. */
export const ringChipKey = (at: RingAt): string => (at.kind === "floor" ? `f${at.floor}` : `r${at.name}`);
