// src/babylon/placementPass.ts
// ONE PLACEMENT PASS: which badges go into a card, which rooms become chips
// and why — the steps after the solver, for one layout pass:
//   * placeEntityGroups — seat each card, absorb the badges it covers, and
//     escalate a card with no seat to its rooms' chips;
//   * pairFocusedRoom — the focused room's own pairs and counts;
//   * settleChips — chips against badges and cards, to a fixpoint;
//   * dropEscalatedGroups — a group whose rooms were all chipped goes.
// Every room that becomes a chip says why (chipRoom).
//
// ⚠️ IT LIVED IN EntityVisuals AS SIX METHODS TALKING THROUGH EIGHT FIELDS,
// and about 25 releases (2.403–2.432) changed exactly these rules — "a device
// may only join a card it actually touches", "a dropped group releases its
// other rooms", "cards were seated in an order that carried no meaning" — with
// no test able to reach any of them. The state is this object's now, cleared
// by `begin`.
//
// ⚠️ DATA IN, PLACEMENTS OUT (2.496.216). It then reached back into the badge
// layer through TWELVE callbacks (PlacementHost: the room of a device, a card's
// arrangement, the projection, the chips…) while EntityVisuals sequenced its
// steps by hand and wrote its fields — a two-way seam about as wide as the
// code behind it, where ~28 of 60 EntityVisuals commits landed. Now the badge
// layer hands over ONE PlacementFrame of plain values per layout and calls
// `run`, which does the whole sequence — room names, the focus, the solve,
// cards, focused pairs, seating, chips — and returns what to draw. The card
// shape, the projection onto the glass and the chips' derivation are pure
// functions here that the badge layer calls too, so both sides measure one way.
// tests/oracles/placement_pass.mjs drives it with a frame of plain values.
//
// ⚠️ NO BABYLON HERE AT RUN TIME (owner, 2026-12-06: "in picture display mode, the same grouping as the 3D villa
// shall apply"). The villa pictures (components/canvas/pictureLayout) run THIS pass over their badges on a device
// that never downloads the 3D engine, so the camera reaches it as a plain projector (ScreenView: the 3D's from
// screenView.screenViewOf, the pictures' a top-down one) and every import below is plain code or a type.

import { roomKey, NO_ROOM_LABEL } from "@/config/roomKey";
import { deviceRoomLabel } from "@/config/devicePlace";
import type { LabelControls } from "./EntityVisuals";
import type { Category, EntityType } from "@/types/scene.types";
import { PHONE_MAX_CSS_WIDTH, SUMMARY_TEXT_OF_HEIGHT, type BadgeMetrics } from "./badgeMetrics";
import { atReferenceDepth, projectToView, type MeasureFrame, type ProjectedPoint } from "./badgeProjection";
import {
  mergeCollidingPiles, buildCliques, solvePlacement, createPlacementScratch,
  type PlacementItem, type DeferralBucket, type PlacementScratch, type PlacementStats,
} from "./badgePlacement";
import { channelEnabled } from "@/utils/tapDebug";
import { bucketRoomChips, chipBox, chipFolds, chipSlots, combineChips, drawnBox, type ChipMember, type RoomChip } from "./roomChips";
import { chipGrid, mapArea, placeChip, type PlaceBox, type ScreenRect } from "./chipPlace";
import { drawnThisPass } from "./badgeFrame";
import { RoomFocus } from "./roomFocus";
import { arrange, cardLift, gridCells, MAX_GRID_CHIPS, MAX_TOTAL_CHIPS, PHONE_MAX_GRID_CHIPS, type CardArrangement } from "./badgeCard";
import { badgeRank } from "./badgePriority";
import { onGlass, type GlassClearance } from "./badgeLayout";
import { mergeOverlapping } from "./boxMerge";
import { chipWidthPx, fitChipLabel, type ChipTextMetrics } from "./labelLayout";

/** The comparison key of the no-room bucket, normalised ONCE at module level —
 *  `roomOf` hands out the LABEL and every map here is keyed by `roomKey`, so
 *  the two must be related in exactly one place. See chipRoom, which refuses
 *  to chip it. */
const NO_ROOM_KEY = roomKey(NO_ROOM_LABEL);

/**
 * THE KILL SWITCH for 2.232.0's placement change.
 *
 * `"priority"` ranks a crowded pile and keeps the devices that matter as real
 * badges; `"legacy"` restores 2.231.0 exactly — any pile of two or more
 * summarises whole. One word, one rebuild, and the old behaviour is back,
 * which is the safety a subsystem with six failed rewrites behind it should
 * ship with when everything lands in a single release.
 *
 * The `as` is load-bearing: without it TypeScript narrows the constant to its
 * literal type and reports the other branch as unreachable under
 * `noUnusedLocals`, so the switch would stop compiling the moment it was
 * needed. Do not "clean it up".
 */
export const BADGE_PLACEMENT = "priority" as "priority" | "legacy";

/** The nearest a device is taken to be when the walk camera measures it at
 *  the reference depth (atReferenceDepth), in world units (metres): a device
 *  at the walker's feet would otherwise be flung to infinity. Half a metre is
 *  inside arm's reach — nothing is viewed from closer. */
const WALK_MIN_MEASURE_DIST = 0.5;

/**
 * How much of its own width a badge ICON may overlap a neighbour before the
 * two count as piled together.
 *
 * This is THE control over how large badges can get before a room summarises,
 * and there are only ever three ways to resolve two badges that want the same
 * pixels: let them overlap, move one, or merge them. Moving is ruled out (it
 * is the fan, removed in 2.159.0 — see the file header), so the choice is
 * between this number and how early the room chip appears. They are the same
 * dial read from two ends.
 *
 * Back to ZERO in 2.173.0, and it should stay there. It was raised to half a
 * width in 2.168.0 as the only lever available while badges were pinned to
 * their anchors — the size ceiling had to be bought from somewhere, and
 * overlap was all there was. 2.169.0 let badges move again, which buys the
 * same headroom without the cost, so the tolerance became a licence to
 * overlap that nothing needed. Reported, correctly, as badges sitting on top
 * of each other.
 */
export const GROUP_OVERLAP_ALLOW_WIDTHS = 0;
/*
 * ── ZERO SINCE 2.413.0: rules/RULES.md#badges-group-only-when-they-touch ──
 * An overlap the `?debug=place` check reports is a failure all the same
 * (rules/RULES.md#nothing-on-the-map-overlaps): fix where the pass measures,
 * never with a margin.
 *
 * What it means in practice, measured from the capture that prompted it: the
 * rule now fires when the visible gap drops under ~9% of a badge height (the
 * 2px legibility gap alone) instead of ~24%. The pair that triggered the
 * report — a corridor light and a bedroom curtain at `dy=85` against a need of
 * `89` — stays apart, because ink-to-ink they do not touch until 72.
 *
 * ── What the 15% was for, kept so nobody re-derives it ─────────────────────
 * Read as written, this is "how much of its own width a badge may overlap a
 * neighbour". A NEGATIVE value was the opposite request: reserve that much
 * MORE than the ink. It paid for the one approximation 2.287.0 bought its
 * correctness with, and the residual it covered was measured, not guessed:
 * one to five overlapping badge pairs out of twenty to thirty-four drawn, one
 * summary pair inside a narrow band of tilt, and one or two things over a room
 * chip. Those are the pairs that may now reappear, always in the direction of
 * the plane over-estimating separation, and always for objects further from
 * the camera than the zoom rung's reference depth.
 *
 * It pays for the one thing 2.287.0 bought its correctness with. Placement is
 * measured on an orthographic view plane at ONE pixels-per-world for the whole
 * scene; the renderer divides every drawn thing by its OWN depth. Two objects
 * further from the camera than the zoom rung's reference depth therefore draw
 * closer together than the plane predicted, by the ratio of those depths, and
 * nothing inside a position-invariant metric can know that ratio — knowing it
 * is precisely what "invariant to where the camera stands" forbids.
 *
 * So it is not an error to be removed, it is a bounded approximation to be
 * covered, and 15% is what the field numbers cost: after 2.291.0 the residual
 * was one to five overlapping badge pairs out of twenty to thirty-four drawn,
 * one summary pair inside a narrow band of tilt, and one or two things over a
 * room chip — small, and always in the direction of the plane over-estimating
 * separation. This buys all three at once because all three read `allow`.
 *
 * The cost is stated: everything merges very slightly earlier, so a crowded
 * corner reaches its summary card, and a summary reaches its room chip, at a
 * marginally wider zoom than before. That is the trade this dial has always
 * been — "how large badges can get before a room summarises" — and it is the
 * right side of it, because a badge that has merged is still reachable through
 * its card while a badge drawn under another one is not.
 *
 * ZERO restores the pre-2.292.0 geometry exactly.
 */

/**
 * Do room chips take part in the collision they were the answer to?
 *
 * Until 2.290.0 they did not, and the omission was invisible because it looks
 * like a completed cascade: a crowded room hands its badges to a chip, and the
 * chip is the tier of last resort, so nothing checks it against anything. But
 * `updateClusters` only ever tested chips against OTHER CHIPS. A chip sits at
 * its room's device centroid, which is nobody's badge position and nobody's
 * card position, and it is far wider than either — so a neighbouring room's
 * badge or summary lands on top of it routinely. That is the card sitting on
 * "Staircase" in the top-down screenshots.
 *
 * The resolution is the same one every other tier uses: the thing that can
 * escalate does. A drawn badge or a placed card overlapping a chip sends its
 * OWN room(s) to their own chip — never the other way round, because a chip is
 * already the last tier and has nowhere to go. Rooms are only ever added to
 * `roomClustered`, so the loop is monotone and terminates in at most one round
 * per room.
 *
 * Two spaces, deliberately, and this must not be "tidied up" into one:
 * chip-vs-chip MERGING stays in true perspective (it is cosmetic, post-hoc,
 * cannot feed back into the solve, and being exact there is free), while
 * chip-vs-badge/card ESCALATION uses the view plane, because it decides what
 * is drawn and must stay invariant to where the camera is standing.
 *
 * ⚠️ THAT SENTENCE WAS A LIE FROM 2.290.0 TO 2.298.0, and 2.299.0 is what
 * makes it true. Escalation did use the plane — for the chips' POSITIONS. But
 * the chips it was handed were the MERGED ones, and which chips exist, how
 * many there are and where each sits are all decided by the perspective merge
 * above. A camera-position-dependent computation therefore chose the obstacle
 * set for the one test that decides what is drawn, which is the exact property
 * six rewrites died protecting. Escalation now collides against the UNMERGED
 * per-room chips — one box per chipped room, at that room's own centroid, at
 * its own text width — and merging is applied afterwards, to the render set
 * only, where it genuinely is cosmetic and genuinely cannot feed back.
 *
 * The leak was not theoretical. Merging is a function of screen distance, so
 * zooming in SPLITS a merged pill, and the pieces do not stay where the pill
 * was: each drops onto its own room's centroid, which may be somewhere the
 * obstacle set previously had nothing at all. A room that had decluttered into
 * a summary card then collides with a chip that only just appeared under it,
 * escalates, and collapses back to a chip — one rung after it expanded. That
 * is the reported "Living Room goes chip → entities → chip → entities as I
 * zoom in", captured in sources/files/zoom_in.gif. Panning did the same thing
 * for the same reason and would have been reported as badges dancing again.
 *
 * Unmerged obstacles also restore monotonicity in ZOOM, which the merged set
 * could not have: each box is a fixed pixel size at a fixed world point, so a
 * higher rung strictly increases every separation, and `roomClustered` only
 * shrinks between rungs. Nothing that has expanded can re-collapse without the
 * view direction itself changing.
 *
 * `false` restores the pre-2.290.0 behaviour exactly. It is here because this
 * is the tier that spends chips, and how many chips is too many is a judgement
 * only a screenshot can make.
 */
const CHIP_COLLISION = true as boolean;

/**
 * ── THE GROUND AXIS, ON BOTH CAMERAS ─────────────────────────────────────
 * The one thing every box test on the glass shares: the horizontal distance.
 * `sz` is 0 under the orbit camera (projectToView zeroes it), so this is |dx|
 * there; on the walk camera sx and sz are across/along the heading — one
 * ground plane — and the distance has to be one number, or a test turns with
 * the walker (2.496.174). `conflicts` folds `sz` in the same way. Until
 * 2.496.187 `fits` used a 3-axis sphere on the walk camera and settleChips
 * dropped `sz` entirely: three rules for one question.
 */
export function groundOf(dx: number, dz: number): number {
  return Math.hypot(dx, dz);
}

/** "Living +2" — the room chip's own convention for "and others", so a card
 *  spanning rooms reads the same way whichever tier drew it. */
export function roomSpanLabel(primary: string, roomCount: number): string {
  return roomCount > 1 ? `${primary} +${roomCount - 1}` : primary;
}

/** What the pass reads of a badge's controls: its kind (badgeRank) and, for the
 *  `seat` log only, whether its value shows. The 3D hands its LabelControls; the
 *  villa pictures, which draw no Babylon control, hand these alone. */
export interface PassBadgeKind {
  type: EntityType;
  category: Category;
  valueWrap?: { isVisible: boolean };
}

/** A badge that survived the per-entity culls (category / floor / enabled),
 *  with BOTH its world-space anchor and its projected screen position. */
export interface ShownLabel<L extends PassBadgeKind = LabelControls> {
  id: string;
  lbl: L;
  /** Projected screen position of the anchor, in render pixels. */
  x: number;
  y: number;
  /** World-space anchor position. `wy` (mounting HEIGHT) counts as much as the
   *  ground axes: an anchor sits just above its own geometry
   *  (buildLabelAnchors), so a ceiling fan's is ~2.7m up while a table lamp's
   *  is barely off the floor. Kept because two things genuinely need a world
   *  position — quantisedPixelsPerWorldUnit's distance to the camera, and
   *  solveRoomZoomRadius's framing — and because it is what the projection
   *  projects. */
  wx: number;
  wy: number;
  wz: number;
  /** The height a walker's line of sight aims at: the DEVICE's centre, below its anchor (occlusionSweep `ty`). */
  ty?: number;
  /** Where the badge's BOX IS DRAWN on this pass's view plane, in GUI pixels —
   *  THE input to grouping. The anchor projected (see badgeProjection for why
   *  the decision is made in this plane rather than in world space or in true
   *  perspective) and then lifted by the badge's own `cy`, because a badge
   *  hangs above its anchor by an amount that differs between badges. Written
   *  by placementItems, the one place the projection happens. */
  sx: number;
  sy: number;
  sz: number;
  /** Anchor is in front of the camera, i.e. has a valid screen position at
   *  all. Purely a RENDER gate — deliberately not an input to grouping. */
  inFront: boolean;
  /** A wall (or slab, or shell) stands between the walking camera's eye and
   *  this anchor. First-person only, and — like `inFront`, and for the same
   *  reason — purely a RENDER gate: an occluded badge still takes part in
   *  grouping, so walking around a room can never change how it is presented.
   *  Always false in overview, where the whole villa is deliberately seen at
   *  once and through its own walls. */
  occluded: boolean;
}

/** A shown badge as the pass reads it (any controls carrying a PassBadgeKind). */
type Shown = ShownLabel<PassBadgeKind>;

/** An entity group decided this frame, before it has been checked for
 *  clearance and given controls. */
export interface PendingEntityGroup {
  /** Stable identity across frames: room + the lowest entity id in the pile.
   *  Membership is a pure function of world positions and quantised zoom, so
   *  the same pile yields the same key on every device and every frame. */
  key: string;
  /** The room's name as it will be PRINTED (raw, from HA), carrying the room
   *  chip's own "+N" suffix when the group straddles a boundary — see
   *  badgePlacement's DeferralBucket.rooms for why it now can. */
  room: string;
  /** Every room the group covers, as Map keys — see EntityVisuals.roomClustered
   *  for why the printable and the key form are carried separately rather than
   *  derived at each use. A group that cannot be placed escalates ALL of them,
   *  because all-or-nothing per room is what makes a chip readable. */
  roomKeys: string[];
  members: number[];
  /** The members' world centroid — the ONLY stored position. The card RENDERS
   *  here (linkWithMesh on a node at this point). */
  wx: number; wy: number; wz: number;
  /** The same point, projected into this pass's plane. DERIVED from wx/wy/wz by
   *  the same projection every badge uses, never accumulated in parallel: the
   *  projection is affine, so the plane centroid of the members IS the
   *  projection of their world centroid, and that identity is what makes "the
   *  card is measured where it is drawn" a fact rather than a discipline. */
  sx: number; sy: number; sz: number;
  /**
   * How many device pictograms this group asks to draw. Never 0: every group
   * reaching the renderer has at least two members, and `gridCells` stopped
   * refusing in 2.363.0.
   *
   * The card is an integer number of badge boxes on each axis (see
   * babylon/badgeCard), so every cell's tap zone is exactly the box of the
   * badge it stands in for. Decided where the group is made and never revoked:
   * the size is not a clearance decision. It was once, and because clearance
   * depends on the quantised ZOOM the same pair drew as a full-size card at one
   * rung and a half-scale one at the next — one situation, two objects, which
   * is not a distinction anybody reading a floor plan can act on.
   *
   * `badgeCard.gridCells` is the cap, applied by the layout itself rather than
   * trusted to this field: a card is one badge per column, so an unbounded
   * count is an unbounded card.
   */
  grid: number;
  /**
   * Made inside the FOCUSED room (see pairFocusedRoom), not by the main solve.
   *
   * It skips the clearance test and can never escalate a room to its chip:
   * it stands in for two badges that were already being drawn on top of each
   * other, so refusing it would put back the very overlap it exists to
   * remove, and chipping the room the user just asked to see would break the
   * one promise the focus makes.
   */
  focused: boolean;
}

/** A summary's sizes: the card or chip height, its text, its count pill. */
export interface SummaryMetrics { size: number; font: number; countSize: number; countFont: number }

/**
 * How big a summary is drawn: EXACTLY the size of the badges it replaces — the
 * style's badge height (`card`: the card style's, else the classic badge's) and
 * its own fraction of that for the text (SUMMARY_TEXT_OF_HEIGHT), the count pill
 * the metrics' fractions of those. One function for the 3D villa
 * (EntityVisuals.summaryMetrics, which says why) and the villa pictures.
 */
export function summaryMetricsOf(m: BadgeMetrics, card: boolean): SummaryMetrics {
  const size = card ? m.cardHeightPx : m.badgeDiameterPx;
  const font = Math.round(size * SUMMARY_TEXT_OF_HEIGHT);
  return { size, font, countSize: Math.round(size * m.countPillFraction), countFont: Math.round(font * m.countFontFraction) };
}

/** Cells per CARD on a screen `cssWidth` CSS px wide: a phone's cards are pairs
 *  (PHONE_MAX_GRID_CHIPS), every other screen's 2x2s. 0 (no width yet): not a
 *  phone. */
export function perCardCapFor(cssWidth: number): number {
  return cssWidth > 0 && cssWidth <= PHONE_MAX_CSS_WIDTH ? PHONE_MAX_GRID_CHIPS : MAX_GRID_CHIPS;
}

/** What a card's SHAPE depends on. */
export interface CardShapeInput {
  metrics: BadgeMetrics;
  summary: SummaryMetrics;
  /** Cells per card row on this screen (a phone's cards are pairs). */
  perCardCap: number;
}

/** A card of `cells` badges: its rows and size (badgeCard.arrange). */
export function cardOf(f: CardShapeInput, cells: number, max = MAX_TOTAL_CHIPS, maxWidth = 0): CardArrangement {
  return arrange(
    Math.max(1, cells), f.summary.size,
    f.metrics.cardIconFraction, f.metrics.minGapPx, max, maxWidth,
    f.perCardCap);
}

// ── HOW MUCH FITS ON THIS SCREEN (2.496.287) ────────────────────────────────
// Derived inside EntityVisuals (5,700 lines) behind a hand-written cache, so
// every oracle handed the pass FIXED caps (cardBudget 10_000, cellCap 6) and
// the "how many cells fit" loop never ran in a test; `drawableMax` was written
// twice (the renderer's invariant checker and the solver's call). Pure here.

/** The widest a chip or a card may be drawn, in arrangement units: `fraction`
 *  of the render width, divided back through the scale the renderer
 *  multiplies by (the device-pixel ratio cancels). 0 before there is a screen. */
export function viewportBudget(renderWidth: number, scale: number, fraction: number): number {
  return scale > 0 && renderWidth > 0 ? (renderWidth * fraction) / scale : 0;
}

/** ONE answer to "how many cells fit on this screen", MEASURED: the card the
 *  layout would draw (cardOf) must be inside `budget`. Down to 2 and no
 *  further: a pair card is two badge boxes, which fits any screen this app
 *  runs on, and keeps the "a group of two is ALWAYS the full-size card"
 *  promise the one-pass placement rests on. No screen yet (budget 0): `max`. */
export function cellCapFor(shape: CardShapeInput, budget: number, max = MAX_TOTAL_CHIPS): number {
  let cells = max;
  if (budget > 0) while (cells > 2 && cardOf(shape, cells, max).width > budget) cells--;
  return cells;
}

/**
 * The largest bucket the renderer can actually draw as a card showing every
 * one of its devices — the solver's `drawableMax`, and the renderer's own
 * invariant check: ONE function, so the two cannot disagree. A bare
 * MAX_TOTAL_CHIPS (badge units, screen-blind) used to be handed to the solver,
 * which kept buckets the renderer then refused and drew as a count badge.
 * Camera-invariant: render width and scale do not move with the camera.
 */
export function drawableMaxOf(cellCap: number): number {
  return Math.min(MAX_TOTAL_CHIPS, cellCap);
}

/** How many cells a group's card may hold: a focused room's whole pile, else
 *  the ordinary ceiling (see MAX_TOTAL_CHIPS). */
export function cellMax(g: PendingEntityGroup): number {
  return g.focused ? Math.max(1, g.grid) : MAX_TOTAL_CHIPS;
}

/** The cells a group's card actually draws for `memberCount` members. */
export function drawnCells(g: PendingEntityGroup, memberCount: number): number {
  return gridCells(Math.min(g.grid, memberCount), cellMax(g));
}

/** A group's card as drawn. EVERY arrangement is handed the width budget, not
 *  just a focused one: with the count digit gone, wrapping is the only answer
 *  to "too wide", and adapting the shape always has an answer. */
export function layoutOf(f: CardShapeInput & { cardBudget: number }, g: PendingEntityGroup, memberCount: number): CardArrangement {
  return cardOf(f, drawnCells(g, memberCount), cellMax(g), f.cardBudget);
}

/** A device's room LABEL: its resolved room, else the no-room bucket — devicePlace's, the one clean-up. */
export function roomOfEntity(rooms: Readonly<Record<string, string | undefined>>, entityId: string): string {
  return deviceRoomLabel(rooms, entityId);
}

/** A card's members in reading order: by badge rank, then by id. Sorts in place. */
export function sortCardMembers(shown: readonly Shown[], members: number[]): number[] {
  return members.sort((x, y) => {
    const a = shown[x], b = shown[y];
    const ra = badgeRank(a.lbl.type, a.lbl.category);
    const rb = badgeRank(b.lbl.type, b.lbl.category);
    return ra !== rb ? ra - rb : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

/** Where a world point is MEASURED: on the walk camera, moved onto the rung's
 *  reference depth around the eye (atReferenceDepth); otherwise itself. */
export function measuredAt(
  c: { refDepth?: number; eye?: { x: number; y: number; z: number } },
  x: number, y: number, z: number, out: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  if (!c.eye || !(c.refDepth && c.refDepth > 0)) { out.x = x; out.y = y; out.z = z; return out; }
  return atReferenceDepth(c.eye, c.refDepth, WALK_MIN_MEASURE_DIST, x, y, z, out);
}

/** Scratch for the projection helpers — one per caller, reused per frame. */
interface GlassScratch { measure: { x: number; y: number; z: number }; proj: ProjectedPoint }
export function glassScratch(): GlassScratch {
  return { measure: { x: 0, y: 0, z: 0 }, proj: { px: 0, py: 0, pz: 0, pd: 0 } };
}

/** A world point on this pass's glass, in pixels — measured where it is DRAWN
 *  from the walker's eye, as the badges are (measuredAt). */
export function planeOf(
  clearance: MeasureFrame, x: number, y: number, z: number, scratch: GlassScratch,
): { sx: number; sy: number; sz: number } {
  const m = measuredAt(clearance, x, y, z, scratch.measure);
  const p = projectToView(clearance.basis, m.x, m.y, m.z, scratch.proj);
  const k = clearance.pxPerWorld;
  return { sx: p.px * k, sy: p.py * k, sz: p.pz * k };
}

/** A pass's clearance: the glass, plus the solver's gap. */
export type PassClearance = GlassClearance & { gap: number };

/** A pooled placement item before it is filled in (built twice until 2.496.263). */
function blankItem(): PlacementItem {
  return { sx: 0, sy: 0, sz: 0, reach: 0, reachY: 0, rank: 0, sortKey: "", category: "", room: "", exempt: false };
}

/** The solver's input: every shown badge on the glass, with its rank, room and
 *  whether it is exempt (its room is focused). Fills `pool`, and stamps each
 *  badge's glass position (s.sx/sy/sz) for the steps after the solve. */
export function placementItems(
  shown: Shown[], boxes: readonly { halfW: number; halfH: number; cy: number }[],
  clearance: GlassClearance, rooms: Readonly<Record<string, string | undefined>>,
  focusRooms: ReadonlySet<string>, pool: PlacementItem[], scratch: GlassScratch,
): PlacementItem[] {
  for (let i = 0; i < shown.length; i++) {
    const s = shown[i];
    let it = pool[i];
    if (!it) {
      it = blankItem();
      pool[i] = it;
    }
    const m = measuredAt(clearance, s.wx, s.wy, s.wz, scratch.measure);
    onGlass(clearance, m.x, m.y, m.z, boxes[i], scratch.proj, it);
    s.sx = it.sx; s.sy = it.sy; s.sz = it.sz;
    it.rank = badgeRank(s.lbl.type, s.lbl.category);
    it.sortKey = s.id;
    it.category = s.lbl.category;
    it.room = roomKey(roomOfEntity(rooms, s.id));
    it.exempt = focusRooms.has(it.room);
  }
  pool.length = shown.length;
  return pool;
}

/**
 * The camera as the chips and cards are put on the screen with it: a world
 * point projected to render px (`z` in [0, 1] in front of the camera), and the
 * viewport in the same px. Plain on purpose: the 3D villa's comes from its
 * scene (screenView.screenViewOf, true perspective), the villa pictures' is a
 * top-down orthographic one, and neither brings the 3D engine into this file.
 * `project` may return the same scratch object each call: read it at once.
 */
export interface ScreenView {
  project(x: number, y: number, z: number): { x: number; y: number; z: number };
  vp: { x: number; y: number; width: number; height: number };
}

/** What the chips are made of this frame, and how they are measured. */
export interface ChipFrame {
  /** Every shown badge as a chip member: its room, anchor and kind. */
  members: readonly ChipMember[];
  /** The camera, to put a chip on the screen; null without one. */
  view: ScreenView | null;
  text: ChipTextMetrics;
  /** How wide a chip may be drawn, in chipWidthPx's units. */
  budget: number;
  /** What the HUD lays over the map (its bars and rail), render px on the
   *  canvas: a chip is drawn clear of them (chipPlace.mapArea). Absent: none. */
  cover?: readonly ScreenRect[];
  /** The roomKey of the chip a person opened (its `+N` pill), drawn with every
   *  line; null or absent: every chip folded. */
  open?: string | null;
}

/** EVERYTHING one pass reads about its frame — values, never a way back into
 *  the badge layer. EntityVisuals builds one per layout (placementFrame). */
export interface PlacementFrame extends CardShapeInput {
  /** entity id → resolved room label (empty or absent: the no-room bucket). */
  rooms: Readonly<Record<string, string | undefined>>;
  focus: RoomFocus;
  /** Rooms never grouped this frame: the focused ones (a tap), and in the walk view the room the walker stands in
   *  (owner, 2026-10-08: standing in Bedroom 2, its badges showed as the "Bedroom 2 (3)" chip — nothing told the
   *  badge layer which room the walker was in). Only `focus.rooms` hides the OTHER rooms (suppressOthers). */
  exempt: ReadonlySet<string>;
  /** The badges' drawn scale (effectiveScale). */
  scale: number;
  /** The widest a card may be drawn, in arrangement units. */
  cardBudget: number;
  /** The most cells a card may have on this screen (cardCellCap). */
  cellCap: number;
  chips: ChipFrame;
}

/** What a pass decided: the cards to draw (in place, pooled), the chips, and
 *  the solver's own counts. Which badges are drawn is `drawnBadge`. */
export interface PassResult {
  pending: PendingEntityGroup[];
  chips: RoomChip[];
  solved: PlacementStats | null;
}

export class PlacementPass {
  /** This pass's frame — set by `begin`. */
  private f!: PlacementFrame;
  private readonly glass = glassScratch();
  private readonly items: PlacementItem[] = [];
  private readonly scratch: PlacementScratch = createPlacementScratch();
  private readonly pending: PendingEntityGroup[] = [];

  /**
   * THE LAYOUT PASS, whole: from the shown badges to what is drawn. The ORDER
   * of the tiers is the rule here — room names, the focus's chips, the solve,
   * cards from its buckets, the focused room's own pairs, seating, and chips
   * last (a chip can send a neighbour's badge or card to its own room's chip,
   * so every visibility flag has to be this pass's final answer).
   */
  run(
    frame: PlacementFrame,
    shown: Shown[],
    boxes: { halfW: number; halfH: number; cy: number }[],
    clearance: PassClearance | null,
    /** Keep the focused room's neighbours chipped (RoomFocus.step). */
    suppressOthers: boolean,
  ): PassResult {
    // A new pass: the last one's chips, cards, reasons and counters go.
    this.begin(frame);
    for (const s2 of shown) {
      const raw = roomOfEntity(frame.rooms, s2.id);
      const k = roomKey(raw);
      // Smallest spelling wins, so a chip's label cannot depend on which badge
      // of the room happened to be projected first.
      const seen = this.roomDisplay.get(k);
      if (seen === undefined || raw < seen) this.roomDisplay.set(k, raw);
    }

    // ── A FOCUSED ROOM GETS THE SCREEN TO ITSELF (2.368.0) ─────────────────
    // Every room except the focused one(s) is chipped up front, and everything
    // else follows from the existing tiers rather than from a new code path:
    // the focused room's badges are `exempt` (never in a pile), every other
    // room is clustered (so the visibility rule hides its badges), a group of
    // those badges is dropped by dropEscalatedGroups, and each of those rooms
    // still draws its CHIP — named, counted and tappable. Only while the camera
    // is still at the zoom the focus was granted at (RoomFocus.step).
    if (suppressOthers) {
      for (const k of this.roomDisplay.keys()) {
        if (!frame.focus.rooms.has(k)) this.chipRoom(k, "focus");
      }
    }

    const pending = this.pending;
    pending.length = 0;
    let solved: PlacementStats | null = null;
    if (clearance) {
      const items = placementItems(shown, boxes, clearance, frame.rooms, frame.exempt, this.items, this.glass);
      const result = solvePlacement(
        items, clearance.gap, BADGE_PLACEMENT, this.scratch,
        drawableMaxOf(frame.cellCap),
      );
      solved = result.stats;
      // ── Every PAIR the solver formed, with the numbers behind it ─────────
      // A group of TWO is the case a person can check by eye ("those two are
      // not touching"), so it is the case the log has to be able to answer.
      // Gated on the channel that PRINTS it: `seat` is muted by default, and
      // this loop would otherwise build a string per pair nobody sees.
      if (channelEnabled("seat")) {
        for (let b = 0; b < result.bucketCount; b++) {
          const bk = result.buckets[b];
          if (bk.members.length !== 2) continue;
          const [ia, ib] = bk.members;
          const A = items[ia], B = items[ib];
          const dx = Math.hypot(B.sx - A.sx, B.sz - A.sz), dy = Math.abs(B.sy - A.sy);
          const needX = A.reach + B.reach + clearance.gap;
          const needY = A.reachY + B.reachY + clearance.gap;
          this.seatLog.push(
            `pair ${shown[ia].id} + ${shown[ib].id}`
            + ` dx=${dx.toFixed(0)}/${needX.toFixed(0)} dy=${dy.toFixed(0)}/${needY.toFixed(0)}`
            + ` halfW=${A.reach.toFixed(0)},${B.reach.toFixed(0)}`
            + ` halfH=${A.reachY.toFixed(0)},${B.reachY.toFixed(0)}`
            + ` pill=${shown[ia].lbl.valueWrap?.isVisible ? "y" : "n"}`
            + `${shown[ib].lbl.valueWrap?.isVisible ? "y" : "n"}`);
        }
      }
      for (const room of result.chipRooms) this.chipRoom(room, "solver");
      this.groupsFromBuckets(shown, result.buckets, result.bucketCount, clearance, pending);
      this.pairFocusedRoom(shown, items, clearance, pending);
      // Placed only after every bucket is known: a group's clearance is
      // measured against the badges that were ACCEPTED.
      this.placeEntityGroups(shown, boxes, pending, clearance);
    }
    const chips = this.settleChips(shown, boxes, pending, clearance);
    return { pending, chips, solved };
  }

  /** A new pass: forget the last one's chips, cards and counters, and take
   *  `frame` (kept from the last pass when omitted — a rebuild's reset). */
  begin(frame?: PlacementFrame): void {
    if (frame) this.f = frame;
    this.roomClustered.clear();
    this.chipWhyCount.clear();
    this.chipRefusedNoRoom = 0;
    this.roomDisplay.clear();
    this.entityGrouped.clear();
    this.focusPairs = 0;
    this.absorbed = 0;
  }

  /** `?debug` only: badges pulled into a summary because they were underneath
   *  it (see the absorb phase in placeEntityGroups). */
  absorbed = 0;

  /** Summaries made inside the focused room — pair cards and counts alike
   *  (see pairFocusedRoom). One per pile, so this is also "how many piles the
   *  focused room had", which is the number worth watching: it should be small
   *  after the zoom solver has framed the room. */
  focusPairs = 0;

  /**
   * Why each room became a chip, keyed by reason.
   *
   * ⚠️ `chipWhy` reported THREE reasons while TEN call sites could chip a room,
   * so a field capture read `undrawable=0 degenerate=0 focus=0` beside
   * `chips=8` — a zero that meant "not measured", not "did not happen", and it
   * pointed every reader at the solver when the solver had chipped nothing.
   * That is this project's own instruments-never-skip rule broken in its own
   * telemetry. Every write to `roomClustered` now goes through `chipRoom` and
   * states a reason, so the totals reconcile with `chips=` by construction.
   *
   * Counted on the FALSE→TRUE transition only: a room chipped by one rule and
   * re-set by a later one is one chip, not two, and the point of these numbers
   * is to add up to the chips actually drawn.
   */
  chipWhyCount = new Map<string, number>();

  /** How many times a chip was REFUSED for naming the no-room bucket — see
   *  chipRoom. Deliberately not in `chipWhyCount`: that map holds reasons a chip
   *  EXISTS, and `total=` sums it against `chips=`. */
  chipRefusedNoRoom = 0;

  /** Solver input for the focused room's own pass — see pairFocusedRoom. */
  focusItems: PlacementItem[] = [];

  /** shown-index per focusItems slot, pooled: this runs per frame while a room
   *  is focused, and the steady state should allocate nothing. */
  focusIdx: number[] = [];

  /** Which rooms are showing their cluster chip instead of individual badges.
   *  Recomputed from scratch every frame by cullLabels — deliberately NOT
   *  carried over as state: grouping is a pure function of world positions
   *  and zoom now, and the previous frame's answer must never influence this
   *  one (that path-dependence was the "stays grouped when I slide back"
   *  bug — see the grouping thresholds' comment). Kept as a field only so
   *  updateClusters and pickClusterAt can read the current frame's result. */
  /**
   * Rooms summarised into a chip this frame.
   *
   * Per ROOM, deliberately: when a room collapses it takes ALL of its badges
   * with it. 2.166.0 briefly clustered per PILE instead — a chip swallowed
   * only the devices that actually overlapped and left the room's other
   * badges in place, the way a map clusters markers. It is a defensible model
   * and it was rejected: a room that is half chip and half loose badges asks
   * the user to work out which of its devices the chip stands for, and a
   * count that covers some of a room but not the rest is not a fact anyone
   * can use. All-or-nothing per room is the readable contract — the chip
   * means "this room, summarised", every time.
   *
   * Keyed by roomKey(), never the raw name. It used to be the raw name while
   * roomShownCount and the one-room test next to it already used roomKey(),
   * and rooms come from HA Area names whose casing and padding are whatever
   * HA has — so "Master Bedroom" and "master bedroom " counted as ONE room
   * for the denominator and TWO for this flag. That combination can collapse
   * one spelling and leave the other's badges drawn: a half-chip, half-badges
   * room, which is exactly the state the paragraph above says must never
   * exist. Per CLAUDE.md the key is a Map key only; every displayed name
   * stays the raw one (see roomDisplay).
   */
  roomClustered = new Map<string, boolean>();

  /** roomKey() → the raw room name to PRINT for it. The lexicographically
   *  smallest spelling seen in the current pass, so two casings of one room
   *  cannot make a chip's label flip between frames. */
  roomDisplay = new Map<string, string>();

  /** Entity ids currently standing behind an entity group, so cullLabels'
   *  visibility pass hides them exactly like a room-clustered badge. */
  entityGrouped = new Set<string>();

  /** This pass's `seat` detail, flushed by logPlacement on a real change. */
  seatLog: string[] = [];

  /**
   * THE one writer for `roomClustered` — a room may not become a chip without
   * saying which rule did it. See chipWhyCount for what that is worth.
   */
  chipRoom(key: string, why: string): void {
    // ⚠️ THE NO-ROOM BUCKET IS NOT A ROOM, AND MUST NEVER DRAW A CHIP (2.440.0).
    //
    // `roomOf` falls back to NO_ROOM_LABEL ("Other") for any entity whose room
    // is unknown — no HA Area, and no drawn polygon containing it. That bucket
    // is a legitimate thing to LIST (the Cockpit and the group panel both sort
    // it last on purpose), but on the map a chip is a claim: "this room,
    // summarised, tap it to see inside". There is no Other room in the villa,
    // so the chip names a place that does not exist and puts it at the
    // centroid of devices that have nothing to do with each other.
    //
    // Refused HERE because this is the one writer of `roomClustered` (2.403.0),
    // so one guard covers every tier that can chip — solver, seating, focus,
    // chip-vs-badge, chip-vs-card. Its members keep their individual badges;
    // they can still form summary CARDS, which are per-PILE and make no claim
    // about rooms, and nothing hides them, so the orphan invariant is
    // unaffected.
    //
    // Counted, never silently dropped: `noroom=` in chipWhy is how many rooms'
    // worth of chipping this guard turned down, so the guard cannot become
    // invisible the way the ten unnamed chip sites were before 2.403.0.
    if (key === NO_ROOM_KEY) {
      // ⚠️ ITS OWN COUNTER, NOT chipWhyCount. That map is the list of REASONS A
      // CHIP EXISTS and `total=` sums it to reconcile against `chips=` — a
      // refusal in there would inflate the total above the chips drawn and make
      // the one field that audits this tier stop adding up. Counted separately,
      // printed separately, labelled as a refusal.
      this.chipRefusedNoRoom += 1;
      return;
    }
    if (this.roomClustered.get(key)) return;
    this.roomClustered.set(key, true);
    this.chipWhyCount.set(why, (this.chipWhyCount.get(why) ?? 0) + 1);
  }

  /**
   * Decide which pending entity groups may actually be drawn, and drop the
   * rest to their room's chip.
   *
   * A group badge is a badge: it has to clear everything a badge has to clear,
   * or it is just a new way to draw two things on top of each other — the
   * exact failure the whole subsystem exists to prevent. It is checked against
   * the three things that can be in its way, all in WORLD space against the
   * quantised zoom, like every other decision here:
   *
   *   * badges that were ACCEPTED — every one of them is at its own anchor,
   *     because nothing in this file moves a badge, so the anchor is the
   *     position to test and there is no seat to look up;
   *   * other groups, in a fixed order so each pair meets exactly once.
   *
   * The centroid being inside the pile's own hull makes a collision unlikely
   * but not impossible — a point interior to a hull can sit closer to an
   * outside badge than any vertex does — so it is checked rather than assumed.
   *
   * Mutates `this.entityGrouped` (which badges hide) and `this.roomClustered`
   * (which rooms escalate), and prunes `pending` in place to what survived.
   */
  placeEntityGroups(
    shown: Shown[],
    boxes: { halfW: number; halfH: number; cy: number }[],
    pending: PendingEntityGroup[],
    /** This pass's own clearance — passed in rather than re-derived, so the
     *  absorb sweep re-projects a moved centroid through exactly the basis and
     *  rung the members were projected with. */
    clearance: MeasureFrame,
  ): void {
    if (pending.length === 0) return;
    const pxPerWorld = clearance.pxPerWorld;
    const scale = this.f.scale;
    if (pxPerWorld <= 0) {
      // No usable projection this frame — fall back to the tier that needs
      // none rather than drawing groups at unverified positions.
      for (const g of pending) for (const k of g.roomKeys) this.chipRoom(k, "noproj");
      pending.length = 0;
      return;
    }
    const gapPx = this.f.metrics.minGapPx * scale;
    const allow = 1 - GROUP_OVERLAP_ALLOW_WIDTHS;
    // Everything below compares PIXELS to PIXELS. Groups and badges alike
    // arrive already projected onto this pass's view plane (see
    // badgeProjection), which is the space both of these comparisons — a
    // summary against a badge, a summary against another summary — are
    // actually asking about: what overlaps ON SCREEN.
    // ── DELIBERATELY NOT CONVERGED with the other box tests ────────────────
    // `|dx| < needX && |dy| < needY` also appears in badgePlacement's
    // `conflicts` and `mergeCollidingPiles`, in settleChips' `clears`, and in
    // the placement guard's `hits`. A /dry-audit weighed folding them into one
    // helper and the answer is no: the shared part is ONE line, while
    // everything that can actually drift — which half-extents, whose gap —
    // is per tier and cannot be shared.
    // The along-view residual is NOT per tier: it folds in through `groundOf`
    // at every instance, the one piece that is shared. `hits` must stay separate
    // outright: it is the GUARD, and measures ink on ink in true perspective
    // with no gap and no tolerance, the opposite of every other instance by
    // design. Recorded so the next audit re-reads this rather than re-deciding.
    // A group is drawn at the badge scale and at the badge size (see
    // summaryMetrics), so this measures it with the same numbers the renderer
    // uses — no second scale to keep in step. There used to be one: the group
    // was floored at CLUSTER_MIN_SCALE while badges took the 0.7 far-zoom cap,
    // which made a summary bigger than the badges it replaced AND forced this
    // method to reason in a scale of its own. Both went together.
    /**
     * The plane Y where the card's INK actually is: its anchor lifted by half
     * its OWN height, exactly as updateEntityGroups sets linkOffsetYInPixels.
     *
     * Two cards of different heights are lifted by different amounts, so a test
     * that compared their ANCHORS was measuring points up to half a card apart
     * from where the ink is. Circumscribed discs at the anchors are no defence:
     * shifting one box relative to the other closes the gap the discs were
     * counting on, and 2.287.0's counters found real pairs doing it — up to
     * five at once on a phone, against a promise `fits` makes absolutely.
     *
     * Same rule as the badge's `cy` (see placementItems): measure the card
     * where it is drawn.
     */
    const cardCentreY = (g: PendingEntityGroup) => {
      const lay = layoutOf(this.f, g, g.members.length);
      return g.sy - cardLift(lay, scale);
    };
    /** A group is measured at the box it is actually DRAWN at — the file's
     *  oldest rule — as separate half-width and half-height, never a radius
     *  (see the boxes-not-discs block in `fits`): against other groups, against
     *  badges in `fits`, and in the absorb sweep, ONE box for all three.
     *
     *  ⚠️ AGAINST BADGES IT WAS ONE BADGE'S BOX (to 2.496.551), and absorb took
     *  only badges inside the card's INSCRIBED square: a badge beside a wide card
     *  was neither refused nor absorbed, so the card stood drawn over it — a
     *  pair card covering most of a power reading's badge (owner's phone
     *  screenshot, 2026-10-27). The self-check counted it as "under a card's
     *  overhang (allowed)"; nothing overlaps (rules/RULES.md#nothing-on-the-map-overlaps). */
    const groupBox = (g: PendingEntityGroup): { hw: number; hh: number } => {
      const lay = layoutOf(this.f, g, g.members.length);
      return { hw: (lay.width / 2) * scale * allow, hh: (lay.height / 2) * scale * allow };
    };

    // Fixed order (the key is stable and total), so which of two conflicting
    // groups survives never depends on the order the solver emitted them in.
    // Byte order, not localeCompare: collation is environment-dependent, and
    // two clients must resolve the same conflict the same way.
    pending.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const placed: PendingEntityGroup[] = [];
    /**
     * Does this group clear every drawn badge, and every OTHER placed group, at
     * whatever width `g.pair` currently asks for?
     *
     * `others` is passed rather than closed over because this runs in two
     * passes and they need different sets — see below.
     */
    const focus = this.f.exempt;
    // ── WHY a seat was refused, in pixels (the `seat` debug channel) ───────
    // `fits` is a boolean, and a boolean cannot answer "they are not even
    // touching". This records the blocker and the per-axis SHORTFALL — how
    // many pixels short of the required clearance the pair actually was — so a
    // refusal can be read as a measurement instead of a verdict. Written only
    // on the refusing comparison, so it costs one string per refusal and
    // nothing at all when nothing is refused.
    let why = "";
    const shortfall = (dx: number, needX: number, dy: number, needY: number) =>
      `dx=${dx.toFixed(0)}/${needX.toFixed(0)}(-${(needX - dx).toFixed(0)})`
      + ` dy=${dy.toFixed(0)}/${needY.toFixed(0)}(-${(needY - dy).toFixed(0)})`;
    const fits = (g: PendingEntityGroup, others: PendingEntityGroup[]): boolean => {
      // ── A SUMMARY CLEARS EVERY BADGE AND EVERY SUMMARY, AT ITS DRAWN BOX ─
      // Against badges too (2.496.552): the card's whole box, not one badge's.
      // This used to be one badge's box, on the reasoning that gating a card's
      // EXISTENCE on its full box would send groups to their room's chip. It
      // does not, because absorb below now takes every badge the card's whole
      // box would cover: such a badge becomes a cell of the card before this
      // runs, so a badge can still never refuse a card (the absorb box
      // contains this one on every axis) — it is either clear of the drawn
      // card or inside it. Nothing is left drawn underneath.
      const mine = groupBox(g);
      for (let j = 0; j < shown.length; j++) {
        // Only badges that are actually DRAWN can be in the way, and a drawn
        // badge is always at its own anchor because nothing here moves one —
        // so the anchor is the position to test and there is no seat to look
        // up. A badge already behind this or another summary is not on screen;
        // testing it anyway made one room's chip push another room's group to
        // a chip it never needed, an escalation cascade driven by geometry
        // nobody could see. Safe to read both here: every solver decision is
        // final by the time this runs.
        //
        // A FOCUSED room's badge DOES stand in the way (2.496.553): it used to
        // block nobody, so another room's card stood on it. The focused room's
        // devices outrank the rest of the map (badgePlacement.focusContacts);
        // absorb still never takes one (canBlock), so a card on one is refused
        // and its rooms go to their chips. A focused CARD is not this card's
        // concern here: focused cards skip `fits`, the `others` loop below.
        if (!this.drawnBadge(shown[j].id)) continue;
        // The SAME rule as everywhere else on the glass since 2.406.0: boxes,
        // per axis, not a radius against a scalar distance — a radius judged a
        // wide badge's vertical clearance by its width. `ground` is the
        // horizontal axis on BOTH cameras (see groundOf).
        const dx = groundOf(g.sx - shown[j].sx, g.sz - shown[j].sz);
        const dy = Math.abs(cardCentreY(g) - shown[j].sy);
        const needX = mine.hw + boxes[j].halfW * allow + gapPx;
        const needY = mine.hh + boxes[j].halfH * allow + gapPx;
        if (dx < needX && dy < needY) {
          why = `badge ${shown[j].id} ${shortfall(dx, needX, dy, needY)}`;
          return false;
        }
      }
      for (const o of others) {
        if (o === g) continue;
        // A focused pair blocks nobody, exactly as the badges it replaces did
        // not (see PlacementItem.exempt). The focus is a deliberate, temporary
        // state and it does not get to renegotiate the rest of the map.
        if (o.focused) continue;
        // ── BOXES, NOT DISCS — the correction the CHIP tier already made ────
        // The card's CIRCUMSCRIBED radius, `hypot(width, height) / 2`, was
        // what this used to measure. Comparing two of those against a scalar distance is a
        // disc test, and CLAUDE.md already records why that is wrong one tier
        // down — "a chip is a wide short pill, so a circumscribed disc would
        // chip half the villa, and since 2.287.0 the plane's axes ARE the
        // screen's axes so an exact axis-aligned test is finally expressible".
        // Cards are wide short pills too: the field capture that prompted this
        // carried `cards=2x3,4x2`, and a 4x2 card's circumscribed radius is
        // 2.2x its own half-height, so two of them one above the other were
        // refused while their ink cleared easily.
        //
        // The consequence was not one card: a refusal escalates EVERY room the
        // group covered, and dropEscalatedGroups then takes every group
        // touching those rooms to a fixpoint — so a handful of false refusals
        // collapse the whole villa at one zoom step. That is the reported
        // "entities group too soon", recorded in sources/files/group.mov, where
        // a room showing a readable 2x2 card with space around it becomes a
        // "Master Bedroom 6" chip on the next rung.
        //
        // A box test can only refuse LESS than the disc that contains it, so
        // the promise this function makes absolutely — two summaries never
        // overlap — is preserved exactly and merely stops being approximated
        // from the conservative side.
        //
        // The walk camera used to keep a 3-axis SPHERE here while the absorb
        // sweep and `conflicts` measured a cylinder (ground distance against
        // width, height against height). Two rules for one question: a badge
        // in the gap between them was refused by `fits` and absorbed by
        // nobody, so its card's rooms went to their chip (2.496.187).
        const theirs = groupBox(o);
        const dx = groundOf(g.sx - o.sx, g.sz - o.sz);
        const dy = Math.abs(cardCentreY(g) - cardCentreY(o));
        const needX = mine.hw + theirs.hw + gapPx;
        const needY = mine.hh + theirs.hh + gapPx;
        if (dx < needX && dy < needY) {
          why = `card ${o.key}(${o.members.length}) ${shortfall(dx, needX, dy, needY)}`;
          return false;
        }
      }
      return true;
    };

    // ── ONE PASS. THE WIDTH IS NOT A DECISION ANY MORE ────────────────────
    // A group of two is ALWAYS the full-size card, so there is nothing to
    // upgrade and nothing to decline: one situation, one appearance, one
    // behaviour, everywhere on the map.
    //
    // Two earlier shapes of this are worth remembering, because both were
    // attempts to have it both ways. 2.256.0 asked for the wide card and
    // settled for a smaller one per group, in key order — which let an early
    // group's upgrade demote a later one. 2.257.0 fixed the unfairness with a
    // seat-then-upgrade pass, and 2.259.0 made the fallback a half-scale card
    // rather than a digit. What none of them fixed is that the SAME situation
    // then drew as two visibly different objects depending on how crowded its
    // corner of the villa happened to be, which is not a distinction anybody
    // reading a floor plan can act on. Reported exactly that way, with both
    // forms on screen at once.

    // ── ABSORB: NOTHING IS LEFT DRAWN UNDERNEATH A SUMMARY ───────────────
    // The bug this closes, in full, because it is not obvious and it survived
    // a long time: for a pile of CO-LOCATED devices the solver accepts the
    // highest-ranked one — still drawn, at its own anchor — and defers the
    // rest. The card for those losers is drawn at THEIR centroid, which for a
    // co-located pile is the same world point as the badge still drawn there.
    // `fits` then measured `d = 0` against a requirement in fixed pixels, so
    // `0 < requirement` held at EVERY zoom rung and the card was always
    // refused, escalating the room to its chip.
    //
    // That is why zooming right in on such a room never decluttered it. Two
    // points at the same place project to the same place at any zoom; no rung
    // could ever satisfy the test. Every OTHER refusal in `fits` is a real
    // separation that grows as the camera closes in, which is the behaviour
    // people expect and were not getting.
    //
    // So: a summary swallows the drawn badges that lie inside its own ink,
    // and only those: every badge its whole DRAWN box (groupBox) would cover,
    // since 2.496.552 — it used to be its inscribed square only, which left the
    // card's ends drawn over a neighbour (see groupBox). It is the same reasoning as the
    // solver's lone-deferral pull-back — a summary standing on top of a device
    // it does not represent is a lie — applied at the one place that knows how
    // big the summary is actually drawn.
    //
    // Batched per round, then the centroid is recomputed, then swept again:
    // absorbing one at a time would move the centroid mid-round and make the
    // result depend on which candidate was visited first. Membership only ever
    // grows, so this cannot oscillate; the round bound is belt and braces.
    let absorbed = 0;
    for (const g of pending) {
      // Focused groups already take whole piles and skip `fits`, so they have
      // no badge of their own left to sit on — and eating a NEIGHBOURING
      // pile's focused badge is the one thing the focus forbids.
      if (g.focused) continue;
      for (let round = 0; round <= shown.length; round++) {
        const box = groupBox(g);
        const inkY = cardCentreY(g);
        const take: number[] = [];
        for (let j = 0; j < shown.length; j++) {
          if (!this.canBlock(shown[j].id, focus)) continue;
          // ── BOX vs BOX, ON EACH AXIS ─────────────────────────────────
          // Burial is a question about two rectangles of ink, and it has to be
          // tested as one. Two earlier shapes of this were both wrong in the
          // same direction and each left the counter non-zero:
          //
          //   the badge's CENTRE against a disc (pre-2.289.0) — a badge
          //   straddling the ink's edge, centre just outside and half of it
          //   inside, was absorbed by nobody: outside this sweep, and inside
          //   the ring `fits` starts refusing at;
          //
          //   the badge's centre against a disc GROWN by the badge's radius
          //   (2.289.0) — better, but a disc still cannot reach the corners of
          //   a square. `cardInk` in assertPlacementInvariants is the square
          //   INSCRIBED in the card, so its corners stand 41% further out than
          //   any disc of the same half-side, and a badge sitting in one was
          //   still drawn half under the ink. That is the 1–4 the counter kept
          //   reporting on both machines after 2.289.0.
          //
          // So: the same axis-aligned test the assertion uses, against the same
          // square, grown per axis by the badge's own half-extents. Expressible
          // for the same reason the chip test is (see CHIP_COLLISION): since
          // 2.287.0 the plane's axes ARE the screen's axes, so "do these two
          // rectangles overlap" is an exact question here, not one a radius has
          // to stand in for.
          //
          // `sz` is the walk camera's depth residual and is identically 0 under
          // the orbit camera, so keeping it as a third axis leaves first person
          // separating down a corridor exactly as it did.
          //
          // ── THE `+ gapPx` IS WHAT MAKES A BADGE UNABLE TO REFUSE A CARD ──
          // Without it this stops exactly `gapPx` short of the box `fits`
          // starts refusing at (`vsBadge + halfW + gapPx`), and an earlier
          // comment here called that annulus "the right amount of nothing".
          // It is not nothing: a badge landing in that 2 CSS px band is
          // neither absorbed nor clear, so its card is refused and EVERY room
          // that card covered goes to its chip. A phone capture caught it three
          // times in one zoom-in — `seat REFUSED … blocked by badge … dx=59/63`
          // against the card's OWN pile-mate, chipping that room at rung 483
          // when 456 and 542 either side of it drew every device. That is the
          // non-monotone chip → entities → chip the tier may not have.
          //
          // With the gap included, the absorb box strictly CONTAINS the refusal
          // box on every axis (the same card box `groupBox` on both sides, the
          // badge's box unscaled here and scaled by `allow <= 1` there),
          // so the two regions are one region and the outcome is total: a drawn
          // badge is either clear of a summary or a cell inside it. A
          // `seat REFUSED … blocked by badge` line is therefore now an
          // invariant violation, not a measurement.
          const dx = groundOf(g.sx - shown[j].sx, g.sz - shown[j].sz);
          const dy = Math.abs(inkY - shown[j].sy);
          // ⚠️ THE WALK CAMERA'S TWO GROUND AXES ARE ONE DISTANCE (2.496.174).
          // `sz` is 0 under the orbit camera, so this was the exact box test
          // there; on the walk camera sx and sz are across/along the HEADING,
          // and testing them separately made a SQUARE on the floor that turned
          // with the walker — measured on the villa's model as a card taking
          // in a device at 0°/90°/180°/270° and not in between. Ground
          // distance against width, as `conflicts` has always done.
          if (dx < box.hw + boxes[j].halfW + gapPx
            && dy < box.hh + boxes[j].halfH + gapPx) take.push(j);
        }
        if (take.length === 0) break;
        for (const j of take) {
          g.members.push(j);
          // Claimed immediately, before any `fits` runs — otherwise the badge
          // blocks its own group, and a second group in key order could claim
          // it as well.
          this.entityGrouped.add(shown[j].id);
          const rk = roomKey(roomOfEntity(this.f.rooms, shown[j].id));
          if (!g.roomKeys.includes(rk)) g.roomKeys.push(rk);
        }
        absorbed += take.length;
        // Everything the card reads about itself has to move with its
        // membership. Miss any one of these and the absorbed device is in the
        // group, hidden as a badge, and NOT drawn as a cell — invisible and
        // untappable, which is worse than the overlap this is fixing.
        sortCardMembers(shown, g.members);
        // The RAW membership — `gridCells` decides what that draws as. This
        // line shipped as the truncating one: absorb is the only producer that
        // can push a group past the card's capacity, and clamping there would
        // have drawn six of seven devices and left the seventh hidden with no
        // cell to tap.
        g.grid = g.members.length;
        g.roomKeys.sort();
        const primary = this.roomDisplay.get(g.roomKeys[0]) ?? g.roomKeys[0];
        g.room = roomSpanLabel(primary, g.roomKeys.length);
        let wx = 0, wy = 0, wz = 0;
        for (const i of g.members) { wx += shown[i].wx; wy += shown[i].wy; wz += shown[i].wz; }
        g.wx = wx / g.members.length;
        g.wy = wy / g.members.length;
        g.wz = wz / g.members.length;
        // Re-derived, in the same statement as the centroid it comes from.
        // Accumulating plane coordinates separately here is the drift bug in
        // embryo, because absorb runs in ROUNDS.
        const q = planeOf(clearance, g.wx, g.wy, g.wz, this.glass);
        g.sx = q.sx; g.sy = q.sy; g.sz = q.sz;
      }

      // ── THE TWO COUNT-BADGE TIERS ARE GONE, AND THEY WERE UNREACHABLE ──
      // `strays` (2.294.0 — "a count must stand where its devices are", born of
      // a badge reading "50" in the middle of the villa) and `wholeroom` (a
      // count covering every badge its room shows IS the room, so defer to the
      // chip, which at least says which room) both guarded the same thing: a
      // summary that draws a NUMBER instead of its devices.
      //
      // 2.363.0 deleted that summary. Since then `drawnCells` cannot return
      // less than two for any group that reaches here, so neither branch could
      // fire — found by /dry-audit sweeping "everything that still expects a
      // COUNT", the predicate that also turned up PHONE_MAX_TOTAL_CHIPS.
      //
      // Removed rather than left as dead insurance because each owned a
      // `chipWhy` REASON, and an unreachable reason is worse than no reason: it
      // prints as absent, which reads as "measured, did not happen" instead of
      // "cannot happen". This session already lost four captures to a counter
      // read that way.
      //
      // The proof, so a future member-pruning change knows what it would break:
      // badgePlacement step 7 kills every bucket under two members before the
      // caller sees it (`dead[b] = 1`, compacted at the `live` sweep);
      // pairFocusedRoom skips piles under two; absorb only ever grows; and
      // dropEscalatedGroups either keeps two or splices the group out. Restore
      // BOTH branches if any of those four stops holding.
    }
    this.absorbed = absorbed;

    // ── SEATING ORDER IS A CHOICE, AND IT WAS BEING MADE AT RANDOM ─────────
    // This is a greedy fill: a card seated early occupies space a later card
    // then cannot have, so which cards survive depends on the order they are
    // tried. That order used to be `pending`'s, which is bucket order, which
    // 2.366.0 established is inherited from the caller's item order — i.e. it
    // carried no meaning at all.
    //
    // It is worth getting right because a refusal is not cheap: a card that
    // cannot be seated hands EVERY room it covers to that room's chip, which
    // hides those rooms' badges too, including ones the solver had already
    // accepted and which were nowhere near the crowding. A `?debug` capture at
    // one zoom rung showed 14 cards built, 4 seated, and 7 rooms chipped as a
    // result — 30 badges accepted by the solver, 9 actually drawn.
    //
    // So the cost of refusing a card is measured in DEVICES, and the biggest
    // groups are the ones worth seating first. Focused groups go ahead of
    // everything (they are seated unconditionally anyway, and their space has
    // to be reserved before anyone else claims it), then member count
    // descending, then `key` — which is `grp|<pileKey>`, already unique and
    // stable, so this is a total order and introduces no new order dependence
    // of the kind 2.366.0 removed.
    const seating = pending.slice().sort((a, b) =>
      (a.focused === b.focused ? 0 : a.focused ? -1 : 1)
      || b.members.length - a.members.length
      || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    for (const g of seating) {
      // A FOCUSED pair is seated unconditionally. It stands in for two badges
      // that the room exemption was already drawing on top of each other, so a
      // refusal would restore the exact overlap it exists to remove — and it
      // can never escalate the focused room to its chip, which would break the
      // one promise tapping a room makes.
      if (g.focused) { placed.push(g); continue; }
      if (!fits(g, placed)) {
        // Nowhere to stand: this is room-level crowding after all. EVERY room
        // the group covered escalates, not just its primary one — a group that
        // straddles a boundary and then fails to place cannot leave half its
        // members behind a chip and half loose.
        //
        // ⚠️ THIS IS THE AMPLIFIER, and the `seat` channel exists to size it.
        // A field capture showed three refusals here turning into seven chipped
        // rooms and thirteen lost cards across ONE 5.9% zoom step, while the
        // solver's own verdict barely moved (25 accepted -> 23). So the number
        // that matters is not whether a refusal is correct but how far it
        // travels: each line names the blocker and the per-axis shortfall, and
        // the CASCADE lines below name every room dragged along after it.
        if (channelEnabled("seat")) {
          // `box` vs `wasSpread` is the question the user actually asked: the
          // MEMBERS were grouped because their badge boxes collided, but what
          // gets seated is a CARD, and a card can be LARGER than the cluster it
          // stands for (a 4-cell card is 2x2 badge boxes; four badges that
          // merely touched occupied far less). If box >> wasSpread, the card
          // manufactured the collision that refused it.
          const bx = groupBox(g);
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          for (const m of g.members) {
            minX = Math.min(minX, shown[m].sx); maxX = Math.max(maxX, shown[m].sx);
            minY = Math.min(minY, shown[m].sy); maxY = Math.max(maxY, shown[m].sy);
          }
          this.seatLog.push(
            `seat REFUSED ${g.key} n=${g.members.length}`
            + ` card=${(bx.hw * 2).toFixed(0)}x${(bx.hh * 2).toFixed(0)}`
            + ` members spanned ${(maxX - minX).toFixed(0)}x${(maxY - minY).toFixed(0)}`
            + ` rooms=[${g.roomKeys.join("|")}] -> chips those rooms; blocked by ${why}`);
        }
        for (const k of g.roomKeys) this.chipRoom(k, "noseat");
        continue;
      }
      placed.push(g);
    }
    this.dropEscalatedGroups(placed, shown);
    pending.length = 0;
    for (const g of placed) pending.push(g);
  }

  /**
   * ── A DROPPED GROUP TAKES EVERY ROOM IT COVERED WITH IT ──────────────
   * A group whose room was escalated by a LATER pile must not also draw: the
   * chip already covers its members, and two renderings of the same content
   * is how a viewer learns to distrust both.
   *
   * But dropping it is only half the move. This used to claim "the chip hides
   * every badge in the room regardless, so nothing ends up hidden with
   * nothing in its place", and that is true only of a SINGLE-ROOM group. A
   * group straddling a boundary has members in a room that did not chip, and
   * they stay marked in `entityGrouped` — hidden, with no summary and no
   * chip. Invisible AND untappable, and the field log said so on nearly every
   * pass: `PLACEMENT: N badge(s) hidden with no summary and no chip`.
   *
   * So it escalates all of its rooms, exactly as the `!fits` branch does for
   * the same reason. That costs chips — the honest price of not losing a
   * device — and it has to run to a FIXPOINT, because escalating a room can
   * drop a group that was already past in the sweep, whose own rooms then have
   * to go too. Bounded: every round drops at least one group.
   *
   * Extracted in 2.290.0 because CHIP_COLLISION escalates rooms from OUTSIDE
   * this method and must settle the groups the same way. Writing a second
   * escalation path is how the orphan bug in the paragraph above got made in
   * the first place; there is one.
   *
   * Prunes `placed` IN PLACE.
   */
  dropEscalatedGroups(placed: PendingEntityGroup[], shown: Shown[]): void {
    for (let round = 0; round <= placed.length; round++) {
      let dropped = false;
      for (let i = placed.length - 1; i >= 0; i--) {
        const g = placed[i];
        // The focused room is never chipped by its own pass, and another
        // room's escalation must not take its card down either.
        if (g.focused) continue;
        if (!g.roomKeys.some((k) => this.roomClustered.get(k))) continue;
        // ── A LOST ROOM RELEASES THE OTHERS; IT NO LONGER CHIPS THEM ────────
        // This used to chip EVERY room the group covered, and that made a
        // cross-room group a BRIDGE a single refusal walks the villa across.
        // Measured, from the field capture that prompted this — ONE refusal in
        // the living room:
        //     drop camera.<door>_cam             -> ALSO chips [outdoor]
        //     drop binary_sensor.motion1        -> ALSO chips [staircase]
        //     drop fan.<terrace>_fan            -> ALSO chips [patio 1f]
        //     drop binary_sensor.motion0        -> ALSO chips [master bathroom]
        // Five rooms chipped because ONE card in a sixth had nowhere to stand.
        // No device in `outdoor` was crowded; it lost its badges because a
        // group it shared with the living room was tidied away.
        //
        // The reason it chipped them was real and is preserved differently:
        // those members stay marked in `entityGrouped`, so dropping the group
        // without a plan leaves them hidden with no summary and no chip — the
        // orphan bug this method was extracted to prevent. But chipping their
        // room was never the only answer to that, merely the loudest. The
        // members whose OWN room did not chip are RELEASED instead: the
        // partners that crowded them are behind a chip now and off the glass,
        // so the honest thing is to draw them at their own anchors again.
        //
        // Two or more survivors keep their card (pruned, so it SHRINKS — the
        // strictly safer direction for a seating test that already passed);
        // one survivor draws as a badge; none drops silently. Nothing is
        // orphaned in any branch, and no room is chipped here at all, so the
        // bridge is cut rather than narrowed. Termination is now trivial:
        // `roomClustered` gains nothing in this method, so one pass suffices.
        const keep: number[] = [];
        for (const m of g.members) {
          if (!this.roomClustered.get(roomKey(roomOfEntity(this.f.rooms, shown[m].id)))) keep.push(m);
        }
        if (channelEnabled("seat") && keep.length) {
          this.seatLog.push(
            `seat RELEASE ${g.key} n=${g.members.length}`
            + ` (room ${g.roomKeys.filter((k) => this.roomClustered.get(k)).join("|")} chipped)`
            + ` -> ${keep.length >= 2 ? `card keeps ${keep.length}` : "1 badge redrawn"}`
            + `, chips nothing`);
        }
        if (keep.length >= 2) {
          // Survives as a smaller card. Its rooms are by construction the
          // un-chipped ones, so it cannot be re-entered on a later round.
          g.members = keep;
          // `grid` moves WITH the membership. It was left stale here, and only
          // two coincidences hid it: every reader takes `min(g.grid, length)`,
          // and `cellMax`'s `g.grid` arm is focused-only while a focused group
          // never reaches this method. Neither is a rule, so neither is a
          // guarantee — absorb already updates the pair together, and so does
          // this. (/dry-audit)
          g.grid = keep.length;
          g.roomKeys = [...new Set(keep.map((m) => roomKey(roomOfEntity(this.f.rooms, shown[m].id))))].sort();
          continue;
        }
        for (const m of keep) this.entityGrouped.delete(shown[m].id);
        placed.splice(i, 1);
        dropped = true;
      }
      if (!dropped) break;
    }
  }

  /**
   * Is this badge still DRAWN once placement has decided — not taken into a
   * card, not behind its room's chip? THE predicate: the renderer's
   * visibility and every "only a drawn badge can be in the way" test read it.
   * It was written out five times, three of them as two lines that had to be
   * kept in the same order. (`inFront` and `occluded` are render gates on top
   * of it, and deliberately not part of it — see ShownLabel.)
   */
  drawnBadge(id: string): boolean {
    return !this.entityGrouped.has(id) && !this.roomClustered.get(roomKey(roomOfEntity(this.f.rooms, id)));
  }

  /** Can this badge stand in a summary's way? Only if it is DRAWN (drawnBadge)
   *  and not in a FOCUSED room — a focused room's badge blocks nobody
   *  (PlacementItem.exempt's contract). Both summary loops asked the two
   *  questions in turn, each written out (2.496.263). */
  private canBlock(id: string, focus: ReadonlySet<string>): boolean {
    return this.drawnBadge(id) && !focus.has(roomKey(roomOfEntity(this.f.rooms, id)));
  }

  /**
   * The solver's deferral buckets, as cards to seat. Every member leaves the
   * badge tier (`entityGrouped`); the card stands at the members' WORLD
   * centroid and is projected by this pass's own frame, never accumulated in
   * the plane alongside it (see PendingEntityGroup.sx). Appends to `out`.
   */
  groupsFromBuckets(
    shown: Shown[], buckets: readonly DeferralBucket[], count: number,
    clearance: MeasureFrame, out: PendingEntityGroup[],
  ): void {
    for (let b = 0; b < count; b++) {
      const bucket = buckets[b];
      let wx = 0, wy = 0, wz = 0;
      for (const i of bucket.members) {
        wx += shown[i].wx; wy += shown[i].wy; wz += shown[i].wz;
        this.entityGrouped.add(shown[i].id);
      }
      const n = bucket.members.length;
      out.push({
        // Keyed by the PILE alone. It was `room|pileKey`, which was stable only
        // while a bucket's room was — and a bucket's room can change (a
        // cross-room pile loses a member and becomes single-room), which would
        // have rebuilt the group's GUI controls mid-zoom and flickered.
        // pileKey is the pile's lowest entity_id, so it is already unique.
        key: `grp|${bucket.pileKey}`,
        room: roomSpanLabel(this.roomDisplay.get(bucket.room) ?? bucket.room, bucket.rooms.length),
        roomKeys: bucket.rooms.slice(),
        // Indices into `shown`, which lives exactly as long as this pass —
        // copied because placeEntityGroups may drop a group and the pooled
        // bucket is about to be reused. Sorted into the cell order a card
        // draws them in; see sortCardMembers for why that is not the order
        // the solver hands them over in.
        members: sortCardMembers(shown, bucket.members.slice()),
        wx: wx / n, wy: wy / n, wz: wz / n,
        ...planeOf(clearance, wx / n, wy / n, wz / n, this.glass),
        // Every device, always: `gridCells` turns an over-cap ask into the
        // count badge itself, so no producer restates the cap.
        grid: n,
        focused: false,
      });
    }
  }

  /**
   * Pair up the FOCUSED room's own overlapping badges.
   *
   * ── The gap this closes ───────────────────────────────────────────────────
   * Tapping a room grants it an exemption: its badges are accepted
   * unconditionally and are never counted as blockers, because "tap a room,
   * see its devices" is a promise the layout is not allowed to renegotiate,
   * and two devices at ONE point are separated by no zoom that exists. So the
   * zoom solver frames the room, and anything genuinely co-located inside it —
   * a ceiling fan, its own light, the sensor clipped to the same mount — draws
   * stacked.
   *
   * Stacked is where the promise quietly stops being kept. `badgeContaining`
   * returns the TOPMOST control containing the point, so a badge completely
   * covered by another cannot be tapped at all: the device is on screen and
   * unreachable, which is a worse answer than the chip the exemption exists to
   * avoid.
   *
   * A pair card fixes exactly that and nothing else. It shows both
   * pictograms, in their own colours and their own live states, and gives each
   * a tap target — so the room's devices are MORE visible and MORE reachable
   * than the stack was, which is the promise, kept properly.
   *
   * ── Why it is a second pass rather than a change to the first ────────────
   * The exemption is a property of the MAIN pass and has to stay one: a
   * focused badge must not block anybody, and letting exempt items into that
   * graph would make them blockers. So this runs over the focused room alone,
   * with the exemption dropped so its badges are compared with each other, and
   * with the SAME overlap predicate (`conflicts`) and the SAME canonical order
   * the rest of the subsystem uses. Nothing about the main result changes and
   * badgePlacement is untouched.
   */
  pairFocusedRoom(
    shown: Shown[],
    items: readonly PlacementItem[],
    clearance: MeasureFrame & { gap: number },
    pending: PendingEntityGroup[],
  ): void {
    const focus = this.f.exempt;
    if (focus.size === 0) return;
    // Indices into `shown`, so a strip's members map straight back.
    const idx = this.focusIdx;
    idx.length = 0;
    const sub = this.focusItems;
    for (let i = 0; i < items.length; i++) {
      if (!focus.has(items[i].room)) continue;
      const src = items[i];
      let it = sub[idx.length];
      if (!it) {
        it = blankItem();
        sub[idx.length] = it;
      }
      it.sx = src.sx; it.sy = src.sy; it.sz = src.sz;
      // ⚠️ reachY TOO, AND ITS ABSENCE WAS THE BUG (2.429.0). This copied every
      // field of the item EXCEPT reachY, so the pooled 0 it was constructed
      // with survived into `conflicts` — and reachY is the entire VERTICAL half
      // of the collision rule. needY collapsed from
      // `halfH_a + halfH_b + gap` to the centre floor alone (since removed):
      // 24 render px demanded where 50 is drawn, at icon 1.00x/css 1.00.
      //
      // The axis it broke is the one that matters most here. badgeProjection
      // SUMS world height (at cos tilt) and depth (at sin tilt) onto the
      // screen's VERTICAL, so two devices at one floor spot at different
      // heights — a ceiling fan and the floor lamp under it, a "..._top" light
      // and the "..._bottom" LED on the same fitting — separate almost entirely
      // in Y. Those are exactly the pairs this failed to pair, so they drew
      // stacked while horizontally-offset pairs (whose `reach` was correct)
      // paired fine. Reported from a screenshot as entities overlapping, with
      // the right guess attached: "some assets are on the floor and others
      // higher on the wall, and the collision algorithm is failing".
      //
      // That is also why `PLACEMENT: N overlapping pair(s) inside the FOCUSED
      // room` was never zero — the counter measures with the REAL boxes while
      // the pairing decided with a flat 0, so the two could not agree.
      it.reach = src.reach; it.reachY = src.reachY; it.rank = src.rank;
      it.sortKey = src.sortKey; it.category = src.category; it.room = src.room;
      it.exempt = false;
      idx.push(i);
    }
    sub.length = idx.length;
    if (idx.length < 2) return;

    // ── MUTUAL overlap, not TRANSITIVE reachability ──────────────────────
    // The predicate is the same one every other tier uses. What changed is how
    // a set is built out of it.
    //
    // Union-find answers "is there a CHAIN of overlaps from A to B", and inside
    // one room that is almost always yes: A touches B, B touches C, and eleven
    // badges strung across a living room collapse into a single component
    // whose members mostly do not overlap each other at all. Tapping the room
    // then produced one summary reading `11` — the opposite of the promise the
    // focus makes, and the third time this exact chain has bitten (2.261.0
    // painted the same component as a card the width of the screen; capping
    // the card turned it into this digit instead of fixing it).
    //
    // A group here is therefore a CLIQUE: every member overlaps every other
    // member. That is the honest reading of "these cannot be drawn separately",
    // and it is what makes the card's claim true — the devices it hides really
    // were all on top of one another. A chain breaks into the several small
    // groups it always was, and everything else stays a badge of its own.
    //
    // Greedy, in the canonical (rank, entity_id) order every other decision
    // here uses, so the result depends on nothing but geometry and rank. Capped
    // at what a card can DRAW, so a clique never becomes a count: a group that
    // cannot show its devices is not an answer to "show me this room's
    // devices". ⚠️ That is a property of the CLIQUES only — the card-vs-card
    // merge below can still take a pile past the cap, deliberately; see it for
    // the trade.
    //
    // One room's badges, so the plain O(n^2) sweep is cheaper than any index.
    // `sub` is indexed locally; `sortCardMembers` speaks in `shown` indices.
    // Going through it rather than repeating its comparator is the point — one
    // definition of "the canonical order", shared with the card renderer.
    const local = new Map<number, number>();
    for (let k = 0; k < idx.length; k++) local.set(idx[k], k);
    const order = sortCardMembers(shown, idx.slice())
      .map((i) => local.get(i) as number);
    // The clique build lives in badgePlacement.buildCliques — pure, and
    // testable for the property that actually broke here: a clique whose
    // members are valid but SPREAD draws its card at a centroid none of them
    // is near. Candidates are offered nearest-first with category as the
    // tiebreak; `order` still seeds and still breaks every remaining tie.
    // ⚠️ cardCellCap(), NOT the raw MAX_TOTAL_CHIPS — the one MEASURED answer
    // to "how many cells fit on this screen", which the solver's own
    // `drawableMax` has always come through. This was a third answer: it built
    // cliques of 6 on a narrow phone while cardCellCap allowed fewer, so a
    // tapped room could produce a card the renderer could not draw in full.
    // Found by /dry-audit against `drawableMax`.
    const piles = buildCliques(
      sub, order, clearance.gap, this.f.cellCap);

    // ── …and then the CARDS must clear each other ─────────────────────────
    // The cliques above are built from where the BADGES are. What gets drawn
    // is a CARD, and a card is far bigger than the badge it replaces — a 2x2
    // is two badge boxes wide and two tall. So two cliques whose badges never
    // touched can produce two cards that sit right on top of each other, which
    // is what a tapped room actually looked like: a stack of overlapping white
    // boxes where the promise was "your devices, side by side".
    //
    // Nothing here moves; that rule is absolute in this file. Two cards that
    // collide become ONE card, which is the same answer every other tier in
    // this subsystem gives (piles merge, chips merge). Repeated to a fixpoint
    // because merging grows the survivor and can bring it into contact with a
    // third — bounded by the pile count, since every round strictly reduces it.
    //
    // ⚠️ A merged pile CAN now exceed what a card can draw, and then it draws a
    // count. The comment above says a focused room can never show one; that was
    // true while piles were capped, and it is the smaller of the two evils it
    // was weighed against — but overlapping cards is the LARGER one, and a
    // count here is honest in a way the "50" of 2.294.0 was not: these devices
    // are piled by construction, since their own cards could not be told apart.
    if (piles.length > 1) {
      const scale = this.f.scale;
      const gapPx = this.f.metrics.minGapPx * scale;
      const boxOf = (pile: number[]) => {
        let wx = 0, wy = 0, wz = 0;
        for (const k of pile) { const i = idx[k]; wx += shown[i].wx; wy += shown[i].wy; wz += shown[i].wz; }
        const n = pile.length;
        const q = planeOf(clearance, wx / n, wy / n, wz / n, this.glass);
        // The pile's OWN size, not a shared cap: these piles are focused, so
        // the renderer will draw one cell per member (see cellMax), and
        // measuring them against any smaller number sizes a box the card is
        // about to overflow.
        const lay = cardOf(this.f, pile.length, pile.length, this.f.cardBudget);
        const hh = cardLift(lay, scale);
        // Anchored bottom-edge-on-anchor exactly as the renderer draws it —
        // this file's oldest rule, and the one 2.288.0 had to restate.
        return { cx: q.sx, cy: q.sy - hh, hw: (lay.width / 2) * scale + gapPx, hh: hh + gapPx };
      };
      // ⚠️ The fixpoint itself lives in badgePlacement.mergeCollidingPiles, and
      // it moved there because the loop bound written here was wrong: it read
      // `round < piles.length`, and `piles.length` shrinks on every merge while
      // `round` grows, so the two met in the middle after about half the merges
      // a full collapse needs. Two and three piles happen to need the same
      // number either way, which is why it survived; from four up it exited
      // early and drew the overlapping cards this was written to prevent.
      // Out there it is a pure function over boxes and has a test.
      mergeCollidingPiles(piles, boxOf);
    }

    for (const pile of piles) {
      // ── ONE PILE, ONE CONTROL. THE SIZE DECIDES WHICH ─────────────────
      // A pile is a set of badges that are on top of each other, so it draws
      // as exactly one thing — its devices side by side (up to a 2x2 card), or
      // a count.
      //
      // That is one control per pile, and NOT the stronger claim an earlier
      // version of this comment made ("nothing inside a focused room can
      // overlap"). Pile separation comes from each badge's half-WIDTH, so two
      // piles can sit about a badge apart while each draws a card two badges
      // across and two tall — and focused cards skip `fits` entirely, by
      // design, because refusing one restores the overlap it exists to remove.
      // One control per pile is a large improvement on a stack of four; it is
      // not a guarantee, and saying so here is cheaper than a screenshot.
      //
      // The bound that matters is the CARD's, and it is on the strip below,
      // not here. Three earlier shapes of this got the bound wrong:
      //
      //   2.260.0  took each pile's LOSERS. A pile of three drew an accepted
      //            badge plus a card of the other two at the same point — the
      //            overlap came back with an extra control in it.
      //   2.261.0  took the whole pile as a card of N chips. A focused room
      //            whose badges transitively touch is ONE pile, so it painted
      //            a single card the full width of the screen.
      //   2.262.0  took only piles of exactly two, which left every pile of
      //            three or more stacked — reported, with three cameras and
      //            two lights drawn on top of each other.
      //   2.267.0  capped the CARD instead of the pile, so the screen-wide card
      //            became a summary reading `11` in a room with visible space
      //            all round it — reported as "I expect to see the entities".
      //
      // The whole clique, and the clique is built no larger than a card can
      // draw (see above), so a focused room cannot produce a count badge at
      // all. Bounded where the set is BUILT rather than where it is drawn:
      // capping the drawing only ever turns "too many to show" into "showing
      // none of them".
      if (pile.length < 2) continue;
      // The same cell order the main solve's cards use — one comparator, so
      // the two producers cannot drift.
      const members = sortCardMembers(shown, pile.map((k) => idx[k]));
      const pairRooms = [...new Set(members.map((i) => roomKey(roomOfEntity(this.f.rooms, shown[i].id))))];
      let wx = 0, wy = 0, wz = 0;
      let pileKey = shown[members[0]].id;
      for (const i of members) {
        wx += shown[i].wx; wy += shown[i].wy; wz += shown[i].wz;
        if (shown[i].id < pileKey) pileKey = shown[i].id;
        this.entityGrouped.add(shown[i].id);
      }
      const n = members.length;
      pending.push({
        // Distinct namespace from the main solve's `grp|`: the same devices
        // can be a focused strip now and an ordinary group after the focus
        // lapses, and giving them one key would reuse a control whose
        // placement rules just changed.
        key: `fgrp|${pileKey}`,
        // Taken from the MEMBERS, not from "the focused room": with several
        // rooms focused at once (a merged chip's short tap) a pair can straddle
        // two of them, and naming it after whichever was focused first would
        // file it under a room half its devices are not in.
        room: this.roomDisplay.get(pairRooms[0]) ?? pairRooms[0],
        roomKeys: pairRooms,
        members,
        wx: wx / n, wy: wy / n, wz: wz / n,
        // Derived from the world centroid, by the one projection — see planeOf.
        ...planeOf(clearance, wx / n, wy / n, wz / n, this.glass),
        // Same rule as the main solve, and it is badgeCard's rule, not a copy
        // of it: `gridCells` is where "more than a card can hold" becomes the
        // count badge.
        grid: n,
        focused: true,
      });
      this.focusPairs++;
    }
  }

  /**
   * Collapse the visible badges into one chip per room, anchored at the
   * world-space centroid of that room's badge anchors. Because the anchor is
   * a fixed point in the SCENE rather than a solved screen position, the chip
   * projects to a continuous screen path as the camera moves — it physically
   * cannot exhibit the jitter this whole mechanism exists to remove.
   *
   * Membership comes from resolvedRooms (roomOf), the same live-resolved room
   * SummaryGroupPanel groups by, so tapping a chip can hand its entity list
   * straight to that existing modal instead of inventing a second grouping
   * concept.
   */
  /**
   * Derive the room chips, then let them take part in the collision they were
   * the answer to — see CHIP_COLLISION for why they did not until 2.290.0 and
   * why only ONE direction of escalation is available here.
   *
   * A drawn badge or a placed card overlapping a chip sends its OWN room(s) to
   * their own chip. Never the reverse: a chip is already the last tier, so
   * "yield to the badge" has nothing to yield to. That asymmetry is what makes
   * this terminate — `roomClustered` only ever gains keys, and there are
   * finitely many rooms, which is the same monotonicity the existing chip
   * cascade runs on.
   *
   * Boxes, not discs, and that is now expressible: a chip is a wide, short
   * pill (a room name plus a count), so a circumscribed disc would reserve
   * most of its own width above and below itself and chip half the villa.
   * Since 2.287.0 the plane's axes ARE the screen's axes, so an exact
   * axis-aligned test is available where a radial approximation used to be the
   * only honest option. The chip-vs-chip merge in `deriveChips` has always
   * tested boxes for the same reason.
   *
   * Returns the chips to draw; `pending` is pruned in place to the groups that
   * survived.
   */
  settleChips(
    shown: Shown[],
    boxes: { halfW: number; halfH: number; cy: number }[],
    pending: PendingEntityGroup[],
    clearance: MeasureFrame | null,
  ): RoomChip[] {
    // UNMERGED inside the loop — see CHIP_COLLISION. The merge is a function of
    // where the camera stands, so a merged obstacle set would hand the one test
    // that decides what is drawn back to the camera's position, and would let a
    // pill splitting at the next zoom rung drop a brand-new box onto a room
    // that had just expanded. Merging happens once, at the end, to the set that
    // is actually rendered.
    let chips = this.deriveChips(false);
    if (!CHIP_COLLISION || !clearance || clearance.pxPerWorld <= 0) {
      return this.settleOpen(this.deriveChips(true, this.chipObstacles(shown, boxes, pending)), shown, boxes, pending);
    }
    const scale = this.f.scale;
    const gapPx = this.f.metrics.minGapPx * scale;
    const focus = this.f.exempt;
    const half = (this.f.summary.size / 2) * scale;
    // One round per room is the worst case: each has to be able to escalate,
    // and nothing can un-escalate. The `<=` is the belt to that braces.
    for (let round = 0; round <= this.roomDisplay.size; round++) {
      // A chip is drawn ENTIRELY ABOVE its anchor — renderChips sets
      // linkOffsetYInPixels to minus half its height, exactly as a badge and a
      // card do. Measured where it is DRAWN, which is this file's oldest rule
      // and the one 2.288.0 had to restate for badges and cards.
      const chipBoxes = chips.map((c) => {
        const q = planeOf(clearance, c.centre.x, c.centre.y, c.centre.z, this.glass);
        return { cx: q.sx, cy: q.sy - half, cz: q.sz, hw: c.halfW + gapPx, hh: half + gapPx };
      });
      const clears = (cx: number, cy: number, cz: number, hw: number, hh: number) => {
        for (const b of chipBoxes) {
          if (groundOf(cx - b.cx, cz - b.cz) < hw + b.hw && Math.abs(cy - b.cy) < hh + b.hh) return false;
        }
        return true;
      };
      let escalated = false;
      // Drawn badges. The same three exclusions `fits` applies, for the same
      // reasons: a grouped badge is not drawn, a chipped room's badge is not
      // drawn, and a FOCUSED room's badge blocks nobody and is not allowed to
      // spend its own room's chip either — tapping a room must not be able to
      // make that room disappear.
      for (let i = 0; i < shown.length; i++) {
        const s2 = shown[i];
        if (!this.drawnBadge(s2.id)) continue;
        const rk = roomKey(roomOfEntity(this.f.rooms, s2.id));
        if (focus.has(rk)) continue;
        if (clears(s2.sx, s2.sy, s2.sz, boxes[i].halfW, boxes[i].halfH)) continue;
        this.chipRoom(rk, "chip-v-badge");
        escalated = true;
      }
      // Placed summaries, measured at the card they actually draw.
      for (const g of pending) {
        if (g.focused) continue;
        if (g.roomKeys.some((k) => this.roomClustered.get(k))) continue;
        const lay = layoutOf(this.f, g, g.members.length);
        const hh = cardLift(lay, scale);
        if (clears(g.sx, g.sy - hh, g.sz, (lay.width / 2) * scale, hh)) continue;
        for (const k of g.roomKeys) this.chipRoom(k, "chip-v-card");
        escalated = true;
      }
      if (!escalated) break;
      // The EXISTING fixpoint, not a second escalation path — a group whose
      // room just chipped has to take every other room it covered with it or
      // its members are hidden with nothing in their place.
      this.dropEscalatedGroups(pending, shown);
      chips = this.deriveChips(false);
    }
    // Only now, and only for the render: the escalation above is settled, so
    // merging can no longer change which badges are drawn — which is the
    // property its own docstring has always claimed.
    const rendered = this.settleOpen(this.deriveChips(true, this.chipObstacles(shown, boxes, pending)), shown, boxes, pending);
    if (focus.size === 0) return rendered;

    // ── A FOCUSED ROOM'S DEVICES OUTRANK ANOTHER ROOM'S LABEL (2.431.0) ─────
    // Reported three times, last with a screenshot: focus a room and its badges
    // sit on top of other rooms' chips. 2.430.0 fixed WHICH of them paints in
    // front and which answers a tap; it could not remove the overlap, and
    // nothing overlaps (rules/RULES.md#nothing-on-the-map-overlaps).
    //
    // Nothing above can resolve it, and that is structural rather than an
    // oversight:
    //
    //   * the focused room's badges are EXEMPT — they block nobody and may not
    //     spend their own room's chip, because tapping a room must not be able
    //     to make that room vanish. So the escalation loop skips them, by
    //     design, three times over;
    //   * a chip may never be DISPLACED — "a chip must never leave the room it
    //     names" is one of the five forbidden fixes, and relaxBoxes was deleted
    //     in 2.120.0 for flinging one clear off the villa.
    //
    // It is also geometrically unavoidable for the case that prompted it: the
    // focused room was `Outdoor`, which SURROUNDS the others, so its devices
    // land near interior rooms' centroids however the camera is placed. No gap,
    // metric or lattice can separate a point inside a room from that room's own
    // label.
    //
    // So the chip yields. While a focus is active a chip is not the last tier
    // for a crowded room — it is a navigation label for a room the user has
    // just said they are NOT looking at, and every other room's devices are
    // already hidden by the focus itself. Dropping the two or three that
    // actually collide costs one tap of navigation (exit focus, tap the room)
    // and buys the clean view the focus was asked for.
    //
    // ⚠️ This is NOT the orphan bug. That rule guards a room whose devices were
    // hidden BY CROWDING and would then have no representation at all; here the
    // hiding is the focus, it is modal, and leaving it restores everything. And
    // it runs on the RENDER set only, after the escalation fixpoint — exactly
    // where merging runs, and for the same reason: it must not be able to
    // change which badges are drawn. `roomClustered` gains nothing here, so
    // termination is untouched.
    const focusBoxes: { cx: number; cy: number; cz: number; hw: number; hh: number }[] = [];
    for (let i = 0; i < shown.length; i++) {
      if (!this.drawnBadge(shown[i].id)) continue;
      if (!focus.has(roomKey(roomOfEntity(this.f.rooms, shown[i].id)))) continue;
      // The same box the escalation loop above measures a badge with.
      focusBoxes.push({
        cx: shown[i].sx, cy: shown[i].sy, cz: shown[i].sz, hw: boxes[i].halfW, hh: boxes[i].halfH,
      });
    }
    for (const g of pending) {
      if (!g.focused) continue;
      const lay = layoutOf(this.f, g, g.members.length);
      const hh = cardLift(lay, scale);
      focusBoxes.push({ cx: g.sx, cy: g.sy - hh, cz: g.sz, hw: (lay.width / 2) * scale, hh });
    }
    if (focusBoxes.length === 0) return rendered;
    return rendered.filter((c) => {
      const q = planeOf(clearance, c.centre.x, c.centre.y, c.centre.z, this.glass);
      // The chip's OWN height (a merged chip is one line per room tall), where
      // its placement moved it (chipPlace.placeChip).
      const cx = q.sx + c.dx, cy = q.sy - c.halfH + c.dy, hw = c.halfW + gapPx, hh = c.halfH + gapPx;
      for (const b of focusBoxes) {
        if (groundOf(cx - b.cx, q.sz - b.cz) < hw + b.hw && Math.abs(cy - b.cy) < hh + b.hh) return false;
      }
      return true;
    });
  }

  /**
   * NOTHING UNDER AN OPEN CHIP (owner, 2026-11-14): when an opened chip found
   * no clear spot (deriveChips's `spread`: more columns, a longer move), a
   * drawn badge or card it still covers sends its OWN room to a chip — the
   * same one-way escalation as settleChips's loop, so it ends — and that chip
   * makes way for the open one or joins it. Render set only, and only while a
   * chip is open: a folded map is the loop's answer alone.
   */
  private settleOpen(
    rendered: RoomChip[], shown: Shown[],
    boxes: readonly { halfW: number; halfH: number; cy: number }[], pending: PendingEntityGroup[],
  ): RoomChip[] {
    const focus = this.f.exempt;
    const gap = this.f.metrics.minGapPx * this.f.scale;
    const view = this.f.chips.view;
    for (let round = 0; view && round <= this.roomDisplay.size; round++) {
      const open = rendered.find((ch) => ch.open);
      if (!open) break;
      const ob = drawnBox(open);
      const under = (b: PlaceBox) => Math.abs(b.cx - ob.cx) < b.hw + ob.hw + gap && Math.abs(b.cy - ob.cy) < b.hh + ob.hh + gap;
      let escalated = false;
      for (let i = 0; i < shown.length; i++) {
        const s2 = shown[i];
        if (!drawnThisPass(s2, this)) continue;
        const rk = roomKey(roomOfEntity(this.f.rooms, s2.id));
        if (focus.has(rk)) continue;
        if (!under({ cx: s2.x, cy: s2.y + boxes[i].cy, hw: boxes[i].halfW, hh: boxes[i].halfH })) continue;
        this.chipRoom(rk, "chip-v-open");
        escalated = true;
      }
      for (const g of pending) {
        if (g.focused || g.roomKeys.some((k) => this.roomClustered.get(k))) continue;
        const box = drawnCardBox(this.f, g, view);
        if (!box || !under(box)) continue;
        for (const k of g.roomKeys) this.chipRoom(k, "chip-v-open");
        escalated = true;
      }
      if (!escalated) break;
      this.dropEscalatedGroups(pending, shown);
      rendered = this.deriveChips(true, this.chipObstacles(shown, boxes, pending));
    }
    return rendered;
  }

  /**
   * The chips for this pass's chipped rooms: one per room (roomChips.
   * bucketRoomChips — a summarised room hands over ALL of its badges, so a
   * chip's count is the room's device count), measured on the screen, and —
   * with `merge` — overlapping ones MERGED rather than pushed (boxMerge).
   *
   * ⚠️ A CHIP MUST NEVER LEAVE THE ROOM IT NAMES (2.120.0): a force solver used
   * to separate chips by displacement and put the Master Bedroom chip on the
   * lawn. Every chip renders at its own anchor; the only way an overlap is
   * resolved is two chips becoming one — one line per room, each with its own
   * count (roomChips.ChipLine), at the device-count-weighted centroid, owning
   * the union of their ids.
   *
   * ⚠️ ONLY CHIPS IN FRONT OF THE CAMERA MERGE (2.496.177). A room behind the
   * walker projects to a MIRRORED point that can land on the screen and
   * "overlap" a real chip — "Swimming Pool +7" drawn ahead with the pool
   * behind. A chip behind the camera is not drawn, so it never joins one.
   */
  deriveChips(merge = true, obstacles: readonly PlaceBox[] = []): RoomChip[] {
    const f = this.f, c = f.chips;
    const chips = bucketRoomChips(c.members, (k) => !!this.roomClustered.get(k), (k) => this.roomDisplay.get(k) ?? k);
    const scale = f.scale;
    const gap = f.metrics.minGapPx * scale;
    // The map a person can see: the viewport minus the HUD's bars, its rail a
    // block to keep off (chipPlace.mapArea). Render set only — see `place`.
    const area = c.view ? mapArea(c.view.vp, c.cover ?? [], gap) : null;
    const unit = f.summary.size * scale;
    const behind = new Set<RoomChip>();
    const measure = (ch: RoomChip) => {
      // Each line truncated on its own: one room's long name never shortens another's.
      for (const l of ch.lines) l.label = fitChipLabel(l.room, c.text, c.budget);
      if (c.view) {
        const p = c.view.project(ch.centre.x, ch.centre.y, ch.centre.z);
        ch.x = p.x; ch.y = p.y;
        if (p.z >= 0 && p.z <= 1) behind.delete(ch); else behind.add(ch);
      }
      // A width ESTIMATE (chipWidthPx) — close enough to decide overlap. The
      // LABEL alone: the count is a corner overlay inside padding chipWidthPx
      // already reserves (charging it again merged pills that were clear).
      // The WIDEST line: every line of a merged chip shares its width, names
      // on the left and the pills in one right-hand column — per column.
      // ── FOLDED: ONE LINE AND A `+N` PILL (owner, 2026-11-14) ─────────────
      // A chip of several rooms draws its busiest room's line, like a chip of
      // one room, and a `+N` pill straddling its bottom border
      // (roomChips.chipSlots, chipTabZone). THAT box, the pill's overhang
      // below the line included, is what the merge and the placement reserve,
      // so other chips keep their room; opened, it draws over them (`spread`,
      // below).
      const { widest, rows } = rowsOf(ch, false);
      const overhang = chipFolds(ch.lines.length) ? (f.summary.countSize / 2) * scale : 0;
      // ── NEVER TALLER THAN THE MAP (2.496.803) ────────────────────────────
      // One badge unit per line, as renderChips draws it — in as many columns
      // as the visible map's height needs (owner's screenshot: an eleven-line
      // chip ran off the top, under the top bar). Each column fills top-down.
      const grid = chipGrid(rows, unit, area ? area.bottom - area.top - overhang : 0);
      ch.cols = grid.cols; ch.rows = grid.rows;
      ch.halfW = ((grid.cols * widest) / 2) * scale;
      ch.halfH = ((grid.rows * f.summary.size) / 2) * scale + overhang / 2;
      ch.overhang = overhang;
      ch.dx = 0; ch.dy = 0;
      ch.open = null;
    };
    /** The lines a chip draws, folded or open, and the widest of them. */
    const rowsOf = (ch: RoomChip, open: boolean) => {
      const slots = chipSlots(ch.lines.length, open);
      let widest = 0;
      for (const i of slots) widest = Math.max(widest, chipWidthPx(ch.lines[i].label, c.text));
      return { widest, rows: slots.length };
    };
    // ── THE OPENED CHIP: EVERY LINE, AND REAL ROOM FOR IT (owner, 2026-11-14)
    // No badge, folded or open, may hide another: the open chip is measured at
    // its full size and PLACED like any chip, off every drawn badge and card
    // (and the HUD's rail), grown upward from its folded box's bottom edge.
    // When that spot is taken it tries, in order, more columns (shorter) and
    // then a longer move, and takes the first clear one; only when none is
    // clear does it keep the nearest, and settleChips sends what it still
    // covers into chips. Its pill ("−") hangs below it where the folded one's
    // did. Its own layout (RoomChip.open); the folded box stays chipBox.
    const spread = (ch: RoomChip) => {
      const { widest, rows } = rowsOf(ch, true);
      const overhang = ch.overhang;
      const base = chipGrid(rows, unit, area ? area.bottom - area.top - overhang : 0);
      const folded = chipBox(ch);
      let first: NonNullable<RoomChip["open"]> | null = null;
      for (const reach of [2, 4, 8]) {
        for (let cols = base.cols; cols <= Math.min(rows, base.cols + 3); cols++) {
          const rowsPer = Math.ceil(rows / cols);
          const hw = ((cols * widest) / 2) * scale, hh = ((rowsPer * f.summary.size) / 2) * scale + overhang / 2;
          const at = { cx: folded.cx, cy: folded.cy + folded.hh - hh, hw, hh };
          const to = area ? placeChip(at, area, obstacles, gap, reach) : { ...at, clear: true };
          const lay = { cols, rows: rowsPer, halfW: hw, halfH: hh, dx: to.cx - ch.x, dy: to.cy - (ch.y - hh), overhang };
          first ??= lay;
          if (to.clear) { ch.open = lay; return; }
        }
      }
      ch.open = first;
    };
    // ── KEPT ON THE VISIBLE MAP, OFF EVERY BADGE AND CARD (2.496.803) ─────
    // Owner's screenshots: chips cut off by the top bar, the left rail and the
    // screen's edge, and a merged chip over the corner of a group card. The
    // drawn box moves only as far as that needs (chipPlace.placeChip).
    //
    // ⚠️ RENDER SET ONLY, LIKE THE MERGE. Escalation (settleChips's loop) runs
    // on the unmerged, unplaced chips in the view plane — CHIP_COLLISION says
    // why a camera-dependent obstacle set there made rooms flicker — so where a
    // chip is drawn can never change which badges are drawn. The badges and
    // cards it keeps off are that settled answer, fixed for this call.
    const place = (ch: RoomChip, blocks: readonly PlaceBox[] = obstacles) => {
      if (!area || !c.view) return;
      const at = { cx: ch.x, cy: ch.y - ch.halfH, hw: ch.halfW, hh: ch.halfH };
      // A chip wholly off the screen (its room is outside the view) stays
      // there, unseen: pulling it in would line every room beside the camera
      // up along the edges. Partly on it, or under the HUD: brought in.
      const v = c.view.vp;
      if (at.cx + at.hw <= v.x || at.cx - at.hw >= v.x + v.width
          || at.cy + at.hh <= v.y || at.cy - at.hh >= v.y + v.height) return;
      const to = placeChip(at, area, blocks, gap);
      ch.dx = to.cx - at.cx; ch.dy = to.cy - at.cy;
    };
    for (const ch of chips) measure(ch);
    const front = chips.filter((ch) => !behind.has(ch));
    if (merge && c.view) {
      for (const ch of front) place(ch);
      // ── MERGED ON THE DRAWN BOX (2.496.801) ──────────────────────────────
      // A chip sits ENTIRELY ABOVE its anchor (renderChips lifts it by half
      // its own height), and a merged chip is one line per room tall — so two
      // chips of different heights are not centred on the same row as their
      // anchors, and testing anchor ± halfH would merge a short chip into the
      // air below a tall one and miss it in the tall one's real top half.
      // Since 2.496.803 the drawn box is also where its placement put it.
      // placementCheck's chip-vs-chip counter reads this same box (chipBox).
      //
      // ⚠️ IT STILL CONVERGES, AND CANNOT OSCILLATE. A merge makes the
      // survivor taller and maybe wider, which can make it overlap a third
      // chip — that only adds merges. Placement is a function of the one box
      // (with the area and the obstacles fixed for this call), applied before
      // the box is tested, so it is just part of measuring; it never splits a
      // chip. Every merge removes one box and nothing ever splits inside the
      // loop, so it stops after at most n-1 merges however much the chips grow
      // or move. And it starts from the UNMERGED chips on every pass, so the
      // result is a function of the camera alone: no merge carries over from
      // the last frame to be undone in this one.
      //
      // A merge is still as greedy as touching (rules/RULES.md: badges group
      // only when they touch, nothing overlaps): a cap on lines would leave two
      // chips overlapping, and a chip may not be pushed away from its room to
      // make space. What bounds a long chain is the columns above — a chip past
      // the map's height grows sideways, inside the map.
      const boxOf = (ch: RoomChip) => {
        const b = chipBox(ch);
        return { ch, x: b.cx, y: b.cy, halfW: b.hw, halfH: b.hh };
      };
      const merged = front.length > 1 ? mergeOverlapping(
        front.map(boxOf),
        gap,
        (b) => b.ch.ids.length,
        (keep, drop) => {
          combineChips(keep.ch, drop.ch);
          measure(keep.ch);
          place(keep.ch);
          Object.assign(keep, boxOf(keep.ch));
        },
      ).map((b) => b.ch) : front;
      // The chip a person opened: the merged chip holding that room (a room
      // that joins it does not change which chip is open).
      const opened = c.open ? merged.find((ch) => ch.keys.includes(c.open!) && chipFolds(ch.lines.length)) : undefined;
      if (!opened) return [...merged, ...chips.filter((ch) => behind.has(ch))];
      // ── EVERY OTHER CHIP MAKES WAY FOR THE OPEN ONE ─────────────────────
      // Placed again with the open box as one more obstacle; those that still
      // touch each other merge, as ever; one that cannot get clear of the open
      // box within its reach JOINS it (its rooms are listed there), and the
      // open chip is measured and placed again. Every round removes a chip,
      // so it ends; nothing here depends on anything but this pass's inputs,
      // so an open chip stands still until it is folded.
      let rest = merged.filter((ch) => ch !== opened);
      const touches = (a: PlaceBox, b: PlaceBox) =>
        Math.abs(a.cx - b.cx) < a.hw + b.hw + gap && Math.abs(a.cy - b.cy) < a.hh + b.hh + gap;
      for (let round = 0; round <= merged.length; round++) {
        spread(opened);
        const ob = drawnBox(opened);
        const blocks = [...obstacles, ob];
        for (const ch of rest) place(ch, blocks);
        rest = rest.length > 1 ? mergeOverlapping(rest.map(boxOf), gap, (b) => b.ch.ids.length, (keep, drop) => {
          combineChips(keep.ch, drop.ch);
          measure(keep.ch);
          place(keep.ch, blocks);
          Object.assign(keep, boxOf(keep.ch));
        }).map((b) => b.ch) : rest;
        const hit = rest.filter((ch) => touches(chipBox(ch), ob));
        if (hit.length === 0) break;
        for (const ch of hit) combineChips(opened, ch);
        measure(opened);
        place(opened);
        rest = rest.filter((ch) => !hit.includes(ch));
      }
      return [opened, ...rest, ...chips.filter((ch) => behind.has(ch))];
    }
    return chips;
  }

  /**
   * What a drawn chip keeps off (chipPlace.placeChip): every badge drawn this
   * pass and every card that survived it, each where it is PAINTED — true
   * perspective, the boxes placementReport hands placementCheck. A card is
   * entirely above its anchor, as a badge is by its own `cy`.
   */
  private chipObstacles(
    shown: readonly Shown[], boxes: readonly { halfW: number; halfH: number; cy: number }[],
    pending: readonly PendingEntityGroup[],
  ): PlaceBox[] {
    const view = this.f.chips.view;
    if (!view) return [];
    const out: PlaceBox[] = [];
    for (let i = 0; i < shown.length; i++) {
      const s2 = shown[i];
      if (!drawnThisPass(s2, this)) continue;
      out.push({ cx: s2.x, cy: s2.y + boxes[i].cy, hw: boxes[i].halfW, hh: boxes[i].halfH });
    }
    for (const g of pending) {
      const box = drawnCardBox(this.f, g, view);
      if (box) out.push(box);
    }
    return out;
  }
}

/** A card's box where it is PAINTED, true perspective — entirely above its
 *  anchor (updateEntityGroups lifts it by cardLift) — or null behind the
 *  camera. The one box the chips keep off and placementReport checks. */
export function drawnCardBox(
  f: PlacementFrame, g: PendingEntityGroup, view: ScreenView,
): { cx: number; cy: number; hw: number; hh: number } | null {
  const lay = layoutOf(f, g, g.members.length);
  const p = view.project(g.wx, g.wy, g.wz);
  if (!(p.z >= 0 && p.z <= 1)) return null;
  const hw = (lay.width / 2) * f.scale;
  const hh = cardLift(lay, f.scale);
  return { cx: p.x, cy: p.y - hh, hw, hh };
}
