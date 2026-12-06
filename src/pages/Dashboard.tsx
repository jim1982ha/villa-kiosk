// src/pages/Dashboard.tsx
// Main page: 3D canvas + HUD + panels + teleport + settings + onboarding.

import { PresenceWindow } from "@/components/hud/PresenceTile";
import { overlayOpen } from "@/hooks/useBackToClose";
import { keyIsForCamera } from "@/babylon/overviewKeys";
import { useInterval } from "@/hooks/useInterval";
import { Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import type { PicturePlaces } from "@/components/canvas/PictureView";
import { lazyReloading } from "@/utils/lazyReloading";
import VillaLoading from "@/components/canvas/VillaLoading";
import { reportDeviceView, shownDeviceView, subscribeDeviceView } from "@/utils/deviceVerdict";
import SummaryGroupPanel from "@/components/panels/SummaryGroupPanel";
import { Layers } from "lucide-react";
import HUD from "@/components/hud/HUD";
import RoomLabel from "@/components/hud/RoomLabel";
import RoomStrip from "@/components/hud/RoomStrip";
import { roomKey } from "@/config/roomKey";
import { useMapCover, type CoverRect } from "@/components/hud/mapCover";
import ConnectionBanner from "@/components/hud/ConnectionBanner";
import UpdateBanner from "@/components/hud/UpdateBanner";
import AnnouncementNotice from "@/components/hud/AnnouncementNotice";
import { AnnouncementsProvider } from "@/messages/AnnouncementsContext";
import { ConversationProvider } from "@/messages/ConversationContext";
import VestaWindow from "@/components/messages/VestaThread";
import AppNotice, { AppNoticeContext, useFailedCommandNotice, useRaisedNotices } from "@/components/hud/AppNotice";
import ProblemNotices from "@/components/hud/ProblemNotices";
import { NoticeStack } from "@/components/hud/Notice";
import FirstRunTips from "@/components/hud/FirstRunTips";
import SearchWindow from "@/components/hud/SearchWindow";
import SummaryBar from "@/components/hud/SummaryBar";
import TapRipple, { RIPPLE_LIFETIME_MS, type Ripple } from "@/components/hud/TapRipple";
import { hasSeenFirstRunTips } from "@/utils/viewPrefs";
import TeleportMenu from "@/components/teleport/TeleportMenu";
import { openDevice } from "@/components/panels/openDevice";
import PanelRouter from "@/components/panels/PanelRouter";
import { PanelActionsProvider, NO_PANEL_ACTIONS } from "@/components/panels/PanelActionsContext";
import { useOpenPanelActions } from "@/components/panels/useOpenPanelActions";
import DialogLayer from "@/components/common/DialogLayer";
import { useConfig } from "@/config/ConfigContext";
import { loadSyncBaseline, locationToAdopt } from "@/config/deviceConfig";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import RoomChoiceSheet, { type RoomChoice } from "@/components/hud/RoomChoiceSheet";
import { useProfile } from "@/auth/ProfileContext";
import { mayControlDevice, panelMapping, profileView, roleCan } from "@/auth/permissions";
import { doorsFor } from "@/auth/doors";
import { useAgent } from "@/agent/AgentContext";
import GuestReportModal from "@/components/fm/GuestReportModal";
import { useHA } from "@/ha/HAStateStore";
import { displayLabelFor } from "@/config/EntityMap";
import { deviceRoom, entityIdsKey, resolveRooms, roomIdSet } from "@/config/devicePlace";
import { deriveHaScenes, runnableScenes, scenesForRoom } from "@/config/haScenes";
import { CATEGORY_ICONS, CATEGORY_LABELS } from "@/config/EntityCategories";
import { deviceLook, lookMarks, storeLookSource } from "@/utils/deviceActivity";
import { chipRooms, shown as surfaceShown, mergeTeleportPoints, roomChoicesFor, type Surface } from "./surfaces";
import { START, screenReducer, type Screen, type ScreenAction } from "./screen";
import type { Doors } from "@/auth/doors";
import { isMotionSensor } from "@/config/BinarySensorClasses";
import { isQuickToggle } from "@/utils/quickAction";
import { HAServices } from "@/ha/HAServiceCalls";
import { installDailyAutoReload } from "@/utils/autoReload";
import type { SceneManager } from "@/babylon/SceneManager";
import type { ActivePanel } from "@/types/panel.types";
import type { TeleportPoint } from "@/types/scene.types";
import { VillaModelProvider, useVillaModelValue, useVillaSets, useDeviceIdentity } from "@/config/VillaModel";
import { deviceOf } from "@/config/deviceGroups";
import { categoryMembers, occupiedCategories, roomMembers, type ListSource } from "@/config/villaVisibility";
import AskDialog from "@/components/common/AskDialog";
import { readSceneMirror } from "./sceneMirror";

// Settings, Advanced Settings and the Cockpit are their own files, fetched the first time one opens: the villa's
// first screen no longer waits to read them. The service worker keeps every file of the build (asset-manifest.json),
// so opening one without a network still works. While its file is read, the window's backdrop shows the spinner.
// lazyReloading: a page left open across an update reopens for the new build's files instead of an error screen.
const SettingsModal = lazyReloading(() => import("@/components/settings/SettingsModal"));
const ConfigEditorModal = lazyReloading(() => import("@/components/settings/ConfigEditorModal"));
const CockpitModal = lazyReloading(() => import("@/components/cockpit/CockpitModal"));
// ⚠️ THE 3D VIEW IS ITS OWN FILE, FETCHED ONLY WHERE IT IS SHOWN (owner, 2026-11-24): a device given the villa
// pictures (deviceVerdict) never downloads the 3D engine (2.7 MB) nor the model. A device that shows it starts the
// fetch as the page opens (main.tsx), so it is in hand by the time this page mounts.
const BabylonCanvas = lazyReloading(() => import("@/components/canvas/BabylonCanvas"));
// The pictures likewise: a 3D device never reads them, and a pictures device starts their fetch in main.tsx.
const PictureView = lazyReloading(() => import("@/components/canvas/PictureView"));
const OPENING = (
  <DialogLayer className="modal-backdrop">
    <div className="spinner" role="status" aria-label="Opening…" style={{ margin: "auto" }} />
  </DialogLayer>
);


export default function Dashboard() {
  const { config, update, resolvedRooms, setResolvedRooms } = useConfig();
  const { role } = useProfile();
  const { connect, entities, suppressedEntityIds, ws, haConfig, subscribeAll, entityAreaNames } = useHA();
  // ⚠️ A ROOM FOR EVERY DEVICE, NOT FOR A LIST (architecture review, 2026-10-15): rooms were worked out for the ids on
  // the map and the stored mappings, and each new place that showed a device had to join that list — a fault on a sensor
  // the model does not draw had no room line (owner, 2026-10-15). Every entity Home Assistant has now gets its room by
  // the same rule. One string of ids, so a state push that changes no id recomputes nothing.
  const haIdsKey = useMemo(() => entityIdsKey(entities), [entities]);
  // ProfileGate does NOT guarantee a signed-in role before this page mounts
  // (v2.30.2's early scene preload — an explicit, informed trade-off, see
  // ProfileGate's modelPreloadable — mounts it pre-login on non-iOS
  // platforms) — `role` is genuinely null until then, so every capability
  // check below must (and does) treat that as "nothing allowed," same as an
  // unrecognised role would.
  const canControl = roleCan(role, "controlEntities");
  // Read inside the onScene effect below (which intentionally
  // only depends on [manager], so its closure would otherwise see a stale
  // config.teleportPoints from whenever that effect last ran).
  const configRef = useRef(config);
  configRef.current = config;
  const roleRef = useRef(role);
  roleRef.current = role;
  // Same reasoning, for the motion-toast subscription below (deps: [subscribeAll]).
  const resolvedRoomsRef = useRef(resolvedRooms);
  resolvedRoomsRef.current = resolvedRooms;

  // The canvas's view of its scene (babylon/sceneHandle): once that scene is torn down, a call on it does nothing.
  // Null for good on a device shown the villa pictures: every use below reads it as "no scene".
  const [manager, setManager] = useState<SceneManager | null>(null);
  // The 3D villa or its pictures: decided for this device before any 3D work, switched at once, and previewed while
  // Settings holds Pictures view unsaved (utils/deviceVerdict shownDeviceView). A switch swaps the pictures and the
  // 3D canvas here: the canvas unmounted frees its scene, mounted again it loads the model as on opening.
  const view = useSyncExternalStore(subscribeDeviceView, shownDeviceView);
  useEffect(() => { reportDeviceView(); }, []);
  // What the pictures say of the devices they draw (PictureView): "on the map" and the room of one with no area.
  const [places, setPlaces] = useState<PicturePlaces | null>(null);
  // WHAT IS ON SCREEN — the windows, the open device panel and where its Back
  // goes, the open room or category list, the Cockpit's tab, the fault and
  // guest report to start, Advanced Settings' focus — and every move between
  // them: one module, pages/screen. This page sends actions and mounts what
  // it says is open.
  // True only for a profile with viewAgent AND a configured agent — see
  // AgentProvider. Nothing about the agent renders otherwise (PLAN A8).
  const { visible: agentVisible } = useAgent();
  // Which windows this profile may open — Settings, Facility, the agent — said
  // ONCE (auth/doors) and handed to the top bar and the Cockpit, rather than
  // implied by which callbacks happen to be passed.
  const doors = useMemo(() => doorsFor(role, agentVisible), [role, agentVisible]);
  const [screen, dispatchScreen] = useReducer(
    (s: Screen, x: { a: ScreenAction; doors: Doors }) => screenReducer(s, x.a, x.doors), START);
  /** Every move goes through here, with this profile's doors. */
  const go = useCallback((a: ScreenAction) => dispatchScreen({ a, doors }), [doors]);
  const closePanel = useCallback(() => go({ type: "closePanel" }), [go]);
  const openSurface = useCallback((surface: Surface) => go({ type: "openWindow", window: surface }), [go]);
  const closeSurface = useCallback((surface: Surface) => go({ type: "closeWindow", window: surface }), [go]);
  const shown = (surface: Surface) => surfaceShown(screen.windows, surface, doors);
  const [room, setRoom] = useState<string | null>(null);
  // A room's devices — from a tapped zoomed-out room-cluster chip — or a
  // category's (a long-pressed top-bar filter): the SAME group modal a
  // bottom-bar tile uses. The open list is pages/screen's.
  const clusterGroup = screen.list?.kind === "room" ? screen.list : null;
  const categoryGroup = screen.list?.kind === "category" ? screen.list.category : null;
  // Live HA scenes (see config/haScenes.ts) — derived, not stored, so a scene
  // added/edited/removed in HA's own Scene Editor shows up here on the very
  // next entity update. Computed once here (not per-panel-open) since both
  // the cluster panel below AND SummaryBar's global tile need it.
  const allScenes = useMemo(
    () => deriveHaScenes(entities, suppressedEntityIds, resolvedRooms),
    [entities, suppressedEntityIds, resolvedRooms],
  );
  const [currentFloor, setCurrentFloor] = useState(1);
  const [floorsAvailable, setFloorsAvailable] = useState<number[]>([1]);
  /** The entities the loaded model's objects are named after (manager.mappedEntityIds) — the RAW scene set. What the
   *  rest of the page calls "on the map" is the villa model's `mappedEntityIds` below (these, plus every mapping's
   *  linked entity, dismissed ones out): two sets, two names (architecture review, 2026-10-14). */
  const [sceneEntityIds, setSceneEntityIds] = useState<Set<string>>(new Set());
  // A device with no badge/mesh of its own can still be represented ON the
  // map INDIRECTLY: it's some other mapped device's linkedEntityId (a switch,
  // or a camera's motion sensor driving its beam). Every "not on the map" / "devices offline" surface (HUD, the
  // SummaryBar group modals, Facility readiness) reads THIS augmented set
  // rather than the raw one, so a device like "AP Living Room LED" — no
  // geometry of its own, but the linkedEntityId of a mapped light switch —
  // stops being reported as missing from the map it's actually reachable
  // from. Recomputed from config, not baked into the raw set at load time,
  // so re-linking a device in Settings takes effect without a model reload.
  //
  // Which entities are on the map (the model's objects, plus every mapping's
  // linked and motion entity, dismissed ones out), which are dismissed, and
  // which a profile can see at all — decided once, by the villa model
  // (config/villaVisibility.ts), and read here as by every surface below.
  // On the pictures, the devices they draw stand for the model's objects (PictureView's places). ⚠️ BEFORE ANY
  // PICTURES EXIST every mapped device does (owner, 2026-11-24: with none made yet the summary tiles all vanished, as
  // nothing counted as on the map).
  useEffect(() => {
    if (places) setSceneEntityIds(places.mapped);
    else if (view === "pictures") setSceneEntityIds(new Set(Object.keys(config.entityMap)));
  }, [places, view, config.entityMap]);
  const villaSets = useVillaSets(sceneEntityIds);
  // the villa model, built once here and handed down (VillaModelProvider below): this page reads the same value
  const villa = useVillaModelValue(villaSets);
  const { dismissedIds, mappedEntityIds } = villaSets;
  // The scenes this profile may run, ONE list for the bar's Scene menu, Search and a room's scenes (runnableScenes).
  const haScenes = useMemo(() => {
    const covers = villa.visibleTo(role);
    return runnableScenes(allScenes, {
      listed: { has: (id) => id in villa.visibleEntities && covers.has(id) },
      mayControl: (id) => mayControlDevice(role, id, config.entityMap[id], entities[id]),
    });
  }, [allScenes, villa, role, config.entityMap, entities]);
  // Mirrored into a ref for the motion-toast subscription below, which reads
  // it from inside a subscribeAll callback set up once ([subscribeAll] only)
  // — a plain closure over the memo would freeze on whatever set existed at
  // subscribe time.
  const mappedIdsRef = useRef(mappedEntityIds);
  mappedIdsRef.current = mappedEntityIds;
  // Diagnostic/hidden-in-HA entities are excluded UNLESS they're actually on
  // the map (mappedEntityIds — real geometry, or linked/motion to
  // something that has it): the same distinction the map badge itself uses
  // (a UniFi AP's diagnostic "State" sensor someone deliberately bound to a
  // mesh stays visible). This is NOT "show every diagnostic entity in this
  // category" — an orphan RSSI/battery/uptime sensor that was never bound to
  // anything visual stays filtered out exactly like before, category by
  // category, entity by entity; only ones with real map presence get the
  // exception.
  //
  // isMappingAllowed(role, ...) matters here specifically because this list
  // is built directly from the RAW config.entityMap, bypassing the Babylon
  // layer entirely — unlike a room-cluster's entityIds (sourced from
  // EntityVisuals, which already never creates a badge for a denied-type
  // entity — see indexMeshes/resolveMeshToMapping), nothing upstream of this
  // computation has applied RBAC at all. Without this check, a category a
  // role CAN see (e.g. "access_control") could still list an individually
  // denied TYPE within it (a role that allows cameras but denies locks,
  // say) — connected-profile-aware from the start, not left to the shared
  // SummaryGroupPanel to somehow guess.
  // (the category's members: computed below, once the villa's hidden devices and its fold are known)
  // A model reload (modelLifecycle's generation, the canvas builds a new scene) may still call the old scene before
  // onManager(null) arrives: that call does nothing (babylon/sceneHandle), so nothing here drops the manager by hand.
  // Starts "overview" to match the actual landing view (see the one-shot
  // effect below): the HUD reads this to decide joystick vs. overview-help
  // in the bottom bar, and it used to default to "first-person" here, so the
  // joystick flashed on screen during the initial load before the one-shot
  // effect below caught up and flipped it — nothing is interactive yet
  // during loading anyway, so there's no reason this initial value should
  // ever have differed from the view the user actually lands in.
  const [viewMode, setViewMode] = useState<"first-person" | "overview">("overview");
  // A switch of view (utils/deviceVerdict) starts the new one as an opening does: the pictures' devices and rooms gone
  // with them, the 3D scene's set empty until its scene says, the overview camera, no room under the camera.
  const shownBefore = useRef(view);
  useEffect(() => {
    if (shownBefore.current === view) return;
    shownBefore.current = view;
    setPlaces(null);
    // (the pictures' own set is laid by the effect above, which reads `view`)
    if (view === "3d") setSceneEntityIds(new Set());
    setViewMode("overview");
    setRoom(null);
    setStrip(null);
  }, [view]);
  // Mirrors SceneManager.hasOverviewDefault() (a localStorage read) into React
  // state so the HUD button's pressed state updates immediately after
  // save/clear, without polling. Re-derived per manager since a model reload
  // swaps the manager but the saved device pose is still valid to show.
  const [hasOverviewDefault, setHasOverviewDefault] = useState(false);
  // General app notices (e.g. "this floor isn't modelled yet") — themed,
  // replaces a native alert() that used to break out of the kiosk's own
  // dark/light chrome entirely. See AppNotice.
  // What did not happen (a save refused, a number that was none, a command that failed) is raised the same way and
  // drawn apart (ProblemNotices), so news never replaces it.
  const { passing: notice, problems, raise: raiseNotice, expire: expireNotice, drop: dropProblem } = useRaisedNotices();
  useFailedCommandNotice(raiseNotice);
  // First-ever login on this device — see FirstRunTips/utils/viewPrefs'
  // hasSeenFirstRunTips docstring. Checked once, lazily, so it reflects
  // whatever was in localStorage when this component first mounted rather
  // than being re-evaluated (and potentially flipping on) on every render.
  const [showFirstRunTips, setShowFirstRunTips] = useState(() => !hasSeenFirstRunTips());
  /** Search (hud/SearchWindow), from the top bar's magnifier. */
  const [searchOpen, setSearchOpen] = useState(false);
  // Tap-acknowledgment ripples for the in-scene quick-toggle gesture (tap a
  // light/switch -> instant HA call, no panel) — see TapRipple's docstring
  // for why this exists instead of predicting the on/off outcome.
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const rippleIdRef = useRef(0);
  const spawnRipple = useCallback((x: number, y: number) => {
    const id = ++rippleIdRef.current;
    setRipples((prev) => [...prev, { id, x, y }]);
    setTimeout(() => setRipples((prev) => prev.filter((r) => r.id !== id)), RIPPLE_LIFETIME_MS);
  }, []);

  // Once-a-day auto-reload safety net (see utils/autoReload.ts) against a slow
  // background memory drift — only fires during its quiet overnight hour AND
  // when nothing's open AND no one's touched the kiosk recently, so it never
  // interrupts real use. "Nothing's open" is utils/reopen's (canReopenNow),
  // asked by autoReload itself; this says only whether anyone is near it.
  const lastInteractionRef = useRef(Date.now());
  useEffect(() => {
    const mark = () => { lastInteractionRef.current = Date.now(); };
    document.addEventListener("pointerdown", mark);
    document.addEventListener("keydown", mark);
    document.addEventListener("wheel", mark, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", mark);
      document.removeEventListener("keydown", mark);
      document.removeEventListener("wheel", mark);
    };
  }, []);
  // nobody near it for 5 min (an open window and unsent work are utils/reopen's to wait for)
  useEffect(() => installDailyAutoReload(() => Date.now() - lastInteractionRef.current > 5 * 60_000), []);

  // Auto-connect on load / refresh. We always reach HA through the same-origin
  // Supervisor proxy (token injected server-side), so no credentials are needed.
  useEffect(() => {
    connect().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The villa's location for sun tracking: Home Assistant's own, taken once — only while the villa has none set
  // (deviceConfig.locationToAdopt: never over a value typed in Settings, never before this device synced).
  const adoptedLocationRef = useRef(false);
  useEffect(() => {
    if (adoptedLocationRef.current || !haConfig) return;
    adoptedLocationRef.current = true;
    const loc = locationToAdopt(config, loadSyncBaseline(), haConfig);
    if (loc) update(loc);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [haConfig]);

  // Real-sun fallback: if HA has no sun.sun entity, refresh lighting hourly.
  // Depend on sun.sun SPECIFICALLY, not the whole `entities` map — `entities`
  // gets a new reference on every single state_changed event for ANY entity
  // in the house (see HAStateStore's setEntities), so depending on it here
  // re-ran this effect (and tore down/recreated the interval) on every
  // unrelated sensor update instead of only when sun.sun itself changes.
  const haSun = entities["sun.sun"];
  useEffect(() => {
    if (!manager) return;
    if (haSun) {
      manager.sun.applyHaSunState(haSun.state);
      return;
    }
    manager.sun.applyRealSun();
  }, [manager, haSun]);
  // Re-aimed every 15 minutes while no sun.sun entity drives it.
  useInterval(() => manager?.sun.applyRealSun(), manager && !haSun ? 1000 * 60 * 15 : null);

  const onEntityPicked = useCallback(
    (entityId: string, clientX: number, clientY: number) => {
      // RBAC: the scene already hides badges for denied entities, but the raw
      // 3D mesh is still tappable — the one panel gate (permissions.panelMapping).
      const mapping = panelMapping(entityId, config.entityMap, role, entities[entityId], { control: true });
      if (!mapping) return;

      // Simple on/off entities act in-world without the panel: a tap toggles
      // instantly. A long-press always opens the full panel instead (see
      // onEntityLongPressed below) — that's the deliberate, harder-to-trigger
      // action a "confirm before acting" gate would otherwise provide.
      const entity = entities[entityId];
      if (isQuickToggle(mapping, entity)) {
        HAServices.power(ws, entity, entityId);
        // No panel opens for this path, so nothing on screen changes until
        // HA's real state_changed round-trip lands — spawn a tap ripple right
        // at the tap point so the gesture itself reads as acknowledged. See
        // TapRipple's docstring for why this doesn't predict on/off.
        spawnRipple(clientX, clientY);
        return;
      }

      // Rich entities (sliders, streams, info) open their control panel as before.
      go({ type: "openDevice", panel: { entityId } });
    },
    [config.entityMap, entities, ws, role, spawnRipple],
  );

  // Long-press always opens the full control panel — even for quick-toggle
  // entities (lights/switches) — so brightness/colour stay reachable without the
  // panel popping up on every casual tap.
  const onEntityLongPressed = useCallback(
    (entityId: string, clientX: number, clientY: number) => {
      const mapping = panelMapping(entityId, config.entityMap, role, entities[entityId], { control: true });
      if (!mapping) return;
      // Acknowledge the HOLD itself, the moment it's recognised (the gesture
      // now fires mid-press, not on release — see TapRecognizer). Every
      // long-press gets this, on desktop mouse as much as on touch: the ripple
      // is plain DOM with no pointer-type gate, it was simply never spawned on
      // this path before, so a held mouse button gave no feedback at all.
      // Deliberately the SAME affordance the quick-toggle tap uses rather than
      // a second bespoke one — one "your gesture registered" language.
      spawnRipple(clientX, clientY);
      // Long-press opens the compact panel — the SAME one every device's
      // long-press opens (state/controls + the linked-entity switch from
      // shared BasePanel chrome, see PanelActionsContext). A camera's own tap
      // already jumps into the live feed (its quick action, exactly like a
      // light's tap is an instant toggle — see quickAction.ts), so a camera
      // long-press asks PanelRouter for the compact panel explicitly
      // (`detail`) instead of repeating the feed. Every other type has no
      // distinct quick action, so tap and long-press already land on the same
      // panel with no flag needed — see ActivePanel's docstring for the full
      // reasoning.
      go({ type: "openDevice", panel: { entityId, detail: mapping.type === "camera" } });
    },
    // `entities` is read (the category — and so the permission — can depend
    // on a device's device_class); it was missing, so this judged a stale one.
    [config.entityMap, entities, role, spawnRipple],
  );

  // Announce motion the moment it's detected, wherever it happens: a brief
  // toast naming the room and the device that saw it. Subscribes to the raw
  // state stream (not `entities`) so it fires exactly once per transition
  // rather than on every unrelated re-render. Only OFF->ON edges announce;
  // a sensor already "on" when the page loads doesn't fire a stale alert.
  useEffect(() => {
    const wasOn = new Map<string, boolean>();
    return subscribeAll((e) => {
      const id = e.entity_id;
      // A motion/presence detector — BinarySensorClasses.isMotionSensor, the
      // one rule (device_class, or its id when HA reports none).
      if (!isMotionSensor(id, e.attributes?.device_class as string | undefined)) return;
      // A profile that may not see motion sensors (the guest's) is not told
      // about motion either (2.496.210).
      if (!profileView(roleRef.current).motion) return;
      const map = configRef.current.entityMap[id];
      // Only announce a sensor actually configured somewhere in the app —
      // real geometry in the model, or another mapping's Linked entity /
      // Motion sensor field (see mappedEntityIds above). Without
      // this, any motion/presence/occupancy sensor HA happens to expose
      // fires the toast, configured or not.
      if (!mappedIdsRef.current.has(id)) return;

      const on = e.state === "on";
      const prev = wasOn.get(id);
      wasOn.set(id, on);
      if (!on || prev === undefined || prev) return; // only a fresh off->on edge

      const label = displayLabelFor(id, map?.label, e.attributes?.friendly_name as string | undefined);
      const room = deviceRoom(resolvedRoomsRef.current, id);
      // One phrasing for every source: the ROOM alone when known ("Motion
      // detected · Guest Bathroom"), never room + device suffixed together —
      // a camera's own motion entity has no `room` mapped and falls back to
      // its label ("Parking Motion"), which already reads as a place. Used to
      // append "— {label}" whenever a room WAS known too (a plain device
      // occupancy sensor's label, e.g. "Motion4 Occupancy"), so the identical
      // event read differently depending only on which entity fired it.
      raiseNotice({ text: room ? `Motion detected · ${room}` : `Motion detected · ${label}`, tone: "active" });
    });
  }, [subscribeAll, raiseNotice]);

  // The panel an entity opens to LOOK: the category decides (the same gate,
  // without control); the panel's own controls enforce RBAC for any action
  // inside. Null when this profile may not see it — and then nothing opens,
  // no window closes and no Back step is recorded (panelNav).
  const panelFor = useCallback(
    (entityId: string): ActivePanel | null => {
      return panelMapping(entityId, config.entityMap, role, entities[entityId], { control: false }) ? { entityId } : null;
    },
    [config.entityMap, entities, role],
  );

  // ⚠️ A DEVICE, NOT AN ENTITY (2.496.260). Cockpit, the Agent, Facility and
  // the summary bar speak of a DEVICE — a fault on a pump plug's energy meter
  // is about the pump — so they open what the map's badge for that device
  // opens (deviceGroups.deviceOf), and the reading they named is listed in it
  // ("Also on this device"). A device list's row and the camera's next/prev
  // name ONE entity and still open exactly it.
  const identity = useDeviceIdentity();
  /** The panel a DEVICE named by any of its entities opens — what a device row, a hand-over and "can this row be
   *  opened" all ask (architecture review scan 2, 2026-10-19: the presence window rebuilt `!!panelFor(deviceOf(id))`
   *  inline, to be kept in step with the hand-over by hand — 2.496.416 was that pairing). */
  const devicePanel = useCallback((entityId: string) => panelFor(identity.deviceOf(entityId)), [panelFor, identity]);
  /** A device from the bottom bar: a fresh open. */
  const openDevicePanel = useCallback(
    (entityId: string) => go({ type: "openDevice", panel: devicePanel(entityId) }),
    [devicePanel, go],
  );
  /** A window hands a device over: the device's panel opens and the window
   *  closes — only when there IS a panel to open (pages/screen). */
  const handOver = useCallback(
    (from: Surface, entityId: string) => go({ type: "handOver", from, panel: devicePanel(entityId) }),
    [devicePanel, go]);
  /** A device opened from the open room or category list (the list closes). */
  const openFromList = useCallback(
    (entityId: string) => go({ type: "openFromList", panel: panelFor(entityId) }), [panelFor, go]);
  // The open panel's header actions — Back, readings, edit, report, badge,
  // the linked switch and its "ask first" — are components/panels/
  // useOpenPanelActions'; this page only provides them and draws the dialog.
  // Each device's marks, the villa model's ONE value (VillaModel `marks`: critical, hidden, an amber Cockpit issue),
  // handed as it is to the map, the open window and the room chooser, as the room lists read it: a critical device that
  // lost contact is red, a hidden one quiet (in no Cockpit list), one with a fault or late maintenance its amber "!"
  // (architecture review N: this page gathered them itself, folding two a second time).
  const marks = villa.marks;
  const isHidden = marks.isHidden;
  useEffect(() => { manager?.setDeviceMarks(marks); }, [manager, marks]);
  // What the HUD covers of the map (its bars, rail and tiles, measured off the page): room chips are drawn clear of it.
  const [mapCover, setMapCover] = useState<CoverRect[]>([]);
  useMapCover(setMapCover);
  useEffect(() => { manager?.setMapCover(mapCover); }, [manager, mapCover]);
  // ...and every window (the open one's header, the room chooser) as THIS profile sees the villa: its badge's amber
  // "!" is a card its own Cockpit lists, as the window's warning sign reads (VillaModel marksFor). The map is the same
  // for everyone.
  const windowMarks = useMemo(() => villa.marksFor(role), [villa, role]);
  // What a category's list and a room's are drawn from: one source, so the two cannot list a device differently.
  const listSource = useMemo<ListSource>(() => ({
    entityMap: config.entityMap, entities, dismissed: dismissedIds,
    suppressed: suppressedEntityIds, mapped: mappedEntityIds,
    isHidden, deviceOf: (id) => deviceOf(identity.folding, id),
  }), [config.entityMap, entities, suppressedEntityIds, mappedEntityIds, dismissedIds, isHidden, identity.folding]);
  // the families with something in them: only those have a top bar button (owner, 2026-11-14); null while loading
  const statesIn = Object.keys(entities).length > 0;
  const families = useMemo(() => occupiedCategories(role, listSource, statesIn), [role, listSource, statesIn]);
  // a family's list open when its last device leaves it closes (its button is gone)
  useEffect(() => {
    if (categoryGroup && families && !families.has(categoryGroup)) go({ type: "closeList" });
  }, [categoryGroup, families, go]);
  const categoryGroupEntityIds = useMemo(
    () => (categoryGroup ? categoryMembers(role, categoryGroup, listSource) : []),
    [categoryGroup, role, listSource]);
  /** A room's devices, as holding the room's chip lists them (its list, the room strip's Devices). */
  const roomDevices = useCallback(
    (room: string) => roomMembers(role, room, { ...listSource, roomOf: (id) => deviceRoom(resolvedRooms, id) }),
    [role, listSource, resolvedRooms]);
  // ⚠️ A CHOSEN ROOM'S STRIP (owner, 2026-12-06: "tap a room: its controls in one strip"; hud/RoomStrip): every way of
  // choosing ONE room (the Rooms picker, a room chip's tap, Search's Go, the floor's hold dial, a room line of the
  // pictures) frames it as before and shows its controls under the top bar. It closes at its ✕, when another room is
  // chosen, and when the view leaves the room: zoomed out of it in the overview (SceneManager.onRoomFocusEnd), walked
  // out of it in first person (`arrived`: once the camera stood in it, so the glide there through other rooms does
  // not close it), or the view switched.
  const [strip, setStrip] = useState<{ room: string; arrived: boolean } | null>(null);
  const chooseRoom = useCallback((name: string | null) => setStrip(name ? { room: name, arrived: false } : null), []);
  // The open device as it is set NOW (components/panels/openDevice): its window, header and actions all read this, so a
  // change made in Advanced Settings or on another tablet shows at once. Removed, or no longer this profile's to see:
  // the window closes.
  const activePanel = useMemo(
    () => openDevice(screen.nav.panel, config.entityMap, role, entities), [screen.nav.panel, config.entityMap, role, entities]);
  const panelGone = !!screen.nav.panel && !activePanel;
  useEffect(() => { if (panelGone) closePanel(); }, [panelGone, closePanel]);
  const openPanel = useOpenPanelActions({
    screen, open: activePanel, go, panelFor, readingsOf: identity.readingsOf, doors, marks: windowMarks,
  });
  const linkedAsk = openPanel.linkedAsk;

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

  // Tap the brand icon (see HUD.tsx's .hud-brand + useHomeAnchor) → jump to
  // the saved default. Unlike the old floor-stack anchor button (overview
  // mode only), this icon is always visible, so a press from first-person
  // switches into overview FIRST — setViewMode("overview") already applies
  // the saved default itself (or auto-fits, if none), see
  // SceneManager.setViewMode — before reporting whether one existed.
  const applyOverviewDefault = useCallback((): boolean => {
    if (!manager) return false;
    if (manager.getViewMode() !== "overview") {
      manager.setViewMode("overview");
      setViewMode("overview");
      return manager.hasOverviewDefault();
    }
    return manager.applyOverviewDefault();
  }, [manager]);

  // Long-press / right-click the brand icon → (re)define the default as the
  // CURRENT overview framing. Meaningless outside overview (there's no
  // framing to capture) — same guard SceneManager.saveOverviewDefault
  // already enforces; the boolean return just lets the confirmation flash
  // say so instead of silently doing nothing.
  const saveOverviewDefault = useCallback((): boolean => {
    if (!manager || manager.getViewMode() !== "overview") return false;
    manager.saveOverviewDefault();
    setHasOverviewDefault(true);
    return true;
  }, [manager]);

  const onFloorChange = useCallback(
    (floor: number) => {
      if (!manager) return;
      if (manager.floors.hasFloor(floor)) {
        manager.floors.switchToFloor(floor);
        setCurrentFloor(floor);
      } else {
        // Floor not modelled yet.
        raiseNotice({ text: `Floor ${floor} isn't modelled yet, coming soon.`, tone: "info" });
      }
    },
    [manager, raiseNotice],
  );

  // Picking a floor chip in the Rooms dial. The dial reveals that floor's room
  // chips regardless (HUD-local state); this only decides what the SCENE does,
  // and it must PRESERVE the current view mode:
  //   • Overview  → switch to that storey and frame the whole floor (this
  //                 device's saved bird's-eye default, or the auto-fit).
  //   • First-person → do nothing to the camera/mode. You're browsing to a room;
  //                 picking one then teleports (and switches floors) in first-
  //                 person. Forcing overview here was the bad UX being reported.
  const handleShowFloor = useCallback(
    (floor: number) => {
      if (!manager) return;
      if (manager.getViewMode() === "overview") {
        onFloorChange(floor);
        manager.applyOverviewDefault();
      }
    },
    [manager, onFloorChange],
  );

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

  const handleTeleport = useCallback(
    (point: TeleportPoint) => {
      // no scene to fly (the villa pictures): the room's strip alone (its Devices is what holding its chip lists)
      if (!manager) {
        if (view === "3d") return;
        closeSurface("rooms");
        chooseRoom(point.name);
        return;
      }
      // Switch floors in BOTH camera modes: floor visibility is real now
      // (split-structure GLBs hide the upper storey), so panning the
      // bird's-eye camera to a 2F room must also reveal the 2F.
      if (point.floor !== currentFloor) {
        onFloorChange(point.floor);
      }
      manager.navigateTo(point);
      chooseRoom(point.name);
      closeSurface("rooms");
    },
    [manager, view, currentFloor, onFloorChange, closeSurface, chooseRoom],
  );

  // Tapping a room-cluster chip on the map does the SAME thing tapping that
  // room in the radial dial does (HUD's onRadialPick) — navigate to its
  // saved viewpoint — so the one gesture always has the one effect,
  // wherever "this room" is currently represented on screen. teleportPoints
  // already carries a per-room camera pose calibrated to fully frame that
  // specific room (see SceneManager.navigateTo/roomSpawn), so there's
  // nothing villa-specific to compute here. A room with no saved point
  // (e.g. the catch-all "Other" bucket) falls back to the long-press
  // behaviour — the entity list — rather than silently doing nothing.
  /** Rooms offered by a merged chip's tap, until one is chosen. */
  const [roomChoices, setRoomChoices] = useState<RoomChoice[] | null>(null);

  const goToRooms = useCallback(
    (rooms: string[]) => {
      // ── Tapping a room ALWAYS shows that room's badges ─────────────────
      // One call, no branches, no outcome to inspect. focusRoom exempts the
      // room from grouping (unconditional — see its docstring) and frames it;
      // it cannot report failure because there is no failure mode left to
      // report. Everything that used to sit here — "can it declutter?", a
      // saved-viewpoint fallback, a device-list fallback — existed to choose
      // between outcomes, and choosing is precisely what made one gesture
      // behave three different ways.
      //
      // In particular this must NEVER open the device list. A modal over the
      // map is not "showing the room"; it is the answer to a different
      // question (long-press, which still opens it), and reaching it from a
      // plain tap is what the report was about.
      manager?.focusRooms(rooms);
    },
    [manager],
  );

  /**
   * Press-and-hold on a room chip. A chip that names ONE room hands its devices
   * to the summary panel, as it always has. A MERGED chip asks which of its
   * rooms you meant instead — that question moved here from the plain tap in
   * 2.304.0, because a tap is the "show me" gesture and answering it with a
   * modal is the same mistake as answering it with a device list. Hold is where
   * this app puts every "give me the options" action.
   */
  const handleClusterHeld = useCallback(
    (room: string, entityIds: string[], roomNames: string[]) => {
      const merged = chipRooms(roomNames, room);
      if (merged.length > 1) {
        const looks = storeLookSource(entities, { ...config, ...lookMarks(windowMarks) });
        setRoomChoices(roomChoicesFor(merged, entityIds, (id) => deviceRoom(resolvedRooms, id),
          (id) => (entities[id] ? deviceLook(id, looks) : undefined)));
        return;
      }
      go({ type: "openList", list: { kind: "room", room, entityIds } });
    },
    [resolvedRooms, entities, config, windowMarks, go],
  );

  const handleClusterTapped = useCallback(
    (room: string, _entityIds: string[], roomNames: string[]) => {
      // A chip that swallowed other chips stands for SEVERAL rooms, and a short
      // tap now goes to all of them at once: the camera frames their union and
      // every one of them is exempted from grouping, so what lands on screen is
      // the devices themselves and not another chip.
      //
      // It used to ask "which room did you mean?" in a modal, on the reasoning
      // that flying to whichever room won the chip's label would pick for the
      // user. The reasoning was sound and the answer was wrong: a plain tap is
      // the "show me" gesture, and answering it with a question is the same
      // mistake as answering it with a device list (see goToRooms). The
      // chooser is still there for when narrowing to ONE room is what you
      // want — it moved to press-and-hold, which is where this app puts every
      // "give me the options" action.
      const rooms = chipRooms(roomNames, room);
      goToRooms(rooms);
      // one room's strip; a merged chip's several rooms have none (its hold chooses one)
      chooseRoom(rooms.length === 1 ? rooms[0] : null);
    },
    [goToRooms, chooseRoom],
  );

  // ── Hover tooltip: what is this badge? ────────────────────────────────
  // Mouse only. A touch device has no hover state, and the same gesture there
  // is already a tap that opens the panel, so a tooltip would either never
  // show or fight the tap. Throttled to one hit-test per animation frame:
  // pointermove fires far more often than the answer can change.
  // The one place the app decides what a device is called (useEntityLabel).
  const entityLabel = useEntityLabel();
  const [hoverBadge, setHoverBadge] = useState<{ id: string; x: number; y: number } | null>(null);
  const hoverRaf = useRef(0);
  useEffect(() => {
    if (!manager) return;
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      // Only while the pointer is genuinely over the 3D view. The listener is
      // on the window (a badge is a GUI control on the canvas, not a DOM node,
      // so there is no element to hover), which means it also hears about the
      // camera feed, every panel and every modal — and it was naming badges
      // that happen to sit behind whatever the user is actually looking at.
      // Anything drawn OVER the villa is a different surface with its own
      // labelling, so the tooltip stops at the canvas.
      if (!(e.target instanceof Element) || !e.target.classList.contains("babylon-canvas")) {
        setHoverBadge(null);
        return;
      }
      const { clientX, clientY } = e;
      if (hoverRaf.current) return;
      hoverRaf.current = requestAnimationFrame(() => {
        hoverRaf.current = 0;
        const id = manager.hoverBadgeAt(clientX, clientY);
        setHoverBadge(id ? { id, x: clientX, y: clientY } : null);
      });
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(hoverRaf.current);
      hoverRaf.current = 0;
    };
  }, [manager]);

  const pinContinuous = useCallback(() => manager?.pinContinuous() ?? (() => {}), [manager]);

  // The view leaves a chosen room: zoomed out of it in the overview, walked out of it in first person (`strip` above).
  useEffect(() => {
    if (!manager || !strip || viewMode !== "overview") return;
    return manager.onRoomFocusEnd(() => setStrip(null));
  }, [manager, strip, viewMode]);
  useEffect(() => {
    if (viewMode !== "first-person" || !strip) return;
    const here = !!room && roomKey(room) === roomKey(strip.room);
    if (here && !strip.arrived) setStrip({ ...strip, arrived: true });
    else if (!here && strip.arrived) setStrip(null);
  }, [room, strip, viewMode]);
  // a switch of camera leaves the room as it was framed
  useEffect(() => { setStrip(null); }, [viewMode]);

  // Swap between first-person walking and the bird's-eye overview camera.
  const toggleViewMode = useCallback(() => {
    if (!manager) return;
    setViewMode(manager.toggleViewMode());
  }, [manager]);

  // ⚠️ ESCAPE LEAVES FPS MODE (owner, 2026-11-12), back to the overview, only when nothing is open: read FIRST (window,
  // capture) so a window, menu or field the press is for still takes it, and is not counted closed before this looks.
  useEffect(() => {
    if (viewMode !== "first-person") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.repeat && !overlayOpen() && keyIsForCamera(e)) toggleViewMode();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [viewMode, toggleViewMode]);

  // ⚠️ "/" OPENS SEARCH (owner, 2026-12-06), on a laptop or a TV, only when no window is open and no field has the key
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || overlayOpen() || !keyIsForCamera(e)) return;
      e.preventDefault();
      setSearchOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <VillaModelProvider value={villa}>
    <AppNoticeContext.Provider value={raiseNotice}>
    {/* the page's one watch on the villa's announcements: the notice and the Cockpit's Notifications read it */}
    <AnnouncementsProvider>
    {/* ...and on this profile's conversation with VESTA: the robot, Messages' pinned thread and "Ask VESTA" read it */}
    <ConversationProvider>
      {/* the same "Loading the villa…" the 3D view then shows with its % (VillaLoading), from the first frame */}
      <Suspense fallback={<VillaLoading />}>
        {view === "pictures" ? (
          <PictureView onEntityPicked={onEntityPicked} onEntityLongPressed={onEntityLongPressed}
            onClusterPicked={handleClusterHeld} onRoomPicked={chooseRoom} marks={marks}
            cover={mapCover} onPlaces={setPlaces} />
        ) : (
          <BabylonCanvas
            onManager={setManager}
            onEntityPicked={onEntityPicked}
            onEntityLongPressed={onEntityLongPressed}
            onClusterPicked={handleClusterHeld}
            onClusterTapped={handleClusterTapped}
            onFloorChange={(f) => setCurrentFloor(f)}
            onRoomChange={setRoom}
            // straight to where the upload button is (it opened Settings on General, which has none: UI scan, 2026-11-10)
            onNeedModel={() => openSurface("configEditor")}
          />
        )}
      </Suspense>

      <RoomLabel room={room} />

      <TapRipple ripples={ripples} />

      {role && showFirstRunTips && (
        <FirstRunTips onClose={() => setShowFirstRunTips(false)} has3d={view === "3d"} />
      )}

      {/* EVERY notice of the villa view, in one column under the top bar, drawn by one piece (Notice) — the most
          lasting first: the connection (the only signal that survives the phone tier, where the top bar's dot is
          hidden), a new version, what did not happen (a failed tap, a save), what the villa announced, then what just
          happened. The 3D canvas's own joins it. */}
      <NoticeStack>
        {/* first, right under the top bar: the chosen room's strip; its slot stays, so the map can keep clear of it */}
        <div className="room-strip">
          {/* hidden (not closed) under anything opened over the map: back to it when that closes */}
          {strip && !screen.list && !activePanel && !Object.values(screen.windows).some(Boolean) && !searchOpen
            && !roomChoices && (
            <RoomStrip key={strip.room} room={strip.room} entityIds={roomDevices(strip.room)}
              hasScenes={scenesForRoom(haScenes, strip.room).length > 0} canControl={canControl}
              onDevices={() => go({ type: "openList", list: { kind: "room", room: strip.room, entityIds: roomDevices(strip.room) } })}
              onScenes={() => go({ type: "openList",
                list: { kind: "room", room: strip.room, entityIds: roomDevices(strip.room), at: "scenes" } })}
              onClose={() => setStrip(null)} />
          )}
        </div>
        <ConnectionBanner />
        <UpdateBanner />
        <ProblemNotices raised={problems} onDrop={dropProblem} />
        <AnnouncementNotice go={go} />
        <AppNotice message={notice} onExpire={expireNotice} />
      </NoticeStack>

      <HUD
        currentFloor={currentFloor}
        floorsAvailable={floorsAvailable}
        onShowFloor={handleShowFloor}
        onOpenTeleport={() => openSurface("rooms")}
        onNavigateRoom={handleTeleport}
        doors={doors}
        onOpenSettings={() => openSurface("settings")}
        onMove={(x, y) => manager?.camera.setMovement(x, y)}
        viewMode={viewMode}
        onToggleViewMode={toggleViewMode}
        hasOverviewDefault={hasOverviewDefault}
        onApplyOverviewDefault={applyOverviewDefault}
        onSaveOverviewDefault={saveOverviewDefault}
        // the top bar's Cockpit: always Inbox › Issues (owner, 2026-11-14), never the sub-tab its unread would pick
        onOpenCockpit={() => go({ type: "openWindow", window: "cockpit", tab: "messages", inbox: "issues" })}
        onAskVesta={() => openSurface("vesta")}
        onOpenCategory={(category) => go({ type: "openList", list: { kind: "category", category } })}
        onShowTips={() => setShowFirstRunTips(true)}
        onOpenSearch={() => setSearchOpen(true)}
        families={families}
        onOpenPresence={() => openSurface("presence")}
        has3d={view === "3d"}
      />

      {/* Bottom dashboard strip — scene / quick-action / summary tiles,
          auto-derived from live entities. Centred so it sits between the
          bottom bar's corner controls (view toggle / joystick). */}
      <SummaryBar
        onOpenEntity={openDevicePanel}
        scenes={haScenes}
      />
      {searchOpen && (
        <SearchWindow scenes={haScenes} onClose={() => setSearchOpen(false)} onGoToRoom={handleTeleport}
          onOpenEntity={openDevicePanel} />
      )}

      {/* VESTA's conversation, its own window (owner, 2026-10-29: "a dedicated icon in the top bar, next to the robot") */}
      {shown("vesta") && <VestaWindow onClose={() => closeSurface("vesta")} canOpenPage={doors.facility} />}
      {shown("presence") && (
        <PresenceWindow onClose={() => closeSurface("presence")} onOpenEntity={(id) => handOver("presence", id)}
          canOpen={(id) => devicePanel(id) !== null} />
      )}
      {shown("rooms") && (
        <TeleportMenu
          manager={manager}
          currentFloor={currentFloor}
          onClose={() => closeSurface("rooms")}
          onTeleport={handleTeleport}
        />
      )}

      {activePanel && (
        <PanelActionsProvider value={openPanel.actions ?? NO_PANEL_ACTIONS}>
          <PanelRouter
            active={activePanel}
            onClose={closePanel}
            pinContinuous={pinContinuous}
            onOpenEntity={(id) => go({ type: "switchPanel", panel: panelFor(id) })}
          />
        </PanelActionsProvider>
      )}
      {linkedAsk.asking && (
        <AskDialog title={linkedAsk.asking.question} confirmLabel={linkedAsk.asking.confirmLabel} danger
          onConfirm={linkedAsk.confirm} onCancel={linkedAsk.cancel} />
      )}

      {/* Hover tooltip: the badge's name, follows the pointer. pointer-events
          are off so it can never become the hover target itself and flicker. */}
      {hoverBadge && (
        <div
          className="badge-tooltip"
          style={{ left: hoverBadge.x, top: hoverBadge.y }}
          role="tooltip"
        >
          {entityLabel(hoverBadge.id)}
        </div>
      )}
      {roomChoices && (
        <RoomChoiceSheet
          choices={roomChoices}
          onClose={() => setRoomChoices(null)}
          onPick={(room) => {
            setRoomChoices(null);
            // framed where there is a scene, and its strip shown either way, as handleTeleport does
            if (manager) goToRooms([room]);
            chooseRoom(room);
          }}
        />
      )}
      {clusterGroup && (
        <SummaryGroupPanel
          group={{ title: clusterGroup.room, icon: Layers, entityIds: [...clusterGroup.entityIds] }}
          canControl={canControl}
          onClose={() => go({ type: "closeList" })}
          onOpenEntity={openFromList}
          roomScenes={scenesForRoom(haScenes, clusterGroup.room)}
          atScenes={clusterGroup.at === "scenes"}
          // Same rule as the category browse (Dashboard.tsx's categoryGroup,
          // below) and for the same reason: every id in clusterGroup.entityIds
          // came from EntityVisuals.updateClusters, which only ever includes
          // entities that already have a real badge/mesh — so there is no
          // "orphan diagnostic sensor" case here to filter, only "diagnostic
          // entity someone deliberately bound to the villa", which this list
          // should show like any other room member (matches this modal's own
          // count, which stopped excluding them for the identical reason).
          filterSuppressed={false}
        />
      )}

      {categoryGroup && (
        <SummaryGroupPanel
          group={{ title: CATEGORY_LABELS[categoryGroup], icon: CATEGORY_ICONS[categoryGroup], entityIds: categoryGroupEntityIds }}
          canControl={canControl}
          onClose={() => go({ type: "closeList" })}
          onOpenEntity={openFromList}
          // categoryGroupEntityIds has ALREADY applied the precise
          // suppressed/diagnostic filtering (mapped-on-the-map entities kept,
          // orphan diagnostic sensors dropped) — this modal's own blanket
          // filterSuppressed=true default would otherwise strip the
          // legitimately-kept ones straight back out again.
          //
          // Load-bearing invariant, not a coincidence: mappedEntityIds here
          // is the SAME villa-model reference categoryGroupEntityIds
          // filtered against above. Every suppressed entity that survived
          // that filter is therefore, by construction, also in this set —
          // so SummaryGroupPanel's own onMap/offMap split (which reads THIS
          // prop) can never place a diagnostic entity under "Not on the
          // map"; it always lands in the on-map, room-grouped list instead.
          // If this prop is ever swapped for a differently-computed set,
          // that guarantee breaks — keep the two in lockstep.
          filterSuppressed={false}
        />
      )}

      {shown("cockpit") && (
        <Suspense fallback={OPENING}>
        <CockpitModal
          onClose={() => closeSurface("cockpit")}
          onOpenEntity={(id) => handOver("cockpit", id)}
          doors={doors}
          tab={screen.cockpitTab}
          onTab={(tab) => go({ type: "cockpitTab", tab })}
          reportFaultFor={screen.faultFor ?? undefined}
          onFaultFormOpened={() => go({ type: "faultFormOpened" })}
          onRaiseTicket={(id) => go({ type: "raiseTicket", id })}
          editTicket={screen.ticketFor ?? undefined}
          onEditTicket={(id) => go({ type: "editTicket", id })}
          onTicketEditOpened={() => go({ type: "ticketEditOpened" })}
          onReportProblem={() => go({ type: "reportProblem" })}
          focusFaults={screen.faultsFocus ?? undefined}
          inboxStart={screen.inboxStart ?? undefined}
          onOpenFaults={(ids) => go({ type: "openFaults", ids })}
        />
        </Suspense>
      )}


      {screen.guestReportFor !== null && (
        <GuestReportModal
          entityId={screen.guestReportFor || undefined}
          onClose={() => go({ type: "closeGuestReport" })}
        />
      )}

      {shown("settings") && (
        <Suspense fallback={OPENING}>
        <SettingsModal
          manager={manager}
          onClose={() => closeSurface("settings")}
          // ── ADVANCED SETTINGS NESTS OVER SETTINGS, IT DOES NOT REPLACE IT ──
          // Settings STAYS MOUNTED underneath. Until 2.337.0 this closed it in
          // the same commit that opened Advanced — a SWAP — and that one line
          // cost five releases of the dismissal stack compensating for it from
          // the outside: a surface leaving and another arriving at the same
          // instant makes "what is on top" ambiguous for exactly as long as it
          // takes React to settle, and every Back press landing in that window
          // was answered by a handler belonging to a component that no longer
          // existed. Nesting is what the stack was built for, so the hazard is
          // deleted rather than worked around.
          onOpenConfigEditor={() => openSurface("configEditor")}
          tab={screen.settingsTab}
          onTab={(tab) => go({ type: "settingsTab", tab })}
        />
        </Suspense>
      )}

      {/* Config Editor as a modal OVER the live villa (not a route) — leaving
          it returns to Settings with no GLB reload; edits already applied live. */}
      {shown("configEditor") && (
        <Suspense fallback={OPENING}>
        <ConfigEditorModal
          focusEntityId={screen.editorFocus ?? undefined}
          // Just close this one. Settings is still mounted underneath if it
          // was the way in, and was never opened if a device panel was — so
          // there is nothing to restore and nothing to decide.
          onBack={() => closeSurface("configEditor")}
          viewHeadingDeg={manager ? () => manager.viewHeadingDeg() : undefined}
        />
        </Suspense>
      )}
    </ConversationProvider>
    </AnnouncementsProvider>
    </AppNoticeContext.Provider>
    </VillaModelProvider>
  );
}
