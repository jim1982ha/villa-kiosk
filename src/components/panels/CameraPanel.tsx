// src/components/panels/CameraPanel.tsx
// Full-screen camera takeover (not a bottom sheet).
//
// The feed itself — which of four ways reaches the camera, the watchdogs and
// the fallback between them — is cameraPlayer.ts driving cameraTiers.ts.
// This file is everything around the picture: gestures, chrome, zoom, the
// camera picker and the status bar.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, X, VideoOff, Maximize2, Minimize2, ZoomOut, ChevronLeft, ChevronRight, Check, Video, Volume2, VolumeX, ListTree, RotateCw, List, Expand, Shrink } from "lucide-react";
import { cameraFitsView, setCameraFitsView } from "@/utils/viewPrefs";
import type { PanelProps } from "@/types/panel.types";
import { useRailLayout } from "@/utils/railLayout";
import { linkedSwitchProps, usePanelActions, useStatusRule } from "./PanelActionsContext";
import { linkedStateWords } from "./panelHeader";
import { switchIcon } from "./SwitchFace";
import { switchTip } from "@/utils/switchWords";
import { EditButton, FaultsButton, OpenTicketButton, useDeviceWarning } from "./DeviceWindowPieces";
import DeviceReadings from "./DeviceReadings";
import { useHA } from "@/ha/HAStateStore";
import { createCameraPlayer, type CameraPlayer, type CameraPlayerState } from "./cameraPlayer";
import { cameraTiers } from "./cameraTiers";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { useLongPress, HOLD_MS_HUD } from "@/hooks/useLongPress";
import { useMediaZoom } from "@/hooks/useMediaZoom";
import { useModalA11y } from "@/hooks/useModalA11y";
import { useBackToClose } from "@/hooks/useBackToClose";
import { tapDebug } from "@/utils/tapDebug";
import { WHEEL_IDLE_MS, swipeStep, wheelOwner, wheelStep } from "./cameraGestures";
import { STATUS_COLOR } from "@/utils/stateColors";
import { isOffline, missingFromHa } from "@/utils/deviceHealth";
import BasePanel from "./BasePanel";
import UnavailableNotice from "./UnavailableNotice";
import { TAP_MOVE_TOL_PX, LONG_PRESS_MS } from "@/utils/tapThresholds";
import { useHistorySource } from "@/hooks/useHistorySource";
import { cameraBarHistory } from "./cameraStatusBar";
import StateTimeline from "./StateTimeline";
import CameraDeviceButtons from "./CameraDeviceButtons";
import { cameraChoices } from "@/utils/panelRules";
import { useVillaModel } from "@/config/VillaModel";
import { useConfig } from "@/config/ConfigContext";
import { readingOf, stateWords } from "@/config/reading";
import { historyStateColor } from "@/utils/stateColors";
import { useArrowStep } from "@/hooks/useArrowStep";
import { feedHasSound } from "./feedSound";
import { isDomain, isPicture } from "@/utils/entityDomain";
import Button from "@/components/common/Button";

interface Props extends PanelProps {
  /** Lets the camera pin continuous rendering while the stream is open. */
  pinContinuous?: () => () => void;
  /** Swap this panel to another entity — drives the prev/next camera buttons. */
  onOpenEntity?: (entityId: string) => void;
}

// How long the title + status/controls chrome stays up after the last bit of
// pointer/touch/key activity before fading back out. Long enough to read the
// status bar and reach a control without racing it; short enough that the
// feed is unobstructed whenever nobody is actually interacting.
// ⚠️ 10 s (owner, 2026-10-21: "keep the buttons visible for 10 sec instead of 3 sec"): 2 s left no time to find a
// camera's moves, siren and sound before they faded.
const CHROME_IDLE_MS = 10_000;
// A touch counts as a TAP (and so toggles the chrome) only if the finger
// neither travelled nor lingered — otherwise a pan/pinch of a zoomed feed
// would flip the chrome on every gesture. Slop is generous because a finger
// on glass always drifts a little.
// ⚠️ THE SHARED ANSWER, NOT A SECOND ONE. These were 12px/400ms against
// TapRecognizer's 14px/500ms, so the same finger on the same glass was a tap
// in the 3D villa and a drag here. `utils/tapThresholds.ts` is the one place.
const TAP_SLOP_PX = TAP_MOVE_TOL_PX;
const TAP_MAX_MS = LONG_PRESS_MS;
/** The feed before its player exists: the first tier, nothing painted. */
const FEED_STARTING: CameraPlayerState = { mode: "webrtc", frameReady: false };

/** The linked sensor's strip under the camera bar (px), and the bar above it: together the controls' 56 px. */
const CAMERA_LINKED_STRIP_PX = 16;
const CAMERA_BAR_WITH_LINKED_PX = 36;

/** The camera bar's synthesized states, as the tooltip says them. */
const CAMERA_BAR_LABEL: Record<string, string> = {
  online: "Online", offline: "Camera unavailable", motion: "Motion", "motion-unavailable": "Motion sensor unavailable",
};

export default function CameraPanel({ mapping, onClose, pinContinuous, onOpenEntity }: Props) {
  const { connected, ws, entities } = useHA();
  const { devices } = useVillaModel();
  const { config } = useConfig();
  const entityLabel = useEntityLabel();
  // Same linked-entity switch every OTHER panel gets from the shared BasePanel
  // chrome — this panel is the one that doesn't use BasePanel (it's a
  // fullscreen feed, not a modal card), so it reads the identical context and
  // renders the control in its own bottom bar instead of re-deriving anything.
  // `motion`: its linked entity when that detects presence (panelHeader, BinarySensorClasses.cameraMotionId).
  // ⚠️ AND THE SAME PIECES AS EVERY DEVICE WINDOW (architecture review P, 2026-10-27): its warning sign, Edit,
  // Open Ticket and "Also on this device" are DeviceWindowPieces', placed in this window's header; a critical camera that
  // lost contact is red (its device's rule, badge.statusRule), as the Cockpit and the map paint it.
  const { linked, linkedSensor, motion, back, readings } = usePanelActions();
  const warning = useDeviceWarning();
  // its device's rule, for every colour of this window (a critical camera's lost contact amber, its linked parts too)
  const rule = useStatusRule();
  const [readingsOpen, setReadingsOpen] = useState(false);
  // ── The feed ─────────────────────────────────────────────────────────────
  // One player per camera, made in an EFFECT rather than a memo: StrictMode
  // runs effect cleanups once on mount, and a memoised player would be
  // disposed by that and then reused. Until it exists the feed reads as the
  // first tier, not yet painted — i.e. the spinner.
  //
  // ⚠️ AND ONLY FOR ITS OWN CAMERA. On a camera change the first render still
  // holds the previous player; handing it the new element would restart the
  // OLD camera's current tier for a moment — the stale request this module
  // exists to remove. So a player is used only while its camera is on screen.
  const [owned, setOwned] = useState<{ entityId: string; player: CameraPlayer } | null>(null);
  // "Try again" on a feed that gave up: a new player, from the first tier (a player that failed stays failed).
  const [attempt, setAttempt] = useState(0);
  // A picture (isPicture) is asked again each time the villa's system takes another: its state is when it was taken.
  const pictureAt = isPicture(mapping.entityId) ? entities[mapping.entityId]?.state ?? "" : "";
  // ⚠️ A CAMERA THAT LOST CONTACT SAYS SO AT ONCE (owner, 2026-12-06): it was asked for a stream all the same and
  // span until every tier gave up. No player while contact is lost; one is made when it comes back (`lost`).
  const lost = isOffline(entities[mapping.entityId]);
  useEffect(() => {
    if (lost) { setOwned(null); return; }
    const p = createCameraPlayer(cameraTiers(ws, mapping.entityId, pictureAt), { log: tapDebug });
    setOwned({ entityId: mapping.entityId, player: p });
    return () => p.dispose();
  }, [ws, mapping.entityId, attempt, pictureAt, lost]);
  const player = owned?.entityId === mapping.entityId ? owned.player : null;
  const subscribeFeed = useCallback(
    (l: () => void) => (player ? player.subscribe(l) : () => {}), [player]);
  const feedState = useCallback(() => (player ? player.getState() : FEED_STARTING), [player]);
  const { mode, frameReady } = useSyncExternalStore(subscribeFeed, feedState);
  // The element for the current mode, handed to the player as React mounts
  // it — keyed on camera AND mode below, so every attempt gets a fresh one.
  // ⚠️ THE SOUND, ON A TAP (owner, 2026-10-21: "I can hear the sound when I open the camera in the integration … is
  // there a way to also hear it in the Kiosk?"). The feed always carried it (HACameraWebRTC asks for audio, HLS holds
  // it) and the <video> was muted for good. It still STARTS muted — a browser plays a feed by itself only silent — and
  // the speaker button turns it on: a person's tap is what lets the browser play sound. Per opening, never remembered.
  const [soundOn, setSoundOn] = useState(false);
  const soundRef = useRef(false);
  soundRef.current = soundOn;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const attachFeed = useCallback((el: HTMLVideoElement | HTMLImageElement | null) => {
    videoRef.current = el instanceof HTMLVideoElement ? el : null;
    setMedia(el);
    // a new element (another tier, another camera) starts silent: unmuted without a tap, the browser may not play it
    if (videoRef.current && soundRef.current) { soundRef.current = false; setSoundOn(false); }
    if (!player) return;
    if (el) player.attach(el); else player.detach();
  }, [player]);
  // Only a feed that really carries sound gets the button (feedSound): asked again as it plays, since a camera's first
  // sound packets can come after its first picture.
  const [hasSound, setHasSound] = useState(false);
  useEffect(() => {
    const v = videoRef.current;
    setHasSound(false);
    if (!v || !frameReady) return;
    const check = () => {
      if (!feedHasSound(v)) return;
      setHasSound(true);
      v.removeEventListener("timeupdate", check);
    };
    check();
    v.addEventListener("timeupdate", check);
    return () => v.removeEventListener("timeupdate", check);
  }, [frameReady, mode, mapping.entityId]);
  const toggleSound = () => {
    const on = !soundOn;
    setSoundOn(on);
    const v = videoRef.current;
    if (v) {
      v.muted = !on;
      // inside the tap: the browser lets an unmuted feed play now
      if (on && v.paused) void v.play().catch(() => {});
    }
  };

  // ── Escape, and the focus contract that comes with it ────────────────────
  // This surface is a dialog like any other and now says so through the shared
  // hook rather than a keydown listener of its own — Escape closes it, focus
  // enters it and cannot Tab out into the live villa controls underneath.
  // Until 2.324.0 it had NEITHER: Escape did nothing (the only Escape handler
  // here closed the camera picker) so the one key that dismisses every other
  // surface in the app left the full-screen feed sitting there.
  //
  // Escape and Back unwind INNERMOST FIRST — picker, then feed, then villa —
  // and they agree because they ask the SAME question. Each surface registers
  // itself with `useBackToClose`; `dismissTop` is what both gestures call, so
  // the order lives in the stack and not in a condition either handler has to
  // keep true. Escape used to branch on the picker here while Back stacked,
  // which was one rule written twice.
  const closePicker = useCallback(() => setPickerOpen(false), []);
  // The hook's ref IS this panel's root — one element, one ref, so the focus
  // trap and the chrome/fullscreen logic below cannot drift onto two nodes.
  // useModalA11y registers the Back entry too (see its docstring), so the feed
  // is on the dismissal stack from this one call — no second registration.
  // Back (when it was opened from another window) — as BasePanel does.
  const rootRef = useModalA11y(back ? back.go : onClose);
  const zoom = useMediaZoom<HTMLDivElement>();
  const [isFs, setIsFs] = useState(false);
  // ⚠️ A SMALL STREAM FITTED TO THE VIEW (owner, 2026-11-21: a 640x360 stream sat at its own size in the middle of a
  // large black area): "Fit to screen" scales the picture up as large as the view allows, its shape kept; "Actual size"
  // goes back. Remembered on this device (viewPrefs), for every camera.
  const [fit, setFit] = useState(cameraFitsView);
  const toggleFit = () => setFit((f) => { setCameraFitsView(!f); return !f; });
  // ⚠️ ONLY WHEN IT CHANGES SOMETHING (owner, 2026-11-22): a picture already as large as the view in one direction
  // fills it either way, so the button shows only for a picture smaller than the view both ways (fitGrows)
  const [media, setMedia] = useState<HTMLVideoElement | HTMLImageElement | null>(null);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const fitMatters = useFitGrows(media, viewport);
  // The status/controls row now OVERLAYS the feed and auto-hides (see
  // chromeVisible below), so the feed gets the entire screen and is centred
  // on it by construction. This removed a measured `margin-top: <row height>`
  // (and the ResizeObserver + ref that fed it) which mirrored the row's
  // reserved height back above the video to re-centre it — the correct fix
  // while the row genuinely occupied flow space, and dead weight once it
  // stopped reserving any.
  // Phone-landscape rail: the status bar runs vertically down the left edge.
  // Detected here rather than in CSS alone because the timeline has to lay its
  // segments out on the matching axis (StateTimeline's `vertical`) — a CSS
  // rotation was tried first and abandoned; see that prop's docstring.
  // Live "is something moving right now" — the same sensor the status bar
  // summarises after the fact, read straight from the entity table so the feed
  // can signal a detection while it is happening.
  const motionActive = motion ? entities[motion.entityId]?.state === "on" : false;
  // ⚠️ ASKED, NOT RESTATED. This was a second copy of the stylesheet's media
  // query and it drifted: v2.81.1 changed the CSS to `(pointer: coarse)` and
  // left `(max-height: 560px)` here, so an iPad in landscape got rail layout
  // from the stylesheet and `vertical={false}` from this file — a history bar
  // drawing its segments along X inside a ten-pixel-wide vertical strip.
  const railVertical = useRailLayout();
  // Reorders .camera-controls' vertical (phone-landscape) column ONLY — the
  // portrait row keeps its natural DOM order untouched. Close-top/fullscreen-
  // 2nd/previous-then-next reads more natural for a one-handed reach down a
  // side rail than the portrait row's order does; flexbox `order` gets there
  // without a second copy of the buttons.
  const vOrder = (n: number): React.CSSProperties | undefined =>
    railVertical ? { order: n } : undefined;

  // Every camera in the house, alphabetical by DISPLAY LABEL (not raw
  // entity_id — the two can disagree, e.g. entity_id "camera.doorbell_main"
  // showing as "Main Door Camera", which used to sort under "d" while
  // reading as "M" in the picker/prev-next order) — so prev/next cycling and
  // the picker list both match the order a user would actually expect from
  // what's on screen. Wraps around at both ends.
  // One per camera device of the villa, the stream placed in it (panelRules.cameraChoices, owner 2026-10-21).
  // ⚠️ CHOSEN AGAIN ONLY WHEN WHAT IT READS CHANGES: `entities`, `devices` and `entityLabel` are new on every push of
  // the villa's system, and the choice sorted every entity id of the villa each time. The key is everything
  // cameraChoices and the sort read, for the cameras and pictures alone (and the open one).
  const camKey = Object.keys(entities)
    .filter((id) => isDomain(id, "camera") || isPicture(id) || id === mapping.entityId)
    .map((id) => {
      const dev = devices.deviceOf(id);
      return [id, entityLabel(id), dev, devices.has(dev), devices.isHidden(id), id in config.entityMap].join("\u0001");
    })
    .join("\u0000");
  const cameraIds = useMemo(() => {
    const cameraIds = cameraChoices(Object.keys(entities), mapping.entityId, devices, (id) => id in config.entityMap);
    return cameraIds.sort((a, b) => {
      const labelA = entityLabel(a);
      const labelB = entityLabel(b);
      return labelA.localeCompare(labelB);
    });
  }, [camKey, mapping.entityId]);
  const camIndex = cameraIds.indexOf(mapping.entityId);
  const canCycle = !!onOpenEntity && cameraIds.length > 1 && camIndex >= 0;
  const stepCamera = (delta: number) => {
    if (!canCycle) return;
    const next = (camIndex + delta + cameraIds.length) % cameraIds.length;
    onOpenEntity!(cameraIds[next]);
  };
  // Refs so the swipe listener below (registered once, not on every render)
  // always reads the LATEST zoomed/stepCamera without needing to re-attach.
  const zoomedRef = useRef(false);
  zoomedRef.current = zoom.zoomed;
  const stepCameraRef = useRef(stepCamera);
  stepCameraRef.current = stepCamera;
  // Read at GESTURE time, not at listener-attach time — see the swipe effect.
  const canCycleRef = useRef(false);
  canCycleRef.current = canCycle;

  // ── Sideways scroll steps between cameras (trackpad / tilt wheel) ────────
  // The drag gesture below covers touch. A trackpad swipe is not a drag: it
  // arrives as wheel events with deltaX, which useMediaZoom used to swallow as
  // a zoom — so the gesture zoomed the picture instead of changing camera. The
  // hook now leaves a horizontal wheel alone while the feed is unzoomed, and it
  // is handled here. Zoomed, it goes back to the hook as a pan, so nothing
  // about the zoom behaviour changes.
  const wheelTravel = useRef(0);
  const wheelIdle = useRef(0);
  // One gesture may step ONE camera. Without this, a long trackpad swipe keeps
  // feeding deltaX after the first step, crosses the threshold again and walks
  // through several cameras from a single flick — the accumulator resets, but
  // the gesture has not ended. The lock is released only by the idle timeout,
  // i.e. by the user actually stopping.
  const wheelSpent = useRef(false);
  const onFeedWheel = useCallback((e: { deltaX: number; deltaY: number }) => {
    // ⚠️ ONE PREDICATE, ASKED BY BOTH SIDES. `useMediaZoom` read the exact
    // complement of this line; see `cameraGestures.wheelOwner` for why the
    // tie has to be decided once.
    if (wheelOwner(e.deltaX, e.deltaY, zoomedRef.current) !== "camera") return;
    window.clearTimeout(wheelIdle.current);
    // A gesture ends after a quiet moment; that is what re-arms it.
    wheelIdle.current = window.setTimeout(() => {
      wheelTravel.current = 0;
      wheelSpent.current = false;
    }, WHEEL_IDLE_MS);
    if (wheelSpent.current) return; // already stepped for this flick
    wheelTravel.current += e.deltaX;
    const step = wheelStep(wheelTravel.current);
    if (step === 0) return;
    stepCameraRef.current(step);
    wheelTravel.current = 0;
    wheelSpent.current = true;
  }, []);
  // Read by the capture-phase listener below, which is registered once.
  const onFeedWheelRef = useRef(onFeedWheel);
  onFeedWheelRef.current = onFeedWheel;
  useEffect(() => () => window.clearTimeout(wheelIdle.current), []);

  // Long-press (or hold, on mouse) either prev/next arrow opens a picker
  // listing every camera by name — jump straight to one instead of cycling
  // through them one at a time. Same tap-vs-hold convention as the Rooms
  // dial / default-view anchor buttons elsewhere in the app: a plain tap
  // still steps as before; only a HOLD opens the picker, so this is purely
  // additive and never intrudes on the existing gesture.
  const [pickerOpen, setPickerOpen] = useState(false);
  // Press-and-hold from the shared hook, not a fourth hand-rolled timer. The
  // version this replaces had no movement origin, so a hold that DRIFTED still
  // opened the picker — a different gesture from every other hold in the app,
  // on the one surface most likely to be touched mid-swipe. HOLD_MS_HUD keeps
  // the 480ms this button has always used.
  // nativeButton: this is a real <button> with its own onClick, and a native
  // button fires that click on ENTER'S KEYDOWN — arming the hold on Enter too
  // would step the camera AND open the picker from one press. 2.380.0 shipped
  // exactly that for one release.
  const pickerHold = useLongPress(
    () => setPickerOpen(true), { holdMs: HOLD_MS_HUD, nativeButton: true });
  const onCycleBtnClick = (delta: number) => {
    // A hold that already opened the picker must not ALSO step to the next
    // camera the instant the button is released (a held pointer still fires
    // a native click on release) — swallow exactly that one click.
    if (pickerHold.consumeClick()) return;
    stepCamera(delta);
  };
  // The picker is a surface too, so it registers like one — that is what puts
  // it ABOVE the feed on the stack and makes "innermost first" a fact of the
  // registration order rather than a rule either gesture has to remember.
  useBackToClose(closePicker, pickerOpen);
  const closeReadings = useCallback(() => setReadingsOpen(false), []);
  useBackToClose(closeReadings, readingsOpen);
  // a menu over the feed (the camera picker, the readings) holds the chrome up while it is open
  const menuOpen = pickerOpen || readingsOpen;

  // ── Left/Right arrows step cameras — the keyboard's swipe ────────────────
  // Same action as the on-screen prev/next arrows and the same direction as
  // the touch gesture, so Right always means "the next camera" whichever way
  // you reach for it. Deliberately NOT gated on zoom the way the swipe is:
  // that gate exists because a one-finger drag is also how you pan a zoomed
  // feed, and a key press competes with nothing.
  //
  // Not registered while the picker is open — the arrows belong to whatever is
  // on top, and stepping the feed behind an open list would change the thing
  // the list is offering to change.
  // (Modifier keys and a focused text field are left alone — useArrowStep.)
  useArrowStep((delta) => stepCameraRef.current(delta), canCycle && !pickerOpen);

  // Swipe left/right on the feed itself cycles cameras — the touch
  // equivalent of the prev/next buttons. Gated on NOT zoomed: a single-finger
  // drag is already a complete no-op in useMediaZoom until the feed is zoomed
  // in (panning only starts once scale > 1 there), so this coexists with pinch
  // /pan without fighting over the same pointer events — swipes only resolve
  // to a camera change while the feed is at its default 1x framing.
  //
  // Attached to the PANEL ROOT, once, and never torn down. It used to hang off
  // the feed element and bail when that element or `canCycle` was not ready —
  // with `zoom.ref` as a dep, and a ref object never changing identity, the
  // effect then had nothing to re-run on. A feed still negotiating HLS has no
  // element yet, so the listener was simply never attached and swiping did
  // nothing until something unrelated re-rendered. That is the "wait a few
  // seconds before it lets me swipe".
  //
  // The root is mounted for the panel's whole life and the feed sits inside
  // it, so pointer events reach it either way. Both conditions are read from
  // refs when the gesture finishes instead, which also means a swipe works
  // while the next camera is still loading — the point of the gesture is to
  // move on quickly.
  useEffect(() => {
    const inPanel = (e: Event) =>
      !!rootRef.current && e.target instanceof Node && rootRef.current.contains(e.target);
    let downX = 0, downY = 0, downT = 0, tracking = false;
    const onDown = (e: PointerEvent) => {
      if (zoomedRef.current || !canCycleRef.current || !inPanel(e)) return;
      tracking = true;
      downX = e.clientX; downY = e.clientY; downT = Date.now();
    };
    const onUp = (e: PointerEvent) => {
      if (!tracking) return;
      tracking = false;
      if (zoomedRef.current) return;
      const step = swipeStep(e.clientX - downX, e.clientY - downY,
                             Date.now() - downT);
      if (step !== 0) stepCameraRef.current(step);
    };
    const onCancel = () => { tracking = false; };
    // CAPTURE phase, on the window. Bubbling was still being lost: while a
    // feed is starting up the panel puts overlays over it, hls.js takes pointer
    // capture on the <video>, and any of those can stop an event before it
    // reaches the root — which is why a quick swipe straight after a camera
    // appeared did nothing. A capture-phase listener runs BEFORE any of them
    // and cannot be cancelled by them, so the gesture is read whatever the feed
    // is doing. It only ever observes; nothing here consumes the event.
    // The trackpad swipe listens the same way, and for the same reason it had
    // to move off the feed element: as a React onWheel it only fired while the
    // cursor happened to be over the video, so the gesture did nothing until
    // the mouse had been moved there first. Anywhere in the panel is enough now.
    const onWheelCapture = (e: WheelEvent) => {
      if (!canCycleRef.current || !inPanel(e)) return;
      onFeedWheelRef.current(e);
    };
    const opts = true;
    window.addEventListener("wheel", onWheelCapture, opts);
    window.addEventListener("pointerdown", onDown, opts);
    window.addEventListener("pointerup", onUp, opts);
    window.addEventListener("pointercancel", onCancel, opts);
    return () => {
      window.removeEventListener("wheel", onWheelCapture, opts);
      window.removeEventListener("pointerdown", onDown, opts);
      window.removeEventListener("pointerup", onUp, opts);
      window.removeEventListener("pointercancel", onCancel, opts);
    };
  }, []);

  // Bottom status bar: this camera's own online/offline history, layered with
  // its MOTION sensor's (its linked entity when that detects presence) on/off
  // history into ONE composite timeline (cameraStatusBar) and rendered
  // through the SAME StateTimeline every other panel's history uses, slim and
  // pinned to the screen edge. A camera linked to anything else (a switch)
  // shows its reachability only.
  const motionId = motion?.entityId;
  // ⚠️ AND ITS LINKED SENSOR, A STRIP UNDER IT (architecture review, 2026-10-21): a linked binary_sensor lost its
  // switch in 2.496.465 and got its band in every other window (BasePanel, LinkedSensorRow) — this one showed nothing.
  const linkedId = linkedSensor?.entityId;
  const { data: barStates, status: statusFetch } = useHistorySource({ s: {
    kind: "states", ids: [mapping.entityId, ...(motionId ? [motionId] : []), ...(linkedId ? [linkedId] : [])], hours: 24 } });
  const statusHistory = useMemo(() => barStates
    ? cameraBarHistory(barStates.s[mapping.entityId] ?? [], motionId ? barStates.s[motionId] ?? [] : undefined)
    : [], [barStates, mapping.entityId, motionId]);

  // ⚠️ THERE IS NO SNAPSHOT STAND-IN ANY MORE (2.496.52). While HLS started,
  // this panel showed the camera's still image on the theory that the swap to
  // video would be invisible. It was the opposite: the still comes from a
  // different stream (4:3, renewed every ~2s) so the owner watched a slideshow
  // in the wrong shape for 7s and then saw it jump to 16:9. A spinner for
  // WebRTC's second is honest, and a wrong picture is not.

  useEffect(() => {
    const unpin = pinContinuous?.();
    return () => unpin?.();
  }, [pinContinuous]);

  // Keep the button icon in sync if the user leaves fullscreen via the Esc key
  // or the OS gesture rather than our button.
  useEffect(() => {
    const onFsChange = () => setIsFs(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  // ── Auto-hiding chrome (title + status/controls row) ──────────────────────
  // The standard video-viewer contract, which this panel didn't follow: the
  // picture is the content, so it gets the WHOLE screen and the chrome is
  // transient — it appears on any pointer/touch/key activity and fades back
  // out after a few idle seconds. Previously the status+controls row sat in
  // normal flow permanently, so a phone in portrait spent a fixed slice of an
  // already-small screen on a bar the user only needs for a moment at a time.
  //
  // `chromeHeld` is a separate, non-expiring reason to stay visible (hovering
  // the controls with a mouse, or having the camera picker open) — a cluster
  // that vanished from under the cursor mid-reach would be worse than one
  // that never hid at all. The timer restarts on every activity event; the
  // effect re-runs only when a HELD state changes, not on every mouse move,
  // so this costs one timeout per burst of activity rather than per event.
  // Starts HIDDEN. The feed is the content, so opening the panel shows the
  // feed and nothing else; the chrome is summoned by hovering (mouse) or
  // tapping (touch). A first tap anywhere on the video reveals it, which is
  // also how the close button is reached.
  const [chromeVisible, setChromeVisible] = useState(false);
  const [hoveringControls, setHoveringControls] = useState(false);
  // Read through a ref, not a dependency: bumpChrome must keep a STABLE
  // identity or every hover/picker change would re-run the effect below and
  // re-show chrome the user had just dismissed.
  const heldRef = useRef(false);
  heldRef.current = hoveringControls || menuOpen;
  const idleTimer = useRef<number | undefined>(undefined);

  /** Show, and (re)start the idle countdown unless something is holding it. */
  const bumpChrome = useCallback(() => {
    setChromeVisible(true);
    window.clearTimeout(idleTimer.current);
    if (heldRef.current) return;
    idleTimer.current = window.setTimeout(() => setChromeVisible(false), CHROME_IDLE_MS);
  }, []);
  const hideChrome = useCallback(() => {
    window.clearTimeout(idleTimer.current);
    setChromeVisible(false);
  }, []);

  // Holding (mouse over the controls, or the camera picker menu open) freezes
  // the countdown; releasing restarts it. Also supplies the initial "visible"
  // state on mount, since it runs once with nothing held.
  // Freeze the countdown while something holds the chrome open, and re-arm it
  // when that hold RELEASES. Deliberately not on mount: the previous version
  // called bumpChrome() unconditionally here, which is what made the chrome
  // appear for its first few seconds on every open.
  const wasHeld = useRef(false);
  useEffect(() => {
    const held = hoveringControls || menuOpen;
    if (held) window.clearTimeout(idleTimer.current);
    else if (wasHeld.current) bumpChrome();
    wasHeld.current = held;
  }, [hoveringControls, menuOpen, bumpChrome]);
  useEffect(() => () => window.clearTimeout(idleTimer.current), []);

  // ── Input-type-specific chrome behaviour (the standard video contract) ──
  // MOUSE: movement reveals, idling hides, hovering the controls holds.
  // TOUCH: a tap TOGGLES. That distinction is the whole point — a touch user
  // has no hover, so "any activity re-shows" leaves them with chrome they can
  // only dismiss by waiting, which is what this originally did (pointerdown
  // was wired straight to the show path for every input type, so a second tap
  // just re-showed what was already up). Keyboard is treated as mouse-like.
  const chromeActivity = {
    onPointerMove: (e: React.PointerEvent) => { if (e.pointerType === "mouse") bumpChrome(); },
    onKeyDown: bumpChrome,
  };

  // Tap detection for the touch toggle above. Deliberately not a plain
  // onClick: the feed is pinch-zoomable and pannable (useMediaZoom), and a
  // drag that happens to start and end on the video still fires a click — so
  // panning a zoomed camera would flip the chrome on every gesture. A tap is
  // a press that neither travelled nor lingered.
  const tapStart = useRef<{ x: number; y: number; t: number } | null>(null);
  const onFeedPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") return;
    tapStart.current = { x: e.clientX, y: e.clientY, t: performance.now() };
  };
  const onFeedPointerUp = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") return;
    const start = tapStart.current;
    tapStart.current = null;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;

    // Swipe is NOT handled here — the pointer listener above owns it. It was
    // handled in both places, so one drag stepped TWICE: two forward on a
    // left swipe, two back on a right one, which with three cameras lands on
    // the same entry either way and read as "every swipe goes to the next
    // camera". A gesture gets exactly one reader.
    //
    // No guard is needed against a swipe also toggling the chrome: the tap
    // test below requires the finger to have travelled less than TAP_SLOP_PX,
    // and a swipe travels several times that.
    if (Math.hypot(dx, dy) > TAP_SLOP_PX) return;
    if (performance.now() - start.t > TAP_MAX_MS) return;
    if (chromeVisible) hideChrome(); else bumpChrome();
  };

  // The feed is an <img> (MJPEG/snapshot), so there's no native video control
  // bar; a live camera has no timeline to scrub or pause. Fullscreen is the one
  // meaningful control, so we expose it via the Fullscreen API — but iPhone
  // Safari (unlike iPadOS and every desktop/Android browser) does not
  // support requestFullscreen() on an arbitrary element at all: the method
  // exists on the prototype, but document.fullscreenEnabled is false and the
  // call rejects every time. The button used to render unconditionally, so
  // on iPhone specifically it looked pressable but silently did nothing —
  // the icon never flipped to "exit fullscreen" because
  // document.fullscreenElement never became truthy, either. Feature-detected
  // below (not platform-sniffed, so this keeps working correctly if/when
  // Apple ever adds support) and the button is hidden entirely where it
  // can't do anything, rather than offer a control that doesn't work. The
  // feed itself is unaffected either way — .camera-fullscreen already covers
  // the whole viewport via CSS regardless of the native Fullscreen API.
  const fullscreenSupported =
    typeof document !== "undefined" && document.fullscreenEnabled;
  const toggleFullscreen = () => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
    } else {
      void el.requestFullscreen?.().catch(() => {});
    }
  };

  // A different camera starts un-zoomed. (It starts at the first tier too, but
  // that is simply a new player — see "The feed".)
  useEffect(() => { zoom.reset(); }, [mapping.entityId, zoom.reset]);

  const renderView = () => {
    if (!connected) return <Unavailable label="Not connected." />;
    if (mode === "failed") return null; // said over the zoom layer, where its "Try again" can be pressed
    if (!player) return null; // this camera's player is being made — the spinner shows

    // The tier drives the element itself (srcObject, hls.js, an <img> src);
    // this only mounts the right KIND of element. Keyed on camera and mode, so
    // each attempt gets a fresh one and never inherits a torn-down stream.
    const key = `${mapping.entityId}:${mode}`;
    if (mode === "webrtc" || mode === "hls") {
      return (
        <div className="camera-hls-wrap" key={key}>
          <video ref={attachFeed} autoPlay muted playsInline />
        </div>
      );
    }
    return <img key={key} ref={attachFeed} alt={mapping.label} />;
  };

  // ⚠️ A MISSING CAMERA SAID ONLY "Camera unavailable" (architecture review 2026-10-31 round 12 #1): it has no
  // stream to try, so its window is the one device window's frame, whose notice says since when and what to check
  if (missingFromHa(entities, mapping.entityId)) {
    return <BasePanel title={mapping.label} entityId={mapping.entityId} icon={<Video size={22} />} onClose={onClose}>{null}</BasePanel>;
  }

  return (
    <div
      className={`camera-fullscreen${chromeVisible || hoveringControls || menuOpen ? "" : " chrome-hidden"}`}
      ref={rootRef}
      // the focus it keeps (useModalA11y) is a window's: said as one, as common/Window says its own
      role="dialog" aria-modal="true" aria-label={mapping.label}
      {...chromeActivity}
    >
      {/* Everything that visually belongs to "the live feed" (video, title
          watermark, loading spinner) is grouped under ONE wrapper so it can be
          sized as a distinct region — flex:1 above the status/controls row
          (see .camera-viewport) — on every screen size/orientation, instead
          of every layer sharing the same full-bleed box the bottom row also
          overlaps. Used to be desktop-only (gated behind a min-width media
          query); a phone in portrait needs this exactly as much as a laptop
          does, so it's now the only layout. */}
      {/* Title — anchored to the TOP OF THE PANEL, i.e. the top of the screen,
          NOT to the video region. It used to live inside .camera-viewport, so
          it followed that region's own top edge: on a phone in portrait that
          left it stranded in the middle of the black bar above the feed, and
          on a wide screen (where the feed is letterboxed the other way) it
          landed ON the video's top-left corner. Pinning it here puts it above
          the feed in every aspect/orientation, which is the one placement
          that reads the same everywhere. */}
      <div className="camera-header">
        <div className="camera-header-title">
        <div className="label">{mapping.label}</div>
        {/* Exiting zoom used to add a button to .camera-controls — every
            existing icon there shifted position the instant you zoomed in,
            which read as broken chrome rather than a new control appearing.
            A pill under the title instead: same "Reset zoom" action, same
            tap-to-clear affordance, but it doesn't perturb a cluster of
            controls the user is about to reach for (prev/next/fullscreen/
            close) while they're mid-gesture on the feed. */}
        {zoom.zoomed && (
          <Button on="photo" icon={<ZoomOut size={16} />} className="camera-zoom-pill" onClick={zoom.reset}
            tip="Reset zoom"
            label="Reset zoom"> Zoomed in, tap to reset</Button>
        )}
        </div>
        {/* the device window's own pieces, at its top right as in every device window: the warning first */}
        <div className="camera-header-actions">
          {warning && <FaultsButton onOpen={warning.open} severity={warning.severity} on="photo" />}
          {readings && readings.length > 0 && (
            <Button on="photo" lit={readingsOpen} icon={<ListTree size={16} aria-hidden="true" />}
              label="Also on this device"
              aria-expanded={readingsOpen} onClick={() => setReadingsOpen((o) => !o)} />
          )}
          <EditButton on="photo" />
          <OpenTicketButton />
        </div>
      </div>
      {/* "Also on this device", the list every device window draws, over the feed under its button */}
      {readingsOpen && readings && readings.length > 0 && (
        <>
          <div className="camera-picker-backdrop" onClick={() => setReadingsOpen(false)} />
          <div className="hud-menu camera-readings-menu" role="dialog" aria-label="Also on this device">
            <DeviceReadings />
          </div>
        </>
      )}

      {/* Ring the feed itself while the sensor is tripped, so someone WATCHING
          the stream is told a detection is happening now — the status bar below
          only answers the same question in retrospect. On the viewport, not on
          .camera-zoom: that element carries the pinch-zoom transform, so a
          border there would scale and slide with the zoom instead of framing
          the feed. Colour from the shared vocabulary, so it is the same green the
          bar and the legend already use for a detection. */}
      {/* The ring is drawn on the media ELEMENT (see .camera-detecting in
          styles.css), which is already sized to exactly the picture — the
          feed's own max-width/max-height sizing means its box IS the contained
          image, with the letterbox being empty space around it rather than
          part of the element. So the outline lands on the picture with no
          aspect-ratio maths at all. Colour passed down as a custom property so
          it still comes from the shared vocabulary. */}
      <div
        ref={setViewport}
        className={`camera-viewport${motionActive ? " camera-detecting" : ""}${fit ? " camera-fit" : ""}`}
        // motion seen is "on, doing something", never an alarm (owner, 2026-11-13: the camera's motion marks were red)
        style={{ ["--detect-color" as string]: STATUS_COLOR.active }}
        // On the FEED region, not the panel root: a tap on a control is that
        // control's business, and must not also toggle the chrome away from
        // under the finger that is pressing it.
        onPointerDown={onFeedPointerDown}
        onPointerUp={onFeedPointerUp}
        onPointerCancel={() => { tapStart.current = null; }}
      >
        {/* Zoom/pan layer — FIRST child so the controls below paint on top of
            it and stay clickable while it captures pinch/wheel/drag gestures. */}
        <div className="camera-zoom" ref={zoom.ref} style={zoom.style}>
          {renderView()}
        </div>

        {/* a camera that lost contact: the notice every device window shows, since when, instead of a spinner */}
        {connected && lost && (
          // its (i) is pressed for itself: the press does not also reach the picture, where a tap shows or hides the controls
          <div className="camera-loading" onPointerDown={(e) => e.stopPropagation()}>
            <UnavailableNotice entityId={mapping.entityId} />
          </div>
        )}
        {/* An empty <video>/<img> mid-setup reads as "broken" rather than
            "loading" — cover it with a spinner until a real frame arrives. */}
        {connected && !lost &&
          mode !== "failed" &&
          !frameReady && (
            <div className="camera-loading">
              <div className="spinner" />
            </div>
          )}
        {/* ⚠️ A FEED THAT GAVE UP OFFERS "TRY AGAIN" (UI scan, 2026-11-10): the only way out was to close the window
            and open it again. Outside the zoom layer, which takes every press on the picture for its gestures. */}
        {connected && !lost && mode === "failed" && (
          <div className="camera-loading">
            <Unavailable label="Camera stream unavailable." onRetry={() => setAttempt((n) => n + 1)} />
          </div>
        )}
      </div>

      {/* Bottom row: status strip (green online / red motion / grey gap)
          sharing the same offset + height as the control cluster, sized to
          fill the space left of it (see .camera-bottom-row flex rule) so it
          stays aligned with prev/next/zoom/fullscreen/close regardless of
          how many of those are currently rendered. */}
      <div
        className="camera-bottom-row"
        // Mouse only (pointer:fine): a hover that pins the chrome open is
        // meaningless on touch, where the finger IS the tap and a lingering
        // "hover" state would just never clear.
        onPointerEnter={(e) => { if (e.pointerType === "mouse") setHoveringControls(true); }}
        onPointerLeave={(e) => { if (e.pointerType === "mouse") setHoveringControls(false); }}
      >
        <div className={`camera-status-bar${linkedSensor ? " has-linked" : ""}`}>
          <StateTimeline
            data={statusHistory}
            status={statusFetch}
            // with a linked sensor's strip under it, the two together keep the buttons' 56 px
            height={linkedSensor ? CAMERA_BAR_WITH_LINKED_PX : 56}
            vertical={railVertical}
            // Five-minute intervals, as every timeline (utils/trendInterval):
            // this bar answers "was there presence / was the camera down in
            // this slice", not "for exactly how long".
            hours={24}
            // `online` is the resting state — the camera being fine is not
            // news, so it is neither painted nor listed. What remains is a
            // bare track marked only where something actually happened.
            baselineStates={["online"]}
            // an overlay on the video, aligned with its buttons: no legend row under it (its colours are the map's)
            legend={false}
            // The bar's own words: these states are synthesized here.
            labelFor={(s) => CAMERA_BAR_LABEL[s] ?? s}
            // Straight from the shared vocabulary the "Map colours" legend
            // documents (utils/stateColors STATUS_COLOR) — this bar used to
            // paint a camera HA had lost contact with in its own literal
            // black, while the legend told the user that means amber.
            //
            // Written out rather than routed through statusKeyFor, because
            // these three words are SYNTHESIZED here (see the status
            // derivation above) and don't all mean what HA means by them:
            // "offline" here is us failing to reach the camera — genuinely
            // unavailable — whereas an entity whose STATE STRING is "offline"
            // is a device successfully reporting a fault, which that map
            // paints red alongside "error"/"unreachable". Same word, two
            // vocabularies; don't collapse them.
            colorFor={(s) => (
              // ⚠️ MOTION IS ACTIVE (owner, 2026-11-13: one colour code for every status): someone seen is the camera
              // doing its job, red "in use" as an occupied room; a problem is amber
              s === "motion" ? STATUS_COLOR.active
                // the camera unreachable: amber for a critical one, as the Cockpit and the map (its device's rule)
                // and its motion part lost: the same rule, a part of a critical device as the device
                : s === "offline" || s === "motion-unavailable" ? STATUS_COLOR[rule("unavailable")]
                  // A camera that is up and recording is alive in its usual
                  // state: the usual green. It is emphatically not the empty track,
                  // which painted a perfectly healthy camera the same colour
                  // as a stretch with nothing to show.
                  : STATUS_COLOR.usual
            )}
          />
          {/* the linked sensor (a noise or door sensor): its state over the same day, named on hover — the strip the
              other windows draw as a band under the device's own (LinkedSensorRow) */}
          {linkedSensor && linkedId && (
            <div className="camera-linked-strip" data-tip={`${linkedSensor.label} (linked entity)`}>
              <StateTimeline
                data={barStates?.s[linkedId] ?? []}
                status={statusFetch}
                height={CAMERA_LINKED_STRIP_PX}
                vertical={railVertical}
                hours={24}
                legend={false}
                colorFor={readingOf(linkedId, entities[linkedId], "binary_sensor", rule).stateColor ?? historyStateColor(linkedId, rule)}
                labelFor={stateWords(linkedId, entities[linkedId]?.attributes.device_class as string | undefined)}
              />
            </div>
          )}
        </div>
        <div className="camera-controls">
          {/* ⚠️ THE CAMERA'S OWN BUTTONS, ONE LINE OF THEIR OWN ON A PHONE (owner, 2026-10-21: "show the control, alert
              and sound button in 1 line, and all other buttons at the same place as for other cameras"): its moves,
              its siren and its sound, in one group (.camera-device-controls) — a line above the usual ones on an
              upright phone, among them everywhere else (display: contents). */}
          <div className="camera-device-controls">
            {/* the camera's own moves and siren, the owner's (CameraDeviceButtons) */}
            <CameraDeviceButtons cameraId={mapping.entityId} order={vOrder} />
            {/* its sound, off until tapped (soundOn) — only a video feed that carries one (hasSound) */}
            {(mode === "webrtc" || mode === "hls") && hasSound && (
              <Button on="photo" lit={soundOn} icon={soundOn ? <Volume2 /> : <VolumeX />} className="camera-sound-btn"
                label={soundOn ? "Mute" : "Sound on"} aria-pressed={soundOn} style={vOrder(11)} onClick={toggleSound} />
            )}
          </div>
          {/* Linked entity on/off — the camera's stand-in for the switch
              BasePanel shows at the top of every other panel. One of this
              cluster's buttons; .on marks the live state, matching the
              badge's ring.
              Vertical (phone-landscape) rail order deliberately differs from
              this DOM/portrait order — see vOrder: Close top, Fullscreen 2nd,
              Previous right above Next (owner, 2026-11-22: the two arrows side by side), this detection toggle last. Portrait order
              (this DOM order) is untouched.
              No explicit icon `size` on any button below: .media-btn sizes
              every icon to the same share of its button, at every breakpoint,
              instead of a hand-picked pixel value per icon. */}
          {linked && (
            <Button on="photo" lit={linked.isOn} icon={switchIcon(linked.entityId, linked.isOn)} className="camera-linked-btn"
              {...linkedSwitchProps(linked)}
              // its word as the card windows say it (linkedStateWords: Unavailable only when lost, else Unknown)
              // and a lock its bolt and padlock, as every switch of it (SwitchFace, utils/switchWords)
              tip={`${linked.label}: ${linkedStateWords(linked, linked.entityId)}${linked.known ? `, ${switchTip(linked.entityId, linked.isOn).toLowerCase()}` : ""}`}
              style={vOrder(5)} />
          )}
          {canCycle && (
            <>
              {/* Plain step-back button: no hold-to-pick. Offering the same
                  camera picker on BOTH arrows was redundant — one entry point
                  is enough, and it stays on Next (below). Calls stepCamera
                  directly rather than onCycleBtnClick, so it can't be
                  swallowed by the hook's consumeClick, which exists only to
                  suppress the click at the end of a hold. */}
              <Button on="photo" icon={<ChevronLeft />} label="Previous camera" style={vOrder(3)}
                onClick={() => stepCamera(-1)} />
              <Button on="photo" icon={<ChevronRight />} className="has-hold-action" {...pickerHold}
                onContextMenu={(e) => e.preventDefault()} onClick={() => onCycleBtnClick(1)}
                label="Next camera, hold to pick a camera" style={vOrder(3)} />
              {/* The chooser's visible way in (UI scan, 2026-11-10): the hold on Next still opens it, and nobody on a
                  phone finds a hold. */}
              <Button on="photo" lit={pickerOpen} icon={<List />} label="Choose a camera" aria-haspopup="menu"
                aria-expanded={pickerOpen} style={vOrder(3)} onClick={() => setPickerOpen(true)} />
            </>
          )}
          {fitMatters && (
            <Button on="photo" lit={fit} icon={fit ? <Shrink /> : <Expand />} aria-pressed={fit}
              label={fit ? "Actual size" : "Fit to screen"} style={vOrder(2)} onClick={toggleFit} />
          )}
          {fullscreenSupported && (
            <Button on="photo" icon={isFs ? <Minimize2 /> : <Maximize2 />}
              label={isFs ? "Exit fullscreen" : "Fullscreen"}
              style={vOrder(2)} onClick={toggleFullscreen} />
          )}
          {back && (
            <Button on="photo" icon={<ArrowLeft />} label={`Back to ${back.label}`} style={vOrder(1)}
              onClick={back.go} />
          )}
          <Button on="photo" icon={<X />} label="Close" style={vOrder(1)} onClick={onClose} />
        </div>
      </div>

      {/* Camera picker — opened by its own button, or by holding the NEXT arrow. A plain
          list rather than a radial dial (the Rooms menu's style): this is a
          flat list of names, nothing spatial about it. */}
      {pickerOpen && (
        <>
          <div className="camera-picker-backdrop" onClick={() => setPickerOpen(false)} />
          <div className="hud-menu camera-picker-menu" role="menu" aria-label="Choose a camera">
            <div className="hud-menu-header">Cameras</div>
            <div className="camera-picker-list">
              {cameraIds.map((id) => {
                const isCurrent = id === mapping.entityId;
                const label = entityLabel(id);
                return (
                  <button
                    key={id}
                    role="menuitemradio"
                    aria-checked={isCurrent}
                    className={`hud-menu-item${isCurrent ? " active" : ""}`}
                    onClick={() => {
                      setPickerOpen(false);
                      if (!isCurrent) onOpenEntity?.(id);
                    }}
                  >
                    {isCurrent ? <Check size={16} /> : <Video size={16} />}
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Whether "Fit to screen" would make the picture larger: its own size is under the view's both ways (by more than 5%,
 *  so a picture a few pixels short does not offer a button that changes nothing seen). Asked again as the stream's size
 *  arrives or changes and as the view is resized. */
function useFitGrows(media: HTMLVideoElement | HTMLImageElement | null, viewport: HTMLElement | null): boolean {
  const [grows, setGrows] = useState(false);
  useEffect(() => {
    if (!media || !viewport) { setGrows(false); return; }
    const check = () => {
      const w = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
      const h = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
      setGrows(w > 0 && h > 0 && Math.min(viewport.clientWidth / w, viewport.clientHeight / h) > 1.05);
    };
    check();
    const events = media instanceof HTMLVideoElement ? ["loadedmetadata", "resize"] : ["load"];
    events.forEach((e) => media.addEventListener(e, check));
    const seen = new ResizeObserver(check);
    seen.observe(viewport);
    return () => { events.forEach((e) => media.removeEventListener(e, check)); seen.disconnect(); };
  }, [media, viewport]);
  return grows;
}

function Unavailable({ label, onRetry }: { label: string; onRetry?: () => void }) {
  return (
    <div className="center" style={{ color: "var(--text-secondary)" }}>
      <VideoOff size={48} />
      <p>{label}</p>
      {onRetry && (
        // the press is the button's own: it does not also reach the picture, where a tap shows or hides the controls
        <Button on="photo" icon={<RotateCw size={16} aria-hidden />} style={{ margin: "8px auto 0" }}
          onPointerDown={(e) => e.stopPropagation()} onClick={onRetry}> Try again</Button>
      )}
    </div>
  );
}
