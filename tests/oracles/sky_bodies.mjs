// The sun and the moon in the overview (babylon/skyBodies.ts, skyDisc.ts,
// skyMoment.ts), through the REAL SkyDome and NightSky and Babylon's own orbit
// camera on NullEngine, and through skyBodies.placeBodies alone.
//
// The owner's rules (2026-12-25), as on an architect's sun path:
//   · in the overview the sun and the moon belong to the villa's model: turned,
//     tilted, slid or zoomed, a body stays over the same part of the garden
//     (at infinity it slid from the gate to the pool as he turned);
//   · on its true compass side, higher as it really climbs; out of view it
//     leaves the screen, never held at its edge; never in front of the house;
//   · walking, the real sky.
// And from 2026-10-17: the real clock places them, never Settings' preview.
import { ck, done } from "../consistency/check.mjs";
// The discs are painted procedurally; placement needs no pixels.
globalThis.OffscreenCanvas ??= class {
  constructor(w, h) { this.width = w; this.height = h; }
  getContext() { return new Proxy({}, { get: () => () => ({ addColorStop() {} }) }); }
};
const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
const { Scene } = await import("@babylonjs/core/scene.js");
const { ArcRotateCamera } = await import("@babylonjs/core/Cameras/arcRotateCamera.js");
const { Matrix, Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
const { SkyDome } = await import("@/babylon/SkyDome");
const { NightSky } = await import("@/babylon/NightSky");
const { BETA_MIN, BETA_MAX } = await import("@/babylon/overviewPose");
const { placeBodies, villaBox } = await import("@/babylon/skyBodies");
const { skyMoment, northOffsetFacing } = await import("@/babylon/skyMoment");
const { getSunPosition } = await import("@/utils/sunCalc");

const DROP = 700;   // SceneManager's OVERVIEW_HORIZON_DROP
const deg = (d) => (d * Math.PI) / 180;
const toward = (alt, az) => new Vector3(Math.sin(az) * Math.cos(alt), Math.sin(alt), Math.cos(az) * Math.cos(alt));
const FACE = (az) => -Math.PI / 2 - az;   // ArcRotate alpha that looks toward compass side `az`

function rig() {
  const scene = new Scene(new NullEngine({ renderWidth: 1376, renderHeight: 640, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 }));
  const cam = new ArcRotateCamera("ov", -Math.PI / 2, 1.0, 60, new Vector3(0, 1, 0), scene);
  cam.fov = 0.8;
  scene.activeCamera = cam;
  const sky = new SkyDome(scene);
  sky.setMoon(new NightSky(scene));
  sky.setHorizonDrop(DROP);
  sky.setVilla({ x: -20, y: 0, z: -12 }, { x: 20, y: 6, z: 12 });   // a made-up villa, centred on the origin
  return { scene, cam, sky, sun: scene.getMeshByName("sunDisc"), moon: scene.getMeshByName("moon") };
}
const moonLook = (dir) => ({ dir, fraction: 0.6, angle: -1, parallacticAngle: 0 });
const moment = (sun, moon) => ({ light: { isDay: sun.y > 0, nightT: 1, dir: [0, -1, 0] }, skySun: sun, sun, moon: moonLook(moon), moonT: 1, north: 0, realAltitude: 0, altitude: 0, azimuth: 0 });
function pose(r, alpha, beta, radius = 60, x = 0, z = 0) {
  r.cam.target = new Vector3(x, 1, z);
  r.cam.alpha = alpha; r.cam.beta = beta; r.cam.radius = radius;
  r.scene.render();
}
const shown = (m) => m.isEnabled() && m.material.alpha > 0.01;
/** Where a mesh's centre lands on screen as drawn (its world matrix, after the camera carries it). */
function screen(r, mesh) {
  const vp = r.cam.viewport.toGlobal(1376, 640);
  const s = Vector3.Project(mesh.computeWorldMatrix(true).getTranslation(), Matrix.Identity(), r.cam.getViewMatrix().multiply(r.cam.getProjectionMatrix()), vp);
  return { x: s.x / vp.width, y: s.y / vp.height, z: s.z };
}

// ── 1. PART OF THE MODEL ───────────────────────────────────────────────────
// Its place is found from what is DRAWN, not from what the code says: the lines
// of sight to it from two far apart views must cross at one point of the world.
const flat = (r, p) => Vector3.Project(p, Matrix.Identity(), r.cam.getViewMatrix().multiply(r.cam.getProjectionMatrix()), r.cam.viewport.toGlobal(1376, 640));
function sight(r, m) {
  const eye = r.cam.globalPosition.clone();
  return { eye, way: m.computeWorldMatrix(true).getTranslation().subtract(eye).normalize() };
}
function crossing(a, c) {
  const w = a.eye.subtract(c.eye), k = Vector3.Dot(a.way, c.way), d = Vector3.Dot(a.way, w), e = Vector3.Dot(c.way, w);
  const s = (k * e - d) / (1 - k * k), t = (e - k * d) / (1 - k * k);
  const p = a.eye.add(a.way.scale(s)), o = c.eye.add(c.way.scale(t));
  return { at: p.add(o).scale(0.5), gap: Vector3.Distance(p, o) };
}
{
  const r = rig();
  r.sky.update(moment(toward(deg(25), deg(100)), toward(deg(45), deg(25))));
  const point = new Map();
  for (const m of [r.sun, r.moon]) {
    pose(r, deg(-120), deg(60)); const a = sight(r, m);
    pose(r, deg(-60), deg(40), 45, 6, 3); const c = crossing(a, sight(r, m));
    ck(`${m.name}: seen from two views, it stands at one point of the model`, c.gap < 1e-3, c);
    point.set(m, c.at);
  }
  const outside = (p) => Math.abs(p.x) > 20 || Math.abs(p.z) > 12;
  ck("  ...outside the garden, above the ground, on its true compass side", [...point].every(([m, p]) =>
    outside(p) && p.y > 0 && Math.abs(Math.atan2(p.x, p.z) - deg(m === r.sun ? 100 : 25)) < 1e-3), [...point.values()].map(String));
  let poses = 0, seen = 0, gone = 0;
  const moved = [], front = [], hidden = [];
  for (let a = 0; a < 360; a += 15) for (const tilt of [10, 20, 30, 45, 60, 87]) for (const radius of [6, 20, 45, 110]) for (const [x, z] of [[0, 0], [18, -10], [-15, 0]]) {
    pose(r, deg(a), deg(90 - tilt), radius, x, z);
    poses++;
    for (const m of [r.sun, r.moon]) {
      const p = point.get(m), s = screen(r, m), w = flat(r, p);
      const inView = s.z > 0 && s.z < 1 && s.x > 0 && s.x < 1 && s.y > 0 && s.y < 1;
      const forward = r.cam.getDirection(new Vector3(0, 0, 1)), side = (p.x * forward.x + p.z * forward.z) / (Math.hypot(p.x, p.z) * Math.hypot(forward.x, forward.z));
      if (inView && side >= 0 && !shown(m)) hidden.push({ m: m.name, a, tilt, radius, x, z });
      if (!shown(m)) continue;
      if (side < -0.3) front.push({ m: m.name, a, tilt, radius, x, z });
      if (!inView) { gone++; continue; }
      seen++;
      if (Math.hypot(s.x - w.x / 1376, s.y - w.y / 640) > 1e-3) moved.push({ m: m.name, a, tilt, radius, x, z });
    }
  }
  ck(`turned, tilted, slid, zoomed (${poses} views): the sun and the moon stay on their point of the villa's model (${seen} seen)`, moved.length === 0 && seen > 300, moved.slice(0, 3));
  ck(`  ...out of view they are off the screen (${gone}), not brought back to its edge`, gone > 100, gone);
  ck("  ...shown beyond and beside the villa, never on the viewer's side of it", hidden.length === 0 && front.length === 0, { hidden: hidden.slice(0, 2), front: front.slice(0, 2) });

  // The owner's two pictures: turned, the moon keeps to the same end of the villa (the gate's).
  const gate = new Vector3(10, 0, 13);
  const beside = [-125, -90, -60].map((a) => { pose(r, deg(a), deg(60)); return screen(r, r.moon).x - flat(r, gate).x / 1376; });
  ck("the villa turned by 65°, the moon stays by the gate", beside.every((d) => Math.abs(d) < 0.12), beside);
}

// ── 2. HEIGHT, THE USUAL VIEWS, THE RING ───────────────────────────────────
{
  const r = rig();
  const order = [], missing = [];
  let last = Infinity;
  for (const alt of [2, 25, 45, 65, 85]) {
    r.sky.update(moment(toward(deg(alt), deg(10)), toward(deg(alt), deg(10))));
    pose(r, FACE(deg(10)), deg(60), 45);
    const y = screen(r, r.moon).y;
    if (!(y < last)) order.push(alt);
    last = y;
    for (const tilt of [10, 20, 30]) for (const radius of [36, 45, 80]) {
      pose(r, FACE(deg(10)), deg(90 - tilt), radius);
      const s = screen(r, r.moon);
      if (!(s.y > 0 && s.y < 0.5 && Math.abs(s.x - 0.5) < 0.05) || (alt > 3 && !shown(r.moon))) missing.push({ alt, tilt, radius, y: s.y });
    }
  }
  ck("higher over the villa as it really climbs", order.length === 0, order);
  ck("facing its side at the usual tilts and zooms, a body is on screen at every height", missing.length === 0, missing.slice(0, 4));

  const part = (n) => r.scene.getMeshByName(n);
  r.sky.update(moment(toward(deg(-40), deg(200)), toward(deg(45), deg(25))));
  pose(r, FACE(deg(10)), deg(60), 45);
  const line = part("skyRay"), end = (z) => Vector3.TransformCoordinates(new Vector3(0, 0, z), line.computeWorldMatrix(true));
  const tip = flat(r, end(1)), moon = screen(r, r.moon);
  ck("the dashed line runs from the moon to the villa's centre", line.isEnabled() && Math.hypot(tip.x / 1376 - moon.x, tip.y / 640 - moon.y) < 1e-3 && Vector3.Distance(end(0), Vector3.Zero()) < 1e-6, { tip, moon });
  ck("the ring goes round the garden, north marked on the model's true north", part("skyRing").isEnabled() && part("skyRing").scaling.x > Math.hypot(20, 12)
     && part("skyNorth").isEnabled() && Math.abs(part("skyNorth").position.x) < 1e-6 && part("skyNorth").position.z > 12);
  // Zoomed in on any room, from straight above or tilted: the line and the ring are fine or gone, never a band.
  const a = end(0).clone(), way = end(1).subtract(a);
  const thick = [], px = (width, away) => (width / away) * (320 / Math.tan(0.4));
  let fine = 0;
  for (const radius of [4, 6, 8, 12, 20, 30, 45, 80]) for (const x of [-15, -6, 0, 6, 15]) for (const z of [-9, 0, 9]) for (const tilt of [20, 45, 87]) {
    pose(r, FACE(deg(25)), deg(90 - tilt), radius, x, z);
    const eye = r.cam.globalPosition;
    // Where they stand is known here: the line from the villa's centre to the moon, the ring's circle.
    const t = Math.max(0, Math.min(1, Vector3.Dot(eye.subtract(a), way) / way.lengthSquared()));
    const toLine = Vector3.Distance(eye, a.add(way.scale(t))), toRing = Math.hypot(Math.hypot(eye.x, eye.z) - part("skyRing").scaling.x, eye.y);
    if (line.isEnabled()) { if (px(line.scaling.x, toLine) > 4) thick.push({ px: px(line.scaling.x, toLine), radius, x, z, tilt }); else fine++; }
    // both limits, in the made-up villa's metres (reach 23.3): the line gone at 11.6, whole at 21; the ring gone at 7, whole at 14
    if (line.isEnabled() !== toLine > 11.8 && Math.abs(toLine - 11.7) > 0.3) thick.push({ toLine, radius, x, z, tilt });
    if (toLine > 21.1 && line.material.alpha < 0.44) thick.push({ faint: toLine, radius, x, z, tilt });
    if (part("skyRing").isEnabled() !== toRing > 7.1 && Math.abs(toRing - 7.1) > 0.3) thick.push({ toRing, radius, x, z, tilt });
  }
  ck(`zoomed in on a room, no band across it: the dashed line is under 4 px wide wherever it shows (${fine})`, thick.length === 0 && fine > 50, thick.slice(0, 4));
  pose(r, FACE(deg(205)), deg(60), 45);
  ck("the moon on the viewer's side: neither it nor its line in front of the house", !shown(r.moon) && !line.isEnabled());
  r.sky.update({ ...moment(toward(deg(45), deg(10)), toward(deg(45), deg(10))), north: null });
  ck("no location known: no ring, north or line round a made-up sun", !["skyRing", "skyNorth", "skyRay"].some((n) => part(n).isEnabled()));
  pose(r, FACE(deg(10)), deg(60), 45);
  r.sky.update(moment(toward(deg(-5), deg(270)), toward(deg(-5), deg(90))));
  ck("once set they are gone, glow and line, the ring stays", !["sunDisc", "sunGlow", "moon", "moonGlow", "skyRay"].some((n) => part(n).isEnabled()) && part("skyRing").isEnabled());
}

// ── 3. THE REAL CLOCK, NEVER SETTINGS' PREVIEW (owner, 2026-10-17) ─────────
const VILLA_AT = { latitude: -8.6, longitude: 115.2, northOffsetDeg: 0 };
{
  const NIGHT = new Date("2026-12-24T14:43:00Z"), DAY = new Date("2026-10-16T06:00:00Z");   // 22:43 and 14:00 there
  const villa = villaBox({ x: -20, y: 0, z: -12 }, { x: 20, y: 6, z: 12 });
  /** From a view facing the body asked about, so that only the hour decides. */
  const place = (m, face) => placeBodies({ sun: m.sun, moon: m.moon.dir, moonT: m.moonT },
    { villa, eye: { x: -face.x * 40, y: 25, z: -face.z * 40 }, forward: { x: face.x, y: -0.5, z: face.z } });
  const moonSide = skyMoment(NIGHT, VILLA_AT).moon.dir, sunSide = skyMoment(DAY, VILLA_AT).sun;
  const real = place(skyMoment(NIGHT, VILLA_AT), moonSide);
  for (const preview of ["day", "night"]) {
    const p = place(skyMoment(NIGHT, VILLA_AT, preview), moonSide);
    ck(`22:43 with the "${preview}" preview: no sun, the moon where it really is`, p.sun === null && JSON.stringify(p.moon) === JSON.stringify(real.moon) && p.moon !== null);
  }
  const noon = place(skyMoment(DAY, VILLA_AT, "night"), sunSide);
  ck('14:00 with the "night" preview: the sun is still up, the moon is not drawn', noon.sun?.alpha > 0.5 && !(noon.moon?.alpha > 0), noon);

  const heading = (v) => ((Math.atan2(v.x, v.z) * 180) / Math.PI + 360) % 360;
  const off = [];
  for (const hN of [0, 37, 90, 180, 200, 271, 315, 359.6]) for (const t of ["2026-10-16T22:30:00Z", "2026-10-17T04:00:00Z", "2026-10-17T09:30:00Z"]) {
    const d = new Date(t), m = skyMoment(d, { ...VILLA_AT, northOffsetDeg: northOffsetFacing(hN) });
    const bearing = (getSunPosition(d, VILLA_AT.latitude, VILLA_AT.longitude).azimuth * 180) / Math.PI + 180;   // compass: 0 = north, clockwise
    const err = Math.abs((((heading(m.sun) - (hN + bearing)) % 360) + 540) % 360 - 180);
    const errN = Math.abs((((m.north * 180) / Math.PI - hN) % 360 + 540) % 360 - 180);   // the ring's N
    if (err > 0.6 || errN > 0.6) off.push({ hN, t, err: +err.toFixed(1), errN });
  }
  ck("Set North, facing a model's real north whichever way it points: the sun is drawn on its true side (06:30 east, 17:30 west)", off.length === 0, off.slice(0, 3));
  // The near-conjunction of 2026-10-10: 3.7° apart in the real sky.
  const t = skyMoment(new Date("2026-10-10T09:14:00Z"), VILLA_AT);
  ck("the moon's compass is the sun's: 3.7° apart in the real sky, they are drawn together",
     Vector3.Dot(new Vector3(t.sun.x, t.sun.y, t.sun.z), new Vector3(t.moon.dir.x, t.moon.dir.y, t.moon.dir.z)) > Math.cos(deg(5)));
}

// ── 4. WALKING: THE TRUE SKY ───────────────────────────────────────────────
{
  const r = rig();
  const to = toward(deg(30), deg(20));
  r.sky.update(moment(to, to));
  pose(r, FACE(deg(20)), 1.1);
  const lowered = r.moon.position.clone().normalize();
  r.sky.setHorizonDrop(0);   // to the walk-through — no sky-clock tick
  ck("walking: the moon is at once in its TRUE direction, at sky distance",
     shown(r.moon) && r.moon.infiniteDistance && Vector3.Distance(r.moon.position.clone().normalize(), to) < 1e-9);
  ck("  ...and the sun's disc and both glows are off (the sky material draws the real sun)",
     !["sunDisc", "sunGlow", "moonGlow"].some((n) => r.scene.getMeshByName(n).isEnabled()));
  ck("  ...no ring, no north, no dashed line", !["skyRing", "skyNorth", "skyRay"].some((n) => r.scene.getMeshByName(n).isEnabled()));
  r.sky.setHorizonDrop(DROP);
  ck("back to the overview: by the villa again", shown(r.moon) && Vector3.Distance(r.moon.position.clone().normalize(), lowered) < 1e-9);
}

// ── 5. THE SKY DEBUG LINE NEVER THROWS (2.496.306: the whole app down when
// the evening sun was behind the opening view).
{
  const r = rig();
  r.sky.update(moment(toward(deg(10), deg(180)), toward(deg(10), deg(0))));
  pose(r, FACE(0), 0.2);
  ck("a sun the view does not show: the sky report says so instead of throwing", r.sky.sunReport().includes("hidden"), r.sky.sunReport());
  pose(r, FACE(deg(180)), 0.9);
  ck("  ...and facing it, the report gives its place", r.sky.sunReport().includes("drawn=10°@180°"), r.sky.sunReport());
}

// ── 6. ONE sun in the overview (owner, 2026-10-05): the sky material paints
// its own disc and glow at the TRUE direction; loading SkyDome must gate both
// on the overview's drop — and a Babylon upgrade that rewrites those lines
// must fail here, not ship a second sun.
{
  const { ShaderStore } = await import("@babylonjs/core/Engines/shaderStore.js");
  const { SKY_SUN_GATED } = await import("@/babylon/skyShader");
  const frag = ShaderStore.ShadersStore.skyPixelShader ?? "";
  ck("the sky's own sun disc and glow are off while the overview drops the horizon (the billboard is the sun)",
     SKY_SUN_GATED && frag.includes("sundisk*(cameraOffset.y>0.0?0.0:1.0)") && frag.includes("hgPhase(cosTheta,cameraOffset.y>0.0?0.0:mieDirectionalG)")
     && !frag.includes("L0+=(sunE*19000.0*Fex)*sundisk;"));
  ck("  ...walking (no drop) keeps them: the gate is the drop and nothing else", (frag.match(/cameraOffset\.y>0\.0\?0\.0:/g) ?? []).length === 2);
}

done("✅ sun and moon: part of the villa's model in the overview, the real sky walking, the real clock");
