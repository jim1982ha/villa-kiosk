// The sun and the moon in the overview (babylon/skyBodies.ts, skyDisc.ts,
// skyMoment.ts), through the REAL SkyDome and NightSky and Babylon's own orbit
// camera on NullEngine, and through skyBodies.placeBodies alone.
//
// The owner's rules (2026-12-24):
//   · the moon is far too far for the camera to move it: turning, tilting,
//     zooming and panning keep a body among the same stars;
//   · out of view it leaves the screen, it never sticks to its edge;
//   · in the overview the sky is lowered (his choice), so a body shows above the
//     villa when facing its side; true compass side, higher as it really climbs.
// And from 2026-10-17: the real clock places them, never Settings' preview.
// 2.496.1101 (an arc round the villa, held at the edge) fails the first two.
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
const { placeBodies } = await import("@/babylon/skyBodies");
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
  return { scene, cam, sky, sun: scene.getMeshByName("sunDisc"), moon: scene.getMeshByName("moon"), stars: scene.getMeshByName("starsBright") };
}
const moonLook = (dir) => ({ dir, fraction: 0.6, angle: -1, parallacticAngle: 0 });
const moment = (sun, moon) => ({ light: { isDay: sun.y > 0, nightT: 1, dir: [0, -1, 0] }, skySun: sun, sun, moon: moonLook(moon), moonT: 1, realAltitude: 0, altitude: 0, azimuth: 0 });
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

// ── 1. FIXED AMONG THE STARS, NEVER HELD AT THE EDGE ───────────────────────
{
  const r = rig();
  r.sky.update(moment(toward(deg(25), deg(100)), toward(deg(45), deg(217))));
  pose(r, 0, 1);
  const fromEye = (m) => m.computeWorldMatrix(true).getTranslation().subtract(r.cam.globalPosition);
  const first = new Map([r.sun, r.moon].map((m) => [m, fromEye(m)]));
  let poses = 0, seen = 0, low = 0, near = 0, stuck = 0, moved = 0;
  for (let a = 0; a < 360; a += 7.5) for (let i = 0; i <= 12; i++) for (const radius of [4, 60, 200]) for (const [x, z] of [[0, 0], [18, -10]]) {
    pose(r, deg(a), BETA_MIN + ((BETA_MAX - BETA_MIN) * i) / 12, radius, x, z);
    poses++;
    for (const m of [r.sun, r.moon]) {
      if (Vector3.Distance(fromEye(m), first.get(m)) > 1e-3) moved++;
      const s = screen(r, m), inView = s.z > 0 && s.z < 1 && s.x > 0 && s.x < 1 && s.y > 0 && s.y < 1;
      if (!shown(m)) continue;
      if (inView) { seen++; if (s.y > 0.5) low++; } else stuck++;
      if (fromEye(m).length() < radius * 1.5) near++;
    }
  }
  ck(`turn, tilt, zoom, pan (${poses} poses): the sun and the moon keep one place in the sky, as the stars do`, moved === 0 && r.stars.infiniteDistance, moved);
  ck(`  ...seen above the middle of the view (${seen} times), never under the villa`, low === 0 && seen > 100, { seen, low });
  ck(`  ...and out of view they are really off the screen (${stuck} times), not brought back to its edge`, stuck > 100, stuck);
  ck("  ...drawn beyond the villa at every zoom, so the house hides them", near === 0, near);
}

// ── 2. SEEN WHEN FACING ITS SIDE, HIGHER AS IT CLIMBS ──────────────────────
{
  const r = rig();
  const missing = [], side = [], order = [];
  for (const az of [0, 100, 217, 300]) {
    let last = Infinity;
    for (const alt of [5, 25, 45, 65, 85]) {
      r.sky.update(moment(toward(deg(alt), deg(az)), toward(deg(alt), deg(az))));
      const at = [];
      for (let tilt = 10; tilt <= 60; tilt += 2) {
        pose(r, FACE(deg(az)), deg(90 - tilt));
        for (const m of [r.sun, r.moon]) {
          const s = screen(r, m);
          if (shown(m) && s.y > 0 && s.y < 0.5) { at.push(tilt); if (Math.abs(s.x - 0.5) > 1e-6) side.push({ az, alt, x: s.x }); }
        }
      }
      if (!at.length) missing.push({ az, alt });
      pose(r, FACE(deg(az)), deg(60));
      const y = screen(r, r.moon).y;
      if (!(y < last)) order.push({ az, alt });
      last = y;
      if (Vector3.Distance(r.sun.position, r.moon.position) > 1e-9) side.push({ az, alt, why: "sun and moon apart" });
    }
  }
  ck("facing a body's side, it shows above the villa at some tilt, at every height", missing.length === 0, missing);
  ck("  ...straight ahead (its true compass side), the sun and the moon by the same rule", side.length === 0, side.slice(0, 3));
  ck("  ...and higher in the view as it really climbs", order.length === 0, order);
  r.sky.update(moment(toward(deg(-5), deg(270)), toward(deg(-5), deg(90))));
  ck("once set they are gone, glow and all", !["sunDisc", "sunGlow", "moon", "moonGlow"].some((n) => r.scene.getMeshByName(n).isEnabled()));
}

// ── 3. THE REAL CLOCK, NEVER SETTINGS' PREVIEW (owner, 2026-10-17) ─────────
const VILLA_AT = { latitude: -8.6, longitude: 115.2, northOffsetDeg: 0 };
{
  const NIGHT = new Date("2026-12-24T14:43:00Z"), DAY = new Date("2026-10-16T06:00:00Z");   // 22:43 and 14:00 there
  const UP = { x: 0, y: 1, z: 0 };   // looking level: only the sky decides
  const place = (m, up = { x: 0, y: -1, z: 0 }) => placeBodies({ sun: m.sun, moon: m.moon.dir, moonT: m.moonT }, up);
  const real = place(skyMoment(NIGHT, VILLA_AT));
  for (const preview of ["day", "night"]) {
    const p = place(skyMoment(NIGHT, VILLA_AT, preview));
    ck(`22:43 with the "${preview}" preview: no sun, the moon where it really is`, p.sun === null && JSON.stringify(p.moon) === JSON.stringify(real.moon) && p.moon !== null);
  }
  const noon = place(skyMoment(DAY, VILLA_AT, "night"));
  ck('14:00 with the "night" preview: the sun is still up, the moon is not drawn', noon.sun?.alpha > 0.5 && !(noon.moon?.alpha > 0), noon);
  ck("  ...a body in the lower half of the view is not drawn", place(skyMoment(DAY, VILLA_AT), UP).sun.alpha === 0);

  const heading = (v) => ((Math.atan2(v.x, v.z) * 180) / Math.PI + 360) % 360;
  const off = [];
  for (const hN of [0, 37, 90, 180, 200, 271, 315, 359.6]) for (const t of ["2026-10-16T22:30:00Z", "2026-10-17T04:00:00Z", "2026-10-17T09:30:00Z"]) {
    const d = new Date(t), m = skyMoment(d, { ...VILLA_AT, northOffsetDeg: northOffsetFacing(hN) });
    const bearing = (getSunPosition(d, VILLA_AT.latitude, VILLA_AT.longitude).azimuth * 180) / Math.PI + 180;   // compass: 0 = north, clockwise
    const err = Math.abs((((heading(m.sun) - (hN + bearing)) % 360) + 540) % 360 - 180);
    if (err > 0.6) off.push({ hN, t, err: +err.toFixed(1) });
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
  r.sky.setHorizonDrop(DROP);
  ck("back to the overview: the lowered place again", shown(r.moon) && Vector3.Distance(r.moon.position.clone().normalize(), lowered) < 1e-9);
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

done("✅ sun and moon: fixed among the stars, never held at the edge, the real clock");
