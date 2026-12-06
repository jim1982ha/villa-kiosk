// src/components/hud/roomRing.ts
// THE ROOMS RING'S PRESSES: what every press on the Rooms button and its ring does, in one place. A reducer over the
// ring's state (closed, or open: where it sits, the floor whose rooms are listed, the chip the keys are on, the press
// in progress) taking the press events (Rooms or a floor chip pressed, its hold time reached, let go on it, slid off;
// a room picked; a key; a press beside the chips) and returning the next state and what to do (show a floor, go to a
// room, open the Rooms window). Pure: tests/oracles/room_ring.mjs plays press sequences through it by value; the HUD
// wires it (useTapOrHold reports the presses, RadialRoomMenu the ring's), roomDial lays the chips out.
//
// ⚠️ IT WAS SPLIT IN THREE (architecture review, 2026-12-06): ringTap/ringKey here, the tap-or-hold-or-let-go decision
// in RadialRoomMenu and the ring's state and the Rooms button's own tap-or-hold in HUD; the hold let go on its chip
// lived only in the two components, where no check read it.
//
// ⚠️ A TAP ON ROOMS OPENS THE RING, A HOLD THE ROOMS WINDOW (owner, 2026-12-06: "Invert the long / normal press effect
// for the Rooms button: by default it shall open the carousel menu, and if the user long-presses, then the Rooms modal
// appears").
// ⚠️ A TAP ON A FLOOR SHOWS IT, A HOLD ITS ROOMS (owner, 2026-12-06: "when simply clicking on the contextual 1F / 2F
// buttons ... don't show the rest of the carousel. The room details shall only appear when the user long-presses
// 1F / 2F").
// ⚠️ A HOLD ONLY LISTS THE ROOMS, THE VILLA STAYS (owner, 2026-12-06: "don't show the 2F floor without selecting a 2F
// room or confirming the end of the long press on the 2F button").
// ⚠️ THE HOLD LET GO ON ITS CHIP SHOWS THAT FLOOR (owner, 2026-12-06: "the selected floor shall update on the map only
// if I simply click 1F/2F or leave the long press on the long-pressed button"): its rooms stay listed. Slid off the
// chip before letting go: nothing moves.

import type { RadialItem, RoomRing } from "./roomDial";

/** A chip the keyboard is on: a floor, or a room (by name) of a floor. */
export type RingAt = { kind: "floor"; floor: number } | { kind: "room"; floor: number; name: string };

/** What can be pressed and held: the Rooms button, or a floor chip of the open ring. */
export type Pressable = "rooms" | { kind: "floor"; floor: number };

/** One press, as the screen reports it (useTapOrHold): a finger, a mouse button or Enter/Space down on it (`keyed`:
 *  a key); the hold time reached, the press still on it; let go on it; slid off it (or the browser took the press). */
export type PressEvent =
  | { type: "down"; keyed: boolean } | { type: "holdTime" } | { type: "up"; keyed: boolean } | { type: "off" };

export type RingEvent =
  /** Rooms or a floor chip: a press's step */
  | { type: "press"; on: Pressable; press: PressEvent }
  /** a room of the ring chosen (a tap, Enter) */
  | { type: "pick"; floor: number; name: string }
  /** a key on the open ring, on the chip `at` (null: none, the ring's start) */
  | { type: "key"; key: string; at: RingAt | null }
  /** a press beside the chips, the browser's Back */
  | { type: "close" };

/** What to do besides the ring's own state: show a floor as its button did, go to a room as the Rooms window does
 *  (that switches the floor), open the Rooms window. */
export type RingAct =
  | { do: "showFloor"; floor: number } | { do: "goRoom"; floor: number; name: string } | { do: "roomsWindow" };

export interface RingState {
  /** Where the open ring sits (roomDial.openRoomRing); null: closed. */
  at: RoomRing | null;
  /** The floor whose rooms are listed; null: the floors alone. */
  listed: number | null;
  /** The chip the keys are on; null: the ring's first. */
  focus: RingAt | null;
  /** The press in progress (Rooms, or a floor chip) and whether its hold time was reached. */
  pressed: { on: Pressable; held: boolean } | null;
}

export const RING_CLOSED: RingState = { at: null, listed: null, focus: null, pressed: null };

/** What the ring reads from the villa and the screen: the floor the villa shows (null: none, the villa pictures show
 *  every floor), a floor's room names, and where the ring sits beside the Rooms button now (null: not on screen). */
export interface RingVilla {
  shown: number | null;
  roomsOf: (floor: number) => readonly string[];
  place: () => RoomRing | null;
}

/** The next state and what to do; null: not the ring's (a key it leaves to the browser), nothing changes. */
export type RingStep = { state: RingState; act: RingAct | null } | null;

const samePress = (a: Pressable, b: Pressable): boolean =>
  a === "rooms" || b === "rooms" ? a === b : a.floor === b.floor;

export function ringStep(s: RingState, e: RingEvent, villa: RingVilla): RingStep {
  switch (e.type) {
    case "press": return press(s, e.on, e.press, villa);
    case "pick": return { state: RING_CLOSED, act: { do: "goRoom", floor: e.floor, name: e.name } };
    case "close": return { state: RING_CLOSED, act: null };
    case "key": {
      if (!s.at) return null;
      const next = ringKey(e.key, e.at, s.at.floors, villa.roomsOf);
      if (next === null) return null;
      if (next === "close") return { state: RING_CLOSED, act: null };
      return { state: { ...s, listed: next.open, focus: next.at }, act: null };
    }
  }
}

function press(s: RingState, on: Pressable, p: PressEvent, villa: RingVilla): RingStep {
  const was = s.pressed && samePress(s.pressed.on, on) ? s.pressed : null;
  switch (p.type) {
    case "down": return { state: { ...s, pressed: { on, held: false } }, act: null };
    case "holdTime": {
      if (!was || was.held) return null;
      const held = { ...s, pressed: { on, held: true } };
      if (on === "rooms") return { state: held, act: { do: "roomsWindow" } };
      // a floor held: its rooms listed (the chip outlined), the villa staying on the floor it shows
      return { state: { ...held, listed: on.floor }, act: null };
    }
    case "up": {
      const free = { ...s, pressed: null };
      // Rooms let go: the ring opens, unless its hold opened the Rooms window (a click no pointer made opens it too)
      if (on === "rooms") return was?.held ? { state: free, act: null } : open(free, p.keyed, villa);
      if (!was) return { state: free, act: null };
      const show: RingAct = { do: "showFloor", floor: on.floor };
      // held and let go on its chip: that floor shows, its rooms still listed; a tap: that floor, the ring closed
      return was.held ? { state: free, act: show } : { state: RING_CLOSED, act: show };
    }
    // slid off before letting go: nothing moves (a floor held stays listed, the villa on its floor)
    case "off": return was ? { state: { ...s, pressed: null }, act: null } : null;
  }
}

/** Rooms tapped: the ring beside it, or the Rooms window when there is no room yet (it says how to add one). */
function open(s: RingState, keyed: boolean, villa: RingVilla): RingStep {
  const at = villa.place();
  if (!at) return { state: s, act: null };
  if (at.floors.length === 0) return { state: s, act: { do: "roomsWindow" } };
  return { state: { at, listed: ringOpensOn(at.floors, villa.shown, keyed), focus: null, pressed: null }, act: null };
}

/** The floor whose rooms show when the ring opens: a villa of one floor shows its rooms at once; a keyboard starts on
 *  the floor the villa shows (else the first), its rooms showing (the arrows' way in); a finger sees the floors alone
 *  (owner, 2026-12-06: "presenting first 1F / 2F sub-menu, then the rooms themselves"), a floor's rooms on a hold. */
function ringOpensOn(floors: readonly number[], current: number | null, keyed: boolean): number | null {
  if (floors.length === 1) return floors[0];
  if (!keyed || floors.length === 0) return null;
  return current != null && floors.includes(current) ? current : floors[0];
}

/** A key on the open ring (keyboard, TV remote): Up/Down move along the level, Right enters the floor's rooms, Left
 *  or Escape comes back to the floor, Escape on a floor closes. The floor the keyboard is on shows its rooms, the villa
 *  staying on its own floor (a preview, as a hold). Enter is the chip's own (a floor's press, a room's pick). null:
 *  not the ring's key. */
function ringKey(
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

/** The ring position of a drawn chip (roomDial's items: a room's label is its name). */
export const ringAtOf = (it: Pick<RadialItem, "kind" | "floor" | "label">): RingAt =>
  it.kind === "floor" ? { kind: "floor", floor: it.floor } : { kind: "room", floor: it.floor, name: it.label };

/** A chip's key, as roomDial keys its items and the menu marks them (data-ring-key) for the keyboard's focus. */
export const ringChipKey = (at: RingAt): string => (at.kind === "floor" ? `f${at.floor}` : `r${at.name}`);
