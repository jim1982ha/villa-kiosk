// src/babylon/skyBodies.ts
// Where the sun and the moon are drawn in the sky, from their TRUE direction:
// pure numbers, no Babylon. placeBodies is the one place that decides, for BOTH
// bodies, where each is and whether it shows; SkyDome (the sun) and NightSky
// (the moon) only paint what it says.
//
// ── THE ONE RULE (owner, 2026-12-24): FIXED AMONG THE STARS ────────────────
// "The moon is too far in the sky for the camera angle to move it": a body is a
// fixed DIRECTION of the sky, the hour's, drawn at sky distance like the stars.
// Turning, tilting or zooming only changes which piece of sky is seen. Out of
// view it is out of view: it never waits at the screen's edge. SLIDING the
// overview moves the villa under the hand, so the whole sky slides with it, a
// body keeping its place over the villa and among the stars (skyDisc.skyTurn,
// after the direction decided here).
//
// The overview looks DOWN on the villa and sees at most ~13° above the true
// horizon, where the sun is for an hour a day. So there the sky from horizon to
// zenith is drawn LOWERED into OVERVIEW_HORIZON..OVERVIEW_ZENITH (owner's
// choice, the same day, over the exact height): true compass side, lower than
// in reality, the hours in their order. Walking draws the true direction.
//
// The camera decides one thing: a lowered sky lies below eye level, so with the
// view tilted flat a body can fall in the lower half of the view, under the
// villa's ground. It fades out there (beyondFade), and is never moved.
//
// By day the sun, at night the moon, by the REAL clock (owner, 2026-10-17):
// Settings' day/night preview never moves a body.
//
// ⚠️ TRIED AND GIVEN UP, so nobody comes back to them:
//   · 2.496.290–389 placed a body round the villa's outline by the camera's
//     heading: it went round the villa as the camera turned.
//   · 2.496.391–1101 made it a point on an arc 1.1 villa lengths round the
//     villa, held at the screen's edge when out of view: so near, it slid
//     across the stars at every tilt and zoom, and it stuck to the edge.
// Known and accepted: where the real sun passes nearly overhead, its compass
// side turns quickly around noon.

export interface Vec3 { x: number; y: number; z: number }

const RAD = Math.PI / 180;

/** A body fades over this band of TRUE altitude as it rises and sets. */
const SET_LOW = -1 * RAD;
const SET_HIGH = 3 * RAD;

/** Where the overview draws the horizon and the zenith, from eye level. A
 *  direction shows while it is in the upper half of the view, a window of ~23°
 *  of tilt: these cover the tilts from almost flat to well down. */
const OVERVIEW_HORIZON = -24 * RAD;
const OVERVIEW_ZENITH = -8 * RAD;

/** Above the middle of the view, over how much a body fades in. */
const BEYOND_BAND = 6 * RAD;

function smooth(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** 1 when `dir` is in the upper half of the view (as with the villa centred,
 *  before the sky slides), 0 in the lower half, smooth between. `up` is the camera's own up direction (unit). */
function beyondFade(dir: Vec3, up: Vec3): number {
  return smooth((dir.x * up.x + dir.y * up.y + dir.z * up.z) / Math.sin(BEYOND_BAND));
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

/** A body in the sky: the unit direction it is drawn in, how opaque it is, and
 *  its TRUE altitude. */
export interface InSky { dir: Vec3; alpha: number; alt: number }

/**
 * Where the sun and the moon are drawn, and how opaque: null once set.
 * `overviewUp` is the overview camera's up direction, null when walking — the
 * sun's disc is then off, as the sky material draws the real one.
 */
export function placeBodies(now: BodiesNow, overviewUp: Vec3 | null): { sun: InSky | null; moon: InSky | null } {
  const moonT = Math.max(0, Math.min(1, now.moonT));
  return {
    sun: overviewUp ? inSky(now.sun, 1, overviewUp) : null,
    moon: now.moon ? inSky(now.moon, moonT, overviewUp) : null,
  };
}

function inSky(d: Vec3, strength: number, overviewUp: Vec3 | null): InSky | null {
  const h = Math.hypot(d.x, d.z), alt = Math.atan2(d.y, h);
  const fade = Math.max(0, Math.min(1, (alt - SET_LOW) / (SET_HIGH - SET_LOW)));
  if (!(fade > 0)) return null;
  const drawn = overviewUp
    ? OVERVIEW_HORIZON + (Math.max(0, alt) / (Math.PI / 2)) * (OVERVIEW_ZENITH - OVERVIEW_HORIZON)
    : alt;
  // Exactly overhead has no compass side: north stands in for that instant.
  const c = Math.cos(drawn), ux = h > 1e-9 ? d.x / h : 0, uz = h > 1e-9 ? d.z / h : 1;
  const dir = { x: ux * c, y: Math.sin(drawn), z: uz * c };
  return { dir, alpha: strength * fade * (overviewUp ? beyondFade(dir, overviewUp) : 1), alt };
}
