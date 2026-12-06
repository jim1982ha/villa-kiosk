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
// 1F / 2F"): a tap switches the villa and closes the ring; a hold switches it and shows that floor's rooms.

import type { TeleportPoint } from "@/types/scene.types";

export interface RadialItem {
  key: string;
  label: string;
  /** Viewport coordinates (position: fixed) of the chip centre. */
  x: number;
  y: number;
  /** A floor, or a room of the floor `floor`. */
  kind: "floor" | "room";
  floor: number;
  /** Lit (the accent): the floor the villa shows, as the left column's floor buttons marked it. */
  active: boolean;
  /** A floor whose rooms show (outlined when it is not the lit one: a walker's floor stays until a room is chosen). */
  open?: boolean;
}

/** Where an open ring sits: its centre beside the Rooms button, and its floors, lowest first. */
/** `cy`: the rooms' arc centre (clamped so the largest arc fits); `floorCy`: the floors' (the first level with the Rooms button). */
export interface RoomRing { cx: number; cy: number; floorCy: number; floors: number[] }

export interface Viewport { width: number; height: number }

const ROOM_R = 228;            // baseline outer-arc radius — the original, always-fine "few rooms" size
const ROOM_MIN_ARC_PX = 48;    // safe arc-length per room AT that baseline (228px radius, ~12° steps)
const ROOM_VIEWPORT_PAD = 40;  // top/bottom breathing room — matches the cy-clamp margin below
const ROOM_R_FLOOR = 90;       // sanity floor so an extreme case never collapses the fan onto the button
const RADIAL_CHIP_HALF_W = 95; // half the widest room chip (.radial-item max-width: 190px)
const ANCHOR_GAP = 16;         // the ring's centre sits this far right of the Rooms button
const FLOOR_R = 72;            // the floors' inner arc, inside every room arc (rooms sit at ROOM_R or more)
// ⚠️ THE FLOOR CHIPS ARE THE OLD FLOOR BUTTONS' SIZE (owner, 2026-12-06: "Make the contextual 1F / 2F buttons appear
// bigger"): the Rooms button's footprint (--hud-rail-w, 50px; .radial-floor), a finger's 44px and more
const FLOOR_STEP_PX = 58;      // one floor chip's height (50px) and its gap, along that arc
const FLOOR_CHIP_HALF_W = 25;  // half a floor chip ("1F")
const LIST_GAP = 12;           // the rooms' column starts this far right of the floor chips

/** A floor's rooms, alphabetical — reads as a deliberately organised list
 *  rather than whatever order rooms happened to be added. */
export function roomsOnFloor(points: readonly TeleportPoint[], floor: number): TeleportPoint[] {
  return points.filter((p) => (p.floor ?? 1) === floor).sort((a, b) => a.name.localeCompare(b.name));
}

/** Half-angle (deg) of the room fan for `n` rooms: a tight ~12° step per room
 *  until the spread saturates at ±86°. */
function halfAngle(n: number): number {
  return n <= 1 ? 0 : Math.min(86, ((n - 1) * 12) / 2);
}

/** The radius `n` rooms need for their safe label spacing on the arc —
 *  asked by both the radius and the does-it-fit test (2.496.263). */
function neededRadius(n: number): number {
  const half = halfAngle(n);
  let needed = ROOM_R;
  if (n > 1) {
    const stepRad = ((2 * half) / (n - 1)) * (Math.PI / 180);
    if (stepRad > 0) needed = Math.max(ROOM_R, ROOM_MIN_ARC_PX / stepRad);
  }
  return needed;
}

/**
 * Outer arc radius for `n` rooms. The baseline (228px) reproduces the original
 * "few rooms" look. Past ~15 rooms the spread saturates at ±86°, so the radius
 * grows instead to keep the same safe per-room spacing — capped by the
 * viewport's height so the dial is never pushed off-screen.
 */
function radiusFor(n: number, vp: Viewport): number {
  const maxForViewport = vp.height / 2 - ROOM_VIEWPORT_PAD;
  // ⚠️ NOT clamp(needed, ROOM_R_FLOOR, maxForViewport), which it looks like.
  // The FLOOR wins here: on a short viewport maxForViewport can fall below
  // ROOM_R_FLOOR, and clamp() would let the ceiling win and collapse the fan
  // to something unreadable. Written this way on purpose — do not converge.
  return Math.max(ROOM_R_FLOOR, Math.min(neededRadius(n), maxForViewport));
}

/**
 * Whether `n` rooms fit the arc at their safe spacing on this screen, and the
 * arc fits across it.
 *
 * ⚠️ OVERLAP IS NO LONGER THE FALLBACK (owner, 2026-10-01). Past the viewport
 * cap the arc used to let labels overlap: on a phone held upright, 17 rooms
 * stacked onto each other — unreadable, and a tap could land on the wrong
 * room. When the arc does not fit, the same rooms show as one scrollable
 * column instead; the arc stays wherever it fits (the wall tablet).
 */
function arcFits(n: number, cx: number, vp: Viewport): boolean {
  const needed = neededRadius(n);
  return needed <= vp.height / 2 - ROOM_VIEWPORT_PAD && cx + needed + RADIAL_CHIP_HALF_W <= vp.width - 8;
}

/** A point of an arc of `n` chips spread ±`half` degrees around the ring's centre (the floors' and the rooms' one
 *  layout). */
function onArc(i: number, n: number, half: number, radius: number, cx: number, cy: number): { x: number; y: number } {
  const deg = n <= 1 ? 0 : -half + (2 * half) * (i / (n - 1));
  const rad = (deg * Math.PI) / 180;
  return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) };
}

/** The ring's floors: the model's storeys where there is a 3D view, else (the villa pictures, every floor on screen)
 *  the floors the rooms are on. */
export function ringFloors(has3d: boolean, storeys: readonly number[], points: readonly TeleportPoint[]): number[] {
  if (has3d) return [...storeys];
  return [...new Set(points.map((p) => p.floor ?? 1))].sort((a, b) => a - b);
}

/** Open the ring beside the Rooms button (`anchor`, its client rect): centre clamped so the largest floor's room arc
 *  is never clipped top or bottom. */
export function openRoomRing(
  floors: readonly number[], points: readonly TeleportPoint[],
  anchor: { right: number; top: number; height: number }, vp: Viewport,
): RoomRing {
  const most = Math.max(0, ...floors.map((f) => roomsOnFloor(points, f).length));
  const radius = radiusFor(most, vp);
  const cx = anchor.right + ANCHOR_GAP;
  const margin = radius + ROOM_VIEWPORT_PAD;
  const cy = Math.max(
    Math.min(margin, vp.height / 2),
    Math.min(anchor.top + anchor.height / 2, vp.height - margin),
  );
  // ⚠️ THE FLOORS LEVEL WITH ROOMS (owner, 2026-12-06: "make sure the contextual 1F / 2F submenu appears at the same
  // height as the Room button, rather than below it"): only the rooms' arc moves to fit the screen. The FIRST floor is
  // level with it and the others go down: centred on it, the bigger chips (owner, 2026-12-06) reached up into the top
  // bar, now that Rooms is the column's first button
  const mid = anchor.top + anchor.height / 2;
  const drop = FLOOR_R * Math.sin(floorHalfAngle(floors.length));   // the arc's centre below its first chip
  const floorCy = Math.min(mid + drop, vp.height - drop - ROOM_VIEWPORT_PAD);
  return { cx, cy, floorCy, floors: [...floors] };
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

/** Floor `floor`'s rooms: on the outer arc, or, when they do not fit it on this screen, one column right of the floor
 *  chips (of the Rooms button, for a villa of one floor) (`listAt`, its left edge; the menu lays the column out, so x/y are unused there). */
export function ringRoomItems(
  points: readonly TeleportPoint[], floor: number, ring: RoomRing, vp: Viewport,
): { items: RadialItem[]; listAt: number | null } {
  const rooms = roomsOnFloor(points, floor);
  const n = rooms.length;
  const item = (p: TeleportPoint, at: { x: number; y: number }): RadialItem =>
    ({ key: `r${p.name}`, label: p.name, kind: "room", floor, ...at, active: false });
  if (!arcFits(n, ring.cx, vp)) {
    const listAt = ring.floors.length > 1 ? ring.cx + FLOOR_R + FLOOR_CHIP_HALF_W + LIST_GAP : ring.cx;   // no chip: no gap
    return { items: rooms.map((p) => item(p, { x: 0, y: 0 })), listAt };
  }
  const half = halfAngle(n);
  const radius = radiusFor(n, vp);
  return { items: rooms.map((p, i) => item(p, onArc(i, n, half, radius, ring.cx, ring.cy))), listAt: null };
}

// ── WHAT THE RING DOES ──────────────────────────────────────────────────────

/** What a press on the open ring does: switch the villa to a floor as its button did (`rooms`: the ring stays and shows
 *  that floor's rooms; else it closes), choose a room as the Rooms window does, or close. */
export type RingAct =
  | { do: "floor"; floor: number; rooms: boolean } | { do: "room"; floor: number; name: string } | { do: "close" };

/** A press on the open ring (a tap, a key's Enter or Space; `held`: a hold, the HUD hold time or Enter held): on a
 *  floor, that floor (the villa switches to it; a tap closes the ring, a hold shows its rooms); on a room, that room;
 *  anywhere else the ring closes. */
export function ringTap(item: Pick<RadialItem, "kind" | "floor" | "label"> | null, held = false): RingAct {
  if (item?.kind === "room") return { do: "room", floor: item.floor, name: item.label };
  if (item?.kind === "floor") return { do: "floor", floor: item.floor, rooms: held };
  return { do: "close" };
}

/** A chip the keyboard is on: a floor, or a room (by name) of a floor. */
export type RingAt = { kind: "floor"; floor: number } | { kind: "room"; floor: number; name: string };

/** A key on the open ring (keyboard, TV remote): Up/Down move along the level, Right enters the floor's rooms, Left
 *  or Escape comes back to the floor, Escape on a floor closes. The floor the keyboard is on shows its rooms. Enter is
 *  the chip's own (ringTap: on a floor, a tap, held a hold). null: not the ring's key. */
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
