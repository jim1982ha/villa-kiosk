// src/babylon/skyBodies.ts
// Where the sun and the moon are drawn in the sky, from their TRUE direction:
// pure numbers, no Babylon. placeBodies is the one place that decides, for BOTH
// bodies, where each is and whether it shows; SkyDome (the sun) and NightSky
// (the moon) only paint what it says.
//
// ── THE OVERVIEW: PART OF THE MODEL (owner, 2026-12-25) ───────────────────
// The overview is a model of the villa held in the hand, and a body belongs to
// it like a palm tree or the gate: a POINT just outside the garden, on its true
// compass side, a little above the ground, higher as it really climbs. Turned,
// tilted, slid or zoomed, it stays over the same part of the garden. Out of
// view it is out of view; between the viewer and the villa it is not drawn, or
// it would float in front of the house. The hour moves it, the camera never.
// Its height is the drawing's own (at its true one it would be off the top of
// the screen); the villa's light keeps the true direction. A ring round the
// garden and a dashed line say it is a marker (skyRing.ts).
//
// ── WALKING: THE TRUE SKY ─────────────────────────────────────────────────
// Standing in the villa, a body is in its true direction, as far as the stars.
//
// By day the sun, at night the moon, by the REAL clock (owner, 2026-10-17):
// Settings' day/night preview never moves a body.
//
// ⚠️ TRIED AND GIVEN UP, so nobody comes back to them:
//   · 2.496.290–389 placed a body round the villa's outline by the camera's
//     heading: it went round the villa as the camera turned.
//   · 2.496.391–1101 made it a point on an arc 1.1 villa lengths round the
//     villa at its TRUE height, held at the screen's edge when out of view: so
//     high it swung at every tilt, and it stuck to the edge.
//   · 2.496.1102–1103 fixed it among the stars: turned, it slid along behind
//     the villa, from the gate to the pool.
// Known and accepted: where the real sun passes nearly overhead, its compass
// side turns quickly around noon; and the stars, far away, move behind it.

export interface Vec3 { x: number; y: number; z: number }

const RAD = Math.PI / 180;

/** A body fades over this band of TRUE altitude as it rises and sets. */
const SET_LOW = -1 * RAD;
const SET_HIGH = 3 * RAD;

/** The point's distance from the villa's centre, in lengths from the centre to
 *  the model's corner: just outside the garden whatever its shape. */
export const OUTSIDE = 1.1;
/** Its height over the ground at the horizon and at the zenith, in the same
 *  lengths: low, so that it shows above the villa at the usual tilts and a
 *  tilt hardly shifts it against the garden. */
const LOWEST = 0.12;
const HIGHEST = 0.4;
/** Nearer than this many of those lengths, a body looks no bigger. */
const NEAREST = 2.5;
/** How far onto the viewer's side of the villa a body fades out: shown whole
 *  beside or beyond the centre, gone at this cosine. */
const VIEWERS_SIDE = -0.3;

function smooth(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** How much the sun's disc warms toward the horizon, over the last 25° of
 *  TRUE altitude: 0 high (white core), 1 on the horizon (orange) — the same
 *  reddening the sky shader does behind it, so the two agree. */
export function sunWarmth(alt: number): number {
  return Math.max(0, 1 - alt / (25 * RAD));
}

/** Where the bodies really are this moment (skyMoment): each a direction FROM
 *  the villa TOWARD the body; `moonT` the moon's night fade, 0..1. */
export interface BodiesNow { sun: Vec3; moon: Vec3 | null; moonT: number }

/** The villa as a body needs it: the centre of its ground, and the length from
 *  there to the model's corner. */
export interface VillaBox { x: number; y: number; z: number; reach: number }

export function villaBox(min: Vec3, max: Vec3): VillaBox {
  return { x: (min.x + max.x) / 2, y: min.y, z: (min.z + max.z) / 2, reach: Math.hypot(max.x - min.x, max.z - min.z) / 2 };
}

/** The overview: its villa, where the eye is and which way it looks (unit). */
export interface Overview { villa: VillaBox; eye: Vec3; forward: Vec3 }

/** A body as drawn: the unit direction from the eye, how large against its
 *  usual size, how opaque; its TRUE altitude and compass side (radians); in
 *  the overview, its point in the model. */
export interface Placed { at: Vec3 | null; dir: Vec3; scale: number; alpha: number; alt: number; az: number }

/** Where the sun and the moon are drawn: null once set. `overview` null when
 *  walking — the sun's disc is then off, the sky material draws the real one. */
export function placeBodies(now: BodiesNow, overview: Overview | null): { sun: Placed | null; moon: Placed | null } {
  const moonT = Math.max(0, Math.min(1, now.moonT));
  return {
    sun: overview ? place(now.sun, 1, overview) : null,
    moon: now.moon ? place(now.moon, moonT, overview) : null,
  };
}

function place(d: Vec3, strength: number, overview: Overview | null): Placed | null {
  const h = Math.hypot(d.x, d.z), alt = Math.atan2(d.y, h);
  const fade = strength * Math.max(0, Math.min(1, (alt - SET_LOW) / (SET_HIGH - SET_LOW)));
  if (alt <= SET_LOW) return null;
  // Exactly overhead has no compass side: north stands in for that instant.
  const x = h > 1e-9 ? d.x / h : 0, z = h > 1e-9 ? d.z / h : 1, az = Math.atan2(x, z);
  if (!overview) {
    const l = Math.hypot(d.x, d.y, d.z);
    return { at: null, dir: { x: d.x / l, y: d.y / l, z: d.z / l }, scale: 1, alpha: fade, alt, az };
  }
  const { villa, eye, forward } = overview;
  const up = LOWEST + (Math.max(0, alt) / (Math.PI / 2)) * (HIGHEST - LOWEST);
  const at = { x: villa.x + villa.reach * OUTSIDE * x, y: villa.y + villa.reach * up, z: villa.z + villa.reach * OUTSIDE * z };
  const to = { x: at.x - eye.x, y: at.y - eye.y, z: at.z - eye.z };
  const l = Math.hypot(to.x, to.y, to.z) || 1;
  // 1 straight beyond the villa's centre, 0 beside it, −1 on the viewer's side
  const beyond = (x * forward.x + z * forward.z) / (Math.hypot(forward.x, forward.z) || 1);
  return {
    at, dir: { x: to.x / l, y: to.y / l, z: to.z / l }, scale: Math.min(1, (NEAREST * villa.reach) / l),
    alpha: fade * smooth(1 - beyond / VIEWERS_SIDE), alt, az,
  };
}
