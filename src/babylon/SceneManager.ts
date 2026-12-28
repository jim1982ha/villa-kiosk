// src/babylon/SceneManager.ts
// Owns the Babylon engine + scene and the on-demand render loop.
//
// On-demand rendering adapted for a first-person camera: instead of rendering
// every frame forever (which cooks a tablet GPU), we only render while there is
// activity — camera input, a running animation, or an entity visual change.
// `requestRender()` keeps the loop "awake" for a short window; when nothing asks
// for frames the loop idles at ~0% GPU. (Core 3Dash idea, generalised.)

import { syncStatusTheme } from "./colors";
import { Engine } from "@babylonjs/core/Engines/engine";
import type { DeviceMarks } from "@/utils/deviceActivity";
import { Scene } from "@babylonjs/core/scene";
import { SceneInstrumentation } from "@babylonjs/core/Instrumentation/sceneInstrumentation";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { Ray } from "@babylonjs/core/Culling/ray";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { PointerEventTypes } from "@babylonjs/core/Events/pointerEvents";
import { roomKey } from "@/config/roomKey";

import { CameraController } from "./CameraController";
import { OverviewController, ZOOM_STEP_FACTOR } from "./OverviewController";
import { SunController } from "./SunController";
import { SkyDome } from "./SkyDome";
import { NightSky } from "./NightSky";
import { FloorManager } from "./FloorManager";
import { PickHandler } from "./PickHandler";
import { PickTimer } from "./pickTimer";
import { longTaskWindow } from "@/utils/bootTimeline";
import { takeBusy } from "@/utils/busyMark";
import { heldCounts } from "@/utils/heldCounts";
import { EntityVisuals } from "./EntityVisuals";
import { resolveHit, type HitPickers } from "./hitResolution";
import { FrameScheduler, movesTheView } from "./frameScheduler";
import { HW_SCALE_FLOOR, ResolutionGovernor, screenSmoothing, startingScale } from "./resolutionGovernor";
import { ResolutionTrial } from "./resolutionTrial";
import { keepSharpness, keptSharpness } from "./sharpnessMemory";
import { collisionCopies } from "./rayPositions";
import { pushCounts } from "@/utils/pushCounts";
import { detectPointerClass } from "./badgeMetrics";
import { SceneLook } from "./sceneLook";
import { StructureSet } from "./structureSet";
import { Storeys, isStairwell } from "./storeys";
import { eyeHeightOf, pickSpawn, roomSpawn, stairSpawn, type SpawnWorld } from "./walkerSpawn";
import { ScenePhases, type ScenePhase } from "./scenePhases";
import { RenderEnhancements } from "./RenderEnhancements";
import { lightingModeFor, type LightingMode } from "./lightingMode";
import { loadModelInto } from "./ModelLoader";
import { installTypedRayPositions } from "./rayPositions";
import { resetLightPoolTextureCache } from "./LightPools";
import { resolveMeshToMapping } from "@/config/EntityMap";
import { isIOS as detectIOS } from "@/utils/diagnostics";
import { report as reportTelemetry } from "@/utils/telemetry";
import { beginSpan } from "@/utils/perfSpans";
import { runPerfProbe, type ProbeRow } from "./perfProbe";
import { ENTITY_CALIBRATION_CM, ROOM_POLYGONS_CM } from "@/config/Sh3dCalibration";
import { cameraBeamDir } from "./roomCalibration";
import { buildVillaPlan, flatFloorAt, type WorldRoom } from "./villaPlan";
import { WalkerView } from "./walkerView";
import { rayTargets } from "./meshRoles";
import { pointInPolygon, type Pt2, boundsXZ } from "@/utils/geometry";
import { devLog } from "@/utils/devLog";
import { tapDebug } from "@/utils/tapDebug";
import { loadOverviewView, saveOverviewView } from "@/utils/viewPrefs";
import type { AppConfig, RenderConfig } from "@/config/AppConfig";
import type { HassEntity } from "@/types/ha.types";
import type { TeleportPoint } from "@/types/scene.types";
import { sceneConfigPlan } from "./sceneConfigPlan";
import { ModelKeyedStore } from "./modelStore";
import { cameraFrame } from "./cameraFrame";
import { roomShot } from "./roomShot";
import type { WorldOutline } from "@/utils/pictureManifest";
// Babylon prototype patches this module depends on — see babylonSideEffects.
import "./babylonSideEffects";
import { isDomain } from "@/utils/entityDomain";
import { reopen } from "@/utils/reopen";

// Cosmetic-vs-structural entityMap diffing lives in its own pure module (no
// Babylon, no scene state) — see entityMapDiff.ts for the full reasoning about
// which fields qualify and why.

// ── Continuous-animation frame cap (see requestAnimationRender) ─────────────
// Minimum gap between two frames drawn ONLY because something is animating
// (a spinning fan, a pulsing alert) with nobody interacting. 33ms ≈ 30fps:
// a ceiling fan is a rotationally symmetric blur at kiosk viewing distance
// and reads identically at 30 as at 60, so the second half of those frames
// bought nothing and cost a villa's GPU continuously for as long as a fan is
// left on. Interaction is never subject to this — see requestRender.
const ANIMATION_FRAME_MS = 33;
/** How long the CAMERA must have been still before the picture is drawn at the
 *  panel's own resolution. The same tail `requestRender` arms by default, so an
 *  ordinary orbit sharpens at exactly the moment it always has — this is the
 *  one input to that decision, and every branch of the render loop reads it. */
const SHARPEN_STILL_MS = 350;






// ── Frame-time telemetry (the sampling and the valve: resolutionGovernor.ts) ─
// Below this a "burst" is a tap or a one-frame nudge, and its percentiles
// would be noise quoted to one decimal place.
const FRAME_SAMPLE_MIN = 45;
// Telemetry is a fixed-size ring in /data shared with every other device; a
// long session orbiting the villa must not evict the load and sync records
// this is meant to be read ALONGSIDE. The first few bursts answer the
// question; the hundredth adds nothing.
const FRAME_REPORT_MAX = 8;

// How far to push the horizon down in OVERVIEW, in the sky dome's own world
// units (its radius is 500 — see SkyDome.setHorizonDrop for why this is not an
// angle). The angle it buys is atan(drop / 500).
//
// 200 (~22°) was not enough: the overview's usual near-top-down framing still
// looked at plain black, and the colour only appeared once the view had been
// deliberately tilted toward horizontal. 700 is ~54°, which reaches the tilt
// the overview actually sits at.
//
// Openly unphysical, and chosen that way on the user's explicit "it's ok if
// that's not too realistic": at this offset the graded band shows even looking
// steeply down, where a real sky would hand you ground. That is the right trade
// here — the overview is a map of a villa against a sky, not a simulation of
// standing under one. FIRST PERSON KEEPS 0, where it must: the horizon belongs
// at eye level, and anything else puts the sea's edge below the terrace floor.
const OVERVIEW_HORIZON_DROP = 700;

//   * DECLUTTER_RADIUS_MARGIN (0.85) padded the declutter zoom so it would
//     still clear groupBadges' QUANTISED step. That is arithmetic, not a
//     margin — solveRoomZoomRadius (which is what minPxPerWorldToDeclutterRoom
//     became) now snaps onto the step ladder itself and there is nothing left
//     to pad.
//   * DECLUTTER_RADIUS_MIN_FRACTION (0.5) capped how far the declutter step
//     could tighten the shot, because a fan and its own light kit once drove
//     the camera point-blank onto a bed. The cap was the wrong description of
//     that problem: the shot was bad because the room's OTHER badges were off
//     screen, not because it was closer than half the wall fit. The framing
//     constraint below says exactly that, and says it for every room instead
//     of approximately for all of them.

interface SceneManagerOptions {
  config: AppConfig;
  /** Called when a mesh mapped to an entity is tapped (fast on/off action).
   *  clientX/clientY are the tap's screen position — used to spawn a brief
   *  tap-acknowledgment ripple at the DOM layer (see Dashboard's onEntityPicked)
   *  since a quick on/off tap has no panel/badge change to confirm it landed. */
  onEntityPicked: (entityId: string, clientX: number, clientY: number) => void;
  /** Called when a mesh mapped to an entity is long-pressed (open full panel). */
  onEntityLongPressed: (entityId: string, clientX: number, clientY: number) => void;
  /** A room-cluster chip was LONG-pressed — hand its members to the existing
   *  SummaryGroupPanel rather than opening any single device. Kept on
   *  long-press (this used to be the tap gesture) so the same "press and
   *  hold to see everything here" pattern the HUD uses elsewhere still opens
   *  it; a plain tap now navigates to the room instead (onClusterTapped). */
  onClusterPicked?: (room: string, entityIds: string[], roomNames: string[]) => void;
  /** A room-cluster chip was tapped (short press) — the same "tap a room →
   *  zoom there" gesture the Rooms ring already uses (HUD's
   *  ringAct), so pressing whatever currently represents "this room" —
   *  a dial chip or a crowded map badge cluster — always does the same
   *  thing and builds the same muscle memory. */
  onClusterTapped?: (room: string, entityIds: string[], roomNames: string[]) => void;
  /** Called when the active floor changes (staircase or button). */
  onFloorChange: (floor: number) => void;
  /** Called when the camera enters a new named room. */
  onRoomChange: (room: string | null) => void;
}

/** The stair-glow mesh data RoomHighlight drapes over treads. */
interface ConformData { positions: number[]; indices: number[] }

/** FNV-1a over the polygon, quantised to millimetres. A hash rather than the
 *  raw point list because this becomes a localStorage key and a 40-vertex
 *  outdoor polygon would otherwise write a kilobyte of key per entry. */

function polygonKey(pts: Pt2[], floor: number): string {
  let h = 0x811c9dc5;
  for (const p of pts) {
    const s = `${Math.round(p.x * 1000)},${Math.round(p.z * 1000)};`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  }
  return `f${floor}:${(h >>> 0).toString(36)}:${pts.length}`;
}


export class SceneManager {
  readonly engine: Engine;
  readonly scene: Scene;
  /** Per-frame draw-call and evaluation-time counters — see flushFrameSamples. */
  private instrumentation: SceneInstrumentation | null = null;
  readonly camera: CameraController;
  readonly overview: OverviewController;
  readonly sun: SunController;
  readonly sky: SkyDome;
  readonly floors: FloorManager;
  readonly pick: PickHandler;
  /** The walker — walking or not, the room stood in: ONE owner (walkerView.ts), read by the badge layer. */
  readonly walker = new WalkerView();
  readonly visuals: EntityVisuals;
  readonly renderFx: RenderEnhancements;
  /** The loaded model's lighting mode (lightingMode.ts) — unbaked until one
   *  loads. Settings reads its `structureUnlit` for the day/night control. */
  private lightingModeNow: LightingMode = lightingModeFor("unbaked");
  lightingMode(): LightingMode { return this.lightingModeNow; }
  /** Whether the loaded villa's surfaces can reflect (surfaceShine.ts): its file says its shine values are real. */
  hasSurfaceShine(): boolean { return this.surfaceShineNow; }
  private surfaceShineNow = false;
  /** Exposure, IBL strength and background — see sceneLook.ts. */
  private readonly look: SceneLook;
  private nightSky: NightSky;

  private config: AppConfig;
  private hemi: HemisphericLight;
  /** True on iOS Safari / the HA companion WKWebView — used to strip the
   *  memory-hungry render targets (SSAO/IBL/sun shadows) that overrun iOS's
   *  low WebGL memory ceiling and crash-loop the loader (see the constructor). */
  private isIOS = false;
  private resizeObserver: ResizeObserver | null = null;
  /** Watches <html data-theme> — see handleThemeChange for why the attribute
   *  is the signal rather than config.theme. */
  private themeObserver: MutationObserver | null = null;
  /** The scene's phases — see scenePhases.ts and onScene. */
  private readonly phases = new ScenePhases();
  /** "Draw a frame now?" — see frameScheduler.ts. Every module that asks for
   *  frames holds this object (as FrameRequests); the render loop asks it. */
  private readonly frames = new FrameScheduler({
    stillMs: SHARPEN_STILL_MS,
    animationFrameMs: ANIMATION_FRAME_MS,
    onDemand: () => this.config.renderOnDemand,
  });
  /** Which resolution the engine draws at — the valve and the sharp idle
   *  frame, from this device's own frames (resolutionGovernor.ts). It is also
   *  the scheduler's ResolutionPort. Built in the constructor, on the engine. */
  private readonly governor: ResolutionGovernor;
  private frameReportsSent = 0;
  /** The scene's picks, timed for the `frames` record (pickTimer.ts). */
  private pickTimer!: PickTimer;
  /** When the page was last marked as moving (0 = no move waiting for its first frame), and what that first frame
   *  took from there, ms (-1 = none in this frames window). */
  private motionSetAt = 0;
  private motionStartMs = -1;
  /** performance.now() of the last WebGL context loss, 0 when not lost — used
   *  to report how long the view was actually dead. */
  private contextLostAt = 0;
  private loadedMeshes: AbstractMesh[] = [];
  /** Walls, stairs, collisions, opacity — and the ceilings, which it owns:
   *  classified by `apply`, shown only by `setView`, probed, reported and
   *  cleared there. See structureSet.ts. */
  private readonly structure = new StructureSet({
    requestRender: () => this.requestRender(),
    worldExtents: () => this.worldExtends(this.loadedMeshes),
    eyeHeight: () => this.config.eyeHeight,
  });
  private calibratedPoints: TeleportPoint[] | null = null;
  /** Bumped by every calibration, so a cosmetic tail still yielding between
   *  frames can tell that a newer fit has superseded the geometry it holds. */
  private calibGeneration = 0;

  /**
   * The stair rooms' surface-hugging glow, carried across loads.
   *
   * The LAST of the raycast-bound passes to get this treatment, and the one
   * with the most rays behind it: a 0.25m grid over a stair room, measured at
   * 904ms for two rooms on an M1 and ~1800-2000ms on an iPhone. Chunking
   * (2.355.0) stopped it blocking, but the work is still done in full on every
   * load for geometry that cannot have changed.
   *
   * Keyed by the polygon itself (quantised, hashed) plus the storey, NOT by the
   * room's name: the name is not what the answer depends on, and a room that is
   * renamed should keep its glow while a room whose shape is edited must lose
   * it. A `null` entry is cached too — "this room is flat, use the patch" is an
   * answer, and re-deriving it costs nine probes.
   */
  private conformCache = new Map<string, ConformData | null>();
  private conformStore = new ModelKeyedStore<ConformData | null>(
    "vk.conform1.", /^vk\.conform\d*\./,
  );
  // The room the user last navigated to while in overview. Cleared on entering
  // overview; set by navigateTo. When they then switch to first-person we drop
  // them INTO that room (not back at the staircase) — otherwise a fresh/default
  // overview → first-person lands at the staircase.
  private lastNavigatedRoom: TeleportPoint | null = null;
  private viewMode: "first-person" | "overview" = "first-person";
  /** Names of the real (polygon-backed) rooms from the last calibration —
   *  used to exclude them when deriving RoomHighlight's point-only "rooms"
   *  from config.teleportPoints (a real room polygon always wins). */
  private lastRoomPolyNames = new Set<string>();
  /** THE VILLA PLAN (storeys.ts): the world-space room outlines with their
   *  floors and storeys, built ONCE per calibration and handed, as this same
   *  object, to the camera and the visuals (room highlight, badges, pools).
   *  The spawn asks it for the ground rooms and the stairwells. */
  private plan = new Storeys<WorldRoom>([]);

  /** Kept so handlePageShow can ask "is this canvas still on screen?" — the
   *  test that distinguishes a real React unmount from an iOS
   *  background/restore of the same document. */
  private readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement, opts: SceneManagerOptions) {
    this.canvas = canvas;
    this.config = opts.config;

    // iOS Safari / the HA companion app's WKWebView enforces a hard, low ceiling
    // on total WebGL memory (framebuffers + render targets + geometry). A
    // DPR-3 iPhone rendered at 2× supersampling with 4× MSAA + every
    // post-process target used to overrun that ceiling and crash-loop — but
    // the dominant term was always the DECODED MODEL, and the pipeline's
    // v2.9.0 micro-UV collapse halved it (~321MB → ~170MB measured on the
    // real villa). With that headroom back, iPhone no longer needs the old
    // maximum-aggression tier (no MSAA + rendering BELOW CSS resolution),
    // whose single-sample minification of high-frequency tile textures also
    // showed as rainbow speckle noise around lit floors — reported
    // side-by-side vs a clean Android render of the same GLB. All devices
    // now render at the same up-to-2×-CSS supersample with MSAA; what
    // remains iOS-specific is the "default" power preference (WKWebView can
    // refuse/drop a high-performance context) and deviceRenderConfig()'s
    // SSAO/IBL strip — cheap insurance, and the crash-loop guard still
    // catches a device that genuinely can't take it. On modern iPadOS the
    // UA says "MacIntel" (desktop-class browsing) — the maxTouchPoints
    // check is what actually catches those.
    const isIOS = detectIOS();
    this.isIOS = isIOS;
    // `antialias` is a CONTEXT ATTRIBUTE — it can only be chosen here.
    //
    // ⚠️ ANTI-ALIASING IS THE POSITIONAL ARGUMENT, NOT THE OPTIONS FIELD.
    // Engine's signature is (canvas, antialias?, options?, adaptToDeviceRatio?)
    // and ThinEngine's constructor does `if (antialias != null)
    // options.antialias = antialias` — the positional one overwrites the
    // object. A release shipped a user setting into the options field with a
    // hardcoded `true` still in the slot that beats it, so the setting changed
    // nothing and the unchanged frame times read convincingly as "MSAA is not
    // the cost". Only reporting the DRIVER's own SAMPLES caught it. Both are
    // passed the same value now so the two can never disagree again.
    //
    // ⚠️ EXCEPT ON A SHARP DESKTOP SCREEN (owner, 2026-12-07: "proceed to all recommended optimisations"): there
    // its cost was memory, not speed, 147 MB of screen image at 2879x1483. One rule decides: screenSmoothing
    // (resolutionGovernor.ts).
    //
    // Everywhere else it stays ON, and that is a MEASURED decision rather than a
    // cautious one. Same iPad, same CSS resolution, MSAA the only variable, from the
    // frame-cost probe:
    //
    //                        4x MSAA    no MSAA
    //   baseline               27ms       26ms
    //   empty scene, no GUI    18ms       19ms
    //   quarter pixels          6ms        6ms
    //
    // Free, on the slowest device this app runs on — indistinguishable from
    // noise, and worse on one row. So there is nothing to buy by turning it
    // off and smoother edges to lose. Resolution is the entire frame cost (see
    // calibrateResolution); anti-aliasing is not part of it.
    //
    // Do not re-open this without re-reading aaSamples in the probe record:
    // the first attempt at this measurement tested nothing at all, because the
    // positional argument above was overriding the request, and the unchanged
    // numbers looked exactly like a real null result.
    const ANTIALIAS = screenSmoothing({ dpr: window.devicePixelRatio, finePointer: detectPointerClass() === "fine", ios: isIOS });
    this.engine = new Engine(canvas, ANTIALIAS, {
      preserveDrawingBuffer: false,
      stencil: true,
      antialias: ANTIALIAS,
      powerPreference: isIOS ? "default" : "high-performance",
    });
    // ⚠️ THE PICTURES DO NOT KEEP THE MODEL FILE (owner, 2026-12-07, memory review fix 3: "proceed to all recommended
    // optimisations"). Babylon keeps each picture's source bytes to rebuild it after a lost graphics context, and every
    // picture of the villa is a view into the one GLB file: 159 of them held the whole 21 MB file for the life of the
    // page. VESTA never rebuilds after a loss (it reopens, below), so nothing needs them. (Each picture's own copy, on
    // the Texture, is let go once the villa is up: sceneMemory.releaseDrawOnlyData.)
    // ⚠️ SET AFTER THE ENGINE IS MADE, NOT AS THE OPTION: given at creation it also drops Babylon's handling of the
    // loss itself (no restore is asked of the browser, onContextRestoredObservable never fires), and the reopen
    // below would never happen. Read only when a picture is loaded, which is later.
    this.engine.doNotHandleContextLost = true;
    // Up-to-2× supersampling everywhere (1× on a DPR-1 desktop; a DPR≥2
    // phone/tablet renders at 2× CSS — ~native on DPR 2, ⅔ native on DPR 3).
    // Where that is too much for the device AND drawing softer is clearly faster on it, the fair test says so shortly
    // after the reveal (startTrial) and the valve backs it off, with nothing for anyone to configure.
    this.engine.setHardwareScalingLevel(startingScale(window.devicePixelRatio));
    this.governor = new ResolutionGovernor({
      get: () => this.engine.getHardwareScalingLevel(),
      // Badge geometry is authored in CSS px and converted through this exact
      // value (EntityVisuals.cssToGui): every change must reach the layer, or
      // badges — and their collision boxes — keep a size for a resolution the
      // engine has stopped rendering at.
      set: (level, loud) => {
        this.engine.setHardwareScalingLevel(level);
        this.visuals.notifyRenderScaleChanged(loud);
        if (loud) this.requestRender();
      },
      dpr: () => window.devicePixelRatio,
      view: () => this.viewMode,
      moving: (on) => {
        document.documentElement.toggleAttribute("data-camera-moving", on);
        // The clock of `startMs` in the frames record: from here to the end of the move's first drawn frame.
        this.motionSetAt = on ? performance.now() : 0;
      },
    });

    // Every ray and collision reads the shapes' typed corners, never a kept Vector3 per corner (owner, 2026-12-07).
    installTypedRayPositions();
    this.scene = new Scene(this.engine);
    this.pickTimer = new PickTimer(this.scene);
    // Two clock reads and a counter reset per frame, against frames measured at
    // 35ms — the cost is not observable, and without it engine._drawCalls is
    // never reset per frame (nothing else calls fetchNewFrame on it), so the
    // count would accumulate for the life of the session and mean nothing.
    this.instrumentation = new SceneInstrumentation(this.scene);
    this.instrumentation.captureActiveMeshesEvaluationTime = true;
    // The one writer of exposure, IBL strength and the background — the sun
    // and the render pass only report their inputs to it (sceneLook.ts).
    this.look = new SceneLook(this.scene);
    this.scene.collisionsEnabled = true;
    this.scene.gravity = new Vector3(0, -0.6, 0);

    // Always-on interior fill. This is independent of the time-of-day sun, so
    // walls keep their true colour (white reads white, not grey) even at night
    // or with the sun low. A light groundColor lifts undersides off pure black.
    const hemi = new HemisphericLight("hemi", new Vector3(0, 1, 0), this.scene);
    hemi.intensity = 0.95; // overwritten by renderFx.apply() below (config.render.hemiIntensity)
    hemi.diffuse = new Color3(1, 1, 1);
    // Warm-neutral ground bounce (was slightly blue 0.55,0.55,0.6). The blue cast
    // tinted undersides cyan once the night sun went warm, so keep the fill neutral
    // so white reads white at night.
    hemi.groundColor = new Color3(0.55, 0.54, 0.52);
    hemi.specular = new Color3(0.1, 0.1, 0.1);
    this.hemi = hemi;

    // Procedural sky shown through the windows; driven by the same sun below.
    this.sky = new SkyDome(this.scene);
    this.sun = new SunController(this.scene, this.hemi, opts.config, this.sky, this.frames, this.look);
    // Moon + stars. Entirely optional to the rest of the scene, and computed
    // from date/lat/lng — an install without HA's opt-in Moon integration gets
    // exactly the same night sky, which is the requirement.
    this.nightSky = new NightSky(this.scene);
    // Sun and moon follow the hour, the horizon drop and the view, so every
    // change re-places both — through ONE owner (SkyDome, from the one moment
    // SunController hands it), because two would race for ordering and leave
    // the moon behind the sun.
    this.sky.setMoon(this.nightSky);

    this.visuals = new EntityVisuals(this.scene, opts.config, this.frames, this.walker);

    // A tap/long-press asks the GUI tiers FIRST (group card, badge, room chip —
    // resolveHit, which owns that order for all four gestures), falling through
    // to PickHandler's 3D raycast only when none of them answered. Badges
    // resolve through this same gesture pipeline that already reliably handles
    // 3D meshes, rather than Babylon GUI's own per-control pointer observables —
    // see EntityVisuals.pickBadgeAt()'s docstring for why that was dropped.
    const handleTap = (x: number, y: number) => {
      tapDebug(`TAP client(${x.toFixed(0)},${y.toFixed(0)})`);
      const hit = resolveHit(this.hitPickers(true), x, y);
      // A folded chip's `+N` pill opens it over its neighbours; the open
      // chip's "−" pill folds it (owner, 2026-11-14).
      if (hit.kind === "room" && hit.toggle) {
        this.visuals.setOpenChip(hit.raised ? null : hit.key);
        return;
      }
      // While a chip is open, a tap anywhere off it only folds it: what it was
      // drawn over is the next tap's.
      if (this.visuals.openChip() && !(hit.kind === "room" && hit.raised)) {
        this.visuals.setOpenChip(null);
        return;
      }
      // A device — a card's cell or a badge — opens as that device.
      if (hit.kind === "device") { opts.onEntityPicked(hit.entityId, x, y); return; }
      // A group card at a point naming no device opens its device list: you
      // are already looking at the room, so "which of these did you mean" is
      // the only question left — the same list a room chip's long-press opens.
      if (hit.kind === "group" && opts.onClusterPicked) {
        opts.onClusterPicked(hit.room, hit.entityIds, []);
        return;
      }
      // A room chip's TAP navigates to the room — on a merged chip, to the
      // room of the line tapped: each line is that room's own chip, its own
      // name and count (2.496.801). Press-and-hold still asks about them all.
      if (hit.kind === "room" && opts.onClusterTapped) {
        if (hit.line) opts.onClusterTapped(hit.line.room, hit.line.entityIds, [hit.line.room]);
        else opts.onClusterTapped(hit.room, hit.entityIds, hit.roomNames);
        return;
      }
      this.pick.pickAtScreen(x, y);
    };
    const handleLongPress = (x: number, y: number) => {
      tapDebug(`LONGPRESS client(${x.toFixed(0)},${y.toFixed(0)})`);
      const hit = resolveHit(this.hitPickers(true), x, y);
      // Off the open chip, a press-and-hold folds it too, then does its job.
      if (this.visuals.openChip() && !(hit.kind === "room" && hit.raised)) this.visuals.setOpenChip(null);
      // A device means on a cell what it means on a lone badge — press-and-
      // hold opens its details. A cell IS that device's badge while the card
      // draws, and two identical icons (two lights, say) are exactly when
      // telling them apart matters most. It used to open the group list here.
      if (hit.kind === "device") { opts.onEntityLongPressed(hit.entityId, x, y); return; }
      // A group card or a room chip names no device, so both open the list.
      if (hit.kind === "group" && opts.onClusterPicked) {
        opts.onClusterPicked(hit.room, hit.entityIds, []);
        return;
      }
      if (hit.kind === "room" && opts.onClusterPicked) {
        opts.onClusterPicked(hit.room, hit.entityIds, hit.roomNames);
        return;
      }
      this.pick.pickAtScreen(x, y, true);
    };

    /**
     * Double-tap / double-click on EMPTY map → zoom in one level, gliding.
     *
     * "Empty" is the whole of the condition. This fires on the second press's
     * DOWN, by which time the first tap has already released and done its own
     * job — so a double tap on a light has already toggled it once, and zooming
     * as well would make a mis-tap move the camera. "Empty" is the same answer
     * `handleTap` resolves through — no GUI tier and no 3D device — asked as a
     * question instead of as an action.
     *
     * Overview only. The first-person camera has had double-tap-to-walk since
     * long before this, and it means something else there; the shared piece is
     * the RECOGNISER (TapRecognizer.isDoublePress), not the action.
     */
    const handleDoubleTap = (x: number, y: number) => {
      if (this.viewMode !== "overview") return;
      if (resolveHit(this.hitPickers(false), x, y).kind !== "none") return;
      if (this.pick.entityAtScreen(x, y)) return;
      tapDebug(`DOUBLETAP zoom at (${x.toFixed(0)},${y.toFixed(0)})`);
      // Pull toward the ground point under the finger, when there is one — the
      // villa is not a plane, so a tap on the sky simply zooms where it looks.
      this.overview.zoomStep(ZOOM_STEP_FACTOR, this.groundPointAt(x, y) ?? undefined);
    };

    this.camera = new CameraController(this.scene, canvas, opts.config, this.walker, {
      onRoomChange: opts.onRoomChange,
      // MOTION — every first-person pose change routes here. ⚠️ The OVERVIEW
      // controller's does NOT: its onActivity (below) only asks for a repaint,
      // and its drags and wheel reach motion through the scene's pointer
      // observable instead — so a PROGRAMMATIC overview move (fit, fly-to, the
      // double-tap zoom glide) renders sharp rather than at motion resolution.
      // That asymmetry is long-standing and unmeasured; this line used to claim
      // both controllers came here, which is how it went unnoticed.
      onActivity: () => this.frames.motion(),
      // Tap-to-pick is detected in the camera (sole owner of the pointer
      // pipeline) and dispatched to the picker — reliable on touch & mouse.
      onTap: handleTap,
      onLongPress: handleLongPress,
    });

    // FloorManager watches the camera for staircase transitions. Floor
    // switches toggle mesh visibility, so the on-demand renderer must wake up.
    this.floors = new FloorManager(this.scene, (floor) => {
      opts.onFloorChange(floor);
      this.visuals.setActiveFloor(floor);
      // A storey switch swaps the slab under a walker who may not have moved a
      // millimetre, and the floor follower now declines to re-probe a spot it
      // has already answered — so tell it the answer is stale.
      this.camera.invalidateFloorProbe();
      this.requestRender();
    });
    this.floors.setCamera(this.camera);

    this.pick = new PickHandler(
      this.scene, opts.onEntityPicked,
      // Which object a tap opens is the glow's own rule (ClickableGlow.tapTarget), asked of EntityVisuals, which
      // holds the live config and device_class it reads: every object that glows answers a tap.
      this.visuals,
      opts.onEntityLongPressed,
      // The hand cursor: over ANY tier a tap would answer, not just a badge —
      // it asked pickBadgeAt alone, so a group card or a room chip (both
      // tappable) showed the plain arrow. The fifth copy of the order.
      (x, y) => resolveHit(this.hitPickers(false), x, y).kind !== "none",
    );

    // Bird's-eye overview camera (a second control mode). Created up front but
    // dormant: its input is attached and it becomes the active camera only when
    // setViewMode("overview") is called. Tap-to-pick routes through the same
    // picker as first-person.
    this.overview = new OverviewController(this.scene, canvas, {
      onActivity: () => {
        // Keep badges their configured size at the fit and zoomed IN, but shrink
        // them once zoomed OUT past the fit so a far zoom-out can't pile every
        // badge into one fixed-size blob over a tiny villa. Only the THRESHOLD
        // is pushed: the scale itself is derived from the zoom rung inside the
        // layout pass, because a scale computed from the raw radius here landed
        // on a lattice offset from the rung's and made one rung mean two
        // layouts (2.417.0 — see OverviewController.getFitRadius).
        if (this.viewMode === "overview") {
          this.visuals.setIconZoomFit(this.overview.getFitRadius());
        }
        this.requestRender();
      },
      onTap: handleTap,
      onLongPress: handleLongPress,
      onDoubleTap: handleDoubleTap,
      onAnimating: (ms) => this.requestAnimationRender(ms),
    });
    this.overview.setNaturalScrolling(opts.config.naturalScrolling);
    // Badge size holds at the configured "Icon size" (config.entityIconScale) for
    // all standard framings; only a zoom-OUT past the whole-villa fit scales it
    // down (getIconZoomCap). (We used to grow/shrink
    // badges on every overview pan/zoom; the user expects the configured size to
    // hold at any zoom, so the zoom-driven rescale was removed.)

    // The `walk:` diagnostic reports BOTH raycasts that run while the camera
    // moves, not just the badge one — the floor follower is the other, and no
    // capture has ever measured it. Wired here, where both objects exist, so
    // neither subsystem has to know the other.
    this.visuals.setWalkFloorCost(() => this.camera.floorProbeCost);
    // The floor an area lies on is sampled on its storey's meshes, shown or
    // not (floorProbe.areaFloorY): the rooms' floors and the light pools'.
    this.visuals.floorProbe.setStoreyMeshes((storey) => this.floors.getFloorMeshes(storey));
    // The ceiling's state while WALKING — see EntityVisuals.setCeilingState for
    // why every previous ceiling report was taken in the one view that hides
    // them. `active` is read from the meshes the last frame actually submitted,
    // which is the only one of the three that Babylon owns rather than us.
    // The ceiling's state while WALKING — see StructureSet.ceilingState.
    this.visuals.setCeilingState(() =>
      this.structure.ceilingState(this.camera.camera.position, this.scene.getActiveMeshes().data));

    // Render-quality stack (tone mapping, SSAO, shadows, IBL, light balance).
    // Created after both cameras exist so SSAO can attach to all of them; the
    // initial apply() pushes config.render onto the freshly-built scene.
    this.renderFx = new RenderEnhancements(this.scene, this.look);
    this.renderFx.apply(this.deviceRenderConfig(opts.config.render));
    // The sun pass sets the fill light it owns; exposure and IBL strength are
    // resolved by the look from both passes' inputs, in whatever order they run.
    this.sun.applyRealSun();

    // Pointer activity that moves the view (drag, wheel, tap) wakes the
    // on-demand render loop so the view stays smooth. A hover does not
    // (frameScheduler.movesTheView). The second (and last) motion entry point —
    // a finger on the glass is motion whether or not the camera has decided to
    // move yet.
    this.scene.onPointerObservable.add((info) => {
      if (movesTheView(info.type === PointerEventTypes.POINTERMOVE, (info.event as PointerEvent).buttons ?? 0)) {
        this.frames.motion();
      }
    });

    // Land on the bird's-eye OVERVIEW camera from the very first rendered frame.
    // Before the model finishes loading the active camera used to be the
    // first-person walker, so on iPhone/iPad the loading screen flashed a view
    // INTO a wall/door (the walker's default pose) behind the "Loading the
    // villa…" overlay. Rendering the overview backdrop instead keeps the wait
    // neutral. viewMode intentionally stays "first-person" here so the
    // Dashboard's on-ready setViewMode("overview") still runs the real
    // auto-fit (fitTo needs the loaded mesh extents, unavailable this early);
    // this only swaps which camera renders + the backdrop while we wait.
    this.camera.detachInput();          // avoid a two-controller pointer-capture race
    this.overview.enable();
    this.scene.activeCamera = this.overview.camera;
    // ⚠️ STARTUP IS OVERVIEW, AND SAYS SO. This block switches to the overview
    // camera while the model loads, but used to leave `viewMode` at its
    // declared "first-person" default and disable the dome "while we wait".
    // setViewMode early-returns when the mode it is handed already matches, so
    // any path reaching overview without a mode CHANGE left the sky switched
    // off for the rest of the session: no gradient, no sun, no moon, no stars,
    // just overviewBackdropColor behind the villa. Reported three times, and
    // 2.391.0 only fixed the horizon drop — it set the tilt of a dome that was
    // never turned on.
    //
    // Recording the mode here is what makes the later setViewMode("overview")
    // a correct no-op instead of the only thing holding the sky up. The dome
    // costs nothing to render during load (it is infiniteDistance, one draw
    // call) and a sky behind a loading villa beats a flat slab of colour.
    this.viewMode = "overview";
    this.sky.setEnabled(true);
    // The horizon drop is stated HERE as well as in setViewMode, because
    // this block puts the app in overview VISUALLY while leaving `viewMode` at
    // its "first-person" default — and setViewMode early-returns when the mode
    // it is handed already matches. Any path that reaches overview without a
    // mode CHANGE therefore skipped the drop entirely, leaving the dome at a
    // first-person horizon under a camera that looks down: no gradient, no sun,
    // no moon, no stars, just the loading backdrop below. Same early-return
    // that bit 2.383.0's aim flag; stating startup state explicitly is the fix
    // that works for both.
    this.sky.setHorizonDrop(OVERVIEW_HORIZON_DROP);   // the sun AND the moon
    // The dome is on now and is infiniteDistance, so it covers the frame and
    // this only shows where the dome does not — which is nowhere. Kept rather
    // than nulled because it is still the right answer for the instants before
    // the first sky update lands, and it is theme-aware (see the method).
    this.sun.setBackgroundOverride(this.overviewBackdropColor());

    this.startRenderLoop();
    window.addEventListener("resize", this.handleResize);
    // Belt-and-suspenders alongside the window "resize" listener above: some
    // embedding contexts (reported: the HA Companion App's iOS Ingress
    // WebView) can resize the CANVAS'S OWN box — e.g. settling into its
    // final on-screen bounds after first paint — without ever firing a
    // window-level "resize" event, leaving Babylon's internal render buffer
    // sized for a stale aspect ratio while the CSS box has already moved on.
    // Since the buffer and the box then disagree, the rendered frame gets
    // squished/stretched to fit — reported as "the villa image is all
    // stretched" on iPhone, alongside black bars where the WebView's real
    // bounds turned out shorter than expected. ResizeObserver watches the
    // canvas ELEMENT directly, independent of whether window ever fires
    // anything, so it catches this class of resize too.
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(canvas);
    }
    // The one place the resolved theme is published (see handleThemeChange).
    // Guarded on the value actually differing: ConfigContext re-applies the
    // attribute on a timer for an "auto" kiosk, and rebuilding every badge
    // every five minutes for a no-op write would be a real cost on a wall
    // tablet this app is otherwise careful to let idle.
    // the status colours in the theme already in force (colour code rule 7), before the first object is painted
    syncStatusTheme();
    if (typeof MutationObserver !== "undefined") {
      let lastTheme = document.documentElement.getAttribute("data-theme");
      this.themeObserver = new MutationObserver(() => {
        const next = document.documentElement.getAttribute("data-theme");
        if (next === lastTheme) return;
        lastTheme = next;
        this.handleThemeChange();
      });
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }

    // Long-running-kiosk robustness. A wall tablet / WebView can LOSE the WebGL
    // context (GPU reset, memory pressure, the app being backgrounded). Babylon
    // restores it, but our render loop is ON-DEMAND, so after a restore nothing
    // asks it to repaint — the last frame stays frozen on screen and every touch
    // looks ignored (you can see the villa but can't move or navigate, in either
    // camera mode). Force a render window on restore — and whenever the page is
    // shown again — so the view always thaws and input visibly responds.
    this.engine.onContextLostObservable.add(() => {
      console.warn("[SceneManager] WebGL context lost — view frozen until restored");
      this.contextLostAt = performance.now();
    });
    this.engine.onContextRestoredObservable.add(() => {
      console.warn("[SceneManager] WebGL context restored — forcing repaint");
      // The page let go of the shapes' draw-only data (sceneMemory.releaseDrawOnlyData) and of the pictures' source
      // bytes (doNotHandleContextLost, above): Babylon cannot rebuild them, the villa would come back unshaded and
      // without pictures. Open VESTA UI again instead, when no window is open.
      if (this.engine.doNotHandleContextLost
        || (this.scene.metadata as { drawOnlyReleased?: boolean } | null)?.drawOnlyReleased) {
        reportTelemetry("context-restored", { phase: "reopen" });
        reopen();
        return;
      }
      // How long the view was actually dead, and how long the rebuild itself
      // blocked. Restoring a context re-uploads every texture and buffer in
      // the scene on the MAIN thread, which is the leading candidate for the
      // "came back to the kiosk and it froze / the browser offered to kill the
      // page" reports — but that was inferred from a bare occurrence count,
      // never measured. These two numbers are what makes the next report
      // arguable from evidence instead of from plausibility.
      const lostAt = this.contextLostAt;
      const restoreStart = performance.now();
      reportTelemetry("context-restored", {
        deadMs: lostAt ? Math.round(restoreStart - lostAt) : undefined,
        meshes: this.scene.meshes.length,
        textures: this.scene.textures.length,
      });
      this.contextLostAt = 0;
      this.requestRender(2000);
      // Measured after the frame the repaint actually happens on, so it
      // includes Babylon's re-upload rather than just the observable call.
      this.scene.onAfterRenderObservable.addOnce(() => {
        reportTelemetry("context-restored", {
          phase: "repainted",
          blockedMs: Math.round(performance.now() - restoreStart),
        });
      });
    });
    document.addEventListener("visibilitychange", this.handleVisibility);
    // Safety net for the case React cleanup CANNOT cover: when Home Assistant
    // re-navigates the Ingress iframe (sidebar away-and-back), the old
    // document is discarded WITHOUT React unmounting — so dispose() never
    // runs, and this scene's WebGL context (tens of MB of decoded textures +
    // geometry on the GPU) lingers until GC. Chrome caps live WebGL contexts
    // (~16) and thrashes as they pile up, which is what ballooned model
    // texture-upload ("import") time on repeat opens. `pagehide` fires exactly
    // when a document is being discarded/frozen — dispose here so the GPU
    // context is released immediately instead of waiting for GC.
    window.addEventListener("pagehide", this.handlePageHide);
    // Recovery net for the disposal above — see handlePageShow.
    window.addEventListener("pageshow", this.handlePageShow);
  }

  private handlePageHide = () => {
    // Deliberately does NOT dispose, on any platform.
    //
    // It used to tear the engine down whenever `persisted` was false, with an
    // iOS exemption added after that produced a dead canvas there. The
    // exemption was right and the rule around it was wrong: Android Chrome
    // fires pagehide with persisted=FALSE when a PWA is merely backgrounded
    // too, and then restores the SAME document on return. Disposing meant the
    // villa had to be rebuilt every time the user switched apps — reported as
    // the map reloading on every return, which is exactly what iOS had been
    // exempted from.
    //
    // Nothing is leaked by leaving it alone. A genuine navigation or tab close
    // unmounts React, which calls dispose() through the normal path, and the
    // browser reclaims the context regardless; GPU pressure while backgrounded
    // is handled by the context-lost/restored observers above, which is the
    // mechanism actually designed for it.
    //
    // The argument is kept in the signature for the listener's type, but the
    // `persisted` flag is not consulted: it cannot be trusted to mean "will be
    // restored" on either mobile platform.
  };

  /**
   * If we come back to a document we already tore down, get it working again.
   *
   * Belt-and-braces for the disposal above: `persisted` is not reliable across
   * browsers (that's the iOS bug in handlePageHide), so rather than trust it a
   * second time, this asks the only question that actually matters — "is this
   * scene dead while its canvas is still on screen?" — and forces a reload if
   * so. A reload costs a few seconds; the alternative is the permanently blank,
   * unresponsive canvas that made the app unusable on iPhone. Guarded so it can
   * only ever fire once per document, so a reload can never loop.
   */
  private handlePageShow = () => {
    if (!this.disposed || this.reloadedAfterDispose) return;
    if (!this.canvas.isConnected) return; // genuinely unmounted — React owns it
    this.reloadedAfterDispose = true;
    console.warn("[SceneManager] page restored onto a disposed scene — reloading");
    // Fire BEFORE the reload (sendBeacon survives teardown). If this ever
    // shows up in telemetry it means handlePageHide tore down a document that
    // then came back — i.e. the iOS bug recurring on some other platform.
    reportTelemetry("recovered", { reason: "pageshow-on-disposed-scene" });
    reopen();
  };

  private startRenderLoop() {
    this.engine.runRenderLoop(() => {
      // A hidden document has nothing to show, and requestAnimationFrame is
      // only *usually* throttled while hidden — a backgrounded PWA window is
      // not a guarantee. Cheap, unconditional insurance that a kiosk left on a
      // side monitor for weeks never pays for frames nobody can see.
      if (document.hidden) return;
      // A villa picture is being taken (picturesStage): the canvas keeps the last frame drawn, never the floor or the
      // look the picture is taken in.
      if (this.framesHeld) return;
      const now = performance.now();

      // Whether to draw, at which resolution, and whether to time it is ONE
      // rule — FrameScheduler.tick, which carries its history (2.322.0 and
      // 2.329.0 among it). This loop only carries the decision out.
      // ...unless the fair test is drawing (resolutionTrial): the picture is its own, at the sharpness it is timing
      if (this.trial?.step(now, this.frames.stillFor(now))) { this.scene.render(); return; }
      const d = this.frames.tick(now, this.governor);
      if (d.flush) this.flushFrameSamples();
      if (!d.render) return;
      if (!d.sample) { this.motionSetAt = 0; this.scene.render(); return; }
      this.governor.sample(now);
      if (this.governor.full) this.flushFrameSamples();
      // Timed, because the split between "the frame cost is inside this call"
      // and "the frame cost is somewhere else entirely" is the open question.
      const t0 = performance.now();
      this.scene.render();
      const t1 = performance.now();
      this.governor.sampleRender(t1 - t0);
      if (this.motionSetAt > 0) { this.motionStartMs = t1 - this.motionSetAt; this.motionSetAt = 0; }
    });
  }

  /**
   * A burst of interactive frames ended: the governor runs the resolution
   * valve on it (resolutionGovernor.ts — why only interactive frames are
   * sampled, and what renderMs / drawCalls / evalMs answered), and the first
   * few bursts of a session are reported as a `frames` telemetry record.
   */
  private flushFrameSamples(): void {
    // The picks of the window that ends here, read before anything returns: this runs on every idle tick too, so a
    // pick made by the press that starts a burst is counted in that burst.
    const picks = this.pickTimer.picks, pickMs = this.pickTimer.worstMs;
    this.pickTimer.reset();
    // The same for the browser's long tasks, the walking floor probes and the start of the move: read, then zeroed.
    const longMs = longTaskWindow.ms, longMax = longTaskWindow.max;
    longTaskWindow.ms = 0; longTaskWindow.max = 0;
    const busyOf = takeBusy();
    const probeWindow = this.camera.floorProbeWindow;
    const probes = probeWindow.probes, probeMs = probeWindow.worstMs;
    probeWindow.probes = 0; probeWindow.worstMs = 0;
    const startMs = this.motionStartMs;
    this.motionStartMs = -1;
    // ⚠️ BEFORE THE FLUSH: its valve may change it, and by now the still picture is sharp again, so `rw` and `hw` below are
    // the still picture's: every move read "drawn at full resolution" (owner, 2026-12-28, Safari: 1549x813 while moving)
    const moveScale = this.governor.motionScale;
    const burst = this.governor.flush();
    if (this.governor.trialWanted) this.startTrial();
    if (!burst) return;
    const s = burst.gaps, r = burst.renders;
    const at = (q: number) => s[Math.min(s.length - 1, Math.floor(s.length * q))];
    if (s.length < FRAME_SAMPLE_MIN || this.frameReportsSent >= FRAME_REPORT_MAX) return;
    this.frameReportsSent += 1;

    const ms = (x: number) => Math.round(x * 10) / 10;
    const render = this.deviceRenderConfig(this.config.render);
    reportTelemetry("frames", {
      n: s.length,
      p50: ms(at(0.5)),
      p95: ms(at(0.95)),
      worst: ms(s[s.length - 1]),
      // The headline number, so a dump can be read without doing the division.
      fps: Math.round(1000 / at(0.5)),
      // How much of p50 is spent INSIDE scene.render(). Near p50 means the
      // frame is our own synchronous work (or the driver blocking us on a
      // backed-up GPU); far below p50 means the time is somewhere else
      // entirely — rAF scheduling, compositing, another main-thread task.
      renderMs: r.length > 0 ? ms(r[Math.floor(r.length * 0.5)]) : undefined,
      // Where the one long frame of a window went (owner, 2026-12-23: walking felt laggy at a reported 60 fps):
      // inside the longest scene.render(), inside a ray pick made between two frames (the longest one, and how
      // many were made), or in neither, which leaves the browser's own work (the glass blur, compositing).
      worstRenderMs: r.length > 0 ? ms(r[r.length - 1]) : undefined,
      pickMs: ms(pickMs),
      picks,
      // Which of the window's long frames it is, and what ran in it (owner, 2026-12-24: a stutter while walking, one
      // gap of 107-124 ms a window with no pick). `worstAt` is the place of the longest gap among the kept ones (0 =
      // the first of the move) and `gaps50` how many ran over 50 ms; `longMs` / `longMax` are the browser's own long
      // tasks in the window (absent where it reports none); `probeMs` is the longest walking floor probe, which
      // runs inside scene.render() on a ray of its own that `picks` does not count, and `probes` how many;
      // `startMs` is the main thread's time from marking the page as moving to the end of the move's first frame
      // (absent when the window did not start a move).
      worstAt: burst.worstAt,
      gaps50: burst.gaps50,
      longMs: longTaskWindow.supported ? ms(longMs) : undefined,
      longMax: longTaskWindow.supported ? ms(longMax) : undefined,
      probeMs: ms(probeMs),
      probes,
      startMs: startMs >= 0 ? ms(startMs) : undefined,
      // What was busy in the window, so the reading names its stall's cause (owner, 2026-12-24; utils/busyMark):
      // `busyName` / `busyMs`, the longest piece of the page's own marked work (the villa model, the cards, the Inbox,
      // the ticket record); `laf*`, the browser's longest long animation frame and its top script (who started it, the
      // function, the file), or `longBy` where it reports long tasks only; each absent when nothing spoke. Then how
      // many records the page holds (utils/heldCounts): `tickets`, `messages` (the Inbox's), `announcements`.
      ...busyOf,
      ...heldCounts(),
      // Two costs measured before anything is changed (owner, 2026-12-28): the corners kept for the walls met while
      // walking, in thousands (`collideK`), and the villa's reports drawn since the page opened (`pushes`, `pushQuiet`:
      // those with no device of the map in them, over `pushMin` minutes on screen).
      collideK: Math.round(collisionCopies(this.scene.meshes) / 1000),
      ...pushCounts(),
      // Submissions for the last rendered frame. 108 lights against
      // MAX_SIMULTANEOUS_LIGHTS means a mesh lit by more than 8 costs several
      // passes, so this can be many times the active mesh count — and if it
      // is, that is the cost, not the pixels.
      drawCalls: this.instrumentation?.drawCallsCounter.current,
      // Frustum culling and render-list building, which walks ALL meshes (874)
      // rather than the active ones (as few as 48). Fixed per-frame CPU cost
      // that does not scale with what is on screen is exactly its signature.
      evalMs: this.instrumentation
        ? ms(this.instrumentation.activeMeshesEvaluationTimeCounter.current)
        : undefined,
      mode: this.viewMode,
      activeMeshes: this.scene.getActiveMeshes().length,
      activeKTris: Math.round(this.scene.getActiveIndices() / 3000),
      meshes: this.scene.meshes.length,
      materials: this.scene.materials.length,
      rw: this.engine.getRenderWidth(),
      rh: this.engine.getRenderHeight(),
      hw: Math.round(this.engine.getHardwareScalingLevel() * 100) / 100,
      // ...and what the move itself was drawn at: its width in dots; `easedMs`, the frame time that made this device draw
      // moves softer, when it did: a fair test's, or a slow move's where no test could answer.
      moveRw: Math.round((this.engine.getRenderingCanvas()?.clientWidth ?? 0) / moveScale),
      easedMs: this.governor.lastEase ? ms(this.governor.lastEase.p50) : undefined,
      // softened by an earlier visit's test (sharpnessMemory), this one's not made yet
      recalled: this.governor.recalled || undefined,
      // The OTHER per-pixel cost besides fill. Every material runs up to
      // MAX_SIMULTANEOUS_LIGHTS (8) lights per fragment, and which lights are
      // in range is a function of where the camera stands — so this varies
      // exactly the way the measured frame time does, and mesh count does not.
      lights: this.scene.lights.length,
      litOn: this.scene.lights.reduce((n, l) => n + (l.isEnabled() ? 1 : 0), 0),
      // Same string the load record carries, so a frames record read on its
      // own still says which renderer produced it — the whole point here is
      // comparing Safari's "Apple GPU" against Chrome's ANGLE/Metal path.
      gpu: String(this.engine.getGlInfo()?.renderer ?? "").slice(0, 96),
      ibl: render.ibl,
      ssao: this.renderFx.ssaoOn(render),
    });
  }

  /** The fair test, while it waits or runs (resolutionTrial). */
  private trial: ResolutionTrial | null = null;

  /** Armed once the opening burst is over, and after a slow move no test has judged: does drawing softer make this device
   *  faster, in the view shown? */
  private startTrial(): void {
    if (this.disposed || this.trial || startingScale(window.devicePixelRatio) >= HW_SCALE_FLOOR) return;   // already as soft as it gets
    this.trial = new ResolutionTrial({
      now: performance.now(), soft: HW_SCALE_FLOOR,
      begin: () => this.governor.trialBegins(),
      set: (level) => { this.engine.setHardwareScalingLevel(level); this.visuals.notifyRenderScaleChanged(false); },
      restore: () => { this.governor.trialEnds(); this.requestRender(); },
      view: () => this.viewMode,
      done: (r, view) => {
        this.trial = null;
        const verdict = this.governor.settle(r, view);
        if (r) keepSharpness(window.devicePixelRatio, view, r, this.governor.softened(view));
        const ms = (x: number) => Math.round(x * 10) / 10;
        reportTelemetry("sharpness", {
          steady: r !== null, sharpMs: r ? ms(r.sharpMs) : undefined, softMs: r ? ms(r.softMs) : undefined, verdict,
          mode: view,
          moveRw: Math.round((this.engine.getRenderingCanvas()?.clientWidth ?? 0) / this.governor.motionScale),
          gpu: String(this.engine.getGlInfo()?.renderer ?? "").slice(0, 96),
        });
        this.requestRender();
      },
    });
  }

  /**
   * Measure this device once, just after the villa becomes visible, and let the
   * resolution valve act on the result.
   *
   * ── Why this exists, and why it is not a setting ────────────────────────
   * Render resolution is the entire frame cost on WebKit and free on ANGLE.
   * Measured on four devices with an empty scene and one draw call: the iPad
   * pays 67ms at 3.4 megapixels and 19ms at a quarter of that, Mac Safari 21ms
   * and 10ms — while Mac Chrome and Android Chrome pay the same whatever the
   * resolution. Dropping the iPad to CSS resolution took a frame from 77ms to
   * 27ms, 13fps to 37fps.
   *
   * That is a big enough difference to be worth acting on and far too
   * device-specific to hardcode. A blanket "WebKit renders at CSS resolution"
   * rule would be wrong for the iPhone, which measured 10-14ms and does not
   * need the help — it would just make its picture softer for nothing.
   *
   * The fair test decides this per device and view (startTrial, armed as this ends; settle), and the governor's valve from
   * measured frame time after it. The valve's only problem was never getting to run: it feeds on frame
   * samples, and those only exist during a burst of continuous interaction. A
   * wall-mounted kiosk that nobody touches never produces one, which is why no
   * field dump has ever contained a `frames` record from the iPad and why that
   * iPad sat at 13fps indefinitely.
   *
   * So: produce one burst deliberately. Pinning continuous rendering for a
   * couple of seconds is all it takes — the governor samples, the unpin ends
   * the burst, flushFrameSamples runs the valve. No new mechanism, no user
   * decision, and a device that is comfortably fast is left alone because the
   * valve's own threshold says so.
   *
   * AFTER the reveal, deliberately: the villa is already on screen, so this
   * costs a couple of seconds of rendering nobody is waiting on.
   *
   * ⚠️ IT NO LONGER DRAWS THE MOVES SOFTER BY ITSELF (owner, 2026-12-28): this one reading is taken while the page may
   * still be loading. It is what a sharper phone is judged from (raiseResolution); the fair test after it decides the rest.
   *
   * ── IT WAITS FOR SAMPLES, NOT FOR A CLOCK ────────────────────────────────
   * The first version pinned for a flat two seconds and did nothing at all.
   * The reason is in the load record next to it: `paintMs` is 8.6 SECONDS on
   * the iPad — the frames immediately after the reveal are compiling shaders
   * for 855 materials, and their gaps run to whole seconds. The governor drops
   * anything over its resume gap (400 ms) as a resume rather than a slow frame, and
   * rightly so. So a two-second window opened and closed entirely inside the
   * compile storm, collected almost nothing it was allowed to keep, never
   * reached VALVE_SAMPLE_MIN, and the valve never ran.
   *
   * Waiting on the sample count instead makes the compile storm irrelevant:
   * frames that get dropped simply do not count toward the total, so this ends
   * when the valve actually has what it needs. The timeout is a backstop for a
   * device that never produces steady frames at all, not the mechanism.
   */
  calibrateResolution(maxWaitMs = 20_000): void {
    if (this.disposed) return;
    this.governor.recall(keptSharpness(window.devicePixelRatio));
    const unpin = this.pinContinuous();
    const started = performance.now();
    const finish = () => {
      unpin();
      // Flush EXPLICITLY rather than waiting for the render loop to notice the
      // burst ended. With `renderOnDemand` off the loop never takes the branch
      // that flushes, so the samples would sit in the array until they hit
      // FRAME_SAMPLE_MAX — a minute away on a slow device, and never at all if
      // the villa is torn down first.
      this.flushFrameSamples();
      this.requestRender();
      this.startTrial();
    };
    const check = () => {
      if (this.disposed) { unpin(); return; }
      if (this.governor.hasEnoughSamples) { finish(); return; }
      if (performance.now() - started > maxWaitMs) { finish(); return; }
      setTimeout(check, 250);
    };
    setTimeout(check, 250);
  }

  /** Keep rendering for a short window (covers input latency + transitions). */
  requestRender(durationMs = 350): void {
    this.frames.repaint(durationMs);
  }

  /**
   * Re-arm the loop for a continuous ANIMATION rather than for interaction.
   *
   * A spinning fan and a pulsing alert re-arm the render loop on every frame
   * they run (they run FROM a rendered frame, so they cannot re-arm any other
   * way), which is why a villa with one fan left on renders continuously for
   * as long as it is on — the single most common state a kiosk is in. 2.113.0
   * already stopped that from recomputing the badge layout every frame; this
   * caps what remains, the frames themselves.
   *
   * Kept separate from requestRender() precisely so the cap can never reach a
   * frame the user is waiting on.
   *
   * ⚠️ Anything animating across these frames MUST measure its own elapsed
   * time (`performance.now()` between steps) and must NOT use
   * `engine.getDeltaTime()`. Babylon sets that in `beginFrame()`, which its
   * render loop calls on every requestAnimationFrame tick *before* the loop
   * body decides whether to render — so it reports tick-to-tick, not
   * render-to-render. 2.124.0 shipped this cap while every animation still
   * trusted it, and each was told 16.7ms had passed when 33ms really had:
   * fans ran at half speed while idle and snapped back to full speed during
   * interaction, reported as the blades surging. See EntityVisuals'
   * registerBeforeRender and RoomHighlight.animate.
   */
  requestAnimationRender(durationMs = 350): void {
    this.frames.animate(durationMs);
  }

  /** Pin continuous rendering (e.g. while a camera stream panel is open). */
  pinContinuous(): () => void {
    return this.frames.pin();
  }

  private handleResize = () => {
    this.engine.resize();
    this.requestRender();
  };

  // A backgrounded kiosk/tab can suspend the rAF loop and drop the GL context;
  // on return, resize (the viewport may have changed) and force a repaint so the
  // frozen frame refreshes instead of sitting there ignoring touches until some
  // other event happens to wake the on-demand loop.
  private handleVisibility = () => {
    if (document.visibilityState === "visible") {
      this.engine.resize();
      this.requestRender(1500);
    }
  };

  /**
   * Bird's-eye backdrop colour, matched to the active UI theme so the void
   * around the floor plan never clashes with the surrounding chrome ("light
   * theme selected but the canvas stays pitch black" report).
   *
   * Read from the RESOLVED theme on <html>, not from `config.theme`. Those are
   * different questions: config.theme can be "auto", and ConfigContext resolves
   * that (utils/themeTime) into light or dark; the attribute is the one answer.
   */
  private overviewBackdropColor(): Color4 {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    return isLight
      ? new Color4(0.90, 0.93, 0.97, 1) // matches --bg-base light
      : new Color4(0.055, 0.062, 0.078, 1); // matches --bg-base dark
  }

  /**
   * The theme actually changed on screen. ONE signal for both ways that can
   * happen — Settings and the OS light/dark switch — because both end at the same place:
   * ConfigContext writing `data-theme` on <html>. Watching the attribute
   * therefore catches every path by construction, where watching
   * `config.theme` catches only the first (it never changes for the other two,
   * which is exactly why they were broken).
   *
   * Badges have to be REBUILT, not just re-tinted: a classic badge's fill,
   * ring and glyph are baked into a PNG (badgeIcons), and while that cache is
   * keyed by theme — so a fresh bake is correct — nothing was asking for one.
   * Each badge kept its old-theme image until its entity's state happened to
   * change, which is why a camera (state changes constantly) re-themed itself
   * and a fan sitting at "off" did not: reported as light-theme badges
   * scattered across a dark-theme map.
   */
  private handleThemeChange = () => {
    // Nothing to do for the backdrop any more: overview shows the real sky
    // (see setViewMode), which is driven by the SUN rather than by the UI
    // theme. Re-pinning the themed colour here would silently undo that the
    // first time an auto kiosk crossed into night.
    // The status colours of the 3D objects, room glows, beams and room numbers: the new theme's shades (colour code
    // rule 7, owner 2026-11-22), then every badge and mesh replayed in them.
    syncStatusTheme();
    this.visuals.repaintBadges();
  };

  /**
   * The world point the villa's own geometry shows at these client coords, or
   * null if the ray leaves the model entirely (the sky, the sea beyond the
   * plot). Markers are excluded — a badge floating between the camera and the
   * floor is not the place the user pointed at, it is the thing they pointed
   * THROUGH, and double-tap zoom only reaches this function once it has
   * established nothing interactive was hit anyway.
   */
  private groundPointAt(clientX: number, clientY: number): Vector3 | null {
    const canvas = this.scene.getEngine().getRenderingCanvas();
    const rect = canvas?.getBoundingClientRect();
    const pick = this.scene.pick(
      clientX - (rect?.left ?? 0), clientY - (rect?.top ?? 0),
      // No ceiling term here either — the seventh asker. `enabled: false`
      // preserves what this site actually tested.
      rayTargets({ enabled: false }),
    );
    return pick?.hit && pick.pickedPoint ? pick.pickedPoint : null;
  }

  /**
   * Swap between first-person walking and the bird's-eye overview camera. Only
   * one controller owns canvas pointer input at a time (no capture race), and
   * picking always follows scene.activeCamera so tapping entities works in both.
   */
  /**
   * Frame the overview camera on THIS model: pan bounds, zoom limits, landing
   * radius and the icon-zoom reference, all derived from the loaded extents.
   *
   * ⚠️ THIS USED TO RUN ONLY ON A VIEW-MODE CHANGE, AND THEREFORE NEVER RAN.
   * It was the body of setViewMode's `mode === "overview"` branch. But
   * setViewMode early-returns when the mode it is handed already matches, and
   * the constructor records `viewMode = "overview"` while the model loads — a
   * later fix, added so the sky dome stays lit during the wait (it had been
   * reported three times). The constructor comment twenty lines above that
   * assignment still says the opposite: "viewMode intentionally stays
   * first-person here so the Dashboard's on-ready setViewMode('overview')
   * still runs the real auto-fit". Two comments, opposite invariants, one
   * block apart. The assignment won, and took the framing with it.
   *
   * The only boot path — Dashboard's onReady setViewMode("overview") — has
   * therefore been a no-op for the framing ever since, so what actually frames
   * a freshly booted villa is OverviewController's own constructor defaults:
   * radius 30, pan bounds ±20 m, lowerRadiusLimit 3, upperRadiusLimit 200,
   * fitRadius 30. Those are per-site numbers. This villa's span happens to make
   * the fit radius land near 30, so the accident is invisible HERE and only
   * here; on any other villa the landing shot, the pan limits, the zoom stops
   * and the badge-shrink reference are all wrong — and the first hard rule is
   * that no villa dimension ships.
   *
   * So it hangs off the MODEL, which is what it is a function of, rather than
   * off a state transition that startup deliberately pre-empts. Idempotent and
   * cheap enough to call from both places that can change the answer.
   */
  private adoptModelExtents(): void {
    if (!this.loadedMeshes.length) return;
    const ext = this.worldExtends(this.loadedMeshes);
    this.overview.fitTo({ min: ext.min, max: ext.max });
    this.sky.setVilla(ext.min, ext.max);   // the sun and the moon stand round it
    // A saved per-device default (see saveOverviewDefault) overrides the
    // auto-fit angle/tilt/zoom/pan — fitTo() still ran first so the pan
    // bounds and icon-zoom reference are correct for THIS model.
    this.applySavedOverview();
    // The badge-shrink reference is a function of the fit radius, so it is
    // republished here rather than only where the overview is enabled.
    this.visuals.setIconZoomFit(
      this.viewMode === "overview" ? this.overview.getFitRadius() : 0);
  }

  setViewMode(mode: "first-person" | "overview"): void {
    if (mode === this.viewMode) return;
    this.viewMode = mode;
    // Both of these are pure view-mode questions and are answered here, once,
    // for both directions: the ceiling is a lid the overview must not have and
    // the walker must, and badge wall-occlusion only makes sense from inside
    // the villa (see EntityVisuals.setFirstPerson).
    this.structure.setView(this.viewMode);
    this.walker.walking = mode === "first-person";             // the walker's fact, written here once (walkerView.ts)
    this.visuals.setFirstPerson(mode === "first-person");
    if (mode === "overview") {
      this.camera.setMovement(0, 0); // stop any in-flight walk
      this.camera.detachInput();
      this.adoptModelExtents();
      this.overview.enable();
      this.scene.activeCamera = this.overview.camera;
      this.floors.setFirstPerson(false); // walker camera is parked; don't let its Y drive floors
      this.lastNavigatedRoom = null; // fresh overview: a later → first-person defaults to the staircase
      // The real sky, in overview too (2.223.0). This used to hide the dome and
      // pin a flat themed backdrop, on the reasoning that a bird's-eye plan
      // reads best on something calm and that daytime sky blue "crashes the
      // eyes". What that traded away only became obvious once the sky earned
      // its keep: at dawn and dusk the dome is a graded sunrise/sunset, and
      // cutting to flat black or flat grey at the exact moment the villa looks
      // its best is a worse trade than the glare it was avoiding.
      //
      // Free to do because the dome is `infiniteDistance` (SkyDome) — it is
      // re-centred on whichever camera is active every frame, so it wraps the
      // pulled-back overview camera with no resizing and no extra cost. Passing
      // null hands clearColor back to the day/night value, which now only shows
      // where the dome does not cover.
      //
      // If the glare complaint returns, this is the revert: re-disable the dome
      // and re-pin overviewBackdropColor() here (the loading path still uses it,
      // deliberately — a neutral wait screen is a different question).
      this.sky.setEnabled(true);
      this.sun.setBackgroundOverride(null);
      // Overview looks DOWN at the villa, so the horizon — which sits at the
      // camera's own eye level — leaves the frame as soon as the tilt steepens,
      // and everything below it clamps to one flat slab of colour. Dropping the
      // horizon keeps the graded band and the sun in shot at the tilt people
      // actually use, instead of only at the near-horizontal one that had to be
      // dialled in deliberately. See SkyDome.setHorizonDrop for why this is the
      // only lever that exists (moving or scaling the dome provably cannot).
      // The moon rides the same drop as the sun and the gradient — one number,
      // one call, so they cannot end up in skies tilted differently.
      this.sky.setHorizonDrop(OVERVIEW_HORIZON_DROP);
    } else {
      this.overview.disable();
      this.scene.activeCamera = this.camera.camera;
      this.camera.attachInput();
      // The eye is about to be placed somewhere the floor follower has never
      // stood; any anchor it holds is from a previous visit to this camera.
      this.camera.invalidateFloorProbe();
      this.floors.setFirstPerson(true); // walking now — feet elevation drives the storey
      // Where to drop the walker: INTO the room the user picked in overview if
      // there is one (so "select a room, switch to first-person" lands there),
      // else the default ground-floor spawn (walkerSpawn.pickSpawn). Either way switch to that floor FIRST
      // so grounding settles on the right storey, and face open space (not a wall).
      if (this.loadedMeshes.length) {
        const room = this.lastNavigatedRoom;
        const spawn = this.toldSpawn(room, (log) => (room ? this.roomSpawn(room, log) : this.firstPersonSpawn(log)));
        this.floors.switchToFloor(spawn.floor);
        this.camera.teleport(spawn, true);
      }
      // Restore the real sky for the immersive walk-through view.
      this.sky.setEnabled(true);
      this.sun.setBackgroundOverride(null);
      // No horizon drop when walking: standing in the villa, the horizon
      // belongs at eye level, which is what 0 means. Applying the overview's
      // drop here would put the sea's edge below the terrace floor.
      this.sky.setHorizonDrop(0);   // the sun AND the moon
      this.visuals.setIconZoomFit(0); // 0 = no zoom shrink: fixed size when walking
    }
    this.requestRender(600);
  }

  /**
   * The entity under this screen point, or null — for the hover tooltip.
   *
   * The SAME resolveHit a tap goes through, because the promise this method
   * makes is that what a pointer names and what a tap opens can never be two
   * different devices (2.293.0: hovering a card used to name nothing). Only a
   * DEVICE is named: a group card with no cell and a room chip already print
   * what they stand for, so there is no label a tooltip could add.
   */
  hoverBadgeAt(clientX: number, clientY: number): string | null {
    const hit = resolveHit(this.hitPickers(false), clientX, clientY);
    return hit.kind === "device" ? hit.entityId : null;
  }

  /** EntityVisuals as the adapter at resolveHit's seam. `verbose` logs the
   *  badge lookup — for a genuine tap or long-press only; hover runs on every
   *  pointermove (see pickBadgeAt). */
  private hitPickers(verbose: boolean): HitPickers {
    return {
      entityGroupAt: (x, y) => this.visuals.pickEntityGroupAt(x, y),
      badgeAt: (x, y) => this.visuals.pickBadgeAt(x, y, verbose),
      clusterAt: (x, y) => this.visuals.pickClusterAt(x, y),
      liftedAt: (x, y) => this.visuals.pickLiftedAt(x, y),
    };
  }

  getViewMode(): "first-person" | "overview" {
    return this.viewMode;
  }

  /** The eye height — the config's, or the one default (walkerSpawn.ts). */
  private eyeHeight(): number { return eyeHeightOf(this.config.eyeHeight); }

  /** The villa as the walker spawn needs it (walkerSpawn.ts): floor probes,
   *  structure rays up, the plan's stairwells and ground rooms, and the
   *  openest direction to face.
   *
   *  NOT precomputed at load (2.112.0 removed `ensureFirstPersonSpawn`, 16+
   *  `pickWithRay` probes — 700-790 ms, up to 5.9 s — on every load whether or
   *  not first person was ever used). Built on each switch. */
  private spawnWorld(): SpawnWorld {
    // `visible: false` on purpose — `applyStructure` hides structure per view,
    // and a wall you cannot see still stops you standing there.
    const structure = rayTargets({ visible: false, structural: true });
    const shown = rayTargets();
    const furniture = (m: AbstractMesh) => shown(m) && (m.metadata as { isStructure?: boolean } | null)?.isStructure !== true;
    const measured = new Map<number, { y: number; key: number | null }>();
    return {
      eyeHeight: this.eyeHeight(),
      floorAt: (x, z, floor) => this.estimateFloorY(x, z, floor),
      castUp: (x, y, z, len) => {
        const hit = this.scene.pickWithRay(new Ray(new Vector3(x, y, z), new Vector3(0, 1, 0), len), structure);
        return hit?.hit && hit.pickedPoint ? { y: hit.pickedPoint.y, mesh: hit.pickedMesh?.name ?? "?" } : null;
      },
      stairwellAt: (x, z) => this.plan.stairwellAt(x, z),
      groundRooms: () => this.plan.groundRooms(),
      openestFacing: (x, y, z) => this.bestFacing(x, z, y),
      // anything in the room that is not the building (furniture, a floor lamp): where nobody is put down
      assetUp: (x, y, z, len) => {
        // the first piece found is enough (fastCheck): only whether one is there matters, and its name for the log
        const hit = this.scene.pickWithRay(new Ray(new Vector3(x, y, z), new Vector3(0, 1, 0), len), furniture, true);
        return hit?.hit && hit.pickedPoint ? { y: hit.pickedPoint.y, mesh: hit.pickedMesh?.name ?? "?" } : null;
      },
      // the plan's room of that storey holding the spot (the smallest, never a stairwell): where it is and its floor
      // ⚠️ THE STOREY MEASURED, NOT ITS NUMBER: a plan that numbers no storey groups its rooms by height (Storeys), so a
      // point's `floor` is not a key there; the floor under the ASKED spot (one cached probe) says which storey it is,
      // and a plan floor far from it (a storey with nothing measured reads 0) is not trusted
      planRoom: (x, z, floor) => {
        let m = measured.get(floor);
        if (!m) { const y = this.estimateFloorY(x, z, floor); m = { y, key: this.plan.storeyStandingOn(y) }; measured.set(floor, m); }
        if (m.key === null) return null;
        let best: { floorY: number } | null = null, size = Infinity;
        for (const r of this.plan.roomsOn(m.key)) {
          if (isStairwell(r.name) || !pointInPolygon(x, z, r.pts)) continue;
          const xs = r.pts.map((p) => p.x), zs = r.pts.map((p) => p.z);
          const a = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...zs) - Math.min(...zs));
          if (a < size) { size = a; best = r; }
        }
        return best && Math.abs(best.floorY - m.y) <= 0.7 ? best : null;
      },
      // one ray onto anything over a body's spot: the building (its furniture is fused into it) and every piece
      bodyUp: (x, y, z, len) => {
        const hit = this.scene.pickWithRay(new Ray(new Vector3(x, y, z), new Vector3(0, 1, 0), len),
          (m) => structure(m) || furniture(m), true);
        return hit?.hit && hit.pickedPoint ? { y: hit.pickedPoint.y, mesh: hit.pickedMesh?.name ?? "?" } : null;
      },
      castDownStair: (x, fromY, z, len) => {
        const hit = this.scene.pickWithRay(new Ray(new Vector3(x, fromY, z), new Vector3(0, -1, 0), len),
          (mm) => mm.metadata?.isStair === true);
        return hit?.hit && hit.pickedPoint ? hit.pickedPoint.y : null;
      },
    };
  }

  /** The default first-person landing — walkerSpawn.pickSpawn. */
  private firstPersonSpawn(log: (line: string) => void = (l) => tapDebug(l)): TeleportPoint {
    const w = this.spawnWorld();
    return pickSpawn(w, this.calibratedPoints, () => this.staircaseSpawn(w), log);
  }

  /** Into the room picked in overview — walkerSpawn.roomSpawn. */
  private roomSpawn(room: TeleportPoint, log: (line: string) => void = (l) => tapDebug(l)): TeleportPoint {
    return roomSpawn(this.spawnWorld(), room, log);
  }

  /** A landing `make` found, for the spot `asked` (null: the default landing), told in the device telemetry
   *  (`spawn`: the room, how far it was moved and why, the floor, the time) as well as on the debug channel. */
  private toldSpawn(asked: TeleportPoint | null, make: (log: (line: string) => void) => TeleportPoint): TeleportPoint {
    const lines: string[] = [];
    const t0 = performance.now();
    // ⚠️ ONE LINE PER LANDING ON THE DEBUG CHANNEL (owner, 2026-12-24: "make sure the new logs ... is not cluttering
    // it"): the search's steps go to the report only; a candidate refused keeps its own line, as before
    const spawn = make((l) => { lines.push(l); if (/REJECTED|NO standable/.test(l)) tapDebug(l); });
    const ms = Math.round(performance.now() - t0);
    const from = asked?.position;
    const movedM = from ? Math.round(Math.hypot(spawn.position.x - from.x, spawn.position.z - from.z) * 10) / 10 : 0;
    const why = lines.find((l) => /not clear/.test(l))?.replace(/^spawn: /, "").replace(/^\([^)]*\) /, "");
    reportTelemetry("spawn", { room: spawn.name, asked: !!asked, movedM, ...(why ? { why } : {}),
      floorY: Math.round((spawn.position.y - this.eyeHeight()) * 100) / 100, ms });
    tapDebug(`spawn: ${spawn.name} ${movedM > 0 ? `moved ${movedM} m${why ? ` (${why})` : ""}` : asked ? "where asked" : "default"}`
      + ` · floor ${Math.round((spawn.position.y - this.eyeHeight()) * 100) / 100} m · ${ms} ms`);
    return spawn;
  }

  /** A horizontal look-target facing the MOST OPEN direction from (x,z): probe
   *  rays all around at eye height and aim down the one with the most clearance,
   *  so a spawn never stares straight into the nearest wall or a piece of
   *  furniture. Falls back to +Z if nothing blocks anywhere. */
  private bestFacing(x: number, z: number, y: number): { x: number; y: number; z: number } {
    const DIRS = 16;
    const REACH = 8;
    const blocks = rayTargets({ collidable: true });
    let bestAng = 0;
    let bestDist = -1;
    for (let i = 0; i < DIRS; i++) {
      const a = (i / DIRS) * Math.PI * 2;
      const dir = new Vector3(Math.cos(a), 0, Math.sin(a));
      const hit = this.scene.pickWithRay(new Ray(new Vector3(x, y, z), dir, REACH), blocks);
      const dist = hit?.hit ? hit.distance : REACH;
      if (dist > bestDist) { bestDist = dist; bestAng = a; }
    }
    return { x: x + Math.cos(bestAng) * 3, y, z: z + Math.sin(bestAng) * 3 };
  }

  /**
   * Where the villa's stairs are, for walkerSpawn.stairSpawn — the plan's
   * stairwell, a stair-named mesh, or real stair geometry. Measuring only;
   * the candidate itself is decided there (2.496.261).
   */
  private staircaseSpawn(w: SpawnWorld): TeleportPoint | null {
    const named = this.calibratedPoints?.find((p) => isStairwell(p.name));
    const mesh = this.loadedMeshes.find((m) => isStairwell(m.name));
    let meshAt: { x: number; z: number } | null = null;
    if (mesh) {
      mesh.computeWorldMatrix(true);
      const c = mesh.getBoundingInfo().boundingBox.centerWorld;
      meshAt = { x: c.x, z: c.z };
    }
    const stairs = this.loadedMeshes.filter((m) => m.metadata?.isStair === true && m.getTotalVertices() > 0);
    let geometry: { min: Vector3; max: Vector3 } | null = null;
    if (stairs.length) {
      let min = new Vector3(Infinity, Infinity, Infinity);
      let max = new Vector3(-Infinity, -Infinity, -Infinity);
      for (const m of stairs) {
        m.computeWorldMatrix(true);
        const bb = m.getBoundingInfo().boundingBox;
        min = Vector3.Minimize(min, bb.minimumWorld);
        max = Vector3.Maximize(max, bb.maximumWorld);
      }
      geometry = { min, max };
    }
    return stairSpawn(w, {
      namedRoom: named ? { x: named.position.x, z: named.position.z } : null,
      namedMesh: meshAt,
      geometry,
    });
  }

  /** This device's saved default overview framing, applied; false when none
   *  is saved. (Written out at load and at "go home" until 2.496.263.) */
  private applySavedOverview(): boolean {
    const saved = loadOverviewView();
    if (!saved) return false;
    this.overview.applyPose({
      alpha: saved.alpha, beta: saved.beta, radius: saved.radius,
      target: { x: saved.targetX, y: saved.targetY, z: saved.targetZ },
    });
    return true;
  }

  /** Flip to the other view mode; returns the mode now active. */
  toggleViewMode(): "first-person" | "overview" {
    const next = this.viewMode === "overview" ? "first-person" : "overview";
    this.setViewMode(next);
    return next;
  }

  /** True if THIS device/browser has a saved default overview framing
   *  (see saveOverviewDefault) — drives the "Fix default view" button's
   *  pressed state so it reads as a toggle. */
  hasOverviewDefault(): boolean {
    return loadOverviewView() !== null;
  }

  /**
   * Persist the overview camera's CURRENT angle/tilt/zoom/pan as this
   * device's default framing, applied every time the app lands in overview
   * mode from now on (fresh load, model reload, or manually switching back).
   * Per-device (localStorage — see utils/viewPrefs.ts), never synced or
   * exported: a wall tablet and a phone need different framing for the same
   * villa, which is exactly why the plain auto-fit isn't always right. Only
   * meaningful while already in overview mode.
   */
  saveOverviewDefault(): void {
    if (this.viewMode !== "overview") return;
    const pose = this.overview.getPose();
    saveOverviewView({
      alpha: pose.alpha, beta: pose.beta, radius: pose.radius,
      targetX: pose.target.x, targetY: pose.target.y, targetZ: pose.target.z,
    });
  }

  /**
   * Jump to this device's saved default overview framing right now — the
   * anchor button's tap gesture (not just the automatic apply-on-landing in
   * setViewMode). Returns false (no-op) when nothing has been saved yet or
   * we're not currently in overview, so the caller can show the right hint.
   */
  applyOverviewDefault(): boolean {
    if (this.viewMode !== "overview") return false;
    return this.applySavedOverview();
  }

  /**
   * Navigate to a teleport point: first-person → animated camera teleport;
   * overview → EXACTLY what tapping the room's badge does, via focusRooms.
   *
   * The two used to share only half the work. Both framed the shot through
   * the room shot (roomShot.ts), so the camera agreed — but only the badge tap
   * called `setFocusedRooms`, and that is the half that exempts the room's
   * badges from grouping. Same camera, different picture: the menu arrived to
   * chips and summary cards where the badge tap arrived to individual devices.
   * Reported as the two showing different views of the same room, which they
   * were, because "show me this room" was written twice and only one copy was
   * finished.
   */
  navigateTo(point: TeleportPoint): void {
    // Remember the target so a later overview → first-person switch lands here.
    this.lastNavigatedRoom = point;
    if (this.viewMode === "overview") this.focusRooms([point.name], point.position);
    // walking: into the room as the overview switch lands there (walkerSpawn.roomSpawn: its floor, clear of furniture)
    else {
      const spawn = this.toldSpawn(point, (log) => this.roomSpawn(point, log));
      this.floors.switchToFloor(spawn.floor);   // its storey shown first, as the overview switch does (setViewMode)
      this.camera.teleport(spawn);
    }
  }

  /**
   * Show a room: frame it, and guarantee every one of its badges is drawn
   * individually. The whole of "tap a room, see its devices".
   *
   * ── Why this cannot fail ─────────────────────────────────────────────────
   * Four earlier versions treated the guarantee as something the camera had to
   * earn — find a zoom at which the room's badges happen not to collide — and
   * every one of them could come back "I still see the chip", because for a
   * room with two devices at ONE 3D point no such zoom exists. Reported four
   * times.
   *
   * So the two halves are now separate, and only one of them can fail:
   *   * the EXEMPTION (EntityVisuals.setFocusedRoom) makes that room's badges
   *     take no part in grouping at all. This is unconditional — it needs no
   *     geometry, no camera and no solve — so the room's badges are individual
   *     the moment this returns, whatever else happens;
   *   * the FRAMING picks the tightest shot that fits them all, separating
   *     them too where a distance exists. If the room cannot be located, or we
   *     are in first-person where there is no orbit radius, the framing is
   *     simply skipped — and the exemption still stands.
   *
   * Deliberately returns nothing. There is no outcome for a caller to branch
   * on any more: it never falls back to a modal, and it never leaves the room
   * summarised. Callers that used to choose between those paths were the
   * reason one gesture had three results.
   */
  focusRooms(roomNames: readonly string[], fallback?: { x: number; z: number }): void {
    if (roomNames.length === 0) return;
    // First, and unconditionally: the part that is a guarantee.
    this.visuals.setFocusedRooms(roomNames);
    if (this.viewMode !== "overview") return;
    // The shot is roomShot's (2.496.261): union, zenithal tilt, wall fit,
    // badge rung AND the camera's own limits — the pose the camera takes.
    // This only measures the rooms and lends it the badge solver.
    const cam = this.overview.camera;
    const { vHalf, hHalf } = cameraFrame(this.scene, cam);
    const view = { alpha: cam.alpha, vFov: 2 * vHalf, hFov: 2 * hHalf };
    const framed = roomShot({
      rooms: roomNames.map((name) => {
        const real = this.camera.getRoomBounds(name);
        return { bounds: real ?? this.visuals.getRoomEntityBounds(name), real: !!real };
      }),
      view,
      limits: this.overview.getRadiusLimits(),
      pan: this.overview.getPanBounds(),
      solve: (shot) => this.visuals.solveRoomZoomRadius(roomNames[0], {
        vpH: this.engine.getRenderHeight(), vpW: this.engine.getRenderWidth(), vFov: view.vFov, ...shot,
      }),
    });
    // ── THE SAME NUMBERS, ON THE DEBUG LINE (2.426.0) ─────────────────────
    // Every field above already existed and every one of them went ONLY to
    // telemetry, so four screenshots of a bad room shot arrived with no way to
    // tell whether the wall fit itself was too tight or something had tightened
    // it — the one question that decides where the fix goes. A `?debug` capture
    // is the instrument the owner actually has to hand; this is the same row,
    // in it. `radius` equal to `wallFit` means the framing IS the fit, so the
    // fraction is the dial; smaller means something is still pulling in.
    if (framed) {
      // `radius` is the one the camera TAKES (roomShot clamps); `asked` is
      // before the camera's limits — they differ exactly when a limit bound.
      tapDebug(
        `focus [${roomNames.join("+")}] rooms=${roomNames.length}`
        + ` radius=${framed.pose.radius.toFixed(2)} asked=${framed.requested.toFixed(2)} wallFit=${framed.wallFit.toFixed(2)}`
        + ` tightenedBy=${(framed.wallFit > 0
          ? framed.requested / framed.wallFit : 1).toFixed(3)}x`
        + ` solved=${framed.solved} declutters=${framed.declutters}`
        + ` real=${framed.real} halfW=${framed.halfW.toFixed(2)}`
        + ` halfH=${framed.halfH.toFixed(2)}`
        + ` minRadius=${this.overview.getRadiusLimits().lo.toFixed(2)}`,
        "seat",
      );
    }
    // `declutters` is now advisory, not a veto: it says whether the shot also
    // separates the badges or merely frames them. Either way they are drawn.
    if (framed) this.overview.applyPose(framed.pose);
    // A room with neither a polygon nor a registered entity cannot be measured,
    // so there is nothing to frame — a caller that knows where it is anyway (the
    // teleport menu carries a position) can still be taken there.
    else if (fallback) this.overview.panTo(fallback.x, fallback.z);
  }


  private worldExtends(meshes: AbstractMesh[]) {
    meshes.forEach((m) => m.computeWorldMatrix(true));
    const set = new Set(meshes);
    return this.scene.getWorldExtends((m) => set.has(m));
  }

  /** On iOS, strip the extra render targets (SSAO and the IBL env, the
   *  heaviest WebGL-memory consumers and the ones WKWebView is least able to
   *  afford) before applying a render config. Tone mapping + exposure stay.
   *  A no-op elsewhere. */
  private deviceRenderConfig(render: RenderConfig): RenderConfig {
    if (!this.isIOS) return render;
    return { ...render, ssao: false, ibl: false };
  }

  /**
   * Real floor-surface (walking-surface) Y for a given storey at (x, z), for
   * the first-person spawn's standability test: a POINT. A room's floor (its
   * glow, its teleport point) is an AREA's, floorProbe.areaFloorY's, since
   * 2026-11-20 (villaPlan).
   *
   * Cast a ray straight DOWN at the room's centre through only that storey's
   * structure meshes and take the LOWEST hit — the floor slab's top surface is
   * always the lowest solid thing a downward ray finds within its own storey's
   * mesh group; anything else in that group (a beam, a duct run, an overhang,
   * or — for a room sitting under a tight ceiling section — the underside of
   * the storey above, if it got tagged into this storey's group) sits ABOVE
   * it. An earlier version took the FIRST (nearest-to-1000, i.e. highest) hit
   * instead, reasoning that a room centroid sits in open floor and so never
   * hits the walls/ceiling ringing it — true for most rooms, but not
   * guaranteed: one room (a bathroom under structure) had its centroid line
   * up with an overhead beam, so the "first hit" put its glow at ceiling
   * height instead of the floor. Picking the lowest hit removes that
   * assumption entirely rather than patching around one more special case.
   * FloorManager hides every storey except the one being viewed, and picking
   * skips disabled meshes, so the target storey's meshes are momentarily
   * force-enabled for the probe and restored after. Falls back to 0 (ground)
   * when nothing is hit.
   */
  private estimateFloorY(x: number, z: number, floor: number): number {
    // Delegated to the one module that owns floor probing since 2.300.0 —
    // including the enable/restore dance FloorManager's hidden storeys force,
    // which is the part of this that is genuinely different from the fixture
    // probe and therefore the part worth keeping named (see floorProbe.ts).
    return this.visuals.floorProbe.storeyFloorY(this.floors.getFloorMeshes(floor), x, z, floor);
  }

  /**
   * For a STEPPED/sloped room (a staircase), sample the real floor surface on a
   * grid inside the polygon and return glow-mesh vertex data that HUGS the steps,
   * so RoomHighlight can drape the red glow over the treads instead of floating a
   * flat patch at the first-hit tread height. Returns null for flat rooms (caller
   * keeps the cheap flat patch) or when the grid would be too large.
   *
   * Picking skips setEnabled(false) meshes and FloorManager hides other storeys,
   * so this room's floor is force-shown for the probe then restored — the same
   * trick estimateFloorY uses, including taking the LOWEST hit per column
   * (not the first/highest) so a beam or overhead structure above a tread
   * can't be mistaken for the tread itself.
   */
  private async buildRoomConform(
    pts: Pt2[], floor: number,
    /** Called between grid ROWS so a stair room is many short tasks instead of
     *  one ~400ms block. Safe only because the enable/restore dance is gone —
     *  see the note by the probe below. */
    breathe: () => Promise<void>,
    stale: () => boolean,
  ): Promise<ConformData | null> {
    const meshes = this.floors.getFloorMeshes(floor);
    if (meshes.length === 0) return null;

    // Cached from a previous load of THIS model — see conformCache. `null` is
    // a real cached answer ("flat, use the patch"), so test presence, not
    // truthiness.
    const cacheKey = polygonKey(pts, floor);
    if (this.conformCache.has(cacheKey)) return this.conformCache.get(cacheKey) ?? null;

    const box = boundsXZ(pts);
    if (!box) return null;
    const { minX, maxX, minZ, maxZ } = box;
    const STEP = 0.25;
    const nx = Math.max(2, Math.ceil((maxX - minX) / STEP) + 1);
    const nz = Math.max(2, Math.ceil((maxZ - minZ) / STEP) + 1);
    if (nx * nz > 6000) return null; // safety cap → fall back to flat patch

    // NO enable/restore dance — see floorProbe.storeyFloorY. A custom pick
    // predicate REPLACES Babylon's enabled/visible/pickable filter (it is an
    // `else if` in InternalMultiPick), so force-showing the storey never
    // affected the result and only ever risked a frame drawing it.
    const xAt = (c: number) => Math.min(minX + c * STEP, maxX);
    const zAt = (r: number) => Math.min(minZ + r * STEP, maxZ);
    // A SET, for the reason spelled out in floorProbe.storeyFloorY: the
    // predicate runs once per mesh in the scene, so an array scan inside it is
    // quadratic — and here that is paid once per GRID CELL, hundreds of times
    // per stair room. Identical semantics; only the cost changes.
    const wanted = new Set(meshes);
    const probe = (x: number, z: number): number | null => {
      // A ceiling in `wanted` cannot corrupt this the way it corrupts a
      // first-hit probe: the loop below keeps the LOWEST hit per column, and a
      // ceiling is never below its own floor. Stated because /dry-audit had to
      // re-derive it, and the next reader should not have to.
      const hits = this.scene.multiPickWithRay(
        new Ray(new Vector3(x, 1000, z), Vector3.Down(), 2000), (m) => wanted.has(m));
      if (!hits?.length) return null;
      let lowestY: number | null = null;
      for (const h of hits) if (h.pickedPoint && (lowestY === null || h.pickedPoint.y < lowestY)) lowestY = h.pickedPoint.y;
      return lowestY;
    };

    // Cheap steppedness pre-check (~10 interior probes) so a big FLAT room never
    // pays for a full-grid raycast just to discover it isn't stepped.
    const quick: number[] = [];
    for (let i = 1; i <= 3; i++) for (let j = 1; j <= 3; j++) {
      const y = probe(minX + (maxX - minX) * i / 4, minZ + (maxZ - minZ) * j / 4);
      if (y !== null) quick.push(y);
    }
    if (quick.length < 3 || Math.max(...quick) - Math.min(...quick) < 0.35) {
      this.conformCache.set(cacheKey, null);
      return null;
    }

    // Stepped → sample the full grid at the real surface height, ONE ROW PER
    // TASK. A row is a few dozen rays, which keeps each task in the tens of
    // milliseconds instead of the ~400ms the whole grid took.
    const H = new Array<number | null>(nx * nz).fill(null);
    for (let r = 0; r < nz; r++) {
      if (r > 0) {
        await breathe();
        // A newer calibration (or a teardown) while we were yielding: this
        // geometry describes a fit that no longer applies.
        if (stale()) return null;
      }
      for (let c = 0; c < nx; c++) {
        const x = xAt(c), z = zAt(r);
        if (pointInPolygon(x, z, pts)) H[r * nx + c] = probe(x, z);
      }
    }

    const OFFSET = 0.03; // lift off the treads so the glow doesn't z-fight
    const positions: number[] = [];
    const vmap = new Map<number, number>();
    const vidx = (gi: number): number => {
      let v = vmap.get(gi);
      if (v === undefined) {
        v = positions.length / 3;
        positions.push(xAt(gi % nx), H[gi]! + OFFSET, zAt(Math.floor(gi / nx)));
        vmap.set(gi, v);
      }
      return v;
    };
    const indices: number[] = [];
    for (let r = 0; r < nz - 1; r++) for (let c = 0; c < nx - 1; c++) {
      const a = r * nx + c, b = a + 1, d = a + nx, e = d + 1;
      if (H[a] === null || H[b] === null || H[d] === null || H[e] === null) continue;
      const va = vidx(a), vb = vidx(b), vd = vidx(d), ve = vidx(e);
      // Two triangles, wound both ways so the glow reads from above and at a graze.
      indices.push(va, vb, ve, va, ve, vd, ve, vb, va, vd, ve, va);
    }
    // Rounded to a tenth of a millimetre before storing: this is a glow draped
    // over stair treads, and full double precision would triple the size of
    // something that has to fit in localStorage next to the probe cache.
    const built = indices.length
      ? { positions: positions.map((n) => Math.round(n * 10000) / 10000), indices }
      : null;
    this.conformCache.set(cacheKey, built);
    return built;
  }

  private entityCalibration(): Record<string, { x: number; y: number }> {
    return this.config.sh3dEntities?.length
      ? Object.fromEntries(this.config.sh3dEntities.map((e) => [e.entityId, { x: e.x, y: e.y }]))
      : ENTITY_CALIBRATION_CM;
  }

  /**
   * Normalise the model to real-world metres. Preferred: derive the exact scale
   * from the .sh3d reference — entity meshes sit at known plan positions (cm), so
   * the ratio of their model-space distances to their real cm distances gives the
   * true scale (independent of orientation). Falls back to an order-of-magnitude
   * height heuristic when there are no calibration meshes (a non-SweetHome GLB).
   */
  private normalizeScale(meshes: AbstractMesh[]): number {
    const calib = this.entityCalibration();
    const pts: Array<{ wx: number; wz: number; px: number; py: number }> = [];
    const seen = new Map<string, { x: number; z: number; n: number }>();
    for (const m of meshes) {
      const map = resolveMeshToMapping(
        m.name, this.config.entityMap, this.config.meshBindings, this.config.deniedTypes,
      );
      if (!map || !(map.entityId in calib)) continue;
      // Use bounding-box centre rather than getAbsolutePosition(): when the model
      // was created from an OBJ (e.g. via the Blender pipeline), Blender sets every
      // object's node transform to (0,0,0) and encodes world positions entirely in
      // vertex data.  getAbsolutePosition() returns (0,0,0) for all such meshes;
      // the bounding-box centerWorld correctly reflects the actual vertex positions.
      m.computeWorldMatrix(true);
      const c = m.getBoundingInfo().boundingBox.centerWorld;
      const acc = seen.get(map.entityId) ?? { x: 0, z: 0, n: 0 };
      acc.x += c.x; acc.z += c.z; acc.n += 1;
      seen.set(map.entityId, acc);
    }
    for (const [id, acc] of seen) {
      pts.push({ wx: acc.x / acc.n, wz: acc.z / acc.n, px: calib[id].x, py: calib[id].y });
    }

    let scale = 1;
    if (pts.length >= 2) {
      // Median of pairwise (worldDistance / planDistanceCm) * 100  ==  model units
      // per metre. Invert to scale the model to metres.
      const ratios: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const wd = Math.hypot(pts[i].wx - pts[j].wx, pts[i].wz - pts[j].wz);
          const pdCm = Math.hypot(pts[i].px - pts[j].px, pts[i].py - pts[j].py);
          if (pdCm > 50) ratios.push(wd / (pdCm / 100)); // units per metre
        }
      }
      ratios.sort((a, b) => a - b);
      const unitsPerMetre = ratios[Math.floor(ratios.length / 2)];
      if (unitsPerMetre > 0) scale = 1 / unitsPerMetre;
      devLog(`[Villa] scale from .sh3d reference: ${scale.toPrecision(4)} (from ${pts.length} entities)`);
    } else {
      // Heuristic fallback: target a single-storey height of ~2-6 m.
      const h = this.worldExtends(meshes).max.y - this.worldExtends(meshes).min.y;
      if (h > 0) {
        while (h * scale > 6) scale /= 10;
        while (h * scale < 2) scale *= 10;
      }
      devLog(`[Villa] scale from height heuristic: ${scale} (no calibration meshes)`);
    }

    if (scale !== 1 && Number.isFinite(scale)) {
      for (const m of meshes) if (!m.parent) m.scaling.scaleInPlace(scale);
      meshes.forEach((m) => m.computeWorldMatrix(true));
    }
    const after = this.worldExtends(meshes);
    devLog(`[Villa] model size ${(after.max.x - after.min.x).toFixed(1)} x ${(after.max.y - after.min.y).toFixed(1)} x ${(after.max.z - after.min.z).toFixed(1)} m`);
    return scale;
  }

  /**
   * Re-centre the model horizontally on the world origin and drop its floor to
   * Y=0, so the app's centred teleport coordinates line up with ANY GLB.
   */
  private recenterModel(meshes: AbstractMesh[]): void {
    const ext = this.worldExtends(meshes);
    const cx = (ext.min.x + ext.max.x) / 2;
    const cz = (ext.min.z + ext.max.z) / 2;
    const offset = new Vector3(-cx, -ext.min.y, -cz);
    for (const m of meshes) {
      if (!m.parent) m.position.addInPlace(offset); // move only the top-level root(s)
    }
    meshes.forEach((m) => m.computeWorldMatrix(true));
  }

  /** Give the browser one animation-frame's worth of room to process pending
   *  input (a tap, a click) before the next heavy synchronous step below.
   *  Doesn't make any INDIVIDUAL step non-blocking — glTF parse/GPU-upload
   *  (inside loadModelInto) and indexMeshes/applyStructure's own per-mesh
   *  loops are each still one uninterrupted synchronous stretch — it only
   *  shrinks the LONGEST unbroken stretch by breaking loadModel's top-level
   *  sequence into several. See loadModel's docstring for the full context;
   *  this is a deliberate, partial mitigation, not a fix. */
  private yieldFrame(): Promise<void> {
    // Races the animation frame against a timer, and that is not belt-and-
    // braces — it is the whole point. Browsers do NOT fire rAF in a hidden
    // tab, so an rAF-only yield does not "give the browser a frame", it STOPS
    // the load until someone looks at the tab again. A villa preloading in a
    // background tab would sit unfinished indefinitely; field telemetry caught
    // one at post = 51533ms against a normal ~1600ms, which is not slow work,
    // it is ~50s of nobody watching. When visible, rAF still wins the race and
    // the paint-before-the-next-step behaviour is unchanged; when hidden there
    // is no paint to wait for anyway, so the timer is the correct answer.
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      requestAnimationFrame(finish);
      setTimeout(finish, 32);
    });
  }

  /**
   * Load the GLB (from ArrayBuffer in IndexedDB or an uploaded File). Returns
   * a timing breakdown (see modelInfo.ts's LoadedModelInfo) so a slow load
   * can be attributed to Babylon's own import (parse/decode/GPU-upload,
   * inside loadModelInto) vs. this method's own post-processing below.
   *
   * Yields the main thread (see yieldFrame) between the major steps below —
   * a villa can genuinely be requested to preload BEFORE login (see
   * ProfileGate's modelPreloadable), and this whole sequence is otherwise one
   * continuous multi-second synchronous block that would freeze that screen's
   * clicks for its full duration. This does NOT make any single step
   * non-blocking (indexMeshes especially is still one long uninterrupted
   * call) — genuinely eliminating that needs moving Babylon into a Web
   * Worker, a separate, much larger undertaking. This only shortens the
   * longest unbroken freeze and gives input a few more chances to land.
   */
  async loadModel(data: ArrayBuffer, modelKey?: string): Promise<{
    importMs: number; postMs: number; phases?: Record<string, number>;
    /** String-valued diagnostics (material names) — see LoadResult.importNotes. */
    notes?: Record<string, string>;
  }> {
    // Lets indexMeshes reuse the previous load's floor probes when the model
    // is byte-identical — see EntityVisuals.setProbeCacheKey.
    this.visuals.setProbeCacheKey(modelKey ?? null);
    // Same premise, same key, for the stair rooms' surface-hugging glow.
    this.conformStore.setModel(modelKey ?? null);
    this.conformCache = this.conformStore.load();
    const result = await loadModelInto(this.scene, data, this.config.extraGlassHints ?? []);
    if (this.disposed) return { importMs: result.importMs, postMs: 0 }; // unmounted mid-load
    const tPostStart = performance.now();
    // Per-step timings for the post phase. "post" was measured at ~3.4s on a
    // desktop — bigger than Babylon's own import — so attributing it to a
    // specific step is the difference between fixing it and guessing at it.
    // Seeded with the glTF loader's own import milestones (see LoadResult's
    // importPhases) so ONE flat set of keys explains the whole parse — both
    // Babylon's half and ours — rather than splitting the story across two
    // places that have to be cross-referenced by hand.
    const phases: Record<string, number> = { ...result.importPhases };
    let tStep = tPostStart;
    let yieldMs = 0;
    const mark = (name: string) => {
      const now = performance.now();
      phases[name] = Math.round(now - tStep);
      tStep = now;
    };
    // Waiting is not working. Without this the time parked in a yield was
    // billed to whichever step came next, so a backgrounded tab read as
    // "indexMeshes took 50 seconds" and sent us hunting a phantom.
    const yieldAndDiscount = async () => {
      const t0 = performance.now();
      // MUST be this.yieldFrame(). Calling yieldAndDiscount() here recurses
      // forever and blows the stack before the villa can load — shipped as
      // v2.35.79, caught in the field as MODEL_LOAD_FAILED / "Maximum call
      // stack size exceeded" at the import-mesh phase, on a tab using only
      // 256MB of a 4.4GB heap. It was never memory pressure.
      await this.yieldFrame();
      const waited = performance.now() - t0;
      yieldMs += waited;
      tStep += waited;
    };
    this.loadedMeshes = result.meshes;

    // Baked-lighting GLB (blender_pipeline --bake): the structure carries its
    // Cycles-rendered lighting. WHICH lights the villa then gets is one table
    // (lightingMode.ts). Order matters: visuals BEFORE its indexMeshes below,
    // which is where the bulbs are built for that mode.
    // renderFx and the sun no longer have an order between them: the night
    // exposure they used to fight over is resolved by the look (sceneLook.ts).
    if (result.baked) {
      devLog(`[SceneManager] ${result.lighting.describe}` +
        (result.lightmapped ? " (LIGHTMAP flavour: original textures × baked light)" : "") +
        (result.nightBlend ? "; night atlas present (day/night crossfade)" : ""));
    }
    this.visuals.setLightingMode(result.lighting);
    this.lightingModeNow = result.lighting;
    this.surfaceShineNow = !!result.shine;
    this.renderFx.setLightingMode(result.lighting);
    this.sun.setLightingMode(result.lighting, result.nightBlend, result.glassDim, result.dayRelief, result.shine);
    // How many materials an environment change can actually reach on this
    // model. 2.496.47 built sky reflections, released and reverted them because
    // the answer was "nearly none" — a question this line now asks every load.
    { const { reach, total } = this.look.environmentReach();
      tapDebug(`look: the environment reaches ${reach} of ${total} materials`); }

    // --- Critical path: everything needed for a correct, navigable first paint.
    this.normalizeScale(result.meshes); // bring to metres BEFORE recentring
    this.recenterModel(result.meshes); // align to origin BEFORE indexing positions
    // BEFORE indexFloors, which applies visibility as its last act: a model can
    // load in either view (the first-run boot walks; a reload from the overview
    // does not) and only setViewMode was telling FloorManager which, so a boot
    // straight into first-person got no storey-above ceiling until the user
    // toggled views and came back.
    this.floors.setFirstPerson(this.viewMode === "first-person");
    this.floors.indexFloors(result.meshes);
    this.pick.indexInteractiveMeshes(result.meshes); // taps work immediately
    mark("pickIndex");

    await yieldAndDiscount();
    if (this.disposed) return { importMs: result.importMs, postMs: performance.now() - tPostStart };
    this.visuals.indexMeshes(result.meshes); // entity badges/lights/state visuals — the single heaviest step
    mark("indexMeshes");
    // Split the heaviest step so the next field report says WHICH part of it
    // is slow, instead of only that it is.
    Object.assign(phases, this.visuals.indexStats());

    // NO yield before this one: applyStructure measures 2-19ms in the field
    // (see the `applyStructure` phase in load telemetry), so parking ~110ms on
    // MacBook / ~300ms on Android in a yieldFrame ahead of it cost an order of
    // magnitude more than the step it was protecting. The yield above, ahead of
    // the genuinely heavy indexMeshes, is kept.
    if (this.disposed) return { importMs: result.importMs, postMs: performance.now() - tPostStart };
    this.structure.apply(result.meshes, this.viewMode); // solid walls + collisions + view-scoped ceilings
    // AFTER applyStructure, which is what stamps `isStair`/`isMarker` — the
    // floor follower resolves its candidate set once here instead of walking
    // every mesh on every ray (see CameraController.floorCandidates).
    this.camera.setFloorCandidates(result.meshes);
    // A model can load in either view (the first-run boot walks, a reload from
    // the overview does not), so the badge occluder pass is told which one it
    // landed in rather than waiting for a toggle that may never come.
    this.walker.walking = this.viewMode === "first-person";
    this.visuals.setFirstPerson(this.viewMode === "first-person");
    // The extents are final now (normalizeScale + recenterModel have run and
    // loadedMeshes is populated), so this is the first moment the overview can
    // be framed on the real model — and, since the constructor already put us
    // in overview, the only moment anything will.
    this.adoptModelExtents();
    mark("applyStructure");
    // ── THE BUILDING DOES NOT MOVE (2.496.198) ──────────────────────────
    // Every GLB mesh recomputed its world matrix every frame — the 861k-tri
    // shell included — for a transform that never changes after this point:
    // normalizeScale and recenterModel have run, the extents are adopted.
    // Frozen here, once. The ONE subsystem that later moves a GLB mesh
    // (fanRigs, which reparents a ceiling fan under a spinning pivot)
    // unfreezes what it claims. FloorManager toggles setEnabled, never a
    // transform; badge anchors are child nodes and read the frozen matrix.
    for (const m of this.loadedMeshes) m.freezeWorldMatrix();

    // The villa is correct and interactive now — reveal it. The first-person
    // spawn pose is NOT computed here, or anywhere on the load path any more
    // (2.112.0 removed the eager `ensureFirstPersonSpawn` precompute entirely):
    // it cost 16+ un-octree'd raycasts — 700-790ms typical, 5.9s worst-case —
    // for a camera that is not even rendering at this point (the reveal runs
    // through the OVERVIEW camera), and `setViewMode("first-person")` below
    // computes its own spawn fresh on every real switch without ever reusing
    // the precomputed one, so the eager pass paid a real cost on every load
    // for a result nothing ever read.
    this.markReady();
    this.requestRender(1000);
    mark("spawn");
    phases.yield = Math.round(yieldMs);
    const postMs = performance.now() - tPostStart;
    devLog("[SceneManager] post-processing breakdown (ms):", phases);

    // --- Deferred: raycast-heavy / cosmetic passes that need not block the first
    // paint. Running them AFTER the first rendered frame is what stops "Loading
    // the villa" (and, on a wall tablet, several seconds of blocked main thread)
    // from waiting on the per-room floor raycasts + the stair-glow conform. The
    // Dashboard adopts the rooms/teleport grid via onCalibrated when it lands.
    // (2.112.0: this used to also eagerly place the first-person walker here —
    // removed, see firstPersonSpawn's docstring.)
    this.scene.onAfterRenderObservable.addOnce(() => {
      this.camera.indexTeleportAnchors(result.meshes);
      this.calibrateRooms(result.meshes); // plan→world fit + room glow (fires onCalibrated)
      this.requestRender();
    });

    return { importMs: result.importMs, postMs, phases, notes: result.importNotes };
  }

  /**
   * Fit the SweetHome plan -> model world transform using entity-named meshes at
   * known plan positions, then build correctly-placed room anchors + teleport
   * points. Falls back silently (keeps defaults) if too few meshes match — e.g.
   * for a different villa with no calibration entities.
   */
  private calibrateRooms(meshes: AbstractMesh[]): void {
    const endSpan = beginSpan("calibrateRooms");
    try {
      this.calibrateRoomsInner(meshes);
    } finally {
      endSpan();
    }
  }

  private calibrateRoomsInner(meshes: AbstractMesh[]): void {
    // Supersedes any cosmetic tail still in flight from an earlier call.
    const gen = ++this.calibGeneration;
    // Prefer plan data parsed from an uploaded .sh3d (works for ANY villa);
    // otherwise fall back to the built-in reference data.
    const entityCalib: Record<string, { x: number; y: number }> = this.config.sh3dEntities?.length
      ? Object.fromEntries(this.config.sh3dEntities.map((e) => [e.entityId, { x: e.x, y: e.y }]))
      : ENTITY_CALIBRATION_CM;
    const rooms = this.config.sh3dRooms?.length ? this.config.sh3dRooms : ROOM_POLYGONS_CM;

    // ⚠️ READ the index, do not rebuild it. This used to resolve every one
    // of the ~856 meshes through `resolveMeshToMapping` — a second full pass
    // moments after `indexMeshes` had just done exactly that and kept the
    // answer. Attribution of the worst load stall found it: 2412ms on an
    // Adreno 750 and 2660ms on an M1, in ONE unyielding task. Near-identical on
    // hardware three years and a category apart, which is the signature of
    // single-threaded work that no device can help with — and it ran AFTER first
    // paint, so the villa appeared and then sat frozen, which reads worse than a
    // spinner because it looks ready and ignores a tap.
    //
    // Which devices mark the plan, the fit, each room's outline and floor, the
    // storeys and the viewpoints are villaPlan's (the render rig calls it too);
    // what is left here is handing them on.
    const ext = this.worldExtends(meshes);
    const villa = buildVillaPlan({
      devices: this.visuals.meshesByEntity(),
      entities: entityCalib,
      rooms,
      modelWidth: ext.max.x - ext.min.x,
      modelDepth: ext.max.z - ext.min.z,
      eyeHeight: this.eyeHeight(),
    }, {
      probe: this.visuals.floorProbe,
      hitsFloorAt: flatFloorAt(this.scene),
    });

    if (!villa) {
      console.warn("[Villa] room calibration skipped — no rooms and no entity meshes");
      this.calibratedPoints = null;
      return;
    }
    const planToWorld = villa.planToWorld;
    // ⚠️ tapDebug, not devLog — same rule as ModelLoader's `ceiling lighting:`
    // line. Which strategy the plan→world fit landed on is the first thing to
    // ask when badges, room glows or light pools sit in the wrong place, and
    // that is reported from a wall iPad with no console. One line per load.
    tapDebug(`calibration: ${villa.strategy}`);

    const worldPolys = villa.rooms;
    const stairJobs = villa.stairRooms;
    this.calibratedPoints = villa.teleportPoints;
    this.camera.setTeleportPoints(villa.teleportPoints);
    // ONE plan per calibration, the same object for every reader.
    const plan = villa.storeys;
    this.plan = plan;
    this.camera.setPlan(plan);
    // FloorManager re-decides every non-structure mesh's floor by it
    // (floorOf.ts) — before the visuals read the stamps.
    this.floors.setPlan(plan);
    // Synchronously runs roomHighlight.setRooms AND LightPoolSet.setRooms — the
    // top suspect for the residual, since the latter re-probes every light
    // pool's floor. The pools report themselves as `calibPools`.
    this.visuals.setPlan(plan);
    devLog(`[Villa] ${worldPolys.length} room polygons registered`);

    // Point-only "rooms" (named TeleportMenu viewpoints with no real polygon,
    // e.g. a staircase landing) — best-effort now from whatever
    // config.teleportPoints currently holds; re-synced properly a moment
    // later once Dashboard's onCalibrated handler adopts the freshly-fitted
    // points (see updateConfig's teleportPoints diff below).
    this.lastRoomPolyNames = new Set(worldPolys.map((r) => roomKey(r.name)));
    // ⚠️ HERE, NOT IN applyStructure (2.461.0). The coverage report was called
    // from the ceiling block at load, and the room plan is not built until
    // calibration — which runs AFTER applyStructure — so it hit its own
    // early-return on every boot and never printed once. Four captures were
    // read waiting for a line that could not exist. The instrument has to live
    // where its inputs do, which is the same mistake in a new place: measuring
    // at the point that was convenient rather than the point that has the data.
    this.structure.reportCoverage(plan);
    this.syncRoomPoints();

    // Camera motion-beam directions: each camera's sh3d plan `angle` (yaw)
    // rotated into world space by the SAME planToWorld fit (translation
    // cancels out by transforming two nearby points and taking the
    // difference, so this works regardless of which of the three calibration
    // strategies above ran, or whether a manual mirror override is layered on
    // top), THEN tilted by `pitch` (SweetHome's "Horizontal rotation around X
    // axis" field) for a vertical component. `pitch` only tilts the plan-space
    // horizontal direction up/down — it isn't itself a plan-space quantity, so
    // it's applied AFTER the world-space yaw is known, scaling the horizontal
    // part by cos(pitch) and adding a vertical part, which keeps the result a
    // unit vector without needing its own world-transform trip.
    //
    // The heading offset and the default tilt are CONFIGURATION, not constants
    // — see AppConfig.cameraBeamHeadingDeg / cameraBeamTiltDeg for the full
    // reasoning. In short: a plan's `angle` is measured against the furniture
    // MODEL's own front axis, and which way a model faces at angle 0 depends
    // on how that model was authored. That is not derivable from the angle
    // number, and it differs between camera models — so hardcoding it here
    // would bake one specific catalog asset into the engine and silently
    // mis-aim every beam for any other villa. Being settings means a wrong
    // heading is a value to change, not a code change.
    const DEG = Math.PI / 180;
    const beamOffsetRad = this.config.cameraBeamHeadingDeg * DEG;
    const defaultPitchRad = this.config.cameraBeamTiltDeg * DEG;
    const cameraDirections = new Map<string, { x: number; y: number; z: number }>();
    if (this.config.sh3dEntities?.length) {
      for (const e of this.config.sh3dEntities) {
        // A camera by CONFIG (an entityMap entry typed "camera") or by its
        // entity_id's own domain. The domain fallback matters: a mesh literally
        // named after its entity_id resolves to a working camera badge/panel
        // through resolveMeshToMapping's name inference WITHOUT ever getting a
        // saved entityMap entry — so requiring that entry here silently denied
        // those cameras a direction, hence no beam, hence the room-glow
        // fallback instead. That looked like "the beam works sometimes",
        // because it depended on whether a device had happened to be edited in
        // Advanced Settings (which is what creates the entry).
        const map = this.config.entityMap[e.entityId];
        const isCamera = map ? map.type === "camera" : isDomain(e.entityId, "camera");
        if (!isCamera) continue;
        // what a SweetHome camera piece means, turned into a world direction: roomCalibration.cameraBeamDir
        const dir = cameraBeamDir(e, planToWorld, beamOffsetRad, defaultPitchRad);
        if (dir) cameraDirections.set(e.entityId, dir);
      }
    }
    // The direction MATHS above is microseconds; building the beams is what
    // costs, because it rebuilds every beam and each beam clips itself with 9
    // raycasts against the fused structure (measured at 1000-1051ms for this
    // villa's cameras). DEFERRED for the same reason as the stair conform: a
    // camera's FOV cone is decoration on a villa that should already be
    // answering taps. See finishCalibrationCosmetics.

    // Notify listeners (Dashboard) so the teleport grid + room labels re-adopt
    // these freshly-fitted points — e.g. right after a manual mirror toggle.
    this.phases.calibrated();

    // Everything COSMETIC, off the block. Not awaited: the villa is already
    // correct and interactive without any of it.
    void this.finishCalibrationCosmetics(gen, worldPolys, plan, stairJobs, cameraDirections);
  }

  /**
   * The two decorative passes calibrateRooms used to run inline: the stair
   * rooms' surface-hugging glow, and the camera FOV beams.
   *
   * Both are raycast-bound against the fused structure mesh at ~21ms a ray, and
   * between them they were ~80% of a 2.2-2.3s block that runs AFTER first paint
   * — the villa appearing and then ignoring taps, which reads worse than a
   * spinner because it looks ready. Neither affects navigation, room framing,
   * teleport points or badges, so neither belongs on that block.
   *
   * Yields a frame between pieces so each stair room is its own short task
   * rather than one long one. `gen` guards against a newer calibration having
   * started meanwhile — this can be in flight across several frames, and
   * publishing an older fit's geometry over a newer one is exactly the class of
   * bug the config sync's baseline rules exist to prevent.
   */
  private async finishCalibrationCosmetics(
    gen: number,
    worldPolys: WorldRoom[],
    /** The plan built from `worldPolys` — the same room objects, so a conform
     *  mesh written onto one below is in the plan the readers hold. */
    plan: Storeys<WorldRoom>,
    stairJobs: Array<{ index: number; pts: Pt2[]; floor: number }>,
    cameraDirections: Map<string, { x: number; y: number; z: number }>,
  ): Promise<void> {
    const stale = () => this.disposed || gen !== this.calibGeneration;

    if (stairJobs.length) {
      let built = 0;
      for (const job of stairJobs) {
        await this.yieldFrame();
        if (stale()) return;
        // A real span, and it has to be: 2.350.0 reported a `freeze` of 1025ms
        // with `cover: 0` — "not in any instrumented code" — when this was
        // almost certainly it, invisible only because the counter used at the
        // time bypassed the ring. There are only ever a handful of stair rooms,
        // so this cannot thrash it.
        //
        // CHUNKED internally since 2.355.0, one grid row per task. It used to
        // be atomic because it force-enabled every hidden storey for the
        // duration, making a mid-grid yield a frame that could draw the wrong
        // storeys — but that dance turned out to be unnecessary (a custom pick
        // predicate replaces Babylon's enabled/visible filter), so the reason
        // not to chunk went away with it.
        //
        // The span therefore covers several tasks and the waiting between them.
        // That is the right shape HERE and wrong for `lateBeam`: what matters
        // for this one is the total cost of a room, and no single task inside
        // it is long enough to be a freeze worth attributing.
        const end = beginSpan("lateConform");
        try {
          const conform = await this.buildRoomConform(
            job.pts, job.floor, () => this.yieldFrame(), stale,
          ) ?? undefined;
          if (conform) { worldPolys[job.index].conform = conform; built += 1; }
        } catch (err) {
          console.warn("[Villa] stair glow conform failed; keeping flat patch", err);
        } finally {
          end();
        }
        if (stale()) return;
      }
      // Persist what this load computed (including the `null`s), so the next
      // one costs nothing. A handful of entries; the store evicts other models.
      this.conformStore.save(this.conformCache);
      // Re-publish so RoomHighlight picks the hugging geometry up. Cheap now
      // that the pools it also triggers hit a warm probe memo (`calibPools`
      // measured 6ms for 108 pools once 2.349.0 stopped discarding it).
      if (built) {
        await this.yieldFrame();
        if (stale()) return;
        this.camera.setPlan(plan);
        this.visuals.setPlan(plan);
      }
    }

    // One camera per frame. Nothing here toggles visibility, so unlike the
    // conform above it is safe to yield between beams — see addBeam.
    this.visuals.setCameraDirectionsOnly(cameraDirections);
    await this.visuals.buildCameraBeamsChunked(() => this.yieldFrame(), stale);
    if (stale()) return;
    this.requestRender();
  }

  /** Push RoomHighlight's point-only "rooms": named TeleportMenu viewpoints
   *  (config.teleportPoints) that aren't covered by a real room polygon.
   *  Called after every recalibration AND live whenever config.teleportPoints
   *  changes on its own (e.g. the user just added "Staircase") — adding a
   *  named room shouldn't need a full model reload to start glowing. */
  private syncRoomPoints(): void {
    // teleportPoints store the CAMERA's eye position (see TeleportMenu's
    // addRoomHere), not the floor — same relation CameraController.groundCamera
    // uses in reverse (floorY = eyeY - eyeHeight). A room like "Staircase" is
    // anchored well above the recentred floor's y≈0, so the glow patch must
    // use ITS OWN local floor height, not the flat offset real room polygons
    // use, or it renders buried inside the stairs/slab below and never shows.
    const eyeHeight = this.eyeHeight();
    const extras = this.config.teleportPoints
      .filter((p) => !this.lastRoomPolyNames.has(roomKey(p.name)))
      .map((p) => ({ name: p.name, x: p.position.x, z: p.position.z, floorY: p.position.y - eyeHeight }));
    this.visuals.setRoomPoints(extras);
  }

  /** Model-space teleport points fitted on load, or null (use config defaults). */
  getCalibratedTeleportPoints(): TeleportPoint[] | null {
    return this.calibratedPoints;
  }

  /**
   * What this device was actually rendering, for a measurement to be read
   * against.
   *
   * A probe row is meaningless on its own — 18ms means one thing at 4.3
   * megapixels and another at 1.0, and "the iPhone is faster than the Mac" is
   * not a finding until you know the iPhone had IBL off. These are the fields
   * that make one run comparable with another, and they ride on the probe
   * record so a single telemetry export is self-sufficient: no console, no
   * screenshot, no asking which device it came from.
   *
   * The same quantities the `frames` record carries, deliberately — two
   * measurements of one scene should not describe it differently.
   */
  renderContext(): Record<string, unknown> {
    if (this.disposed) return {};
    const render = this.deviceRenderConfig(this.config.render);
    return {
      mode: this.viewMode,
      rw: this.engine.getRenderWidth(),
      rh: this.engine.getRenderHeight(),
      hw: Math.round(this.engine.getHardwareScalingLevel() * 100) / 100,
      // THE field that separates "Apple GPU" (WebKit's own path) from ANGLE.
      gpu: String(this.engine.getGlInfo()?.renderer ?? "").slice(0, 96),
      activeMeshes: this.scene.getActiveMeshes().length,
      meshes: this.scene.meshes.length,
      materials: this.scene.materials.length,
      lights: this.scene.lights.length,
      litOn: this.scene.lights.reduce((n, l) => n + (l.isEnabled() ? 1 : 0), 0),
      // Render tier — an iPhone runs with IBL off, which is exactly the kind
      // of difference that turns a comparison into a wrong conclusion.
      ibl: render.ibl,
      ssao: this.renderFx.ssaoOn(render),
      ...this.msaaState(),
    };
  }

  /**
   * What anti-aliasing the framebuffer ACTUALLY got, not what was asked for.
   *
   * This exists because of a null result that could not be trusted without it.
   * An attempt to measure MSAA's cost changed the frame by nothing — which
   * reads exactly like "MSAA is not the cost", and was in fact the request
   * never reaching the context at all (see the constructor's warning). A
   * measurement that cannot tell those two apart is not a measurement.
   *
   * `aaGot` is what the browser granted, which it is free to ignore in either
   * direction. `aaSamples` is the ground truth from the driver: 0 or 1 means
   * no multisampling is happening whatever anyone asked for.
   *
   * Read from the canvas rather than a Babylon internal — getContext() with
   * the same type returns the context that already exists, so this is the
   * real one, through a public API.
   */
  private msaaState(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    try {
      const gl = (this.canvas.getContext("webgl2") ?? this.canvas.getContext("webgl")) as
        | WebGL2RenderingContext | WebGLRenderingContext | null;
      if (!gl) return out;
      out.aaGot = gl.getContextAttributes()?.antialias ?? null;
      // SAMPLES on the default framebuffer. The number the hardware is really
      // resolving, and the only one of the three that cannot be wishful.
      out.aaSamples = gl.getParameter(gl.SAMPLES) as number;
    } catch { /* diagnostic only */ }
    return out;
  }

  /**
   * Run the frame-cost A/B experiment (babylon/perfProbe.ts) and return its
   * rows. Owns the render-loop handover, which is why it lives here: the probe
   * calls `scene.render()` itself, so this loop must be stopped for the whole
   * run or every frame is rendered twice and every number is doubled.
   *
   * The loop is restored in a `finally` — a probe that threw halfway must not
   * leave a kiosk with a frozen villa.
   */
  async runRenderProbe(): Promise<ProbeRow[]> {
    if (this.disposed) return [];
    this.engine.stopRenderLoop();
    try {
      return await runPerfProbe(this.scene, this.visuals.guiLayers());
    } finally {
      if (!this.disposed) {
        this.startRenderLoop();
        this.requestRender();
      }
    }
  }

  /** Set while a villa picture is taken: the render loop draws nothing (startRenderLoop). */
  private framesHeld = false;

  /**
   * The scene made ready for the villa pictures (villaPictureCapture), or null with no model or while another one
   * holds it: the canvas stops drawing (it keeps its last frame), the ceilings are off as in the overview, the GUI
   * layer and every clickable outline and overlay are off, so none is baked into a picture. It hands over the
   * model's own meshes, the only ones a picture draws (the sky, the light pools, the room glows and the camera
   * beams are separate meshes), the model's extents and the plan's rooms. `release` puts every part back and asks
   * for a frame. The sun's look, the floor and the lamps are the capture's (SunController.forceLook,
   * FloorManager.showForPicture, EntityVisuals.lampsOff).
   */
  picturesStage(): { meshes: AbstractMesh[]; min: Vector3; max: Vector3; house: { min: Vector3; max: Vector3 };
    rooms: WorldOutline[]; release: () => void; } | null {
    if (this.disposed || this.framesHeld || !this.loadedMeshes.length) return null;
    this.framesHeld = true;
    const ext = this.worldExtends(this.loadedMeshes);
    // the floors' own meshes, without the always-on exterior (ground, garden): what the pictures are framed on
    const houseMeshes = this.floors.getFloorsDetected().flatMap((f) => this.floors.getFloorMeshes(f)).filter((m) => !m.isDisposed());
    const house = houseMeshes.length ? this.worldExtends(houseMeshes) : ext;
    this.structure.setView("overview");
    const layers = this.scene.layers.filter((l) => l.isEnabled);
    for (const l of layers) l.isEnabled = false;
    // the blue glow and a running AC's outline, taken off by their one painter (ClickableGlow.suspend)
    this.visuals.suspendOutlines(true);
    return {
      meshes: this.loadedMeshes.filter((m) => !m.isDisposed()),
      min: ext.min,
      max: ext.max,
      house: { min: house.min, max: house.max },
      rooms: this.pictureRooms(),
      release: () => {
        this.visuals.suspendOutlines(false);
        for (const l of layers) l.isEnabled = true;
        this.structure.setView(this.viewMode);
        this.framesHeld = false;
        if (!this.disposed) this.requestRender(600);
      },
    };
  }

  /** The plan's rooms in the world, each on its 1-based floor: the storeys in height order, as FloorManager counts
   *  them (Storeys.levelAt). */
  private pictureRooms(): WorldOutline[] {
    const storeys = [...new Set(this.plan.rooms.map((r) => this.plan.storeyOf(r)).filter((s): s is number => s !== null))]
      .sort((a, b) => this.plan.floorY(a) - this.plan.floorY(b));
    return this.plan.rooms.map((r) => ({
      name: r.name, floor: storeys.indexOf(this.plan.storeyOf(r) ?? storeys[0]) + 1, pts: r.pts.map((p) => ({ x: p.x, z: p.z })),
    }));
  }

  /** Entities that resolved to real geometry in the loaded model — the devices
   *  actually visible on the 3D map (see EntityVisuals.mappedEntityIds). */
  mappedEntityIds(): string[] {
    return this.visuals.mappedEntityIds();
  }

  /**
   * The scene's phases, as ONE subscription: "shown" once the model is on
   * screen, "calibrated" after every plan→world fit (the load's, and each
   * mirror-toggle re-fit). A subscriber that arrives after the model is shown
   * is told so at once (`replay`, on by default) — every caller used to
   * restate that as `if (isReady()) cb(); onReady(cb); onCalibrated(cb)`, three
   * calls and two unsubscribes, and Dashboard did it three times over.
   */
  onScene(cb: (phase: ScenePhase) => void, replay = true): () => void {
    return this.phases.subscribe(cb, replay);
  }

  /** Told when the overview leaves the room(s) focusRooms showed (zoomed out of them: roomFocus): a chosen room's
   *  strip closes then (owner, 2026-12-06). */
  onRoomFocusEnd(cb: () => void): () => void {
    return this.visuals.onFocusEnd(cb);
  }

  /**
   * Names of meshes a user could bind to an entity (excludes helper/structural
   * meshes). Powers the binding UI for an arbitrary villa.
   */
  getBindableMeshNames(): string[] {
    const skip = /^(collision_|trigger_|teleport_|label_|__root__)/i;
    const seen = new Set<string>();
    for (const m of this.loadedMeshes) {
      if (!m.name || skip.test(m.name)) continue;
      if ((m.getTotalVertices?.() ?? 1) === 0) continue; // skip empty transform nodes
      seen.add(m.name);
    }
    return [...seen].sort();
  }


  /** Whether the active profile may see motion (permissions.profileView): the room glows and camera cones. */
  setMotionAllowed(allowed: boolean): void {
    this.visuals.setMotionAllowed(allowed);
    this.requestRender();
  }

  applyEntityState(entity: HassEntity): void {
    this.visuals.apply(entity);
  }

  private markReady() {
    this.phases.shown();
  }


  /**
   * Live-apply render-quality settings while the Settings sliders are dragged.
   * Re-runs the sun pass so the hemi/sun/ambient multipliers take effect, and
   * pushes the rest (tone mapping, SSAO, shadows, IBL) through renderFx.
   */
  setRenderConfig(render: RenderConfig): void {
    this.config = { ...this.config, render };
    this.renderFx.apply(this.deviceRenderConfig(render));
    this.sun.updateConfig(this.config);
    // lightPoolIntensity is EntityVisuals' own value (see LightPools.ts), not
    // part of the RenderEnhancements/SunController pipeline above.
    this.visuals.setLightPoolIntensity(render.lightPoolIntensity ?? 1);
    this.requestRender();
  }

  /** Returns true if this call did a structural mesh re-index (see
   *  structuralChanged below) — the caller uses this to know whether entity
   *  visuals were torn down and need repainting from their last known state.
   *
   *  ASYNC for the same reason loadModel() is: indexMeshes()/applyStructure()
   *  are each one long uninterrupted synchronous pass over every mesh in the
   *  GLB (see loadModel's docstring — genuinely chunking either one needs
   *  Web Worker offload, a separate undertaking). Every Advanced Settings /
   *  Bindings edit — a single checkbox, one label keystroke's debounced
   *  commit — used to run BOTH of those back-to-back on the main thread with
   *  no gap, which is what made the *next* click feel like it "didn't
   *  register": it was queued behind a multi-second block. Debouncing the
   *  COMMIT (ConfigEditor/SettingsModal's draft-state pattern)
   *  only reduces how OFTEN this runs, not how long any single run blocks.
   *  yieldFrame() between the two heavy calls — the exact technique already
   *  proven at initial load — turns one long freeze into two shorter ones
   *  with a real animation-frame gap where the browser can paint the click
   *  that triggered this and drain any input queued during the first half. */
  async updateConfig(config: AppConfig): Promise<boolean> {
    const prev = this.config;
    this.config = config;

    // --- Change-detection gating ---------------------------------------------
    // updateConfig() fires on EVERY config mutation, including cheap UI toggles.
    // Each heavy subsystem re-runs only when an input it depends on changed —
    // decided by sceneConfigPlan (pure, value-tested); this method runs it.
    const plan = sceneConfigPlan(prev, config);

    // Each pass owns what it writes (renderFx: tone mapping, SSAO, the IBL
    // texture; the sun: key, ambient and fill lights) and reports its share of
    // exposure and IBL strength to the look, so neither needs the other first.
    if (plan.render) this.renderFx.apply(this.deviceRenderConfig(config.render));
    if (plan.sky) this.sun.updateConfig(config);
    // A theme flip is NOT handled here any more — see handleThemeChange. This
    // watched `config.theme`, which only moves when someone picks a theme in
    // Settings; an "auto" kiosk crossing into night, or the OS switching to
    // dark, leave it untouched while the whole UI re-themes around it.
    this.camera.updateConfig(config);
    this.overview.setNaturalScrolling(config.naturalScrolling);
    // Rebuilds the badges when the plan says the device list changed (or a
    // group / the badge style did) — once; see SceneConfigPlan.entityMap.
    this.visuals.updateConfig(config, plan.entityMap);

    // A room added/renamed/removed via the Rooms menu ("Add room here") starts
    // glowing (or stops) immediately — no model reload needed.
    if (plan.roomPoints) {
      this.syncRoomPoints();
    }

    if (this.loadedMeshes.length && plan.structural) {
      // Yield BEFORE the first heavy call too, not just between the two —
      // the click/keystroke that triggered this edit only just committed via
      // React's state update; giving the browser a frame here is what lets
      // it actually paint that commit before the freeze starts, instead of
      // the paint and the freeze racing on the same tick.
      await this.yieldFrame();
      // Bail if a NEWER config has since superseded this call (another edit
      // landed while we were yielding) — this.config is only ever written by
      // this method, so a mismatch here means a later invocation already
      // took over; let ITS rebuild cover this change too instead of paying
      // for indexMeshes twice back-to-back. The caller discards this stale
      // call's result on its own (React effect cleanup), so returning early
      // is safe either way.
      if (this.disposed || this.config !== config) return plan.structural;
      this.visuals.indexMeshes(this.loadedMeshes);

      await this.yieldFrame();
      if (this.disposed || this.config !== config) return plan.structural;
      this.structure.apply(this.loadedMeshes, this.viewMode);

      if (plan.recalibrate) {
        this.calibrateRooms(this.loadedMeshes);
        // On bulk auto-detection the initial spawn was computed from the old,
        // sparse entityMap — re-teleport to the corrected default position.
        if (plan.reteleport) this.camera.teleport(this.firstPersonSpawn(), true);
      }
    }

    this.requestRender();
    return plan.structural;
  }

  /** All entity mappings resolved from the last model load (for Config Editor auto-population). */
  getAutoDetectedMappings() {
    return this.visuals.getDetectedMappings();
  }

  /** Which real drawn room polygon this entity's own mesh anchor sits
   *  inside, or null (no anchor yet, or it sits outside every polygon) — the
   *  geometric room fallback Dashboard.tsx's room-resolution effect uses for
   *  whatever HA hasn't organised into an Area (see setResolvedRooms). */
  roomForEntity(entityId: string): string | null {
    return this.visuals.roomForEntity(entityId);
  }

  setResolvedRooms(rooms: Record<string, string>): void {
    this.visuals.setResolvedRooms(rooms);
  }

  /** The villa model's marks of each device (VillaModel `marks`: critical, hidden, an amber Cockpit issue): a
   *  critical device that lost contact is red, a hidden one has no badge, one with a fault its amber "!". */
  setDeviceMarks(marks: DeviceMarks): void {
    this.visuals.setDeviceMarks(marks);
  }

  /** What the HUD lays over the map (its bars and rail), as the page measured them (client CSS px): room chips are
   *  drawn clear of it. Taken relative to the canvas here, the one place that knows where the canvas is. */
  setMapCover(rects: readonly { left: number; top: number; right: number; bottom: number }[]): void {
    const at = this.scene.getEngine().getRenderingCanvas()?.getBoundingClientRect();
    const x = at?.left ?? 0, y = at?.top ?? 0;
    this.visuals.setMapCover(rects.map((r) => ({ left: r.left - x, top: r.top - y, right: r.right - x, bottom: r.bottom - y })));
  }

  private disposed = false;
  /** One-shot guard so handlePageShow's reload can never loop. */
  private reloadedAfterDispose = false;

  /**
   * The heading the camera is currently looking along, as a MODEL bearing in
   * degrees — 0 = +Z, increasing toward +X, matching the convention
   * SunController builds its direction vectors with.
   *
   * Exists so "north is the way I am facing" can be one tap instead of a number
   * the operator has to guess. The villa's own orientation is the one fact they
   * reliably know ("the pool is on the south side"); the offset in degrees is
   * not. Returns null when there is no camera to ask, or when it is looking
   * straight down and has no heading to report.
   */
  viewHeadingDeg(): number | null {
    const cam = this.scene.activeCamera;
    if (!cam) return null;
    const fwd = cam.getForwardRay().direction;
    if (Math.hypot(fwd.x, fwd.z) < 1e-4) return null;
    const deg = (Math.atan2(fwd.x, fwd.z) * 180) / Math.PI;
    return (deg + 360) % 360;
  }

  dispose(): void {
    // Idempotent: both React unmount AND the pagehide safety net can call
    // this, and pagehide can even fire mid-unmount — a double dispose()
    // otherwise double-frees Babylon resources (throws) or, worse, tears down
    // a freshly-created NEXT scene if calls interleave.
    if (this.disposed) return;
    this.disposed = true;
    this.sun.dispose();   // stops the ?skySpeed timer, if one is running

    window.removeEventListener("resize", this.handleResize);
    this.resizeObserver?.disconnect();
    // Observes <html>, which outlives this scene — an undisconnected observer
    // would keep a disposed SceneManager (and its whole scene graph) alive.
    this.themeObserver?.disconnect();
    document.removeEventListener("visibilitychange", this.handleVisibility);
    window.removeEventListener("pagehide", this.handlePageHide);
    window.removeEventListener("pageshow", this.handlePageShow);
    this.engine.stopRenderLoop(); // stop first — no frames render during teardown

    // Subsystems own DOM listeners / timers / GUI textures that scene.dispose()
    // does not necessarily reclaim — dispose each explicitly. (visuals holds a
    // fullscreen GUI AdvancedDynamicTexture + per-entity lights/shadow maps;
    // camera/overview hold canvas pointer/key listeners.)
    this.renderFx.dispose();
    this.sky.dispose();
    this.nightSky.dispose();
    this.camera.dispose();
    this.overview.dispose();
    this.visuals.dispose();

    // Drop the module-level LightPools gradient cache so it can't hand the
    // NEXT scene a texture belonging to this now-disposed one (the getScene()
    // guard already regenerates, but this also frees the reference for GC).
    resetLightPoolTextureCache();

    // Holds observers on the scene's own observables — released before the
    // scene goes, so nothing keeps a disposed scene reachable.
    this.instrumentation?.dispose();
    this.instrumentation = null;

    this.scene.dispose();

    // engine.dispose() disposes GPU buffers, but the browser can still hold the
    // WebGL context itself alive (counting against Chrome's ~16-context cap)
    // until GC. Explicitly force the driver to release it NOW so repeated
    // iframe reloads don't accumulate live contexts and thrash GPU memory.
    // `_gl` is Babylon-internal but the only handle to the raw context; grab it
    // BEFORE dispose() (which nulls Babylon's own references).
    const gl = (this.engine as unknown as { _gl?: WebGLRenderingContext })._gl;
    this.engine.dispose();
    try {
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      // Best-effort — some contexts refuse the extension; not fatal.
    }

    // Everything above is a correct teardown, and the heap still does not come
    // back: a remount (each model upload raises modelLifecycle's generation) costs
    // ~95MB that is never returned, six of them reach ~950MB, and the iPad this
    // targets would be killed well before that. leakWatch is now measuring
    // WHICH object graph survives; this is the half that does not need to know.
    //
    // A reference we failed to find retains this manager, not the villa — the
    // villa hangs off these fields. So drop them all, and a retained manager
    // becomes an empty shell instead of the anchor for the whole scene.
    this.loadedMeshes = [];
    // ⚠️ ceilingMeshes AND worldRoomPolys WERE MISSING FROM THIS LIST. The
    // mapped-type sweep below explains why IT is a mapped type — "renaming a
    // field is a compile error here instead of a silently missed reference that
    // quietly restores the leak" — and that guarantee was applied to the public
    // fields and not to this hand-written block above it, which is exactly the
    // list of names it disclaims. ceilingMeshes holds 11-16 meshes; Babylon's
    // Node.dispose() does not null `_scene`, so a retained shell holding them
    // retains the whole scene graph through mesh._scene, which is the 35 MB-per-
    // remount leak 2.231.0 priced. leakWatch still reports retained shells, and
    // they are only "empty" if every collection here is cleared.
    this.structure.clear();
    this.plan = new Storeys<WorldRoom>([]);
    this.calibratedPoints = null;
    this.lastNavigatedRoom = null;
    this.lastRoomPolyNames.clear();
    this.trial = null;
    this.governor.reset();
    // Callbacks registered by React components — a ready/calibrate handler
    // closes over the component that registered it, so an uncleared set keeps
    // that component's whole closure scope alive too.
    this.phases.clear();

    // ── AND THE SUBSYSTEMS, THE SCENE AND THE ENGINE ────────────────────
    // 2.231.0 stopped at the arrays above and claimed the result was "a few
    // hundred bytes". It is not: a field heap snapshot priced three retained
    // managers at 36.8 / 35.1 / 35.0 MB — about 107 MB of a 454 MB heap, which
    // is the ~95 MB-per-reload floor that has never come back. The arrays were
    // never where the weight was. `scene` is, and every subsystem below holds
    // it too, so all of them have to go or the shell is not a shell.
    //
    // ── The cost, stated plainly ────────────────────────────────────────
    // `readonly` is a compile-time contract for CALLERS; it does not stop the
    // owner writing the field, and the cast below is what says so out loud.
    // After this, calling ANY method on a disposed manager throws a TypeError
    // instead of quietly half-working, and only a few sites here test
    // `this.disposed`. The guard is outside, in ONE place: nothing beyond
    // BabylonCanvas holds the manager itself, only its sceneHandle view, which
    // the canvas revokes before calling this; a call through it afterwards does
    // nothing. ⚠️ AN EARLIER VERSION SAID NOTHING HOLDS A DISPOSED MANAGER, and
    // React state did, for one render: a Dashboard effect then threw "reading
    // 'setDeviceMarks'" (2.496.784). Inside, the window and document listeners
    // are gone, the render loop is stopped, and `scene.dispose()` has cleared
    // onPointerObservable (scene.js:4310), so no input arrives either. A call
    // on the raw manager reaching here is a bug in BabylonCanvas, and a loud one.
    //
    // Mapped over `keyof SceneManager` rather than a list of strings, so
    // renaming a field is a compile error here instead of a silently missed
    // reference that quietly restores the leak.
    const shell = this as unknown as {
      -readonly [K in keyof SceneManager]: SceneManager[K] | null;
    };
    shell.engine = null;
    shell.scene = null;
    shell.camera = null;
    shell.overview = null;
    shell.sun = null;
    shell.sky = null;
    shell.floors = null;
    shell.pick = null;
    shell.visuals = null;
    shell.renderFx = null;
    // Private, and mutable already — no cast needed, but the same reasoning.
    // `canvas` is a DOM element React has just detached: holding it here is a
    // detached-DOM leak on top of the scene one.
    this.nightSky = null as unknown as NightSky;
    this.hemi = null as unknown as HemisphericLight;
    this.config = null as unknown as AppConfig;
    (this as unknown as { canvas: HTMLCanvasElement | null }).canvas = null;
    this.resizeObserver = null;
    this.themeObserver = null;
  }
}
