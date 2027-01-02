// src/pages/Dashboard.tsx
// Main page: 3D canvas + HUD + panels + teleport + settings + onboarding.

import { leaveOpenForms } from "@/hooks/openForms";
import { useIssueLink } from "@/hooks/useIssueLink";
import { issueNotOpen } from "@/utils/issueLink";
import { useFmData } from "@/fm/FmDataContext";
import { PresenceWindow } from "@/components/hud/PresenceTile";
import { Fragment, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PicturePlaces } from "@/components/canvas/PictureView";
import { lazyReloading } from "@/utils/lazyReloading";
import VillaLoading from "@/components/canvas/VillaLoading";
import { reportDeviceView, shownDeviceView, subscribeDeviceView } from "@/utils/deviceVerdict";
import SummaryGroupPanel from "@/components/panels/SummaryGroupPanel";
import { Layers, ToggleRight } from "lucide-react";
import HUD from "@/components/hud/HUD";
import RoomLabel from "@/components/hud/RoomLabel";
import RoomStrip from "@/components/hud/RoomStrip";
import { useSceneBridge } from "./useSceneBridge";
import { useVillaKeys } from "./useVillaKeys";
import { useBadgeHover } from "./useBadgeHover";
import ConnectionBanner from "@/components/hud/ConnectionBanner";
import UpdateBanner from "@/components/hud/UpdateBanner";
import AnnouncementNotice from "@/components/hud/AnnouncementNotice";
import { AnnouncementsProvider, useAnnouncements, type MessagesWorld } from "@/messages/AnnouncementsContext";
import VestaWindow from "@/components/messages/VestaThread";
import AppNotice, { AppNoticeContext, useFailedCommandNotice, useRaisedNotices, type AppNoticeMessage } from "@/components/hud/AppNotice";
import ProblemNotices from "@/components/hud/ProblemNotices";
import { NoticeStack, NoticeView } from "@/components/hud/Notice";
import FirstRunTips, { useFirstRunTips } from "@/components/hud/FirstRunTips";
import SearchWindow from "@/components/hud/SearchWindow";
import SummaryBar from "@/components/hud/SummaryBar";
import TapRipple, { useTapRipples } from "@/components/hud/TapRipple";
import TeleportMenu from "@/components/teleport/TeleportMenu";
import { openDevice } from "@/components/panels/openDevice";
import PanelRouter from "@/components/panels/PanelRouter";
import { PanelActionsProvider, NO_PANEL_ACTIONS } from "@/components/panels/PanelActionsContext";
import { useOpenPanelActions } from "@/components/panels/useOpenPanelActions";
import Opening from "@/components/common/Opening";
import { useConfig } from "@/config/ConfigContext";
import { loadSyncBaseline, locationToAdopt } from "@/config/deviceConfig";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { useSameFields, useSameList, useStableHandler } from "@/hooks/useStableHandler";
import RoomChoiceSheet, { type RoomChoice } from "@/components/hud/RoomChoiceSheet";
import { useProfile } from "@/auth/ProfileContext";
import { profileView, roleCan } from "@/auth/permissions";
import { doorsFor } from "@/auth/doors";
import { useAgent } from "@/agent/AgentContext";
import GuestReportModal from "@/components/fm/GuestReportModal";
import { useHA } from "@/ha/HAStateStore";
import { displayLabelFor } from "@/config/EntityMap";
import { deviceRoom } from "@/config/devicePlace";
import { deriveHaScenes, runnableScenes, scenesForRoom } from "@/config/haScenes";
import { CATEGORY_ICONS, CATEGORY_LABELS } from "@/config/EntityCategories";
import { badgeOwnerOf, deviceLook, lookMarks, storeLookSource } from "@/utils/deviceActivity";
import { alertCovers } from "@/config/cockpitCard";
import { chipRooms, mayOpen, shown as surfaceShown, roomChoicesFor, type Surface } from "./surfaces";
import { START, screenReducer, type Screen, type ScreenAction } from "./screen";
import type { Doors } from "@/auth/doors";
import { isMotionSensor } from "@/config/BinarySensorClasses";
import { isQuickToggle } from "@/utils/quickAction";
import { HAServices } from "@/ha/HAServiceCalls";
import { useDailyReload } from "@/hooks/useDailyReload";
import type { ActivePanel } from "@/types/panel.types";
import type { Category, TeleportPoint } from "@/types/scene.types";
import { VillaModelProvider, useVillaModel, useVillaModelValue, useVillaSets, useDeviceIdentity } from "@/config/VillaModel";
import { sameSet } from "@/utils/sameData";
import { groupMemberIds } from "@/config/deviceGroups";
import { categoryMembers, occupiedCategories, roomMembers, type ListSource } from "@/config/villaVisibility";
import { shownFamilies, type MapKeysProps } from "@/components/hud/MapKeys";
import { nothingOnShown } from "@/auth/deviceAccess";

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
const OPENING = <Opening />;

/**
 * THE VILLA PAGE: what every piece of the villa view shares, set up BEFORE the view, the view drawn inside it.
 *
 * ⚠️ NOTHING THE PAGE READS IS PROVIDED BY THE PAGE ITSELF (architecture review round 2, 2026-12-06): the villa model,
 * the notice raiser and the announcements were provided in this page's own return, so a hook in its body read the
 * provider's default instead: 2.496.963 crashed on opening (the chosen room read the villa model there), and a notice
 * raised or an announcement read there would have gone nowhere, silently. They are built here, one level up, and the
 * page body (VillaView) renders under all of them; tests/oracles/app_opens.mjs opens the whole app to hold it.
 */
/** How long after a fresh motion its "Motion detected" notice is taken back when an alert covering it arrives: the
 *  villa alert that motion starts reaches this page a moment after it (the automation runs at once, the add-on's feed
 *  is read as it changes: about a second). */
const MOTION_HOLD_MS = 3000;

export default function Dashboard({ world, piece }: {
  /** The villa's messages and VESTA's cards already answered: a check's pretend villa (App's `world`), never the app's. */
  world?: MessagesWorld;
  /** ⚠️ A check's piece of the villa view, drawn in the view's place under every provider of the page (architecture
   *  review round 3, 2026-12-06: tests/consistency/villa.mjs `withinVilla`); never the app's. */
  piece?: ReactNode;
}) {
  // what the map reports it draws (the 3D scene's objects, or the pictures' devices): the villa model is built on it
  // ⚠️ THE SAME DEVICES ARE THE SET HELD (the runtime scan, 2026-12-24: the pictures are read again at every return of
  // the page and reported a new set saying the same, and the villa model's sets and every card were made again, 29 ms
  // at 485 records): what is built on this set is built again only when a device joins or leaves it
  const [sceneEntityIds, setScene] = useState<Set<string>>(() => new Set());
  const setSceneEntityIds = useCallback((ids: Set<string>) => setScene((held) => sameSet(held, ids)), []);
  const villa = useVillaModelValue(useVillaSets(sceneEntityIds));
  // General app notices (e.g. "this floor isn't modelled yet") — themed,
  // replaces a native alert() that used to break out of the kiosk's own
  // dark/light chrome entirely. See AppNotice.
  // What did not happen (a save refused, a number that was none, a command that failed) is raised the same way and
  // drawn apart (ProblemNotices), so news never replaces it.
  const notices = useRaisedNotices();
  useFailedCommandNotice(notices.raise);
  return (
    <VillaModelProvider value={villa}>
      <AppNoticeContext.Provider value={notices.raise}>
        {/* the page's one watch on the villa's announcements: the notice and the Cockpit's Notifications read it (it
            reads the villa model: the Cockpit's issues) */}
        <AnnouncementsProvider world={world}>
          {piece ?? <VillaView setSceneEntityIds={setSceneEntityIds} notices={notices} />}
        </AnnouncementsProvider>
      </AppNoticeContext.Provider>
    </VillaModelProvider>
  );
}

/** The villa view: the map, the bars, every window. Rendered inside the villa page's providers (Dashboard above). */
function VillaView({ setSceneEntityIds, notices }: {
  /** Report what the map draws (the villa page builds the villa model on it). */
  setSceneEntityIds: (ids: Set<string>) => void;
  /** The raised notices, drawn here (raised anywhere through AppNoticeContext). */
  notices: ReturnType<typeof useRaisedNotices>;
}) {
  const { config, update, resolvedRooms } = useConfig();
  const { role } = useProfile();
  const { inboxStart, waitingCards, homeOf, loaded, unread, cockpit } = useAnnouncements();
  // the Facility records read, or found unreachable (a link then opens on what is known, never waits for ever)
  const { ready: recordsReady, unreachable: recordsUnreachable } = useFmData();
  const recordsRead = recordsReady || recordsUnreachable;
  // the villa read whole: the open issues are built from it (VillaModel `villaRead`)
  const { villaRead } = useVillaModel();
  const { connect, entities, suppressedEntityIds, ws, haConfig, subscribeAll } = useHA();
  // ProfileGate does NOT guarantee a signed-in role before this page mounts
  // (v2.30.2's early scene preload — an explicit, informed trade-off, see
  // ProfileGate's modelPreloadable — mounts it pre-login on non-iOS
  // platforms) — `role` is genuinely null until then, so every capability
  // check below must (and does) treat that as "nothing allowed," same as an
  // unrecognised role would.
  const canControl = roleCan(role, "controlEntities");
  // Read inside the motion-toast subscription below (deps: [subscribeAll]), whose closure would otherwise see a stale
  // config from whenever that effect last ran.
  const configRef = useRef(config);
  configRef.current = config;
  const roleRef = useRef(role);
  roleRef.current = role;
  // Same reasoning, for the motion-toast subscription below (deps: [subscribeAll]).
  const resolvedRoomsRef = useRef(resolvedRooms);
  resolvedRoomsRef.current = resolvedRooms;

  // The 3D villa or its pictures: decided for this device before any 3D work, switched at once, and previewed while
  // Settings holds Pictures view unsaved (utils/deviceVerdict shownDeviceView). A switch swaps the pictures and the
  // 3D canvas here: the canvas unmounted frees its scene, mounted again it loads the model as on opening.
  const view = useSyncExternalStore(subscribeDeviceView, shownDeviceView, shownDeviceView);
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
  // a link to one alert's card (`?issue=288`, the Agent's "#288-P1" on Telegram): the Cockpit where that card lives
  // (messagesModel.caseHome: a ticket's alert straight in the Tickets tab, no Inbox on the way), once signed in and the
  // messages, the villa and the records read (a card asked before them may not exist yet); an alert with no card for
  // this profile lands on Issues, said so once
  useIssueLink(role !== null && loaded && villaRead && recordsRead, (ask) => {
    const home = homeOf({ alert: ask.number });
    // ...what is typed in an open form asked about first, as a notice's Open
    leaveOpenForms(() => {
      go({ type: "land", home });
      if (!home && mayOpen("cockpit", doors)) notices.raise({ text: issueNotOpen(ask.number), tone: "info" });
    });
  });
  const openSurface = useCallback((surface: Surface) => go({ type: "openWindow", window: surface }), [go]);
  const closeSurface = useCallback((surface: Surface) => go({ type: "closeWindow", window: surface }), [go]);
  const shown = (surface: Surface) => surfaceShown(screen.windows, surface, doors);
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
  // The entities the loaded model's objects are named after (manager.mappedEntityIds), the RAW scene set: reported to
  // the villa page above (`setSceneEntityIds`), which builds the villa model on it. What the rest of the page calls "on
  // the map" is the villa model's one answer (config/onTheMap): `placedIds`, each thing placed by itself (these
  // objects and the Settings rows, switched on, not hidden in the villa's system), and `mappedEntityIds`, those plus
  // the entities they are linked to. A device with no badge/mesh of its own can still be represented ON the map
  // INDIRECTLY: it's some placed device's linkedEntityId (a switch, or a camera's motion sensor driving its beam), so
  // the "not on the map" / "devices offline" surfaces (HUD, the SummaryBar group modals, Facility readiness) read
  // `mappedEntityIds`: a device like "AP Living Room LED" — no geometry of its own, but the linkedEntityId of a placed
  // light switch — is not reported missing from the map it's reachable from. Recomputed from config, not baked into
  // the raw set at load time, so re-linking a device in Settings takes effect without a model reload.
  // On the pictures, the devices they draw stand for the model's objects (PictureView's places). ⚠️ BEFORE ANY
  // PICTURES EXIST the devices placed in Settings are on the map, as on every view (owner, 2026-11-24: with none made
  // yet the summary tiles all vanished, as nothing counted as on the map). It was every Settings row here, a row
  // switched off included: the one answer (config/onTheMap) decides it now (architecture review, 2026-12-07, item 1).
  useEffect(() => {
    if (places) setSceneEntityIds(places.mapped);
    else if (view === "pictures") setSceneEntityIds(new Set());
  }, [places, view, setSceneEntityIds]);
  // the villa model, built once by the villa page above (VillaPage) and read here as by every surface below
  const villa = useVillaModel();
  const { mappedEntityIds, placedIds } = villa;
  // what this profile may do with each device: the one answer (auth/deviceAccess) the scenes, a tap and a window ask
  const access = useMemo(() => villa.accessFor(role), [villa, role]);
  // The scenes this profile may run, ONE list for the bar's Scene menu, Search and a room's scenes (runnableScenes).
  const haScenes = useMemo(() => runnableScenes(allScenes, {
    listed: { has: (id) => id in villa.visibleEntities && access.has(id) },
    mayControl: access.controls,
  }), [allScenes, villa, access]);
  // Mirrored into a ref for the motion-toast subscription below, which reads
  // it from inside a subscribeAll callback set up once ([subscribeAll] only)
  // — a plain closure over the memo would freeze on whatever set existed at
  // subscribe time.
  const mappedIdsRef = useRef(mappedEntityIds);
  mappedIdsRef.current = mappedEntityIds;
  // ⚠️ ONE CASE, ONE NOTICE (owner, 2026-12-14: "so we never see double reports or faults or cards, for a single
  // case"): motion an open alert covers (cockpitCard.alertCovers: its card's device is the sensor's, or the one it is
  // the linked entity of) is that alert's notice, never a second "Motion detected". Read inside the motion-toast
  // subscription below, as the refs above.
  const motionCoveredRef = useRef<(id: string) => boolean>(() => false);
  motionCoveredRef.current = (id: string) => alertCovers(waitingCards, [id, badgeOwnerOf(id, config.entityMap)], villa.devices.deviceOf);
  // the motion notices raised in the last MOTION_HOLD_MS: an alert covering one that arrives meanwhile takes it back
  const recentMotion = useRef<{ id: string; message: AppNoticeMessage; at: number }[]>([]);
  const withdrawNotice = notices.withdraw;
  useEffect(() => {
    const now = Date.now();
    recentMotion.current = recentMotion.current.filter((r) => now - r.at <= MOTION_HOLD_MS);
    for (const r of recentMotion.current) if (motionCoveredRef.current(r.id)) withdrawNotice(r.message);
  }, [waitingCards, withdrawNotice]);
  // A category's list and a room's are what is placed on the map (config/onTheMap), each as this profile may see it
  // (deviceAccess): a diagnostic entity someone placed (a UniFi AP's "State" sensor bound to a 3D object) is listed, an
  // orphan signal sensor nobody placed is not; a category a role CAN see never lists an individually denied TYPE in it.
  // (the category's members: computed below, villaVisibility.categoryMembers)
  // A switch of view (utils/deviceVerdict) starts the new one as an opening does: the pictures' devices and rooms gone
  // with them, the 3D scene's set empty until its scene says (the overview camera and no room under the camera:
  // pages/useSceneBridge).
  const shownBefore = useRef(view);
  useEffect(() => {
    if (shownBefore.current === view) return;
    shownBefore.current = view;
    setPlaces(null);
    // (the pictures' own set is laid by the effect above, which reads `view`)
    if (view === "3d") setSceneEntityIds(new Set());
    // (the chosen room's strip closes too: useChosenRoom hears the switch)
  }, [view]);
  // The villa page's notices (raised anywhere through its AppNoticeContext), drawn here.
  const { passing: notice, problems, raise: raiseNotice, expire: expireNotice, drop: dropProblem } = notices;
  // The Quick tips, up at a sign-in: a guest's each one, any other profile's first on this device (FirstRunTips).
  const [showFirstRunTips, setShowFirstRunTips] = useFirstRunTips();
  /** Search (hud/SearchWindow), from the top bar's magnifier. */
  const [searchOpen, setSearchOpen] = useState(false);
  // Tap-acknowledgment ripples for the in-scene quick-toggle gesture (tap a
  // light/switch -> instant HA call, no panel) — see TapRipple's docstring
  // for why this exists instead of predicting the on/off outcome.
  const { ripples, spawn: spawnRipple } = useTapRipples();

  // Once-a-day auto-reload safety net, only while nobody is near it (hooks/useDailyReload).
  useDailyReload();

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

  const onEntityPicked = useCallback(
    (entityId: string, clientX: number, clientY: number) => {
      // RBAC: the scene already hides badges for denied entities, but the raw
      // 3D mesh is still tappable — the one panel gate (auth/deviceAccess: panel).
      const mapping = access.panel(entityId, { control: true });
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
    [access, entities, ws, spawnRipple],
  );

  // Long-press always opens the full control panel — even for quick-toggle
  // entities (lights/switches) — so brightness/colour stay reachable without the
  // panel popping up on every casual tap.
  const onEntityLongPressed = useCallback(
    (entityId: string, clientX: number, clientY: number) => {
      const mapping = access.panel(entityId, { control: true });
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
    // `access` is rebuilt with the states (the category — and so the permission — can depend on a device's
    // device_class); `entities` was missing once, so this judged a stale one.
    [access, spawnRipple],
  );

  // Announce motion the moment it's detected, wherever it happens: a brief
  // toast naming the room and the device that saw it. Subscribes to the raw
  // state stream (not `entities`) so it fires exactly once per transition
  // rather than on every unrelated re-render. Only OFF->ON edges announce;
  // a sensor already "on" when the page loads doesn't fire a stale alert.
  useEffect(() => {
    const wasOn = new Map<string, boolean>();
    const off = subscribeAll((e) => {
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
      const text = room ? `Motion detected · ${room}` : `Motion detected · ${label}`;
      // said at once, unless an open alert covers it already; one arriving within MOTION_HOLD_MS takes it back (above)
      if (motionCoveredRef.current(id)) return;
      const message: AppNoticeMessage = { text, tone: "detected" };
      const now = Date.now();
      recentMotion.current = [...recentMotion.current.filter((r) => now - r.at <= MOTION_HOLD_MS), { id, message, at: now }];
      raiseNotice(message);
    });
    return off;
  }, [subscribeAll, raiseNotice]);

  // The panel an entity opens to LOOK: the category decides (the same gate,
  // without control); the panel's own controls enforce RBAC for any action
  // inside. Null when this profile may not see it — and then nothing opens,
  // no window closes and no Back step is recorded (panelNav).
  const panelFor = useCallback(
    (entityId: string): ActivePanel | null => {
      return access.panel(entityId, { control: false }) ? { entityId } : null;
    },
    [access],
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
  // Each device's marks, the villa model's ONE value (VillaModel `marks`), handed as it is to the map (pages/useSceneBridge
  // tells the scene), the pictures and the room chooser.
  const marks = villa.marks;
  // ...and every window (the open one's header, the room chooser) as THIS profile sees the villa: its badge's amber
  // "!" is a card its own Cockpit lists, as the window's warning sign reads (VillaModel marksFor). The map is the same
  // for everyone.
  const windowMarks = useMemo(() => villa.marksFor(role), [villa, role]);
  // What a category's list and a room's are drawn from: one source, so the two cannot list a device differently.
  const listSource = useMemo<ListSource>(() => ({
    access, entityMap: config.entityMap, entities, placed: placedIds, grouped: groupMemberIds(config.deviceGroups),
  }), [access, config.entityMap, config.deviceGroups, entities, placedIds]);
  // the families with something in them: only those have a top bar button (owner, 2026-11-14); null until the villa
  // has been read whole (VillaModel.villaRead: "any state in" counted a half-read villa, owner 2026-12-11)
  const families = useMemo(() => occupiedCategories(listSource, villa.villaRead), [listSource, villa.villaRead]);
  // a family's list open when its last device leaves it closes (its button is gone)
  useEffect(() => {
    if (categoryGroup && families && !families.has(categoryGroup)) go({ type: "closeList" });
  }, [categoryGroup, families, go]);
  // ⚠️ ONLY ON WITH NOTHING ON, AND NOTHING IN TROUBLE (owner, 2026-12-06): the map shows no badge, so a notice says why, while it lasts
  const nothingOn = useMemo(() => nothingOnShown(config.onlyOn, placedIds, access,
    storeLookSource(entities, { entityMap: config.entityMap, ...lookMarks(marks) })),
    [config.onlyOn, placedIds, access, entities, config.entityMap, marks]);
  // the Map keys tab (hud/MapKeys) in Advanced Settings, or Settings for a profile without it: the top bar's families to
  // list (a list opens over the settings), the view's keys, the tips again
  const listable = useSameList(shownFamilies(role, access, families));
  const mapKeys: MapKeysProps = {
    has3d: view === "3d",
    listable,
    onListCategory: (category) => go({ type: "openList", list: { kind: "category", category } }),
    onShowTips: () => setShowFirstRunTips(true),
  };
  const categoryGroupEntityIds = useMemo(
    () => (categoryGroup ? categoryMembers(categoryGroup, listSource) : []),
    [categoryGroup, listSource]);
  /** A room's devices, as holding the room's chip lists them (its list, the room strip's Devices). */
  const roomDevices = useCallback(
    (room: string) => roomMembers(room, { ...listSource, roomOf: (id) => deviceRoom(resolvedRooms, id) }),
    [listSource, resolvedRooms]);
  // The open device as it is set NOW (components/panels/openDevice): its window, header and actions all read this, so a
  // change made in Advanced Settings or on another tablet shows at once. Removed, or no longer this profile's to see:
  // the window closes.
  const activePanel = useMemo(
    () => openDevice(screen.nav.panel, access, entities), [screen.nav.panel, access, entities]);
  const panelGone = !!screen.nav.panel && !activePanel;
  useEffect(() => { if (panelGone) closePanel(); }, [panelGone, closePanel]);
  const openPanel = useOpenPanelActions({
    screen, open: activePanel, go, panelFor, readingsOf: identity.readingsOf, doors, marks: windowMarks,
  });

  /** Rooms offered by a merged chip's hold, until one is chosen. */
  const [roomChoices, setRoomChoices] = useState<RoomChoice[] | null>(null);
  // ⚠️ THE 3D VIEW, ONE BRIDGE (architecture review, 2026-12-11): everything the scene is told and when (its sun,
  // floors, saved default view, marks, map cover, rooms, the chosen room's framing) and what React shows of it, is
  // pages/useSceneBridge's; the chosen room is pages/useChosenRoom's, wired there. This page only reports.
  const scene = useSceneBridge({
    view, places, setSceneEntityIds,
    covered: !!screen.list || !!activePanel || Object.values(screen.windows).some(Boolean) || searchOpen || !!roomChoices,
    roomDevices,
    hasScenes: (r) => scenesForRoom(haScenes, r).length > 0,
  });
  const { manager, room, viewMode, currentFloor, chosen } = scene;
  const chooseRoom = chosen.choose;

  // The Rooms picker, the Rooms ring, Search's Go: the room's saved viewpoint (its floor shown, in both camera modes).
  const handleTeleport = useCallback(
    (how: "picker" | "ring" | "search", point: TeleportPoint) => {
      chooseRoom({ how, point });
      closeSurface("rooms");
    },
    [chooseRoom, closeSurface],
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
      // mistake as answering it with a device list (see useChosenRoom). The
      // chooser is still there for when narrowing to ONE room is what you
      // want — it moved to press-and-hold, which is where this app puts every
      // "give me the options" action.
      // one room's strip; a merged chip's several rooms have none (its hold chooses one): pages/chosenRoom
      chooseRoom({ how: "chip", rooms: chipRooms(roomNames, room) });
    },
    [chooseRoom],
  );

  // What the 3D view and the top bar are handed: the same functions for the page's life, so a push of the villa's
  // states draws neither again (useStableHandler).
  const onMapPicked = useStableHandler(onEntityPicked);
  const onMapHeld = useStableHandler(onEntityLongPressed);
  const onChipHeld = useStableHandler(handleClusterHeld);
  const onChipTapped = useStableHandler(handleClusterTapped);
  const onNeedModel = useStableHandler(() => openSurface("configEditor"));
  const onOpenRooms = useStableHandler(() => openSurface("rooms"));
  const onRingRoom = useStableHandler((p: TeleportPoint) => handleTeleport("ring", p));
  const onOpenSettings = useStableHandler(() => openSurface("settings"));
  const onOpenCockpit = useStableHandler(() => go({ type: "land", home: { tab: "messages", filter: inboxStart } }));
  const onAskVesta = useStableHandler(() => openSurface("vesta"));
  const onOpenCategory = useStableHandler((category: Category) => go({ type: "openList", list: { kind: "category", category } }));
  const onOpenSearch = useStableHandler(() => setSearchOpen(true));
  const cockpitSaid = useSameFields(cockpit);
  const onOpenPresence = useStableHandler(() => openSurface("presence"));

  // The badge under the mouse (pages/useBadgeHover), named by the one place the app decides what a device is called
  // (useEntityLabel).
  const entityLabel = useEntityLabel();
  const hoverBadge = useBadgeHover(manager);

  // Escape leaves walking, "/" opens Search (pages/useVillaKeys).
  useVillaKeys({ walking: viewMode === "first-person", leaveWalk: scene.toggleView, openSearch: () => setSearchOpen(true) });

  return (
    <>
      {/* the same "Loading the villa…" the 3D view then shows with its % (VillaLoading), from the first frame */}
      <Suspense fallback={<VillaLoading />}>
        {view === "pictures" ? (
          <PictureView onEntityPicked={onEntityPicked} onEntityLongPressed={onEntityLongPressed}
            onClusterPicked={handleClusterHeld} onRoomPicked={(r) => chosen.choose({ how: "pictures", room: r })} marks={marks}
            cover={scene.mapCover} onPlaces={setPlaces} />
        ) : (
          <BabylonCanvas
            onManager={scene.canvas.onManager}
            onEntityPicked={onMapPicked}
            onEntityLongPressed={onMapHeld}
            onClusterPicked={onChipHeld}
            onClusterTapped={onChipTapped}
            onFloorChange={scene.canvas.onFloorChange}
            onRoomChange={scene.canvas.onRoomChange}
            // straight to where the upload button is (it opened Settings on General, which has none: UI scan, 2026-11-10)
            onNeedModel={onNeedModel}
          />
        )}
      </Suspense>

      <RoomLabel room={room} />

      <TapRipple ripples={ripples} />

      {role && showFirstRunTips && (
        <FirstRunTips onClose={() => setShowFirstRunTips(false)}
          places={{ has3d: mapKeys.has3d, families: mapKeys.listable.length }} />
      )}

      {/* EVERY notice of the villa view, in one column under the top bar, drawn by one piece (Notice) — the most
          lasting first: the connection (the only signal that survives the phone tier, where the top bar's dot is
          hidden), a new version, what did not happen (a failed tap, a save), what the villa announced, then what just
          happened. The 3D canvas's own joins it. */}
      <NoticeStack>
        {/* first, right under the top bar: the chosen room's strip; its slot stays, so the map can keep clear of it */}
        <div className="room-strip">
          {/* hidden (not closed) under anything opened over the map: back to it when that closes (pages/chosenRoom) */}
          {chosen.strip && (
            <RoomStrip key={chosen.strip.room} strip={chosen.strip}
              onDevices={(s) => go({ type: "openList", list: { kind: "room", room: s.room, entityIds: [...s.entityIds] } })}
              onScenes={(s) => go({ type: "openList",
                list: { kind: "room", room: s.room, entityIds: [...s.entityIds], at: "scenes" } })}
              onClose={chosen.close} />
          )}
        </div>
        <ConnectionBanner />
        <UpdateBanner />
        <ProblemNotices raised={problems} onDrop={dropProblem} />
        <AnnouncementNotice go={go} />
        <AppNotice message={notice} onExpire={expireNotice} />
        {nothingOn && <NoticeView tone="info" icon={<ToggleRight size={18} aria-hidden />} leaves="lasts">No Active Devices</NoticeView>}
      </NoticeStack>

      <HUD
        currentFloor={currentFloor}
        floorsAvailable={scene.floorsAvailable}
        onShowFloor={scene.showFloor}
        onOpenTeleport={onOpenRooms}
        onNavigateRoom={onRingRoom}
        doors={doors}
        onOpenSettings={onOpenSettings}
        onMove={scene.move}
        viewMode={viewMode}
        onToggleViewMode={scene.toggleView}
        onApplyOverviewDefault={scene.home}
        onSaveOverviewDefault={scene.saveHome}
        // the top bar's Cockpit: Inbox › Issues (owner, 2026-11-14), never the sub-tab its unread would pick; Visits when
        // only visits wait, which its count then says (owner, 2026-12-14: a visit is listed there alone)
        onOpenCockpit={onOpenCockpit}
        onAskVesta={onAskVesta}
        onOpenCategory={onOpenCategory}
        onOpenSearch={onOpenSearch}
        families={listable}
        unread={unread}
        cockpit={cockpitSaid}
        onOpenPresence={onOpenPresence}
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
        <SearchWindow scenes={haScenes} onClose={() => setSearchOpen(false)} onGoToRoom={(p) => handleTeleport("search", p)}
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
          onTeleport={(p) => handleTeleport("picker", p)}
        />
      )}

      {activePanel && (
        <PanelActionsProvider value={openPanel.actions ?? NO_PANEL_ACTIONS}>
          <PanelRouter
            active={activePanel}
            onClose={closePanel}
            pinContinuous={scene.pinContinuous}
            onOpenEntity={(id) => go({ type: "switchPanel", panel: panelFor(id) })}
          />
        </PanelActionsProvider>
      )}
      {/* the open window's switch rows' questions (useOpenPanelActions), asked as a dialog */}
      {openPanel.asks.map((ask, i) => <Fragment key={i}>{ask.question}</Fragment>)}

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
            chosen.choose({ how: "sheet", room });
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
          landing={screen.landing}
          onLanded={() => go({ type: "landed" })}
          onLand={(home) => go({ type: "land", home })}
          inboxFilter={screen.inboxFilter}
          onInboxFilter={(filter) => go({ type: "inboxFilter", filter })}
          onReportProblem={() => go({ type: "reportProblem" })}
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
          mapKeys={mapKeys}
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
          mapKeys={mapKeys}
        />
        </Suspense>
      )}
    </>
  );
}
