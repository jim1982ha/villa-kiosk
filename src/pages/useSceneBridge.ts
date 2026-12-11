// src/pages/useSceneBridge.ts
// THE BRIDGE BETWEEN THE VILLA PAGE AND THE 3D VIEW: everything the SceneManager is told, and when, and everything
// React shows of the scene's own state. The page hands in what it decides (the view shown, the pictures' places, what
// is open over the map, a room's devices) and gets back the scene's state, its presses and the canvas's callbacks.
// What a press tells the scene is decided by value in pages/sceneBridge; the chosen room's framing is
// pages/useChosenRoom's, wired here so the scene is told things in one order.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SceneManager } from "@/babylon/SceneManager";
import type { PicturePlaces } from "@/components/canvas/PictureView";
import { useMapCover, type CoverRect } from "@/components/hud/mapCover";
import { useAppNotice } from "@/components/hud/AppNotice";
import { useConfig } from "@/config/ConfigContext";
import { entityIdsKey, resolveRooms, roomIdSet } from "@/config/devicePlace";
import { useVillaModel } from "@/config/VillaModel";
import { useHA } from "@/ha/HAStateStore";
import { useInterval } from "@/hooks/useInterval";
import { readSceneMirror } from "./sceneMirror";
import { sceneOrders, sunOrder, type SceneAsk, type ViewMode } from "./sceneBridge";
import { mergeTeleportPoints } from "./surfaces";
import { useChosenRoom } from "./useChosenRoom";

export function useSceneBridge({ view, places, setSceneEntityIds, covered, roomDevices, hasScenes }: {
  view: "3d" | "pictures";
  /** what the pictures say of the devices they draw (PictureView), null on the 3D view */
  places: PicturePlaces | null;
  /** report what the map draws (the villa page builds the villa model on it) */
  setSceneEntityIds: (ids: Set<string>) => void;
  /** anything open over the map: the chosen room's strip hides under it */
  covered: boolean;
  /** a room's devices, as holding its chip lists them */
  roomDevices: (room: string) => string[];
  hasScenes: (room: string) => boolean;
}) {
  const { config, update, setResolvedRooms } = useConfig();
  const { entities, entityAreaNames } = useHA();
  const { mappedEntityIds, marks } = useVillaModel();
  const raiseNotice = useAppNotice();
  // Read inside the onScene effect below (which intentionally
  // only depends on [manager], so its closure would otherwise see a stale
  // config.teleportPoints from whenever that effect last ran).
  const configRef = useRef(config);
  configRef.current = config;
  // ⚠️ A ROOM FOR EVERY DEVICE, NOT FOR A LIST (architecture review, 2026-10-15): rooms were worked out for the ids on
  // the map and the stored mappings, and each new place that showed a device had to join that list — a fault on a sensor
  // the model does not draw had no room line (owner, 2026-10-15). Every entity Home Assistant has now gets its room by
  // the same rule. One string of ids, so a state push that changes no id recomputes nothing.
  const haIdsKey = useMemo(() => entityIdsKey(entities), [entities]);

  // The canvas's view of its scene (babylon/sceneHandle): once that scene is torn down, a call on it does nothing.
  // Null for good on a device shown the villa pictures: every use below reads it as "no scene".
  // A model reload (modelLifecycle's generation, the canvas builds a new scene) may still call the old scene before
  // onManager(null) arrives: that call does nothing (babylon/sceneHandle), so nothing here drops the manager by hand.
  const [manager, setManager] = useState<SceneManager | null>(null);
  // The room the camera stands in (first person), as the canvas reports it.
  const [room, setRoom] = useState<string | null>(null);
  const [currentFloor, setCurrentFloor] = useState(1);
  const [floorsAvailable, setFloorsAvailable] = useState<number[]>([1]);
  // Starts "overview" to match the actual landing view (see the one-shot
  // effect below): the HUD reads this to decide joystick vs. overview-help
  // in the bottom bar, and it used to default to "first-person" here, so the
  // joystick flashed on screen during the initial load before the one-shot
  // effect below caught up and flipped it — nothing is interactive yet
  // during loading anyway, so there's no reason this initial value should
  // ever have differed from the view the user actually lands in.
  const [viewMode, setViewMode] = useState<ViewMode>("overview");
  // Mirrors SceneManager.hasOverviewDefault() (a localStorage read) into React
  // state so the HUD button's pressed state updates immediately after
  // save/clear, without polling. Re-derived per manager since a model reload
  // swaps the manager but the saved device pose is still valid to show.
  const [hasOverviewDefault, setHasOverviewDefault] = useState(false);

  // A switch of view (utils/deviceVerdict) starts the new one as an opening does: the overview camera, no room under
  // the camera (the page clears the pictures' places and the scene's set; the chosen room's strip closes too:
  // useChosenRoom hears the switch).
  const shownBefore = useRef(view);
  useEffect(() => {
    if (shownBefore.current === view) return;
    shownBefore.current = view;
    setViewMode("overview");
    setRoom(null);
  }, [view]);

  // Real-sun fallback: if HA has no sun.sun entity, re-aim the sun every 15 minutes.
  // Depend on sun.sun SPECIFICALLY, not the whole `entities` map — `entities`
  // gets a new reference on every single state_changed event for ANY entity
  // in the house (see HAStateStore's setEntities), so depending on it here
  // re-ran this effect (and tore down/recreated the interval) on every
  // unrelated sensor update instead of only when sun.sun itself changes.
  const haSun = entities["sun.sun"];
  const sun = sunOrder(haSun);
  useEffect(() => {
    if (!manager) return;
    const s = sunOrder(haSun);
    if (s.follow === "villa") manager.sun.applyHaSunState(s.state);
    else manager.sun.applyRealSun();
  }, [manager, haSun]);
  // Re-aimed every 15 minutes while no sun.sun entity drives it.
  useInterval(() => manager?.sun.applyRealSun(), manager && sun.follow === "real" ? sun.everyMs : null);

  // Each device's marks, the villa model's ONE value (VillaModel `marks`: critical, hidden, an amber Cockpit issue),
  // handed as it is to the map, the open window and the room chooser, as the room lists read it: a critical device that
  // lost contact is red, a hidden one quiet (in no Cockpit list), one with a fault or late maintenance its amber "!"
  // (architecture review N: this page gathered them itself, folding two a second time).
  useEffect(() => { manager?.setDeviceMarks(marks); }, [manager, marks]);
  // What the HUD covers of the map (its bars, rail and tiles, measured off the page): room chips are drawn clear of it.
  const [mapCover, setMapCover] = useState<CoverRect[]>([]);
  useMapCover(setMapCover);
  useEffect(() => { manager?.setMapCover(mapCover); }, [manager, mapCover]);

  // Everything React shows of the scene's own state, read from EACH new scene
  // (a cold start, or a model reload remounting the canvas) — the view it
  // starts in, this device's saved default view, and its floor
  // (pages/sceneMirror: the floor was the one left behind).
  useEffect(() => {
    if (!manager) return;
    const m = readSceneMirror(manager);
    setViewMode(m.viewMode);
    setHasOverviewDefault(m.hasOverviewDefault);
    setCurrentFloor(m.floor);
  }, [manager]);

  // A press: the orders pages/sceneBridge decides, given in their order, each one's change mirrored for React.
  const tell = useCallback((a: SceneAsk): boolean => {
    if (!manager) return false;
    const m = manager;
    let answer = false;
    for (const o of sceneOrders(a, { viewMode: m.getViewMode(), hasFloor: (f) => m.floors.hasFloor(f) })) {
      switch (o.do) {
        case "overview": m.setViewMode("overview"); setViewMode("overview"); break;
        case "toggleView": setViewMode(m.toggleViewMode()); break;
        case "applyDefault": answer = m.applyOverviewDefault(); break;
        case "hasDefault": answer = m.hasOverviewDefault(); break;
        case "saveDefault": m.saveOverviewDefault(); setHasOverviewDefault(true); answer = true; break;
        case "floor": m.floors.switchToFloor(o.floor); setCurrentFloor(o.floor); break;
        case "notice": raiseNotice({ text: o.text, tone: "info" }); break;
      }
    }
    return answer;
  }, [manager, raiseNotice]);
  const home = useCallback(() => tell({ ask: "home" }), [tell]);
  const saveHome = useCallback(() => tell({ ask: "saveHome" }), [tell]);
  const toggleView = useCallback(() => { tell({ ask: "toggleView" }); }, [tell]);
  const pickFloor = useCallback((floor: number) => { tell({ ask: "floor", floor }); }, [tell]);
  const showFloor = useCallback((floor: number) => { tell({ ask: "showFloor", floor }); }, [tell]);

  // ⚠️ THE CHOSEN ROOM, ONE MODULE (architecture review, 2026-12-06; owner, 2026-12-06: "tap a room: its controls in
  // one strip"): every way of choosing a room says `chosen.choose(how)`; pages/chosenRoom frames it (once the scene is
  // shown, a choice made while it loads included), opens its strip and closes it (its ✕, another room, zoomed or
  // walked out of it, the view switched), hidden under anything opened over the map. The page only reports.
  const chosen = useChosenRoom({
    manager, view, viewMode, cameraRoom: room, currentFloor, onFloorChange: pickFloor, covered, roomDevices, hasScenes,
  });

  // When the model finishes loading, read which floors exist and adopt the
  // room/teleport anchors the scene fitted to THIS model (so the teleport menu
  // and room labels are correct regardless of the GLB's scale/orientation).
  useEffect(() => {
    if (!manager) return;
    const adopt = () => {
      setFloorsAvailable(manager.floors.getFloorsDetected());
      // Which devices are actually ON the 3D map — the SummaryBar's group
      // modals mark everything else as "not on the map" (it exists in HA but
      // has no geometry in this villa model).
      setSceneEntityIds(new Set(manager.mappedEntityIds()));
      const pts = manager.getCalibratedTeleportPoints();
      if (pts) {
        // Fitted rooms refresh; a room the owner added is kept; nothing is
        // written when nothing moved (surfaces.mergeTeleportPoints).
        const next = mergeTeleportPoints(pts, configRef.current.teleportPoints);
        if (next) update({ teleportPoints: next });
      }
    };
    // Once shown (at once if it already is), and again whenever the scene
    // re-fits rooms (e.g. a mirror toggle in Settings), so the teleport grid +
    // room labels reflect the change live.
    return manager.onScene(adopt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager]);

  // Room resolution: HA's own Area assignment wins whenever a device has
  // one; geometric detection (which room polygon the device's own mesh sits
  // inside) is the fallback for whatever HA hasn't organised into an Area
  // yet. Replaces the old "type a room into Advanced Settings" model — see
  // config/devicePlace.ts's resolveEntityRoom for the full reasoning. Recomputed
  // whenever HA's registry data changes (entityAreaNames — live, no reload,
  // see HAStateStore's *_registry_updated subscriptions), whenever the
  // entity list itself changes (a device newly mapped), or whenever the
  // scene's plan-to-world fit changes (the same onScene phases the
  // teleport-point adopt effect above uses — the geometric fallback needs a
  // fresh fit exactly like that effect does). Pushed to BOTH React (every
  // panel reads useConfig().resolvedRooms) and Babylon (SceneManager.
  // setResolvedRooms — badge grouping and motion-routing's room-highlight
  // read it there) so the two layers can never disagree.
  // ⚠️ NO SCENE IS NOT NO ROOMS (owner, 2026-11-24): with no 3D view (the villa pictures, or the scene still
  // loading) the villa's system's areas answer alone, the pictures' own outlines standing in for the scene's "which
  // drawn room" (PictureView's places), else nothing: every list, toast and glow still has its rooms.
  useEffect(() => {
    if (!manager) {
      const ids = roomIdSet(haIdsKey, mappedEntityIds, config.entityMap);
      setResolvedRooms(resolveRooms(ids, entityAreaNames, (id) => places?.roomOf(id) ?? null));
      return;
    }
    const recompute = () => {
      // EVERY entity Home Assistant has, on the map or stored (devicePlace.roomIdSet
      // says why the set is the union), by the one rule; the scene is the rule's
      // "which drawn room is this entity in" (EntityVisuals.roomForEntity).
      const ids = roomIdSet(haIdsKey, mappedEntityIds, config.entityMap);
      const resolved = resolveRooms(ids, entityAreaNames, (id) => manager.roomForEntity(id));
      manager.setResolvedRooms(resolved);
      setResolvedRooms(resolved);
    };
    // Now (HA's Areas alone may already answer), and on every phase after —
    // no replay, since it has just run.
    recompute();
    return manager.onScene(recompute, false);
  }, [manager, places, entityAreaNames, config.entityMap, mappedEntityIds, haIdsKey, setResolvedRooms]);

  const pinContinuous = useCallback(() => manager?.pinContinuous() ?? (() => {}), [manager]);
  const move = useCallback((x: number, y: number) => manager?.camera.setMovement(x, y), [manager]);

  return {
    manager, room, viewMode, currentFloor, floorsAvailable, hasOverviewDefault, mapCover, chosen,
    /** the brand icon: the saved default view (answers whether one existed) */
    home,
    /** its hold: this framing becomes the default (answers whether it could) */
    saveHome,
    toggleView, pickFloor, showFloor, pinContinuous, move,
    /** what the 3D canvas reports */
    canvas: { onManager: setManager, onFloorChange: setCurrentFloor, onRoomChange: setRoom },
  };
}
