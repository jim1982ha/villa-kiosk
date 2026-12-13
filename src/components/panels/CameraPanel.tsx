// src/components/panels/CameraPanel.tsx
// Full-screen camera takeover (not a bottom sheet).
//
// The feed itself — which of four ways reaches the camera, the watchdogs and
// the fallback between them — is cameraPlayer.ts driving cameraTiers.ts.
// This file is everything around the picture: gestures, zoom, the
// cameras' names and the status bar (when the controls show and hide is cameraChrome.ts, in the frame). ⚠️ ITS FRAME IS THE DEVICE WINDOW'S (architecture review round 1, 2026-12-06):
// BasePanel's look over a full-screen video draws the dialog, Escape and Back, the issue line, the notice, Edit,
// "Also on this device", the linked switch and sensor, Back and Close; this hands it the picture, its own controls and
// the cameras' names.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { VideoOff, Maximize2, Minimize2, ZoomOut, Video, Volume2, VolumeX, RotateCw, Expand, Shrink, ChevronLeft, ChevronRight, X } from "lucide-react";
import { cameraFitsView, setCameraFitsView, setLastCamera } from "@/utils/viewPrefs";
import type { PanelProps } from "@/types/panel.types";
import { useRailLayout } from "@/utils/railLayout";
import { usePanelActions, useStatusRule } from "./PanelActionsContext";
import { useHA } from "@/ha/HAStateStore";
import { createCameraPlayer, type CameraPlayer, type CameraPlayerState } from "./cameraPlayer";
import { cameraTiers } from "./cameraTiers";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { useMediaZoom } from "@/hooks/useMediaZoom";
import { tapDebug } from "@/utils/tapDebug";
import { WHEEL_IDLE_MS, swipeStep, wheelOwner, wheelStep } from "./cameraGestures";
import { STATUS_COLOR } from "@/utils/stateColors";
import { isOffline } from "@/utils/deviceHealth";
import BasePanel from "./BasePanel";
import { useHistorySource } from "@/hooks/useHistorySource";
import { cameraBarHistory } from "./cameraStatusBar";
import StateTimeline from "./StateTimeline";
import CameraDeviceButtons from "./CameraDeviceButtons";
import { camerasToWatch } from "@/utils/panelRules";
import { useProfile } from "@/auth/ProfileContext";
import { useVillaModel } from "@/config/VillaModel";
import { useArrowStep } from "@/hooks/useArrowStep";
import { feedHasSound } from "./feedSound";
import { isPicture } from "@/utils/entityDomain";
import Button from "@/components/common/Button";
import CameraNames from "./CameraNames";
import { CHROME_PICTURE_ATTR } from "./cameraChrome";
import { cameraMarkUrl, fetchCameraMarks, markIn, type CameraMark } from "./cameraMarks";
import { fmtChartStamp } from "./chartUtils";
import { useBackToClose } from "@/hooks/useBackToClose";

interface Props extends PanelProps {
  /** Lets the camera pin continuous rendering while the stream is open. */
  pinContinuous?: () => () => void;
  /** Swap this panel to another entity — drives the camera names, the arrow keys and the swipe. */
  onOpenEntity?: (entityId: string) => void;
}

/** The feed before its player exists: the first tier, nothing painted. */
const FEED_STARTING: CameraPlayerState = { mode: "webrtc", frameReady: false };

/** The bar above a linked sensor's strip (px; the frame draws the strip, 16 px): together the controls' 56 px. */
const CAMERA_BAR_WITH_LINKED_PX = 36;
/** The hours the camera's bar spans: its history, and the red marks' pictures a tap can open. */
const CAMERA_BAR_HOURS = 24;

/** The camera bar's synthesized states, as the tooltip says them. */
/** What stands on the camera bar's line: what the camera saw. Its own reachability colours the line. */
const PLAYER_RAISED = { raised: (s: string) => s === "motion" };

const CAMERA_BAR_LABEL: Record<string, string> = {
  online: "Online", offline: "Camera unavailable", motion: "Motion", "motion-unavailable": "Motion sensor unavailable",
};

export default function CameraPanel({ mapping, onClose, pinContinuous, onOpenEntity }: Props) {
  const { connected, ws, entities } = useHA();
  const { accessFor, placedIds } = useVillaModel();
  const entityLabel = useEntityLabel();
  // `motion`: its linked entity when that detects presence (panelHeader, BinarySensorClasses.cameraMotionId), in this
  // window's own bar; the linked switch and sensor, Back and the readings are the frame's (BasePanel `video`).
  const { linkedSensor, motion } = usePanelActions();
  // its device's rule, for the bar's colours (a critical camera's lost contact amber, its motion part too)
  const rule = useStatusRule();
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
  // The frame's (BasePanel's look over a video: useModalA11y on its root, Back to the window it came from). Escape and
  // Back unwind INNERMOST FIRST — the readings menu, then feed, then villa — because each surface registers itself with
  // `useBackToClose` and both gestures dismiss the top of that one stack.
  // The frame's root, handed back: the full screen and a swipe anywhere in the window read it.
  const rootRef = useRef<HTMLDivElement | null>(null);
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
  // The status/controls row now OVERLAYS the feed and auto-hides (cameraChrome,
  // in the frame), so the feed gets the entire screen and is centred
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
  // 2nd/then-the rest reads more natural for a one-handed reach down a
  // side rail than the portrait row's order does; flexbox `order` gets there
  // without a second copy of the buttons.
  const vOrder = (n: number): React.CSSProperties | undefined =>
    railVertical ? { order: n } : undefined;

  // Every camera in the house, alphabetical by DISPLAY LABEL (not raw
  // entity_id — the two can disagree, e.g. entity_id "camera.doorbell_main"
  // showing as "Main Door Camera", which used to sort under "d" while
  // reading as "M" in the list) — so stepping and the names both match the
  // order a user would actually expect from what's on screen (panelRules.cameraOrder, the bottom bar's Cameras tile's
  // too). Wraps around at both ends.
  // The cameras placed on the map, each as itself (panelRules.cameraChoices, owner 2026-12-06; config/onTheMap).
  // ⚠️ ONLY THE CAMERAS THIS PROFILE MAY WATCH (architecture review, 2026-12-06): the steps and the names
  // listed every camera of the villa, whatever the profile; they read the tile's one list (panelRules.camerasToWatch).
  // ⚠️ THE SAME LIST, THE SAME OBJECT: it is asked on every draw (a few cameras among what is placed) and kept while it
  // reads the same. A key re-listing what camerasToWatch reads (architecture review, 2026-12-07, item 1) is gone.
  const { role } = useProfile();
  const listed = camerasToWatch(accessFor(role).watches, placedIds, entityLabel);
  const listedKey = listed.join("\u0000");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cameraIds = useMemo(() => listed, [listedKey]);
  // the camera watched last on this device: marked in the bottom bar's Cameras list (panelRules.cameraMenu)
  useEffect(() => { setLastCamera(mapping.entityId); }, [mapping.entityId]);
  const camIndex = cameraIds.indexOf(mapping.entityId);
  const canCycle = !!onOpenEntity && cameraIds.length > 1 && camIndex >= 0;
  const stepCamera = (delta: number) => {
    if (!canCycle) return;
    const next = (camIndex + delta + cameraIds.length) % cameraIds.length;
    onOpenEntity!(cameraIds[next]);
  };
  // Refs so the swipe listener below (registered once, not on every render)
  // always reads the LATEST zoomed/step without needing to re-attach. Set where a red mark's picture is known
  // (below): a sideways step is the pictures' while one is shown, the cameras' only over the live feed.
  const zoomedRef = useRef(false);
  const sideStepRef = useRef(stepCamera);
  // Read at GESTURE time, not at listener-attach time — see the swipe effect.
  const canCycleRef = useRef(false);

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
    sideStepRef.current(step);
    wheelTravel.current = 0;
    wheelSpent.current = true;
  }, []);
  // Read by the capture-phase listener below, which is registered once.
  const onFeedWheelRef = useRef(onFeedWheel);
  onFeedWheelRef.current = onFeedWheel;
  useEffect(() => () => window.clearTimeout(wheelIdle.current), []);

  // ⚠️ ONE WAY TO SWITCH, ON EVERY SCREEN (owner, 2026-12-06: "show the bar at the bottom with all cameras at the top
  // instead", "make this top bar visible on mobile phone screen too, instead of the button at the bottom"): the
  // cameras' names are the top row on a phone as on a TV (CameraNames); the phone's List button and its menu are gone.
  // The arrow keys, the swipe and the trackpad still step.

  // ── Left/Right arrows step cameras — the keyboard's swipe ────────────────
  // The same direction as the touch gesture, so Right always means "the next camera" whichever way
  // you reach for it. Deliberately NOT gated on zoom the way the swipe is:
  // that gate exists because a one-finger drag is also how you pan a zoomed
  // feed, and a key press competes with nothing.
  //
  // (Modifier keys and a focused text field are left alone — useArrowStep.) Asked below, with a red mark's picture.

  // Swipe left/right on the feed itself cycles cameras. Gated on NOT zoomed: a single-finger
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
    // the names' row, and a picture's own ‹ › (a press there is that button's, never a swipe as well)
    const onNames = (e: Event) => e.target instanceof Element && !!e.target.closest(".camera-names-bar, .camera-mark-step");
    let downX = 0, downY = 0, downT = 0, tracking = false;
    const onDown = (e: PointerEvent) => {
      if (zoomedRef.current || !canCycleRef.current || !inPanel(e)) return;
      // a finger on the names' row (a name, its ‹ ›) picks or pages there: never a step as well (owner, 2026-12-06)
      if (onNames(e)) return;
      tracking = true;
      downX = e.clientX; downY = e.clientY; downT = Date.now();
    };
    const onUp = (e: PointerEvent) => {
      if (!tracking) return;
      tracking = false;
      if (zoomedRef.current) return;
      const step = swipeStep(e.clientX - downX, e.clientY - downY,
                             Date.now() - downT);
      if (step !== 0) sideStepRef.current(step);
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
      // ⚠️ over the names' row a sideways scroll moves the row, never the camera (owner, 2026-12-06: "scrolling right
      // or left makes the video stream switch to the next / previous camera")
      if (!canCycleRef.current || !inPanel(e) || onNames(e)) return;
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
  // (a linked sensor's strip under it is the frame's: BasePanel's VideoLinkedStrip)
  const { data: barStates, status: statusFetch } = useHistorySource({ s: {
    kind: "states", ids: [mapping.entityId, ...(motionId ? [motionId] : [])], hours: CAMERA_BAR_HOURS } });
  const statusHistory = useMemo(() => barStates
    ? cameraBarHistory(barStates.s[mapping.entityId] ?? [], motionId ? barStates.s[motionId] ?? [] : undefined)
    : [], [barStates, mapping.entityId, motionId]);

  // ── A red mark's picture (cameraMarks, owner 2026-12-13: "click on each red rectangle to see the snapshot") ──
  // A tap on the bar opens the picture taken in that slice, over the live view; its arrows step through the camera's
  // other pictures of the day, and Back to live (or Escape, or Back) closes it. The list is asked at the tap: the
  // picture of a mark that has just stood up is in it.
  const [marks, setMarks] = useState<{ entityId: string; list: CameraMark[] }>({ entityId: "", list: [] });
  const [shown, setShown] = useState<number | null>(null);
  useEffect(() => setShown(null), [mapping.entityId]);
  const openMark = useCallback((from: number, to: number) => {
    const cam = mapping.entityId;
    void fetchCameraMarks(cam, CAMERA_BAR_HOURS).then((list) => {
      if (!list) return;
      setMarks({ entityId: cam, list });
      const i = markIn(list, from, to);
      if (i >= 0) setShown(i);
    });
  }, [mapping.entityId]);
  const mark = shown !== null && marks.entityId === mapping.entityId ? marks.list[shown] : undefined;
  useBackToClose(() => setShown(null), !!mark);
  // the picture before or after the one shown, within the camera's list (its arrows, the arrow keys, a swipe)
  const stepPicture = (delta: number) =>
    setShown((s) => (s === null ? s : Math.min(marks.list.length - 1, Math.max(0, s + delta))));
  // ⚠️ A SIDEWAYS STEP IS THE PICTURES' WHILE ONE IS SHOWN (owner, 2026-12-13: "left/right swipe/arrow key shall switch
  // to the previous/next camera feed only when displaying the live video feed"): the arrow keys, a swipe and a
  // trackpad's sideways scroll ask this one rule. The live feed's zoom is not the picture's: a swipe is never a pan there.
  zoomedRef.current = zoom.zoomed && !mark;
  sideStepRef.current = mark ? stepPicture : stepCamera;
  canCycleRef.current = mark ? marks.list.length > 1 : canCycle;
  useArrowStep((delta) => sideStepRef.current(delta), canCycleRef.current);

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

  // A camera the villa's system does not have keeps the card (the frame decides: no picture to frame), whose notice
  // says since when and what to check (architecture review 2026-10-31 round 12 #1).
  // ⚠️ ONE FRAME (architecture review round 1, 2026-12-06): this window built its own (dialog, Escape, warning sign,
  // Edit, Open Ticket, notice, readings) and every "every device window" change needed a second copy here; the issue
  // line never came. It hands the frame its picture and its own controls.
  return (
    <BasePanel title={mapping.label} entityId={mapping.entityId} icon={<Video size={22} />} onClose={onClose} video={{
      rootRef,
      // Exiting zoom used to add a button to .camera-controls, shifting every icon there the instant you zoomed in: a
      // pill under the names instead, out of the way of the cluster the user is about to reach for.
      underNames: (zoom.zoomed || mark) && (
        <>
          {/* the zoom is the live feed's: not said while a picture stands over it */}
          {zoom.zoomed && !mark && (
            <Button on="photo" icon={<ZoomOut size={16} />} className="camera-zoom-pill" onClick={zoom.reset}
              tip="Reset zoom" label="Reset zoom"> Zoomed in, tap to reset</Button>
          )}
          {/* a red mark's picture is shown: when it was taken, and the way back to the live view */}
          {mark && (
            <Button on="photo" icon={<X size={16} />} className="camera-zoom-pill" onClick={() => setShown(null)}
              tip="Back to live" label="Back to live"> Seen {fmtChartStamp(mark.at, 24)}, tap for live</Button>
          )}
        </>
      ),
      view: (
        // Everything that belongs to "the live feed" (video, spinner, "Try again") under ONE region, flex:1, on every
        // screen size. The detection ring is drawn on the media ELEMENT (.camera-detecting), already sized to the
        // picture, its colour from the shared vocabulary.
        <div
          ref={setViewport}
          className={`camera-viewport${motionActive ? " camera-detecting" : ""}${fit ? " camera-fit" : ""}`}
          // motion seen is "on, doing something", never an alarm (owner, 2026-11-13: the camera's motion marks were red)
          style={{ ["--detect-color" as string]: STATUS_COLOR.active }}
          // the picture: a tap on it shows or hides the controls, a press on a button over it restarts their countdown
          // (cameraChrome, the one place that says which)
          {...{ [CHROME_PICTURE_ATTR]: "" }}
        >
          {/* Zoom/pan layer — FIRST child so what follows paints on top of it and stays clickable. */}
          <div className="camera-zoom" ref={zoom.ref} style={zoom.style}>
            {renderView()}
          </div>
          {/* An empty <video>/<img> mid-setup reads as "broken" rather than "loading": a spinner until a real frame
              arrives. A camera that lost contact has the frame's notice instead (`lost`: no stream is asked). */}
          {connected && !lost && mode !== "failed" && !frameReady && (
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
          {/* A red mark's picture over the live view (cameraMarks). A tap on the picture is the feed's (it shows and hides
              the controls, "tap for live" among them); a press on an arrow is a control's, and restarts the countdown. */}
          {mark && shown !== null && (
            <div className="camera-mark-view">
              {/* one element per picture: the one stepped from never stands in while the next loads */}
              <img key={mark.name} src={cameraMarkUrl(mapping.entityId, mark.name)} alt={`${mapping.label}, ${fmtChartStamp(mark.at, 24)}`} />
              {/* on the picture's sides, clear of the names above and the bar below */}
              <Button on="photo" icon={<ChevronLeft />} label="Earlier picture" className="camera-mark-step prev"
                disabled={shown === 0} onClick={() => stepPicture(-1)} />
              <Button on="photo" icon={<ChevronRight />} label="Later picture" className="camera-mark-step next"
                disabled={shown >= marks.list.length - 1} onClick={() => stepPicture(1)} />
            </div>
          )}
        </div>
      ),
      // Status strip: this camera's online/offline day layered with its motion sensor's (cameraStatusBar), through the
      // SAME StateTimeline every other panel's history uses, slim and aligned with the buttons.
      status: (
        <StateTimeline
          data={statusHistory}
          status={statusFetch}
          // with a linked sensor's strip under it (the frame's), the two together keep the buttons' 56 px (the side rail)
          height={linkedSensor ? CAMERA_BAR_WITH_LINKED_PX : 56}
          // ⚠️ THE VIDEO PLAYER'S LOOK (owner, 2026-12-07, the approved mock-up): a thin line in the status colours, what the
          // camera SAW (motion) standing on it as rectangles; its reachability (offline, motion part lost) is the line's colour
          player={PLAYER_RAISED}
          vertical={railVertical}
          // a tap opens the picture taken in that slice (cameraMarks)
          onPick={openMark}
          // the picture shown, on the bar where LIVE stands: its moment, its time
          moment={mark && { at: mark.at, label: fmtChartStamp(mark.at, 24) }}
          // Five-minute intervals, as every timeline (utils/trendInterval): "was there presence / was the camera down
          // in this slice", not "for exactly how long".
          hours={CAMERA_BAR_HOURS}
          // `online` is the resting state — the camera being fine is not news, so it is neither painted nor listed.
          baselineStates={["online"]}
          // an overlay on the video, aligned with its buttons: no legend row under it (its colours are the map's)
          legend={false}
          // The bar's own words: these states are synthesized here.
          labelFor={(s) => CAMERA_BAR_LABEL[s] ?? s}
          // From the shared vocabulary the "Map colours" legend documents (STATUS_COLOR). Written out rather than routed
          // through statusKeyFor: these words are SYNTHESIZED here ("offline" is us failing to reach the camera, while
          // an entity whose STATE is "offline" is a device reporting a fault). Same word, two vocabularies.
          colorFor={(s) => (
            // ⚠️ MOTION IS ACTIVE (owner, 2026-11-13: one colour code for every status)
            s === "motion" ? STATUS_COLOR.active
              // the camera unreachable, or its motion part lost: its device's rule (amber for a critical one)
              : s === "offline" || s === "motion-unavailable" ? STATUS_COLOR[rule("unavailable")]
                // a camera up and recording is alive in its usual state: the usual green, never the empty track
                : STATUS_COLOR.usual
          )}
        />
      ),
      // ⚠️ THE CAMERA'S OWN BUTTONS ON THE SAME ROW AS FULL SCREEN AND CLOSE (owner, 2026-12-06: "can you move the
      // additional control buttons at the same row as the extend / close buttons?"), at the bottom with every other
      // button (owner, 2026-12-06: "The control buttons shall stay at the bottom"): its moves, its siren and its sound,
      // one group (.camera-device-controls) beside the window's, wrapping whole only when the row cannot hold them. No
      // explicit icon `size`: .media-btn sizes every icon to the same share of its button.
      deviceControls: (
        <>
          {/* the camera's own moves and siren, the owner's (CameraDeviceButtons) */}
          <CameraDeviceButtons cameraId={mapping.entityId} order={vOrder} />
          {/* its sound, off until tapped (soundOn) — only a video feed that carries one (hasSound) */}
          {(mode === "webrtc" || mode === "hls") && hasSound && (
            <Button on="photo" lit={soundOn} icon={soundOn ? <Volume2 /> : <VolumeX />} className="camera-sound-btn"
              label={soundOn ? "Mute" : "Sound on"} aria-pressed={soundOn} style={vOrder(11)} onClick={toggleSound} />
          )}
        </>
      ),
      // Vertical (phone-landscape) rail order differs from this DOM/portrait order — see vOrder: Close top, Fullscreen
      // 2nd, the linked switch last.
      controls: (
        <>
          {fitMatters && (
            <Button on="photo" lit={fit} icon={fit ? <Shrink /> : <Expand />} aria-pressed={fit}
              label={fit ? "Actual size" : "Fit to screen"} style={vOrder(2)} onClick={toggleFit} />
          )}
          {fullscreenSupported && (
            <Button on="photo" icon={isFs ? <Minimize2 /> : <Maximize2 />}
              label={isFs ? "Exit fullscreen" : "Fullscreen"}
              style={vOrder(2)} onClick={toggleFullscreen} />
          )}
        </>
      ),
      // ⚠️ THE CAMERAS' NAMES ARE THE TOP OF THE WINDOW, ON EVERY SCREEN (owner, 2026-12-06: "Make sure the bar with
      // all the cameras really appears at the top of the window … You can remove the title completely"): one line with
      // its ‹ › (CameraNames), the one watched marked; they come and go with the other controls.
      names: canCycle && (
        <CameraNames ids={cameraIds} current={mapping.entityId} labelOf={entityLabel} onPick={(id) => onOpenEntity?.(id)} />
      ),
    }}>{null}</BasePanel>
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
        // a button over the picture: a press restarts the controls' countdown, never toggles them (cameraChrome)
        <Button on="photo" icon={<RotateCw size={16} aria-hidden />} style={{ margin: "8px auto 0" }}
          onClick={onRetry}> Try again</Button>
      )}
    </div>
  );
}
