// tests/oracles/device_access.mjs
// ONE ANSWER TO "MAY THIS PROFILE SEE / USE THIS DEVICE?" (architecture review round 3, 2026-12-06): the bottom bar's
// tiles, the villa pictures' badges, the 3D map's badges, Search and the camera list each asked their own question
// (a tile the family alone, the pictures the panel gate then the badge's family, the camera list its own). They all ask
// auth/deviceAccess now. Over the pretend villa (tests/consistency/villa.mjs), for every profile of roles.json, each
// surface's devices are exactly the ones that answer names; a guest sees none of the kinds it is denied anywhere, and
// a tile never counts a device whose window refuses it. A camera's detection switch, linked from the camera, wears
// the camera's badge: judged as the camera everywhere.
import { readFileSync } from "node:fs";
import { ck, done } from "../consistency/check.mjs";
import { pretendDevice, pretendVilla } from "../consistency/villa.mjs";
pretendDevice();
const { deviceAccess, accessSubject, admits } = await import("@/auth/deviceAccess");
const { filterConfigForRole } = await import("@/auth/permissions");
const { deriveTiles, loneDevice } = await import("@/config/summaryTiles");
const { camerasToWatch } = await import("@/utils/panelRules");
const { quickSearch } = await import("@/config/quickSearch");
const { picturedBadges } = await import("@/components/canvas/pictureLayout");
const { storeLookSource, lookMarks, NO_MARKS } = await import("@/utils/deviceActivity");
const { resolveMeshToMapping } = await import("@/config/EntityMap");
const { onTheMap } = await import("@/config/onTheMap");

const roles = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/roles.json", import.meta.url), "utf8")).profiles;
const domain = (id) => id.split(".")[0];
const sorted = (ids) => [...new Set(ids)].sort();
const same = (a, b) => sorted(a).join() === sorted(b).join();

for (const role of Object.keys(roles)) {
  const world = await pretendVilla({ role });
  const { entities } = world.ha.state;
  const base = world.config.config;
  // the gate camera's detection switch, placed on the map on its own: it wears the camera's badge
  const DETECT = "switch.example_gate_detection", STUDY = "light.example_study_desk";
  const entityMap = {
    ...base.entityMap,
    "camera.example_gate": { ...base.entityMap["camera.example_gate"], linkedEntityId: DETECT },
    [DETECT]: { entityId: DETECT, type: "switch", label: "Gate detection" },
    // a lamp the owner filed under "others" by hand: a guest may not see that family, so not this lamp either (the
    // Lights tile asked the light family alone and counted it)
    [STUDY]: { ...base.entityMap[STUDY], category: "others", categoryPicked: true },
  };
  const all = { ...entities, [DETECT]: { entity_id: DETECT, state: "on", attributes: { friendly_name: "Gate detection" } } };
  const config = { ...base, entityMap };
  const resolvedRooms = { ...world.config.resolvedRooms, [DETECT]: "Entrance" };
  const devices = Object.keys(entityMap);
  // every placed device is on the map here (the pictures drawn, the model loaded): the one answer (config/onTheMap)
  const map = onTheMap({ sceneEntityIds: new Set(devices), entityMap, inHa: (id) => id in all, hidden: new Set(), dismissed: new Set() });
  const access = deviceAccess({ role, entityMap, entities: all, map, marks: NO_MARKS, filter: config.hiddenCategories });
  const p = roles[role];
  console.log(`\n  ${role}:`);

  // ── the one answer itself, read against the role table ──
  const listed = devices.filter(access.has);
  const denied = (id) => p.deniedTypes.includes(domain(id)) || (id === DETECT && p.deniedTypes.includes("camera"))
    || (p.allowedCategories !== "all" && !p.allowedCategories.includes(access.category(id)));
  ck("the profile lists every placed device the role table lets it see, no other",
     same(listed, devices.filter((id) => !denied(id))), { listed });

  // ── the bottom bar's tiles ──
  const cameras = camerasToWatch(access.watches, map.placed, (id) => all[id]?.attributes.friendly_name ?? id);
  const tiles = deriveTiles(all, entityMap, resolvedRooms, access, null, undefined, "°C", cameras);
  const counted = tiles.flatMap((t) => t.entityIds);
  ck("  ...the tiles count only devices it lists, each one it may open",
     counted.every((id) => access.has(id) && access.panel(id, { control: false })), counted.filter((id) => !access.has(id)));
  const ofDomain = (d) => listed.filter((id) => domain(id) === d);
  // owner, 2026-12-07 ("A light is what you placed as a light"): the Lights tile is the Lights family's (the hand-filed
  // lamp is not), the Locks and AC tiles what is placed as a lock or an A/C
  const placedAs = (t) => listed.filter((id) => entityMap[id]?.type === t);
  const tile = (kind) => tiles.find((t) => t.kind === kind)?.entityIds ?? [];
  ck("  ...and every light, lock and AC unit it lists, in its tile",
     same(tile("lights"), listed.filter((id) => access.category(id) === "light")) && same(tile("locks"), placedAs("lock"))
     && same(tile("climate"), placedAs("climate")),
     { lights: tile("lights"), locks: tile("locks"), climate: tile("climate") });
  ck("  ...the Cameras tile and the camera list: the cameras it may watch, and every one",
     same(tile("cameras"), cameras) && same(cameras, ofDomain("camera").filter(access.watches))
     && cameras.length === (p.deniedTypes.includes("camera") ? 0 : 3), cameras);
  ck("  ...a tile's switches only where it may switch every device it counts",
     tiles.every((t) => t.canControl === (t.entityIds.length > 0 && t.entityIds.every(access.controls)) || !["locks", "lights", "climate"].includes(t.kind)));

  // owner, 2026-12-23: a tile of one device opens it at once, two or more keep their list; weather and energy their window
  const lone = tiles.map((t) => ({ t, id: loneDevice(t) }));
  const one = loneDevice({ kind: "locks", entityIds: ["lock.a"] }), two = loneDevice({ kind: "locks", entityIds: ["lock.a", "lock.b"] });
  ck("  ...a tile of one device opens that device, one of several its list, and what it opens this profile may see",
     one === "lock.a" && two === null && loneDevice({ kind: "cameras", entityIds: ["camera.a"] }) === "camera.a"
     && loneDevice({ kind: "energy", entityIds: ["sensor.a"] }) === null && loneDevice({ kind: "weather", entityIds: ["sensor.a"] }) === null
     && lone.every(({ t, id }) => (id === null ? t.entityIds.length !== 1 || ["weather", "energy"].includes(t.kind) : access.panel(id, { control: false }))),
     lone.map(({ t, id }) => [t.kind, t.entityIds.length, id]));

  // ── the villa pictures' badges and the 3D map's ──
  const manifest = devices.map((id) => ({ id }));
  const pictured = picturedBadges(manifest, access).map((b) => b.id);
  ck("  ...the pictures draw the badges it may see on the map now", same(pictured, devices.filter((id) => access.onMap(id))), pictured);
  // the 3D map: its config filtered for the profile (BabylonCanvas), each badge's subject from the live states
  // (EntityVisuals), the same rule
  const scene = filterConfigForRole(config, role);
  const looks = storeLookSource(all, { entityMap, ...lookMarks(NO_MARKS) });
  const drawn3d = devices.filter((id) => {
    const m = resolveMeshToMapping(id, entityMap, {}, scene.deniedTypes ?? []);
    return !!m && admits({ hiddenCategories: scene.hiddenCategories, deniedTypes: scene.deniedTypes ?? [] }, id,
      accessSubject(id, looks, { type: m.type }));
  });
  ck("  ...and the 3D map the same badges", same(drawn3d, pictured), { drawn3d, pictured });
  // the family filter: switching the lights off hides them from the map, never from the lists
  const dim = deviceAccess({ role, entityMap, entities: all, map, marks: NO_MARKS, filter: ["light"] });
  ck("  ...a family switched off in the top bar leaves the map, not the lists",
     devices.filter((id) => access.category(id) === "light").every((id) => !dim.onMap(id) && dim.has(id) === access.has(id)));

  // ── Search ──
  const found = sorted(devices.flatMap((id) => quickSearch(String(all[id]?.attributes.friendly_name ?? id), {
    devices: Object.keys(all).filter(access.has).sort(), mayControl: access.controls,
    src: { entityMap, entities: all, resolvedRooms }, rooms: [], scenes: [],
  }).devices));
  ck("  ...Search finds the devices it lists and may switch, by name, no other",
     same(found, listed.filter(access.controls)), { found, expected: listed.filter(access.controls) });

  if (role === "guest") {
    const surfaces = { tiles: counted, cameras, pictured, drawn3d, found, listed };
    const shownDenied = Object.entries(surfaces).flatMap(([s, ids]) => ids.filter(denied).map((id) => `${s}:${id}`));
    ck("a guest sees none of the kinds it is denied anywhere (cameras, motion and leak sensors, energy, the camera's switch, a lamp filed elsewhere)",
       shownDenied.length === 0 && !listed.includes(DETECT) && !listed.includes(STUDY) && !listed.some((id) => ["camera", "binary_sensor"].includes(domain(id))),
       shownDenied);
    ck("  ...yet its lights, locks and AC are on its tiles and its map", tile("lights").length === 8 && !tile("lights").includes(STUDY) && tile("locks").length === 2
       && tile("climate").length === 2 && pictured.includes("lock.example_gate"), { tiles: tiles.map((t) => t.kind) });
    ck("  ...and a device it is refused has no window, from a list or a tap",
       !access.panel(DETECT, { control: false }) && !access.panel("camera.example_gate", { control: true }));
  } else {
    ck("the owner and the facility manager see every placed device, the camera's switch included",
       listed.length === devices.length && pictured.length === devices.length && cameras.length === 3, listed.length);
  }
}

// ⚠️ A PLACED CAMERA HIDDEN IN THE VILLA'S SYSTEM (owner, 2026-12-07: "neither"): no badge, on the 3D map or the
// pictures, and in no camera list — the Cameras tile, its list, the camera window's names — like every hidden device
{
  const world = await pretendVilla({ role: "owner" });
  const { entities } = world.ha.state;
  const { entityMap } = world.config.config;
  const devices = Object.keys(entityMap);
  const HIDDEN = "camera.example_gate";
  const map = onTheMap({ sceneEntityIds: new Set(devices), entityMap, inHa: (id) => id in entities, hidden: new Set([HIDDEN]),
    dismissed: new Set() });
  const access = deviceAccess({ role: "owner", entityMap, entities, map, marks: NO_MARKS, filter: [] });
  const name = (id) => entities[id]?.attributes.friendly_name ?? id;
  const cameras = camerasToWatch(access.watches, map.placed, name);
  const pictured = picturedBadges(devices.map((id) => ({ id })), access).map((b) => b.id);
  const tiles = deriveTiles(entities, entityMap, world.config.resolvedRooms, access, null, undefined, "°C", cameras);
  const camTile = tiles.find((t) => t.kind === "cameras")?.entityIds ?? [];
  console.log("\n  a placed camera hidden in the villa's system:");
  ck("no badge on the map", !pictured.includes(HIDDEN) && !access.onMap(HIDDEN) && pictured.includes("lock.example_gate"), pictured);
  ck("  ...and in no camera list: the Cameras tile and the camera window's names", !cameras.includes(HIDDEN)
     && !camTile.includes(HIDDEN) && cameras.length === 2, { cameras, camTile });
}

done("✅ one answer to what a profile may see and use: the tiles, the pictures, the 3D map, Search and the cameras agree");
