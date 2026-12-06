// src/components/hud/roomDial.ts
// THE ROOMS RING: what holding the Rooms button offers (the floors, then the
// rooms of the floor the finger is on), whether a floor's rooms fit an arc on
// this screen, where each chip goes, and what lifting the finger or a key
// does there. Pure — the screen size is an argument, so
// tests/oracles/room_ring.mjs drives it at a phone and the wall tablet.
//
// ⚠️ IT LIVED INSIDE THE HUD COMPONENT (until 2.496.268): ~110 lines of polar
// layout redeclared on every render and reading window.innerHeight/innerWidth
// directly, so "does the arc fit, else one column" — adjusted by the owner in
// 2.496.240 and 2.496.263 — could only be checked by a regex over HUD.tsx.
//
// ⚠️ HELD FROM ROOMS, NOT FROM 1F/2F (owner, 2026-12-06: "Since the room button appears in the left menu now, it
// doesn't make sense to long press on either 1F or 2F left button to see the individual room carousel. Make it appear
// now when user long press on the Room button itself, presenting first 1F / 2F sub-menu, then the rooms themselves").
// Lifting the finger on a floor does what that floor's button does, on a room what choosing it in the Rooms picker
// does.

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
  /** Lit: the floor whose rooms show, the chip under the finger. */
  active: boolean;
}

/** Where an open ring sits: its centre beside the Rooms button, and its floors in the left column's order. */
/** `cy`: the rooms' arc centre (clamped so the largest arc fits); `floorCy`: the floors' (level with the Rooms button). */
export interface RoomRing { cx: number; cy: number; floorCy: number; floors: number[] }

export interface Viewport { width: number; height: number }

const ROOM_R = 228;            // baseline outer-arc radius — the original, always-fine "few rooms" size
const ROOM_MIN_ARC_PX = 48;    // safe arc-length per room AT that baseline (228px radius, ~12° steps)
const ROOM_VIEWPORT_PAD = 40;  // top/bottom breathing room — matches the cy-clamp margin below
const ROOM_R_FLOOR = 90;       // sanity floor so an extreme case never collapses the fan onto the button
const RADIAL_CHIP_HALF_W = 95; // half the widest room chip (.radial-item max-width: 190px)
const ANCHOR_GAP = 16;         // the ring's centre sits this far right of the Rooms button
const FLOOR_R = 72;            // the floors' inner arc, inside every room arc (rooms sit at ROOM_R or more)
const FLOOR_STEP_PX = 48;      // one floor chip's height and its gap, along that arc
const FLOOR_CHIP_HALF_W = 28;  // half a floor chip ("1F")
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

/** The ring's floors: the left column's floor buttons where there is a 3D view (the model's storeys), else (the
 *  villa pictures, no floor buttons) the floors the rooms are on. */
export function ringFloors(has3d: boolean, floorButtons: readonly number[], points: readonly TeleportPoint[]): number[] {
  if (has3d) return [...floorButtons];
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
  // height as the Room button, rather than below it"): only the rooms' arc moves to fit the screen
  const mid = anchor.top + anchor.height / 2;
  const floorHalf = Math.max(0, (floors.length - 1) * FLOOR_STEP_PX) / 2 + ROOM_VIEWPORT_PAD;
  const floorCy = Math.max(floorHalf, Math.min(mid, vp.height - floorHalf));
  return { cx, cy, floorCy, floors: [...floors] };
}

/** The floors' chips, on the inner arc, top to bottom in the left column's order. */
export function ringFloorItems(ring: RoomRing, open: number | null): RadialItem[] {
  const n = ring.floors.length;
  const half = n <= 1 ? 0 : (((n - 1) * FLOOR_STEP_PX) / FLOOR_R) * (90 / Math.PI);
  return ring.floors.map((f, i) => ({
    key: `f${f}`, label: `${f}F`, kind: "floor" as const, floor: f, ...onArc(i, n, half, FLOOR_R, ring.cx, ring.floorCy),
    active: f === open,
  }));
}

/** Floor `floor`'s rooms: on the outer arc, or, when they do not fit it on this screen, one column right of the floor
 *  chips (`listAt`, its left edge; the menu lays the column out, so x/y are unused there). */
export function ringRoomItems(
  points: readonly TeleportPoint[], floor: number, ring: RoomRing, vp: Viewport,
): { items: RadialItem[]; listAt: number | null } {
  const rooms = roomsOnFloor(points, floor);
  const n = rooms.length;
  const item = (p: TeleportPoint, at: { x: number; y: number }): RadialItem =>
    ({ key: `r${p.name}`, label: p.name, kind: "room", floor, ...at, active: false });
  if (!arcFits(n, ring.cx, vp)) {
    return { items: rooms.map((p) => item(p, { x: 0, y: 0 })), listAt: ring.cx + FLOOR_R + FLOOR_CHIP_HALF_W + LIST_GAP };
  }
  const half = halfAngle(n);
  const radius = radiusFor(n, vp);
  return { items: rooms.map((p, i) => item(p, onArc(i, n, half, radius, ring.cx, ring.cy))), listAt: null };
}

// ── WHAT THE RING DOES ──────────────────────────────────────────────────────

/** What the ring does now: frame a floor as its button does, choose a room as the Rooms picker does, show a floor's
 *  rooms, stay open for a tap, or close. */
export type RingAct =
  | { do: "floor"; floor: number } | { do: "room"; floor: number; name: string } | { do: "show"; floor: number }
  | { do: "stay" } | { do: "close" };

/** Where the finger is lifted, or what is tapped, and how it got there. */
export interface RingRelease {
  /** The chip under the finger, null for anywhere else. */
  item: Pick<RadialItem, "kind" | "floor" | "label"> | null;
  /** The press that opened the ring (held on Rooms, then slid), not a later tap on the open ring. */
  opening: boolean;
  /** Lifted on the Rooms button itself: held there and never slid onto the ring. */
  onButton: boolean;
  /** The floor whose rooms show. */
  open: number | null;
  /** A keyboard's Enter or Space on the chip. */
  keyed: boolean;
}

/** ⚠️ THE FINGER DECIDES WHERE IT IS LIFTED (owner, 2026-12-06: "view updates when the user leaves the touch on either
 *  a level (in that case, the same as clicking on 1F / 2F button), or directly on a room"). Lifted on Rooms itself
 *  after the hold, the ring stays for a tap (the column of a long room list scrolls only then); a later tap on a floor
 *  shows its rooms, and on the floor already showing them, or with a key, frames it. */
export function ringRelease(r: RingRelease): RingAct {
  const it = r.item;
  if (it?.kind === "room") return { do: "room", floor: it.floor, name: it.label };
  if (it?.kind === "floor") {
    return r.opening || r.keyed || r.open === it.floor ? { do: "floor", floor: it.floor } : { do: "show", floor: it.floor };
  }
  return r.opening && r.onButton ? { do: "stay" } : { do: "close" };
}

/** The floor whose rooms show while the finger moves: the floor it is on, else the one already showing (sliding from
 *  a floor onto its rooms keeps them). */
export function ringOver(item: Pick<RadialItem, "kind" | "floor"> | null, open: number | null): number | null {
  return item?.kind === "floor" ? item.floor : open;
}

/** A chip the keyboard is on: a floor, or a room (by name) of a floor. */
export type RingAt = { kind: "floor"; floor: number } | { kind: "room"; floor: number; name: string };

/** A key on the open ring (keyboard, TV remote): Up/Down move along the level, Right enters the floor's rooms, Left
 *  or Escape comes back to the floor, Escape on a floor closes. The floor the keyboard is on shows its rooms. Enter is
 *  the chip's own click (ringRelease, keyed). null: not the ring's key. */
export function ringKey(
  key: string, at: RingAt | null, floors: readonly number[], roomsOf: (floor: number) => readonly string[],
): { at: RingAt; open: number } | "close" | null {
  if (floors.length === 0) return key === "Escape" ? "close" : null;
  const here: RingAt = at ?? { kind: "floor", floor: floors[0] };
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
  if (key === "ArrowLeft" || key === "Escape") return { at: { kind: "floor", floor: here.floor }, open: here.floor };
  return null;
}

/** A chip's key, as the menu marks it (data-ring-key) for the finger's hit test and the keyboard's focus. */
export const ringChipKey = (at: RingAt): string => (at.kind === "floor" ? `f${at.floor}` : `r${at.name}`);
