// src/babylon/EntityVisuals.ts
// Reflect HA entity states onto their 3D meshes. Driven imperatively by
// HAStateStore.subscribeAll (NOT React), then requests a render frame.
//
// Visual feedback per entity type (all driven by the binding's resolved type,
// which is editable in the Config Editor):
//   light         -> the bound object glows AND a real PointLight illuminates
//                    the room; colour follows hs/kelvin, intensity follows
//                    brightness, off = dark.
//   fan           -> no tint: its blades turn while on (fanRigs).
//   lock          -> its status colour (red locked, green unlocked, amber
//                    breathing when it needs attention) diffuse+emissive tint
//                    (skipped on a pose mesh — see below, its pose already
//                    shows the state).
//   switch/media  -> emissive "active" tint when on/playing.
//   binary_sensor -> pulsing in its status colour while on (a detection, a leak),
//                    skipped on a pose mesh for the same reason lock's tint
//                    is.
//
// POSE SWAP (mesh variants) — ONE rule, every entity type, no exceptions:
//   OPT-IN: if an object was authored as 2+ alternate meshes named
//   "<entity_id>__<word>" (see EntityMap.extractVariantSuffix), the one
//   matching live state is shown and the rest hidden. A villa with just the
//   plain, unsuffixed mesh is unaffected — that mesh stays visible always,
//   exactly as if this didn't exist.
//
//   The word is simply the entity's LIVE STATE, sanitised the same way a mesh
//   suffix is parsed (lowercased, non-alphanumerics stripped —
//   sanitizeVariantWord), so "__on"/"__off" for a switch or binary_sensor,
//   "__open"/"__closed" for a cover, "__locked"/"__unlocked" for a lock,
//   "__clean"/"__dirty" for a pool sensor, one pose per value for any
//   enum-like sensor. There is NO per-type vocabulary and no translation
//   table: what HA reports is what you name the mesh.
//
//   "half" is the single VIRTUAL word — no HA state string produces it — and
//   it is available to EVERY type, not just cover: an entity is "part-way"
//   when a numeric level attribute (current_position / brightness /
//   percentage / volume_level) sits between its extremes, or when its state
//   is transitional (opening/closing/locking/…). So "cover.x__half" and
//   "light.y__half" mean the same thing through the same code.
//
//   A state nobody authored a mesh for — including "unavailable"/"unknown"
//   and a lock's "jammed" — resolves to the LOWEST-ranked authored pose (see
//   WORD_RANK), i.e. the rest/off/closed/locked one. That one rule replaces
//   every previous per-type fail-safe.
//
//   See desiredVariantWord / orderVariantWords / applyStateNamedVariant.

import type { Observer } from "@babylonjs/core/Misc/observable";
import { FrameClock } from "./frameClock";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { sliceChanged } from "./entityMapDiff";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Vector3, Matrix } from "@babylonjs/core/Maths/math.vector";
import type { Viewport } from "@babylonjs/core/Maths/math.viewport";
// Type-only: annotates the viewport cullLabels already computes and passes to
// Vector3.ProjectToRef. A `import type` adds no runtime import, so it cannot
// disturb the side-effect import discipline this file depends on elsewhere.
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Material } from "@babylonjs/core/Materials/material";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Ray } from "@babylonjs/core/Culling/ray";
import type { Scene } from "@babylonjs/core/scene";
import { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle";
import { TextBlock } from "@babylonjs/gui/2D/controls/textBlock";
import { StackPanel } from "@babylonjs/gui/2D/controls/stackPanel";
import { Image } from "@babylonjs/gui/2D/controls/image";
import { Control } from "@babylonjs/gui/2D/controls/control";
import type { AppConfig } from "@/config/AppConfig";
import { roomKey } from "@/config/roomKey";
import { MAP_Z } from "./hitResolution";
import {
  motionChanges, motionLit, motionRoutingOf, NOTHING_LIT, type MotionLit, type MotionRouting, type MotionSource,
} from "./motionRouting";
import {
  badgeMetricsFor, detectPointerClass, observePointerClass, type BadgeMetrics, type PointerClass,
  CHIP_MAX_VIEWPORT_FRACTION, CARD_MAX_VIEWPORT_FRACTION,
  snapToZoomLattice, CHIP_COUNT_INSET_PX,
} from "./badgeMetrics";
import {
  viewBasis, VIEW_BASIS_STEPS,
  type ViewBasis, type ProjectionMode,
} from "./badgeProjection";
import {
  markContacts, createPlacementScratch,
  type PlacementItem, type PlacementScratch, type PlacementStats,
} from "./badgePlacement";
import { clampIconScale } from "@/config/AppConfig";
import type { HassEntity } from "@/types/ha.types";
import type { Category, EntityMapping, EntityType } from "@/types/scene.types";
import { resolveMeshToMapping, extractVariantSuffix, hasVariantSuffix, deviceTypeOf } from "@/config/EntityMap";
import { groupMemberIds, groupForPrimary } from "@/config/deviceGroups";
import { categorySurface } from "@/config/EntityCategories";
import { badgeSubject, deviceBadge } from "@/utils/deviceBadge";
import { accessSubject, admits, mapShows, type AccessSubject, type MapFilter } from "@/auth/deviceAccess";
import {
  deviceLook, onOrInTrouble, isUrgent, lookMarks, mapLookSource, meshLookFor, NO_MARKS, sameMarks,
  type DeviceMarks, type LookSource,
} from "@/utils/deviceActivity";
import { lampLook } from "@/utils/lampLook";
import { compactValue } from "@/utils/entityValue";
import { badgeBox, dropTouchingValues, valuesWithText } from "./badgeBox";
import { buildCardBadge, growGroupCard, placeGroupCard, setValueParts } from "./badgeControls";
import { valueAdvanceEm } from "./valueAdvance";
import { phantomEntity } from "@/utils/phantomEntity";
import { channelEnabled, debugCopyButton, tapDebug } from "@/utils/tapDebug";
import { report as reportTelemetry } from "@/utils/telemetry";
import { debugFlagEnabled } from "@/utils/devLog";
import { beginSpan } from "@/utils/perfSpans";
import { boundsXZ } from "@/utils/geometry";
import { RoomHighlight } from "./RoomHighlight";
import { CameraBeams, type BeamSource } from "./CameraBeams";
import { blocksCameraBeam, isResolvedCeiling, isHelperMesh } from "./meshRoles";
import { Storeys } from "./storeys";
import { FloorProbe } from "./floorProbe";
import { isSlantedLine, stripExtent } from "./meshUnits";
import type { LightReading } from "./lightPoolSet";
import { OcclusionSweep, owesLayout } from "./occlusionSweep";
import { BadgeFrame, drawnThisPass } from "./badgeFrame";
import { LayoutGate } from "./layoutGate";
import { WalkerView, walkExemptRooms } from "./walkerView";
import { chipLineCell, chipTabZone, drawnLayout, type RoomChip } from "./roomChips";
import { cameraPose, poseMoved } from "./cameraPose";
import { groupCardModel, roomChipModel, summaryFrameState, type SummaryFrame } from "./summaryLook";
import { rungAt, referenceDepthAt, iconZoomAt, cssExtent } from "./badgeScale";
import { solveRoomZoom } from "./roomZoomSolver";
import { RoomFocus } from "./roomFocus";
import { PlacementCheck } from "./placementCheck";
import { PlacementTelemetry, passSnapshot, placementReport, type PlacementReport } from "./placementReport";
import { fanAxle, FanRigs } from "./fanRigs";
import { fanTurnSpeed, isCeilingFan } from "./fanSpin";
import { LIGHT_POOL_RADIUS } from "./lightPlacement";
import {
  PlacementPass, GROUP_OVERLAP_ALLOW_WIDTHS, BADGE_PLACEMENT, cardOf as passCardOf, cellMax, drawnCells,
  roomOfEntity, placementItems as passItems, glassScratch, viewportBudget, cellCapFor, drawableMaxOf,
  summaryMetricsOf, perCardCapFor,
  type ShownLabel, type PendingEntityGroup, type PlacementFrame, type CardShapeInput, type PassClearance,
} from "./placementPass";
import { glyphDrawPx, glyphBakePx, glyphScaleFor, type GlassClearance } from "./badgeLayout";
import type { FrameRequests } from "./frameScheduler";
import { askFrames, badgeChange, ObjectLooks, type BadgePaint } from "./drawnChange";
import { badgeImage, PICTURE_SCALE } from "./badgeIcons";
import { applyBadgeFrame, badgeRing, badgeBakePx, BADGE_INSET_CARD, BADGE_CORNER_FRACTION, NO_RING } from "./badgeLook";
import { DashableRectangle } from "./dashableRectangle";
import { badgeText, countBadgeImage, tabBadgeImage } from "./badgeText";
import { badgeShadow } from "./badgeShadow";
import { groupValueText } from "./badgeValueText";
import { cameraFrame } from "./cameraFrame";
import {
  cardLift, MAX_TOTAL_CHIPS,
  type CardArrangement,
} from "./badgeCard";
import { iconKeyFor } from "./badgeIconKeys";
import { healthPill, STATUS_COLOR3 } from "./colors";
import { COSMETIC_MAPPING_FIELDS, type EntityMapDelta } from "./entityMapDiff";
// Pose-word resolution (which "__<word>" mesh variant a live state asks for)
// — pure logic, extracted to keep this file to the things that actually touch
// the scene. See meshVariants.ts for the vocabulary rules themselves.
import {
  pickNearestVariant, desiredVariantWord, orderVariantWords, badgeMeshes, NO_BADGE_WORD,
} from "./meshVariants";
// Pure label/chip overlap geometry — see labelLayout.ts.
import { chipTextMetricsOf, type ChipTextMetrics } from "./labelLayout";
import { screenViewOf } from "./screenView";
import type { ScreenRect } from "./chipPlace";
// Babylon prototype patches this module depends on — see babylonSideEffects.
import { BulbSet, WARM_GLOW, STRIP_MIN_LENGTH, isLampPiece, type BulbReading } from "./bulbSet";
import { lightingModeFor, type LightingMode } from "./lightingMode";
import "./babylonSideEffects";
import { onActiveFloor, stampedFloor } from "./floorOf";
import { ClickableGlow } from "./clickableGlow";
import type { Node } from "@babylonjs/core/node";
import { deviceRoom } from "@/config/devicePlace";
import { isDomain } from "@/utils/entityDomain";
import { isOffline } from "@/utils/deviceHealth";

// Baseline emissive for an UNWIRED light marker (no HA state yet). SweetHome
// ceiling spots / LED strips export as small placeholder spheres; at the old
// 0.18 they were almost invisible — especially the clustered ones (Bedroom 1
// ceiling, the living-room LED strips) where 12 faint 10 cm dots at the ceiling
// read as "missing". Lifted so every fixture reads as a real object before it's
// wired; applyToMesh still overrides this from live HA state (on = bright, off
// = black).
const LIGHT_BASELINE_GLOW = 0.5;
// Strips — what counts as one, and why its light is lowered: bulbSet.ts.

/**
 * Every `PLACEMENT:` assertion, on the `place` channel — one call so sixteen
 * sites cannot drift apart, and so the whole family is muted or restored by one
 * word (`?debug=place`). It is muted by default since 2.436.0: the grouping tier
 * is settled, and these lines plus the solver's `pair` detail were ~95% of a
 * capture, drowning the question the capture was actually taken to answer.
 *
 * ⚠️ Muted, NOT deleted — see MUTED_BY_DEFAULT in tapDebug.ts. These are the
 * only guard against a badge silently disappearing, and the banner on every
 * capture names them so a silent tier cannot be misread as a clean one.
 */
function placeDebug(msg: string): void {
  tapDebug(msg, "place");
}

// ── First-person wall occlusion (see refreshWallOcclusion) ──────────────────
/**
 * How long a settled pass may spend casting, before it stops and leaves the
 * rest of the sweep to the next frame.
 *
 * ⚠️ A TIME budget, because a RAY-COUNT budget is a budget in the wrong unit —
 * and that mistake shipped. An owner capture measured the same eight rays at
 * 7 ms in one pose and 121 ms in another: a baked villa's structure is ~150
 * material primitives per storey whose bounding boxes each span the whole
 * building, so nothing is rejected cheaply and a ray that hits nothing is the
 * most expensive kind. A count that is affordable in a corridor is four dropped
 * frames looking down the hall. Milliseconds are the same everywhere.
 *
 * Only ever spent while the camera is STILL (see refreshWallOcclusion), so this
 * is not competing with a frame anyone is watching move.
 */
const OCCLUSION_MS_BUDGET = 8;
const OCCLUSION_MS_COARSE = 4;
/** How long the eye must hold still before the sweep resumes. Long enough that
 *  a walk of many small steps never triggers it, short enough that stopping to
 *  look at something settles before you have finished looking. */
const OCCLUSION_SETTLE_MS = 250;
/** Devices closer than this are in the room with you by definition — testing
 *  them buys nothing and a very short ray is the one most likely to clip the
 *  surface the device is mounted on. */
const OCCLUSION_NEAR_M = 1.2;
/** How far short of the anchor the ray stops. A device is normally mounted ON
 *  a wall or under a ceiling, so a ray that reaches its anchor ends inside that
 *  surface and reports the device as occluded by the thing it is attached to. */
const OCCLUSION_SLACK_M = 0.10;   // aimed at the device's centre (occlusionSweep `ty`): measured 93 → 1 hidden devices drawn
/** One-word revert for the whole first-person wall cull, in the style of
 *  `BADGE_PLACEMENT` / `CHIP_COLLISION` — the fastest way to bisect a "it feels
 *  laggier since" report against the tier that was added with it. */
const WALL_OCCLUSION = true;
/** How often the `walk:` cost line is printed. Two seconds is long enough that
 *  a walk across the villa is a handful of lines rather than a wall of them,
 *  and short enough that a capture of a lag complaint contains several. */
const WALK_REPORT_MS = 2000;
// SweetHome's Led Line asset is modelled just 1 cm wide (and 3 cm tall) — from
// almost any camera angle/distance that's under a pixel on screen, so the
// rasteriser only lights a handful of scattered sub-pixel samples along its
// 2.5-3 m length. WHICH samples survive depends on the exact camera position,
// so the visible line looks patchy and seems to shift/break up as the camera
// moves — this is the actual mechanism behind "the light beams changing based
// on camera position", not the dynamic PointLight (fixed in v2.4.73, didn't
// help because it was never the cause). Fix at the geometry: thicken the
// mesh's thinnest axis to a minimum so it always covers several pixels.
const MIN_STRIP_THICKNESS = 0.06; // metres (6 cm) — still reads as a slim cove strip
// The Led Line asset's baked material ("LedLineSource") is a bright, near-white
// self-lit surface — meant to look like a light source in SweetHome's OWN
// renderer. While the filament was sub-pixel-thin (the bug just fixed above)
// that base colour never mattered; now that inflateThinStrip gives it real
// ~6cm geometry, that same bright base reads as a solid glossy white tube
// whenever the light is OFF (the state only ever overrides the EMISSIVE
// channel for on/off, never this base colour). Applied ONLY to meshes
// inflateThinStrip actually inflates (the genuine filament pieces), so real
// fixture geometry (lamp bodies, housings with their own baked look) keeps
// its authored material.
//
// The colour is deliberately a soft plaster-grey, NOT a dark "housing" tone:
// a dark strip against white ceilings/walls is maximal contrast — from the
// overview it printed as bold black frames above the beds, worse than the
// white tube it replaced. Off, the filament is not drawn at all (BulbSet's
// stand-ins); the colour is what lies under its glow while on.
const LED_HOUSING_COLOR = new Color3(0.8, 0.79, 0.77);
// The inflated ~6cm bar is sized for the ON state, where the emissive core
// needs several on-screen pixels to read as one continuous line.
// A rectangular LED cove (dining-table/sofa perimeter) is built from 4
// separate straight strip pieces (top/bottom/left/right), one per side. Their
// authored endpoints don't always reach far enough to overlap at the
// corners — confirmed straight from the .sh3d source coordinates (not a
// camera-angle or occlusion effect): the sofa rectangle's top-right corner
// has the top piece ending at y≈654.05 while the right piece only starts at
// y≈654.84, a real ~0.8cm gap baked into the model. There's no emissive
// geometry in that gap, so it reads as a hard, camera-angle-
// INDEPENDENT "cut" in the line — easy to mistake for the nearby furniture
// blocking it, when nothing is actually occluding anything. Stretch every
// strip mesh belonging to a multi-piece light entity past its own modelled
// endpoints by this margin (safely bigger than the largest gap measured
// above) so adjacent pieces always overlap at their shared corner. Skipped
// for single-mesh light entities — there's no joint to close, and no camera
// angle where this could look wrong (the extension is a fixed absolute
// distance, not a scale, so it can't blow up — same lesson as
// inflateThinStrip's earlier bug).
const STRIP_JOINT_EXTENSION = 0.02; // metres (2 cm) past each modelled endpoint
// Climate-running outline: painted with the blue "clickable" glow, by the one
// painter of those mesh fields (clickableGlow.ts). Always on while the
// thermostat is running, whatever the Clickable Glow setting: a live status
// signal, not a discoverability hint. Its colour is its window's status
// (applyClimateOutline).
// World-space clearance added above a mesh-bound entity's bounding-box top when
// placing its state-label anchor, so the badge floats just clear of the
// geometry instead of sitting flush on it.
const LABEL_ANCHOR_MARGIN = 0.12;

/** How far a room chip may move ON SCREEN between frames before watchChipJump
 *  calls it a teleport. GUI pixels, and well above anything the camera drifting
 *  produces per frame while comfortably under the ~1385px the report showed —
 *  a chip that genuinely follows its room never travels this far in one frame
 *  unless the camera is being flung, which is not what is being debugged. */
const CHIP_JUMP_SCREEN_PX = 120;

/** How many RENDERED frames traceWake reports after the tab wakes. Enough to
 *  cover the second or so the reported jump is visible for, and small enough
 *  that the trace cannot bury the rest of a capture. */
const WAKE_TRACE_FRAMES = 40;
// Every badge DIMENSION now lives in badgeMetrics.ts, in CSS pixels, chosen by
// pointer class — including the container height, the value pill, the badge
// diameter and the card block that used to sit below. They were literals here
// and they were in RENDER pixels, so "44px, the app-wide --touch-min, because
// this is a wall tablet operated standing up by someone who has never seen it
// before" painted 22 CSS px on that tablet. That file's header has the full
// account; what matters here is that a dimension may no longer be written down
// in this one, or the two spaces drift apart again.

// Every piece of text this file draws is created by badgeText() — the font
// stack, the weight, the centring and the optical correction all live there,
// because five properties had to be set on each of four TextBlocks and one of
// them (resizeToFit) had quietly drifted apart between them. `new TextBlock`
// does not belong in this file; see badgeText.ts for the whole argument.

// The app-wide --touch-min (styles.css), in CSS px. pickBadgeAt expands a
// badge's hit area up to this whenever the PAINTED badge is smaller — which
// is the whole point of letting a fine pointer have a smaller badge. Flat,
// because the target must not shrink with the paint on any pointer. It never
// decides grouping: badges group only when what is drawn would overlap.
const TOUCH_MIN_CSS_PX = 44;
// Unit offsets for pickBadgeAt's two sampling rings: the exact hit, then 8
// directions at half slop, then the same 8 at full slop. Flat [cos,sin,...]
// pairs so a tap allocates nothing at all.
const TAP_RING_UNIT: readonly number[] = (() => {
  const out: number[] = [0, 0];
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < 8; k++) {
      const a = (Math.PI / 4) * k;
      out.push(Math.cos(a), Math.sin(a));
    }
  }
  return out;
})();

// ── "card" badge style (config.badgeStyle==="card") — a horizontal category-
// coloured card with an icon chip + value, instead of the classic vertical
// squircle+pill. Both are the SAME LabelControls (container/badge/glyph/
// valueWrap/valueText), just arranged differently; `badge` stays the single
// tappable region (badgeContaining hit-tests it), so pickBadgeAt is unchanged.
// The card is filled from categorySurface's state-driven colour (neutral by
// default, category- or danger-tinted only when active/alerting — see
// VESTA-DESIGN.md §0), carrying the baked squircle icon (badgeImageDataUrl,
// whose glyph stroke matches that same state) and white text.
// The CLASSIC style's value pill is a dark stadium of its own, so its text is
// fixed white regardless of theme. The CARD style has no such backing — its
// text sits directly on the badge surface, which is now neutral and
// theme-driven (see categorySurface), so a fixed white there is white-on-white
// in the light theme. Card text takes the surface's own glyph colour instead;
// this constant is only the classic pill's.
const PILL_TEXT = "#f8fafc";


/**
 * Badge layout: EVERY visible badge sits at a fixed pixel offset directly
 * above its own anchor — never nudged, never resized to dodge a neighbour.
 * That offset is a pure function of (anchor projection, icon scale): with
 * the camera and scale held still it is bit-for-bit identical every frame,
 * and with the camera orbiting it moves ONLY because the anchor's own screen
 * projection moved, exactly like every other object glued to the 3D scene.
 * A device's badge is therefore always in the same place relative to that
 * device — the whole point being that a user builds finger memory for where
 * a given device's badge lives and that memory is never invalidated by
 * rotating the view.
 *
 * An earlier design instead nudged colliding badges apart with a force
 * relaxation. That solver is only stable while a non-overlapping layout for the exact
 * current badge set actually EXISTS. Zoomed out far enough, or from certain
 * angles, it doesn't: the solver never converges, and — because "which axis
 * has least penetration" and "which way do I push" are knife-edge branches
 * whose flips cascade through the whole cluster — lands in a completely
 * different equilibrium on every frame, or drifts continuously as the
 * camera orbits and neighbours' positions shift. On a moving camera that
 * reads as badges "dancing" (reported from the field, twice, with screen
 * recordings, even after capping the nudge distance). Any amount of
 * per-badge nudging reintroduces some version of this, so badges now use
 * NONE at all.
 *
 * What used to be solved by nudging-then-dropping is solved instead by
 * grouping: when a room's own badges collide with anything on screen (each
 * other, or a neighbouring room's), ALL of that room's currently-visible
 * badges hide together and one room-cluster chip (updateClusters) takes
 * their place, anchored at the room's world-space centroid — a fixed 3D
 * point, so the chip is exactly as stable as the badges are. A room with
 * room to breathe keeps every one of its badges pinned at their exact
 * anchors; only a genuinely crowded room gives way to its chip.
 *
 * There is no hysteresis on that transition, and there must never be — the
 * next block explains why the flicker it was once added to damp is a symptom
 * of screen-space grouping rather than a thing to be damped.
 */
/**
 * Grouping thresholds. The ONE decision they govern: when a room's own badges
 * give way to that room's cluster chip.
 *
 * ── Why this is NOT measured in true perspective screen space ─────────────
 *
 * Every previous version tested whether badges overlapped in the renderer's
 * own projection. That is the intuitive test, and it is the reason two
 * separate field bugs kept coming back, because it is a function of the whole
 * camera pose — POSITION included:
 *
 *   - Panning/orbiting silently re-grouped rooms, since the projected gap
 *     between two fixed 3D points changes with viewing angle.
 *   - Worse, returning to the EXACT view you started from did not restore
 *     the state you started with, because the enter/exit hysteresis that
 *     stopped the resulting flicker made grouping depend on the PATH taken,
 *     not just the destination. Reported verbatim: badges group while
 *     sliding the camera, then stay grouped once you slide back.
 *
 * Hysteresis cannot fix that — it IS that. Path-dependence is what
 * hysteresis means. So the fix is to remove the need for it: make grouping
 * a pure function of inputs that DON'T change when the camera merely moves.
 *
 * This is exactly what every serious map engine does (Google/Apple Maps,
 * Mapbox's Supercluster, Google Earth): markers are clustered in geographic
 * space against a radius derived from the ZOOM LEVEL alone. Panning and
 * rotating a map never re-cluster it; only zooming does, and zooming back
 * out reproduces precisely the clusters you had before. That is the
 * behaviour being asked for here, arrived at for the same reason.
 *
 * So: badges are grouped by their distance ON THE VIEW PLANE — their world
 * anchors ORTHOGRAPHICALLY projected through the camera's quantised view
 * direction and quantised zoom, in the same GUI pixels the badge is drawn in
 * (babylon/badgeProjection). Camera POSITION cannot influence it at all,
 * because an orthographic projection of a difference vector is invariant to
 * it: panning and dollying regroup nothing. Zoom and view direction can, and
 * both do so reversibly. No hysteresis anywhere, so the same view always
 * renders the same way.
 *
 * Between 2.114.0 and 2.286.0 this was a WORLD distance with only the vertical
 * axis foreshortened, and it was measurably wrong: it credited the depth axis —
 * horizontal, running along the view — with up to 5.9x the separation the view
 * actually draws, and could not express the case where depth and height cancel
 * onto the same screen axis. Measured on hardware in 2.286.0, overlapping drawn
 * badges went from zero near top-down to 5 on a laptop and 20-30 on a phone as
 * the camera approached horizontal. badgeProjection has the derivation.
 *
 * Until 2.114.0 this was the GROUND PLANE only (X/Z), on the reasoning that a
 * villa is a floor plan so ground distance proxies on-screen separation. It
 * does — for two devices at similar heights. It fails where mounting heights
 * differ by metres: a ceiling fan and the table lamp under it are the SAME
 * POINT on the ground plane, so they grouped, while the full 3D projection
 * that DRAWS them put them far apart on screen. Height is now part of the
 * distance. Note what did NOT change: the inputs are still anchor positions
 * and zoom, both independent of where the camera is looking from, so the
 * screen-space coupling that six earlier attempts died on is still absent.
 *
 * ── What may move a badge: NOTHING (2.206.0) ─────────────────────────────
 * A badge sits on its anchor's projection, or it is not drawn. 2.175.0 did
 * allow one exception — a pile opened out onto a ring — on the reasoning that
 * reshuffling rather than movement was the real fault, and that a ring seated
 * by world bearing could not reshuffle. That reasoning was wrong for a reason
 * it did not anticipate, and the ring is gone. See the "A BADGE NEVER MOVES"
 * block in cullLabels for what it was and why no budget above zero survives.
 */
// BADGE_PLACEMENT (the placement kill switch) lives with the pass: placementPass.ts.

/**
 * ⚠️ VERTICAL_FORESHORTEN_STEPS lived here and is GONE (2.287.0). It quantised
 * the COSINE of the tilt into 8 steps, and it was only half a correction: it
 * foreshortened world HEIGHT and left world DEPTH — the horizontal axis running
 * ALONG the view — credited at full length, which at this camera's shallowest
 * tilt is 5.9x more separation than the view actually draws. Placement now
 * projects onto the view plane instead (see babylon/badgeProjection, which
 * carries the derivation, the hardware measurements that graded the bug by
 * tilt, and the trap waiting for anyone tempted to reinstate the old constant).
 *
 * The kill switch for that whole change. `"world3d"` restores the pre-2.287.0
 * geometry — depth at full length on its own axis, height foreshortened, added
 * in quadrature — everywhere, including the orbit camera.
 *
 * BADGE_PLACEMENT does NOT protect against the projection: legacy mode still
 * calls `conflicts`, and what changed is the space `conflicts` measures in. A
 * subsystem with six failed rewrites behind it does not land its seventh
 * without a one-word revert of its own.
 *
 * The `as` cast is load-bearing under noUnusedLocals — it keeps the other arm
 * of the union reachable to the type checker. Do not "clean it up".
 */
const VIEW_METRIC = "plane" as ProjectionMode;

/** Reused, because getDirectionToRef takes the local axis by reference. */
const CAMERA_LOCAL_FORWARD = new Vector3(0, 0, 1);
/*
 * The minimum clear gap between two badges' drawn footprints now lives in
 * badgeMetrics as `minGapPx` — it is a badge DIMENSION, and keeping it here
 * while the rest moved is how the two spaces drifted apart in the first place.
 * It is a GAP, not an overlap tolerance (see GROUP_OVERLAP_ALLOW_WIDTHS): two
 * badges that merely kiss are legible but read as a smudge from across a room,
 * which is the distance this app is used at.
 */
/* The room chip's and entity group's geometry is DERIVED from the badge's —
 * see EntityVisuals.summaryMetrics. They used to be independent constants here
 * (30px tall, 15px text, floored at their own 0.8 scale) and drifted, drawing
 * a summary noticeably larger than the badges it stood in for. */
/** Neutral slate — NOT the app's own sky-blue accent (tried first: read as
 *  belonging to the Energy category, whose active-state hue is that same
 *  blue — see categoryColor("energy") — a room summary shouldn't look like a device
 *  category), and lighter than the translucent near-black tried before that
 *  (read as "just black" at a glance). Deliberately outside every category
 *  hue (green/orange/pink/gold/blue) so a chip reads as UI chrome — a
 *  navigation affordance, not a device — rather than any category's badge. */
const CLUSTER_BG_COLOR = "#475569"; // until the first pass paints the idle badge's surface (renderChips)
/**
 * ── The summaries are ONE family, built from ONE unit ────────────────────
 * A summary is never given a size of its own. Every dimension of the room
 * chip, the count badge and the pictogram card is derived from
 * summaryMetrics(), whose unit IS the badge being replaced: the chip is one
 * unit tall and as wide as the name it prints, the count badge is one unit
 * square, and a card is an integer number of units on each axis (badgeCard's
 * `cols` x `rows`, capped at 2x2). A card's edge margin and the gap between
 * its chips both fall out of `cardIconFraction`, so they cannot disagree with
 * each other or with the badge.
 *
 * The rule that has to hold is DERIVATION FROM ONE UNIT, not literal equality
 * of size — the chip has always been a variable-width pill, and both recorded
 * regressions were failures of derivation rather than of squareness:
 *
 *   * the group once shipped at the 44px badge size against the chip's 30px,
 *     putting a group half again as tall as the chip beside it;
 *   * then both sat on their own 30px/15px constants and their own 0.8 scale
 *     floor while badges moved to CSS pixels and a 0.7 far-zoom cap, so a
 *     summary was drawn visibly larger than the badges it stood in for.
 *
 * The second ROW a 3-4 device card takes is bought explicitly and bounded in
 * badgeCard; anything wanting a third has to justify it at that constant
 * rather than inherit it, which is exactly what 2.261.0 did before it painted
 * a card the full width of the screen.
 *
 * ── What the extra row costs, stated rather than hidden ──────────────────
 * A card is anchored bottom-edge-on-anchor like a badge, so a two-row card
 * reaches TWO badge-heights above its anchor — while placeEntityGroups still
 * measures it against badges as a disc of half a unit centred on that anchor
 * (deliberately: see `fits`). It can therefore be drawn over a badge belonging
 * to another pile. SceneManager's tap and long-press paths both ask the badges
 * before answering for a card cell that is empty, so a covered badge is still
 * reachable; nothing makes it un-covered.
 *
 * The remaining differences are shape and content, and both carry meaning: a
 * group is a SQUIRCLE (it stands in for squircle badges, at a badge's own
 * corner rounding) holding pictograms or a count, the chip is a PILL (it names
 * a place) holding a room name. Not a category colour either way — CLAUDE.md
 * reserves the category hues for categories, and a summary covers several.
 */
// Character-advance estimates for text this file has to MEASURE before Babylon
// has laid it out live in `labelLayout.chipWidthPx`, whose docstring explains
// why an estimate is the right answer here. The per-style values used by
// labelBoxes travel with the rest of the badge geometry — see badgeMetrics.


// Status/enum SENSOR states (a text sensor like an AP's connectivity state).
// NOMINAL = "all good, nothing to report" — its value is hidden (the badge is
// neutral by default, so "Connected" is just clutter). ALERT states (which
// drive the badge ring — resolved through `statusKeyFor`, the one status
// table the Map-colours legend documents) are the mirror image: their value stays
// SHOWN, so a real change is never silently swallowed. An unrecognised enum
// value (e.g. a weather "sunny") is neither: it's shown, un-ringed, as before.
// ⚠️ THE TABLE ITSELF NOW LIVES IN `utils/entityValue.ts` (exported as
// SENSOR_NOMINAL_STATES) so the badge and the panels cannot drift apart on
// which statuses count as "nothing to report".

// Pulse animation speed in radians per second (was 0.06 per frame at ~60 fps).
// Advanced by real elapsed time so the alert pulse breathes at the same rate on
// a 60 Hz tablet and a 120 Hz phone.
const PULSE_RAD_PER_SEC = 3.6;
/** How faint an urgent badge gets at the bottom of its breath (animatePulse): still plainly there, never gone. */
const BADGE_PULSE_MIN = 0.45;


/** Bucket name for badges whose entity has no room configured — they still
 *  cluster together rather than each becoming its own singleton chip. */

/** What the `walk:` line reports about the ceiling — see setCeilingState. */
export interface CeilingState {
  enabled: number;
  visible: number;
  /** Meshes the LAST FRAME actually submitted — Babylon's answer, not ours. */
  active: number;
  /** Height of the ceiling directly over the eye, or null for open sky. */
  above: number | null;
  /** Horizontal distance to the nearest ceiling panel. Metres means the model
   *  ships none here; centimetres would mean one is misplaced. */
  near: number | null;
  at: { x: number; y: number; z: number };
}

export interface LabelControls {
  container: StackPanel;
  /** Draws the card's border in EVERY state, dashed included — one mechanism. */
  badge: DashableRectangle;
  glyph: Image;
  valueWrap: Rectangle;
  /** The card style's icon-to-value gap, as a sized control rather than padding
   *  (see its construction). Null for the classic style, whose value is a pill
   *  BELOW the badge with no gap to hold. Toggled only through
   *  `setValueVisible`, because a gap to a hidden value is dead width. */
  valueSpacer: Rectangle | null;
  /** The card style's margin to the RIGHT of the value, the counterpart of
   *  `valueSpacer`. Null for the classic style. Toggled only through
   *  `setValueVisible` — see there. */
  valueTail: Rectangle | null;
  /** The card style's two left margins: `padl` beside a value, `barePad` (the
   *  same number as the right margin) on a bare icon — see
   *  badgeCard.cardStruts. Toggled only through `setValueVisible`. Null for
   *  the classic style. */
  padL: Rectangle | null;
  barePad: Rectangle | null;
  valueText: TextBlock;
  anchor: TransformNode;
  type: EntityType;
  category: Category;
  /** The device as the one rule judges it (auth/deviceAccess.accessSubject): kept with the label, as `category` is,
   *  so the cull asks the rule without re-reading the entity map. */
  access: AccessSubject;
  /** What Only on keeps, at its last paint (deviceActivity.onOrInTrouble, the answer mapShows reads: on, its linked entity
   *  on, or in trouble): while it is pressed, a change shows or hides its badge, so it is an input of the layout
   *  (updateLabel). */
  onlyOnKeeps?: boolean;
}

/** One room's collapsed stand-in, shown only in the "clusters" band. Its
 *  node sits at the world-space centroid of the room's badge anchors — a
 *  fixed point, which is what makes the chip immune to the jitter that
 *  motivated all of this. The device count renders as its own small red
 *  pill (countBadge, a baked picture) rather than being folded into the room-name
 *  text — the same "small red pill for a count" convention the HUD's
 *  unavailable-devices/facility icons use (DOM's .icon-btn-count); see
 *  utils/countBadge.ts for the one piece of that actually shareable across
 *  a DOM icon and a Babylon GUI chip (a canvas control can't consume CSS). */
interface ClusterControls {
  /** roomKey() of the chip — this.clusters' key. */
  key: string;
  container: Rectangle;
  /** One per printed line — one room each (summaryLook.roomChipModel's
   *  `lines`). Grow-only pool, like a group card's chips: lines past the
   *  current count are hidden, never disposed. */
  lines: ChipLineControls[];
  /** What each live line stands for, in line order — the room a tap on that
   *  line names. */
  lineRooms: { room: string; entityIds: string[] }[];
  /** The line each drawn row shows, in row order (summaryLook.roomChipModel's
   *  `slots`): an index into lineRooms. */
  slots: number[];
  /** A folded chip's `+N` pill (an open one's "−") on its bottom border, and
   *  the larger invisible box a tap on it lands in (roomChips.chipTabZone).
   *  Their own controls on the layer, not the chip's children: the pill hangs
   *  outside the chip's box, which clips its children. */
  tab: Image;
  tabZone: Rectangle;
  node: TransformNode;
  entityIds: string[];
  /** The raw room name to show a person. The Map key is a roomKey(), which is
   *  normalised and must never reach the UI — see EntityVisuals.clusters. */
  displayName: string;
  /** Every room this chip stands for — one unless chips merged. */
  roomNames: string[];
}

/** One line of a room chip: the room's name, its count pill, and an invisible
 *  hit zone one line tall spanning the chip's width (the zones TILE the chip,
 *  so every tap on it names exactly one line). */
interface ChipLineControls {
  text: TextBlock;
  /** The count pill — a baked picture (badgeText.countBadgeImage). */
  count: Image;
  zone: Rectangle;
}

/** One entity group: several of a room's badges drawn as a single badge,
 *  because no ring inside the travel budget could separate them. Distinct
 *  from ClusterControls above — that one covers a WHOLE room and carries its
 *  name; this covers a SUBSET and draws one cell per device.
 *
 *  It used to be able to carry a COUNT instead of cells, and that field is
 *  gone (2.363.0) rather than merely unused: a control that exists is one a
 *  later edit can make visible again. */
interface EntityGroupControls {
  container: Rectangle;
  node: TransformNode;
  entityIds: string[];
  room: string;
  /** The visible card(s). The container itself is a transparent positioning
   *  HOST — these carry the surface, the ring, the rounding and the shadow, so
   *  a summary of five can draw a 2x2 beside a 1x1 with real space between
   *  them rather than one wide box. Grow-only, like the rest. */
  cards: Rectangle[];
  /** One device pictogram per drawn cell. Grow-only pool: a group's membership
   *  changes as devices come and go, and rebuilding controls on that boundary
   *  is a flicker with no upside. */
  chips: Image[];
  /** Invisible equal-width hit zones, one per chip — the strip's tap split.
   *  Children of the container, so Control.contains() resolves them through
   *  the same transform stack the drawn card uses, which is the only hit-test
   *  this file trusts (see pickBadgeAt). A chip's own box would be a meaner
   *  target than the card can afford to offer; the zones TILE, so every tap
   *  inside the card belongs to exactly one device. */
  zones: Rectangle[];
  /** Cells drawn this pass — never 0 for a live group (see badgeCard's
   *  `cells`). Also how many zones are live for hit-testing. */
  gridN: number;
}


/* The state ring's stroke lives in badgeMetrics (`ringThicknessPx`) — it is a
 * badge dimension and has to scale with the badge, because Babylon's Rectangle
 * insets its children by it and a fixed value costs a small card far more of
 * its icon than a large one. The card style needs an explicit border at all
 * (the classic badge bakes its ring into the glyph image), and Babylon GUI has
 * no dashed border, so the card's unavailable ring falls back to the same
 * solid stroke as active/alert — a small, deliberate degradation from the
 * classic badge's genuinely dashed one.
 */

export class EntityVisuals {
  private scene: Scene;
  private config: AppConfig;
  private readonly frames: FrameRequests;
  /** What each device's object last showed: a state that changes none of it asks for no frame (drawnChange.ts). */
  private readonly objectLooks = new ObjectLooks();
  private requestRender: () => void;
  private requestAnimationRender: () => void;
  /** performance.now() of the last animation step — see registerBeforeRender. */
  private readonly animClock = new FrameClock();
  /** Held so `dispose()` can detach them — see the registrations. */
  private onBeforeRender: (() => void) | null = null;
  private afterRenderObserver: Observer<Scene> | null = null;

  /** entity_id -> meshes (one entity can drive several meshes, e.g. curtains). */
  private byEntity = new Map<string, AbstractMesh[]>();

  /**
   * The mesh→entity index `indexMeshes` already built, read-only.
   *
   * Exposed for `SceneManager.calibrateRooms`, which was resolving all ~856
   * meshes a SECOND time through `resolveMeshToMapping` moments after this map
   * was filled — the measured cost of that duplicate pass was the single
   * longest block of the whole load (2.4s on the phone, 2.7s on an M1, which is
   * how it was identified: work that does not care about the hardware).
   */
  meshesByEntity(): ReadonlyMap<string, AbstractMesh[]> {
    return this.byEntity;
  }
  private mapping = new Map<string, EntityMapping>();
  /** entity_id -> variant word -> its mesh(es) — see desiredVariantWord/
   *  applyMeshVariant. ONLY meshes with a recognised "__<word>" pose suffix are
   *  registered here; an unsuffixed base mesh (e.g. a physical lock device) is
   *  never a pose and is left out entirely. So this has 2+ words only for an
   *  entity actually authored with alternate "__<variant>" meshes; a single
   *  authored pose gives exactly one word, and everything else (the common
   *  case) has no entry at all — applyMeshVariant treats <2 words as "nothing
   *  to toggle". */
  private meshVariants = new Map<string, Map<string, AbstractMesh[]>>();
  /** The meshes pulsing, each in its window's status colour (meshLookFor's `tone`), with its own scratch colour: the
   *  material keeps the Color3 it is given, so two pulses of different colours cannot share one. */
  private pulsing = new Map<AbstractMesh, { tone: Color3; now: Color3 }>();
  /** The badges that say "act now" (deviceActivity.isUrgent: an alarm, a critical device silent): their badge breathes on
   *  the pulse clock the meshes use (animatePulse), amber like their mark (owner, 2026-11-15: urgency is a pulse, never a
   *  colour). An open fault's amber "!" is still. */
  private urgentBadges = new Set<string>();
  /** The same urgent devices drawn as a cell of a group card (updateEntityGroups): the cell breathes like the lone
   *  badge would (owner, 2026-11-19: it stood still inside a group). Rebuilt every pass, so a pooled chip that now
   *  shows another device, or none, is whole again. */
  private urgentChips = new Set<Image>();
  /** A room chip's count pill (and a folded chip's `+N`) whose room says "act now" (summaryLook.roomHealth "alert": an
   *  alarm, a critical device silent): it breathes like the badges (owner, 2026-11-22, colour code rule 5: urgent
   *  pulses wherever it shows; it pulsed only in the room picker). An open fault's amber count is still. Rebuilt every
   *  renderChips pass. */
  private urgentCounts = new Set<Image>();
  /** The viewer asked for less motion: an urgent badge stays still, its amber mark says it. */
  private readonly reducedMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

  // ── Badge-layout frame budget (2.113.0) ──────────────────────────────────
  // cullLabels() runs from registerBeforeRender, i.e. on EVERY rendered frame,
  // and the render loop does NOT idle whenever anything is animating: a
  // spinning ceiling fan (animateFans) or a triggered alert (animatePulse)
  // each call requestRender() every frame, which re-arms the loop forever. A
  // villa with one fan left on therefore renders continuously for weeks — and
  // recomputed the entire badge layout, allocating several hundred objects per
  // frame, the whole time. That sustained garbage is the best candidate for
  // the ~37MB/hour idle drift autoReload.ts was written to paper over.
  //
  // Two defences, both here:
  //   1. SKIP the pass entirely when nothing that can move a badge has
  //      changed. A fan's blades spinning does not move its badge (the anchor
  //      deliberately sits on the fan's NON-rotating parent — see
  //      detachFanLabelAnchor) and a pulse only changes emissive colour, so
  //      neither has any effect on layout. The view-projection matrix is the
  //      honest test for "did anything about the camera change", covering
  //      pan/orbit/zoom/fov in one comparison; a dirty mark covers everything
  //      else (see markLayoutDirty's callers). Both in layoutGate.ts.
  //   2. When it DOES run, reuse the working arrays and their element objects
  //      instead of rebuilding them, so a genuine camera move costs CPU but
  //      not a fresh heap allocation per badge per frame.
  // The grouping ALGORITHM is untouched — same inputs, same world-space /
  // zoom-only decision, same outputs. Only allocation and scheduling change.
  /** The badge layout's gate — marking it asks for the frame that draws the mark (layoutGate.ts). */
  private readonly gate = new LayoutGate(() => this.requestRender());
  /** This pass's badges before grouping, pooled across frames (badgeFrame.ts: which take part, where, behind a
   *  wall, drawn — the wiring a check drives by value). */
  private readonly frame = new BadgeFrame();
  private boxesPool: { halfW: number; halfH: number; cy: number }[] = [];
  private boxes: { halfW: number; halfH: number; cy: number }[] = [];
  /** The placement pass's answer: does badge i (of this pass's `shown`) draw
   *  its value? Reused per frame, like the box buffers. */
  private valueShown: boolean[] = [];
  /** Scratch for Vector3.ProjectToRef — avoids a Vector3 per badge per frame. */
  private projTmp = new Vector3();
  /** Scratch for currentViewBasis()'s camera forward direction. */
  private camForward = new Vector3();
  /** Scratch for projectToView. Reused because it runs once per badge per
   *  layout pass and per rung of solveRoomZoomRadius's ~40-rung ladder. */

  /** Something that can change WHERE or WHETHER a badge draws has happened —
   *  recompute the layout on the next frame. Cheap and deliberately generous:
   *  a false positive costs one recomputed frame, a false negative leaves a
   *  badge visibly stale, so every caller that touches label content, the
   *  label set, scale, floor or category filtering calls this. */
  private markLayoutDirty(): void {
    this.gate.markDirty();   // and the frame that draws it (layoutGate.ts)
  }
  private pulseT = 0;

  /** Every bulb and every light it gives — its own glow and off-state
   *  transparency, PointLights, floor pools, the furniture light, the shadow
   *  maps, the slider and the storey rule: bulbSet.ts. */
  private bulbs!: BulbSet;
  /** Settings' Clickable Glow, the tap rule and a running climate device's outline: the one painter of a device
   *  mesh's outline and overlay (clickableGlow.ts), handed every input as it moves. */
  private readonly glow: ClickableGlow;
  /** Structural meshes (walls/floors/shell) that occlude entity-light shadows. */
  private shadowCasters: AbstractMesh[] = [];
  /** Fullscreen GUI layer for state labels. */
  private labelLayer: AdvancedDynamicTexture | null = null;
  private labels = new Map<string, LabelControls>();
  /** Per-entity invisible anchor node for mesh-bound labels, positioned at the
   *  entity's actual bounding-box top-centre (elevation + height combined),
   *  computed once from real geometry — see buildLabelAnchors(). Replaces
   *  linking straight to the mesh + a hand-tuned pixel offset, which put the
   *  badge at a fixed screen-space height regardless of how tall the asset
   *  actually was or how high up it sat. */
  private labelAnchors = new Map<string, TransformNode>();
  /** Anchor → device centre, per entity (buildLabelAnchors): the line of sight aims at the device (occlusionSweep `ty`). */
  private readonly sightDrop = new Map<string, number>();
  /** Entity → its plan room (walkExempt), filled on demand, cleared with the anchors and on a new plan. */
  private readonly planRoomCache = new Map<string, unknown>();
  /** Last seen HA state per entity, so a label rebuild (toggle on / icon edit)
   *  can repaint badges immediately instead of waiting for the next push. */
  private lastState = new Map<string, HassEntity>();
  /** Each sensor's latest routing (motionRouting), kept while it names a cone or a room: a room or a cone is lit while
   *  ANY of them lights it (relight, motionLit), never by the last sensor to report alone. */
  private readonly motionRoutes = new Map<string, MotionRouting>();
  /** The cones and rooms painted on now (relight switches only what differs from it). */
  private motionPainted: MotionLit = NOTHING_LIT;
  /** This profile may see motion (permissions.profileView, setMotionAllowed): no profile yet, nothing lights. */
  private motionAllowed = false;
  /** What routeMotion reads a sensor's routing from (motionRouting.MotionSource), live through getters. */
  private readonly motionSource: MotionSource = (() => {
    const v = this; // the getters below are not arrows: they read the view through it
    return {
      get entityMap() { return v.config.entityMap; },
      drawnType: (id: string) => v.mapping.get(id)?.type,
      roomOf: (id: string) => deviceRoom(v.resolvedRooms, id),
      linkedFrom: (id: string) => v.linkedEntityIndex.get(id) ?? [],
      hasBeam: (cam: string) => v.beams.has(cam),
      get motionAllowed() { return v.motionAllowed; },
      get enabled() { return v.config.roomGlowAndCones; },
    };
  })();
  /** The map's LookSource (utils/deviceActivity): every badge, card cell,
   *  room-chip member and mesh here is painted from deviceLook / meshLookFor
   *  through this — the live cache above, the mesh-resolved mappings, and the
   *  current config (read through a getter: the object is replaced per edit). */
  private readonly lookSource: LookSource = mapLookSource(this.lastState, this.mapping, () => this.lookConfig());
  /** The villa model's marks of each device (critical, hidden, an amber Cockpit issue: deviceActivity.DeviceMarks) —
   *  pushed by the page (setDeviceMarks). Nothing is marked until the villa has been read. */
  private marks: DeviceMarks = NO_MARKS;
  private lookCfg: { from: AppConfig; marks: DeviceMarks; cfg: LookSource["config"] } | null = null;
  /** What `lookSource` reads as its config: the live config's entity map and the marks — rebuilt only when one of
   *  those objects is replaced, never per badge. */
  private lookConfig(): LookSource["config"] {
    const c = this.lookCfg;
    if (c && c.from === this.config && c.marks === this.marks) return c.cfg;
    const cfg = { entityMap: this.config.entityMap, ...lookMarks(this.marks) };
    this.lookCfg = { from: this.config, marks: this.marks, cfg };
    return cfg;
  }
  /** User size multiplier (Settings slider) and live bird's-eye zoom factor;
   *  the badge container is scaled by their product. */
  /** Last line emitted by logPlacement, so the pass logs only on CHANGE. */
  private lastPlaceLog = "";

  /** Rooms chipped THIS pass purely because another room holds the focus —
   *  the third way a chip can appear, and the only one the solver never sees.
   *  Reported in the `place` line beside the solver's own two. */


  private iconUserScale = 1;
  private iconZoomScale = 1;
  /** Every badge dimension, in CSS px, for the pointer currently driving this
   *  device. Read by BOTH labelBoxes and rebuildLabels — see badgeMetrics. */
  private metrics: BadgeMetrics = badgeMetricsFor(detectPointerClass());
  /** The pointer class `metrics` was chosen for, kept in its own field because
   *  the wall-occlusion ray budget needs the CLASS and not the table (two
   *  classes can share a table value while deserving different budgets). */
  private pointer: PointerClass = detectPointerClass();
  private offPointerClass: (() => void) | null = null;
  /** The layout pass's own solver workspace. solveRoomZoomRadius keeps a
   *  SEPARATE one — see PlacementResult's warning about pooled returns. */
  private placeScratch: PlacementScratch = createPlacementScratch();
  private zoomScratch: PlacementScratch = createPlacementScratch();
  /** Grow-only pools for the per-pass placement input and its groups. */
  private placeItems: PlacementItem[] = [];
  /** `this.labels` newest-first, for badgeContaining's hit test. Refreshed in
   *  rebuildLabels, the only place this.labels is mutated. */
  private labelsNewestFirst: Array<[string, LabelControls]> = [];
  /** Scratch for cssRung's median. */
  private distPool: Float64Array = new Float64Array(0);
  /** Entities the owner removed as "no longer in HA" — see badgeEligible. */
  /** The `?debug=place` self-check over what a pass painted — placementCheck.ts. */
  private readonly placementCheck = new PlacementCheck();
  /** The last checked pass as a report (placementReport.ts): "Copy placement report" in the debug box. */
  private lastPlacementReport: PlacementReport | undefined;
  /** A failing pass's report to the telemetry ring, throttled. */
  private readonly placementTelemetry = new PlacementTelemetry((e) => reportTelemetry("placement", { ...e }));
  /** Ceiling fans that spin — the rig, the turn, the teardown: fanRigs.ts. */
  private readonly fans: FanRigs;
  /** Room-cluster chips, keyed by roomKey(). Built lazily the first time a
   *  room clusters; disposed with everything else in rebuildLabels. */
  private clusters = new Map<string, ClusterControls>();
  /** The chip opened by its `+N` pill (a roomKey), or null — see setOpenChip. */
  private openChipKey: string | null = null;
  /** The focused rooms' badges and cards drawn over the open chip this pass (liftFocus): empty while none is open. */
  private liftedBadges = new Set<LabelControls>();
  private liftedCards = new Set<Rectangle>();
  /** The roomKey of the chip DRAWN open this pass (renderChips), or null. */
  private openClusterKey: string | null = null;
  /** The camera's POSE when it was opened (cameraPose): a move, a zoom or a turn folds it. */
  private openChipView: number[] | null = null;
  /** The rooms the user asked to SEE (tapped a chip, picked from the radial
   *  menu) — exempt from grouping — and how long that lasts: roomFocus.ts. */
  private readonly focus = new RoomFocus();
  /** One placement pass's cards and chips, and why — placementPass.ts. Its
   *  state (roomClustered, entityGrouped, the chip reasons, the seat log) is
   *  read here by the renderer and the logs. */
  private readonly pass = new PlacementPass();
  /** Projection scratch for this layer's own glass measurements. */
  private readonly glass = glassScratch();

  /** Entity groups drawn this frame, keyed by PendingEntityGroup.key. Same
   *  lazy-build / dispose-with-rebuildLabels lifecycle as `clusters`. */
  private entityGroups = new Map<string, EntityGroupControls>();
  /** THE VILLA PLAN (storeys.ts) — the calibrated room outlines with their
   *  floors and storeys, the one object SceneManager built and every reader
   *  shares. Room auto-fill (roomForEntity) and the floor probe's room
   *  resolver ask it which room a point is in, ON ITS STOREY: the outlines
   *  are a flat floor plan, and upstairs lies over downstairs in XZ, so a bare
   *  containment test answers with `.rooms.json`'s load order. */
  private plan = new Storeys<{ name: string; pts: { x: number; z: number }[]; floorY: number; storey?: number }>([]);
  /** True while the walking camera is the active one — see setFirstPerson. */
  private readonly walker: WalkerView;
  /** Walking or not — the WALKER's fact (walkerView.ts), read, never copied. */
  private get firstPerson(): boolean { return this.walker.walking; }
  /** The walk state setFirstPerson last APPLIED its side effects for (the occlusion reset): the
   *  hook's own bookkeeping, not a second copy anyone reads. */
  private appliedWalk = false;
  /** Which badges are behind a wall from the walker's eye — see
   *  occlusionSweep.ts, which owns the answers, when they go stale and what a
   *  pass may spend. This file only supplies the ray cast. Empty in overview. */
  private readonly occlusion = new OcclusionSweep({
    settleMs: OCCLUSION_SETTLE_MS, nearM: OCCLUSION_NEAR_M, slackM: OCCLUSION_SLACK_M,
    cast: (ox, oy, oz, dx, dy, dz, len) => this.castOcclusionRay(ox, oy, oz, dx, dy, dz, len),
  });
  /** Dedupe for the badge-geometry diagnostic — see logBadgeGeometry. */
  private lastBadgeGeom = "";
  /** Frames logBadgeGeometry refused to print because the row's children were
   *  not inside their own badge yet — see there. Printed on the next good line
   *  rather than dropped, so "it stopped complaining" and "it never measured"
   *  stay distinguishable. */
  private badgeGeomUnsettled = 0;
  /** performance.now() of the last `walk:` line — see reportWalkCost. */
  private lastWalkReportAt = 0;
  /**
   * Reads `CameraController.floorProbeCost` for the `walk:` line — injected by
   * SceneManager rather than imported, because this file owns no camera and the
   * scene layer's one rule is that these subsystems talk through SceneManager.
   * Null until wired, and the field simply reads `-` then.
   */
  private walkFloorCost:
    (() => { rays: number; ms: number; still: number; flat: boolean; cand: number })
    | null = null;
  /**
   * The meshes a wall-occlusion ray may hit — resolved ONCE per indexMeshes,
   * because it cannot change while you walk.
   *
   * The classification is the expensive part, not the ray: `blocksCameraBeam`
   * reads pipeline metadata and falls through to a name regex for anything
   * unstamped. Running that per mesh per ray (Babylon's pick predicate is
   * called for EVERY mesh in the scene) was ~7,200 classifications a frame.
   * Resolving the set once and testing only its members leaves the geometry
   * identical and deletes the classification entirely — the same "a SET, not a
   * scan" correction floorProbe.storeyFloorY already made for its predicate.
   */
  private occluders: AbstractMesh[] = [];
  /** Reused ray + direction: the sweep runs while walking, and allocating a
   *  Ray and a Vector3 per badge per frame is exactly the kind of steady-state
   *  garbage this file pools everything else to avoid. */
  private occlRay = new Ray(new Vector3(0, 0, 0), new Vector3(0, 0, 1), 1);
  /** Active storey from FloorManager (1-based). Floors below it stay rendered
   *  (cumulative visibility), so enabled-state alone can't cull their badges —
   *  cullLabels compares each label's stamped floorIndex against this. */
  private activeFloor = 1;

  /** Which lights this model gets (lightingMode.ts), from ModelLoader. The
   *  fixture's own emissive glow is kept in every mode: it is the on/off
   *  signal the user reads, not light transport. */
  private lighting: LightingMode = lightingModeFor("unbaked");

  /** camera entity_id -> world-space unit facing direction (may include a
   *  vertical tilt component from SweetHome's `pitch`), computed by
   *  SceneManager from the sh3d plan `angle`/`pitch` (see setCameraDirectionsOnly). */
  private cameraDirections = new Map<string, { x: number; y: number; z: number }>();
  /** Camera motion-detection cones — mesh lifecycle owned by CameraBeams;
   *  this class only decides WHICH cameras get a beam and when it pulses. */
  private beams: CameraBeams;
  // ⚠️ ONE INDEX (owner, 2026-10-22: a camera's "Motion sensor" field merged into "Linked entity"). There were two —
  // a camera-only motion field for its beam, linkedEntityId for a badge's ring — and a camera's motion sensor could sit in
  // either. What a linked entity drives is decided by WHAT it is: a presence detector linked to a camera drives the
  // camera's beam (BinarySensorClasses.cameraMotionId); every linked entity drives its device's bottom-right pill.
  /** linkedEntityId -> device entity_ids it is linked to, so a state change is one lookup whichever side owns a 3D
   *  mesh. Generic over ANY entity type on either side. Rebuilt from config.entityMap on every indexMeshes() and on
   *  every entityMap edit. */
  private linkedEntityIndex = new Map<string, string[]>();
  // ⚠️ `linkActiveIds` IS GONE (2.496.245). It was this layer's private copy of
  // "is my linked entity on", fed by state events — a third way of resolving
  // it beside the panel's and the device list's. utils/deviceActivity's
  // deviceLook resolves it now, from `lookSource` (the live cache below); the
  // index above only says WHICH badges to repaint when a linked entity moves.
  /** Floor-glow overlay for physical (non-camera) motion/presence sensors —
   *  a room, not a direction, is the natural signal for those. */
  private roomHighlight: RoomHighlight;
  /** entity_id -> room name, pushed by Dashboard.tsx (see SceneManager.
   *  setResolvedRooms) — HA's own Area assignment wins whenever a device has
   *  one, geometric room-polygon detection (roomForEntity, below) is the
   *  fallback for whatever HA hasn't organised into an Area yet. Replaces
   *  EntityMapping.room, which used to be a stored/user-editable field; this
   *  one is live-computed and carries no state of its own beyond "whatever
   *  Dashboard last pushed". Empty for an entity nothing has resolved yet. */
  private resolvedRooms: Record<string, string> = {};

  constructor(
    scene: Scene,
    config: AppConfig,
    /** What this module may ask of the render loop: a repaint after a change,
     *  or a rate-capped frame for a CONTINUOUS animation (fan spin, alert
     *  pulse) — see frameScheduler.ts. One object, so the capped half can no
     *  longer be dropped: it was an optional second callback that fell back
     *  to the uncapped one. */
    frames: FrameRequests,
    /** The walker (walkerView.ts): read here, written by SceneManager and CameraController. */
    walker: WalkerView = new WalkerView(),
  ) {
    this.scene = scene;
    this.config = config;
    this.walker = walker;
    this.glow = new ClickableGlow(config, (entityId, type) => this.admitted(entityId, type));
    // `?debug=place`: the last pass's report, for an agent to read and replay (rules/RULES.md).
    if (channelEnabled("place")) {
      debugCopyButton("Copy placement report",
        () => this.lastPlacementReport && JSON.stringify(this.lastPlacementReport));
    }
    this.frames = frames;
    this.requestRender = () => frames.repaint();
    this.requestAnimationRender = () => frames.animate();
    this.probe = new FloorProbe(scene);
    // The probe can only key by ROOM once calibration has produced the world
    // polygons; until then the plan is empty, answers null, and it falls back to the
    // grid, exactly as every load did before 2.300.0 (see floorProbe.ts).
    this.probe.setRoomResolver((x, y, z) => this.plan.roomAt(x, y, z)?.name ?? null);
    this.roomHighlight = new RoomHighlight(scene, frames, this.probe);
    // Every baked-mode floor pool — see lightPoolSet.ts. The probe is its floor
    // port; the readings callback lets it repaint a pool it creates late.
    this.fans = new FanRigs(scene, (id) => this.labelAnchors.get(id), () => this.requestRender());
    this.bulbs = new BulbSet(scene, this.probe, () => this.bulbReadings(), tapDebug, () => this.shadowCasters);
    this.beams = new CameraBeams(scene);
    // ⚠️ KEPT SO `dispose()` CAN DETACH THEM. Both observers below used to be
    // registered and never removed, while this class's own dispose() docstring
    // promised it was "safe to run before scene.dispose()" — which is exactly
    // the order under which they keep firing against maps this teardown has
    // just cleared. `registerBeforeRender` has no handle of its own, so the
    // callback is held here for `unregisterBeforeRender`.
    this.onBeforeRender = () => {
      // Real time between the frames these animations are actually stepped
      // on, whatever the render cadence — see babylon/frameClock for why
      // engine.getDeltaTime() cannot answer this.
      const dtMs = this.animClock.step(performance.now());
      this.animatePulse(dtMs);
      if (this.fans.animate(dtMs, this.activeFloor)) this.requestAnimationRender();
      this.cullLabels();
      this.bulbs.syncGlow();
    };
    scene.registerBeforeRender(this.onBeforeRender);
    // AFTER render, not before: Babylon reprojects every linkWithMesh control
    // during the frame, so the drawn `leftInPixels` this reads is only the
    // real one once the frame is done. Reading it in beforeRender would report
    // the PREVIOUS frame's projection and could never see the jump at all —
    // the same class of mistake as watching the world centre.
    this.afterRenderObserver = scene.onAfterRenderObservable.add(() => {
      this.watchChipJump();
      this.logBadgeGeometry();
      if (this.wakeTrace > 0) { this.wakeTrace--; this.traceWake(); }
    });
    document.addEventListener("visibilitychange", this.onWake);
    // A mouse plugged into a tablet, or a 2-in-1 folded over, changes which
    // badge geometry is correct. Unlike a hardware-scaling change (which only
    // needs applyIconScale) this one needs a full REBUILD: the painted sizes
    // are baked into each control's height/cornerRadius/fontSize, and leaving
    // them while the layout used the new metrics is exactly the mismatch this
    // subsystem has been bitten by before. Rare enough to afford it.
    this.offPointerClass = observePointerClass((p) => {
      // Set BEFORE the early return below: the ray budget reads this even on a
      // change that leaves the metrics table identical.
      this.pointer = p;
      const next = badgeMetricsFor(p);
      if (next === this.metrics) return;
      this.metrics = next;
      this.rebuildLabels();
    });
    this.syncClickableGlow();
  }

  /** MUST be called before indexMeshes() — that's where the bulbs are built
   *  for the mode. */
  setLightingMode(mode: LightingMode): void {
    this.lighting = mode;
    this.bulbs.setCastShadows(mode.lightShadows);
  }

  /** Repaint every badge from the current config (per-entity colour + glyph).
   *  Called when only badge COLOURS changed, so a colour pick doesn't pay for
   *  the full indexMeshes pass (its several-second hitch is what made the colour
   *  modal feel laggy). Goes through rebuildLabels — which recreates each badge's
   *  GUI Image fresh (a data-URL swap on the existing Babylon Image does NOT
   *  reliably re-render the GUI texture, so the map badge kept its old colour)
   *  and re-applies each entity's cached state — but skips the material re-clone
   *  / per-light recreation that makes indexMeshes heavy. */
  repaintBadges(): void {
    this.rebuildLabels();
    this.requestRender();
  }

  /** The villa model's marks (placed, critical, hidden, an amber issue) — every badge, card and room chip repaints when
   *  one really changed (sameMarks). A device not placed on the map (config/onTheMap: switched off, hidden in the
   *  villa's system) has no badge and is in no room chip (auth/deviceAccess.mapShows),
   *  its mesh repaints quiet — never red, never lost (badgeKindFor). */
  /** What the HUD lays over the map — its bars and its rail — CSS px from the
   *  canvas's top-left. Room chips are kept clear of it (chipPlace.mapArea). */
  private mapCover: readonly ScreenRect[] = [];
  setMapCover(cover: readonly ScreenRect[]): void {
    const same = cover.length === this.mapCover.length && cover.every((r, i) => {
      const o = this.mapCover[i];
      return r.left === o.left && r.top === o.top && r.right === o.right && r.bottom === o.bottom;
    });
    if (same) return;
    this.mapCover = cover;
    this.markLayoutDirty();
  }

  setDeviceMarks(marks: DeviceMarks): void {
    if (sameMarks(marks, this.marks)) return;
    this.marks = marks;
    // a room chip's number takes its colour in the layout pass (summaryLook.roomHealth): redo it
    this.markLayoutDirty();
    this.repaintBadges();
  }

  /** Every entity that actually resolved to geometry in the loaded model —
   *  i.e. the devices genuinely visible on the 3D map. The UI uses this to
   *  distinguish a device you can SEE in the villa from one that only exists
   *  in Home Assistant (see SummaryGroupPanel's "not on the map" styling).
   *  Derived from byEntity, which indexMeshes fills from real mesh bindings,
   *  so it can't drift from what's drawn. */
  /** The fullscreen GUI textures this layer owns, for the render probe to
   *  switch off and re-measure (see babylon/perfProbe.ts). Read-only access to
   *  an existing layer — never creates one. */
  guiLayers(): AdvancedDynamicTexture[] {
    return this.labelLayer ? [this.labelLayer] : [];
  }

  mappedEntityIds(): string[] {
    return [...this.byEntity.keys()];
  }

  /** Every badge's anchor in the world with the floor it is drawn on (null: unstamped, drawn on every floor), for
   *  the villa pictures' manifest (villaPictureCapture). Every badge the map has, whatever this profile hides: the
   *  pictures are shared, and the picture view filters for the profile reading them. */
  anchorSnapshot(): { id: string; x: number; y: number; z: number; floor: number | null }[] {
    const out: { id: string; x: number; y: number; z: number; floor: number | null }[] = [];
    for (const [id, lbl] of this.labels) {
      lbl.anchor.computeWorldMatrix(true);
      const p = lbl.anchor.getAbsolutePosition();
      // the bound mesh first, as badgeEligible reads it (a fan's anchor sits on a container no floor is stamped on)
      out.push({ id, x: p.x, y: p.y, z: p.z, floor: stampedFloor(this.byEntity.get(id)?.[0], lbl.anchor) ?? null });
    }
    return out;
  }

  /** Every lamp dark for a villa picture (villaPictureCapture): a lamp on when the picture was taken would stay lit
   *  in it for good, while the picture view draws the live ones over it. The returned function lights them as they
   *  are again (BulbSet.darkForPicture says how, without a shader recompiling). */
  lampsOff(): () => void {
    const back = this.bulbs.darkForPicture(this.lightEntityMeshes());
    return () => { back(); this.requestRender(); };
  }

  /** Every cover in its open pose for a villa picture (villaPictureCapture): a curtain drawn when the picture was
   *  taken would stay drawn in it for good, while the picture view draws the live ones over it. Returns, for each
   *  cover with poses, where each of its other poses lies (the ground extents of its meshes, its floor), and the
   *  function that puts every pose back as it was. */
  coversOpen(): { back: () => void; poses: CoverPoseExtent[] } {
    const was: [AbstractMesh, boolean][] = [];
    const poses: CoverPoseExtent[] = [];
    for (const [entityId, byWord] of this.meshVariants) {
      if (!entityId.startsWith("cover.") || byWord.size < 2) continue;
      const open = pickNearestVariant(orderVariantWords(byWord.keys()), "open", byWord.keys());
      for (const [word, meshes] of byWord) {
        if (word !== open && meshes.length) {
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (const m of meshes) {
            m.computeWorldMatrix(true);
            const b = m.getBoundingInfo().boundingBox;
            minX = Math.min(minX, b.minimumWorld.x); maxX = Math.max(maxX, b.maximumWorld.x);
            minZ = Math.min(minZ, b.minimumWorld.z); maxZ = Math.max(maxZ, b.maximumWorld.z);
          }
          poses.push({ id: entityId, word, floor: stampedFloor(meshes[0]) ?? null, minX, maxX, minZ, maxZ });
        }
        for (const m of meshes) { was.push([m, m.isVisible]); m.isVisible = word === open; }
      }
    }
    return { poses, back: () => { for (const [m, v] of was) m.isVisible = v; this.requestRender(); } };
  }

  /** Where each lamp of every light is, for a villa picture (villaPictureCapture): the picture view lights each one
   *  that is on with its bulb and its pool. The 3D view's own spots (BulbSet.lampSpots: a compact fixture's middle, a
   *  strip's row of pools, each its share of the strip's light), so both views light a lamp at the same place. */
  lampSpots(): LampSpot[] {
    const lightOf = new Map<number, string>();
    for (const [entityId, meshes] of this.byEntity) {
      if (this.mapping.get(entityId)?.type === "light") for (const m of meshes) lightOf.set(m.uniqueId, entityId);
    }
    return this.bulbs.lampSpots().flatMap(({ mesh, x, z, scale }) => {
      const id = lightOf.get(mesh.uniqueId);
      return id ? [{ id, floor: stampedFloor(mesh) ?? null, x, z, r: LIGHT_POOL_RADIUS, s: scale }] : [];
    });
  }

  /** Every ceiling fan hidden for a villa picture (villaPictureCapture): blades baked into it could never turn, so the
   *  picture view draws them, turning while the fan is on (fanRigs.isCeilingFan: a ventilation fan stays in the
   *  picture and never turns). Returns each one's circle (its blade tips seen from above, as fanRigs finds its axle)
   *  and floor, and the function that shows them again. */
  ceilingFansHidden(): { back: () => void; fans: CeilingFanCircle[] } {
    const was: [AbstractMesh, boolean][] = [];
    const fans: CeilingFanCircle[] = [];
    for (const [entityId, meshes] of this.byEntity) {
      if (this.mapping.get(entityId)?.type !== "fan" || !isCeilingFan(entityId) || !meshes.length) continue;
      // ⚠️ ONE CIRCLE PER FAN, NOT PER ENTITY (owner, 2026-11-25: one entity drives the terrace's two fans, drawn as
      // one big fan between them): each mesh is a fan, as fanRigs rigs each mesh on its own axle; meshes of one
      // fixture (their circles' centres closer than the larger radius) are one fan
      const circles: { x: number; z: number; r: number; floor: number | null }[] = [];
      for (const m of meshes) {
        // the axle the 3D view turns this mesh round (fanRigs.fanAxle)
        const c = fanAxle(m);
        if (!c) continue;
        const same = circles.find((o) => Math.hypot(o.x - c.x, o.z - c.z) < Math.max(o.r, c.r));
        if (same) Object.assign(same, { r: Math.max(same.r, c.r) });
        else circles.push({ x: c.x, z: c.z, r: c.r, floor: stampedFloor(m) ?? null });
      }
      for (const c of circles) fans.push({ id: entityId, floor: c.floor, x: c.x, z: c.z, r: c.r });
      for (const m of meshes) { was.push([m, m.isVisible]); m.isVisible = false; }
    }
    return { fans, back: () => { for (const [m, v] of was) m.isVisible = v; this.requestRender(); } };
  }

  /** Copy the cosmetic (non-structural) fields of every cached mapping across
   *  from the freshly-applied config. Returns the entity ids whose per-light
   *  intensity override changed, so the caller can re-derive just those
   *  lights instead of every light in the villa.
   *
   *  Driven off COSMETIC_MAPPING_FIELDS rather than naming fields here: that
   *  list is the definition of "safe to skip re-indexing for", and this is
   *  what makes the claim true for a field whose consumer reads the cached
   *  mapping. Entries are REPLACED, not mutated — resolveMeshToMapping can
   *  hand back the config's own object, and writing through it would edit the
   *  previous config in place. */
  private refreshCosmeticMappings(): string[] {
    const relight: string[] = [];
    for (const [entityId, map] of this.mapping) {
      const next = this.config.entityMap[entityId];
      if (!next) continue;
      const current = map as unknown as Record<string, unknown>;
      const source = next as unknown as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      let changed = false;
      for (const field of COSMETIC_MAPPING_FIELDS) {
        if (source[field] === current[field]) continue;
        patch[field] = source[field];
        changed = true;
        if (field === "lightIntensityRatio") relight.push(entityId);
      }
      if (changed) this.mapping.set(entityId, { ...map, ...patch } as EntityMapping);
    }
    return relight;
  }

  /** Whether this profile may see motion (permissions.profileView(role).motion, the pictures' answer too): a profile
   *  switch lights or puts out every glow and cone at once, never at the next sensor report. */
  setMotionAllowed(allowed: boolean): void {
    if (allowed === this.motionAllowed) return;
    this.motionAllowed = allowed;
    this.relight();
  }

  /** `mapDelta` is how the device list changed, as SceneManager's plan
   *  decided it (sceneConfigPlan) — not re-diffed here. */
  updateConfig(config: AppConfig, mapDelta: EntityMapDelta): void {
    const prevGroups = this.config.deviceGroups;
    const prevBadgeStyle = this.config.badgeStyle;
    const prevGlows = this.config.roomGlowAndCones;
    this.config = config;
    this.syncClickableGlow();
    // Advanced Settings' "Room glow and camera cones" applies live (owner, 2026-10-22): off, every glow and cone goes
    // out; on, they are lit again from the sensors as they stand (relight, through motionRouting).
    if (config.roomGlowAndCones !== prevGlows) this.relight();
    // hiddenCategories gates the layout pass's first cull and badgeStyle
    // switches labelBoxes to a different geometry entirely — neither is
    // observable through the view-projection matrix.
    this.markLayoutDirty();
    // The link index is otherwise only built by indexMeshes() — but
    // editing linkedEntityId is now classed as a COSMETIC
    // change (see SceneManager's COSMETIC_MAPPING_FIELDS), which deliberately
    // SKIPS that whole structural pass to keep Advanced Settings responsive.
    // Rebuilding here keeps the badge ring and camera beam correct after such
    // an edit; both are plain iterations over entityMap, orders of magnitude
    // cheaper than a re-index, so doing it on any entityMap change is fine.
    let needsRepaint = false;
    let relight: string[] = [];
    // ⚠️ SAME-CONTENT, NOT SAME-REFERENCE, and this file was the last place it
    // was still missing. DeviceConfigSync pulls the shared store on every
    // window focus and visibilitychange, and hands back freshly JSON-parsed
    // objects — never `===` the ones already held, even when nothing changed.
    // SceneManager learned this twice (entityMapDelta, then the meshBindings
    // stringify guard); here the bare `!==` meant a no-op focus pull set
    // needsRepaint and ran rebuildLabels(), which DISPOSES AND RECREATES every
    // GUI control. That is what produced the reported flicker: a recreated
    // room chip has `adaptWidthToChildren`, whose setter parks `width` at
    // "100%" until the LAYOUT pass resolves it, while Babylon's
    // `_moveToProjectedPosition` runs BEFORE that pass and computes
    // `left = projectedX − _currentMeasure.width / 2`. For one frame that
    // width is the fullscreen root's, so every chip drew ~1439px to the left
    // and snapped back on the next frame. Measured: the five chips' implied
    // widths reconstructed from the jump distances came back as their real
    // label widths, and `top` never moved because `height` is set in explicit
    // pixels and needs no children.
    // The classification is sceneConfigPlan's (by content, via entityMapDelta).
    if (mapDelta !== "identical") {
      // The per-entity mappings cached here are built ONLY by indexMeshes()
      // — the structural pass a cosmetic edit deliberately skips — so every
      // consumer of this.mapping kept reading the values from the last
      // re-index. The per-light intensity override was the visible casualty:
      // moving that slider changed nothing at all, and could not, until a
      // model reload or an unrelated structural edit happened to rebuild the
      // map. Refreshing the cosmetic fields in place is the missing half of
      // the promise COSMETIC_MAPPING_FIELDS makes; driving it off that same
      // list means a future cosmetic field is covered automatically.
      relight = this.refreshCosmeticMappings();
      this.buildLinkedEntityIndex();
      // A badge's ring reads its linked entity's cached last-known state
      // through deviceLook (so a link added while the linked entity is
      // already "on" doesn't need to wait for a fresh state_changed event
      // that may never come) — but nothing redraws by itself. Without this,
      // "I just linked a device that's already on" showed no ring until
      // something else happened to touch that badge.
      needsRepaint = true;
    }
    // Entity-light wall occlusion is always-on: walls block lamp light out of
    // the box, so there is nothing to tear down here when config changes.
    // Apply the user's size multiplier.
    const wantScale = clampIconScale(config.entityIconScale);
    if (wantScale !== this.iconUserScale) {
      this.iconUserScale = wantScale;
      // The size stepper feeds the grouping radius directly (a badge's own
      // width is what that radius is built from), and grouping carries no
      // state between frames, so stepping + then − lands back exactly where
      // it started with nothing to reset here. That symmetry used to need an
      // explicit "ignore the hysteresis once" flag; removing hysteresis
      // removed the need for it.
      this.applyIconScale();
      // ⚠️ AND RE-BAKE, WHICH THIS DID NOT DO. `applyIconScale` sets
      // `container.scaleX/Y` and never touches `glyph.source`, so stepping the
      // size from 1.0 to 2.5 upscaled the OLD bitmap 2.5x — precisely the blur
      // the bake ladder exists to remove. Badges then re-sharpened one at a
      // time, as each device happened to change state.
      //
      // ⚠️ THE DOCSTRING SAID THIS WAS ALREADY HANDLED. `glyphBakePx` claims
      // "the user moves the size stepper … both of those already repaint".
      // Traced through HUD -> SceneManager.updateConfig (which classifies this
      // as cosmetic and skips `repaintBadges`) -> here: nothing repainted.
      this.repaintGlyphs();
    }
    // Labels are always shown; rebuild when a device group is created/edited
    // (a member's badge must appear/disappear without needing a full
    // re-index — see rebuildLabels' hiddenMembers), OR when entityMap itself
    // changed (see needsRepaint above). One call covers both rather than two
    // separate rebuildLabels() passes when both happen to change together.
    // deviceGroups gets the SAME same-content guard, for the same reason and
    // from the same pull — it is a SHARED_CONFIG_KEY too, so it also arrives
    // freshly parsed on every focus. badgeStyle is a per-device string and
    // compares by value already.
    const groupsChanged = sliceChanged(config.deviceGroups, prevGroups);
    if (needsRepaint || groupsChanged || config.badgeStyle !== prevBadgeStyle) {
      this.rebuildLabels();
    }
    // A per-light override changed. Nothing will emit a state_changed for
    // that entity, so without this the edit is simply invisible. Re-apply
    // through the NORMAL path rather than recomputing the formula here: the
    // override feeds the fixture's own emissive glow as well as the light it
    // casts, and a resync that moved only one of the two would leave a bulb
    // looking unchanged in a room that got darker. Usually one entity, and
    // the edit is debounced, so the full path is affordable here — unlike the
    // global strength slider, which drags across every light at once and
    // keeps its lighter resync.
    for (const entityId of relight) {
      const state = this.lastState.get(entityId);
      if (state) this.apply(state);
    }
    if (typeof config.render?.lightPoolIntensity === "number") {
      this.setLightPoolIntensity(config.render.lightPoolIntensity);
    }
  }

  /** Settings' "Light effect strength" slider — mirrors setRenderConfig's
   *  live-drag-preview pattern for the other render sliders (see
   *  SceneManager.setRenderConfig), except this reaches a value EntityVisuals
   *  owns rather than RenderEnhancements/SunController, so it's wired here
   *  directly instead of through the render pipeline. Re-applies immediately
   *  (using each entity's last known state) to every currently-on light —
   *  BOTH kinds: baked-mode decal pools AND the real PointLights a non-baked
   *  GLB illuminates its rooms with (the slider used to only reach the
   *  pools, making it a silent no-op on a non-baked model) — so dragging
   *  the slider previews live on any light that's already on. */
  setLightPoolIntensity(value: number): void {
    if (this.bulbs.setStrength(value)) this.requestRender();
  }

  /** Settings' Clickable Glow, from the config: every object a tap opens glows (clickableGlow.ts), and off strips and
   *  markers stay drawn so their glow shows (BulbSet.setOffStandInsDrawn). */
  private syncClickableGlow(): void {
    const drawn = this.bulbs.setOffStandInsDrawn(this.config.highlightInteractive);
    // the glow judges again itself when what it reads changed: the setting, which mesh is which device, the profile's
    // denied kinds and families (a profile switch arrives here, never as a rebuild: permissions.filterConfigForRole)
    if (this.glow.setConfig(this.config) || drawn) this.requestRender();
  }

  /** The device a tap on this object opens, or null (ClickableGlow.tapTarget): the PickHandler's tap and hover ask
   *  it, the rule the glow is judged by, so every object that glows answers a tap. */
  tapTarget(node: Node | null): EntityMapping | null {
    return this.glow.tapTarget(node);
  }

  /** The device this object belongs to under this config, whatever the floor and the filters: whether a tap could
   *  ever answer on it (the PickHandler makes such objects pickable once, at load). */
  deviceOf(node: Node | null): EntityMapping | null {
    return this.glow.deviceOf(node);
  }

  /** The villa pictures: every outline off while one is taken, back as judged meanwhile (ClickableGlow.suspend). */
  suspendOutlines(on: boolean): void {
    this.glow.suspend(on);
    this.requestRender();
  }

  /** One light's state as its fixture shows it: on/off, colour, and the
   *  brightness fraction with the per-light override (Advanced Settings,
   *  -100%..+100%) applied ON TOP of HA's own dimmer level. The ONE copy of
   *  that formula — it was written three times, for the state pass, the
   *  dynamic-light resync and the pool resync, and they had to agree exactly
   *  for a slider drag and the next state_changed to land on the same value. The reading itself is utils/lampLook's,
   *  shared with the villa pictures. */
  private lightReading(state: HassEntity, map: EntityMapping): LightReading {
    const { on, rgb, frac } = lampLook(state, map.lightIntensityRatio);
    return { on, colour: new Color3(rgb.r, rgb.g, rgb.b), frac };
  }

  /** Every light entity's bulbs and current reading, for BulbSet's bulk
   *  repaint (slider, floor switch, a pool created late). */
  private *bulbReadings(): Iterable<BulbReading> {
    for (const [entityId, map] of this.mapping) {
      if (map.type !== "light") continue;
      const state = this.lastState.get(entityId);
      const meshes = this.byEntity.get(entityId);
      if (!state || !meshes) continue;
      yield { meshes, reading: this.lightReading(state, map) };
    }
  }

  /** Every light entity's fixture meshes. */
  private *lightEntityMeshes(): Iterable<readonly AbstractMesh[]> {
    for (const [entityId, meshes] of this.byEntity) {
      if (this.mapping.get(entityId)?.type === "light") yield meshes;
    }
  }

  /** Where indexMeshes' time actually went, for the load telemetry.
   *
   *  indexMeshes is the single heaviest post-processing step (742–4,070 ms in
   *  the field) and has been reported as ONE number, which is enough to know
   *  it matters and not enough to fix it. Optimising a renderer this app took
   *  months to stabilise on iOS, on a guess about which pass dominates, is how
   *  a working villa becomes a broken one — so the split gets measured on real
   *  devices first. Plain counters, no timers left running. */
  private stats = { probeMs: 0, probeRays: 0, probeHits: 0, labelsMs: 0 };
  /** Last pass's breakdown; read by SceneManager into the `load` event. */
  indexStats(): Readonly<{ probeMs: number; probeRays: number; probeHits: number; labelsMs: number }> {
    // probeMs/Rays/Hits live on the shared FloorProbe now — merged here rather
    // than mirrored into this.stats so there is exactly one counter per thing
    // counted, and ?debug's probeRays-vs-probeHits ratio still reads as the
    // bucketing's real hit rate.
    return {
      labelsMs: this.stats.labelsMs,
      probeMs: Math.round(this.probe.stats.probeMs),
      probeRays: this.probe.stats.probeRays,
      probeHits: this.probe.stats.probeHits,
    };
  }

  /**
   * The one place that answers "what is the floor height here?" — shared with
   * SceneManager and RoomHighlight since 2.300.0, and keyed by ROOM rather than
   * by a 4-metre grid. See floorProbe.ts for why that distinction was a real
   * field bug and not a tidiness exercise.
   */
  private probe!: FloorProbe;

  /** Reuse the previous load's probes when the geometry is byte-identical —
   *  the key is the VERSIONED model URL, so a stale answer cannot outlive the
   *  model it describes. Null disables persistence. */
  setProbeCacheKey(key: string | null): void {
    this.probe.setCacheKey(key);
    // The camera beams' clip lengths ride the same model key — same premise
    // (a pure function of this GLB's geometry), same ~21ms raycasts.
    this.beams.setCacheKey(key);
    // And which rooms are open to each other, for the lamps' light.
    this.bulbs.setCacheKey(key);
  }

  /** The shared floor probe, for SceneManager's own storey queries — one
   *  module owns the ray, the predicate and the cache (see floorProbe.ts). */
  get floorProbe(): FloorProbe { return this.probe; }

  /** The size a badge's glyph is DRAWN at, base CSS px — badgeLayout.glyphDrawPx,
   *  which carries why the control and the bake must read one expression. */
  private glyphPxFor(card: boolean): number {
    return glyphDrawPx(this.metrics, card);
  }

  /** The size a glyph must be BAKED at, render px — badgeLayout.glyphBakePx,
   *  which carries why it is not the drawn size. The two inputs besides the
   *  metrics change only when the resolution valve fires or the size stepper
   *  moves, and both re-bake through `repaintGlyphs` (which the stepper did
   *  NOT until 2.496.29). */
  private glyphBakePx(card: boolean): number {
    return glyphBakePx(this.metrics, card, this.iconUserScale, this.bestCssToGui());
  }

  /**
   * The HIGHEST css→GUI conversion this device will ever render at — its own
   * devicePixelRatio — rather than whatever the resolution valve has settled
   * on right now.
   *
   * ⚠️ It must not be the LIVE value, and 2.320.0's was. The engine's scaling
   * moves: the valve eases it down on a slow device, 2.317.0's measured step
   * raises it, and 2.321.0's idle sharpening now toggles it every time the
   * camera stops. Baking against the live value means every one of those has
   * to re-bake, and re-baking means rebuildLabels — acceptable once a session,
   * absurd every time you stop panning.
   *
   * Baking for the best case makes a scaling change cost a container re-scale
   * and nothing else. The bitmap is then larger than the paint whenever the
   * device is running below native, which is a DOWNSCALE — the direction
   * BAKE_LADDER's headroom exists to absorb and the direction WebKit handles
   * acceptably — and exactly 1:1 on the sharp idle frame, which is the frame
   * anyone actually reads a badge on.
   */
  private bestCssToGui(): number {
    return Math.max(1, window.devicePixelRatio || 1);
  }

  /** Build the reverse index entity_id -> meshes from the loaded GLB. */
  indexMeshes(meshes: AbstractMesh[]): void {
    // The single heaviest synchronous step in the app (measured at 1.1-3.4s on
    // a real villa) and therefore the first suspect for any reported freeze —
    // see perfSpans for why a named span rather than a profiler.
    const endSpan = beginSpan("indexMeshes");
    try {
      this.indexMeshesInner(meshes);
    } finally {
      endSpan();
    }
    // every object judged again: which mesh is which device, and the poses just shown
    this.glow.setMeshes(meshes);
    this.requestRender();
  }

  private indexMeshesInner(meshes: AbstractMesh[]): void {
    // Every anchor, mesh binding and label is rebuilt below.
    this.markLayoutDirty();
    // Restore the previous load's probes when they describe THIS geometry
    // (see setProbeCacheKey); otherwise this is a plain clear, as before.
    this.probe.load();
    this.probe.resetStats();
    this.stats = { probeMs: 0, probeRays: 0, probeHits: 0, labelsMs: 0 };
    // Dispose previously created light sources + shadow maps before re-indexing.
    this.disposeLights();
    this.disposeLabelAnchors();
    this.beams.dispose();
    this.pulsing.clear();
    // Fan meshes back out of their pivots, pivots disposed — fanRigs.ts.
    this.fans.clear();
    this.byEntity.clear();
    this.objectLooks.clear();
    this.mapping.clear();
    this.meshVariants.clear();
    this.shadowCasters = [];

    // Creating dozens of PointLights one-by-one makes Babylon re-flag every
    // material's shader as dirty on each add — an O(lights × materials) storm of
    // shader recompiles that dominates load time on a fixture-dense villa. Batch
    // it: suspend the dirty mechanism while we build, then flush once at the end.
    const scene = this.scene;
    scene.blockMaterialDirtyMechanism = true;

    const endScan = beginSpan("indexScan");
    for (const m of meshes) {
      const map = resolveMeshToMapping(
        m.name, this.config.entityMap, this.config.meshBindings, this.config.deniedTypes,
      );
      if (!map) {
        // Everything that isn't a bound entity is villa shell / furniture: it can
        // block a lamp's light, so keep it as a potential shadow caster. Skip the
        // helper meshes (markers, halos, labels) that aren't real geometry.
        if (m.getTotalVertices() > 0 && !isHelperMesh(m)) {
          this.shadowCasters.push(m);
        }
        continue;
      }
      const list = this.byEntity.get(map.entityId) ?? [];
      list.push(m);
      this.byEntity.set(map.entityId, list);
      this.mapping.set(map.entityId, map);

      // Multi-mesh visual variants (see the pose-swap notes at the top of
      // this file) — UNIVERSAL: grouped purely by suffix presence, for EVERY
      // type. (There used to be a per-type vocabulary gate here, meaning "no
      // entry for
      // this type = never grouped at all", which is what silently no-op'd
      // pose-swap for switch/light/fan/etc even after apply()'s DISPATCH
      // logic was generalised to handle them — dispatch and grouping have to
      // agree, and grouping is the one that actually decides whether a pose
      // is ever recognised in the first place.)
      //
      // ONLY a mesh carrying a "__<word>" pose suffix is a pose. An
      // UNSUFFIXED mesh (no "__word") is NOT a pose — it's the entity's
      // always-present base geometry, e.g. the physical lock/keypad DEVICE
      // modelled as "lock.front_door" alongside the door leaf poses
      // "lock.front_door__locked"/"__unlocked". It used to be bucketed under
      // vocab.default, which quietly folded it INTO one pose's bucket — so
      // applyMeshVariant then hid the device whenever the OTHER pose was
      // active (the "device vanishes when unlocked" bug), and its state tint
      // disappeared with it. Leaving it out of meshVariants keeps it
      // permanently visible AND still state-tinted (applyToMesh tints any
      // unsuffixed lock; the pose meshes are the ones that skip the tint).
      // "__nobadge" is no pose: the device's own object, always shown (meshVariants.NO_BADGE_WORD)
      const suffix = extractVariantSuffix(m.name);
      if (suffix && suffix !== NO_BADGE_WORD) {
        let byWord = this.meshVariants.get(map.entityId);
        if (!byWord) { byWord = new Map(); this.meshVariants.set(map.entityId, byWord); }
        const wordList = byWord.get(suffix) ?? [];
        wordList.push(m);
        byWord.set(suffix, wordList);
      }

      // ISOLATE the material so state visuals can't bleed across meshes.
      // The Blender pipeline fuses non-entity geometry and the glTF exporter
      // DEDUPLICATES materials, so one Material instance is shared by every mesh
      // painted with it — e.g. a wooden wall-switch fixture and the living-room
      // chairs both reference the same wood material. Mutating emissive/diffuse
      // to show this entity's state (light glow, fan/lock/switch tint, sensor
      // pulse) would then recolour EVERY mesh sharing that material — which is
      // exactly why turning the master-bedroom light on also lit the living-room
      // chairs. Give each bound entity mesh its OWN clone (textures are shared by
      // reference, so this is cheap) so its visuals stay strictly local. Done
      // once per mesh (flagged in metadata) so a rebind re-index is idempotent.
      if (m.material && !m.metadata?.__entityMatCloned) {
        const clone = m.material.clone(`${m.material.name || "mat"}__e${m.uniqueId}`);
        if (clone) {
          m.material = clone;
          m.metadata = { ...(m.metadata ?? {}), __entityMatCloned: true };
        }
      }

      // For lights, create a real (initially off) PointLight at EACH fixture mesh
      // — one per lamp, so two bedside lamps under one entity both illuminate.
      if (map.type === "light") {
        // Geometry-less SweetHome "virtual light" markers (e.g. ceiling spots,
        // LED strips) are exported by blender_pipeline as small placeholder
        // spheres. Newer GLBs carry a baked VillaLightMarker material (cloned
        // above); older ones have NO material. Either way the baked baseline is
        // too faint to read as a fixture — which is why the Bedroom 1 ceiling and
        // the living-room LED strips (12 clustered 10 cm dots each) looked
        // "missing" while lights with real lamp geometry looked fine. Ensure an
        // emissive-capable material exists, then lift its baseline to a clearly
        // visible level for EVERY light mesh so it reads as a real object before
        // it's wired to HA. applyToMesh still overrides emissive from live state
        // (on = bright colour, off = black). Idempotent across re-index via the
        // same __entityMatCloned flag as the clone path.
        // A shape that only says where a light is, not what it looks like: a
        // marker the export made (VillaLightMarker), or none at all. Drawn only
        // while its light is on (BulbSet.addFixture); a strip's filament too,
        // below.
        const marker = !m.material || /^VillaLightMarker/.test(m.material.name);
        if (!m.material) {
          const lit = new StandardMaterial(`litemarker_${m.uniqueId}`, this.scene);
          lit.diffuseColor = WARM_GLOW.scale(0.5);
          lit.specularColor = Color3.Black();
          m.material = lit;
          m.metadata = { ...(m.metadata ?? {}), __entityMatCloned: true };
        }
        const setBaseline = this.emissiveOf(m);
        if (setBaseline) setBaseline(WARM_GLOW.scale(LIGHT_BASELINE_GLOW));
        // A glossy fixture housing catches specular highlights from the sun/room
        // lights that visibly slide across the surface as the camera moves —
        // easy to mistake for the fixture's OWN light looking inconsistent, when
        // it's actually unrelated reflection. Fixtures should read as diffuse
        // emitters, not mirrors, regardless of whatever material SweetHome/the
        // Blender pipeline attached.
        const mat = m.material;
        if (mat instanceof StandardMaterial) mat.specularColor = Color3.Black();
        else if (mat instanceof PBRMaterial) { mat.metallic = 0; mat.roughness = 1; }
        // Use bounding-box centre: when the model came from an OBJ (Blender
        // pipeline), the node position is (0,0,0) for every entity mesh and the
        // actual 3D location is encoded only in vertex data.
        m.computeWorldMatrix(true);
        // ⚠️ NEVER A LAMP'S OWN PIECE (owner, 2026-12-05: the dining pendants'
        // 6 mm cords drew as tubes as wide as their canopy). A cord is thin
        // both ways like a strip's filament, and was fattened to 6 cm with it.
        // ...and a slanted strip (along a staircase) is one too, though thin on no axis of its box: off, it is not
        // drawn, as every strip (owner, 2026-12-18)
        // (measured before inflateThinStrip thickens its one thin axis)
        const piece = isLampPiece(m), slanted = !piece && isSlantedLine(m, MIN_STRIP_THICKNESS);
        const filament = !piece && (this.inflateThinStrip(m) || slanted);
        // Its PointLight and, on a baked villa, its floor pools: bulbSet.ts.
        this.bulbs.addFixture(m, this.lighting.pools, marker || filament);
      }
    }
    endScan();
    // ── SUB-SPAN: the per-mesh pass, apart from what follows it ────────────
    // `indexMeshes` is now the longest block of the load (1057ms on an M1,
    // ~1350ms on the phone) and, like the duplicate resolve before it, barely
    // moves between the two — single-threaded work again. But "indexMeshes"
    // names a whole function, and the fix depends on WHICH half: this loop
    // resolves and buckets 856 meshes and builds a PointLight per fixture,
    // while everything after it is badge and pool construction. Guessing
    // between them is what the Draco note in ModelLoader warns about.
    //
    // Delete this span once it has answered — it is a diagnostic, not a
    // permanent boundary.

    // The wall-occlusion occluder set, resolved once here rather than per ray —
    // see `occluders`. Derived from shadowCasters (already "every non-entity
    // mesh with geometry") through the SAME predicate the camera beams use, so
    // "what blocks a line of sight" has one definition in this file, not two.
    //
    // ⚠️ MINUS THE CEILING, and only here — a camera cone must still be clipped
    // by it, which is why `blocksCameraBeam` itself is untouched (the beam path
    // builds its own set from the bare predicate).
    //
    // A ceiling is the LID OF THE ROOM YOU ARE STANDING IN. Everything it could
    // legitimately hide is on the storey above, and FloorManager has that storey
    // disabled while you walk this one — so it can never hide a badge that was
    // drawable anyway. What it DID do, measured rather than reasoned:
    // `occludedBy=Structure_Ceiling_L0x16(fan.<room>_fan,
    // fan.<kitchen>_fan)` — sixteen badges, including the two the owner
    // reported as missing while looking straight at the fans.
    //
    // Why OCCLUSION_SLACK_M did not already cover it, since it was written for
    // exactly this case: the slack is measured ALONG THE RAY. For a device
    // mounted just under the ceiling and seen from across the room the ray is
    // nearly horizontal, so 0.35 m along it buys almost no VERTICAL clearance,
    // and the ray grazes up through the ceiling plane before the slack bites.
    // Raising the constant would trade this bug for a worse one (wall-mounted
    // devices near a corner going unoccluded); removing the surface that cannot
    // legitimately occlude anything is the predicate fix, not a tuned number.
    //
    // ⚠️ Accepted trade, stated so it is not rediscovered as a bug: a device
    // genuinely tucked behind a low soffit may now keep its badge. It is only
    // revealed if NO wall also blocks it — the wall test is unchanged and the
    // loop simply reports the first blocker it finds — and a badge shown a
    // little too eagerly costs far less than one missing for a device the
    // operator is looking straight at.
    this.occluders = this.shadowCasters.filter(
      (m) => blocksCameraBeam(m) && !isResolvedCeiling(m));
    this.extendStripJoints();
    this.bulbs.mergeStrips(this.lightEntityMeshes());
    if (this.lighting.furnitureLight) this.bulbs.glowEverythingLit();
    this.reportRender();
    scene.blockMaterialDirtyMechanism = false;

    this.buildLabelAnchors();

    // Safety net for multi-variant entities (see meshVariants):
    // default each one to its type's default pose RIGHT NOW, rather than
    // leaving every authored pose visible at once — their raw as-imported
    // visibility — until a live HA state arrives for it. applyMeshVariant is
    // normally the ONLY thing that hides the other poses, and it only ever
    // runs from apply(), which needs a real state_changed event (or an
    // initial get_states snapshot entry) to fire at all. An entity that's
    // been modelled with 2-3 poses but isn't wired to a real HA entity yet —
    // or simply hasn't reported in before this index ran — would otherwise
    // show ALL of them overlapping, indefinitely, with nothing left to ever
    // correct it. Reuses applyMeshVariant itself (not a parallel visibility
    // pass) so this gets the exact same label-anchor re-parenting fix too.
    // Visible with ?debug — the "did my __closed/__half/__open naming
    // actually get grouped as ONE entity with several poses, or as several
    // separate (probably 'Unmapped') entities that never get toggled at
    // all" question is otherwise near-impossible to answer on a real kiosk
    // with no console access. Only entities that reached 2+ recognised poses
    // are worth a line — every ordinary single-mesh cover/lock in the villa
    // (the common case) would otherwise print one too, burying the ones
    // actually worth looking at.
    const variantSummary: string[] = [];
    for (const [entityId, byWord] of this.meshVariants) {
      // The vocabulary + default word to show before any live state has
      // arrived. cover/lock (and an opening-class binary_sensor) have a real,
      // fixed vocab — its named default. Everything else (a generic
      // binary_sensor, any sensor) has none at all, so the default is simply
      // whichever authored word sorts first — arbitrary but DETERMINISTIC,
      // and only ever visible for the instant before apply() replays this
      // entity's real (or phantom-"unavailable") state via the exact same
      // resolver, which is what keeps the two from ever disagreeing.
      const resolved = this.variantWordsFor(entityId);
      if (byWord.size >= 2 && resolved) this.applyMeshVariant(entityId, resolved.order, resolved.default);
      // Report EVERY entity that picked up a variant bucket, size-1 included:
      // a pose that escaped grouping into its OWN single-mesh entity (e.g.
      // "cover.x__open" resolving separately from "cover.x") is the exact
      // "one pose always visible while the rest toggle" bug, and it shows up
      // here as a lonely size-1 group next to the real multi-pose one.
      const counts = Array.from(byWord, ([w, ms]) => `${w}:${ms.length}`).join(", ");
      variantSummary.push(
        `${entityId} -> {${counts}}${byWord.size < 2 ? "  (SIZE 1 — escaped grouping?)" : `, default "${resolved?.default}"`}`,
      );
    }
    // Also flag any entity whose id STILL carries a "__<variant>" suffix — a
    // sign normalisation didn't collapse it onto its base (stale config, or a
    // mesh-name mangling stripExportArtifacts didn't catch).
    // hasVariantSuffix, not a local regex: the authority strips export
    // artifacts first, so a Blender-duplicated "…__open.001" counts here too.
    const orphanIds = Array.from(this.byEntity.keys()).filter(hasVariantSuffix);
    if (variantSummary.length || orphanIds.length) {
      tapDebug(
        `mesh variant groups:\n  ${variantSummary.join("\n  ") || "(none)"}`
        + (orphanIds.length ? `\n  ORPHAN un-collapsed entities: ${orphanIds.join(", ")}` : ""),
        "variant",
      );
    }

    this.buildLinkedEntityIndex();
    // Rebuild the camera beams we disposed at the top of this method. Without
    // this they were gone for good: only the calibration built them, and
    // that runs once, during calibration after the model loads. So the FIRST
    // re-index after load silently killed every beam — which is why a beam
    // would appear at startup and then never again in the same session. The
    // direction data survives on this.cameraDirections, and byEntity has just
    // been rebuilt above, so everything the build needs is in place.
    this.buildCameraBeams();
    const tLabels = performance.now();
    this.rebuildLabels(); // labels are always shown
    this.stats.labelsMs = Math.round(performance.now() - tLabels);
    this.probe.save();
  }

  /** Stretch every strip mesh of a multi-piece light entity past its own
   *  modelled endpoints by STRIP_JOINT_EXTENSION, so adjacent pieces (e.g.
   *  the 4 sides of a rectangular LED cove) always overlap at their shared
   *  corner even when the source .sh3d placed them with a small (sub-cm) gap
   *  — see the constant's comment for the measured evidence this is real,
   *  not a camera-angle artifact. Runs on the LONG axis (the one
   *  inflateThinStrip does NOT touch — that one only thickens the SHORT
   *  axis), so the two passes complement rather than fight each other. */
  private extendStripJoints(): void {
    for (const [entityId, meshes] of this.byEntity) {
      const map = this.mapping.get(entityId);
      if (!map || map.type !== "light" || meshes.length < 2) continue;
      for (const m of meshes) {
        // The extension is ADDITIVE on the vertex data, and indexMeshes()
        // re-runs on config changes — without this flag every re-index would
        // stretch the strip another 2 cm per end.
        if (m.metadata?.__stripJointExtended) continue;
        // World metres for the checks, local units for the vertex edit — the
        // local data is in the model's own (cm) units (meshUnits.stripExtent).
        const { bb, unit, worldSize, longAxis } = stripExtent(m);
        if (worldSize[longAxis] < STRIP_MIN_LENGTH || unit[longAxis] <= 0) continue; // not a strip piece (e.g. a small marker)

        const positions = m.getVerticesData(VertexBuffer.PositionKind);
        if (!positions) continue;
        const idx = longAxis === "x" ? 0 : longAxis === "y" ? 1 : 2;
        const center = (bb.minimum[longAxis] + bb.maximum[longAxis]) / 2;
        const extension = STRIP_JOINT_EXTENSION / unit[longAxis];
        for (let i = idx; i < positions.length; i += 3) {
          const sign = positions[i] < center ? -1 : 1;
          positions[i] += sign * extension;
        }
        m.setVerticesData(VertexBuffer.PositionKind, positions, true);
        m.refreshBoundingInfo(false, false);
        m.metadata = { ...(m.metadata ?? {}), __stripJointExtended: true };
      }
    }
  }

  /** Build a "driver entity_id -> device entity_ids it drives" index from one
   *  EntityMapping field, over the FULL entityMap (not just meshes indexed in
   *  THIS glb) so a link works regardless of which side has a 3D mesh — the
   *  driver very often has none at all (a motion sensor is rarely a modelled
   *  object). Cheap rebuild, safe to redo on every index. Shared by both
   *  indexes since they differ ONLY in which field they read and whether
   *  they're camera-scoped. */
  private buildLinkIndex(
    target: Map<string, string[]>,
    driverOf: (map: EntityMapping) => string | undefined,
  ): void {
    target.clear();
    for (const map of Object.values(this.config.entityMap)) {
      const driver = driverOf(map);
      if (!driver) continue;
      const list = target.get(driver) ?? [];
      list.push(map.entityId);
      target.set(driver, list);
    }
  }

  private buildLinkedEntityIndex(): void {
    // Which badges to repaint when a linked entity moves. The ring itself is
    // deviceLook's, read from the live cache on every paint — there is no
    // seeded set to resync (it outlived an unlinked device, ringing it until
    // the next reload).
    this.buildLinkIndex(this.linkedEntityIndex, (m) => m.linkedEntityId);
  }

  // axisWorldScale lives in ./meshUnits — shared with the outline width
  // (clickableGlow.ts), which hit the exact same local-cm-vs-world-metre trap.

  /** Thicken EVERY local axis of a mesh that's below MIN_STRIP_THICKNESS
   *  (not just the single thinnest one — see below), symmetric about its own
   *  centre on that axis, by editing vertex positions directly (no node
   *  scaling — scaling around the wrong pivot would shift the whole strip
   *  sideways instead of just thickening it). No-op for anything not
   *  razor-thin (normal lamp/fixture meshes) and for the LONG axis (a
   *  strip's length, which is exactly what should stay untouched here).
   *  All size comparisons happen in WORLD metres and all vertex edits in
   *  LOCAL units via axisWorldScale — see that helper for why.
   *
   *  A SweetHome Led Line piece is typically authored 1cm wide AND 3cm tall —
   *  TWO separate thin dimensions, not one. Only fixing the SINGLE thinnest
   *  axis (the original v2.4.74 fix) leaves the other one still sub-pixel
   *  from steep-enough viewing angles: from a near-overhead camera looking
   *  down at a low cove strip, which of the two short axes actually
   *  determines the strip's on-screen thickness depends on the exact camera
   *  elevation/zoom — so a segment could render fine at one zoom level (the
   *  now-thick 6cm axis dominates its screen footprint) and vanish at another
   *  (the OTHER, still-thin axis takes over as the dominant screen-space
   *  dimension). That's what made the exact broken segment shift between two
   *  screenshots of the very same wall at slightly different zoom — a
   *  single-axis fix was never going to fully solve this since the strip had
   *  two independent thin dimensions to begin with.
   *
   *  Pushes each vertex to a FIXED distance from centre (±MIN_STRIP_THICKNESS/2)
   *  rather than multiplying its offset by a scale factor. A multiplicative
   *  scale (MIN_STRIP_THICKNESS / size[axis]) is unbounded as size[axis] shrinks
   *  towards zero — and it does, in practice: Draco compression quantises
   *  vertex positions, so a strip modelled 1cm thick in SweetHome can come out
   *  of the GLB at a fraction of a millimetre. That produced scale factors in
   *  the hundreds, blowing a thin fixture mesh up into a vertical column
   *  punching through the floor and ceiling — the giant glowing "light beam"
   *  artifact, not a lighting bug at all, just this function over-stretching
   *  the mesh it was supposed to gently thicken. A fixed target offset is
   *  bounded for any input, including exactly zero, so it can't recur.
   *  Returns whether the mesh is a filament: thin both ways, a line. A flat
   *  panel lamp (thin one way only) is thickened too but is a real body. */
  private inflateThinStrip(mesh: AbstractMesh): boolean {
    // Compare in WORLD metres — local sizes are in the model's own (cm) units.
    const { bb, unit, worldSize, longAxis } = stripExtent(mesh);
    const axes: Array<"x" | "y" | "z"> = ["x", "y", "z"];
    const thinAxes = axes.filter(
      (a) => a !== longAxis && unit[a] > 0 && worldSize[a] < MIN_STRIP_THICKNESS);
    if (thinAxes.length === 0) return false;

    // This mesh is a genuine filament we're artificially thickening — mute its
    // baked "self-lit" base colour to a ceiling-matched grey. The on/off glow
    // is carried entirely by the emissive channel, untouched by this.
    const mat = mesh.material;
    if (mat instanceof StandardMaterial) mat.diffuseColor = LED_HOUSING_COLOR.clone();
    else if (mat instanceof PBRMaterial) mat.albedoColor = LED_HOUSING_COLOR.clone();

    const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
    if (!positions) return thinAxes.length === 2;
    for (const axis of thinAxes) {
      const idx = axis === "x" ? 0 : axis === "y" ? 1 : 2;
      const center = (bb.minimum[axis] + bb.maximum[axis]) / 2;
      // Convert the metre target into this mesh's LOCAL units for the edit.
      const halfTarget = MIN_STRIP_THICKNESS / 2 / unit[axis];
      for (let i = idx; i < positions.length; i += 3) {
        const sign = positions[i] < center ? -1 : 1;
        positions[i] = center + sign * halfTarget;
      }
    }
    mesh.setVerticesData(VertexBuffer.PositionKind, positions, true);
    mesh.refreshBoundingInfo(false, false);
    return thinAxes.length === 2;
  }

  /** Tear down all entity light sources and their shadow generators. */
  private disposeLights(): void {
    this.bulbs.clear();
  }

  /** World-space bounding box spanning ALL of an entity's meshes merged (e.g.
   *  a curtain rail + fabric, or several bedside lamps under one entity) —
   *  shared by the label-anchor and camera-beam placement, both of which need
   *  "the whole asset's" box, not just whichever mesh happened to be first. */
  private mergedWorldBounds(meshes: AbstractMesh[]): { min: Vector3; max: Vector3 } | null {
    let min: Vector3 | null = null;
    let max: Vector3 | null = null;
    for (const m of meshes) {
      m.computeWorldMatrix(true);
      const bb = m.getBoundingInfo().boundingBox;
      min = min ? Vector3.Minimize(min, bb.minimumWorld) : bb.minimumWorld.clone();
      max = max ? Vector3.Maximize(max, bb.maximumWorld) : bb.maximumWorld.clone();
    }
    return min && max ? { min, max } : null;
  }

  /** One invisible anchor per mesh-bound entity, positioned at the top-centre
   *  of that entity's WHOLE bounding box, plus a small clearance margin. This
   *  is real geometry, computed once from the loaded model, so the label
   *  naturally sits close to each asset regardless of how tall it is or how
   *  high up it's mounted — no per-object hand-tuning. */
  private buildLabelAnchors(): void {
    for (const [entityId, all] of this.byEntity) {
      if (!all.length) continue;
      // over the objects its badge comes from (badgeMeshes), never over its poses or a "__nobadge" one
      const own = badgeMeshes(all, entityId);
      const meshes = own.length ? own : all;
      const bounds = this.mergedWorldBounds(meshes);
      if (!bounds) continue;
      const { min, max } = bounds;
      const node = new TransformNode(`lblAnchor_${entityId}`, this.scene);
      node.position.set((min.x + max.x) / 2, max.y + LABEL_ANCHOR_MARGIN, (min.z + max.z) / 2);
      // how far below its anchor the device's centre is: where a line of sight aims (occlusionSweep `ty`)
      this.sightDrop.set(entityId, (max.y - min.y) / 2 + LABEL_ANCHOR_MARGIN);
      // Parent to the entity's mesh (world position preserved) so the anchor
      // inherits enabled-state: when FloorManager hides a floor, the label
      // culler sees the disabled anchor and hides the badge with the device.
      node.setParent(meshes[0]);
      this.labelAnchors.set(entityId, node);
    }
  }

  private disposeLabelAnchors(): void {
    this.labelAnchors.forEach((n) => n.dispose());
    this.labelAnchors.clear();
    this.sightDrop.clear();
    this.planRoomCache.clear();
  }

  /** Full teardown for scene disposal. scene.dispose() reclaims most of what
   *  this owns (meshes, lights, the GUI texture as a scene texture), but the
   *  fullscreen AdvancedDynamicTexture holds its OWN 2D canvas + backing WebGL
   *  texture that is safest disposed explicitly, and the sub-controllers
   *  (beams, roomHighlight) have their own dispose(). Called by
   *  SceneManager.dispose(); safe to run before scene.dispose(). */
  dispose(): void {
    // ⚠️ THE TWO SCENE OBSERVERS COME OFF FIRST, AND THEY USED NOT TO COME OFF
    // AT ALL. This method's own docstring says it is safe to run before
    // `scene.dispose()`; under that order a beforeRender still stepping
    // animations over cleared maps is precisely what "safe" has to exclude.
    if (this.onBeforeRender) {
      this.scene.unregisterBeforeRender(this.onBeforeRender);
      this.onBeforeRender = null;
    }
    this.scene.onAfterRenderObservable.remove(this.afterRenderObserver);
    this.afterRenderObserver = null;
    document.removeEventListener("visibilitychange", this.onWake);
    this.offPointerClass?.();
    this.offPointerClass = null;
    this.glow.dispose();
    this.disposeLights();
    this.disposeLabelAnchors();
    this.beams.dispose();
    this.roomHighlight.dispose();
    this.fans.clear();
    this.pulsing.clear();
    this.urgentBadges.clear();
    this.urgentChips.clear();
    this.urgentCounts.clear();
    this.liftedBadges.clear();
    this.liftedCards.clear();
    this.labels.clear();
    this.labelsNewestFirst.length = 0;
    this.lastState.clear();
    this.motionRoutes.clear();
    this.motionPainted = NOTHING_LIT;
    this.labelLayer?.dispose();
    this.labelLayer = null;
  }

  /** The calibrated villa plan (world space, storeys.ts) — the one object
   *  SceneManager builds per plan→world re-fit (load + mirror-flip toggles),
   *  handed on as-is to the room highlight and the bulbs' pools. */
  setPlan(plan: Storeys<{ name: string; pts: { x: number; z: number }[]; floorY: number; storey?: number; conform?: { positions: number[]; indices: number[] } }>): void {
    this.roomHighlight.setRooms(plan);
    this.relight("rooms");
    // the fitted plan restamps the floors (FloorManager.setPlan): the glow's floor test reads them
    this.glow.judge();
    // Each room's ground WIDTH used to be cached here too, as the "is there
    // space here?" denominator for laying a pile of badges out across a room.
    // Nothing lays badges out any more (2.159.0 — badges sit on their anchors
    // or their room summarises), so the room's own size no longer takes part
    // in any grouping decision and the cache is gone with the fan.
    this.plan = plan;
    this.planRoomCache.clear();
    // The pools take their rooms' shapes and floors, the lamps their rooms —
    // and keep them through every re-index after (lampRooms.ts).
    this.bulbs.setRooms(plan);
    this.reportRender();
    this.markLayoutDirty();               // the layout reads the plan (walkExempt's plan rooms)
    this.requestRender();
  }

  /** The `render` telemetry: how this device draws the lights, sent when it
   *  changes. The add-on keeps each device's latest as a Home Assistant sensor
   *  (supervisor-proxy.py RENDER_SENSOR). */
  private lastRender = "";
  private reportRender(): void {
    const engine = this.scene.getEngine() as { webGLVersion?: number; supportsUniformBuffers?: boolean;
      getGlInfo?: () => { renderer?: string } };
    const data = {
      gpu: String(engine.getGlInfo?.()?.renderer ?? "").slice(0, 96),
      webgl: engine.webGLVersion ?? 0,
      ubo: !!engine.supportsUniformBuffers,
      glow: this.lighting.furnitureLight,
      ...this.bulbs.roomReport(),
    };
    const key = JSON.stringify(data);
    if (key === this.lastRender) return;
    this.lastRender = key;
    reportTelemetry("render", data);
  }

  /** Replace the resolved entity->room map (see the field's own docstring) —
   *  called by SceneManager whenever Dashboard recomputes it (HA registry
   *  change, or the scene's plan-to-world calibration changing). Cheap: a
   *  reference swap, no re-index. Badge grouping/clustering and motion-
   *  routing's room-highlight both read this on their next pass, not
   *  retroactively — same as every other config-driven visual here. */
  setResolvedRooms(rooms: Record<string, string>): void {
    // ⚠️ AND A FRAME, NOT ONLY THE MARK (owner, 2026-10-12: "when I move the
    // mouse over the villa, without hovering anything or moving the camera,
    // badges regroup or open into cards"). The render loop draws on demand, and
    // this setter marked the layout dirty without asking for a frame — so a
    // regrouping by room waited, computed but undrawn, until some unrelated
    // frame. A buttonless mouse move is one (SceneManager wakes the loop on any
    // pointer event): the owner watched the mouse "move" badges that had in
    // fact been regrouped minutes before, by a room recompute on Home
    // Assistant's reconnect or registry change. The mark now asks for the frame
    // itself (layoutGate.ts): one frame per recompute, a few a minute at most.
    this.resolvedRooms = rooms;
    // a sensor already "on" lights its room now that the room is known (relight)
    this.relight();
    // MUST mark dirty (regression from 2.113.0's frame-skip). roomOf() reads
    // this map, and it is what every grouping/clustering decision keys on —
    // but room resolution only lands AFTER the reveal (calibrateRooms runs in
    // loadModel's deferred post-first-frame block, because its raycasts are
    // too heavy for the load path). Before 2.113.0 cullLabels ran every frame
    // and picked the new map up on the next one; afterwards it only runs when
    // something marks the layout dirty, and this setter did not. The badges
    // therefore kept a layout computed while EVERY entity still resolved to
    // NO_ROOM_LABEL — i.e. ungrouped and overlapping — until some unrelated
    // event happened to dirty the layout, which is the reported "badges sit
    // on top of each other for a few seconds, then rearrange by themselves".
    this.markLayoutDirty();
  }

  /** Geometric room fallback: which real drawn room polygon this entity's
   *  own mesh anchor sits inside, or null if it sits outside every polygon
   *  (open ground between rooms, a fixture whose anchor sits just past a
   *  wall) or the entity has no anchor yet. Purely geometric — reads only
   *  this villa's own calibrated floor plan, so it generalises to any
   *  install with zero per-site tuning. Called by Dashboard.tsx's room-
   *  resolution effect for whatever HA hasn't organised into an Area (see
   *  resolvedRooms) — HA's own Area assignment wins whenever a device has
   *  one; this is only ever consulted for the entities it doesn't cover. */
  roomForEntity(entityId: string): string | null {
    // ⚠️ WHERE IT IS DRAWN, BADGE OR NOT (roomAnchor): this read its badge, and since 2.496.469 a device drawn only by
    // its poses or "__nobadge" has none — "Other" in every list, and no room glow (architecture review, 2026-10-21).
    const anchor = this.roomAnchor(entityId);
    if (!anchor) return null;
    const p = anchor.getAbsolutePosition();
    // Its own storey, then any room containing it (never "Other" for a
    // device inside a drawn room), then the room whose wall it is in —
    // Storeys.deviceRoomAt, where each step is explained and tested.
    return this.plan.deviceRoomAt(p.x, p.y, p.z)?.name ?? null;
  }

  /** World-space XZ bounding box (plus a floor height) of a room's registered
   *  entity ANCHORS — the fallback used by SceneManager.navigateTo when this
   *  room has no real drawn polygon (CameraController.getRoomBounds returns
   *  null), e.g. a point-only teleport spot. Null if the room has no
   *  registered entities either (nothing to frame). Matched the same
   *  case/whitespace-insensitive way as the polygon lookup, so a room whose
   *  config spelling differs only in case still frames correctly. */
  getRoomEntityBounds(
    room: string,
  ): { minX: number; maxX: number; minZ: number; maxZ: number; floorY: number } | null {
    const key = roomKey(room);
    const at: { x: number; y: number; z: number }[] = [];
    for (const [id, lbl] of this.labels) {
      if (roomKey(this.roomOf(id)) === key) at.push(lbl.anchor.getAbsolutePosition());
    }
    const box = boundsXZ(at);
    // Anchors hang above their device, so the LOWEST one is the closest
    // available stand-in for the room's floor.
    return box && { ...box, floorY: Math.min(...at.map((p) => p.y)) };
  }

  /**
   * Grant (or drop) a room's exemption from grouping — see focusedRoom.
   *
   * Called when the user taps that room's chip. `null` drops it. Idempotent
   * apart from marking the layout dirty, which it must, since the exemption
   * changes what the very next pass will draw.
   */
  /** Told when the focus ends because the view left it (roomFocus.step: zoomed out), not when another room takes it. */
  onFocusEnd(cb: () => void): () => void {
    this.focusEnded.add(cb);
    return () => { this.focusEnded.delete(cb); };
  }
  private readonly focusEnded = new Set<() => void>();

  setFocusedRooms(rooms: readonly string[] | null): void {
    if (!this.focus.grant((rooms ?? []).map(roomKey).filter(Boolean))) return;
    this.markLayoutDirty();
    this.requestRender();
  }

  /**
   * The closest camera radius at which every one of this room's badges is
   * drawn INDIVIDUALLY and lands FULLY on screen — the answer behind "tap a
   * room, see its devices".
   *
   * ── Why this searches instead of solving (2.211.0) ────────────────────────
   * Three releases tried to derive this distance in closed form, and each was
   * exact arithmetic on a wrong input: a margin that approximated the zoom
   * quantiser, a cap that approximated the framing limit, then badge sizes
   * measured at the camera's CURRENT zoom rather than the destination's. Every
   * one of them was invisible in review — the formula reads correctly, the
   * value going in does not — and every one of them shipped, because the only
   * test available was a person tapping a room chip on a phone.
   *
   * The derivation is the part that keeps being wrong, so it is gone. This
   * walks the SAME discrete zoom ladder the renderer quantises to and, at each
   * rung, asks the two questions literally:
   *
   *   * would groupBadges group anything here? — the identical pairwise reach
   *     test, in world units, against the identical quantised zoom;
   *   * is every badge inside the frame? — anchor distance from the shot's
   *     centre, plus that badge's own drawn reach converted at THIS rung's
   *     zoom, against the visible half-extent.
   *
   * and returns the first rung that satisfies both. There is no margin, no
   * cap and no fudge factor, because there is nothing being approximated: the
   * predicates are the same ones that will run when the camera arrives. It is
   * the rule this file has already learned the hard way — whatever decides a
   * thing must BE the thing that does it. Held literally here: the rung loop
   * calls badgePlacement's own `conflicts`, not a copy of it.
   *
   * Cost is ~40 rungs x pairs, once, on a tap. Nothing here runs per frame.
   *
   * Returns null when the room has nothing to solve for (fewer than two
   * badges), and `fitOnly` when no rung can declutter it but one can frame it
   * — two devices sharing a 3D point never separate at any zoom, and the
   * caller would rather show the room properly than chase a rung that does
   * not exist.
   */
  solveRoomZoomRadius(
    room: string,
    view: {
      /** Render-target height in px — the frame test's unit (the rung is the CSS one, cssRung). */
      vpH: number;
      /** Render-target width in px — the other half of the frame test. */
      vpW: number;
      /** Vertical field of view in radians. Comes from `cameraFrame()`, which
       *  is the one place that knows whether `camera.fov` is the vertical or
       *  the horizontal angle — do not read `cam.fov` here instead. */
      vFov: number;
      /** The DESTINATION's view plane, UNQUANTISED. "Is this badge on screen"
       *  is a per-axis question about a pose that is already known exactly, so
       *  it is asked through the exact basis — the quantised one exists to keep
       *  GROUPING stable and is still what `dir` below builds for that. */
      frame: ViewBasis;
      /** The shot's orbit centre, i.e. what the badges are measured against. */
      cx: number; cy: number; cz: number;
      /** Search bounds, world units. */
      minRadius: number; maxRadius: number;
      /** The DESTINATION's view direction (unit, world space). The shot forces
       *  a top-down tilt, so this is not the direction the camera is pointing
       *  while the ladder runs — see currentViewBasis's parameter. */
      dir?: { x: number; y: number; z: number };
    },
  ): { radius: number; declutters: boolean } | null {
    if (!(view.vpH > 0) || !(view.vpW > 0) || !(view.vFov > 0)) return null;
    // ── EVERY eligible badge, not just this room's ────────────────────────
    // groupBadges runs over the whole shown set and is deliberately NOT
    // filtered by what is currently framed, so a pile can span rooms — and a
    // pile that spans rooms sends BOTH of them to their chips (cullLabels'
    // tier list). A solver that only looked at this room's own badges
    // therefore promised shots it could not deliver: the room's two badges
    // separated perfectly, one of them still touched a neighbour's badge just
    // outside the frame, and the chip the user tapped was still there when the
    // camera arrived. Same tap, different answer depending on where the
    // neighbours happened to be — which is exactly the inconsistency reported.
    const key = roomKey(room);
    const hidden = this.config.hiddenCategories;
    const all: { lbl: LabelControls; wx: number; wy: number; wz: number; mine: boolean }[] = [];
    for (const [id, lbl] of this.labels) {
      if (!this.badgeEligible(id, lbl, hidden)) continue;
      const p = lbl.anchor.getAbsolutePosition();
      all.push({ lbl, wx: p.x, wy: p.y, wz: p.z, mine: roomKey(this.roomOf(id)) === key });
    }
    const members = all;
    if (members.filter((m) => m.mine).length < 2) return null;

    // ── Measure the badges the DECISION will see ──────────────────────────
    // Two corrections, both of which were previously wrong in ways that read
    // fine in review:
    //   * ICON-ONLY. cullLabels drops a colliding badge's value readout before
    //     it tests grouping, so the boxes that decide are always icon-only,
    //     while these were whatever happened to be showing at the moment of
    //     the tap.
    //   * DESTINATION SCALE. getIconZoomCap shrinks badges (to 0.7) while the
    //     camera is zoomed OUT past the villa fit — which is exactly where it
    //     is when a room chip is tapped — and returns 1 at the fit or closer,
    //     where this shot always lands. Measuring at the live scale sized the
    //     badges up to 1.43x too small, so the camera flew to a distance
    //     computed for badges that then grew on arrival and re-collided.
    // Icon-only is an ANSWER passed in (all false), not a state forced onto
    // the controls and restored afterwards (until 2.496.269 it hid every
    // member's value, measured, and put the old visibility back).
    // Destination scale: the zoom cap is 1 where this shot lands, so only
    // the user size and the CSS→GUI conversion apply.
    const mScale = this.iconUserScale * this.cssToGui();
    const boxes = this.labelBoxes(members, members.map(() => false), [], [], mScale);

    const allow = 1 - GROUP_OVERLAP_ALLOW_WIDTHS;
    const gapPx = this.metrics.minGapPx * mScale;
    return solveRoomZoom(
      members.map((m, i) => ({ wx: m.wx, wy: m.wy, wz: m.wz, mine: m.mine, halfW: boxes[i].halfW, halfH: boxes[i].halfH, cy: boxes[i].cy })),
      {
        vpH: view.vpH, vpW: view.vpW, vFov: view.vFov, frame: view.frame,
        // The rung's own unit, as the renderer's (cssRung): CSS height, then scaled.
        cssH: this.cssViewportHeight(), cssToGui: this.cssToGui(),
        // The DESTINATION's grouping basis: roomShot keeps the
        // current alpha but forces a top-down beta, so the ladder is walked
        // through the direction the camera will ARRIVE at (roomZoomSolver.ts).
        grouping: this.currentViewBasis(view.dir),
        cx: view.cx, cy: view.cy, cz: view.cz, minRadius: view.minRadius, maxRadius: view.maxRadius,
      },
      { gapPx, allow },
      this.zoomScratch,
    );
  }

  /** Replace the named-viewpoint "rooms" (config.teleportPoints) that don't
   *  have a real room polygon — forwarded to RoomHighlight for a synthetic
   *  patch. Called on every re-fit AND live whenever config.teleportPoints
   *  changes (e.g. the user just added "Staircase" via the Rooms menu — that
   *  shouldn't need a model reload to start glowing). */
  setRoomPoints(points: { name: string; x: number; z: number; floorY: number }[]): void {
    this.roomHighlight.setPointRooms(points);
    this.relight("rooms");
  }

  /** THE repaint of every cone and room glow (architecture review O, 2026-10-27): the routing of the sensor that just
   *  reported (`changed`), or of every sensor as it stands now (lastState), then the whole lit set (motionLit), and only
   *  what differs from what is painted switched (motionChanges). `rebuilt`: the rooms' glows or the cones were just
   *  built again, dark: all of them are lit again from the sensors.
   *  ⚠️ THE GLOW WAS EVENT-DRIVEN ONLY (owner, 2026-10-22: "why doesn't motion6 highlight the Side Back area"): a
   *  sensor already "on" when the map loaded was applied while no room was resolved yet — rooms land after the reveal —
   *  and nothing lit its room until it changed again; a cone built after its sensor's report lit "one toggle late".
   *  Two replays, called by each event that remembered to: every event now asks for the lit set as it is. */
  private relight(arg?: HassEntity | "rooms" | "beams"): void {
    const changed = typeof arg === "object" ? arg : null;
    if (changed) this.routeMotion(changed);
    else {
      this.motionRoutes.clear();
      for (const entity of this.lastState.values()) this.routeMotion(entity);
    }
    if (arg === "rooms") {
      this.roomHighlight.clearActive();
      this.motionPainted = { ...this.motionPainted, rooms: new Map() };
    } else if (arg === "beams") {
      this.motionPainted = { ...this.motionPainted, beams: new Set() };
    }
    const lit = motionLit(this.motionRoutes.values());
    const change = motionChanges(this.motionPainted, lit);
    for (const b of change.beams) this.setBeamActive(b.cameraId, b.on);
    for (const r of change.rooms) this.roomHighlight.setActive(r.room, r.on, !!r.alarm);
    this.motionPainted = lit;
  }

  /** One beam per camera entity that has BOTH a resolved mesh position
   *  (byEntity, from indexMeshes) and a facing direction (from
   *  setCameraDirectionsOnly) — cameras with no sh3d angle data yet simply get no
   *  beam, rather than guessing a direction. This class decides WHICH cameras
   *  qualify; CameraBeams owns the cone geometry and wall clipping. */
  private buildCameraBeams(): void {
    const { sources, occluders } = this.collectBeamSources();
    this.beams.rebuild(sources, occluders);
    this.relight("beams");
  }

  /** WHICH cameras qualify, and what may block their cones — the decision half,
   *  shared by the synchronous build and the chunked one. */
  private collectBeamSources(): { sources: BeamSource[]; occluders: Set<AbstractMesh> } {
    const sources: BeamSource[] = [];
    // Visible, production-safe diagnostic (tapDebug, not devLog — this needs
    // to be readable on the actual kiosk tablet via ?debug, not just in a dev
    // console) for exactly the failure mode "I set a real rotation and still
    // see no beam at all": report WHICH cameras qualified and which were
    // skipped, and why, instead of leaving it a silent no-op.
    const skipped: string[] = [];
    for (const [entityId, meshes] of this.byEntity) {
      const map = this.mapping.get(entityId);
      if (!map || map.type !== "camera") continue;
      if (!meshes.length) { skipped.push(`${entityId}: no mesh`); continue; }
      const dir2 = this.cameraDirections.get(entityId);
      if (!dir2) { skipped.push(`${entityId}: no sh3d angle data`); continue; }
      // dir2 already comes out of SceneManager as a unit vector (it composes
      // the yaw's unit horizontal direction with cos/sin(pitch), so its own
      // magnitude is always ~1 regardless of tilt) — re-normalise defensively
      // rather than gating on the horizontal-only length like before, which
      // would wrongly read "no rotation" for a camera tilted close to
      // straight down/up (cos(pitch) shrinks the horizontal part near zero
      // even though a real direction — mostly vertical — exists).
      const mag = Math.hypot(dir2.x, dir2.y, dir2.z);
      if (mag < 1e-6) { skipped.push(`${entityId}: angle is 0 (no rotation authored)`); continue; }

      const bounds = this.mergedWorldBounds(meshes);
      if (!bounds) { skipped.push(`${entityId}: no world bounds`); continue; }
      sources.push({
        entityId,
        origin: Vector3.Center(bounds.min, bounds.max),
        direction: new Vector3(dir2.x / mag, dir2.y / mag, dir2.z / mag),
      });
    }
    if (sources.length || skipped.length) {
      tapDebug(`camera beams: ${sources.length} built [${sources.map((s) => s.entityId).join(", ")}]`
        + (skipped.length ? ` | skipped: ${skipped.join("; ")}` : ""), "beam");
    }
    // NOT the full shadowCasters set — that includes every static mesh
    // (furniture blocks light too, legitimately, for shadows), but a beam's
    // edge-ray sampling takes the MINIMUM reach across rays around the cone's
    // surface, so a single piece of furniture, curtain, or door frame grazed
    // by just one of those rays collapsed the WHOLE cone to a stub — worse
    // the wider the cone is (field report right after the beam was
    // deliberately widened). Restrict to real structure, classified from the
    // mesh's own pipeline metadata rather than its name — see meshRoles.ts.
    const beamOccluders = new Set(this.shadowCasters.filter(blocksCameraBeam));
    return { sources, occluders: beamOccluders };
  }

  /**
   * The same build, one camera per yield.
   *
   * Called from SceneManager's post-calibration tail. 13 cameras × 9 clipping
   * raycasts measured at ~1000ms in a single task — off the load block since
   * 2.350.0, but still a second-long freeze on a villa that is already up,
   * which is the same complaint one step later. Beams simply appear over a
   * few frames instead.
   */
  async buildCameraBeamsChunked(
    yieldFrame: () => Promise<void>,
    stale: () => boolean,
  ): Promise<void> {
    const collected = this.collectBeamSources();
    this.beams.dispose();
    for (const source of collected.sources) {
      await yieldFrame();
      if (stale()) return;
      // Spanned PER BEAM, around the work only. A single span across the whole
      // loop would include the waiting between frames — the same error
      // `yieldAndDiscount` exists to correct — and would then falsely "cover"
      // any freeze landing in that window, which is worse than not measuring
      // it. A dozen-odd entries cannot thrash the 64-entry ring.
      const end = beginSpan("lateBeam");
      try { this.beams.addBeam(source, collected.occluders); }
      finally { end(); }
    }
    this.beams.saveCache();
    this.relight("beams");
  }

  /** Set the directions without building, for a caller that will drive the
   *  chunked build itself. */
  setCameraDirectionsOnly(dirs: Map<string, { x: number; y: number; z: number }>): void {
    this.cameraDirections = dirs;
  }

  /** Turn a camera's beam on/off (driven by its linked motion sensor state).
   *  Returns whether a beam mesh actually existed to activate — see
   *  routeMotion's fallback for why callers need to know that. */
  private setBeamActive(entityId: string, on: boolean): boolean {
    if (!this.beams.has(entityId)) {
      // Channel "beam": the `camera beams: N built | skipped: …` summary below
      // already names every camera without a beam, so this per-camera line is
      // the same fact once per camera per state change. Opt in with ?debug=beam.
      tapDebug(`beam ${entityId}: motion ${on ? "ON" : "off"} but NO BEAM MESH exists for this camera`, "beam");
      return false;
    }
    this.beams.setActive(entityId, on);
    this.requestRender();
    return true;
  }

  /** All entity mappings resolved during the last indexMeshes call. */
  getDetectedMappings(): EntityMapping[] {
    return Array.from(this.mapping.values());
  }

  /** Called for every state change. */
  apply(entity: HassEntity): void {
    // Cache EVERY entity's latest state up front — even one with no badge of
    // its own (a hidden device-group member, e.g. the humidity half of a
    // temp+humidity combo). That lets its group PRIMARY's badge read and show
    // the member's reading (see groupedValue), and refreshes that primary
    // badge when only the member changed. FIRST, before the linked routing
    // below: the badges it repaints read their linked entity from this cache
    // (deviceLook), so caching after would paint them from the old state.
    // a part that changed contact (or came in lost: its device may have been painted before it) repaints its device
    const prev = this.lastState.get(entity.entity_id);
    this.lastState.set(entity.entity_id, entity);
    if (prev ? isOffline(prev) !== isOffline(entity) : isOffline(entity)) this.applyPartRouting(entity.entity_id);

    // Motion/presence routing (camera beam or room glow) runs regardless of
    // whether THIS entity has a mesh of its own — a plain HA binary_sensor
    // driving either effect typically isn't a modelled 3D object at all.
    this.relight(entity);
    this.applyLinkedEntityRouting(entity);
    this.applyLinkOwnerRouting(entity);
    const owningGroup = this.config.deviceGroups.find((g) =>
      g.memberEntityIds.includes(entity.entity_id));
    if (owningGroup && this.labels.has(owningGroup.primaryEntityId)) {
      const pst = this.lastState.get(owningGroup.primaryEntityId);
      const pmap = this.mapping.get(owningGroup.primaryEntityId);
      if (pst && pmap) this.updateLabel(owningGroup.primaryEntityId, pmap.type, pst);
    }

    const meshes = this.byEntity.get(entity.entity_id);
    const map = this.mapping.get(entity.entity_id);
    if (!meshes || !map) {
      if (isDomain(entity.entity_id, "cover") || isDomain(entity.entity_id, "lock")) {
        tapDebug(`apply(${entity.entity_id}): NO MESH/MAPPING — meshes=${!!meshes} map=${!!map}. This entity's live state changed but nothing in the model resolves to it, so no variant could ever be shown for it.`, "mesh");
      }
      return;
    }
    if (
      (isDomain(entity.entity_id, "cover") && map.type !== "cover") ||
      (isDomain(entity.entity_id, "lock") && map.type !== "lock")
    ) {
      tapDebug(`apply(${entity.entity_id}): resolved mesh(es) but map.type="${map.type}" — a variant pose will NEVER be applied while the type mismatch stands (check Advanced Settings' Type field for this entity).`, "mesh");
    }
    for (const mesh of meshes) this.applyToMesh(mesh, map, entity);
    if (map.type === "light") this.bulbs.show(meshes, this.lightReading(entity, map));
    if (map.type === "fan") this.fans.show(entity, meshes);
    // Pose selection — ONE call, no type branch at all. A cover, a lock, a
    // switch, a sensor and any future type all resolve their pose the same
    // way (see desiredVariantWord). A pure no-op for the overwhelming common
    // case: a plain mesh with no "__word" siblings.
    // Both report whether they changed anything the LAYOUT depends on. This
    // used to end with an unconditional markLayoutDirty(), which meant every
    // HA state event — a temperature ticking, a power meter counting — forced
    // a full relayout on the next frame even with the camera dead still, and
    // cullLabels runs inside scene.render(). A pose swap counts because it
    // changes which mesh (and so which anchor) a badge reads its position and
    // enabled state from; a colour change does not.
    const poseChanged = this.applyStateNamedVariant(entity.entity_id, entity);
    this.updateLabel(entity.entity_id, map.type, entity); // asks for its own frames
    if (poseChanged) this.markLayoutDirty();
    askFrames(this.frames, { object: this.objectLooks.changed(entity.entity_id, this.objectLook(entity, map)) || poseChanged, badge: false });
  }

  /** Everything a device's own object is painted from in apply(), as one key. Its pose is applyStateNamedVariant's. */
  private objectLook(entity: HassEntity, map: EntityMapping): string {
    return JSON.stringify([
      map.type, meshLookFor(entity.entity_id, this.lookSource),
      map.type === "light" ? lampLook(entity, map.lightIntensityRatio) : null,
      map.type === "fan" ? fanTurnSpeed(entity) : null,
    ]);
  }

  /** Show exactly one "visual variant" mesh for an entity and hide the rest
   *  — see EntityMap.extractVariantSuffix's docstring for the underlying
   *  naming convention this reflects. A no-op unless this entity actually
   *  has 2+ DISTINCT variant meshes registered (see indexMeshes): the common
   *  case — one plain mesh, or none at all — is left completely untouched,
   *  which is what makes this fully opt-in. `order` is the type's full
   *  ordering (see orderVariantWords), used only for the nearest-available
   *  fallback when `active`'s exact mesh wasn't authored. */
  /** This entity's authored pose words, ordered rest → part-way → active
   *  (orderVariantWords), plus the word to show before any live state has
   *  arrived: the rest pose, i.e. order[0]. No type branch — identical for a
   *  cover, a lock, a switch and anything future. Shared by the
   *  construction-time default pass and applyStateNamedVariant so the two
   *  can never resolve a different ordering for the same entity. */
  private variantWordsFor(entityId: string): { order: string[]; default: string } | null {
    const byWord = this.meshVariants.get(entityId);
    if (!byWord) return null;
    const order = orderVariantWords(byWord.keys());
    // The default is the lowest-ranked AUTHORED word — order can contain the
    // virtual "half" slot (see orderVariantWords), which has no mesh and so
    // must never be handed out as a pose to show.
    const first = order.find((w) => byWord.has(w));
    return first ? { order, default: first } : null;
  }

  /** Pose selection for ANY entity: desiredVariantWord() turns its live state
   *  (or a part-way level / transitional state) into the wanted word, and the
   *  available words come entirely from whichever "__word" meshes were
   *  actually authored — a curtain with closed/half/open, a switch with
   *  on/off, a light with a "__half" dimmed pose, a pool sensor with
   *  clean/dirty. Opt-in throughout: an entity with fewer than 2 registered
   *  poses is untouched (applyMeshVariant's own no-op), so this is safe to
   *  call unconditionally for every entity. */
  /** @returns whether a pose actually swapped — which moves the anchor a badge
   *  reads its position and enabled-state from, so the layout must re-run. */
  private applyStateNamedVariant(entityId: string, entity: HassEntity): boolean {
    const resolved = this.variantWordsFor(entityId);
    if (!resolved) return false;
    return this.applyMeshVariant(entityId, resolved.order, desiredVariantWord(entity));
  }

  /** Every cover's closed pose that is shown: a curtain drawn, a shutter down. */
  private closedCovers(): AbstractMesh[] {
    const out: AbstractMesh[] = [];
    for (const [entityId, byWord] of this.meshVariants) {
      if (!entityId.startsWith("cover.")) continue;
      for (const m of byWord.get("closed") ?? []) if (m.isVisible) out.push(m);
    }
    return out;
  }

  private applyMeshVariant(entityId: string, order: string[], active: string): boolean {
    const byWord = this.meshVariants.get(entityId);
    if (!byWord || byWord.size < 2) {
      tapDebug(`applyMeshVariant(${entityId}): SKIPPED — only ${byWord?.size ?? 0} variant group(s) registered (need 2+); requested="${active}"`, "variant");
      return false;
    }
    const chosen = pickNearestVariant(order, active, byWord.keys());
    tapDebug(`applyMeshVariant(${entityId}): requested="${active}" -> chosen="${chosen}" from {${Array.from(byWord.keys()).join(",")}}`, "variant");
    // Exclusivity is driven by `isVisible`, NOT `setEnabled` — deliberately.
    // FloorManager owns `setEnabled` on every mesh to hide/show whole storeys,
    // AND estimateFloorY/buildRoomConform (room calibration) SAVE, force-
    // enable, then RESTORE every floor mesh's setEnabled around a raycast. If
    // variant exclusivity ALSO used setEnabled, all three would fight over the
    // one flag: a floor switch re-enabled a curtain's other poses, and a
    // calibration whose save-snapshot happened to capture "all poses enabled"
    // restored them all — the exact intermittent "the open pose won't
    // disappear" the naming was reported for, its appearance depending purely
    // on timing. A mesh renders only when isEnabled() AND isVisible are both
    // true, so putting pose selection on isVisible makes the two concerns
    // orthogonal: FloorManager's setEnabled handles WHICH FLOOR, this handles
    // WHICH POSE, and neither can ever clobber the other. Nothing else in the
    // app sets isVisible on an entity mesh (only trigger/teleport/ceiling
    // meshes), so a hidden pose stays hidden through every floor switch and
    // recalibration with no resync needed.
    // The glow swaps the poses: the pose shown now glows, the one hidden stops (a tap finds only the shown pose).
    const poseChanged = this.glow.showPose(byWord, chosen);
    // A pose swap is one of the two things that genuinely changes which
    // geometry occludes a lamp — an opened door or drawn curtain casts a
    // different shadow — so the (otherwise render-once) shadow maps have to
    // be redrawn. Gated on an ACTUAL change: this function runs for every
    // state event on every pose-capable entity, and re-arming on a no-op
    // would put the per-frame cost straight back.
    // A closed cover is a wall for the lamps' light, an open one is not.
    if (poseChanged) { this.bulbs.invalidateShadows(); this.bulbs.setClosedCurtains(this.closedCovers()); this.requestRender(); }
    // Read the flags straight back off the mesh objects (not just "what we
    // just set") so this answers "is __open ACTUALLY hidden right now" with
    // zero ambiguity — a mesh only renders if BOTH isVisible AND isEnabled()
    // are true, so this also catches a floor-visibility (setEnabled) conflict
    // that isVisible alone wouldn't reveal.
    const postState = Array.from(byWord, ([word, meshes]) =>
      `${word}:[${meshes.map((m) => `${m.isVisible ? "V" : "-"}${m.isEnabled() ? "E" : "-"}`).join(",")}]`
    ).join(" ");
    tapDebug(`applyMeshVariant(${entityId}): after toggle (V=visible E=enabled, need BOTH to render) -> ${postState}`, "variant");
    // buildLabelAnchors parents the badge anchor to meshes[0] — arbitrarily
    // whichever pose indexMeshes saw first. Re-anchor it to the chosen
    // (visible) pose so the badge tracks that pose's exact position; its
    // floor-driven show/hide still rides the chosen mesh's setEnabled (owned
    // by FloorManager), unaffected by the isVisible pose toggle above.
    const anchor = this.labelAnchors.get(entityId);
    const chosenMesh = byWord.get(chosen)?.[0];
    if (anchor && chosenMesh && anchor.parent !== chosenMesh) {
      anchor.setParent(chosenMesh);
    }
    return poseChanged;
  }

  /** Route a state change to whichever motion-driven visual it feeds:
   *  - a presence detector linked to a camera  -> that camera's detection beam (motionRoutingOf)
   *  - otherwise, a binary_sensor with a Room set -> that room's floor glow
   *  A sensor already driving a camera beam does NOT also glow its room —
   *  the two are separate treatments for separate device kinds (see the
   *  camera-vs-physical-sensor design discussion), not a doubled-up alert.
   *
   *  EXCEPT: a camera only gets a beam mesh at all when its SweetHome3D
   *  placement was given a real facing rotation (see buildCameraBeams — a
   *  deliberate "no data, no beam" choice, never a guessed direction). A
   *  camera left at its default/unrotated placement — an easy authoring step
   *  to miss, and the single most common reason this whole feature looks
   *  broken — has no beam mesh, so setBeamActive is a silent no-op and motion
   *  on that camera would otherwise show NOTHING at all. Fall back to glowing
   *  the CAMERA's own room instead (not the sensor's — a camera's built-in
   *  motion detector is typically only ever referenced by entity_id as its
   *  linked entity, not separately added as its own mapped/roomed entity,
   *  so the sensor's own fallback below usually has nothing to work with
   *  either). Still real, still opt-in (only fires when the camera's own
   *  Room is set), never a guess about WHERE the camera is aiming. */
  private routeMotion(entity: HassEntity): void {
    // What lights is motionRouting's, its inputs read as the pictures read them (motionRoutingOf, tests/oracles/
    // device_badge.mjs): the cone or the camera's room, or the sensor's own room — nothing for a profile that may not
    // see motion (the guest's, 2.496.210), nothing when Advanced Settings' "Room glow and camera cones" is off (owner,
    // 2026-10-22). Only the painting is here.
    const route = motionRoutingOf(entity, this.motionSource);
    // kept per sensor: what is painted is every sensor's, not this one's alone (relight: a room or cone stays lit while
    // another of its sensors still reads "on")
    if (route.beams.length > 0 || route.rooms.length > 0) this.motionRoutes.set(entity.entity_id, route);
    else this.motionRoutes.delete(entity.entity_id);
  }

  /** Counterpart to routeMotion for EntityMapping.linkedEntityId: when
   *  a linked entity changes state, ring every device that references it
   *  (that device's OWN badge, not the linked entity's — e.g. a camera whose
   *  detection switch was just armed). Fully independent of the beam path
   *  above: different source field, different visual, no shared state. */
  private applyLinkedEntityRouting(entity: HassEntity): void {
    const linkedIds = this.linkedEntityIndex.get(entity.entity_id);
    if (!linkedIds) return;
    // A linked lock rings when UNLOCKED, a cover when open — deviceLook's rule
    // (devicePower), read from the cache apply() has just updated.
    for (const id of linkedIds) {
      const st = this.lastState.get(id);
      const map = this.mapping.get(id);
      if (st && map) this.updateLabel(id, map.type, st);
    }
  }

  /** A PART of a device (deviceHealth.partsOfFolding) lost or regained contact: repaint the device's badge, whose
   *  grey "?" says a dead part (deviceActivity.badgeMarkOf). Only on that change, which is rare: every badge is asked. */
  private applyPartRouting(partId: string): void {
    let hit = false;
    for (const id of this.labels.keys()) {
      // its own part, or its linked entity's: the bottom-right pill says that one (linkPillOf), and it can blink
      const link = this.config.entityMap[id]?.linkedEntityId;
      if (!this.marks.partsOf(id).includes(partId) && !(link && this.marks.partsOf(link).includes(partId))) continue;
      const st = this.lastState.get(id);
      const map = this.mapping.get(id);
      if (st && map) { this.updateLabel(id, map.type, st); hit = true; }
    }
    if (!hit) return;
    // a room chip's number takes its colour in the layout pass (summaryLook.roomHealth)
    this.markLayoutDirty();
    this.requestRender();
  }

  /** A device whose LINKED entity has a badge of its own: that badge wears this device's pictogram (badgeSubject), and
   *  a pictogram can follow its device's state — repaint it when the device moves. */
  private applyLinkOwnerRouting(entity: HassEntity): void {
    const linked = this.config.entityMap[entity.entity_id]?.linkedEntityId;
    if (!linked || !this.labels.has(linked)) return;
    const st = this.lastState.get(linked);
    const map = this.mapping.get(linked);
    if (st && map) this.updateLabel(linked, map.type, st);
  }

  // ---------------------------------------------------------------------------
  // State labels (BJS GUI fullscreen overlay)
  // ---------------------------------------------------------------------------

  /** Does the map admit this device now — the one rule (auth/deviceAccess.admits) over this config's allowance (the
   *  profile's families and kinds folded into it by permissions.filterConfigForRole, the family filter), the device
   *  judged from the live state (its badge's category reads device_class). Public: the blue "clickable" glow and the
   *  PickHandler's tap ask it through one rule (ClickableGlow.tapTarget), so a device never glows or answers a tap where its badge is not admitted.
   *  ⚠️ THEY ASKED ITS CATEGORY (categoryOf) and the hidden list each themselves (architecture review round 3,
   *  2026-12-06); a badge's own type denied (a camera's detection switch for a guest) was never asked. */
  admitted(entityId: string, type: EntityType): boolean {
    return admits(this.allowance(), entityId, accessSubject(entityId, this.lookSource, { type }));
  }

  /** What this config lets the map show (its role-filtered hiddenCategories and deniedTypes), and Only on: the badges'
   *  cull reads it (mapShows); a tap and the clickable glow ask `admitted`, which leaves Only on out (a device's 3D
   *  object still opens its window). */
  private allowance(hidden: readonly Category[] = this.config.hiddenCategories): MapFilter {
    return { hiddenCategories: hidden, deniedTypes: this.config.deniedTypes ?? [], onlyOn: this.config.onlyOn };
  }

  /** Follow FloorManager's floor toggle — only the active floor's badges are
   *  drawn (see cullLabels). Called by SceneManager on every floor change,
   *  AFTER FloorManager has already re-applied mesh.setEnabled() per floor. */
  setActiveFloor(floor: number): void {
    if (floor === this.activeFloor) return;
    this.activeFloor = floor;
    this.openChipKey = null; this.openChipView = null;   // another floor: the open chip folds
    // Badges are culled per storey, and FloorManager's setEnabled sweep is not
    // otherwise visible to the layout pass.
    this.markLayoutDirty();
    // The slabs that occlude changed with the storey: re-test every badge, even
    // if the walker has not moved a millimetre (the sweep used to keep its old
    // answers until the next step).
    this.occlusion.invalidate();
    // A bulb on a now-hidden storey must go dark — its pools are decals
    // FloorManager never toggles, and its PointLight kept lighting through the
    // slab until 2.496.82. Repaint every bulb from its floor-correct state;
    // resync also redraws the shadow maps, since which storey's geometry
    // occludes a lamp just changed (they render once and then hold).
    this.bulbs.resync();
    // the glow follows the floor looked at (a tap does not: floors below are drawn and answer)
    this.glow.setFloor(floor);
    // Mesh variants (curtain/lock poses) need NO floor resync: their
    // exclusivity rides `isVisible`, which FloorManager's per-floor
    // `setEnabled` never touches — see applyMeshVariant's docstring.
    this.requestRender();
  }

  /**
   * The whole-villa fit RADIUS, or 0 for "no zoom shrink" (the walk camera).
   *
   * A threshold, not a scale. Pushed by SceneManager whenever the overview
   * camera moves; the scale itself is derived from the rung in
   * `syncIconZoomToRung`, which is what makes it a function of the rung rather
   * than a second quantity racing it.
   */
  setIconZoomFit(fitRadius: number): void {
    this.iconZoomFitRadius = fitRadius > 0 ? fitRadius : 0;
    this.markLayoutDirty();               // cullLabels reads it (syncIconZoomToRung): an input of the layout
  }

  /** Applies an already-derived zoom scale, snapped onto the zoom lattice. */
  private applyIconZoom(z: number): void {
    // ── QUANTISED ONTO THE ZOOM LATTICE, AND NOT DEADBANDED ────────────────
    // This is the SECOND quantity that scales badge layout with zoom — the
    // rung scales the positions, this scales the sizes — and until 2.414.0 it
    // was continuous while the rung was quantised. So two frames at the SAME
    // rung produced different layouts, which the field capture caught outright:
    //
    //   place rung=53.817 zoom=0.98 … drawn=1 chips=9
    //   place rung=53.817 zoom=0.95 … drawn=6 chips=3
    //
    // Same rung, different answer — the purity violation `rung` exists to make
    // visible.
    //
    // ⚠️ THE LATTICE ALONE DID NOT FIX IT (2.417.0). The caller now DERIVES `z`
    // from the rung, and that is what makes the pair hold still; snapping here
    // is only tidiness on top of a value that is already a function of the
    // rung. Restoring a caller that computes `z` from the raw camera radius
    // re-opens the whole bug however fine this lattice is — see
    // syncIconZoomToRung.
    //
    // The 0.02 deadband both replaced was worse than merely imprecise: whether
    // it updated depended on the PREVIOUS value, so the drawn size — and
    // therefore the layout — became a function of the path taken rather than
    // the zoom arrived at. That is hysteresis, the first of the five things
    // this subsystem's rules forbid outright, hiding in a size setter.
    const snapped = snapToZoomLattice(z);
    if (snapped === this.iconZoomScale) return;
    this.iconZoomScale = snapped;
    // `false`: this runs INSIDE the layout pass, before anything is measured,
    // so the new size is used by this very frame. Asking for another render
    // here would schedule a frame per lattice step for no visible change.
    this.applyIconScale(false);
  }

  /**
   * CSS pixels → the GUI layer's own space.
   *
   * Babylon's fullscreen ADT is sized from `engine.getRenderWidth/Height()`,
   * and SceneManager runs the engine at `1/min(dpr,2)` hardware scaling — so
   * the GUI's "pixels" are RENDER pixels, and one of them is smaller than one
   * CSS pixel on every retina device. badgeMetrics is written in CSS px (its
   * header explains why the old render-px constants were a defect rather than
   * a choice), so everything from it passes through here.
   *
   * Read live rather than cached: `SceneManager.easeResolution` changes
   * hardware scaling mid-session on a slow device, and a cached value would
   * leave the badges sized for a resolution the engine has stopped using.
   */
  private cssToGui(): number {
    return 1 / (this.scene.getEngine().getHardwareScalingLevel() || 1);
  }

  /**
   * The ONE multiplier every badge dimension passes through — user size ×
   * bird's-eye zoom × the CSS→GUI conversion.
   *
   * Both the renderer (applyIconScale, via container.scaleX/scaleY) and the
   * layout (labelBoxes) use this exact value, which is what makes "a layout
   * decision may never use different geometry from the renderer" structural
   * rather than a rule to remember.
   */
  private effectiveScale(): number {
    return this.iconUserScale * this.iconZoomScale * this.cssToGui();
  }

  /**
   * How big a summary is drawn: EXACTLY the size of the badges it replaces.
   *
   * A room chip and an entity group both stand in for badges, so they take the
   * current style's badge height and the current style's own text size. 2.232.0
   * left them on their own constants (30px tall, 15px text) while badges moved
   * to CSS pixels, and on top of that gave them a separate CLUSTER_MIN_SCALE
   * floor of 0.8 against the badges' 0.7 far-zoom cap — so at the zoom where
   * summaries actually appear they were drawn ~14% larger than the badges as
   * well, and read as a different class of object. Reported exactly that way.
   *
   * Deriving both from the badge means the relationship cannot drift again: one
   * scale, one height, one text size, at every zoom and icon-size setting.
   */
  private summaryMetrics(): {
    size: number; font: number; countSize: number; countFont: number;
  } {
    // Its text is its OWN fraction of the badge height — not the badge's VALUE
    // font, which is a small secondary readout and was dragging the room name
    // and the count digit down with it every time it was tuned. See
    // SUMMARY_TEXT_OF_HEIGHT. One function with the villa pictures
    // (placementPass.summaryMetricsOf).
    return summaryMetricsOf(this.metrics, this.isCardStyle());
  }

  /**
   * The room chip's text model — the ONE answer to "how wide will that chip be
   * drawn", handed to both `fitChipLabel` and the merge (2.422.0).
   *
   * Every term comes from what `ensureCluster` actually writes on the control:
   * the advance is badgeMetrics' own for this style's value font, which the
   * chip prints at the same size and the same weight 600; the pad is the left
   * inset plus the right-hand reserve the count overlay sits in. Nothing here
   * is a private constant, which is the whole point — labelLayout carried its
   * own pair until /dry-audit found them, and they were wrong in opposite
   * directions by enough to cancel at one name length and nowhere else.
   */
  private chipTextMetrics(): ChipTextMetrics {
    // The advance follows the font THE CHIP ACTUALLY PRINTS, which since
    // 2.447.0 is the summary's own — not the badge value's. Deriving it from
    // the wrong font is the 2.422.0 defect in a new place: a width model that
    // measures a string at a size nobody draws it at. The real width, as the
    // chip's line text (weight 600) draws it; the estimate where no canvas can
    // say. One function with the villa pictures (labelLayout.chipTextMetricsOf).
    return chipTextMetricsOf(this.metrics, this.summaryMetrics());
  }

  /** Scale every badge container by user-size × zoom, around its anchor point. */
  private applyIconScale(requestFrame = true): void {
    // Scale feeds labelBoxes' every dimension. `requestFrame: false` = the caller is inside (or just
    // before) the frame that draws it — see notifyRenderScaleChanged for the loop a frame there makes.
    if (requestFrame) this.markLayoutDirty(); else this.gate.markDirtyInFrame();
    const s = this.effectiveScale();
    for (const lbl of this.labels.values()) {
      lbl.container.scaleX = s;
      lbl.container.scaleY = s;
    }
  }

  /** The engine's hardware scaling changed (easeResolution's quality valve, or
   *  a DPR change on a moved window), so cssToGui() has moved under every
   *  badge. Cheap: re-scales the existing controls, no rebuild. */
  notifyRenderScaleChanged(requestFrame = true): void {
    // Re-scale ONLY. No repaint: since 2.321.0 the bake targets the device's
    // best-case resolution (glyphBakePx / bestCssToGui), so it does not depend
    // on where the valve currently sits and nothing has to be re-baked when
    // that moves. 2.320.0 repainted here, which was correct for a live-valued
    // bake and would now hitch the map on every idle sharpen.
    //
    // ⚠️ `requestFrame: false` is not an optimisation, it breaks a LOOP.
    // applyIconScale asks for a frame, which is right when the caller is the
    // resolution valve (nothing else is going to redraw). It is fatal when the
    // caller is the render loop's own idle branch: the request re-arms the
    // interactive branch, that branch un-sharpens, un-sharpening re-scales,
    // re-scaling asks for another frame — a device that had gone quiet would
    // render forever, alternating resolutions. Callers that are ABOUT to draw
    // pass false and let their own render pick the new scale up.
    this.applyIconScale(requestFrame);
  }

  // ANSWERED and de-instrumented (2.356.0). The census read
  // `rebuildLabels:2:65` on an M1: two runs per load, 65ms TOTAL, of which the
  // indexMeshes call was 63 — so the second run has essentially nothing to do
  // and there is no expensive repetition here to fix. Against a ~2.9s load
  // whose largest term is a 1.7s GLB parse, this is not where the time is.
  // ⚠️ SPANNED AGAIN (2026-12-06): on a villa that is up, a registry refresh or
  // a config change rebuilds ~420 badges here; the census says how often.
  private rebuildLabels(): void {
    const end = beginSpan("rebuildLabels");
    try {
      this.rebuildLabelsNow();
    } finally {
      end();
    }
  }

  private rebuildLabelsNow(): void {
    // The label SET itself is about to change — every pooled slot below is
    // re-derived from scratch on the next pass.
    this.markLayoutDirty();
    // Bail if the engine is gone. rebuildLabels can be reached from
    // updateConfig on a React commit that lands AFTER a WebGL context loss has
    // torn the engine down, and the first `new Image(...)` below then throws
    // "Invalid engine. Unable to create a canvas." out of a promise nobody
    // awaits — an unhandled rejection, seen in the field.
    const engine = this.scene.getEngine();
    if (!engine || engine.isDisposed) return;

    // Ensure the GUI layer exists.
    if (!this.labelLayer) {
      this.labelLayer = AdvancedDynamicTexture.CreateFullscreenUI("entityLabels", true, this.scene);
    } else {
      // DISPOSE the previous controls — do not merely detach them.
      //
      // This was a substantial memory leak. clearControls() only removes
      // controls from the container; it releases nothing. Every rebuild
      // orphaned roughly five controls per entity (panel, badge, glyph Image,
      // value wrapper, value text) — around 420 of them on this villa — and
      // each GUI Image carries its own backing canvas. Nothing referenced them
      // afterwards, but Babylon still held them, so they were never collected.
      //
      // Rebuilds are frequent: every indexMeshes, and every repaintBadges,
      // which until the entityMapDelta fix ran on each window focus. Field
      // telemetry showed a tab climbing from ~400MB to over 2GB across a
      // session of ordinary use, ending in a WebGL context loss and a failed
      // load. Container.dispose() is recursive over children, so disposing the
      // direct children of the root releases the whole tree; the array is
      // copied first because dispose() mutates it as it goes.
      for (const child of this.labelLayer.rootContainer.children.slice()) {
        child.dispose();
      }
      this.labelLayer.rootContainer.clearControls();
    }
    // The dispose loop above already freed the cluster chips (they're children
    // of the same root) — drop the map's now-dangling references and the
    // TransformNodes they anchored to, or ensureCluster would hand back a
    // disposed control and the chips would silently stop rendering.
    for (const c of this.clusters.values()) c.node.dispose();
    this.clusters.clear();
    // Same reasoning for the entity groups: their controls were children of
    // the cleared root, so the map holds disposed references and
    // ensureEntityGroup would hand one back.
    for (const c of this.entityGroups.values()) c.node.dispose();
    this.entityGroups.clear();
    this.liftedBadges.clear();
    this.liftedCards.clear();
    this.pass.begin();
    this.labels.clear();
    this.labelLayer.rootContainer.isVisible = true;

    // Every mesh-bound entity feeds the same badge pipeline, anchored at its
    // own bounding-box top (see buildLabelAnchors) — except an entity folded
    // into a device group as a non-primary member (config.deviceGroups):
    // its reading lives in the primary's window instead (see
    // MergedReadings), so it gets no badge of its own.
    const hiddenMembers = groupMemberIds(this.config.deviceGroups);
    const sources: { entityId: string; anchor: TransformNode; type: EntityType }[] = [];
    for (const [entityId, meshes] of this.byEntity) {
      if (!meshes.length) continue;
      if (hiddenMembers.has(entityId)) continue;
      // a badge only from an object named after the entity itself — never its poses nor "__nobadge" (badgeMeshes),
      // a curtain's poses excepted
      if (!badgeMeshes(meshes, entityId).length) {
        tapDebug(`${entityId}: no badge, the model has no object named after it (only ${meshes.map((m) => m.name).join(", ")})`, "mesh");
        continue;
      }
      const map = this.mapping.get(entityId);
      if (!map) continue;
      const anchor = this.labelAnchors.get(entityId) ?? meshes[0];
      sources.push({ entityId, anchor, type: map.type });
    }

    for (const { entityId, anchor, type } of sources) {
      const access = accessSubject(entityId, this.lookSource, { type });
      const category = access.category;
      const subject = badgeSubject(entityId, this.lookSource, { type });
      // A compact column: a category-coloured squircle icon badge (see
      // badgeIcons.ts) over an optional value pill. The device CATEGORY reads
      // from the badge's fixed background colour, the device TYPE from its
      // glyph, the STATE from an outline ring around it (see updateLabel),
      // and the value pill only appears for entities with a meaningful
      // reading (%, °, sensor value). Children are top-aligned in a
      // fixed-height panel so the badge never shifts when the pill shows/hides.
      const card = this.isCardStyle();
      const m = this.metrics;
      // ── THE CONTAINER IS THE CARD (2.253.0) ──────────────────────────
      // In card mode the value lives INSIDE the card, so the container holds
      // exactly one child and has nothing to be taller than it for. It was
      // 34 against a 28-tall card — a leftover of the classic layout, where
      // the container really does stack a badge, a gap and a pill.
      //
      // Those 6 units were not harmless. A vertical StackPanel top-aligns its
      // children, so all of the slack sat BELOW the card; and the container's
      // bottom edge is what lands on the anchor (linkOffsetY = -h/2 cancels
      // Babylon's own -height/2, see labelBaseOffsetY), so the card floated
      // six units clear of the point it is supposed to sit on. Reported as
      // the icon looking high in the badge, with visibly more room under the
      // art than over it — which is exactly what a box with all its slack at
      // the bottom looks like.
      //
      // It also put labelBoxes out of step with the renderer: its `cy` needed
      // a hand-tuned `- 4` to approximate the offset, and still landed 7 units
      // from where the card actually drew. Layout geometry may never differ
      // from render geometry; with one height there is nothing to keep in step.
      const labelH = card ? m.cardHeightPx : m.labelHeightPx;
      // ── The card's INNER height, which is not its height ─────────────────
      // Babylon's Rectangle insets its children by its border on all four
      // sides (rectangle.js: `_measureForChildren.height -= 2 * thickness`),
      // so a card carrying the 3px state ring has only cardHeightPx - 6 of
      // usable box. Sizing the glyph to the card's OUTER height put a 34px
      // icon in a 28px area: it overflowed and was clipped 3px top and
      // bottom, losing 18% of its height, which reads as an icon jammed
      // against the badge's edges rather than centred in it. Reported exactly
      // that way, and only ever for the card style — the classic badge bakes
      // its ring into the image and runs thickness 0, so its children get the
      // whole control.
      //
      // Reserved UNCONDITIONALLY, not only while a ring is showing: the ring
      // comes and goes with state, and sizing the icon off the current one
      // would resize the glyph every time a device turned on. Same rule the
      // pill-capable collision box already follows — measure what it can be,
      // not what it happens to be.
      // The card's WORST-CASE inner box: Babylon's Rectangle insets its
      // children by its border, and that border is at its heaviest
      // (ringThicknessPx) whenever the device is active or alerting. Sizing
      // the icon area to anything larger would clip it in exactly those
      // states. Kept as the CEILING on the glyph rather than as the icon
      // area's height — see glyphPx, which is the one number both the row
      // and the value box are built from now.
      // Sized off the CARD, and DELIBERATELY smaller than its inner box.
      //
      // Two mistakes are encoded here, both reported. Tying the icon to
      // cardInnerH made it a function of the RING, so a fine pointer's thinner
      // ring drew a different icon-to-card ratio than a touch card's thicker
      // one — the same build showing different badges on two devices. And
      // filling the inner box exactly left NO PADDING at all: the art sat
      // flush on the border with its rounded corners colliding with the
      // card's, which reads as a clipped icon rather than one sitting in a
      // badge. The fraction is of the CARD and leaves real space on all four
      // sides; see badgeMetrics.cardIconFraction.
      // The bottom bar's own proportions, read from the tokens it is styled
      // with (see config/chipProportions). The chip's CONTROL is the card
      // minus its ring; the glyph drawn inside it is that fraction of the
      // chip, exactly as `.summary-tile-icon svg` is of `.summary-tile-icon`.
      // CLAMPED to the worst-case inner box rather than merely documented as
      // fitting it: cardIconFraction is a design decision and ringThicknessPx
      // is a drawing constraint, and the two are tuned independently. A future
      // heavier ring, or a more generous fraction, would otherwise clip the
      // icon in the active state only — the state nobody screenshots, because
      // the badge looks fine at rest.
      const glyphPx = this.glyphPxFor(card);
      // The card's struts (badgeCard.cardStruts — one owner for its width
      // terms, shared with the layout's estimate) are badgeControls'.

      const container = new StackPanel(`lbl_${entityId}`);
      container.isVertical = true;
      container.width = `${m.labelMaxWidthPx}px`;
      container.height = `${labelH}px`;
      container.spacing = 3;
      this.labelLayer.addControl(container);
      container.linkWithMesh(anchor);
      // The anchor already sits at (or just above) the asset's own top edge —
      // see buildLabelAnchors — so the only pixel offset needed is to lift
      // the WHOLE container clear of that point
      // (rather than centering it on the point), not the large hand-tuned
      // constant this used to be.
      // Overwritten every layout pass by labelBaseOffsetY (which explains why
      // the lift is scaled); this is just the pre-first-pass value.
      container.linkOffsetYInPixels = -(labelH / 2) * this.effectiveScale();

      // `badge` is the single tappable region either way (badgeContaining
      // hit-tests it) — classic: a transparent squircle whose fill is the
      // composited category+glyph image, showing state as an outline ring.
      // card: a SOLID state-coloured rounded card (neutral by default, see
      // categorySurface) holding an icon chip + value inline (its fill/ring
      // are driven in updateLabel).
      // BOTH styles use the SAME baked squircle image (badgeImageDataUrl) at
      // the SAME inset — 0, so the art fills its control. The card used to
      // bake a margin of its own on top of the border it already draws, which
      // is two frames around one icon; see the glyph source below.
      // BOTH styles use the SAME baked squircle image (badgeImageDataUrl) at
      // the SAME inset — 0, so the art fills its control. The card used to
      // bake a margin of its own on top of the border it already draws, which
      // is two frames around one icon; see the glyph source below.
      const glyph = new Image(`lbl_glyph_${entityId}`,
        // The card bakes a 10% inset so its squircle sits as a CHIP with the
        // card showing around it; the classic badge fills its own control
        // (inset 0). 2.241.0 removed this on the reasoning that the card's own
        // border made a second frame redundant — but the reference the design
        // was always measured against has the chip, and without it the art had
        // no padding of its own and sat flush on the border.
        badgeImage({
          category, iconKey: iconKeyFor(subject.type, subject.entity), state: "off",
          color: subject.color, inset: card ? BADGE_INSET_CARD : 0,
          // Card: the Rectangle above strokes the edge, so the chip bakes no
          // ring of its own — see updateLabel for the doubled outline this
          // stops. Classic: the image IS the badge and carries its own.
          // Card only: the glyph is bolder there — see ICON_STROKE_VIEWBOX_BOLD.
          ring: card ? "none" : "baked", bold: card,
          // ⚠️ `glyphBakePx`, NOT `glyphPx`: the bake size is in RENDER pixels;
          // every other number here is unscaled CSS px. The CSS one baked the
          // first version of every badge at the wrong rung — it self-healed on
          // the first state change, so it stayed wrong only for a device that
          // had never reported.
          bakePx: this.glyphBakePx(card),
        }));


      // its picture is decoded after the frame that asked for it: it asks for the frame that shows it
      glyph.onImageLoadedObservable.add(() => this.frames.once());

      // Tap/long-press handling is NOT wired here — see pickBadgeAt()'s
      // docstring for why. The badge is a purely visual control now.
      // CARD: built by badgeControls.buildCardBadge. CLASSIC: the glyph fills a round badge and the
      // value is a dark pill below it.
      let badge: DashableRectangle;
      let barePad: Rectangle | null = null;
      let padL: Rectangle | null = null;
      let valueSpacer: Rectangle | null = null;
      let valueTail: Rectangle | null = null;
      let valueWrap: Rectangle;
      if (card) {
        ({ badge, barePad, padL, valueSpacer, valueWrap, valueTail } = buildCardBadge(entityId, m, glyphPx, glyph));
      } else {
        badge = new DashableRectangle(`lbl_badge_${entityId}`);
        badge.height = `${m.badgeDiameterPx}px`;
        badge.cornerRadius = m.badgeDiameterPx * BADGE_CORNER_FRACTION;
        badge.thickness = 0;
        badge.width = `${m.badgeDiameterPx}px`;
        glyph.width = `${glyphPx}px`;
        glyph.height = `${glyphPx}px`;
        glyph.stretch = Image.STRETCH_UNIFORM;
        badge.addControl(glyph);
        valueWrap = new Rectangle(`lbl_valwrap_${entityId}`);
        valueWrap.thickness = 0;
        valueWrap.adaptWidthToChildren = true;
        // An adaptWidthToChildren container with its own padding cancels it to
        // nothing unless the padding is the children's (badgeControls' badge).
        valueWrap.descendantsOnlyPadding = true;
        valueWrap.height = `${m.valueChipHeightPx}px`;
        valueWrap.cornerRadius = m.valueChipHeightPx / 2;
        valueWrap.background = "rgba(15,23,42,0.85)";
        // Padding must clear the stadium's corner radius (VALUE_CHIP_HEIGHT/2) or
        // the text crowds the rounded ends and reads as touching the edges.
        //
        // ⚠️ FLAGGED BY /dry-audit, DELIBERATELY NOT CHANGED (2026-08-18). This is
        // the SAME wrap object that carries `adaptWidthToChildren` and
        // `descendantsOnlyPadding`, and the card branch above measured what that
        // combination actually does: padding SIZES the box and does not offset the
        // children, so it collects on one side. The prediction here is therefore
        // that this pill's text sits LEFT with both pads piled to its right.
        //
        // Left alone on purpose: this install runs the CARD style, so nothing can
        // verify it on hardware, and the failure would look different anyway (a
        // value off-centre inside its own dark pill, with no icon beside it to
        // measure against). Fix it the day someone reports the classic style's
        // value looking off-centre — and fix it with struts, the way the card
        // was, not with another padding value.
        valueWrap.paddingLeft = `${m.pillPadXPx}px`;
        valueWrap.paddingRight = `${m.pillPadXPx}px`;
        badgeShadow(valueWrap, "pill");
        valueWrap.isVisible = false;
      }
      badge.background = card
        ? categorySurface(category, "off", this.config.entityMap[entityId]?.badgeColor).fill
        : "transparent";
      badgeShadow(badge);
      // ⚠️ THE PILLS STAND OUTSIDE THE SQUARE (owner, 2026-10-22: "one corner per device"). The picture keeps a margin
      // for them (badgeIcons.PILL_MARGIN) and is drawn PICTURE_SCALE larger than its control — a render scale, so the
      // layout and the tap box stay the square's — and nothing on the way up may clip what overhangs. Both flags:
      // clipChildren only stops the rounded clip and the culling; clipContent (Babylon's default true) still clips a
      // control's whole drawing, children included, to its own box — the top pill was cut flat (owner, 2026-11-18).
      glyph.scaleX = PICTURE_SCALE;
      glyph.scaleY = PICTURE_SCALE;
      badge.clipChildren = false;
      badge.clipContent = false;
      container.clipChildren = false;
      container.clipContent = false;
      container.addControl(badge);
      // Classic: the pill hangs below the badge, in the container's column.
      if (!card) container.addControl(valueWrap);


      // Card: the surface's glyph colour, so it stays legible on a neutral
      // badge and shifts with state exactly as the icon does. Classic: white,
      // on its own dark pill. updateLabel re-applies the card case per state.
      const valueText = badgeText(`lbl_value_${entityId}`, {
        // LEFT so the number starts at a known x beside the icon (resizeToFit
        // measures the advance width, which carries the last glyph's side
        // bearing, so a centred string drifts by half of it).
        align: "left",
        // ⚠️ THE OPTICAL NUDGE STAYS ON. I turned it off in 2.448.0 arguing that
        // `resizeToFit` removes the situation it corrects, and the drawn geometry
        // says the argument was right and the conclusion was wrong: badge y447+20,
        // glyph y449+16, text y452+10 — every box centred on 457.0, and the owner
        // still reads the digits as sitting high. That is EXACTLY what this file's
        // header already recorded: "the arithmetic says no correction is needed.
        // It does not match the screen, and the value that does — half a
        // descender — was arrived at by a person looking at real hardware after
        // the arithmetic had twice been trusted over them." I trusted it a third
        // time. Whatever in Babylon's chain the model misses, it is still there
        // with resizeToFit on.
        fontPx: card ? m.cardValueFontPx : m.pillValueFontPx,
        color: card
          ? categorySurface(category, "off", this.config.entityMap[entityId]?.badgeColor).ink
          : PILL_TEXT,
        weight: "600",
        metrics: m,
      });
      valueWrap.addControl(valueText);

      this.labels.set(entityId, {
        container, badge, glyph, valueWrap, valueSpacer, valueTail, padL, barePad, valueText, anchor, type, category, access,
      });

      // Repaint from the last known state so a rebuild (toggle on / icon edit)
      // shows live status immediately instead of an idle default. An entity
      // with NO cached state has never received a single live update from HA
      // — apply() (the only caller of updateLabel outside this constructor)
      // fires exclusively off real HA state events, so an entity_id that's
      // misconfigured or was removed/renamed in HA generates none, EVER. Left
      // as "no cached state, do nothing", such a badge stayed frozen at this
      // constructor's plain full-colour default forever — impossible to
      // distinguish from a genuinely healthy device on the map. A synthetic
      // "unavailable" stub routes it through the exact same updateLabel path
      // (dim/desaturated glyph, no ring) as a real device HA lost contact
      // with — the SAME convention isUnavailable() already uses elsewhere
      // (entity == null counts as unavailable), just applied here too.
      const cached = this.lastState.get(entityId) ?? phantomEntity(entityId);
      this.updateLabel(entityId, type, cached);
      // Same reasoning, but for the MESH itself (emissive glow, on/off alpha
      // fade — see applyToMesh): that only ever runs from apply(), which
      // fires exclusively off real HA state events. A light whose entity_id
      // has never once received one (freshly added in SweetHome, not yet
      // wired up in HA, or just never toggled since the app started) sat at
      // this constructor's plain opaque baseline forever — indistinguishable
      // from a genuinely broken fixture, and exactly why newly added light
      // assets looked "stuck" solid-coloured while identical, already-toggled
      // fixtures correctly went translucent when off. Replaying against the
      // same cached-or-phantom state used for the badge above means a mesh's
      // FIRST paint is already correct, with no live event required.
      const meshesForEntity = this.byEntity.get(entityId);
      const mapForEntity = this.mapping.get(entityId);
      if (meshesForEntity?.length && mapForEntity) {
        for (const mesh of meshesForEntity) this.applyToMesh(mesh, mapForEntity, cached);
        if (mapForEntity.type === "light") this.bulbs.show(meshesForEntity, this.lightReading(cached, mapForEntity));
      }
    }
    // The label set is now final for this build — refresh the hit-test view.
    this.labelsNewestFirst = [...this.labels].reverse();
    this.applyIconScale(); // honour current size + zoom on freshly built badges
  }

  /**
   * Repaint one badge from a state, run the layout again when anything that
   * AFFECTS IT changed, and ask for the frames its own change needs
   * (drawnChange.ts): none when it looks the same.
   *
   * The distinction earns its keep: `apply()` runs on every HA state event, a
   * villa pushes them constantly, and this used to end with an unconditional
   * markLayoutDirty() — so a thermometer ticking from 21.4°C to 21.5°C forced
   * a full relayout of every badge on the next frame, with the camera dead
   * still. cullLabels runs inside scene.render(), so that cost lands squarely
   * in the frame time.
   *
   * Only three things here can move a box: the CATEGORY (it gates visibility
   * through hiddenCategories), the value pill's VISIBILITY, and the value's
   * TEXT LENGTH — length, not content, because labelBoxes measures characters.
   * 21.4°C → 21.5°C is the overwhelmingly common event and changes none of
   * them. Everything else this method touches — fill, ring, glyph, alpha — is
   * colour at fixed geometry.
   */
  /** Re-bake every badge's glyph at the current size.
   *
   *  ⚠️ IT GOES THROUGH `updateLabel` RATHER THAN CALLING THE BAKE ITSELF, so
   *  there is still exactly one place that decides a glyph's source. A second
   *  call site would be a second answer to "what size is this icon", which is
   *  the defect this method exists to fix. */
  private repaintGlyphs(): void {
    for (const id of this.labels.keys()) {
      const st = this.lastState.get(id);
      const map = this.mapping.get(id);
      if (st && map) this.updateLabel(id, map.type, st);
    }
  }

  private updateLabel(entityId: string, type: EntityType, entity: HassEntity): void {
    const lbl = this.labels.get(entityId);
    if (!lbl) return;
    const before = this.badgePaint(lbl);
    const prevCategory = lbl.category;
    const prevText = lbl.valueText.text;
    const prevVisible = lbl.valueWrap.isVisible;
    // Re-resolve the filter category now that this state may carry the
    // device_class (e.g. an enum sensor → Network) — cullLabels reads it live.
    // The badge as the pictures draw it too (utils/deviceBadge): a linked entity placed on its own wears its device's
    // badge, its face its own. THREE independent facts, three independent sets of pixels (owner, 2026-10-22: badge
    // proposal 2): the FACE is what the device does, the top-right MARK what is wrong with it, the BOTTOM-RIGHT pill its
    // linked entity (owner, 2026-10-22: "one corner per device"). A COUNT summary reads the worst of both — see
    // deviceActivity.groupLook.
    const { subject, bake } = deviceBadge(entityId, this.lookSource, { type, entity });
    lbl.category = bake.category;
    lbl.access = { owner: subject.id, type: subject.type, ownType: type, category: bake.category };
    const { state, mark, linkPill, iconKey, color: override } = bake;

    // The face's own surface says "no trustworthy state" (faded, grey glyph — categorySurface's `faded`, baked into
    // the picture so the mark beside it stays whole) — no whole-badge alpha wash here.
    lbl.glyph.alpha = 1; // never set elsewhere now — no cascading ambiguity

    if (this.isCardStyle()) {
      // ── NEUTRAL CARD, COLOURED CHIP ──────────────────────────────────
      // The bottom bar's tiles are the same arrangement drawn in the DOM, and
      // they invert what this used to do: `.summary-tile` is transparent while
      // `.summary-tile-icon` carries `--tile-fill`. That is exactly what makes
      // its chip read as a deliberate object.
      //
      // This card used to take the STATE fill itself, and the baked chip took
      // the same one — so the chip was the same colour as the surface behind
      // it and only its ring separated them, which drew as a faint vertical
      // seam beside the value rather than as a chip. Reported as the icon and
      // text having no padding and, later, as the rendering simply being
      // wrong; the spacing was only half of it.
      //
      // So: the card is always the RESTING surface, and the chip below carries
      // the state. The card's ring still shows state, because that is the
      // attention signal and a neutral card must not swallow it.
      const surface = categorySurface(lbl.category, state, override);
      lbl.badge.background = categorySurface(lbl.category, "off", override).fill;
      // ── EXACTLY ONE RING, AT THE WEIGHT THE STATE ASKS FOR ─────────────
      // Two independent things were drawing it: this Rectangle's border, and
      // the ring baked into the chip image below. They are the same colour a
      // few pixels apart with the same fill on both sides of the gap, so every
      // card badge carried a nested-square outline — clearest on a RESTING
      // badge, where the only thing either outline contributes is a faint grey
      // rectangle drawn twice. The dashed unavailable state was already
      // recognised as needing exactly one of them; it was true of every other
      // state too.
      //
      // The Rectangle wins, because it is the one that can follow the control's
      // own corner radius and scale. `unavailable` is the single exception:
      // Babylon GUI has no dashed border, so that dash can only come from the
      // canvas — there the image spans the full control (inset 0) and this
      // Rectangle stands down instead, which puts the dash on the badge's outer
      // edge where every other state's ring is.
      //
      // The WEIGHT was a second defect in the same line. `ringThicknessPx`
      // went on unconditionally, so an idle badge — whose surface asks for a
      // 1px hairline (categorySurface's `ringHairline`) — was stroked at the
      // full state weight. That is what made a resting badge read as heavily
      // outlined rather than quiet, and it is the same rule the room chip and
      // the entity group already follow (`ringRed ? ringThicknessPx : 1`).
      // ONE mechanism for every state's border, the dashed one included: the
      // card's own Rectangle, which can dash (dashableRectangle). The dash was
      // a separate baked image over the card (2.496.130) and it did not agree
      // with the Rectangle on where the edge is — "why is there a difference
      // in the icon shape?" (owner). Same corner, same weight, same place.
      // The card's frame is badgeLook's — the same answer a group's chip and
      // a room chip get (round 8).
      applyBadgeFrame(lbl.badge, badgeRing(surface, this.metrics.cardHeightPx, this.metrics), this.metrics.cardHeightPx);
      // Every state's chip is baked the same way: inset, with no ring of its
      // own, at the card style's heavier glyph weight.
      lbl.glyph.source = badgeImage({
        category: lbl.category, iconKey, state, mark, linkPill, color: override,
        inset: BADGE_INSET_CARD, ring: "none", bakePx: this.glyphBakePx(true), bold: true,
      });
      // Neutral ink, on a now-neutral card — the bottom bar's value is
      // `--text-primary` beside a coloured chip, not the chip's own hue. The
      // state is carried by the chip and the ring; the number is just a number.
      lbl.valueText.color = categorySurface(lbl.category, "off", override).ink;
    } else {
      // Classic style bakes fill + ring straight into the glyph image itself
      // (see badgeIcons.ts) — the wrapping Rectangle stays a plain
      // transparent hit-target, not a second ring drawn on top of the baked one.
      lbl.badge.background = "transparent";
      applyBadgeFrame(lbl.badge, NO_RING, this.metrics.badgeDiameterPx);
      lbl.glyph.source = badgeImage({
        category: lbl.category, iconKey, state, mark, linkPill, color: override, ring: "baked", bakePx: this.glyphBakePx(false),
      });
    }
    lbl.badge.alpha = 1;
    // an alarm or a critical device silent: the badge breathes (animatePulse); anything else is still
    if (isUrgent({ mark, linkPill })) this.urgentBadges.add(entityId);
    else this.urgentBadges.delete(entityId);
    // The value pill is never shown for an unavailable entity anyway
    // (compactValue short-circuits to "" for every type when state is
    // unavailable/unknown — see below), so it needs no alpha of its own.

    const value = this.groupedValue(entityId, compactValue(type, entity));
    lbl.valueText.text = value;
    // ⚠️ THE PASS DECIDES WHETHER A READING SHOWS; a new reading only hides an empty one here (2.496.553). This showed
    // every non-empty reading, so one the pass had dropped for touching a neighbour was drawn over it again until the
    // next layout. And the layout reran only on a change of LENGTH: "111 W" → "888 W" grew by 0.9 em with nothing
    // re-measured. It reruns now when a reading's drawn width grows (valueAdvance), or its length changes.
    if (!value) this.setValueVisible(lbl, false);
    // ⚠️ ONLY ON (owner, 2026-12-06): a device switched on or off, or whose trouble starts or ends (owner,
    // 2026-12-30, 2026-12-31), shows or hides its badge while it is pressed
    const prevKept = lbl.onlyOnKeeps;
    // its linked entity counts too (owner, 2026-12-06: a pump's power sensor whose relay is on): a change of the linked
    // one reaches here through applyLinkedEntityRouting. The SAME answer the cull's mapShows reads, from the same source
    // (the cache, filled before any badge repaints: apply); ⚠️ it was a copy of mapShows' input, edited twice (1e2b89606).
    lbl.onlyOnKeeps = onOrInTrouble(entityId, this.lookSource);
    const dirty = lbl.category !== prevCategory
      || (this.config.onlyOn && lbl.onlyOnKeeps !== prevKept)
      || value.length !== prevText.length
      || valueAdvanceEm(value) > valueAdvanceEm(prevText)
      || lbl.valueWrap.isVisible !== prevVisible;
    const change = badgeChange(before, this.badgePaint(lbl));
    if (dirty || change === "layout") this.markLayoutDirty();
    else askFrames(this.frames, { object: false, badge: change === "frame" });
  }

  /** One badge as it is drawn now (drawnChange.ts). */
  private badgePaint(lbl: LabelControls): BadgePaint {
    const { badge, glyph, valueText, valueWrap, container } = lbl;
    return {
      face: [glyph.source, badge.background, badge.color, badge.thickness, badge.dash?.join() ?? "", badge.alpha, valueText.color].join("|"),
      reading: valueWrap.isVisible ? valueText.text : "",
      shown: container.isVisible,
    };
  }

  /**
   * Does this badge take part in the layout at all?
   *
   * ONE definition, because there were two: cullLabels applied category,
   * mesh-enabled and floor filters inline, and the zoom-to-room solver
   * (solveRoomZoomRadius) applied a looser set of its own. So the solver could
   * promise a shot that decluttered a set of badges the renderer was never
   * going to draw, or miss one it was — which is how "tap a room" came out
   * differently on consecutive taps.
   *
   * Deliberately NOT filtered: suppressedEntityIds (hidden-in-HA /
   * config-diagnostic). A previous version hid the badge entirely for any
   * suppressed entity, which regressed every UniFi access-point "State"
   * sensor (diagnostic-category by the integration's own convention) off the
   * map even though each was deliberately bound to real geometry. The map
   * represents physical devices spatially; HA's "diagnostic" classification is
   * about decluttering a flat SETTINGS list, a different concern entirely. The
   * room chip's COUNT is filtered instead (updateClusters), which is the only
   * place a mismatch against SummaryGroupPanel's list actually mattered.
   *
   * Enabled-state and floorIndex come from the entity's bound MESH (byEntity),
   * not the anchor's own parent chain: most anchors are parented straight to
   * their mesh (buildLabelAnchors) so the two agree, but a fan's anchor is
   * deliberately detached onto its spin pivot's non-rotating parent
   * (detachFanLabelAnchor) so the badge doesn't spin with the blades — and
   * that parent is a shared container FloorManager never touches, so it always
   * reads "enabled" with no floorIndex. Reading the anchor's parent for THAT
   * case silently stopped culling the fan's badge on the other floor.
   */
  private badgeEligible(id: string, lbl: LabelControls, hidden: readonly Category[]): boolean {
    // A hidden category, or ⚠️ HIDDEN IN THE VILLA'S SYSTEM: NO BADGE (owner, 2026-10-22: badge proposal 2). It was drawn
    // quiet; it is no device on any other surface, so the map names nothing for it — and, not shown, it is in no room
    // chip's count. The pictures ask the same (auth/deviceAccess.mapShows): the profile's families and kinds included.
    if (!mapShows(id, lbl.access, this.allowance(hidden), this.lookSource, this.marks.placed)) return false;
    // ── DISMISSAL DOES NOT HIDE A BADGE (2.254.0) ────────────────────────
    // It used to: `if (dismissedEntityIds.has(id)) return false`, added so the
    // map would stop disagreeing with the room's own modal about a device
    // whose integration had been removed from HA. That killed the
    // disagreement in the wrong direction. The mesh is still in the model and
    // still resolves through resolveMeshToMapping, so it kept its blue
    // "clickable" outline and still opened a panel — the app knew about a
    // device it then refused to name anywhere, and the only visible evidence
    // was geometry that glowed and led to a dead end.
    //
    // A device the model carries and Home Assistant does not is a FACT worth
    // reporting, not noise to suppress. It draws as unavailable — the faded
    // face and grey "?", from the phantom state rebuildLabels already paints it with
    // — and every list files it under "Not in Home Assistant", its own
    // heading beside "Not on the map" (SummaryGroupPanel).
    //
    // Dismissal keeps the meaning it was actually built for: it still strips
    // the id from what is on the map (config/onTheMap), so a dismissed device
    // is not counted against Facility readiness and does not sit in the HUD's
    // unavailable-devices alert. "Remove" means "stop nagging me", which it
    // always did; it never needed to mean "pretend the geometry is not there".
    //
    // Nothing here makes a room chip red over it, either: both the chip's and
    // the group's unavailable signal read `lastState`, and an entity HA has
    // never reported has no entry in it.
    const mesh = this.byEntity.get(id)?.[0];
    if (!(mesh ? mesh.isEnabled() : lbl.anchor.isEnabled())) return false;
    // Floors below the active one stay RENDERED (cumulative floors: the 2F
    // view keeps the 1F shell underneath), but badges are GUI overlay and
    // would draw straight through the 2F slab — only the active floor's.
    // The bound mesh first, then the anchor (each before its parent).
    return onActiveFloor(stampedFloor(mesh, lbl.anchor), this.activeFloor);
  }

  /** Decide which badges are visible, then group the ones whose room is too
   *  crowded to show individually behind that room's cluster chip instead
   *  (updateClusters) — never nudged, so a shown badge
   *  is always at the exact same spot relative to its device. Hidden
   *  regardless: anchors projecting behind the camera (z outside [0,1]),
   *  categories filtered off in the HUD, and entities on a hidden floor. */
  private cullLabels(): void {
    // ⚠️ CLEARED HERE, at the top of the PASS — not inside placeEntityGroups,
    // which is where it started and which silently broke the instrument: the
    // solver's `pair` lines are pushed BEFORE that method runs, so clearing
    // there wiped every one of them and a capture came back with a `place`
    // line and no pairs at all. Anything buffered for this pass has to be
    // reset where the pass begins, or the buffer eats the earliest writers.
    this.pass.seatLog.length = 0;
    if (this.labels.size === 0) return;
    const cam = this.scene.activeCamera;
    if (!cam) return;
    const eng = this.scene.getEngine();
    const vp = cam.viewport.toGlobal(eng.getRenderWidth(), eng.getRenderHeight());
    const tm = this.scene.getTransformMatrix();
    const hidden = this.config.hiddenCategories;

    // ── Frame budget: is this pass needed at all? (see layoutDirty) ─────────
    // The view-projection matrix answers "did the camera change" completely —
    // position, orbit, zoom and fov all land in it — and the viewport size
    // catches a resize. Compared BEFORE any allocation, so the common
    // animating-but-static-view frame (a spinning fan, a pulsing alert) costs
    // 16 float comparisons instead of a full relayout.
    if (!this.gate.open(tm.m, vp.width, vp.height)) return;     // nothing that moves a badge changed (layoutGate.ts)
    // The camera moved, zoomed or turned since a chip was opened: it folds.
    // Its POSE, never the view-projection (cameraPose: the resolution valve moved that, and a chip opened by one click
    // folded by itself, owner's clip 2026-11-14).
    if (this.openChipView && poseMoved(this.openChipView, cameraPose(this.scene.activeCamera))) {
      this.openChipKey = null; this.openChipView = null;
    }

    // Every badge that passes the non-view culls (category / floor / enabled).
    // Deliberately NOT filtered by what is currently framed — see groupBadges.
    // Pooled across frames (badgeFrame.ts) rather than rebuilt.
    // NOTE: suppressedEntityIds (hidden-in-HA / config-diagnostic) is
    // deliberately NOT filtered here (badgeEligible says why). The badge must
    // vanish with its device when FloorManager hides that floor: badgeEligible
    // reads the entity's bound MESH, not the anchor's own parent chain (a fan's
    // anchor sits on its spin pivot's non-rotating parent, never disabled).
    const frame = this.frame;
    frame.begin();
    for (const [id, lbl] of this.labels) {
      if (!this.badgeEligible(id, lbl, hidden)) {
        lbl.container.isVisible = false;
        continue;
      }
      const wp = lbl.anchor.getAbsolutePosition();
      const p = this.projTmp;
      Vector3.ProjectToRef(wp, Matrix.IdentityReadOnly, tm, vp, p);
      frame.add(id, lbl, wp.x, wp.y, wp.z, p.x, p.y, p.z, this.sightDrop.get(id) ?? 0, this.occlusion.occluded.has(id));
    }
    const shown = frame.end();
    // Answers are for the pose this pass is drawing, so this runs AFTER the
    // world positions are collected and BEFORE anything reads `occluded`.
    this.refreshWallOcclusion(cam);

    // ── The focus, and how long each half of it lasts: roomFocus.ts ────────
    // Resolved BEFORE any grouping runs, so a single pass cannot group with a
    // focus it is about to drop. The zoom is the CSS-px rung (cssRung) — the one
    // comparison made BETWEEN frames, which the resolution valve cannot move.
    const focused = this.focus.size > 0;
    const suppressOthers = focused && this.focus.step(this.cssRung(shown));
    // the view left the room(s) asked for (zoomed out of them): whoever shows a chosen room is told (Dashboard's strip)
    if (focused && this.focus.size === 0) for (const cb of this.focusEnded) cb();

    // ── Layout ───────────────────────────────────────────────────────────
    // Grouping is decided in world space against the current zoom alone, so
    // panning/orbiting cannot change it and the same view always renders the
    // same way (see the thresholds' comment). Piles too big to read are
    // summarised into their room's chip; smaller huddles are fanned apart.
    const baseY = this.labelBaseOffsetY();
    // ── Tier 1 → 2: drop the READOUT before summarising the room ──────────
    // The full box includes the value text, whose width is a function of how
    // many characters the reading happens to have: a card showing
    // "26.4°C · 66%" measures ~155px wide while its tappable icon is ~54px.
    // Grouping on that meant two sensors whose ICONS were comfortably apart —
    // obvious empty space between them — summarised their whole rooms because
    // their TEXT boxes touched. Reported as the room badge appearing far too
    // early, with plenty of room left for individual badges.
    //
    // What must never overlap is the TAP TARGET. The readout is secondary and
    // is always one tap away in the device panel, so it is what gets dropped
    // first — the same order every map engine degrades in, where the marker
    // survives and its label is the thing that goes. The badge does not move
    // or shrink; it just stops carrying its number.
    // The pass's own answer for each value, decided here and written to the
    // controls from it — the boxes read the answer, never the controls.
    const valueShown = valuesWithText(shown.map((s) => s.lbl.valueText.text.length), this.valueShown);
    // Before ANY measurement this pass: the icon scale is derived from the rung
    // (see syncIconZoomToRung) and resizing controls after `labelBoxes` has read
    // them would break the file's oldest rule — layout geometry equals render
    // geometry.
    this.syncIconZoomToRung(shown);
    const clearance = this.screenClearance(shown);
    if (clearance) {
      const withText = this.placementItems(shown, this.labelBoxes(shown, valueShown), clearance);
      dropTouchingValues(valueShown, markContacts(withText, clearance.gap, this.placeScratch));
    }
    for (let i = 0; i < shown.length; i++) this.setValueVisible(shown[i].lbl, valueShown[i]);
    // ── Tier 2 → 3: only now, if the ICONS THEMSELVES still collide ───────
    // Re-measured AFTER the readouts above are hidden, so this pass sees the
    // boxes that will actually be drawn rather than the ones that would have
    // been — the 2.152.0 rule that a layout decision may never use different
    // geometry from the renderer. labelBoxes reads the pass's valueShown for its
    // width, so hiding the value IS the icon-only measurement; there is no
    // second, parallel definition of a badge's size to drift out of step.
    const boxes = this.labelBoxes(shown, valueShown);

    // ── The last tiers: the entity group, then the room's chip ────────────
    // Four tiers, in order, and a badge holds its SIZE through all of them —
    // it is never shrunk, because a badge below the ~44px touch target is a
    // control nobody can hit, which is a worse answer than a chip that is at
    // least honestly tappable and says how many devices it covers:
    //
    //   1. badge on its device
    //   2. badge without its readout        (the text is dropped first)
    //   3. the badges that LOST as one badge (entity group)
    //   4. the room's chip
    //
    // ── Tier 3 RANKS rather than merging wholesale (2.232.0) ──────────────
    // Until 2.231.0 a collision took the whole pile: any badges whose
    // footprints touched joined one connected component, and every member of
    // it disappeared behind a single summary. Five colliding devices meant
    // five devices two taps away, and the fifth was no more crowded than the
    // first — the pile had no way to say which of its members mattered.
    //
    // Now the pile is ordered by a STATIC rank (badgePriority: controllable
    // beats read-only, then category, then entity_id) and placed greedily. The
    // winners keep real badges at their own anchors; only the losers merge.
    // That is what every serious label renderer does — Mapbox places in
    // `symbol-sort-key` order and the first symbol into the collision index
    // wins, deck.gl takes a `getCollisionPriority`, Google Maps has
    // OPTIONAL_AND_HIDES_LOWER_PRIORITY — because a map with its important
    // labels showing beats a map of blobs.
    //
    // The rank is static SPECIFICALLY so the same devices win every time. A
    // rank that moved with state or with use would spend the muscle memory
    // this whole subsystem exists to build. See badgePriority for the three
    // dynamic inputs that were considered and rejected.
    //
    // ── The cross-room rule is GONE (2.232.0) ────────────────────────────
    // A pile spanning rooms used to send EVERY room it touched straight to a
    // chip, on the reasoning that a group badge covering two rooms could not
    // be labelled honestly. The reasoning about labelling was right; the
    // remedy was far too broad. One badge in the living room touching one in
    // the kitchen hid both rooms entirely — twenty badges lost to two that
    // overlapped — and in an open-plan villa that fires constantly. It was the
    // single biggest cause of "everything is an aggregate badge".
    //
    // A cross-room pile now resolves like any other: rank decides and the
    // winner keeps its badge.
    //
    // ── …and the loser summarises with the badge it LOST TO (2.250.0) ─────
    // 2.232.0 sent each loser to a group in ITS OWN room, on the reasoning
    // that a group spanning two rooms could not be labelled honestly. That
    // reasoning was still the old one, and it still cost too much — just less
    // visibly. A badge whose only near neighbour is across a boundary has no
    // room-mate to summarise with, so it fell through "a group of one is not a
    // group" and took its whole room to the chip, INCLUDING badges metres away
    // that had conflicted with nothing. Reported with two screenshots one icon
    // step apart: a living room with three badges and acres of empty floor
    // collapsing to a single chip, because one camera on the bedroom wall lost
    // to a bedroom device.
    //
    // Deferrals are bucketed by PILE now, so a group holds the badges that
    // actually competed, whatever rooms they are in. The labelling objection is
    // answered rather than avoided: a multi-room group prints the room chip's
    // own "Living Room +1" form, and its tap opens the same device list, which
    // names every member anyway. What it no longer does is spend the
    // bystanders.
    //
    // ── A BADGE NEVER MOVES (2.206.0) ─────────────────────────────────────
    // There used to be a tier between 2 and 3: a collided pile was opened out
    // onto a RING around its own centre, and only grouped when no ring fitted
    // inside a travel budget. It is gone, and it should not come back.
    //
    // The ring's seats were world points on a circle in the GROUND plane, so
    // orbiting the camera viewed that circle from a different azimuth: the
    // same four badges read as a vertical column from one heading and a 2x2
    // block from another. Nothing had moved in world space — but on screen it
    // is indistinguishable from the badges rearranging themselves, which is
    // the one thing this subsystem exists to prevent. Reported three times
    // across 2.169.0-2.205.0 with screenshots one orbit apart, and each time
    // the answer was to tighten the budget rather than to notice that ANY
    // budget above zero shows some of it.
    //
    // Tightening it to zero is what removes the whole class of report. So: a
    // badge is drawn at its device or not at all, and every collision resolves
    // by ranking and then merging the losers. The intermediate state — some of
    // a pile spread, some not — cannot occur because there is no spreading.
    //
    // Rules that keep the group from becoming a second, competing concept:
    //   * ONE PILE ONLY, so a group always stands among the badges it replaced
    //     rather than at the midpoint of two unrelated clusters.
    //   * A SINGLE-ROOM group that would cover ALL of its room's badges IS the
    //     room, so it renders as the room chip instead. Two renderings of the
    //     same content is how a viewer learns to distrust both. The
    //     single-room qualifier matters: a bucket holding both of a room's
    //     badges plus one of the next room's is not that room, and collapsing
    //     it to that room's chip would mislabel it and lose the third badge.
    //   * A group of ONE is not a group: a lone loser pulls its nearest
    //     accepted PILE-MATE down with it (bounded, so the summary cannot land
    //     where neither device is). Because it deferred by losing to something
    //     accepted in its own pile, a partner always exists and is always in
    //     range. This is what keeps a fan and its own light rendering as the
    //     group of 2 they were before ranking existed.
    //   * A group badge must clear everything a real badge must clear, or
    //     every room it covers falls to the chip.
    //
    // Tier 4 still takes the WHOLE room with it, never a subset: a room that is
    // half chip and half loose badges asks the viewer to work out which devices
    // the chip covers, and a count over part of a room is not actionable.
    //
    // There used to be a middle tier: a collided pile was laid out side by
    // side ("fanned") near its devices, and only summarised when that layout
    // could not be made to fit. It was removed in 2.159.0 after a report with
    // two screenshots one zoom step apart — four badges in a diagonal line
    // became a 2x2 block, in a different order.
    //
    // That was inherent to the idea, not a tuning problem. The fan re-slotted
    // a pile into a sqrt(n) grid ordered by entity_id, so a badge's position
    // was a function of how many neighbours it happened to collide with and
    // where its id sorted — not of where its device is. Stability under camera
    // movement is the one thing this subsystem exists to guarantee (see the
    // file header), and the fan was spending it to avoid a chip.
    //
    // Zooming in shrinks every badge's world-space reach, so any two devices at
    // DISTINCT points separate at some zoom and the group opens on its own.
    // Two devices at the SAME point (a fan and its own light, a socket and its
    // power meter) never separate at any zoom — those show as a group of 2
    // always, which is the honest answer: there is no view in which both could
    // be read, and drawing one on top of the other hides a device without
    // saying so.
    // ── THE PASS (placementPass.run) ──────────────────────────────────────
    // Room names, the focused room's neighbours chipped, the solve, cards from
    // its buckets, the focused room's own pairs, seating, and chips LAST —
    // whose order is the pass's rule now, not this method's. It gets one frame
    // of values and hands back the cards and chips; which badges are drawn is
    // its `drawnBadge`.
    const placeFrame = this.placementFrame(shown);
    const { pending, chips, solved } = this.pass.run(placeFrame, shown, boxes, clearance, suppressOthers);

    for (const s of shown) {
      // ZERO X offset and a FIXED Y lift that centres every badge over its
      // own anchor — the same value for all of them, so nothing here can move
      // one badge relative to another. This is the "a badge never moves"
      // invariant expressed literally rather than as a budget that happens to
      // be small: there is no per-badge displacement to set.
      s.lbl.container.linkOffsetXInPixels = 0;
      s.lbl.container.linkOffsetYInPixels = baseY;
      // in front, not behind a wall while walking, kept by the pass (badgeFrame.drawnThisPass)
      s.lbl.container.isVisible = drawnThisPass(s, this.pass);
    }
    this.renderChips(chips);
    this.updateEntityGroups(shown, pending);
    this.liftFocus(shown, pending, placeFrame.exempt);
    // Either channel, because this method emits BOTH the `place` line and the
    // flush of the `seat` buffer — asking for one of them must not silence the
    // other. Cheap enough to keep on the flag alone were it not for that.
    if (channelEnabled("place") || channelEnabled("seat")) {
      this.logPlacement(shown, clearance, solved, pending);
    }
    // Last, so every visibility flag it reads is this pass's, not the previous
    // frame's.
    // ⚠️ Gated on the CHANNEL, not the debug flag. Every line this emits is a
    // `placeDebug`, and the method re-solves the whole layout from a reversed
    // input to check purity — a second full solve per pass. With `place` muted
    // (2.436.0) that is pure cost for output nobody sees, and `?debug=place`
    // brings both the work and the lines back together.
    if (channelEnabled("place") && clearance) {
      this.assertPlacementInvariants(placeFrame, shown, boxes, clearance, suppressOthers, pending, chips, tm, vp);
    }
  }

  /**
   * Hide the badges of devices standing behind a wall, while walking.
   *
   * In the bird's-eye view the villa is deliberately seen through its own
   * walls — that is what a cut-away plan IS — so this does nothing there and
   * the unfocused overview path stays byte-identical. Standing inside a room,
   * the opposite holds: a badge for a device three rooms away, painted over the
   * wall in front of you, is not a label for anything you can see.
   *
   * ── Why this cannot be a per-frame raycast ────────────────────────────────
   * ── IT CASTS NOTHING WHILE YOU ARE MOVING, AND THAT IS THE DESIGN (2.438.0) ─
   * MEASURED, from an owner capture, after I shipped this costing a ray budget
   * per frame: `occlMs=54.4 … 121.3` for eight rays — 7 to 15 ms EACH, against
   * a frame budget of 16. `occluders=307`, because a baked villa's structure is
   * split into ~150 material primitives per storey and each one's bounding box
   * spans the whole building, so the cheap bounding rejection rejects nothing
   * and every ray does real triangle work across ~1.4M triangles. floorProbe's
   * header had already recorded this exact fact ("~950 ms measured, 27% of
   * visible load" for a few hundred probes) and its whole design — memoise per
   * room, persist to localStorage — exists because of it. I had the number and
   * shipped eight per frame anyway.
   *
   * So the rule is: **a moving camera casts no rays at all.** It keeps the
   * answers from the last time it stood still, which are wrong by at most the
   * distance walked since — and a badge that lags a step behind while the whole
   * view is sliding is invisible, where a 100 ms hitch is not. The sweep runs
   * only once the eye has been still for `OCCLUSION_SETTLE_MS`, which is also
   * exactly when the frames are cheap enough to afford it.
   *
   * The budget is then TIME, not a ray count, because a ray count is a budget
   * in the wrong unit: the same eight rays cost 7 ms in a corridor and 121 ms
   * looking down the length of the villa. At least one ray always runs (so the
   * sweep cannot stall) and the pass stops as soon as it has spent
   * `OCCLUSION_MS_BUDGET`. On this villa that is one ray per pass and a full
   * sweep of 73 badges takes about a second of standing still — unnoticeable,
   * because nothing is moving.
   *
   * While a sweep is incomplete the pass marks the layout dirty and asks for
   * another frame, because `cullLabels` early-returns on an unchanged
   * view-projection matrix — without that, stopping mid-sweep would freeze half
   * the badges on a stale answer until the camera moved again.
   *
   * The occluder set is `blocksCameraBeam` — structure only, the same predicate
   * a camera's detection cone is clipped against, for the same reason: walls,
   * slabs and the shell are what you genuinely cannot see through, while
   * furniture, curtains and door trim are not (and a beam clipped on those
   * collapsed to a stub). Visibility is tested EXPLICITLY because a custom pick
   * predicate REPLACES Babylon's enabled/visible filter rather than adding to
   * it (see floorProbe's header) — so a hidden storey's slab, or a ceiling
   * hidden in overview, cannot occlude anything.
   */
  private refreshWallOcclusion(cam: Camera): void {
    // A TIME budget, halved on a phone — see occlusionSweep.ts. Off the walk, or with nothing shown, the frame
    // forgets every answer (badgeFrame.walls).
    const pass = this.frame.walls(this.occlusion, {
      enabled: WALL_OCCLUSION, walking: this.firstPerson, eye: cam.globalPosition,
      budgetMs: this.pointer === "coarse" ? OCCLUSION_MS_COARSE : OCCLUSION_MS_BUDGET,
      markDirty: () => this.markLayoutDirty(),
    });
    if (pass === "off" || pass === "idle") return;
    // Settling: no rays while moving, but a frame must come to start the sweep
    // the moment the camera stops.
    if (pass !== "settling") this.reportWalkCost(this.frame.shown.length);
    // owed a pass (wallStep marked the layout dirty): a frame must come, or the gate never opens again
    if (owesLayout(pass)) this.requestRender();
  }

  /** The occlusion sweep's adapter: is this segment blocked by a VISIBLE
   *  structure mesh? Tests only `occluders` (resolved once per load, not a
   *  scene walk — 2.437.0), and asks visibility per ray because a hidden
   *  storey's slab, or the ceiling hidden in overview, must not occlude. */
  private castOcclusionRay(
    ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, len: number,
  ): string | null {
    this.occlRay.origin.set(ox, oy, oz);
    this.occlRay.direction.set(dx, dy, dz);
    this.occlRay.length = len;
    for (const m of this.occluders) {
      if (!m.isEnabled() || !m.isVisible) continue;
      if (this.occlRay.intersectsMesh(m, true).hit) return m.name.replace(/_primitive\d+$/, "");
    }
    return null;
  }

  /**
   * What walking actually costs, once every WALK_REPORT_MS, UNTAGGED so it
   * survives the default channel set.
   *
   * This exists because "it feels a bit more laggy now" arrived against a
   * release that added two things to the walk path (a per-frame ray sweep and
   * the storey-above ceiling), and the only honest answer to a *feeling* is a
   * number. `occlMs` is the sweep's own cost, `active` is how many meshes the
   * last frame actually drew — which is where the ceiling would show up — and
   * `fps` is the headline the report was about. If `occlMs` is a rounding error
   * and `fps` is low, the rays are not the cause and `WALL_OCCLUSION` will
   * prove it in one line.
   *
   * Throttled rather than deduped: this is a rate, and a rate printed once per
   * change is a rate nobody can read.
   */
  /** See `walkFloorCost`. Called once by SceneManager after the camera exists. */
  setWalkFloorCost(
    fn: () => { rays: number; ms: number; still: number; flat: boolean; cand: number },
  ): void {
    this.walkFloorCost = fn;
  }

  /**
   * The ceiling's state DURING A WALKING FRAME, which is the one time nobody
   * has measured it (2.455.0).
   *
   * Everything known about the ceiling so far was reported at LOAD, in the
   * overview, where `isVisible` is deliberately false — so `11 enabled` was
   * measured in the one view that is supposed to hide them. Five fixes have
   * been argued from that line. `active` is the field that cannot be argued
   * with: it counts how many of them Babylon actually submitted for the last
   * frame, so `enabled=11 visible=11 active=0` and `active=11` are completely
   * different faults and every previous report collapsed them.
   */
  private ceilingState:
    (() => CeilingState) | null = null;

  setCeilingState(fn: () => CeilingState): void {
    this.ceilingState = fn;
  }

  private reportWalkCost(eligible: number): void {
    // The FLAG, not a channel, and deliberately so: this line is untagged
    // precisely because it measures a tier whose own channel is muted. Do not
    // "converge" it onto channelEnabled — an instrument that goes quiet with
    // the thing it measures is not an instrument.
    if (!debugFlagEnabled()) return;
    const now = performance.now();
    if (now - this.lastWalkReportAt < WALK_REPORT_MS) return;
    // ⚠️ THE WINDOW IS NOT WALK_REPORT_MS AND THIS LINE USED TO IMPLY IT WAS.
    // reportWalkCost is called from the occlusion sweep, which early-returns
    // once the sweep is complete and the eye is still — so the throttle is a
    // FLOOR on the gap, never the gap itself. An owner capture ran 2.0, 2.4,
    // 4.5 and 9.6 s between consecutive lines, and `floorMs=2466` over 9.6 s is
    // 26% of wall-clock where the same figure over 2 s would be impossible.
    // Every "per 2 s window" reading taken off this line before 2.493.0 was
    // therefore arithmetic on an assumed denominator, mine included. Printed so
    // the rate can be computed instead of assumed.
    const winMs = this.lastWalkReportAt === 0 ? 0 : now - this.lastWalkReportAt;
    this.lastWalkReportAt = now;
    const eng = this.scene.getEngine();
    tapDebug(
      `walk: fps=${eng.getFps().toFixed(0)}`
      + ` occl=${this.occlusion.occluded.size}/${eligible} swept=${this.occlusion.swept}/${eligible}`
      // `moving` is the field that says whether the sweep was even ALLOWED to
      // run this pass — without it, `rays=0` reads as "cheap" when it means
      // "not asked", which is the misread this project keeps paying for.
      + ` moving=${this.occlusion.isMoving() ? "y" : "n"}`
      + ` rays=${this.occlusion.lastRays}/pass occlMs=${this.occlusion.lastMs.toFixed(2)}`
      + ` occluders=${this.occluders.length} active=${this.scene.getActiveMeshes().length}`
      + ` win=${(winMs / 1000).toFixed(1)}s`
      // ⚠️ The field that turns `occl=N/M` from a count into a diagnosis. Top
      // blockers by share, each with up to two of the entities it hid, so
      // "the ceiling is eating badges" and "you are simply indoors and most of
      // the villa is behind walls" — which produce the SAME count — are one
      // glance apart. Empty string when nothing is occluded, so it costs a
      // stationary overview capture nothing.
      + (() => {
        if (!this.occlusion.blockedBy.size) return "";
        const counts = new Map<string, number>();
        const eg = new Map<string, string[]>();
        for (const [id, mesh] of this.occlusion.blockedBy) {
          counts.set(mesh, (counts.get(mesh) ?? 0) + 1);
          const list = eg.get(mesh) ?? [];
          if (list.length < 2) { list.push(id); eg.set(mesh, list); }
        }
        return " occludedBy=" + [...counts]
          .sort((a, b) => b[1] - a[1]).slice(0, 4)
          .map(([m, c]) => `${m}x${c}(${(eg.get(m) ?? []).join(",")})`).join(" ");
      })()
      // The OTHER raycast that runs while the camera moves — CameraController's
      // floor follower, which mine is not a substitute for and which no capture
      // has ever measured. Reported as a RATE (what it spent since the last
      // line, i.e. per WALK_REPORT_MS) because that is the shape of the
      // question: how much of a second is it eating? Zeroed on read, so two
      // lines cannot double-count the same milliseconds.
      + (() => {
        const c = this.walkFloorCost?.();
        if (!c) return " floor=-";
        // `floorStill` is this line's `moving=`: probe slots the stationary gate
        // declined. Without it `floorRays=0` reads as "cheap" when what it means
        // is "the eye did not move", and those are different findings.
        // `floorFlat` is why the other two moved. Without it a drop in
        // floorRays reads as "the probe got cheaper" when what happened is
        // "the gate widened because the ground was level" — and on a stair or
        // a terrace edge it must read n, or the widening is hiding a fault.
        const line = ` floorRays=${c.rays} floorStill=${c.still}`
          + ` floorFlat=${c.flat ? "y" : "n"} floorMs=${c.ms.toFixed(2)}`
          + (c.rays > 0 ? `/${(c.ms / c.rays).toFixed(1)}ms-per-ray` : "")
          + ` floorCand=${c.cand}`;
        c.rays = 0;
        c.ms = 0;
        c.still = 0;
        return line;
      })()
      + (() => {
        const s = this.ceilingState?.();
        // `above=` is the field that decides between "rendering is broken" and
        // "there is no ceiling over this spot" — see SceneManager.setCeilingState.
        return s
          ? ` ceil=${s.enabled}e/${s.visible}v/${s.active}a`
            + ` above=${s.above !== null ? `ceiling@${s.above.toFixed(2)}m` : "none"}`
            + ` near=${s.near === null ? "-" : `${s.near.toFixed(1)}m`}`
            + ` at=${s.at.x.toFixed(1)},${s.at.y.toFixed(1)},${s.at.z.toFixed(1)}`
          : "";
      })(),
    );
  }

  /** The walk started or ended (SceneManager, on every view switch AND after a model load, which
   *  can land in either view): the occlusion answers are reset and the layout redone. The fact
   *  itself is the walker's (walkerView.ts); `on` is checked against it. */
  setFirstPerson(on: boolean): void {
    if (on === this.appliedWalk) return;
    this.appliedWalk = on;
    this.occlusion.reset(!on);
    this.markLayoutDirty();
  }

  /**
   * Show or hide a badge's value — and, with it, the gap that separates the
   * value from the icon.
   *
   * ONE owner, because there are six places that decide a value's visibility
   * (the readout drop in cullLabels, the contact drop, updateLabel's empty
   * check, the room-zoom measurement's save and restore, and construction) and
   * a seventh will exist eventually. A gap left visible beside a hidden value is
   * dead width on every valueless card; a gap hidden beside a visible one puts
   * the number back against the icon. Neither is discoverable from the site that
   * forgot it, which is the whole reason this is a method and not two lines.
   */
  private setValueVisible(lbl: LabelControls, on: boolean): void {
    setValueParts(lbl, on);      // badgeControls — the oracle toggles a value the same way
  }

  /**
   * What a badge's value is ACTUALLY DRAWN AT — read off Babylon after the frame
   * is laid out, on the `badge` channel.
   *
   * ⚠️ THIS EXISTS BECAUSE I GOT THE SAME REPORT WRONG FOUR TIMES. "The value
   * sits too far right" was answered with a padding change, an equalised-margin
   * change, a spacer control and an alignment change, each derived from my model
   * of the layout, and the owner's screenshots kept disagreeing with the
   * arithmetic. A model that loses four times to a screenshot is not the thing to
   * reason from. `_currentMeasure` is Babylon's own PRE-transform measure, in CSS
   * pixels (see the chip's `estErr`, which lied for a release by dividing it by
   * the render scale twice), so these numbers are directly comparable with the
   * metrics that produced them — and the FIRST thing they settle is which style
   * is on screen, which I had been assuming rather than checking.
   *
   * Deduped on its own text, so a static view prints one line. Delete this once
   * it has answered: it is a diagnostic, not a permanent boundary.
   */
  private logBadgeGeometry(): void {
    if (!channelEnabled("badge")) return;
    // ⚠️ RELATIVE to the badge, and vertical included. The first cut printed
    // ABSOLUTE left positions and deduped on the whole string, so it re-fired on
    // every frame the camera moved — the owner's capture came back as eighty
    // identical-but-for-L lines. What is being investigated is the layout INSIDE
    // the badge, which does not move with the camera at all.
    const meas = (c: unknown) => (c as {
      _currentMeasure?: { left: number; top: number; width: number; height: number };
    } | undefined)?._currentMeasure;

    // ⚠️ Relative to THIS badge, not to some other label's — the first cut read
    // the origin off `labels.values().next()`, so every value still moved with
    // the camera, the dedupe never matched, and the owner's capture came back as
    // two hundred lines. The layout under investigation is INSIDE one badge and
    // does not move at all; with the right origin this prints once and stops.
    let origin: { left: number; top: number } | undefined;
    const box = (c: unknown): string => {
      const m = meas(c);
      if (!m || !origin) return "?";
      return `x${(m.left - origin.left).toFixed(1)}+${m.width.toFixed(1)}`
        + `/y${(m.top - origin.top).toFixed(1)}+${m.height.toFixed(1)}`;
    };
    for (const [id, lbl] of this.labels) {
      if (!lbl.container.isVisible || !lbl.valueWrap.isVisible) continue;
      if (!lbl.valueText.text) continue;
      const m = this.metrics;
      const card = this.isCardStyle();
      const glyphPx = this.glyphPxFor(card);
      const badgeM = meas(lbl.badge);
      origin = badgeM;
      const glyphM = meas(lbl.glyph);
      const textM = meas(lbl.valueText);
      const ink = card ? glyphPx * BADGE_INSET_CARD : 0;
      // ⚠️ REFUSE TO PRINT A ROW THAT IS NOT LAID OUT YET, because this
      // instrument's whole job is to be believed over a model of the layout.
      // A 2026-08-19 capture printed `badge x0.0+18.0 … gap x-54.0+1.0 …
      // gap=-68.40 visR=55.00` for one badge while every other badge on the
      // same glass read `gap=2.60 visR=3.00`. 18 px is this badge WITHOUT its
      // value, and the value's controls sat 54 px to its LEFT — the signature
      // `adaptWidthToChildren` leaves for one frame (it parks the parent's
      // width until the layout pass, the same mechanism that drew a room chip
      // 1439 px off in 2.404.0). The arithmetic was faithful; its inputs came
      // from two different layout states.
      //
      // That mattered more than a stray line: the value here is a constant
      // ("100%"), so the dedupe below would have kept that ONE wrong reading
      // as the badge's only entry for the rest of the session. Four rounds of
      // this bug were already lost to reasoning from numbers that disagreed
      // with the screen.
      //
      // Bounded on BOTH sides deliberately — a right-edge test alone passes
      // this case, since the offending children are to the LEFT.
      const inside = badgeM && glyphM && textM
        && Math.min(glyphM.left, textM.left) >= badgeM.left - 0.5
        && Math.max(glyphM.left + glyphM.width, textM.left + textM.width)
          <= badgeM.left + badgeM.width + 0.5;
      if (!inside) {
        // Counted, never silently skipped: the next frame re-measures, so if
        // this were only the first-frame transient it costs one tick and the
        // real line follows. A count that keeps CLIMBING says the opposite —
        // the row never settles — which is the finding, not the noise.
        this.badgeGeomUnsettled += 1;
        return;
      }
      // The three numbers the fix is ABOUT, spelled out so nobody has to
      // subtract four boxes by hand again: the visible margins either side and
      // the visible gap between the chip's ink and the number.
      const visible = badgeM && glyphM && textM
        ? `visL=${(glyphM.left + ink - badgeM.left).toFixed(2)}`
          + ` gap=${(textM.left - (glyphM.left + glyphM.width - ink)).toFixed(2)}`
          + ` visR=${(badgeM.left + badgeM.width - (textM.left + textM.width)).toFixed(2)}`
        : "visL=? gap=? visR=?";
      const line =
        `badge "${id}" val="${lbl.valueText.text}"`
        + ` style=${card ? "CARD" : "classic"} scale=${this.effectiveScale().toFixed(2)}`
        + ` font=${card ? m.cardValueFontPx : m.pillValueFontPx}`
        + ` glyphPx=${glyphPx} iconPad=${card ? ((m.cardHeightPx - glyphPx) / 2).toFixed(2) : 0}`
        + ` ink=${card ? (glyphPx * BADGE_INSET_CARD).toFixed(2) : 0}`
        + ` | badge ${box(lbl.badge)} glyph ${box(lbl.glyph)}`
        + ` gap ${lbl.valueSpacer ? box(lbl.valueSpacer) : "-"}`
        + ` wrap ${box(lbl.valueWrap)} text ${box(lbl.valueText)}`
        + ` | ${visible}`
        + (this.badgeGeomUnsettled
          ? ` (skipped ${this.badgeGeomUnsettled} unsettled frame(s))` : "");
      if (line !== this.lastBadgeGeom) {
        this.lastBadgeGeom = line;
        tapDebug(line, "badge");
      }
      // Reset only once a good line has been PRINTED OR deduped — either way
      // this badge has now been measured settled, which is what the count is
      // there to distinguish.
      this.badgeGeomUnsettled = 0;
      return;
    }
  }

  /** The rooms never grouped this frame (PlacementFrame.exempt): the focused ones, and while walking the room the
   *  walker stands in (owner, 2026-10-08: inside Bedroom 2, its badges were the "Bedroom 2 (3)" chip). The room is
   *  the WALKER's (walkerView.ts: the one the room banner shows, by the feet — not a second answer by the eye,
   *  architecture review 10), turned into the badges' own room keys through the badges standing in that plan room:
   *  no badge name has to match (a badge's room may be HA's Area name, the plan's is SweetHome's). */
  private walkExempt(shown: readonly ShownLabel[]): ReadonlySet<string> {
    return walkExemptRooms(this.focus.rooms, this.walker, shown,
      (id) => (this.planRoomOf(id) as { name?: string } | null)?.name ?? null, (id) => roomKey(this.roomOf(id)));
  }

  /** Where a device stands in the model: its anchor (buildLabelAnchors), which every drawn device has — badge or not. */
  private roomAnchor(id: string): TransformNode | undefined {
    return this.labelAnchors.get(id) ?? this.labels.get(id)?.anchor;
  }

  /** A device's PLAN room (Storeys.deviceRoomAt at its anchor), kept: anchors do not move between loads. */
  private planRoomOf(id: string): unknown {
    if (this.planRoomCache.has(id)) return this.planRoomCache.get(id);
    const a = this.roomAnchor(id);
    const p = a?.getAbsolutePosition();
    const r = p ? this.plan.deviceRoomAt(p.x, p.y, p.z) : null;
    this.planRoomCache.set(id, r);
    return r;
  }

  /** A badge's room, normalised — the single definition every grouping,
   *  chip and hit-test path reads, so none of them can disagree. */
  private roomOf(entityId: string): string {
    return roomOfEntity(this.resolvedRooms, entityId);
  }

  /**
   * Pixel lift that hangs a badge container above its anchor point.
   *
   * SCALED, because `linkOffsetYInPixels` is in the GUI layer's own space
   * while the container is scaled about its centre: at scale s a container of
   * height H spans [anchor − H/2 − Hs/2, anchor − H/2 + Hs/2], so only
   * −H·s/2 puts its bottom edge exactly on the anchor. An unscaled lift left
   * the badge straddling its device at s>1 and floating at s<1 — a latent
   * drift at extreme entityIconScale settings that became universal once
   * cssToGui() made s≈2 on every retina display. The chip and group paths
   * were always right about this (`-(CLUSTER_HEIGHT_PX / 2) * scale`); the
   * badge path was the one that disagreed.
   */
  private labelBaseOffsetY(): number {
    const card = this.isCardStyle();
    const h = card ? this.metrics.cardHeightPx : this.metrics.labelHeightPx;
    return -(h / 2) * this.effectiveScale();
  }

  /**
   * Group badges into spatial piles — THE grouping decision, and the reason
   * this app finally behaves consistently under camera movement.
   *
   * Runs on world-space 3D distance (X/Y/Z) against a radius derived from
   * the current zoom alone, so camera rotation, tilt and panning cannot
   * influence the outcome at all, and returning to a view always reproduces
   * exactly what that view showed before. See the thresholds' comment above
   * for the full reasoning and the map-engine precedent. It was GROUND
   * distance (X/Z) until 2.114.0 — see the height note at the test itself for
   * why mounting height had to count, and why including it does NOT weaken
   * the camera-independence this whole design exists to guarantee.
   *
   * Every eligible badge takes part, including ones currently off-screen or
   * behind the camera: a room's presentation must not depend on how much of
   * it happens to be framed right now. Piles cross room boundaries on
   * purpose — a crowded room's badges genuinely do sit on top of a quiet
   * neighbour's, and the caller resolves every room represented in an
   * over-sized pile.
   *
   * Returns each pile as a list of indices into `shown`.
   */
  /**
   * The camera's view direction, decomposed and snapped — the basis every
   * placement distance this pass is measured through.
   *
   * Read from the forward VECTOR rather than from any one camera's own angle
   * property, so it is one rule for the orbit camera and the walk camera. Which
   * of the two is active decides only the METRIC (see VIEW_METRIC and
   * projectToView): orthographic is an approximation about the view axis, and
   * the orbit camera looks AT the villa while the walk camera stands IN it.
   */
  private currentViewBasis(
    /** Measure through a direction the camera has NOT reached yet. Only the
     *  zoom-to-room solver passes this, and it must: that solver answers "will
     *  these badges be legible after the camera arrives", so its basis has to
     *  be the DESTINATION's. Feeding it the live direction while the shot
     *  changes the tilt is precisely the "predicted a clean shot under
     *  different geometry from the one that draws it" bug this file's
     *  docstrings keep warning about. */
    dir?: { x: number; y: number; z: number },
  ): ViewBasis {
    const cam = this.scene.activeCamera;
    if (!cam) return viewBasis(0, 0, 1, VIEW_BASIS_STEPS, VIEW_METRIC);
    if (!dir) cam.getDirectionToRef(CAMERA_LOCAL_FORWARD, this.camForward);
    const f = dir ?? this.camForward;
    const len = Math.hypot(f.x, f.y, f.z);
    if (!(len > 0)) return viewBasis(0, 0, 1, VIEW_BASIS_STEPS, VIEW_METRIC);
    // Duck-typed for the same reason cssRung is: only
    // ArcRotateCamera has a `radius`, and this file imports neither concrete
    // camera class. The walk camera keeps the pre-2.287.0 metric because the
    // plane one discards its depth axis entirely — projectToView has the
    // worked case.
    const orbit = this.orbitCamera();
    const mode: ProjectionMode = VIEW_METRIC === "plane" && orbit ? "plane" : "world3d";
    return viewBasis(f.x / len, f.y / len, f.z / len, VIEW_BASIS_STEPS, mode);
  }

  /**
   * The pass's clearance numbers, or null if the projection is not usable this
   * frame.
   *
   * Everything the solver consumes is in GUI PIXELS, which is what "drawn on
   * top of each other" actually means. It used to convert them DOWN into world
   * units and measure there; the projection does that job now and does it
   * correctly on all three axes, so the conversion is gone and `reach` and
   * `gap` are simply the numbers badgeMetrics states.
   * `pxPerWorld` is still returned — the PROJECTION needs it even though none
   * of the clearances do.
   */
  private screenClearance(
    shown: ShownLabel[],
  ): { pxPerWorld: number; gap: number; allow: number; basis: ViewBasis;
       refDepth: number; eye?: { x: number; y: number; z: number } } | null {
    const rung = this.cssRung(shown);
    // Render px for the projection, from the CSS-px rung (badgeScale.rungPx).
    const pxPerWorld = rung * this.cssToGui();
    if (!(pxPerWorld > 0)) return null;
    const scale = this.effectiveScale();
    return {
      pxPerWorld,
      gap: this.metrics.minGapPx * scale,
      allow: 1 - GROUP_OVERLAP_ALLOW_WIDTHS,
      basis: this.currentViewBasis(),
      refDepth: this.rungReferenceDepth(rung),
      // Walk mode measures from the walker's eye (atReferenceDepth); the
      // orbit camera keeps the plane's own depth correction.
      eye: this.orbitCamera() ? undefined : this.walkEye(),
    };
  }

  /** Whether the active camera is the orbit (bird's-eye) one — duck-typed, as
   *  cssRung and currentViewBasis are. */
  private orbitCamera(): boolean {
    return typeof (this.scene.activeCamera as unknown as { radius?: number } | null)?.radius === "number";
  }

  /**
   * This layout's PlacementFrame: every value the placement pass reads, taken
   * once, before it runs — the pass never reaches back into this layer. The
   * chips' members carry each badge's room, anchor and kind (the ring), which
   * only this layer knows.
   */
  private placementFrame(shown: readonly ShownLabel[]): PlacementFrame {
    const scale = this.effectiveScale();
    const eng = this.scene.getEngine();
    const cam = this.scene.activeCamera;
    const members = shown.map((sh) => {
      const st = this.lastState.get(sh.id);
      const p = sh.lbl.anchor.getAbsolutePosition();
      return { id: sh.id, room: roomKey(this.roomOf(sh.id)), pos: { x: p.x, y: p.y, z: p.z },
               look: st ? deviceLook(sh.id, this.lookSource) : undefined };
    });
    return {
      ...this.cardShape(),
      rooms: this.resolvedRooms,
      focus: this.focus,
      exempt: this.walkExempt(shown),
      scale,
      cardBudget: this.cardBudget(),
      cellCap: this.cardCellCap(),
      chips: {
        members,
        open: this.openChipKey,
        view: cam
          ? screenViewOf(this.scene.getTransformMatrix(), cam.viewport.toGlobal(eng.getRenderWidth(), eng.getRenderHeight()))
          : null,
        text: this.chipTextMetrics(),
        // How wide a chip may be DRAWN, in chipWidthPx's units: the viewport's
        // share divided back through the scale the renderer multiplies by —
        // the device-pixel ratio cancels (see CHIP_MAX_VIEWPORT_FRACTION).
        budget: viewportBudget(eng.getRenderWidth(), scale, CHIP_MAX_VIEWPORT_FRACTION),
        // The HUD over the map, CSS px → render px (the conversion every badge
        // dimension passes through): a chip is drawn clear of it.
        cover: this.mapCover.map((r) => {
          const k = this.cssToGui();
          return { left: r.left * k, top: r.top * k, right: r.right * k, bottom: r.bottom * k };
        }),
      },
    };
  }

  private walkEye(): { x: number; y: number; z: number } | undefined {
    const cam = this.scene.activeCamera;
    return cam ? { x: cam.globalPosition.x, y: cam.globalPosition.y, z: cam.globalPosition.z } : undefined;
  }

  /**
   * Convert this pass's badges into solver input, into a grow-only pool.
   *
   * `reach` is the badge's own drawn half-width, straight from labelBoxes — no
   * conversion, because the anchors arrive on the glass too. That is the whole
   * simplification the projection buys: the quantity the subsystem turns on is
   * now the same number the renderer draws with, and labelBoxes is also where
   * the renderer's geometry comes from, so a layout decision cannot be made
   * about a badge of a different size from the one on screen.
   *
   * The PROJECTION happens here, once per badge, and every distance the solver
   * goes on to compute inherits it — see placementPass's groundOf. The result is also
   * written back onto the ShownLabel, because placeEntityGroups needs the same
   * plane coordinates and projecting twice is how two spaces drift apart.
   *
   * ── AND THE BOX IS CENTRED WHERE IT IS DRAWN, NOT ON THE ANCHOR ───────
   * `boxes[i].cy` is added in. A badge HANGS above its anchor, and by how
   * much depends on the badge: the classic style sits 56 CSS px up without a
   * value readout and 45.5 with one, so two neighbours in different states are
   * drawn 10.5 CSS px apart vertically — more than 20 render px on a retina
   * tablet — while a test that compared their ANCHORS called them level.
   *
   * The file's oldest rule is that a layout decision may never use different
   * geometry from the renderer. That was only ever enforced for a badge's SIZE.
   * Its POSITION was exempt by omission, which is the same bug in a second
   * place, and 2.287.0's screen-space counters are what made it visible.
   */
  private placementItems(
    shown: ShownLabel[],
    boxes: { halfW: number; halfH: number; cy: number }[],
    clearance: GlassClearance,
  ): PlacementItem[] {
    return passItems(shown, boxes, clearance, this.resolvedRooms, this.focus.rooms, this.placeItems, this.glass);
  }

  /**
   * `?debug`-only: one line describing what this pass DECIDED, emitted only
   * when the decision changes.
   *
   * Written because the question "why did that room collapse into a chip"
   * could not be answered from any log this app produced. The only signal was
   * `pickBadgeAt`'s `visible=3/90`, which is the END of the pipeline and
   * conflates four independent gates — the category/floor/enabled cull, the
   * behind-the-camera gate, the solver, and the chips — so a report of
   * "everything grouped and there is obviously room" could not be told from
   * "everything is on the other floor". Each gate is now its own number.
   *
   * `rung` is the quantised pixels-per-world-unit the solve actually ran on,
   * and it is the important one: placement is allowed to change when the rung
   * changes and forbidden from changing when it does not. Two lines with the
   * same rung and different verdicts are a purity violation — the exact class
   * of bug six rewrites of this subsystem died of — and no log before this one
   * could show it.
   *
   * Emitted on CHANGE only, so panning at a fixed zoom prints nothing at all.
   * That silence is itself the assertion.
   */
  private logPlacement(
    shown: ShownLabel[],
    clearance: {
      pxPerWorld: number; gap: number; basis: ViewBasis;
    } | null,
    stats: PlacementStats | null,
    placed: PendingEntityGroup[],
  ): void {
    if (!clearance || !stats) { this.lastPlaceLog = ""; return; }
    let behind = 0, drawn = 0;
    for (const s of shown) {
      if (!s.inFront) behind++;
      if (s.lbl.container.isVisible) drawn++;
    }
    const chips: string[] = [];
    for (const [k, on] of this.pass.roomClustered) if (on) chips.push(k);
    chips.sort();
    // Sorted so two frames with identical content produce identical text —
    // otherwise Map iteration order would make this log its own noise source.
    const groups = placed
      .map((g) => `${g.room}:${g.members.length}`)
      .sort()
      .join(", ");
    // How many summaries drew a CARD of each size, against how many drew a
    // count. "every group of 2-4 shows its devices" is a claim, and this is the
    // number that makes it checkable: `cards=` must account for every `:2`,
    // `:3` and `:4` in the list beside it, and `count=` for nothing below five.
    const bySize = new Map<number, number>();
    let counts = 0;
    let split = 0;
    for (const g of placed) {
      const cells = drawnCells(g, g.members.length);
      if (cells >= 2) {
        bySize.set(cells, (bySize.get(cells) ?? 0) + 1);
        if (this.cardOf(cells).cards.length > 1) split++;
      } else counts++;
    }
    const cardSizes = [...bySize.entries()].sort(([a], [b]) => a - b)
      .map(([n, c]) => `${n}x${c}`).join(",") || "-";
    const line =
      // The build, on the line itself — a `place` line is almost always pasted
      // as an EXCERPT, so the panel's one-time banner does not travel with it.
      // v2.417.0's claim was falsifiable from two of these lines; deciding
      // whether it had failed or simply not shipped was not.
      `place v${typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "?"}`
      + ` rung=${clearance.pxPerWorld.toFixed(3)} icon=${this.iconUserScale.toFixed(2)}x`
      // ⚠️ `css` is what makes `rung` READABLE, and without it a capture can
      // fake a purity violation. The rung is RENDER pixels (deliberately — it
      // cancels against the badge boxes within a frame), so the resolution
      // valve moves it: on a dpr-3 phone the same pose measures 1.5x more
      // while idle than while being dragged, and a v2.420.1 capture duly
      // showed `rung=45.255 zoom=0.84` beside `rung=45.255 zoom=0.71`. Those
      // are two DIFFERENT camera radii wearing one label, not one rung with
      // two layouts. "Same rung => same layout" is only checkable between
      // lines that agree on this field.
      + ` css=${this.cssToGui().toFixed(2)}`
      + ` zoom=${this.iconZoomScale.toFixed(2)} gapPx=${clearance.gap.toFixed(1)}`
      + ` sinTilt=${clearance.basis.sinPhi.toFixed(3)} az=${clearance.basis.ax.toFixed(3)}`
      + ` metric=${clearance.basis.mode}`
      + ` | badges=${this.labels.size} eligible=${shown.length} behind=${behind} drawn=${drawn}`
      // BUCKETED, NOT DROPPED, and `off` is not the same word as `0`. Wall
      // occlusion exists only under the walking camera, so in overview this
      // field must say "not applicable" rather than print a zero that reads as
      // "measured, nothing hidden" — the exact misread that made four counters
      // in this subsystem lie about the case they existed to measure.
      // `swept/eligible` is how much of the round-robin has answered at the
      // current eye position: anything below `eligible` means some badges are
      // still carrying the previous pose's answer.
      + (this.firstPerson
        ? ` occl=${this.occlusion.occluded.size} swept=${this.occlusion.swept}/${shown.length}`
        + ` rays=${this.occlusion.lastRays}`
        : " occl=off")
      + ` | piles=${stats.piles} exempt=${stats.exempt} accepted=${stats.accepted}`
      + ` deferred=${stats.deferred} pulledBack=${stats.pulledBack}`
      + ` | groups=${placed.length}/${stats.buckets} cross=${stats.crossRoom}`
      + ` cards=${cardSizes} counts=${counts}${split ? `/${split}split` : ""}`
      + (this.pass.absorbed ? ` absorbed=${this.pass.absorbed}` : "")
      + (this.pass.focusPairs ? ` focusGroups=${this.pass.focusPairs}` : "")
      // WHY the chips exist, not just how many. A "the whole villa chipped at
      // one zoom" report is unanswerable from a count: several different rules
      // produce a chip and they fail in opposite directions under zoom.
      //
      // ⚠️ This used to name only the solver's two reasons plus focus, while
      // TEN sites could chip a room — so a capture read `undrawable=0
      // degenerate=0 focus=0` next to `chips=8` and sent the reader to the
      // solver, which had chipped nothing. Every reason is now listed, from
      // the one writer (chipRoom), and `solver=` is split by the stats it
      // already carried. The totals reconcile with `chips=` before merging.
      // Always printed, including the zeroes — a diagnostic that omits its own
      // null result reads as a missing measurement.
      + ` | chipWhy: solver=${stats.chipUndrawable}u/${stats.chipDegenerate}d`
      + [...this.pass.chipWhyCount.entries()]
        .filter(([k]) => k !== "solver")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => ` ${k}=${v}`).join("")
      + ` total=${[...this.pass.chipWhyCount.values()].reduce((a, b) => a + b, 0)}`
      // OUTSIDE total, on purpose: a chip that was refused is not a chip.
      + (this.pass.chipRefusedNoRoom ? ` noroomRefused=${this.pass.chipRefusedNoRoom}` : "")
      + ` [${groups}] chips=${chips.length} [${chips.join(", ")}]`;
    // ⚠️ Dedupe on the OUTCOME, not the whole line. rung/sinTilt/az change on
    // every frame of a drag, so the old whole-line compare emitted a `place`
    // per pointer move — a capture of one orbit was 30 near-identical lines and
    // the one that mattered scrolled away. These fields are what a placement
    // report is actually about; when none of them moved, the layout did not.
    // The chip REASONS are part of the outcome, not just their total: the same
    // eight rooms chipping for a different rule is a different answer, and
    // deduping it away would hide exactly the transition a zoom report is about.
    const outcome = `${drawn}|${stats.accepted}|${placed.length}/${stats.buckets}`
      + `|${chips.length}|${stats.chipUndrawable}|${stats.chipDegenerate}`
      + `|${[...this.pass.chipWhyCount.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}:${v}`).join(",")}`;
    if (outcome === this.lastPlaceLog) return;
    this.lastPlaceLog = outcome;
    tapDebug(line, "place");
    // Flushed HERE and nowhere else, so the `seat` detail rides the `place`
    // line's outcome dedupe: it prints once per genuine layout CHANGE instead
    // of once per frame. A field capture of the unbuffered version was dozens
    // of identical lines per frame with the informative ones scrolled away —
    // an instrument nobody can read is not an instrument.
    for (const l of this.pass.seatLog) tapDebug(l, "seat");
  }

  /**
   * `?debug`-only: re-derive what the pass just decided and complain if it
   * broke one of the rules the whole subsystem rests on.
   *
   * Runs on the real kiosk, where this subsystem's failures have always been
   * reported and never reproduced in dev — the same reasoning tapDebug itself
   * is built on. Costs nothing when the flag is off.
   *
   * The last check is the important one. Placement must be a pure function of
   * world positions, quantised zoom and static rank, and the one place camera
   * or frame state has historically leaked in is ITERATION ORDER — so it
   * re-solves a reversed copy and demands the identical accepted set. Six
   * rewrites of this subsystem died of exactly that class of bug.
   */
  private assertPlacementInvariants(
    frame: PlacementFrame,
    shown: ShownLabel[],
    boxes: { halfW: number; halfH: number; cy: number }[],
    clearance: PassClearance,
    suppressOthers: boolean,
    /** The summaries that SURVIVED placement — not the ones the solver asked
     *  for. A dropped one still leaves its members marked as covered. */
    groups: readonly PendingEntityGroup[],
    /** The chips that SURVIVED the same pass, so the tier of last resort is
     *  checked against the tiers it outranks — see CHIP_COLLISION. */
    chips: readonly RoomChip[],
    /** The renderer's OWN view-projection matrix and viewport, passed in
     *  rather than re-derived or stashed on `this`. This method is the one
     *  place in the file allowed to know what actually got painted, and
     *  hiding that in instance state is how it would stop being obvious. */
    tm: Matrix,
    vp: Viewport,
  ): void {
    // The RULES are placementCheck.ts's and the projection placementReport.passSnapshot's; this only says what was
    // painted. `container.isVisible` rather than a reconstruction of the same decision: the renderer's own answer to
    // "is this drawn", read after the visibility loop has run.
    const snapshot = passSnapshot({
      shown, boxes, groups, chips, pass: this.pass, frame,
      drawn: (i) => shown[i].lbl.container.isVisible, offsetX: (i) => shown[i].lbl.container.linkOffsetXInPixels, tm, vp,
      chipDrawnWidth: (key) => (this.clusters.get(key)?.container as unknown as
        { _currentMeasure?: { width: number } } | undefined)?._currentMeasure?.width,
      overlapAllow: GROUP_OVERLAP_ALLOW_WIDTHS,
      solve: {
        items: this.placementItems(shown, boxes, clearance), gap: clearance.gap,
        mode: BADGE_PLACEMENT, drawableMax: this.drawableMax(),
      },
    });
    const found = this.placementCheck.check(snapshot);
    for (const line of found.lines) placeDebug(line);
    // The report an agent reads (rules/RULES.md#measure-on-the-real-model-offline): the debug box copies the
    // last one, and a failing pass sends it to the telemetry ring, throttled (placementTelemetry).
    const report = placementReport({
      app: typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : undefined,
      frame, shown, boxes, clearance, suppressOthers, snapshot, found, tm,
      chipKeys: chips.map((c) => c.key),
    });
    this.lastPlacementReport = report;
    this.placementTelemetry.offer(report, performance.now());
  }



  /**
   * Screen pixels per world unit at the camera's working distance, snapped to
   * discrete zoom steps (GROUP_ZOOM_STEPS_PER_DOUBLING).
   *
   * Deliberately reads the ORBIT RADIUS on the bird's-eye camera rather than
   * any per-badge distance: orbiting and panning both leave the radius
   * untouched, which is precisely the invariance grouping needs.
   *
   * The first-person camera has no orbit radius, so it uses the MEDIAN
   * distance to the badges themselves. That is measured from real scene data
   * rather than assumed, is likewise unchanged by looking around on the spot
   * (turning doesn't move you, so no distance changes), and shifts smoothly
   * as you actually walk — which is the correct behaviour there: walking up
   * to a group of devices SHOULD separate them, the same way zooming does.
   * Median rather than mean so one far-off badge can't skew the whole scale.
   */

  /**
   * The depth at which a rung's single scene-wide scale is EXACT.
   *
   * ⚠️ THIS IS ALGEBRA ON THE RUNG, NOT A CAMERA QUERY, AND THAT DISTINCTION IS
   * THE WHOLE POINT. `pxPerWorldAt` is `vpH / (2 · dist · tan(fov/2))`, so the
   * distance it was taken at is recoverable from the scale itself. Inverting
   * the SNAPPED value rather than reusing the raw camera distance is what keeps
   * one rung meaning one thing: the depth and the scale then agree exactly, and
   * both move only when the lattice steps.
   *
   * ⚠️ THE FILE SAID THIS COULD NOT BE KNOWN. The residual note above reads
   * "nothing inside a position-invariant metric can know that ratio — knowing
   * it is precisely what 'invariant to where the camera stands' forbids." That
   * is too strong, and it cost the villa a documented class of overlapping
   * badges. What invariance forbids is reading the LIVE camera every frame;
   * this reads a number the rung already fixed. Measured: a pair the solver
   * judged exactly touching overlaps by 9% of a badge width 8 m beyond this
   * depth, 14% at 12 m and 22% at 20 m — which is the far side of a villa, and
   * is exactly where the overlapping badges were reported.
   */

  /** This pass's reference depth, from the same CSS viewport and field of view
   *  the rung (`cssRung`) was measured with. 0 when either is unavailable, which
   *  reads as "no correction" everywhere downstream. */
  private rungReferenceDepth(cssRung: number): number {
    const cam = this.scene.activeCamera;
    if (!cam) return 0;
    return referenceDepthAt(this.cssViewportHeight(), Math.tan(cameraFrame(this.scene, cam).vHalf), cssRung);
  }

  /**
   * ── THE ICON SCALE IS A FUNCTION OF THE RUNG. NOT OF THE RADIUS. ─────────
   * Two quantities scale badge layout with zoom: the RUNG scales the positions
   * the solver measures, and this scales the boxes it measures them against.
   * The layout is the ratio, so "same rung ⇒ same layout" holds only if the
   * second is determined by the first.
   *
   * 2.414.0 put both on the same 12-per-doubling lattice and that was not
   * enough. Both are proportional to 1/radius but with different constants, so
   * the ceil boundaries sat at different radii: inside ONE rung bucket the icon
   * scale still stepped, and a phone capture showed every rung paired with two
   * adjacent scales — `rung=71.838 zoom=0.84 → chips=3` beside
   * `rung=71.838 zoom=0.89 → chips=8`. Zooming smoothly through a rung made the
   * villa flicker between three chips and eight.
   *
   * So the ratio is taken against the rung itself. `atFit` is the same
   * expression at the fit radius, so `rung / atFit` is exactly `fitRadius / r`
   * before quantisation — the number getIconZoomCap used to return — and after
   * it, a function of the rung alone. One rung, one size, one layout.
   *
   * ⚠️ The exponent may NEVER exceed 1: badge/separation ∝ r^(1−e), so
   * "zooming out may never un-group" IS e ≤ 1. See ICON_ZOOM_EXPONENT, and the
   * pin in the suite that rejects the 1.8 this shipped with.
   */
  private syncIconZoomToRung(shown: ShownLabel[]): void {
    const fit = this.iconZoomFitRadius;
    if (!(fit > 0)) { this.applyIconZoom(1); return; }
    const cam = this.scene.activeCamera;
    if (!cam) return;
    // CSS px on both sides: the same rung that scales the positions (cssRung),
    // so one quantisation gives both — badgeScale.iconZoomAt carries why.
    const z = iconZoomAt(this.cssRung(shown), this.cssViewportHeight(),
      Math.tan(cameraFrame(this.scene, cam).vHalf), fit);
    if (z !== null) this.applyIconZoom(z);
  }

  /** The viewport's CSS height — the unit every rung is quantised in (badgeScale.cssExtent). */
  private cssViewportHeight(): number {
    const engine = this.scene.getEngine();
    return cssExtent(engine.getRenderHeight(), engine.getHardwareScalingLevel(), engine.getRenderingCanvas()?.clientHeight);
  }

  /**
   * This pass's rung — pixels per world metre on the zoom lattice — in CSS px.
   * The layout's render-px scale is this times cssToGui() (badgeScale.rungPx).
   *
   * ⚠️ CSS PX, FOR EVERY CALLER (owner, 2026-10-14: badges regrouped whenever
   * the mouse moved). The render height is not a property of the camera: the
   * resolution valve draws at one scale while the camera moves and sharper once
   * it is still. The focus rule learnt it first (c3367bcd: a focus stamped
   * sharpened, dropped by the first un-sharpened frame); the layout itself kept
   * a render-px rung on the grounds that its boxes are render px too, so the
   * scale cancels within a frame. It does not: the rung is CEILED onto the
   * lattice, and ceil does not commute with a scale that is not a power of two,
   * so the two resolutions laid out one view at rungs up to a step apart.
   */
  private cssRung(shown: ShownLabel[]): number {
    const cam = this.scene.activeCamera;
    if (!cam) return 0;
    const vpH = this.cssViewportHeight();
    // Not `cam.fov` directly: whether that is the vertical or the horizontal
    // angle is cameraFrame.ts's question, and this reader was one of four that
    // each answered it separately. Its `|| 0.8` fallback lived on there too.
    const fov = 2 * cameraFrame(this.scene, cam).vHalf;
    // Duck-typed rather than instanceof-checked so this file needs no import
    // of the concrete camera classes: only ArcRotateCamera exposes `radius`.
    let dist = this.orbitCamera() ? (cam as unknown as { radius: number }).radius : 0;
    if (!(dist > 0)) {
      if (shown.length === 0) return 0;
      // Pooled: this runs on EVERY camera-moving frame in first person, and a
      // fresh .map().sort() there allocated an array per frame for a single
      // median.
      if (this.distPool.length < shown.length) this.distPool = new Float64Array(shown.length * 2);
      const ds = this.distPool;
      // The eye the measurement and the occlusion rays use (walkEye) — not
      // `position`, which is parent-relative (2.496.187).
      const eye = cam.globalPosition;
      for (let i = 0; i < shown.length; i++) {
        ds[i] = Math.hypot(shown[i].wx - eye.x, shown[i].wz - eye.z);
      }
      const view = ds.subarray(0, shown.length);
      view.sort();
      dist = view[shown.length >> 1];
    }
    // Ceiled onto the zoom lattice — see badgeScale.rungAt and the note below.
    // ⚠️ CEIL, NOT ROUND — the rung must never sit BELOW the drawn zoom.
    // `k` scales every separation the solver measures (`s.sx = p.px * k`)
    // while the badge boxes it compares them against are real drawn pixels
    // that no rung can shrink. So a rung under the true zoom hands the solver
    // shortened distances and full-size boxes, and it groups while space is
    // still visible on the glass — exactly the report. Rounding UP makes the
    // error one-sided: measured separations are always ≥ drawn, so grouping
    // can only ever be late, never early. See GROUP_ZOOM_STEPS_PER_DOUBLING
    // for why the step is small enough that "late" is imperceptible.
    return rungAt(vpH, Math.tan(fov / 2), dist);
  }

  /** Each label's collision box in screen px, relative to its anchor point —
   *  ONE definition, shared by the placement solver, the room-cluster
   *  chips and solveRoomZoomRadius, so none can disagree about how much room a
   *  badge actually needs. */
  /** `out`/`pool` default to the render loop's own reused buffers. The one
   *  caller OUTSIDE the frame path (solveRoomZoomRadius, driven by the UI's
   *  "zoom to this room") passes its own so it can never clobber a layout pass
   *  mid-flight — the two do not currently interleave, but sharing a mutable
   *  buffer across a UI-driven method and the render loop is precisely the
   *  coupling that stops being true after some later edit. */
  private labelBoxes(
    shown: { lbl: LabelControls }[],
    /** Whether each badge's value is drawn — the PASS's answer (badgeBox
     *  header), never read back from the controls. */
    valueShown: readonly boolean[],
    out: { halfW: number; halfH: number; cy: number }[] = this.boxes,
    pool: { halfW: number; halfH: number; cy: number }[] = this.boxesPool,
    /** Measure at a scale OTHER than the live one. Only "zoom to this room"
     *  passes this, and it must: see measurementScale(). */
    scaleOverride?: number,
  ): { halfW: number; halfH: number; cy: number }[] {
    const scale = scaleOverride ?? this.effectiveScale();
    const card = this.isCardStyle();
    // Filled in place from a grow-only pool (see boxesPool) instead of a fresh
    // array of fresh objects every frame — same values, no allocation in the
    // steady state. The size itself is badgeBox's (one definition).
    for (let i = 0; i < shown.length; i++) {
      const lbl = shown[i].lbl;
      let bx = pool[i];
      if (!bx) { bx = { halfW: 0, halfH: 0, cy: 0 }; pool[i] = bx; }
      out[i] = badgeBox({ card, type: lbl.type, valueText: lbl.valueText.text, valueShown: valueShown[i] },
        this.metrics, scale, bx);
    }
    out.length = shown.length;
    return out;
  }

  // ── Entity groups (tier 4 — several of a room's badges as one) ────────────




  /**
   * The most cells an arrangement may draw before it exceeds its share of the
   * viewport — measured with `cardOf`, the same function that lays the card
   * out, so there is no second width formula to keep in step.
   *
   * Cached on the two inputs that can change it. `drawnCells` is called inside
   * loops over every group and every member, and this walks the arrangement
   * sizes; recomputing it per call would be the only measurably expensive
   * thing in the layout pass.
   */
  private capCells = MAX_TOTAL_CHIPS;
  private capScale = -1;
  private capWidth = -1;
  private capMax = -1;
  /** How wide a summary may be DRAWN, in the arrangement's own units. The
   *  render width carries cssToGui and so does `scale`, so the device pixel
   *  ratio cancels and this is a pure fraction of the screen. */
  private cardBudget(): number {
    const width = this.scene.getEngine().getRenderWidth();
    const scale = this.effectiveScale();
    return viewportBudget(width, scale, CARD_MAX_VIEWPORT_FRACTION);
  }


  private cardCellCap(max = MAX_TOTAL_CHIPS): number {
    const width = this.scene.getEngine().getRenderWidth();
    const scale = this.effectiveScale();
    if (width === this.capWidth && scale === this.capScale && max === this.capMax) return this.capCells;
    this.capWidth = width; this.capScale = scale; this.capMax = max;
    // The measured answer (placementPass.cellCapFor, tested by value).
    const cells = cellCapFor(this.cardShape(), this.cardBudget(), max);
    this.capCells = cells;
    return cells;
  }

  /** The one reading of the badge-style setting. Five sites asked
   *  `config.badgeStyle === "card"` independently, which is fine until a sixth
   *  has to agree with them — the summary card's own cells, which is exactly
   *  the site that got missed. */
  private isCardStyle(): boolean {
    return this.config.badgeStyle === "card";
  }

  /** placementPass.drawableMaxOf — the solver asks the same function. */
  private drawableMax(): number {
    return drawableMaxOf(this.cardCellCap());
  }

  /** This group's arrangement — see babylon/badgeCard. A count badge is the
   *  degenerate one-card, zero-cell case, so every summary goes through one
   *  function and there is no second code path to keep in step. */
  private cardOf(cells: number, max = MAX_TOTAL_CHIPS, maxWidth = 0): CardArrangement {
    return passCardOf(this.cardShape(), cells, max, maxWidth);
  }

  /** What a card's shape depends on, now. */
  private cardShape(): CardShapeInput {
    return { metrics: this.metrics, summary: this.summaryMetrics(), perCardCap: this.perCardCap() };
  }

  /**
   * Cells per CARD on this screen. A phone gets pairs — see
   * PHONE_MAX_GRID_CHIPS — so a pile of four is two pair-cards side by side
   * rather than one 2x2, with nothing hidden and no number drawn. Whether this
   * is a phone is placementPass.perCardCapFor's answer, the one reading of that
   * question (the villa pictures ask it too).
   *
   * Read in CSS px, never render px: the resolution valve moves the render
   * width whenever the camera starts and stops, and a device that stopped
   * being a phone mid-gesture would regroup its badges for no reason. That is
   * the same trap the focus-retention rule fell into in 2.354.0.
   */
  private perCardCap(): number {
    const engine = this.scene.getEngine();
    // The canvas's own CSS width, through the SAME conversion the rung uses —
    // render × hwScale truncates, and at a boundary width the valve's scale
    // change flipped the answer with nothing moved (2.496.187).
    const cssWidth = cssExtent(engine.getRenderWidth(), engine.getHardwareScalingLevel(),
      engine.getRenderingCanvas()?.clientWidth);
    return perCardCapFor(cssWidth);
  }

  /** Draw (or hide) one badge-sized control per surviving entity group. */
  private updateEntityGroups(shown: ShownLabel[], groups: PendingEntityGroup[]): void {
    const layer = this.labelLayer;
    if (!layer) return;
    const live = new Set<string>();
    const wasUrgent = new Set(this.urgentChips);
    this.urgentChips.clear();
    if (groups.length > 0) {
      // Floored like the room chip's, and for the same reason: a group badge
      // that shrinks with the badges it replaced would be unreadable at
      // exactly the zoom where grouping matters most.
      const scale = this.effectiveScale();
      // The SAME resting surface an idle badge wears. categorySurface at
      // "off" is category-independent (see EntityCategories) — it is the
      // app's neutral panel fill, its secondary ink and its 1px hairline — so
      // a summary reads as one of the badges it replaces rather than as a
      // different species. It was a dark slate pill with a heavy warm border
      // sitting among white squircles, which is what "very inconsistent"
      // meant. Re-read every pass, like the badges', so a theme change lands
      // without a rebuild.
      const rest = categorySurface("others", summaryFrameState("rest"));
      const frames: Record<SummaryFrame, typeof rest> = {
        alert: categorySurface("others", summaryFrameState("alert")),
        active: categorySurface("others", summaryFrameState("active")),   // "a member is on": never the attention red
        rest,
      };
      const surface = rest.fill;
      for (const g of groups) {
        // ── WHAT THE CARD SHOWS IS summaryLook.groupCardModel's ─────────────
        // Hidden behind a wall, its cells' faces and rings, its frame — decided
        // there from the members' deviceLook, and only drawn here. A summary
        // whose every member is behind a wall is behind it too — the same rule
        // the room chip applies below, at the same tier (the render set, after
        // every placement decision is final), so a card and a chip standing for
        // the same hidden devices cannot disagree.
        const model = groupCardModel(g.members.map((i) => ({
          id: shown[i].id,
          look: deviceLook(shown[i].id, this.lookSource),
          reported: this.lastState.has(shown[i].id),
          occluded: shown[i].occluded,
        })), drawnCells(g, g.members.length), this.firstPerson);
        if (model.hidden) {
          const stale = this.entityGroups.get(g.key);
          if (stale) stale.container.isVisible = false;
          continue;
        }
        live.add(g.key);
        const c = this.ensureEntityGroup(g.key, layer);
        c.entityIds = model.entityIds;
        c.room = g.room;
        c.node.position.set(g.wx, g.wy, g.wz);
        // ── PAIR CARD, or the count ────────────────────────────────────────
        // ── A GROUP NEVER DRAWS A DIGIT IT DOES NOT NEED ─────────────────
        // "2" is the one count in this app that carries no information: two
        // pictograms already say two, and they also say WHICH two. A group of
        // two therefore always shows both devices, and only the TAP degrades
        // when there is no room for the strip:
        //
        //   strip    every device, one tap each (zones tile the card)
        //   count    three or more
        //
        // `strip` is > 2 only inside the FOCUSED room, where the promise is
        // that tapping a room shows its devices — there a pile of three
        // co-located devices becomes one card of three chips rather than
        // three badges the top of which is the only one anybody can tap.
        const drawn = model.drawn;
        c.gridN = model.gridN;
        // ONE unit, always: a card is an integer number of badge boxes on both
        // axes, and a count badge is the degenerate 1x1 — so every summary,
        // whatever it draws, is laid out by one function.
        // Same ceiling the placement measured with (layoutOf) — this is the
        // "layout geometry must equal render geometry" rule, and a focused
        // card drawn at the ordinary cap would be a different object.
        const lay = this.cardOf(drawn, cellMax(g), this.cardBudget());
        growGroupCard(c, drawn, lay.cards.length);
        // Sizes and positions: badgeControls.placeGroupCard.
        placeGroupCard(c, lay, drawn);
        // ── The visible card(s) ──────────────────────────────────────────
        // Every property written every pass, on every pooled control: `m` can
        // fall from two to one when a group loses a member, and a stale box
        // left behind would draw an empty card beside a real one.
        for (let k = 0; k < c.cards.length; k++) {
          const sub = c.cards[k];
          const src = lay.cards[k];
          if (!src) continue;
          // WAS `shadowOffsetY = 2` — a directional skirt on a control drawn
          // beside badges that have none. See badgeShadow.ts.
          badgeShadow(sub, "surface");
        }
        if (drawn >= 2) {
          // Stable order: the solver's own (rank, entity_id), so the same
          // devices sit the same way round on every device and at every zoom.
          //
          // ALL FOUR geometry properties are written on BOTH controls every
          // pass. The pools are grow-only and never reset, so a chip or a zone
          // that laid out a 2x2 last pass keeps its half-height and its
          // quarter offset unless this overwrites them.
          for (let k = 0; k < drawn; k++) {
            const s2 = shown[g.members[k]];
            const st = this.lastState.get(s2.id) ?? phantomEntity(s2.id);
            const { face, mark, linkPill } = model.cells[k];
            if (isUrgent({ mark, linkPill })) this.urgentChips.add(c.chips[k]);
            const subject = badgeSubject(s2.id, this.lookSource, { type: s2.lbl.type, entity: st });
            const color = subject.color;
            c.chips[k].source = badgeImage({
              category: s2.lbl.category, iconKey: iconKeyFor(subject.type, subject.entity),
              state: face, mark, linkPill, color,
              // Inset 0: this chip IS the badge here, as the classic style's is;
              // the card behind it is the group's surface, not a second frame.
              // Baked at the PAINTED size: `lay.chip` is unscaled and the group
              // container carries effectiveScale() (see glyphBakePx).
              bakePx: badgeBakePx(lay.chip, this.iconUserScale, this.bestCssToGui()),
              // A summary card's cells are card-style badges by definition: the
              // heavier glyph (it missed them in 2.375.0), and a ring in
              // proportion to the lone card beside it (badgeLook, round 8) —
              // it baked the classic fractions, ≈1.3 px beside a card at 3.
              // Gated on the setting so the Icon style stays a clean control.
              bold: this.isCardStyle(),
              glyphScale: glyphScaleFor(this.metrics, this.isCardStyle(), lay.chip),
              ring: this.isCardStyle()
                ? badgeRing(categorySurface(s2.lbl.category, face, color), lay.chip, this.metrics).px / Math.max(1e-6, lay.chip)
                : "baked",
            });
          }
        }
        // ── A SUMMARY'S RING NEVER REPEATS A MEMBER'S OWN SIGNAL ────────────
        // Red iff every member alerts when the card shows its devices, iff any
        // member rings when it draws a count — deviceActivity.groupLook, which
        // carries the reasons; `model.frame` is its answer.
        // A badge is never ringless — even at rest it carries the hairline
        // the brand guidelines give the idle state, which is what keeps it a
        // deliberate object rather than a shape on the floor. Same here.
        // ── THE HOST IS TRANSPARENT; THE CARDS CARRY THE SURFACE ─────────
        // The container is a positioning host now, so the visible box can be
        // one card or two with real space between them. `thickness` must be 0
        // as well as the background empty: a Rectangle insets its children by
        // its border, so a host with one would shift every pixel offset below.
        const frame = badgeRing(frames[model.frame], this.metrics.cardHeightPx, this.metrics);
        for (const sub of c.cards) {
          applyBadgeFrame(sub, frame, lay.pitch);
          sub.background = surface;
        }
        c.container.scaleX = scale;
        c.container.scaleY = scale;
        // Zero X offset and a fixed centring lift, exactly like the room chip:
        // the group sits ON its anchor. It is a summary, not a nudged badge.
        c.container.linkOffsetXInPixels = 0;
        // Half the card's OWN height, so its bottom edge lands on the anchor
        // exactly as a badge's does — a two-row card would otherwise sit half a
        // row too low, straddling the device it stands for.
        c.container.linkOffsetYInPixels = -cardLift(lay, scale);
        c.container.isVisible = true;
      }
    }
    for (const [key, c] of this.entityGroups) {
      if (!live.has(key)) c.container.isVisible = false;
    }
    this.settleBreath(wasUrgent, this.urgentChips);
  }

  private ensureEntityGroup(key: string, layer: AdvancedDynamicTexture): EntityGroupControls {
    const existing = this.entityGroups.get(key);
    if (existing) return existing;

    const node = new TransformNode(`egroup_${key}`, this.scene);
    const container = new Rectangle(`egroupBadge_${key}`);
    const sm = this.summaryMetrics();
    // Pre-first-pass values only — updateEntityGroups writes both every pass
    // from the card layout, because a group's cell count (and therefore its
    // height) moves with its membership.
    container.width = `${sm.size}px`;
    container.height = `${sm.size}px`;
    // ── A TRANSPARENT POSITIONING HOST ──────────────────────────────────
    // The visible card(s) are its children (see updateEntityGroups), so a
    // summary of five can draw a 2x2 beside a 1x1 with real space between
    // them. Two properties are load-bearing here:
    //
    //   background "" + thickness 0 — a Rectangle insets its children by its
    //     border, so any host stroke would shift every pixel offset below it,
    //     and a host fill would draw a box across the gap between the cards.
    //   clipChildren FALSE — it defaults to true, and a child's shadow is
    //     painted by that child, so the sub-cards' shadows would be scissored
    //     off at the host's edge. Safe to disable: the hit test calls
    //     Control.contains directly rather than going through Babylon's own
    //     picking, and isPointerBlocker is already false.
    //   clipContent FALSE as well — clipChildren alone still leaves the host
    //     clipping its whole drawing to its box, which cut the chips' pills
    //     at the card's edge (owner, 2026-11-18).
    container.clipChildren = false;
    container.clipContent = false;
    // The CARDS are squircles (see updateEntityGroups, which rounds each by
    // BADGE_CORNER_FRACTION — the same fraction the badge canvas uses, so a
    // summary is the badge shape at the badge size and only its CONTENT says
    // it stands for several devices). It shipped as a circle once and read as
    // a foreign object among the squircle badges it replaces and the rounded
    // room chip it escalates into — three different corner languages on one
    // map.
    container.thickness = 0;
    container.background = "";
    container.isPointerBlocker = false; // taps resolve via pickEntityGroupAt
    // Over the badges, as it always painted (cards are built after them): said, so a badge that liftFocus put back
    // does not land over a card.
    container.zIndex = MAP_Z.card;

    layer.addControl(container);
    container.linkWithMesh(node);
    container.linkOffsetYInPixels = -sm.size / 2;

    // Chips and zones are grown on demand by `strip()` — see it for why they
    // are not created here.
    const c: EntityGroupControls = {
      container, node, entityIds: [], room: "",
      cards: [], chips: [], zones: [], gridN: 0,
    };
    this.entityGroups.set(key, c);
    return c;
  }

  /** A tap's CSS client coords in the GUI layer's pixels, or null with no
   *  canvas to measure. The GUI renders at the engine's render-target size,
   *  which differs from client pixels whenever hardware scaling != 1 (see
   *  SceneManager's setHardwareScalingLevel). One conversion for the three
   *  pickers that each wrote it out (2.496.263). */
  private guiPoint(clientX: number, clientY: number): { px: number; py: number; scaleX: number; scaleY: number } | null {
    const eng = this.scene.getEngine();
    const canvas = eng.getRenderingCanvas();
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const scaleX = eng.getRenderWidth() / rect.width;
    const scaleY = eng.getRenderHeight() / rect.height;
    return { px: (clientX - rect.left) * scaleX, py: (clientY - rect.top) * scaleY, scaleX, scaleY };
  }

  /** Entity ids behind the entity-group badge at these CSS-pixel client
   *  coords, or null. Same Control.contains() hit test as pickClusterAt /
   *  pickBadgeAt — see pickBadgeAt's docstring for why asking the rendered
   *  control is the only approach that cannot drift from what is on screen.
   *  Its members are hidden exactly while it is visible, so it can never take
   *  a tap from a badge the user can actually see. */
  pickEntityGroupAt(
    clientX: number, clientY: number,
  ): { room: string; entityIds: string[]; entityId: string | null } | null {
    if (this.entityGroups.size === 0) return null;
    const at = this.guiPoint(clientX, clientY);
    if (!at) return null;
    const { px, py } = at;
    for (const c of this.entityGroups.values()) {
      if (!c.container.isVisible) continue;
      if (!c.container.contains(px, py)) continue;
      // A PAIR CARD resolves to ONE device: the half you tapped. That is the
      // whole point of drawing two pictograms instead of a count — a group of
      // two used to cost a tap to open a list of two, which is a list nobody
      // needs. The zones are real controls inside the card, so contains()
      // resolves them through the same transform stack the card is drawn with,
      // which is the only hit test this file trusts (see pickBadgeAt).
      //
      // A tap that somehow lands in neither half still opens the list rather
      // than guessing, and a LONG press always does (see SceneManager) — the
      // list stays reachable, so nothing this card can do is a dead end.
      let entityId: string | null = null;
      // `gridN` counts the CELLS across all of this summary's cards. Three
      // taps resolve to no single device and fall through to the caller: a
      // count badge (no cells at all), the empty bottom-right of a
      // three-member grid, and the GAP between two cards of a split — which
      // is host, not ink. SceneManager asks the badges next and opens the
      // device list after that, so none of the three is a dead end.
      for (let k = 0; k < c.gridN && k < c.entityIds.length; k++) {
        if (c.zones[k].contains(px, py)) { entityId = c.entityIds[k]; break; }
      }
      return { room: c.room, entityIds: [...c.entityIds], entityId };
    }
    return null;
  }

  // ── Room clusters (the "clusters" LOD band) ───────────────────────────────


  /**
   * Draw the chips `deriveChips` settled on. Split off it in 2.290.0 so the
   * derivation can run repeatedly inside one pass (see CHIP_COLLISION) without
   * repainting the GUI on every round.
   */
  /**
   * Catch a chip TELEPORTING, and say which half of the pipeline did it.
   *
   * The report: on returning focus to the tab, every room chip jumps sideways
   * for ONE frame and snaps back. Measured off the recording rather than
   * guessed — `flick.mov`, the frame at ~1.23s, 0.7s after the tab regains
   * focus. What that measurement establishes, and therefore what NOT to go
   * looking at again:
   *
   *   • the 3D never moves (badge-free crops are identical to within codec
   *     noise), so it is not the camera and not a resize;
   *   • chip SIZES are unchanged, so it is not the resolution valve and not
   *     effectiveScale();
   *   • a summary CARD sitting at screen centre does not move at all while the
   *     chips shift ~1385px, so it is not a global transform, not the GUI
   *     viewport and not the plan→world calibration — those would move every
   *     linked control together;
   *   • the labels and counts are identical either side of the jump ("Kitchen
   *     2", "Swimming Pool 9"), so the member SETS did not change and neither
   *     did the merge outcome.
   *
   * Same room, same members, same count — so `chip.centre` is a pure function
   * of the member anchors' world positions, and it MUST have come out the same.
   * It did not. That leaves exactly one suspect: an anchor's absolute position
   * was momentarily wrong. This says so out loud, with both centres, so the
   * next capture names it instead of costing another measurement round.
   *
   * Passive and self-triggering: the event lasts one frame and cannot be
   * reproduced on demand, so a counter that has to be read at the right moment
   * is no use — this only speaks when the anomaly actually happens.
   *
   * ⚠️ v2.401.0's version WATCHED THE WRONG THING AND SAID NOTHING. It compared
   * `chip.centre` between calls and gated on the member count being unchanged,
   * so it could only ever report a chip whose world centre moved — and the
   * field capture proved the world centre does NOT move: the user cleared the
   * panel, reproduced the jump, and got no line at all, not even a `place`
   * (which dedupes on outcome, so an unchanged solve is silent). Two lessons,
   * both already paid for once today: a field that covers one half of a
   * two-sided question reads as a complete answer, and a guard written from
   * what a video seemed to show can suppress exactly the case that fires.
   *
   * So it now watches what the user actually sees — the DRAWN position — and
   * reports the world position beside it, which turns the two remaining
   * possibilities into one glance:
   *
   *   screen moved, world ~0  → the PROJECTION moved: the GUI texture size,
   *                             the camera viewport or the hardware scaling.
   *                             `adt`/`render`/`hw` on the line say which.
   *   screen moved, world too → the DATA moved: member anchors or membership,
   *                             and `n=a->b` says whether membership changed.
   *
   * It also no longer gates on the member count, because a count change is a
   * finding rather than a reason to stay quiet.
   */
  private watchChipJump(): void {
    if (!channelEnabled("chip")) return; // per-frame loop — pay nothing when the channel is off
    for (const [key, c] of this.clusters) {
      if (!c.container.isVisible) continue;
      const w = c.node.position;
      const left = c.container.leftInPixels, top = c.container.topInPixels;
      const n = c.entityIds.length;
      const prev = this.lastChipDraw.get(key);
      this.lastChipDraw.set(key, { wx: w.x, wz: w.z, left, top, n });
      if (!prev) continue;
      const screen = Math.hypot(left - prev.left, top - prev.top);
      if (screen < CHIP_JUMP_SCREEN_PX) continue;
      const world = Math.hypot(w.x - prev.wx, w.z - prev.wz);
      const eng = this.scene.getEngine();
      const adt = this.labelLayer?.getSize();
      tapDebug(
        `chipjump ${key} n=${prev.n}->${n}`
        + ` screen=${screen.toFixed(0)}px (${prev.left.toFixed(0)},${prev.top.toFixed(0)}`
        + `->${left.toFixed(0)},${top.toFixed(0)})`
        + ` world=${world.toFixed(2)}m`
        + ` adt=${adt ? `${adt.width}x${adt.height}` : "?"}`
        + ` render=${eng.getRenderWidth()}x${eng.getRenderHeight()}`
        + ` hw=${eng.getHardwareScalingLevel().toFixed(3)}`,
        "chip",
      );
    }
  }

  /** Whole-villa fit radius, or 0 for no zoom shrink. See setIconZoomFit. */
  private iconZoomFitRadius = 0;

  /** Previous frame's DRAWN chip position per room key, for watchChipJump. */
  private lastChipDraw = new Map<
    string, { wx: number; wz: number; left: number; top: number; n: number }>();

  /** Rendered frames still to trace after the tab woke — see traceWake. */
  private wakeTrace = 0;
  private wakeAt = 0;

  private onWake = (): void => {
    // The CHANNEL, not the flag — every line `traceWake` emits is on `chip`,
    // which is muted by default since 2.436.0. Arming the trace on the flag
    // alone left it walking the cluster map and building a string on every
    // rendered frame after a wake, for output that was then dropped.
    // (`watchChipJump` was converted at the time and this one was missed — the
    // applicable set of that rule is "every gate gating output on a muted
    // channel", not "the sites I happened to be editing".)
    if (document.visibilityState !== "visible" || !channelEnabled("chip")) return;
    this.wakeTrace = WAKE_TRACE_FRAMES;
    this.wakeAt = performance.now();
    tapDebug(`wake: visible — tracing the next ${WAKE_TRACE_FRAMES} RENDERED frames`, "chip");
  };

  /**
   * An UNCONDITIONAL trace of the frames after the tab wakes.
   *
   * Two thresholded instruments (v2.401.0, v2.401.1) both stayed silent through
   * a live reproduction of the chip jump, and the second one watched the drawn
   * position on `onAfterRenderObservable` — so it would have caught any chip
   * that moved more than 120px between two RENDERED frames. It did not fire.
   * That is not "nothing happened"; it is one of two things, and a threshold
   * cannot tell them apart:
   *
   *   • no frame was rendered while the jump was on screen — in which case the
   *     jump is what the COMPOSITOR showed, not what Babylon drew, and no
   *     amount of watching draw calls will ever see it;
   *   • or frames rendered and the chips were where they belonged, meaning the
   *     thing that moves is not a chip control at all.
   *
   * So this stops thresholding. It logs one line per rendered frame for a short
   * window after `visibilitychange`, and the FRAME COUNT is as much the answer
   * as the contents: a handful of lines spread over the seconds the jump is
   * visible settles the first case on its own. Everything that could plausibly
   * shift a linked control is on the line — render size, GUI texture size,
   * hardware scaling, the camera pose — beside where the chips actually landed.
   *
   * Costs nothing when `?debug` is off (onWake returns before arming) and stops
   * by itself after WAKE_TRACE_FRAMES.
   */
  private traceWake(): void {
    const eng = this.scene.getEngine();
    const adt = this.labelLayer?.getSize();
    const cam = this.scene.activeCamera as unknown as
      { alpha?: number; beta?: number; radius?: number } | null;
    const chips = [...this.clusters.entries()]
      .filter(([, c]) => c.container.isVisible)
      .slice(0, 3)
      .map(([k, c]) =>
        `${k}@${c.container.leftInPixels.toFixed(0)},${c.container.topInPixels.toFixed(0)}`)
      .join(" ");
    tapDebug(
      `wake+${Math.round(performance.now() - this.wakeAt)}ms`
      + ` render=${eng.getRenderWidth()}x${eng.getRenderHeight()}`
      + ` adt=${adt ? `${adt.width}x${adt.height}` : "?"}`
      + ` hw=${eng.getHardwareScalingLevel().toFixed(3)}`
      + (cam?.alpha != null
        ? ` cam=${cam.alpha.toFixed(3)}/${cam.beta?.toFixed(3)}/${cam.radius?.toFixed(1)}` : "")
      + ` chips[${chips}]`,
      "chip",
    );
  }

  private renderChips(chips: RoomChip[]): void {
    const layer = this.labelLayer;
    if (!layer) return; // no GUI layer yet — nothing to attach chips to
    const scale = this.effectiveScale();
    const chipRest = categorySurface("others", "off");
    const wasUrgent = new Set(this.urgentCounts);
    this.urgentCounts.clear();
    for (const chip of chips) {
      // ── WHAT THE CHIP SHOWS IS summaryLook.roomChipModel's ───────────────
      // A chip whose every device is behind a wall is behind that wall too.
      //
      // RENDER SET ONLY, exactly like the merge and the focused-room yield
      // above it: this runs after the escalation fixpoint, so it cannot change
      // which badges are drawn and cannot feed back into any collision test.
      // It is also `every`, not `some` — a chip stands for its whole room, and
      // one visible device in that room is reason enough to keep the room's
      // label on the glass. the occluded set is empty in overview, so this is a
      // set lookup that can never fire there.
      const model = roomChipModel(chip, this.firstPerson, (id) => this.occlusion.occluded.has(id));
      if (model.hidden) {
        const stale = this.clusters.get(chip.key);
        if (stale) stale.container.isVisible = stale.tab.isVisible = stale.tabZone.isVisible = false;
        continue;
      }
      const c = this.ensureCluster(chip.key, layer);
      c.entityIds = model.entityIds;
      c.displayName = model.displayName;
      c.roomNames = model.roomNames;
      c.lineRooms = model.lines.map((l) => ({ room: l.room, entityIds: l.entityIds }));
      c.node.position.set(chip.centre.x, chip.centre.y, chip.centre.z);
      // The chip's frame: always the resting one. No "something is on"
      // border (owner, 2026-11-14: no device badge has one) and never red:
      // whether the room is all right is the COUNT's job
      // (summaryLook.roomHealth, owner, 2026-10-04).
      const frame = badgeRing(chipRest, this.metrics.cardHeightPx, this.metrics);
      applyBadgeFrame(c.container, frame, this.summaryMetrics().size);
      // ── ONE LINE PER ROOM (2.496.801) ───────────────────────────────────
      // A merged chip lists its rooms, each line that room's own name and
      // count pill — it was "Living Room +4" beside one total (owner,
      // 2026-11-14). One badge unit per line, the unit placementPass measures
      // the chip with; names left-aligned, pills in one right-hand column.
      // Room name and count render as separate controls (see ensureCluster).
      //
      // Each pill carries ITS room's HEALTH (colors.healthPill): amber if a
      // member needs attention (breathing when it is urgent: urgentCounts),
      // grey for lost contact, green otherwise — what that room's own chip
      // would show.
      // A baked picture, number ink-centred inside it — see
      // badgeText.countBadgeImage for why it is no longer a Rectangle and a
      // TextBlock.
      //
      // ⚠️ BAKED FOR THE BEST CASE, LIKE THE GLYPHS — NOT AT THE LIVE SCALE.
      // It was `countSize * scale`, and `scale` carries the zoom and the live
      // resolution (which the valve moves every time the camera starts or
      // stops). Every rung crossed was a new picture, and Babylon's Image
      // draws NOTHING from a new source until it has decoded: the count
      // blinked out of every chip while the camera moved (owner's recording,
      // 2.496.263). Baked once for this device's best case, a zoom costs a
      // container re-scale and nothing else — glyphBakePx's rule.
      const csm = this.summaryMetrics();
      // ── FOLDED: ONE LINE AND A `+N` PILL (owner, 2026-11-14) ────────────
      // A chip of several rooms draws its busiest room's line, like a chip of
      // one room, and a `+N` pill on its bottom border, in the worst colour
      // among the rooms it hides; tapped, it opens, placed clear of every other badge, with
      // every line and the pill reading "−" (summaryLook.roomChipModel's
      // `slots` and `toggle`; the open layout is placementPass's `spread`).
      c.slots = model.slots;
      const n = model.slots.length;
      // ── IN COLUMNS WHEN TALLER THAN THE MAP (2.496.803) ─────────────────
      // placementPass lays the rows out `cols` × `rows` (chipPlace.chipGrid),
      // each column filling top-down, each the width placement measured its
      // widest line with (halfW is cols of them).
      const lay = drawnLayout(chip);
      const { cols, rows } = lay;
      const colPx = (lay.halfW * 2) / (cols * scale);
      c.container.height = `${rows * csm.size}px`;
      // EXACTLY the width placement reserved, one column or several: a chip
      // drawn wider than its reserve touched its neighbour (owner,
      // 2026-11-14: no badge may hide another). The reserve measures each line
      // as it is drawn (chipTextMetrics.textPx), so nothing is cut.
      c.container.adaptWidthToChildren = false;
      c.container.width = `${cols * colPx}px`;
      for (let i = 0; i < n; i++) {
        const line = model.lines[model.slots[i]];
        const row = this.ensureChipLine(c, i);
        const { col, row: r } = chipLineCell(i, rows);
        row.text.text = line.label;
        row.text.color = chipRest.ink;
        // Centred on its own line: (r - (rows-1)/2) units from the chip's
        // centre, plus the optical nudge badgeText gives every string.
        row.text.top = `${(r - (rows - 1) / 2) * csm.size + csm.font * this.metrics.textOpticalTopEm}px`;
        // ⚠️ CENTRED ON ITS LINE (owner, 2026-11-22: "the rounded pill inside the room badge is not vertically
        // centered"): it was pinned CHIP_COUNT_INSET_PX under the line's top, which centres only a pill nearly the
        // line's height; at 58% of it the pill sat high. The chip's border (its Rectangle thickness) shifts every
        // child down by itself, so it is taken back: the pill's middle is the line's, border to border.
        row.count.top = `${r * csm.size + (csm.size - csm.countSize) / 2 - c.container.thickness}px`;
        row.zone.top = `${r * csm.size}px`;
        row.zone.height = `${csm.size}px`;
        // Its column: the name from that column's left edge, the pill at its
        // right edge, the tap zone that column's width (the zones still tile
        // the chip, so every point on it names exactly one row).
        row.text.left = `${col * colPx}px`;
        row.count.left = `${-CHIP_COUNT_INSET_PX - (cols - 1 - col) * colPx}px`;
        row.zone.width = cols > 1 ? `${colPx}px` : "100%";
        row.zone.left = `${col * colPx}px`;
        row.count.source = countBadgeImage({
          text: line.count,
          ...healthPill(line.health),
          drawnPx: badgeBakePx(csm.countSize, this.iconUserScale, this.bestCssToGui()),
          fontOfSize: csm.countFont / csm.countSize,
        });
        row.text.isVisible = row.count.isVisible = row.zone.isVisible = true;
        if (line.health === "alert") this.urgentCounts.add(row.count);
      }
      for (let i = n; i < c.lines.length; i++) {
        const row = c.lines[i];
        row.text.isVisible = row.count.isVisible = row.zone.isVisible = false;
      }
      // Themed here rather than at creation: a chip outlives a theme change,
      // and Babylon GUI cannot consume a CSS variable, so the value has to be
      // read and re-applied. Doing it on the pass that already runs keeps it in
      // step with the badges without a second notification path.
      // Same neutral resting surface as an idle badge — see updateEntityGroups.
      c.container.background = chipRest.fill;
      c.container.scaleX = scale;
      c.container.scaleY = scale;
      // On its anchor, lifted by half its own height so it sits entirely above
      // it (see ensureCluster); a merged chip grows UPWARD, line by line, as
      // placementPass measures it. Then moved by its placement (dx, dy), only
      // as far as keeps it on the visible map and off every badge and card
      // (chipPlace.placeChip, 2.496.803): 0, 0 for a chip that fits where it
      // stands.
      // A folded chip's lines sit above its pill's overhang (lay.overhang).
      c.container.linkOffsetXInPixels = lay.dx;
      c.container.linkOffsetYInPixels = -((rows * csm.size) / 2) * scale - lay.overhang + lay.dy;
      // An open chip is placed clear of everything (placementPass), and paints
      // and answers taps first in case a pixel of slack is shared: all but a
      // focused room's badges and cards, which never make way for it and are
      // drawn over it (liftFocus). Folded, a chip paints behind badges and
      // cards (ensureCluster: 2.430.0).
      c.container.zIndex = chip.open ? MAP_Z.openChip : MAP_Z.foldedChip;
      c.container.isVisible = true;
      // ── THE `+N` PILL, CENTRED ON THE BOTTOM BORDER ──────────────────────
      // Half over the chip, half below it, the height of a count pill; its
      // text exactly centred (badgeText.tabBadgeImage). Its tap zone is
      // larger than the pill (chipTabZone), so a finger finds it.
      const zone = chipTabZone(chip);
      if (model.toggle && zone) {
        const img = tabBadgeImage({
          label: model.toggle.label, ...healthPill(model.toggle.health),
          drawnPx: badgeBakePx(csm.countSize, this.iconUserScale, this.bestCssToGui()),
          fontOfSize: csm.countFont / csm.countSize,
        });
        c.tab.source = img.url;
        c.tab.height = `${csm.countSize}px`;
        c.tab.width = `${(csm.countSize * img.w) / img.h}px`;
        c.tab.scaleX = c.tab.scaleY = scale;
        c.tab.linkOffsetXInPixels = lay.dx;
        c.tab.linkOffsetYInPixels = -lay.overhang + lay.dy;
        c.tab.zIndex = chip.open ? MAP_Z.openChipPill : MAP_Z.foldedChip;
        c.tabZone.width = `${2 * zone.hw}px`;
        c.tabZone.height = `${2 * zone.hh}px`;
        c.tabZone.linkOffsetXInPixels = zone.cx - chip.x;
        c.tabZone.linkOffsetYInPixels = zone.cy - chip.y;
        c.tab.isVisible = c.tabZone.isVisible = true;
        if (model.toggle.health === "alert") this.urgentCounts.add(c.tab);
      } else {
        c.tab.isVisible = c.tabZone.isVisible = false;
      }
    }
    // Chips with no visible member (floor switch, category filter) — and rooms
    // that were merged INTO another chip this frame — must not leave a stale
    // chip floating over the villa.
    // Compared by roomKey on BOTH sides — this.clusters is keyed by it, and
    // Chip.room is the printable spelling, which would match nothing.
    const livingRooms = new Set(chips.map((c) => c.key));
    // The opened chip is gone (merged away, off this floor, hidden): it is
    // folded, so it does not spring open again when its room comes back.
    // The chip drawn open holds the opened room; its own key can differ when
    // another room joined it to make way (placementPass.deriveChips).
    this.openClusterKey = chips.find((ch) => ch.open)?.key ?? null;
    if (this.openChipKey && !this.openClusterKey) {
      this.openChipKey = null; this.openChipView = null;
    }
    for (const [key, c] of this.clusters) {
      if (!livingRooms.has(key)) c.container.isVisible = c.tab.isVisible = c.tabZone.isVisible = false;
    }
    this.settleBreath(wasUrgent, this.urgentCounts);
  }

  /** `key` is a roomKey(), not a display name — see this.clusters. The chip's
   *  visible text is written by the caller from Chip.room. */
  private ensureCluster(key: string, layer: AdvancedDynamicTexture): ClusterControls {
    const existing = this.clusters.get(key);
    if (existing) return existing;

    const node = new TransformNode(`cluster_${key}`, this.scene);
    const container = new Rectangle(`clusterChip_${key}`);
    const sm = this.summaryMetrics();
    container.height = `${sm.size}px`;
    container.adaptWidthToChildren = true;
    // The card badge's own corner treatment, not a stadium: a summary is a
    // badge that happens to be wide, so it rounds like one.
    container.cornerRadius = sm.size * BADGE_CORNER_FRACTION;
    // Neutral slate — NOT the app's accent blue (that's the Energy category's
    // badge colour; a room summary shouldn't read as belonging to a device
    // category) and lighter than a translucent near-black (read as "just
    // black" at a glance). Outside every category hue on purpose, so the
    // chip reads as UI chrome rather than any one category's badge.
    container.thickness = 0;
    container.background = CLUSTER_BG_COLOR;
    // WAS `shadowOffsetY = 2` — see badgeShadow.ts and the summary card above.
    badgeShadow(container, "surface");
    container.isPointerBlocker = false; // taps resolve via pickClusterAt, like badges

    // ── A ROOM CHIP PAINTS BEHIND BADGES AND CARDS (2.430.0) ───────────────
    // Reported: focus a room and its devices draw "behind" other rooms' chips.
    // They did. Every control here shares one layer at the default zIndex, so
    // paint order WAS insertion order, and clusters are built last — after
    // badges (rebuildLabels) and after summary cards. A chip therefore painted
    // over the very devices the focus exists to show.
    //
    // A chip labels a room you are NOT looking at; a badge is a device you are.
    // When they overlap the specific thing wins — the same rule the tap path
    // already states for cards ("a tap that lands on something visible belongs
    // to that thing").
    //
    // ⚠️ PAINT ORDER AND HIT ORDER MUST AGREE. SceneManager's handleTap and
    // handleLongPress now ask pickClusterAt LAST among the GUI tiers; flipping
    // one without the other leaves a chip nobody can see stealing taps from the
    // badge drawn on top of it. Both were `chip first` and both moved together.
    container.zIndex = MAP_Z.foldedChip;
    layer.addControl(container);
    container.linkWithMesh(node);
    container.linkOffsetYInPixels = -sm.size / 2;

    // The `+N` pill and its tap zone (ClusterControls.tab): on the layer,
    // linked to the same node, never pointer blockers.
    const tab = new Image(`clusterTab_${key}`);
    tab.stretch = Image.STRETCH_FILL;
    tab.isPointerBlocker = false;
    tab.isVisible = false;
    layer.addControl(tab);
    tab.linkWithMesh(node);
    const tabZone = new Rectangle(`clusterTabZone_${key}`);
    tabZone.thickness = 0;
    tabZone.background = "";
    tabZone.isPointerBlocker = false;
    tabZone.isVisible = false;
    layer.addControl(tabZone);
    tabZone.linkWithMesh(node);

    const c: ClusterControls = {
      key, container, lines: [], lineRooms: [], slots: [], tab, tabZone, node,
      entityIds: [], displayName: key, roomNames: [],
    };
    this.clusters.set(key, c);
    return c;
  }

  /** Line `i` of a room chip, grown on demand — see ChipLineControls. Its
   *  text, top offsets and pill are written by renderChips on every pass. */
  private ensureChipLine(c: ClusterControls, i: number): ChipLineControls {
    const have = c.lines[i];
    if (have) return have;
    const sm = this.summaryMetrics();
    const name = `${c.container.name}_${i}`;
    // Room name — the line's only FLOW content; the count renders as a
    // corner overlay (below), not inline in this row, so it can't widen or
    // otherwise perturb this text's own layout. Right padding is wide enough
    // to reserve the corner badge's own full footprint (diameter + its inset
    // + a small gap) as dead space the text never renders into — an overlay
    // alone doesn't prevent overlap, since the text box itself still spans
    // the container's full width by default; THIS is what stops a long room
    // name's last letters from landing under the badge (reported: "Guest
    // Bathroom" read as "Guest Bathroo[4]" with the badge over the "m").
    // LEFT-aligned so every line's name starts at the same x; the container
    // adapts its width to the widest line, so the pills form one column.
    const text = badgeText(`clusterText_${name}`, {
      fontPx: sm.font, color: "#ffffff", weight: "600", metrics: this.metrics, align: "left",
    });
    // ⚠️ THE SAME NUMBER chipTextMetrics() models this chip's width with. A
    // literal here and an estimate there is how labelLayout came to carry a
    // pad of 24 against a real inset of 40-50 (/dry-audit, 2.422.0).
    text.paddingLeft = `${this.metrics.chipTextPadPx}px`;
    text.paddingRight = `${sm.countSize + this.metrics.chipTextPadPx}px`;
    c.container.addControl(text);

    // The device count as a small corner-overlay pill — matching the HUD's
    // unavailable-devices/facility icons' .icon-btn-count CONVENTION (small
    // circle, white bold number, tucked into the line's top-right corner,
    // INSIDE the chip's own bounds rather than hanging off it). A Babylon GUI
    // control can't consume CSS, so the shape/position are re-expressed here
    // rather than literally reused, but utils/countBadge.ts's cap-at-99+
    // formatting is the exact same function both sides call. Added to the
    // container after its text, so it paints on top as a true overlay
    // instead of sharing the row's flow. Its colour is the line's room's
    // HEALTH (colors.healthPill), set every update in renderChips.
    const count = new Image(`clusterCount_${name}`);
    count.width = `${sm.countSize}px`;
    count.height = `${sm.countSize}px`;
    count.stretch = Image.STRETCH_UNIFORM;
    count.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_RIGHT;
    count.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    // Small INWARD inset (negative left pulls it left off the right edge);
    // renderChips centres it on its line, top to bottom — inside the
    // chip, not straddling its edge.
    count.left = `-${CHIP_COUNT_INSET_PX}px`;
    c.container.addControl(count);

    // The line's tap zone: a transparent box one line tall and the chip's
    // full width ("100%" is not a pixel width, so it never drives the
    // container's adaptWidthToChildren), never a pointer blocker — taps
    // resolve through pickClusterAt.
    const zone = new Rectangle(`clusterZone_${name}`);
    zone.width = "100%";
    zone.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
    zone.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
    zone.thickness = 0;
    zone.background = "";
    zone.isPointerBlocker = false;
    c.container.addControl(zone);

    const row = { text, count, zone };
    c.lines.push(row);
    return row;
  }

  /** Entity ids behind the cluster chip at these CSS-pixel client coords, or
   *  null. Mirrors pickBadgeAt's hit-test approach (Control.contains on the
   *  real drawn box) — see its docstring for why that's the only reliable
   *  way. Checked BEFORE badges by SceneManager: a room's individual badges
   *  are hidden exactly while that room's chip is visible (cullLabels), so a
   *  chip can never steal a tap from a badge the user can actually see. */
  pickClusterAt(clientX: number, clientY: number): {
    key: string; room: string; entityIds: string[]; roomNames: string[];
    line: { room: string; entityIds: string[] } | null; toggle: boolean; raised: boolean;
  } | null {
    if (this.clusters.size === 0) return null;
    const at = this.guiPoint(clientX, clientY);
    if (!at) return null;
    const { px, py } = at;
    // The OPEN chip first: what a tap on it means outranks every other tier.
    const open = this.openClusterKey ? this.clusters.get(this.openClusterKey) : undefined;
    const order = open ? [open, ...[...this.clusters.values()].filter((c) => c !== open)] : this.clusters.values();
    for (const c of order) {
      if (!c.container.isVisible) continue;
      // displayName, never the Map key: this string is shown in the room
      // sheet and matched against teleport points, both of which want the
      // room as HA spells it.
      // The `+N` pill's tap zone first: it reaches over the chip's line.
      const toggle = c.tabZone.isVisible && c.tabZone.contains(px, py);
      if (toggle || c.container.contains(px, py)) {
        // The line under the point: one room of a merged chip. Its zones tile
        // the chip, so a point inside the chip is inside one of them.
        let line: { room: string; entityIds: string[] } | null = null;
        for (let i = 0; !toggle && i < c.slots.length; i++) {
          if (!c.lines[i]?.zone.contains(px, py)) continue;
          const slot = c.slots[i];
          line = { room: c.lineRooms[slot].room, entityIds: [...c.lineRooms[slot].entityIds] };
          break;
        }
        return {
          key: c.key,
          room: c.displayName,
          entityIds: [...c.entityIds],
          roomNames: [...c.roomNames],
          line,
          toggle,
          raised: c === open,
        };
      }
    }
    return null;
  }

  /**
   * A FOCUSED ROOM'S BADGES AND CARDS ARE DRAWN OVER AN OPEN CHIP. An opened chip that finds no clear spot sends what
   * it still covers to a chip (placementPass.settleOpen), except the focused rooms': their devices are what the
   * person asked to see and are never grouped away, so they sat hidden under the open chip, which paints over every
   * badge. While a chip is drawn open they are lifted over it (MAP_Z.focus), and answer there (pickLiftedAt); with
   * none open every badge and card is back on its own step.
   */
  private liftFocus(shown: ShownLabel[], groups: PendingEntityGroup[], focus: ReadonlySet<string>): void {
    const lift = this.openClusterKey !== null && focus.size > 0;
    this.liftedBadges.clear();
    this.liftedCards.clear();
    for (const s of shown) {
      const up = lift && s.lbl.container.isVisible && focus.has(roomKey(this.roomOf(s.id)));
      s.lbl.container.zIndex = up ? MAP_Z.focus : MAP_Z.badge;
      if (up) this.liftedBadges.add(s.lbl);
    }
    for (const g of groups) {
      const c = this.entityGroups.get(g.key);
      if (!c) continue;
      const up = lift && g.focused && c.container.isVisible;
      c.container.zIndex = up ? MAP_Z.focus : MAP_Z.card;
      if (up) this.liftedCards.add(c.container);
    }
  }

  /** A focused room's badge or card is drawn at this point, over the open chip (liftFocus): the same
   *  Control.contains() test as pickBadgeAt and pickEntityGroupAt, on the point itself (no finger slop: a near miss
   *  is the chip's). */
  pickLiftedAt(clientX: number, clientY: number): boolean {
    if (this.liftedBadges.size === 0 && this.liftedCards.size === 0) return false;
    const at = this.guiPoint(clientX, clientY);
    if (!at) return false;
    for (const lbl of this.liftedBadges) {
      if (!lbl.container.isVisible) continue;
      if (lbl.badge.contains(at.px, at.py) || (lbl.valueWrap.isVisible && lbl.valueWrap.contains(at.px, at.py))) return true;
    }
    for (const card of this.liftedCards) if (card.isVisible && card.contains(at.px, at.py)) return true;
    return false;
  }

  /** The roomKey of the chip a person opened with its `+N` pill, or null. */
  openChip(): string | null { return this.openChipKey; }

  /**
   * Open the chip holding room `key` (its every line, given room on the map), or fold it
   * with null. One chip open at a time: opening another folds the first. It
   * folds again when the camera moves (cullLabels) or the floor changes.
   */
  setOpenChip(key: string | null): void {
    if (key === this.openChipKey) return;
    this.openChipKey = key;
    this.openChipView = key ? cameraPose(this.scene.activeCamera) : null;
    this.markLayoutDirty();
  }

  /**
   * Resolve a tap/long-press at CSS-pixel client coordinates to the visible
   * badge under it (with a small touch-slop ring), or null if none.
   *
   * Badges deliberately do NOT wire their own Babylon GUI pointer
   * observables (onPointerDownObservable etc.) — that event pipeline races
   * with the camera controllers' pointer capture on touch, which is exactly
   * why tap detection for 3D meshes also lives in the controllers (see
   * PickHandler's header comment). Badge taps resolve through that same
   * proven gesture pipeline, calling here BEFORE falling through to
   * PickHandler's 3D raycast (see SceneManager's constructor).
   *
   * The hit test itself is Babylon GUI's own Control.contains(), which
   * inverse-transforms the point through the exact transform chain used to
   * DRAW the badge (linked-mesh position + linkOffset + container scale,
   * parent matrices composed in — see Control._transformMatrix). Earlier
   * versions re-derived badge screen positions from the anchor's projection
   * and hit-tested a circle there; that stored point is where the ANCHOR
   * projects, not where the badge is drawn — the visible circle renders
   * ~56px ABOVE it (linkOffsetY centres the 76px container above the
   * anchor, and the 40px badge sits at the container's top), so a tap dead
   * on the badge always measured ~56px from the stored centre and missed
   * its 20px radius. Asking the rendered control directly cannot drift from
   * what's on screen, at any scale, zoom, or DPI.
   */
  pickBadgeAt(
    clientX: number, clientY: number,
    /**
     * Log the result.
     *
     * OFF by default, and that default is the point. This runs on every
     * pointermove for the hover cursor AND again from PickHandler's own
     * predicate, i.e. ~60 lines a second while a finger is down, and a real
     * field log came back with thousands of `hit=none (visible=34/90)` lines
     * burying the placement decisions it was collected to show. Only a
     * genuine TAP or long-press asks for the line, which is the only moment
     * "did this resolve to a badge, and if not what was on screen" is a
     * question anyone has.
     */
    verbose = false,
  ): string | null {
    if (this.labels.size === 0) {
      if (verbose) tapDebug(`pickBadgeAt: no badges (labels=${this.labels.size})`);
      return null;
    }
    const at = this.guiPoint(clientX, clientY);
    if (!at) return null;
    const { px, py, scaleX } = at;

    // Exact hit first, then two widening rings of samples around the tap
    // point so a slightly-off finger still lands — every sample uses the same
    // contains() truth, so the slop can never claim screen space the badge
    // doesn't visually own beyond that ring.
    //
    // The slop is DERIVED from the painted badge rather than fixed at 10px,
    // which is what lets the painted size shrink on a fine pointer without
    // the target shrinking with it: expand until the effective target reaches
    // --touch-min, and never below the 10px this always had. Measured, not
    // assumed, so it holds at any DPR, any entityIconScale and any zoom cap.
    // Same decoupling styles.css already applies to the HUD's icon buttons:
    // "the VISUAL size stays 32px and the TOUCH target is expanded to 44 …
    // which is what the accessibility guidance actually measures (the pointer
    // target area, not the painted pixels)".
    const paintedCssPx = this.metrics.badgeDiameterPx
      * this.iconUserScale * this.iconZoomScale;
    const slopCssPx = Math.max(this.metrics.tapSlopMinPx, (TOUCH_MIN_CSS_PX - paintedCssPx) / 2);
    const slop = slopCssPx * scaleX;
    // The ring OFFSETS are constant unit vectors, so they are a module
    // constant scaled at use rather than 17 fresh tuples per tap — and this
    // runs on every pointermove frame for the hover tooltip, not only on taps.
    for (let sIdx = 0; sIdx < TAP_RING_UNIT.length; sIdx += 2) {
      const r = sIdx === 0 ? 0 : (sIdx <= 16 ? slop * 0.5 : slop);
      const dx = TAP_RING_UNIT[sIdx] * r;
      const dy = TAP_RING_UNIT[sIdx + 1] * r;
      const hit = this.badgeContaining(px + dx, py + dy);
      if (hit) {
        if (verbose) {
          tapDebug(`pickBadgeAt(${px.toFixed(0)},${py.toFixed(0)}) hit=${hit} offset=${Math.hypot(dx, dy).toFixed(0)}px`);
        }
        return hit;
      }
    }
    if (verbose) {
      let visible = 0;
      for (const lbl of this.labels.values()) if (lbl.container.isVisible) visible++;
      tapDebug(`pickBadgeAt(${px.toFixed(0)},${py.toFixed(0)}) hit=none (visible=${visible}/${this.labels.size})`);
    }
    return null;
  }

  /** The visible badge (or its value pill) containing this render-space
   *  point, via the GUI's own transform-accurate Control.contains().
   *  Iterated newest-first: the GUI draws later-added controls on top, so
   *  when badges overlap the tap goes to the one the user actually sees.
   *
   *  Walks a cached reversed view rather than `[...this.labels].reverse()`.
   *  That copied the ENTIRE label map on every call — and pickBadgeAt calls
   *  this up to 17 times per tap, and once per animation frame while the mouse
   *  moves (hoverBadgeAt), so a 200-badge villa was copying 3,400 entries a
   *  frame just to hover. rebuildLabels is the only place this.labels is
   *  mutated, so that is the only place the cache has to be refreshed. */
  private badgeContaining(x: number, y: number): string | null {
    const list = this.labelsNewestFirst;
    for (let i = 0; i < list.length; i++) {
      const lbl = list[i][1];
      if (!lbl.container.isVisible) continue;
      if (lbl.badge.contains(x, y)) return list[i][0];
      if (lbl.valueWrap.isVisible && lbl.valueWrap.contains(x, y)) return list[i][0];
    }
    return null;
  }

  // ⚠️ `reading()` AND `badgeKind()` ARE GONE (2.496.245): this layer assembled
  // its own DeviceReading — its own alertStateFor lookup, its own linked set.
  // utils/deviceActivity.deviceLook / meshLookFor do both, through
  // `this.lookSource`, exactly as every panel and list does through the store.

  /** For a device-group PRIMARY, its value line joins its own reading with its members' (badgeValueText, where the
   *  join and its clamp are tested). A non-primary entity passes through unchanged, so this is a no-op for every
   *  ordinary single badge. Member states come from lastState, which apply() caches for hidden members too. */
  private groupedValue(entityId: string, primaryValue: string): string {
    const group = groupForPrimary(this.config.deviceGroups, entityId);
    if (!group) return primaryValue;
    const members: string[] = [];
    for (const member of group.memberEntityIds) {
      const st = this.lastState.get(member);
      if (!st) continue;
      members.push(compactValue(deviceTypeOf(member, this.mapping.get(member), this.config.entityMap[member]), st));
    }
    return groupValueText(primaryValue, members, this.metrics, this.isCardStyle());
  }

  /* ⚠️ `compactValue`, `formatSensorValue` AND `clampPill` ALL LIVE IN
   * `utils/entityValue.ts` — this class owns none of them.
   *
   * `compactValue` was the one that got away: it was COPIED there rather than
   * moved, and the private original kept serving every badge for the whole
   * time an oracle pinned the export. Two bodies, one pinned, and the pinned
   * one had no production caller at all — so the oracle could have gone green
   * through any change to the text the screen actually draws.
   *
   * They were private methods on this class, so the DOM panels could not reach
   * them and each wrote a reading its own way: the same 6570.989 W sensor read
   * "6.6 kW" on this badge and "6570.989 W" in the panel a tap opens. The rule
   * is unchanged — only its address is — and the badge passes the two flags
   * that were previously implicit here: hide a nominal status, clamp to 16
   * characters. A panel passes neither, because it has room and no ring. */


  // ---------------------------------------------------------------------------
  // Mesh visuals
  // ---------------------------------------------------------------------------

  private emissiveOf(mesh: AbstractMesh): ((c: Color3) => void) | null {
    const mat = mesh.material as Material | null;
    if (!mat) return null;
    if (mat instanceof PBRMaterial) return (c) => (mat.emissiveColor = c);
    if (mat instanceof StandardMaterial) return (c) => (mat.emissiveColor = c);
    return null;
  }

  /** Outline + translucent overlay while a climate device is running, in its window's status colour
   *  (meshLookFor's `outline`; owner, 2026-11-04: it was red beside a green "Cool"), cleared otherwise (`color` null):
   *  painted by the glow, where it wins over the blue "you can tap this" (clickableGlow.ts). */
  private applyClimateOutline(mesh: AbstractMesh, color: Color3 | null): void {
    this.glow.setStatusOutline(mesh, color);
  }

  private diffuseOf(mesh: AbstractMesh): ((c: Color3) => void) | null {
    const mat = mesh.material as Material | null;
    if (!mat) return null;
    if (mat instanceof StandardMaterial) return (c) => (mat.diffuseColor = c);
    if (mat instanceof PBRMaterial) return (c) => (mat.albedoColor = c);
    return null;
  }

  private applyToMesh(mesh: AbstractMesh, map: EntityMapping, state: HassEntity): void {
    const setEmissive = this.emissiveOf(mesh);
    const setDiffuse = this.diffuseOf(mesh);

    // What the mesh shows is utils/deviceActivity's meshLookFor — the SAME
    // classification the badge is painted from (device_class, in-between
    // states). Only the painting is here.
    const look = meshLookFor(state.entity_id, this.lookSource);
    // A device authored as POSE meshes (lock.foo__locked / __unlocked, a
    // door "__open"/"__closed") shows its state by which pose is visible
    // (applyMeshVariant); tinting or pulsing that same mesh on top is
    // redundant, and paints a real door leaf flat green/red. Checked against
    // THIS entity's registered poses, not a word list.
    const poseWord = extractVariantSuffix(mesh.name);
    const isPose = !!poseWord && !!this.meshVariants.get(state.entity_id)?.has(poseWord);

    switch (look.kind) {
      case "none":
        // Lights: BulbSet.show owns their whole look. Covers: never deformed
        // to fake motion — position is a whole-mesh SWAP between pre-posed
        // meshes (applyMeshVariant), an entity-level decision made in apply().
        break;

      case "tint": {
        if (isPose) break;
        // its window's status colour (meshLookFor): unavailable grey, never red — a lock that has lost contact
        // asserts no "unlocked" reading (see colors.ts)
        const c = STATUS_COLOR3[look.tone];
        setDiffuse?.(c);
        setEmissive?.(c.scale(look.tone === "unavailable" ? 0.25 : 0.2));
        // needs attention (jammed, a critical lock silent): it breathes, as its badge (colour code rule 5)
        if (look.tone === "warn") this.pulsing.set(mesh, { tone: c.scale(0.5), now: new Color3(0, 0, 0) });
        else this.pulsing.delete(mesh);
        break;
      }

      case "pulse":
        if (isPose) { this.pulsing.delete(mesh); break; }
        if (look.unavailable) {
          // An offline leak/smoke sensor must not look like a safe, monitored
          // one — flag it instead of going quiet.
          this.pulsing.delete(mesh);
          setEmissive?.(STATUS_COLOR3.unavailable.scale(0.4));
        } else if (look.on) {
          this.pulsing.set(mesh, { tone: STATUS_COLOR3[look.tone ?? "warn"], now: new Color3(0, 0, 0) });
        } else {
          this.pulsing.delete(mesh);
          setEmissive?.(Color3.Black());
        }
        break;

      case "glow":
        setEmissive?.(look.on ? STATUS_COLOR3[look.tone].scale(0.6) : Color3.Black());
        break;

      case "dark":
        // Fans read as on by spinning (updateFanSpin) — a glow was unwanted.
        // Sensors and climate are informational, and a geometry-less one falls
        // back to a placeholder sharing the lights' warm marker material,
        // whose baked glow must be overridden or it reads "lit like a light".
        setEmissive?.(Color3.Black());
        if (map.type === "climate") this.applyClimateOutline(mesh, look.outline ? STATUS_COLOR3[look.outline] : null);
        break;
    }
  }

  /** Where the urgent badges are in their breath now (animatePulse's clock): reduced motion, whole. */
  private breathAlpha(): number {
    if (this.reducedMotion?.matches ?? false) return 1;
    return BADGE_PULSE_MIN + (1 - BADGE_PULSE_MIN) * ((Math.sin(this.pulseT) + 1) / 2);
  }

  /** After a pass rebuilt a set of breathing pictures (a group card's cells, a room chip's counts): those no longer
   *  urgent are whole again, those still urgent keep their place in the breath. ⚠️ NEVER WHOLE FOR ONE FRAME (owner,
   *  2026-11-23: "the blinking icon is not really clean" in a group card, smooth on a lone badge): each pass set every
   *  one whole before sorting them again, so a cell mid-fade flashed full for a frame each time the cards were
   *  redrawn, about twice a second; a lone badge's breath was never reset. */
  private settleBreath(was: Set<Image>, now: Set<Image>): void {
    for (const img of was) if (!now.has(img)) img.alpha = 1;
    const a = this.breathAlpha();
    for (const img of now) img.alpha = a;
  }

  private animatePulse(dtMs: number): void {
    // reduced motion: an urgent badge stays whole (updateLabel), so it asks for no frame of its own
    const breathing = (this.urgentBadges.size > 0 || this.urgentChips.size > 0 || this.urgentCounts.size > 0)
      && !(this.reducedMotion?.matches ?? false);
    if (this.pulsing.size === 0 && !breathing && !this.beams.hasActive()) return;
    this.pulseT += (dtMs / 1000) * PULSE_RAD_PER_SEC;
    const intensity = (Math.sin(this.pulseT) + 1) / 2; // 0..1
    // Reused, not rebuilt (each pulse's own `now`): this runs every frame for as long as a sensor stays on, and
    // re-arms the render loop itself (below), so a `new Color3` here is a permanent allocation stream.
    for (const [mesh, p] of this.pulsing) {
      p.tone.scaleToRef(intensity, p.now);
      this.emissiveOf(mesh)?.(p.now);
    }
    this.beams.applyPulse(intensity);
    // the urgent badges breathe on the same clock, between whole and BADGE_PULSE_MIN (reduced motion: whole, still)
    for (const id of this.urgentBadges) {
      const lbl = this.labels.get(id);
      if (!lbl) { this.urgentBadges.delete(id); continue; }
      lbl.badge.alpha = breathing ? BADGE_PULSE_MIN + (1 - BADGE_PULSE_MIN) * intensity : 1;
    }
    for (const chip of this.urgentChips) chip.alpha = breathing ? BADGE_PULSE_MIN + (1 - BADGE_PULSE_MIN) * intensity : 1;
    for (const count of this.urgentCounts) count.alpha = breathing ? BADGE_PULSE_MIN + (1 - BADGE_PULSE_MIN) * intensity : 1;
    this.requestAnimationRender();
  }




}

/** A cover pose's place on the ground (EntityVisuals.coversOpen): metres, the scene's x and z. */
export interface CoverPoseExtent { id: string; word: string; floor: number | null; minX: number; maxX: number; minZ: number; maxZ: number }
/** One lamp's spot on the ground (EntityVisuals.lampSpots): metres, the scene's x and z; `r` its pool's reach, `s`
 *  its share of its fixture's light (a strip's pools share it). */
export interface LampSpot { id: string; floor: number | null; x: number; z: number; r: number; s: number }
/** A ceiling fan's circle on the ground (EntityVisuals.ceilingFansHidden): metres, the scene's x and z. */
export interface CeilingFanCircle { id: string; floor: number | null; x: number; z: number; r: number }
