// src/pages/useChosenRoom.ts
// The chosen room (pages/chosenRoom), wired to the page: the page reports what happened (a room chosen, the camera's
// room, the view switched, something opened over the map) and this frames the room in the scene, keeps the state and
// hands RoomStrip what to draw. The rules themselves are chosenRoom's reducer.

import { useCallback, useEffect, useReducer, useRef } from "react";
import type { SceneManager } from "@/babylon/SceneManager";
import { useDeviceRows } from "@/components/panels/useDeviceRows";
import type { LookSource } from "@/utils/deviceActivity";
import { chosenRoomReducer, NO_ROOM, shownRoom, stripContents, type Framing, type RoomChoice, type RoomStripContents } from "./chosenRoom";

export function useChosenRoom({ manager, view, viewMode, cameraRoom, currentFloor, onFloorChange, covered, roomDevices, hasScenes }: {
  manager: SceneManager | null;
  view: "3d" | "pictures";
  viewMode: "first-person" | "overview";
  /** the room the camera stands in (first person) */
  cameraRoom: string | null;
  currentFloor: number;
  onFloorChange: (floor: number) => void;
  /** anything open over the map (a list, a device, a window, Search, the room sheet): the strip hides under it */
  covered: boolean;
  /** a room's devices, as holding its chip lists them */
  roomDevices: (room: string) => string[];
  hasScenes: (room: string) => boolean;
}): { choose: (choice: RoomChoice) => void; close: () => void; strip: RoomStripContents | null; looks: LookSource } {
  const [state, dispatch] = useReducer(chosenRoomReducer, NO_ROOM);
  const choose = useCallback(
    (choice: RoomChoice) => dispatch({ type: "choose", choice, scene: view === "3d" }), [view]);
  const close = useCallback(() => dispatch({ type: "close" }), []);

  // ── Framing: once the 3D scene is shown (at once when it is), so a choice made while it loads is not lost ──
  const frameNow = useRef<(f: Framing) => void>(() => {});
  frameNow.current = (f: Framing) => {
    if (!manager) return;
    // a room chip's tap, the room sheet: focusRooms shows the room's badges and frames it, and NEVER opens the device
    // list (a modal over the map is the hold's answer, not "show me this room")
    if (f.kind === "rooms") { manager.focusRooms(f.rooms); return; }
    // the floor too, in BOTH camera modes: a 2F room's framing must also reveal the 2F
    if (f.point.floor !== currentFloor) onFloorChange(f.point.floor);
    manager.navigateTo(f.point);
  };
  useEffect(() => {
    if (!manager || !state.toFrame) return;
    const f = state.toFrame;
    return manager.onScene((phase) => {
      if (phase !== "shown") return;
      frameNow.current(f);
      dispatch({ type: "framed" });
    });
  }, [manager, state.toFrame]);

  // ── What the page reports ──
  // zoomed out of the framed room in the overview (SceneManager.onRoomFocusEnd)
  useEffect(() => {
    if (!manager || !state.room || state.toFrame || viewMode !== "overview") return;
    return manager.onRoomFocusEnd(() => dispatch({ type: "zoomedOut" }));
  }, [manager, state.room, state.toFrame, viewMode]);
  // walked in, then out, in first person (asked again once a room is chosen and framed: it may be where one stands)
  useEffect(() => {
    if (viewMode === "first-person") dispatch({ type: "cameraIn", room: cameraRoom });
  }, [cameraRoom, viewMode, state.room, state.toFrame]);
  useEffect(() => { dispatch({ type: "cameraSwitched" }); }, [viewMode]);
  const viewBefore = useRef(view);
  useEffect(() => {
    if (viewBefore.current === view) return;
    viewBefore.current = view;
    dispatch({ type: "viewSwitched" });
  }, [view]);

  // ── What the strip draws ──
  // how every device looks, as the room's list reads it (its "Turn all off" too: RoomStrip's Lights off). ⚠️ The villa
  // model this reads is set up by the villa page, above the page this runs in (architecture review round 2,
  // 2026-12-06: 2.496.963 crashed on opening when the page provided it in its own return)
  const { looks } = useDeviceRows();
  const room = shownRoom(state, covered);
  const strip = room ? stripContents(room, roomDevices(room), looks, hasScenes(room)) : null;
  return { choose, close, strip, looks };
}
