// src/components/canvas/pictureLayout.ts
// Where the villa pictures (PictureView) put things, as values: the floors stacked in the map's free area, each
// picture contain-fitted in its band, the badges on their (u, v) grouped by the 3D villa's own placement pass
// (placePictureBadges), the room a point is in, the day or night picture, and the badge a remote's arrow key moves
// to. Pure; nothing of the 3D engine (placementPass imports none of it), no DOM.

import { skyMoment, guessedMoment } from "@/babylon/skyMoment";
import type { PictureFloor, PictureRoom } from "@/utils/villaPictures";
import type { DeviceLook } from "@/utils/deviceActivity";
import type { Category, EntityType } from "@/types/scene.types";
import { clampIconScale } from "@/config/AppConfig";
import { roomKey } from "@/config/roomKey";
import {
  PlacementPass, GROUP_OVERLAP_ALLOW_WIDTHS, cellCapFor, layoutOf, perCardCapFor, roomOfEntity, summaryMetricsOf, viewportBudget,
  type PassBadgeKind, type PlacementFrame, type ShownLabel, type SummaryMetrics,
} from "@/babylon/placementPass";
import { viewBasis } from "@/babylon/badgeProjection";
import { badgeBox } from "@/babylon/badgeBox";
import { cardLift, type CardArrangement } from "@/babylon/badgeCard";
import { RoomFocus } from "@/babylon/roomFocus";
import { CARD_MAX_VIEWPORT_FRACTION, CHIP_MAX_VIEWPORT_FRACTION, type BadgeMetrics } from "@/babylon/badgeMetrics";
import { chipTextMetricsOf } from "@/babylon/labelLayout";
import type { RoomChip } from "@/babylon/roomChips";
import type { ScreenRect } from "@/babylon/chipPlace";

export interface Rect { x: number; y: number; w: number; h: number }

/** The largest rect of the picture's shape that fits `box`, centred. */
export function containRect(box: Rect, picW: number, picH: number): Rect {
  if (!(picW > 0 && picH > 0 && box.w > 0 && box.h > 0)) return { x: box.x, y: box.y, w: 0, h: 0 };
  const scale = Math.min(box.w / picW, box.h / picH);
  const w = picW * scale, h = picH * scale;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

/** Each floor's band of `area`. ⚠️ SIDE BY SIDE ON A WIDE SCREEN (owner, 2026-11-24: "split the view vertically ...
 *  as it fits more the 16/9 aspect of TV screens"): 1F on the left, 2F on its right; stacked (2F over 1F, 1F at the
 *  bottom, the first ask) where that draws the pictures larger, a phone held upright. Whichever arrangement gives the
 *  pictures the larger scale wins, so no screen gets one shrunk for nothing. Bands are sized to their pictures at a
 *  common scale so one picture is not shrunk for another's shape. */
export function floorBands(area: Rect, floors: readonly PictureFloor[], gap: number): { floor: PictureFloor; band: Rect }[] {
  if (floors.length === 0) return [];
  const dims = floors.map((f) => (f.width > 0 && f.height > 0 ? { w: f.width, h: f.height } : { w: 1, h: 1 }));
  const n = floors.length;
  // side by side: widths add up, the tallest sets the height
  const rowScale = Math.min(Math.max(0, area.w - gap * (n - 1)) / dims.reduce((s, d) => s + d.w, 0),
    area.h / Math.max(...dims.map((d) => d.h)));
  // stacked: heights add up, the widest sets the width
  const colScale = Math.min(area.w / Math.max(...dims.map((d) => d.w)),
    Math.max(0, area.h - gap * (n - 1)) / dims.reduce((s, d) => s + d.h, 0));
  if (rowScale >= colScale) {
    const order = floors.map((floor, i) => ({ floor, d: dims[i] })).sort((a, b) => a.floor.floor - b.floor.floor);
    const used = order.reduce((s, o) => s + o.d.w * rowScale, 0) + gap * (n - 1);
    let x = area.x + (area.w - used) / 2;
    return order.map(({ floor, d }) => {
      const band = { x, y: area.y, w: d.w * rowScale, h: area.h };
      x += band.w + gap;
      return { floor, band };
    });
  }
  const order = floors.map((floor, i) => ({ floor, d: dims[i] })).sort((a, b) => b.floor.floor - a.floor.floor);
  const used = order.reduce((s, o) => s + o.d.h * colScale, 0) + gap * (n - 1);
  let y = area.y + (area.h - used) / 2;
  return order.map(({ floor, d }) => {
    const band = { x: area.x, y, w: area.w, h: d.h * colScale };
    y += band.h + gap;
    return { floor, band };
  });
}

/** Whether the villa pictures show their night picture now: the same decision the 3D sky makes (skyMoment, with
 *  Settings' day/night preview), from the villa's coordinates, else from the villa's own sun (above the horizon or
 *  not), as SunController falls back to it. */
export function showsNight(
  date: Date,
  place: { latitude: number; longitude: number; northOffsetDeg: number },
  preview: "day" | "auto" | "night",
  sunAboveHorizon: boolean | null,
): boolean {
  const { latitude, longitude } = place;
  if (Number.isFinite(latitude) && Number.isFinite(longitude) && (latitude !== 0 || longitude !== 0)) {
    return !skyMoment(date, place, preview).light.isDay;
  }
  return !guessedMoment(sunAboveHorizon ?? true, preview).light.isDay;
}

/** Whether (u, v) is inside the outline `pts` (even-odd rule). */
export function insidePolygon(u: number, v: number, pts: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The room of `floor` drawn around (u, v), or null: what the 3D view answers from its geometry (roomForEntity) for
 *  a device the villa's system gives no area. */
export function roomAt(rooms: readonly PictureRoom[], floor: number, u: number, v: number): string | null {
  return rooms.find((r) => r.floor === floor && insidePolygon(u, v, r.pts))?.name ?? null;
}

/** One badge on a floor's picture, before grouping: its device, its spot on the screen (CSS px), its kind (the
 *  placement's rank: badgePriority) and its look (deviceActivity.deviceLook: a room chip's count colour). */
export interface PictureSpot {
  id: string;
  x: number;
  y: number;
  type: EntityType;
  category: Category;
  look?: DeviceLook;
}

/** A group card the pass seated: its members in cell order and its centre on the screen (CSS px), entirely above
 *  its members' centre as the 3D card is (cardLift); `lay` is badgeCard.arrange's, in unscaled units. */
export interface PictureCard { key: string; room: string; ids: string[]; x: number; y: number; lay: CardArrangement }

/** What the villa pictures draw over their floors, as THE 3D VILLA'S PLACEMENT PASS decided it. */
export interface PicturePlacement {
  /** Badges drawn alone, each on its spot. */
  badges: { id: string; x: number; y: number }[];
  cards: PictureCard[];
  /** Room chips, measured and placed (roomChips.RoomChip: x, y its anchor, drawnLayout its box). */
  chips: RoomChip[];
  /** Every size below is the metrics' times this: the HUD's Bigger/Smaller (clampIconScale), as on the 3D map. */
  scale: number;
  metrics: BadgeMetrics;
  summary: SummaryMetrics;
}

/** The badges the pictures draw for one profile: the ones its one answer puts on the map now (auth/deviceAccess.onMap:
 *  its families and kinds, the family filter, hidden in the villa's system), as the 3D map draws them. ⚠️ They asked
 *  the panel gate and then the badge's family, each with its own subject (architecture review round 3, 2026-12-06). */
export function picturedBadges<B extends { id: string }>(badges: readonly B[], access: { onMap(id: string): boolean }): B[] {
  return badges.filter((b) => access.onMap(b.id));
}

/**
 * THE 3D VILLA'S GROUPING, OVER THE PICTURES (owner, 2026-12-06: "in picture display mode, the same grouping as the
 * 3D villa shall apply (with room name, etc.)"). Not a second grouping: the badges are handed to placementPass's
 * PlacementPass, the one the 3D villa runs every layout, so badges that touch become the same cards (pairs, 2x2,
 * a phone's pairs side by side), a crowded room the same chip with its name and count, chips that touch merge and
 * fold behind a `+N` pill, and nothing overlaps (owner's rules).
 *
 * Each picture is a TOP-DOWN ORTHOGRAPHIC view of its floor, so a spot's screen position IS its place: the pass's
 * world is the screen (x right, -z down the screen, one px per unit), measured through a straight-down view basis,
 * and its camera (ScreenView) projects a point back to where it is drawn. A picture draws no value pills and hangs
 * no badge above its spot: a badge's box is the 3D classic badge's round box (badgeBox), centred on the spot.
 * `iconScale` is config.entityIconScale, clamped as the 3D clamps it; `cssWidth` is the view's (a phone's cards are
 * pairs); `cover` what the HUD lays over it (a chip is kept clear of it); `open` the roomKey of the chip whose `+N`
 * pill was tapped. Pure: tests/oracles/picture_layout.mjs.
 */
export function placePictureBadges(
  spots: readonly PictureSpot[],
  view: { w: number; h: number; cover: readonly ScreenRect[] },
  o: { metrics: BadgeMetrics; iconScale: number; rooms: Readonly<Record<string, string | undefined>>; open: string | null },
): PicturePlacement {
  const m = o.metrics;
  const scale = clampIconScale(o.iconScale);
  const summary = summaryMetricsOf(m, false);
  const shape = { metrics: m, summary, perCardCap: perCardCapFor(view.w) };
  const cardBudget = viewportBudget(view.w, scale, CARD_MAX_VIEWPORT_FRACTION);
  const shown: ShownLabel<PassBadgeKind>[] = spots.map((s) => ({
    id: s.id, lbl: { type: s.type, category: s.category }, x: s.x, y: s.y,
    wx: s.x, wy: 0, wz: -s.y, sx: 0, sy: 0, sz: 0, inFront: true, occluded: false,
  }));
  // a picture draws no value: the round badge alone (a type that grows no pill), centred on its spot
  const round = badgeBox({ card: false, type: "", valueText: "", valueShown: false }, m, scale);
  const boxes = spots.map(() => ({ halfW: round.halfW, halfH: round.halfH, cy: 0 }));
  const frame: PlacementFrame = {
    ...shape,
    rooms: o.rooms,
    focus: new RoomFocus(),
    exempt: new Set(),
    scale,
    cardBudget,
    cellCap: cellCapFor(shape, cardBudget),
    chips: {
      members: spots.map((s) => ({ id: s.id, room: roomKey(roomOfEntity(o.rooms, s.id)), pos: { x: s.x, y: 0, z: -s.y }, look: s.look })),
      view: { vp: { x: 0, y: 0, width: view.w, height: view.h }, project: (x, _y, z) => ({ x, y: -z, z: 0.5 }) },
      text: chipTextMetricsOf(m, summary),
      budget: viewportBudget(view.w, scale, CHIP_MAX_VIEWPORT_FRACTION),
      cover: view.cover,
      open: o.open,
    },
  };
  const pass = new PlacementPass();
  const { pending, chips } = pass.run(frame, shown, boxes,
    { pxPerWorld: 1, allow: 1 - GROUP_OVERLAP_ALLOW_WIDTHS, basis: TOP_DOWN, refDepth: 0, gap: m.minGapPx * scale }, false);
  return {
    badges: shown.filter((s) => pass.drawnBadge(s.id)).map((s) => ({ id: s.id, x: s.x, y: s.y })),
    cards: pending.map((g) => {
      const lay = layoutOf(frame, g, g.members.length);
      return { key: g.key, room: g.room, ids: g.members.map((i) => shown[i].id), x: g.sx, y: g.sy - cardLift(lay, scale), lay };
    }),
    chips,
    scale,
    metrics: m,
    summary,
  };
}

/** Straight down, north up the screen: projectToView's plane maps (x, z) to (x, -z) on the glass. */
const TOP_DOWN = viewBasis(0, -1, 0, 0, "plane");

export type Arrow = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

/** The badge a remote's arrow moves to from `from`: the nearest one that way (its distance across the arrow counted
 *  double, so a press follows the row or column it points along), or null at the edge. */
export function badgeToward(from: { x: number; y: number }, others: readonly { id: string; x: number; y: number }[], arrow: Arrow): string | null {
  const [ax, ay] = arrow === "ArrowUp" ? [0, -1] : arrow === "ArrowDown" ? [0, 1] : arrow === "ArrowLeft" ? [-1, 0] : [1, 0];
  let best: string | null = null, bestCost = Infinity;
  for (const o of others) {
    const dx = o.x - from.x, dy = o.y - from.y;
    const along = dx * ax + dy * ay;
    if (along <= 1) continue;
    const across = Math.abs(dx * ay - dy * ax);
    const cost = along + 2 * across;
    if (cost < bestCost) { bestCost = cost; best = o.id; }
  }
  return best;
}

/** The sky around the pictures (owner, 2026-11-25: "display the sky ... and the sun / moon"): its colours top and
 *  bottom, and the body in it now. */
export interface PictureSky {
  top: string;
  bottom: string;
  /** Where the sun or the moon is drawn, as fractions of the view (0..1, x right, y down), or null below the horizon
   *  or with no known place. `fraction` and `waxing` are the moon's phase (the sun: 1, true). */
  body: { kind: "sun" | "moon"; x: number; y: number; fraction: number; waxing: boolean } | null;
}

const SKY_DAY: [string, string] = ["#5fa8e0", "#cfe6f7"];
const SKY_DUSK: [string, string] = ["#3c4f86", "#f0a868"];
const SKY_NIGHT: [string, string] = ["#070d22", "#1b2a52"];

function mixHex(a: string, b: string, t: number): string {
  const p = (s: string) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((c, i) => Math.round(c + (y[i] - c) * t).toString(16).padStart(2, "0")).join("")}`;
}

/** ⚠️ THE 3D VIEW'S OWN SKY MOMENT (skyMoment), drawn flat: the colour follows the villa's light (Settings' day/night
 *  preview included: nightT), the sun by day and the moon by night where they really are, seen from above as the
 *  pictures are (north up): toward the edge of the view in their compass direction, nearer the middle the higher
 *  they stand. No place known (latitude and longitude unset): the villa's day/night state colours it, no body. */
export function pictureSky(
  date: Date,
  place: { latitude: number; longitude: number; northOffsetDeg: number },
  preview: "day" | "auto" | "night",
  sunAboveHorizon: boolean | null,
): PictureSky {
  const known = Number.isFinite(place.latitude) && Number.isFinite(place.longitude)
    && (place.latitude !== 0 || place.longitude !== 0);
  const m = known ? skyMoment(date, place, preview) : guessedMoment(sunAboveHorizon ?? true, preview);
  const t = m.light.nightT;
  const [top, bottom] = t <= 0.5
    ? [mixHex(SKY_DAY[0], SKY_DUSK[0], t * 2), mixHex(SKY_DAY[1], SKY_DUSK[1], t * 2)]
    : [mixHex(SKY_DUSK[0], SKY_NIGHT[0], t * 2 - 1), mixHex(SKY_DUSK[1], SKY_NIGHT[1], t * 2 - 1)];
  if (!known) return { top, bottom, body: null };
  const place2d = (d: { x: number; y: number; z: number }) => {
    const flat = Math.hypot(d.x, d.z) || 1;
    // on the horizon at the view's edge (0.44 of its half-size from the middle), straight overhead at 0.28
    const r = 0.44 - 0.16 * Math.max(0, Math.min(1, d.y));
    return { x: 0.5 + (d.x / flat) * r, y: 0.5 - (d.z / flat) * r };
  };
  if (m.light.isDay && m.sun.y > 0) return { top, bottom, body: { kind: "sun", ...place2d(m.sun), fraction: 1, waxing: true } };
  if (!m.light.isDay && m.moon && m.moon.dir.y > 0) {
    return { top, bottom, body: { kind: "moon", ...place2d(m.moon.dir), fraction: m.moon.fraction, waxing: m.moon.angle < 0 } };
  }
  return { top, bottom, body: null };
}

/** The moon's lit part as an SVG path on a disc of radius `r` centred on (0, 0): the lit limb's half circle and the
 *  terminator's half ellipse, lit on the right when waxing. */
export function moonPath(r: number, fraction: number, waxing: boolean): string {
  const f = Math.max(0, Math.min(1, fraction));
  const rx = Math.abs(1 - 2 * f) * r;
  const s = waxing ? 1 : 0;
  // crescent: the terminator bulges toward the lit side; gibbous: away from it
  const back = f < 0.5 ? 1 - s : s;
  return `M0,${-r} A${r},${r} 0 0 ${s} 0,${r} A${rx},${r} 0 0 ${back} 0,${-r} Z`;
}
