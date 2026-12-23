// What a villa's surfaces reflect (src/babylon/surfaceShine.ts; owner, 2026-12-23: "each family of surface ... gets
// its own right amount of shine, and reflects the sun and VESTA's built-in sky. You would see polished floors and
// metal catch the light, and matt walls stay matt"; "released behind a setting you can switch, so you can compare old
// and new").
//
// What a person sees: a surface the file marks matt shows no reflection, from any side, sun or not; one the file
// marks shiny shows the sky, more as the eye nears the surface, and the sun's highlight where a mirror would show the
// sun; a duller surface, a dimmer and wider one; in a dark room, at night, nothing; with the setting off, the villa
// is drawn by the shader of before and its materials keep the values of before. Indoors the reflection is the room's
// light, never the sky's blue. A surface's own picture gives it its grain (owner: "Keep the table grain"): streaks in
// the picture bend the reflection, a flat colour or a far surface stays smooth.
import { ck, done } from "../consistency/check.mjs";
const { SHINE_TERM, GRAIN_TERM, SHINE, SurfaceShine, shineFor } = await import("@/babylon/surfaceShine");
const { BUILT_IN_SKY, skyAt, skyLinear } = await import("@/babylon/builtInSky");
const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
const { Scene } = await import("@babylonjs/core/scene.js");
const { PBRMaterial } = await import("@babylonjs/core/Materials/PBR/pbrMaterial.js");

// THE shader's own arithmetic (SHINE_TERM), run as it is written.
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const exp2 = (v) => 2 ** v;
const { max, min, sqrt, pow, abs, sign } = Math;
// THE grain's own arithmetic (GRAIN_TERM): the normal a reflection is computed with.
const grain = new Function("clamp", "sqrt", "abs", "sign", "gX", "gY", "gZ", "aX", "aY", "aZ", "bX", "bY", "bZ", "hA", "hB",
  GRAIN_TERM.map(([n, e]) => `const ${n} = ${e};`).join("\n") + "\nreturn [nX, nY, nZ];");
/** The normal of a floor seen from above, one screen pixel covering `px` metres of it, its picture's brightness
 *  changing by `hA` from a pixel to the next across (+x) and `hB` down the screen (+z). */
const floorNormal = (px, hA, hB) => grain(clamp, sqrt, abs, sign, 0, 1, 0, px, 0, 0, 0, 0, px, hA, hB);
const term = new Function("clamp", "exp2", "max", "min", "sqrt", "pow", "abs",
  "nX", "nY", "nZ", "vX", "vY", "vZ", "lX", "lY", "lZ", "rough",
  SHINE_TERM.map(([n, e]) => `const ${n} = ${e};`).join("\n") + "\nreturn { shR, shRy, shT, shA, shB, shDV, shFc };");
const unit = (x, y, z) => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; };
/** What a floor (its normal up) adds to a pixel, as the shader puts the terms together: the sky's part times the
 *  baked light, the sun's part times the sunlight the pixel received. `r0`/`r90`: what the file says the material
 *  reflects head-on and at a grazing angle. */
function floorAdds({ rough, r0, r90, eye, sun = [0, 1, 0], sunLit = 0, baked = 1, night = false, room = false, normal = [0, 1, 0] }) {
  const v = unit(...eye), l = unit(...sun);
  const t = term(clamp, exp2, max, min, sqrt, pow, abs, ...normal, ...v, ...l, rough);
  if (room) {
    const lit = Array.isArray(baked) ? baked : [baked, baked, baked];
    const k = SHINE.roomSide + (SHINE.roomAway - SHINE.roomSide) * t.shT;
    const part = lit.map((c) => c * k * (r0 * t.shA + r90 * t.shB));
    return { rgb: part, sky: part[1], sun: 0, all: part[1], t };
  }
  const to = skyLinear(t.shRy >= 0 ? BUILT_IN_SKY.sky : BUILT_IN_SKY.ground), h = skyLinear(BUILT_IN_SKY.horizon);
  let sky = h.map((c, i) => c + (to[i] - c) * t.shT);
  if (night) { const g = 0.2126 * sky[0] + 0.7152 * sky[1] + 0.0722 * sky[2]; sky = [g, g, g].map((c) => c * SHINE.night); }
  const skyPart = sky.map((c) => c * baked * (r0 * t.shA + r90 * t.shB));
  const sunPart = sunLit * (r0 + (r90 - r0) * t.shFc) * t.shDV;
  return { sky: skyPart[1], sun: sunPart, all: skyPart[1] + sunPart, t };
}
const MATT = { rough: 0.9, r0: 0, r90: 0 };          // a file's matt surface: reflection strength 0
const POLISHED = { rough: 0.35, r0: 0.08, r90: 1 }; // a file's shiny surface
const SATIN = { rough: 0.6, r0: 0.04, r90: 1 };
const HEAD_ON = [0, 1, 0.05], GRAZING = [0, 0.12, 1];
const LOW_SUN = unit(0, 0.5, -1);                   // in front of the viewer, over the floor
const MIRROR_EYE = [0, 0.5, 1];                     // where a mirror on the floor would show that sun

// ── matt stays matt ──
for (const eye of [HEAD_ON, GRAZING, MIRROR_EYE]) {
  const a = floorAdds({ ...MATT, eye, sun: LOW_SUN, sunLit: 1 });
  ck(`a matt surface reflects nothing (eye ${eye})`, a.all === 0, a.all);
}

// ── a shiny surface shows the sky, more at a grazing angle ──
const headOn = floorAdds({ ...POLISHED, eye: HEAD_ON }), grazing = floorAdds({ ...POLISHED, eye: GRAZING });
ck("a polished floor seen from above shows a little of the sky", headOn.sky > 0.01 && headOn.sky < 0.1, headOn.sky);
ck("seen along the floor it shows several times more", grazing.sky > 2 * headOn.sky, [headOn.sky, grazing.sky]);
ck("never more than the sky itself", grazing.sky < skyLinear(skyAt(1))[1], grazing.sky);

// ── the sun's highlight sits where a mirror would show the sun ──
const at = floorAdds({ ...POLISHED, eye: MIRROR_EYE, sun: LOW_SUN, sunLit: 0.4 });
const beside = floorAdds({ ...POLISHED, eye: [1, 0.5, 1], sun: LOW_SUN, sunLit: 0.4 });
ck("the sun's highlight is bright at the mirror angle", at.sun > 0.3, at.sun);
ck("and gone a step to the side", beside.sun < at.sun / 20, [at.sun, beside.sun]);
ck("no sunlight on the pixel (shade, night), no highlight", floorAdds({ ...POLISHED, eye: MIRROR_EYE, sun: LOW_SUN, sunLit: 0 }).sun === 0);

// ── a duller surface: a dimmer, wider highlight, a fainter sky ──
const satin = floorAdds({ ...SATIN, eye: MIRROR_EYE, sun: LOW_SUN, sunLit: 0.4 });
ck("a satin surface's highlight is dimmer than a polished one's", satin.sun < at.sun / 3 && satin.sun > 0, [satin.sun, at.sun]);
const satinBeside = floorAdds({ ...SATIN, eye: [0.35, 0.5, 1], sun: LOW_SUN, sunLit: 0.4 });
const polishedBeside = floorAdds({ ...POLISHED, eye: [0.35, 0.5, 1], sun: LOW_SUN, sunLit: 0.4 });
ck("and wider: off the mirror angle it keeps more of its peak", satinBeside.sun / satin.sun > polishedBeside.sun / at.sun,
  [satinBeside.sun / satin.sun, polishedBeside.sun / at.sun]);

// ── the baked light decides how much sky reaches the surface ──
ck("in a dark corner the sky is not reflected", floorAdds({ ...POLISHED, eye: GRAZING, baked: 0 }).sky === 0);
ck("in half light, half of it", Math.abs(floorAdds({ ...POLISHED, eye: GRAZING, baked: 0.5 }).sky / grazing.sky - 0.5) < 1e-9);
const nightLit = floorAdds({ ...POLISHED, eye: GRAZING, baked: 0.5, night: true });
ck("at night a lit room reflects less than by day", nightLit.sky > 0 && nightLit.sky < floorAdds({ ...POLISHED, eye: GRAZING, baked: 0.5 }).sky, nightLit.sky);

// ── indoors: the room's light, not the sky ──
const warm = [0.6, 0.5, 0.4];
const inRoom = floorAdds({ ...POLISHED, eye: [0, 1, 1], baked: warm, room: true });
ck("indoors a table reflects its room's light, in that light's colour (no blue from a sky it cannot see)",
  inRoom.rgb[0] > inRoom.rgb[2] && Math.abs(inRoom.rgb[0] / inRoom.rgb[2] - warm[0] / warm[2]) < 1e-9, inRoom.rgb);
ck("a matt surface indoors still reflects nothing", floorAdds({ ...MATT, eye: GRAZING, baked: warm, room: true }).all === 0);
ck("a dark room reflects nothing", floorAdds({ ...POLISHED, eye: GRAZING, baked: 0, room: true }).all === 0);

// ── the grain: the surface's own picture as its relief ──
const flat = floorNormal(0.002, 0, 0);
ck("a flat colour has no grain: the surface stays smooth", flat[0] === 0 && flat[1] === 1 && flat[2] === 0, flat);
const streak = floorNormal(0.002, 0.02, 0);       // brighter towards +x, from one pixel to the next
ck("a streak in the picture tilts the surface away from its brighter side", streak[0] < -0.1 && streak[1] > 0.7 && Math.abs(streak[2]) < 1e-9, streak);
ck("the other way for a streak the other way", floorNormal(0.002, -0.02, 0)[0] > 0.1);
ck("a stronger streak, a stronger tilt, never past 45 degrees", floorNormal(0.002, 0.04, 0)[0] < streak[0] && floorNormal(0.002, 50, 0)[1] > 0.7071,
  [floorNormal(0.002, 0.04, 0), floorNormal(0.002, 50, 0)]);
const justNear = floorNormal(SHINE.grainNear - 0.0005, 0.02, 0), justFar = floorNormal(SHINE.grainFar + 0.0005, 0.02, 0);
ck("near, the grain is whole; far, where a pixel covers too much, it is gone", justNear[0] < -0.01 && justFar[0] === 0 && justFar[1] === 1, [justNear, justFar]);
const smooth = floorAdds({ ...POLISHED, eye: MIRROR_EYE, sun: LOW_SUN, sunLit: 0.4 }), grained = floorAdds({ ...POLISHED, eye: MIRROR_EYE, sun: LOW_SUN, sunLit: 0.4, normal: streak });
ck("the grain changes what a shiny surface reflects", Math.abs(grained.all - smooth.all) > 0.01, [smooth.all, grained.all]);
ck("and changes nothing on a matt one", floorAdds({ ...MATT, eye: MIRROR_EYE, sun: LOW_SUN, sunLit: 0.4, normal: streak }).all === 0);

// ── the setting: off is the shader and the materials of before ──
const engineOf = (version) => { const e = new NullEngine(); Object.defineProperty(e, "webGLVersion", { get: () => version }); return e; };
const scene = new Scene(engineOf(2)); // a current device; an old one (WebGL1) is checked at the end
const mk = (name, set) => Object.assign(new PBRMaterial(name, scene), { metallic: 0, roughness: 0.64, environmentIntensity: 0, specularIntensity: 0 }, set);
const polished = mk("polished", { metallicF0Factor: 1 });
const matt = mk("matt", { roughness: 0.97, metallicF0Factor: 0 });
const noIndex = mk("noIndex", { indexOfRefraction: 1 });
const ownIndex = mk("ownIndex", { indexOfRefraction: 1.45 });
const before = [polished, matt, noIndex, ownIndex].map((m) => [m.roughness, m.metallic, m.metallicF0Factor, m.environmentIntensity, m.specularIntensity]);
const shine = new SurfaceShine([polished, matt, noIndex, ownIndex]);
const { Mesh } = await import("@babylonjs/core/Meshes/mesh.js");
const role = (name, extras) => Object.assign(new Mesh(name, scene), { metadata: { gltf: { extras } } });
const indoorWall = role("indoor", { vk_role: "structure", vk_level: 0, vk_exterior: false });
const garden = role("garden", { vk_role: "structure", vk_level: 0, vk_exterior: true });
const defs = (m, mesh = indoorWall) => { const d = {}; m.pluginManager._plugins.find((p) => p.name === "SurfaceShine").prepareDefines(d, scene, mesh); return d; };
const defined = (m) => defs(m).SURFACESHINE;
ck("the setting is on when a villa opens", shine.on === true && defined(polished) === true);
shine.update(false, 0, [0, -1, 0]);
ck("off: no material is drawn with the reflection", [polished, matt, noIndex, ownIndex].every((m) => defined(m) === false));
ck("off or on, a material's shine values are the file's", JSON.stringify(before) ===
  JSON.stringify([polished, matt, noIndex, ownIndex].map((m) => [m.roughness, m.metallic, m.metallicF0Factor, m.environmentIntensity, m.specularIntensity])));
shine.update(true, 0, [0, -1, 0]);
ck("on again: every one of them is", [polished, matt, noIndex, ownIndex].every((m) => defined(m) === true));
ck("no material is added for it", scene.materials.length === 4, scene.materials.length);
ck("one material indoors reflects the room, outdoors the sky", defs(polished, indoorWall).SURFACESHINE_ROOM === true && defs(polished, garden).SURFACESHINE_ROOM === false);
shine.update(false, 0, [0, -1, 0]);
ck("off: neither", defs(polished, indoorWall).SURFACESHINE_ROOM === false && defs(polished, garden).SURFACESHINE_ROOM === false);
shine.update(true, 0, [0, -1, 0]);
ck("nothing of a material is rewritten, its index neither", noIndex.indexOfRefraction === 1 && ownIndex.indexOfRefraction === 1.45, [noIndex.indexOfRefraction, ownIndex.indexOfRefraction]);

// ── only a file that says its shine values are real (the pipeline's stamp) ──
const today = role("today", { vk_role: "structure", vk_level: 0, vk_exterior: false });
const stamped = role("stamped", { vk_role: "structure", vk_level: 0, vk_exterior: false, vk_materials: "physical" });
const plugged = (m) => (m.pluginManager?._plugins ?? []).some((p) => p.name === "SurfaceShine");
const oldShiny = mk("oldShiny", { metallicF0Factor: 1 }), newShiny = mk("newShiny", { metallicF0Factor: 1 }), newMatt = mk("newMatt", { roughness: 0.9, metallicF0Factor: 0 });
ck("a file without the stamp (today's) gets no reflection: its materials are left as they were", shineFor([today], [oldShiny]) === undefined && !plugged(oldShiny));
const made = shineFor([today, stamped], [newShiny, newMatt]);
ck("a stamped file gets it, on by default", made?.on === true && plugged(newShiny) && defs(newShiny, stamped).SURFACESHINE === true);
ck("stamped and matt: drawn through the same shader, reflecting nothing", plugged(newMatt) && floorAdds({ ...MATT, eye: GRAZING, sun: LOW_SUN, sunLit: 1 }).all === 0);


// ── an old device (WebGL1) cannot read a picture's slope: it keeps the look before, it never loses its walls ──
const oldDevice = {}; newShiny.pluginManager._plugins.find((p) => p.name === "SurfaceShine").prepareDefines(oldDevice, new Scene(engineOf(1)), stamped);
ck("on an old device a stamped file is drawn as before", oldDevice.SURFACESHINE === false && oldDevice.SURFACESHINE_ROOM === false);
done("✅ surface shine: matt stays matt, shiny shows the sky or its room and the sun's highlight, its picture its grain, dark rooms nothing, off is the look before");
