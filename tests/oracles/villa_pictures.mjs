// THE VILLA PICTURES (owner, 2026-11-24): a device too weak for the 3D villa shows a still picture of each floor with
// live badges over it. A badge must land where its device is, north up, and a set made before the device moved must be
// made again, while one made from the same placement is kept.
import { ck, done } from "../consistency/check.mjs";
const { pictureFrame, houseFrame, pictureSize, toUv, configKey, picturesStale, buildManifest } = await import("@/utils/pictureManifest");
const { parseManifest, readStoredPictures } = await import("@/utils/villaPictures");

const frame = pictureFrame({ x: -10, z: -4 }, { x: 30, z: 16 });
ck("the frame's north-west corner is the picture's top-left (0, 0)", JSON.stringify(toUv(frame, -10, 16)) === "[0,0]");
ck("  ...its south-east corner the bottom-right (1, 1)", JSON.stringify(toUv(frame, 30, -4)) === "[1,1]");
const [ue, ve] = toUv(frame, 25, 6), [uw] = toUv(frame, -5, 6), [, vn] = toUv(frame, 10, 14);
ck("the scene's +x is to the right and north (+z) is up (not mirrored)", ue > uw && vn < ve);
const size = pictureSize(frame);
ck("a picture keeps the villa's shape, its long side 1600 px", size.width === 1600 && size.height === 800, size);
ck("  ...a villa deeper than wide too", JSON.stringify(pictureSize(pictureFrame({ x: 0, z: 0 }, { x: 10, z: 20 }))) === '{"width":800,"height":1600}');

const config = {
  entityMap: { "light.a": { entityId: "light.a", type: "light", meshName: "lamp_a", label: "Lamp" },
               "sensor.b": { entityId: "sensor.b", type: "sensor", meshName: "sensor_b" } },
  meshBindings: { lamp_a: "light.a" },
  deviceGroups: [{ id: "g", primaryEntityId: "sensor.b", memberEntityIds: ["sensor.c", "sensor.d"] }],
  sh3dEntities: [{ entityId: "light.a", x: 120, y: 340, angle: 0, pitch: 0 }],
  sh3dRooms: [{ name: "Room", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], floor: 1 }],
};
const reordered = {
  sh3dRooms: config.sh3dRooms, sh3dEntities: config.sh3dEntities,
  deviceGroups: [{ memberEntityIds: ["sensor.d", "sensor.c"], primaryEntityId: "sensor.b", id: "g" }],
  meshBindings: { lamp_a: "light.a" },
  entityMap: { "sensor.b": config.entityMap["sensor.b"], "light.a": { label: "Lamp", meshName: "lamp_a", type: "light", entityId: "light.a" } },
};
const key = configKey(config);
ck("the same placement gives the same key, whatever order it was written in", configKey(reordered) === key);
ck("  ...and a renamed or recoloured device keeps it (drawn live, not in the picture)",
   configKey({ ...config, entityMap: { ...config.entityMap, "light.a": { ...config.entityMap["light.a"], label: "Desk", badgeColor: "#f00" } } }) === key);
const moved = { ...config, sh3dEntities: [{ entityId: "light.a", x: 180, y: 340, angle: 0, pitch: 0 }] };
ck("a device moved on the floor plan changes it", configKey(moved) !== key);
ck("  ...so does a device bound to another object", configKey({ ...config, meshBindings: { lamp_b: "light.a" } }) !== key);
ck("  ...and another device carrying a group's badge",
   configKey({ ...config, deviceGroups: [{ id: "g", primaryEntityId: "sensor.c", memberEntityIds: ["sensor.b", "sensor.d"] }] }) !== key);

const source = { model_version: "6553f100-130", rooms_version: "6553f101-d", config_key: key };
const made = buildManifest({
  source, madeAt: new Date("2026-11-24T10:00:00Z"), frame, floors: [1, 2], size,
  anchors: [{ id: "light.a", x: -10, y: 2.5, z: 16, floor: 1 }, { id: "sensor.b", x: 30, y: 5, z: -4, floor: 2 },
            { id: "sensor.top", x: 0, y: 8, z: 0, floor: 3 }],
  rooms: [{ name: "Room", floor: 2, pts: [{ x: -10, z: 16 }, { x: 30, z: 16 }, { x: 30, z: -4 }] }],
  overlays: {
    covers: [{ id: "cover.c", word: "closed", floor: 1, minX: -10, maxX: 10, minZ: 6, maxZ: 16 },
             { id: "cover.top", word: "closed", floor: 3, minX: 0, maxX: 1, minZ: 0, maxZ: 1 }],
    fans: [{ id: "fan.ceiling_fan_a", floor: 2, x: 10, z: 6, r: 2 }],
    lamps: [{ id: "light.a", floor: 1, x: 30, z: -4, r: 1.8, s: 0.4 }, { id: "light.a", floor: 1, x: -10, z: 16, r: 1.8, s: 0.4 }],
  },
});
ck("the manifest reads back as one", parseManifest(JSON.parse(JSON.stringify(made))) !== null);
ck("  ...its badges at their device's place on their floor's picture",
   JSON.stringify(made.badges) === '[{"id":"light.a","floor":1,"u":0,"v":0},{"id":"sensor.b","floor":2,"u":1,"v":1}]', made.badges);
ck("  ...a room's outline in the same (u, v)", JSON.stringify(made.rooms[0].pts) === "[[0,0],[1,0],[1,1]]");
ck("  ...a drawn curtain's place as a box on its floor's picture, top-left then bottom-right",
   JSON.stringify(made.overlays.covers) === '[{"id":"cover.c","word":"closed","u0":0,"v0":0,"u1":0.5,"v1":0.5,"floor":1}]', made.overlays.covers);
ck("  ...a ceiling fan's axle on its floor's picture, its radius a share of the picture's width",
   JSON.stringify(made.overlays.fans) === '[{"id":"fan.ceiling_fan_a","u":0.5,"v":0.5,"r":0.05,"floor":2}]', made.overlays.fans);
ck("  ...each lamp of a light at its own place, its pool a share of the picture's width and its share of the light",
   JSON.stringify(made.overlays.lamps) === '[{"id":"light.a","u":0,"v":0,"r":0.045,"s":0.4,"floor":1},{"id":"light.a","u":1,"v":1,"r":0.045,"s":0.4,"floor":1}]', made.overlays.lamps);
{
  const { PICTURE_OVERLAYS } = await import("@/components/canvas/pictureOverlays");
  const kinds = Object.fromEntries(PICTURE_OVERLAYS.map((k) => [k.key, k]));
  const back = parseManifest(JSON.parse(JSON.stringify(made)));
  ck("  ...and each kind reads its own items back, and only those",
     PICTURE_OVERLAYS.every((k) => back.overlays[k.key].filter(k.read).length === made.overlays[k.key].length)
     && !kinds.lamps.read({ id: "light.a", floor: 1, u: 0, v: 0, r: 0.045 }) && !kinds.covers.read(made.overlays.fans[0]));
}
ck("  ...each floor names its two pictures", made.floors.map((f) => `${f.label}:${f.day},${f.night}`).join(" ")
   === "1F:f1-day.webp,f1-night.webp 2F:f2-day.webp,f2-night.webp");

ck("no stored set: make one", picturesStale(null, source));
ck("a set made from what is on screen now is kept", !picturesStale(made, source));
ck("a moved device makes it stale", picturesStale(made, { ...source, config_key: configKey(moved) }));
ck("  ...so does a new model or new room data", picturesStale(made, { ...source, model_version: "x" })
   && picturesStale(made, { ...source, rooms_version: "y" }));
console.log("\n  the frame is the house, not the plot:");
{
  const model = { min: { x: -40, z: -30 }, max: { x: 40, z: 30 } };
  const house = { min: { x: -10, z: -5 }, max: { x: 10, z: 5 } };
  const f = houseFrame(house, model, []);
  ck("the house plus a margin, far inside the plot", f.minX === -11.5 && f.maxX === 11.5 && f.minZ === -6.5 && f.maxZ === 6.5, f);
  const g = houseFrame(house, model, [{ x: 20, z: 0 }]);
  ck("  ...widened to keep a badge outside the house (a pool light) on the picture", g.maxX === 21 && g.minX === -11.5, g);
  const h = houseFrame(house, model, [{ x: 60, z: 0 }]);
  ck("  ...never past the whole model", h.maxX === 40, h);
}


// An add-on that is starting is not "no pictures": the screen keeps waiting and no device makes a new set.
{
  globalThis.window = globalThis.window ?? { location: { pathname: "/" } };     // the page's address, as addon_answer.mjs gives it
  const real = globalThis.fetch;
  const answer = (fn) => { globalThis.fetch = async () => fn(); };
  const good = { v: 1, floors: [], badges: [], rooms: [], frame: { minX: 0, maxX: 1, minZ: 0, maxZ: 1 }, model_version: "m", rooms_version: "r", config_key: "k" };
  answer(() => { throw new TypeError("network"); });
  ck("not reached: unreached, not none", (await readStoredPictures("7")).kind === "unreached");
  answer(() => new Response("", { status: 502 }));
  ck("  ...nor an add-on answering 502 while it starts", (await readStoredPictures("7")).kind === "unreached");
  answer(() => new Response("", { status: 404 }));
  ck("the add-on's own 404 is none", (await readStoredPictures("7")).kind === "none");
  ck("  ...and so is its empty version", (await readStoredPictures("")).kind === "none");
  answer(() => new Response(JSON.stringify(good), { status: 200 }));
  const got = await readStoredPictures("7");
  ck("a stored set is ready, with its version", got.kind === "ready" && got.version === "7" && got.manifest.model_version === "m");
  globalThis.fetch = real;
}
done();
