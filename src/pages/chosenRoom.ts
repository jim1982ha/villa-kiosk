// src/pages/chosenRoom.ts
// THE CHOSEN ROOM (owner, 2026-12-06: "tap a room: its controls in one strip"; hud/RoomStrip draws it): which room is
// chosen, how it is framed, when its strip closes and what the strip holds. Pure: tests/oracles/room_strip.mjs drives
// it by value; pages/useChosenRoom wires it to the page (the scene, the camera, the windows).
//
// ⚠️ ONE WAY IN (architecture review, 2026-12-06): the Rooms picker, the Rooms ring, Search's Go, a room chip's tap,
// the merged chip's room sheet and a room line of the villa pictures each had their own glue in Dashboard, and the
// picker's said nothing at all while the 3D scene loaded. Every one now says `choose(how it was chosen)` here.

import { roomKey } from "@/config/roomKey";
import { effectiveCategory, subjectOf } from "@/config/EntityCategories";
import { deviceLook, type LookSource } from "@/utils/deviceActivity";
import type { HassEntity } from "@/types/ha.types";
import type { TeleportPoint } from "@/types/scene.types";

/** How a room was chosen: what was tapped, and what it names. */
export type RoomChoice =
  /** the Rooms picker, the Rooms ring, Search's Go: a room's saved viewpoint */
  | { how: "picker" | "ring" | "search"; point: TeleportPoint }
  /** a room chip's tap: its room, or a merged chip's several rooms (framed together, no strip: its hold chooses one) */
  | { how: "chip"; rooms: readonly string[] }
  /** the merged chip's room sheet, a room line of the villa pictures */
  | { how: "sheet" | "pictures"; room: string };

/** What the scene does to show the chosen room: fly to its viewpoint, or frame the rooms. */
export type Framing = { kind: "point"; point: TeleportPoint } | { kind: "rooms"; rooms: readonly string[] };

export interface ChosenRoom {
  /** The room whose strip is open; null: none. */
  room: string | null;
  /** In first person: the camera has stood in the room (the glide there crosses other rooms without closing it). */
  arrived: boolean;
  /** The framing still to do: chosen while the 3D scene loads, done once it is shown (never lost). */
  toFrame: Framing | null;
}

export const NO_ROOM: ChosenRoom = { room: null, arrived: false, toFrame: null };

export type ChosenRoomEvent =
  /** `scene`: this view has a 3D scene to frame the room in (the pictures have none: the strip alone) */
  | { type: "choose"; choice: RoomChoice; scene: boolean }
  /** the scene framed `toFrame` */
  | { type: "framed" }
  /** first person: the room the camera stands in now */
  | { type: "cameraIn"; room: string | null }
  /** the overview zoomed out of the framed room(s) */
  | { type: "zoomedOut" }
  /** first person ⇄ overview */
  | { type: "cameraSwitched" }
  /** the 3D scene ⇄ the villa pictures */
  | { type: "viewSwitched" }
  /** the strip's ✕ */
  | { type: "close" };

function framingOf(c: RoomChoice): Framing {
  switch (c.how) {
    case "picker": case "ring": case "search": return { kind: "point", point: c.point };
    case "chip": return { kind: "rooms", rooms: c.rooms };
    case "sheet": case "pictures": return { kind: "rooms", rooms: [c.room] };
  }
}

function roomOf(c: RoomChoice): string | null {
  switch (c.how) {
    case "picker": case "ring": case "search": return c.point.name;
    case "chip": return c.rooms.length === 1 ? c.rooms[0] : null;
    case "sheet": case "pictures": return c.room;
  }
}

export function chosenRoomReducer(s: ChosenRoom, e: ChosenRoomEvent): ChosenRoom {
  switch (e.type) {
    case "choose":
      // another room replaces the one open; framed where there is a scene (now, or once it is shown)
      return { room: roomOf(e.choice), arrived: false, toFrame: e.scene ? framingOf(e.choice) : null };
    case "framed":
      return s.toFrame ? { ...s, toFrame: null } : s;
    case "cameraIn": {
      // not framed yet: the camera has not set off, so where it stands says nothing of the choice
      if (!s.room || s.toFrame) return s;
      const here = !!e.room && roomKey(e.room) === roomKey(s.room);
      if (here && !s.arrived) return { ...s, arrived: true };
      if (!here && s.arrived) return NO_ROOM;
      return s;
    }
    case "zoomedOut":
      return s.toFrame ? s : NO_ROOM;
    case "cameraSwitched":
      // a switch of camera leaves the room as it was framed; a choice still waiting for the scene stays (the scene's
      // own start sets the camera it was left in)
      return s.toFrame ? s : NO_ROOM;
    case "viewSwitched":
    case "close":
      return NO_ROOM;
  }
}

/** The room whose strip shows: hidden (not closed) while anything is open over the map, back when it closes. */
export function shownRoom(s: ChosenRoom, covered: boolean): string | null {
  return covered ? null : s.room;
}

/** What a chosen room's strip holds. */
export interface RoomStripContents {
  room: string;
  /** the room's devices, as its list shows them */
  entityIds: readonly string[];
  /** the room's lights: its devices the map draws as lights (a lamp on a wall switch too) */
  lights: HassEntity[];
  /** how many of them are on */
  lightsOn: number;
  /** the room has scenes this profile may run */
  hasScenes: boolean;
}

/** The strip's contents, from the room's devices and how every device looks (the map's own rule). */
export function stripContents(room: string, entityIds: readonly string[], looks: LookSource, hasScenes: boolean): RoomStripContents {
  // ⚠️ A LIGHT IS WHAT THE MAP DRAWS AS ONE (owner, 2026-12-06: a lamp on a wall switch was left out): the devices
  // whose category is light, as their badges are, not only the `light.*` entities
  const lights = entityIds.flatMap((id) => {
    const e = looks.state(id);
    if (!e) return [];
    return effectiveCategory(subjectOf(id, looks.config.entityMap[id], e, looks.typeOf(id))) === "light" ? [e] : [];
  });
  const lightsOn = lights.filter((e) => deviceLook(e.entity_id, looks).power === "on").length;
  return { room, entityIds, lights, lightsOn, hasScenes };
}
