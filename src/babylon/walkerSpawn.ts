// src/babylon/walkerSpawn.ts
// WHERE A WALKER CAN STAND: the first-person spawn — which candidate wins,
// whether a person fits there and on which surface, where the foot of the
// staircase is, and the eye height all of it is measured with.
//
// ⚠️ ~330 LINES OF SceneManager WITH NO TEST (to 2.496.97), after six releases
// of spawn fixes each reported from a screenshot: mid-flight on the stairs, the
// crawlspace under them, between open risers, a split-level floor probed from
// below. And it leaked: `standable()` returned a boolean and handed its real
// answers — the surface stood on, why it refused — back through two fields the
// caller read straight after; `config.eyeHeight ?? 1.7` was written seven times
// and the room viewpoints ignored the setting altogether (`floorY + 1.7`); and
// picking a room skipped the stand check the default spawn made, so a
// split-level room placed the eye from the slab beneath it.
//
// The rays are behind SpawnWorld — SceneManager's Babylon adapter, and the
// oracle's test grid (tests/oracles/walker_spawn.mjs): two adapters, a real
// seam. Pure otherwise.

import { pointInPolygon, type Pt2 } from "@/utils/geometry";
import type { TeleportPoint } from "@/types/scene.types";

/** The eye height when the config sets none — the ONE default. */
// 1.6 m since 2.496.784 (owner, 2026-11-12: "the default viewpoint when switching to FPS mode is a little bit too
// high"); a tablet whose slider was moved keeps its own (AppConfig.overrides stores only what differs from the default).
export const DEFAULT_EYE_HEIGHT = 1.6;
export function eyeHeightOf(configured: number | undefined): number {
  return configured ?? DEFAULT_EYE_HEIGHT;
}

/**
 * How far above the probed floor a surface may be and still be the one you
 * stand on, rather than something over your head.
 *
 * 0.70 m: a domestic step is ~0.17 m and a split-level change is a few of them;
 * a person's torso starts well above this, so nothing at head height can hide
 * under it. Deliberately larger than CameraController.STEP_CLEAR (0.55), which
 * answers a different question — what the collision capsule may climb WHILE
 * WALKING, rather than what a spawn may be placed on top of.
 */
const STAND_STEP_MAX = 0.70;
/** The collision capsule's radius — the headroom test samples its width. */
const BODY_RADIUS = 0.3;

/** What the spawn needs from the villa. */
export interface SpawnWorld {
  eyeHeight: number;
  /** The storey's floor under (x, z) — floorProbe's LOWEST hit in the column. */
  floorAt(x: number, z: number, floor: number): number;
  /** A structure-only ray straight UP from (x, y, z), `len` long: the first
   *  surface's height and name, or null. Structure, not collidables: stairs are
   *  deliberately not collidable, and they are what this has to see. */
  castUp(x: number, y: number, z: number, len: number): { y: number; mesh: string } | null;
  /** The plan's stairwell containing (x, z), if any (Storeys.stairwellAt). */
  stairwellAt(x: number, z: number): { name: string } | null;
  /** The plan's ground-storey rooms (Storeys.groundRooms). */
  groundRooms(): readonly { pts: Pt2[] }[];
  /** A look-target down the most open direction from an eye at (x, y, z). */
  openestFacing(x: number, y: number, z: number): { x: number; y: number; z: number };
  /** A ray straight DOWN onto stair geometry (split-structure GLBs mark their
   *  treads `isStair`) from (x, fromY, z), `len` long: the tread's height, or
   *  null. Only the stair candidate asks. */
  castDownStair?(x: number, fromY: number, z: number, len: number): number | null;
  /** A ray straight UP from (x, y, z), `len` long, onto anything that is NOT the building (furniture, a floor lamp):
   *  the first piece's height and name, or null. Furniture does not collide, so the building's rays never see it. */
  assetUp?(x: number, y: number, z: number, len: number): { y: number; mesh: string } | null;
  /** The plan's room of storey `floor` whose outline holds (x, z), as ITSELF (two rooms of one name are two rooms),
   *  with its floor height; null: none. Polygon arithmetic, no ray. Absent: no plan yet. */
  planRoom?(x: number, z: number, floor: number): { floorY: number } | null;
  /** A ray straight UP from (x, y, z), `len` long, onto ANYTHING (the building and every piece in it): the first
   *  surface's height and name, or null. One pick where assetUp + castUp would be two. */
  bodyUp?(x: number, y: number, z: number, len: number): { y: number; mesh: string } | null;
}

type Stand = { ok: true; y: number } | { ok: false; why: string };

/**
 * Can a PERSON STAND HERE — and on which surface?
 *
 * ⚠️ NEVER INSIDE A STAIRWELL (2.460.0). This villa's staircase is OPEN-RISER:
 * a single vertical ray between two treads reaches the sky and reports clear
 * headroom while a person there is inside the stairs. The plan knows where the
 * staircase is — asking it is exact and cannot be threaded.
 *
 * ⚠️ NO "IS THIS THE LOWEST FLOOR IN THE VILLA" TEST (2.463.0). It rejected the
 * Living Room and Bedroom 1 outright on a split-level ground storey and sent
 * the spawn back to the staircase. The test was only ever about not landing on
 * a tread, which the stairwell test answers exactly.
 *
 * ⚠️ THE PROBED FLOOR IS NOT ALWAYS THE SURFACE YOU STAND ON (2.464.0). The
 * probe takes the LOWEST hit, so under a raised room it is the slab BENEATH it,
 * and the headroom ray then hit the real floor from underneath ("blocked 0.08m
 * up by Structure_primitive72" — a floor, not an obstruction). So walk UP: a
 * surface within one step of the probe IS the walking surface. Bounded.
 *
 * ⚠️ HEADROOM, ACROSS THE BODY'S WIDTH (2.459.0). The floor under a staircase
 * is at ground level, so height alone accepted the crawlspace beneath it. The
 * head-and-torso room is sampled at the capsule's centre and four points on its
 * radius — a ray is a measure-zero object and obstructions have gaps.
 *
 * A refusal NAMES ITS BLOCKER: "not standable" is not a diagnosis.
 */
/** The surface a person at (x, z) walks on: the probed floor, walked UP onto any surface within one step (standAt's
 *  split-level rule), bounded. */
function surfaceAt(w: SpawnWorld, x: number, z: number, floor: number): number {
  let standY = w.floorAt(x, z, floor);
  for (let i = 0; i < 4; i++) {
    const step = w.castUp(x, standY + 0.02, z, STAND_STEP_MAX);
    if (!step) break;
    standY = step.y;
  }
  return standY;
}

export function standAt(w: SpawnWorld, x: number, z: number, floor: number): Stand {
  const floorY = w.floorAt(x, z, floor);
  const well = w.stairwellAt(x, z);
  if (well) return { ok: false, why: `inside stairwell "${well.name}"` };
  const standY = surfaceAt(w, x, z, floor);
  const need = w.eyeHeight + 0.15;
  const R = BODY_RADIUS;
  for (const [dx, dz] of [[0, 0], [R, 0], [-R, 0], [0, R], [0, -R]] as const) {
    const hit = w.castUp(x + dx, standY + STAND_STEP_MAX, z + dz, need - STAND_STEP_MAX);
    if (hit) {
      return {
        ok: false,
        why: `blocked ${(hit.y - floorY).toFixed(2)}m above floor by "${hit.mesh}"`
          + (standY !== floorY ? ` (stood up to ${(standY - floorY).toFixed(2)}m)` : ""),
      };
    }
  }
  return { ok: true, y: standY };
}

/**
 * The floor a walker whose eye is at `eyeY` stands on: the first surface below the feet (plus one step), asked of each
 * `firstBelow` in turn (the building, then any surface); only when nothing is under the feet, the first surface found
 * from high above (an eye not yet near any floor). null: none.
 *
 * ⚠️ NEVER A ROOF OVER THE WALKER (owner, 2026-12-24: "when i click to enter the Outdoor Terrace room, the persona
 * still land on the bamboo roof"): every landing's last step cast from 20 m above and stood the walker on the first
 * surface of the building it met, the terrace's pergola, whatever the landing had found under the feet.
 */
export function groundUnder(eyeY: number, eyeHeight: number,
  ...firstBelow: ReadonlyArray<(fromY: number) => number | null>): number | null {
  for (const fromY of [eyeY - eyeHeight + STAND_STEP_MAX, eyeY + 20]) {
    for (const below of firstBelow) {
      const y = below(fromY);
      if (y !== null) return y;
    }
  }
  return null;
}

/** The rays that look for something standing where a body would be: the middle first (most spots fail there, one
 *  ray), then the body's edge. Each ray crosses the whole villa (~21 ms on a device: floorProbe). */
const BODY_POINTS = [[0, 0], [BODY_RADIUS, 0], [-BODY_RADIUS, 0], [0, BODY_RADIUS], [0, -BODY_RADIUS]] as const;

/** Anything in a body's room at (x, floorY, z), from the feet to the eyes, by name; null: clear. Furniture and the
 *  building alike: this villa's model fuses its furniture into its structure meshes (a bed is "building"). */
function bodyIn(w: SpawnWorld, x: number, z: number, floorY: number, budget: { rays: number }): string | null {
  for (const [dx, dz] of BODY_POINTS) {
    if (budget.rays-- <= 0) return "(no rays left)";
    const hit = w.bodyUp
      ? w.bodyUp(x + dx, floorY + 0.05, z + dz, w.eyeHeight)
      : (w.assetUp?.(x + dx, floorY + 0.05, z + dz, w.eyeHeight) ?? w.castUp(x + dx, floorY + 0.05, z + dz, w.eyeHeight));
    if (hit) return hit.mesh;
  }
  return null;
}

/** The rays one landing may cast looking for a clear spot (~21 ms each on a device): past them, it lands as before. */
const BODY_RAY_BUDGET = 40;

/** How far around the asked spot a clear one is looked for, and in how many directions: 1 + 24 spots at most. */
const CLEAR_RINGS_M = [0.6, 1.2, 1.8];
const CLEAR_DIRECTIONS = 8;

/**
 * Where a person lands for the spot (x, z) asked on storey `floor`: ON THE FLOOR OF ITS ROOM IN THE PLAN, there when
 * a body there is clear of everything, else at the nearest clear spot of the same room, in rings outward. null: the
 * spot is in no room of the plan (outside, a terrace it does not name: never moved, a ring could step out of an
 * opening), or nothing clear within reach — the caller lands as before.
 *
 * ⚠️ NEVER ON A BED (owner, 2026-12-24: "make sure the virtual visitor always lands at ground floor of the room floor,
 * so that it doesn't pop up on a 3D asset that could be in the middle point of the room"; then, on 2.496.1096, "i am
 * still landing on some 3D assets (ie: bedroom 3, i land on the bed)"). The landing walked UP onto any surface within
 * a step of the floor (standAt: a raised room's floor), and the model fuses its furniture into its structure, so a bed
 * top WAS a floor to it. The plan knows each room's floor (villaPlan: a vote over the room, what lies on it left out):
 * that is where a person stands, and the body's height above it must be empty.
 *
 * ⚠️ FEW RAYS: a pick costs ~21 ms on a device. The room, the stairwell and the floor are the plan's (no ray); a spot
 * costs one ray when something is in its middle, up to five otherwise, and a landing never casts more than
 * BODY_RAY_BUDGET (40: under a second) — past them it lands as before.
 */
export function clearStand(w: SpawnWorld, x: number, z: number, floor: number,
  log: (line: string) => void = () => {}): { x: number; z: number; y: number } | null {
  if (!w.planRoom) {
    // no plan yet (calibration not run): the building's own answer, as before
    const s = standAt(w, x, z, floor);
    return s.ok ? { x, z, y: s.y } : null;
  }
  const room = w.planRoom(x, z, floor);
  if (!room) return null;
  const y = room.floorY;
  const budget = { rays: BODY_RAY_BUDGET };
  const clear = (cx: number, cz: number) => !w.stairwellAt(cx, cz) && w.planRoom!(cx, cz, floor) === room
    && !bodyIn(w, cx, cz, y, budget);
  if (clear(x, z)) return { x, z, y };
  log(`spawn: (${x.toFixed(1)}, ${z.toFixed(1)}) not clear above the room's floor ${y.toFixed(2)}`);
  for (const r of CLEAR_RINGS_M) {
    for (let i = 0; i < CLEAR_DIRECTIONS; i++) {
      const a = (i / CLEAR_DIRECTIONS) * Math.PI * 2;
      const cx = x + Math.cos(a) * r, cz = z + Math.sin(a) * r;
      if (budget.rays <= 0) { log("spawn: no clear spot within the ray budget"); return null; }
      if (!clear(cx, cz)) continue;
      log(`spawn: moved ${r} m to (${cx.toFixed(1)}, ${cz.toFixed(1)}), clear`);
      return { x: cx, z: cz, y };
    }
  }
  return null;
}

/**
 * The nearest spot to (x, z) a person can stand on in a GROUND-storey room —
 * the foot of the staircase, by construction rather than by an offset
 * particular to one villa.
 *
 * ⚠️ THE TEST IS WHAT YOU STAND ON, NOT POLYGON CONTAINMENT (2.458.0): a
 * stairwell's XZ sits inside whatever room surrounds it, so containment
 * answered yes at the first sample and the walker landed mid-flight. `standAt`
 * carries the floor, the stairwell and the headroom tests.
 *
 * Outward in rings, 1–8 m, 12 directions; unchanged with no ground rooms
 * (calibration has not run).
 */
export function stairFoot(w: SpawnWorld, x: number, z: number): { x: number; z: number } {
  const ground = w.groundRooms();
  if (!ground.length) return { x, z };
  const atGround = (px: number, pz: number) =>
    standAt(w, px, pz, 1).ok && ground.some((r) => pointInPolygon(px, pz, r.pts));
  if (atGround(x, z)) return { x, z };
  for (let radius = 1; radius <= 8; radius += 1) {
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const px = x + Math.cos(a) * radius, pz = z + Math.sin(a) * radius;
      if (atGround(px, pz)) return { x: px, z: pz };
    }
  }
  return { x, z };
}

/** Which end of a straight flight is its BOTTOM, from the tread heights
 *  probed near each end — and the way up from there (+1 / −1 along the axis). */
export function flightBottom(loEnd: number, hiEnd: number, loY: number, hiY: number): { bottom: number; up: number } {
  const bottom = loY <= hiY ? loEnd : hiEnd;
  const up = Math.sign((loY <= hiY ? hiEnd : loEnd) - bottom) || 1;
  return { bottom, up };
}

/** Where the stairs are, as the villa can say it — most trusted first. */
interface StairSigns {
  /** A room the plan names as a staircase (its centroid is mid-flight). */
  namedRoom?: { x: number; z: number } | null;
  /** A stair-NAMED mesh's plan centre (an entity like camera.staircase_2f_cam). */
  namedMesh?: { x: number; z: number } | null;
  /** The box around real stair geometry (split-structure GLBs only). */
  geometry?: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null;
}

/**
 * The stair candidate of the default spawn — the FOOT of the flight, on the
 * ground floor. Lived in SceneManager (2.496.261), casting its own rays and
 * computing an eye height pickSpawn then overwrote; now it is one more
 * candidate behind SpawnWorld, and its height is the floor's, like the rest.
 */
export function stairSpawn(w: SpawnWorld, signs: StairSigns): TeleportPoint | null {
  const groundAt = (x: number, z: number, target?: { x: number; y: number; z: number }): TeleportPoint => {
    const y = w.floorAt(x, z, 1) + w.eyeHeight;
    return { name: "Staircase", floor: 1, position: { x, y, z }, target: target ?? w.openestFacing(x, y - 0.1, z) };
  };
  // 1-2. A named stairwell or stair mesh marks the plan XZ — stairFoot, NOT
  //      the centre: the centre of a stairwell is mid-flight.
  for (const at of [signs.namedRoom, signs.namedMesh]) {
    if (!at) continue;
    const foot = stairFoot(w, at.x, at.z);
    return groundAt(foot.x, foot.z);
  }
  // 3. Real stair geometry: find which end of the flight is its bottom from
  //    the tread heights near each end, and stand 1.2 m before it, facing up.
  const g = signs.geometry;
  if (!g || !w.castDownStair) return null;
  const alongX = g.max.x - g.min.x >= g.max.z - g.min.z;
  const crossC = alongX ? (g.min.z + g.max.z) / 2 : (g.min.x + g.max.x) / 2;
  const loEnd = alongX ? g.min.x : g.min.z;
  const hiEnd = alongX ? g.max.x : g.max.z;
  const span = hiEnd - loEnd || 1;
  const tread = (along: number): number =>
    w.castDownStair!(alongX ? along : crossC, g.max.y + 2, alongX ? crossC : along, g.max.y - g.min.y + 4) ?? Infinity;
  const { bottom, up } = flightBottom(loEnd, hiEnd, tread(loEnd + span * 0.1), tread(hiEnd - span * 0.1));
  const standAlong = bottom - up * 1.2;
  const x = alongX ? standAlong : crossC;
  const z = alongX ? crossC : standAlong;
  const ahead = standAlong + up * 3;
  const eyeY = w.floorAt(x, z, 1) + w.eyeHeight;
  return groundAt(x, z, { x: alongX ? ahead : crossC, y: eyeY + 0.3, z: alongX ? crossC : ahead });
}

/** The ground-floor rooms a walker would expect to arrive in first, by the
 *  words a plan names them with (any language the owner writes in). */
const ARRIVAL_ROOM = /main|living|salon|séjour|sejour|hall|entr/i;

/**
 * The default first-person landing: ALWAYS the ground floor.
 *
 * ⚠️ EVERY CANDIDATE IS VALIDATED, AND THE CHAIN FALLS THROUGH ON FAILURE
 * (2.459.0) — the staircase spawn put the walker somewhere unstandable twice
 * while it was the only candidate consulted.
 *
 * ⚠️ THE STAIRCASE IS LAST, AND THAT IS THE OWNER'S CALL (2.460.0): four
 * releases could not make it produce a spot a person can stand in, and the
 * owner asked three times to arrive on the ground floor. A ROOM's centroid is
 * open floor by construction. Order: an arrival room (living, hall, entry…),
 * any ground room, the stair foot, any room at all.
 *
 * The eye goes on the surface `standAt` validated, not the point's own y —
 * on a split level that was the slab UNDER a raised room.
 */
export function pickSpawn(
  w: SpawnWorld, points: readonly TeleportPoint[] | null | undefined, stairs: () => TeleportPoint | null,
  log: (line: string) => void = () => {},
): TeleportPoint {
  const ground = (p: TeleportPoint) => p.floor === 1;
  const candidates: Array<[string, () => TeleportPoint | null | undefined]> = [
    ["namedRoom", () => points?.find((p) => ground(p) && ARRIVAL_ROOM.test(p.name))],
    ["groundRoom", () => points?.find(ground)],
    ["stairFoot", stairs],
    ["anyPoint", () => points?.[0]],
  ];
  for (const [why, get] of candidates) {
    const p = get();
    if (!p) continue;
    // clear of furniture when a clear spot is near (clearStand); else, as before, the point itself if one can stand there
    const s = clearStand(w, p.position.x, p.position.z, p.floor, log)
      ?? ((t) => (t.ok ? { x: p.position.x, z: p.position.z, y: t.y } : null))(standAt(w, p.position.x, p.position.z, p.floor));
    if (!s) { log(`spawn: REJECTED ${why} "${p.name}" — no spot to stand on near it`); continue; }
    log(`spawn: ${why} "${p.name}" floor=${p.floor} at=${s.x.toFixed(1)},${s.z.toFixed(1)} standY=${s.y.toFixed(2)}`);
    return { ...p, position: { x: s.x, y: s.y + w.eyeHeight, z: s.z } };
  }
  // Nothing validated. Say so — silently falling back to the origin is how a
  // spawn bug reads as "the villa loaded somewhere strange".
  const fallback = points?.find(ground) ?? points?.[0];
  log(`spawn: NO standable candidate — using ${fallback ? `"${fallback.name}"` : "origin"}`);
  return fallback ?? {
    name: "Start", floor: 1, position: { x: 0, y: w.eyeHeight, z: 0 }, target: { x: 0, y: 1.6, z: 2 },
  };
}

/**
 * Into the room the user picked (overview → first person). The user's choice
 * is never refused, but it is STOOD IN like the default spawn: on a split
 * level the eye goes on the room's real surface, not the slab probed beneath
 * it (it used to skip this check), and it faces open space.
 */
export function roomSpawn(w: SpawnWorld, room: TeleportPoint, log: (line: string) => void = () => {}): TeleportPoint {
  // clear of the room's furniture when a clear spot is near (clearStand); else, as before, the asked spot itself
  const c = clearStand(w, room.position.x, room.position.z, room.floor, log);
  const x = c?.x ?? room.position.x, z = c?.z ?? room.position.z;
  const s = c ? null : standAt(w, x, z, room.floor);
  const y = (c ? c.y : s && s.ok ? s.y : w.floorAt(x, z, room.floor)) + w.eyeHeight;
  return { name: room.name, floor: room.floor, position: { x, y, z }, target: w.openestFacing(x, y - 0.1, z) };
}
