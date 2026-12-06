// tests/oracles/device_badge.mjs
// THE SAME BADGE AND THE SAME ROOM GLOW IN BOTH VIEWS (architecture review, 2026-12-04): the villa pictures rebuilt by
// hand what the 3D view decides for a device's badge and for the glow of a room in use, and the two copies differed.
// Both now ask utils/deviceBadge and motionRouting.motionRoutingOf; this drives them as each view feeds them and checks
// what a person sees.
import { ck, done } from "../consistency/check.mjs";
const { deviceBadge } = await import("@/utils/deviceBadge");
// whether the map draws a badge: the one answer's (auth/deviceAccess.mapShows, architecture review round 3, 2026-12-06)
const { accessSubject, mapShows } = await import("@/auth/deviceAccess");
const NO_DENIAL = (hidden) => ({ hiddenCategories: hidden, deniedTypes: [] });
// what is placed on the map: the one answer (config/onTheMap, architecture review 2026-12-07), `hiddenInHa` hidden there
const { onTheMap } = await import("@/config/onTheMap");
const placedOf = (looks, hiddenInHa = []) => onTheMap({ sceneEntityIds: new Set(), entityMap: looks.config.entityMap,
  inHa: (id) => !!looks.state(id), hidden: new Set(hiddenInHa), dismissed: new Set() }).placed;
const badgeShown = (id, looks, hidden, hiddenInHa) => mapShows(id, accessSubject(id, looks), NO_DENIAL(hidden), looks, placedOf(looks, hiddenInHa));
const { linkedIndex, motionLit, motionRoutingOf } = await import("@/babylon/motionRouting");
const { storeLookSource } = await import("@/utils/deviceActivity");
const { profileView } = await import("@/auth/permissions");

const ent = (entity_id, state, attributes = {}) => ({ entity_id, state, attributes });
const marks = (hidden = []) => ({
  isCritical: () => false, isHidden: (id) => hidden.includes(id), hasFault: () => false, partsOf: () => [],
});

console.log("\n  a device's badge:");
{
  const entityMap = {
    "switch.<room>_pump": { entityId: "switch.<room>_pump", type: "switch", badgeColor: "#123456", linkedEntityId: "switch.<room>_relay" },
    "switch.<room>_relay": { entityId: "switch.<room>_relay", type: "switch" },
    "switch.<room>_heater": { entityId: "switch.<room>_heater", type: "switch", badgeColor: "#654321" },
  };
  const entities = {
    "switch.<room>_pump": ent("switch.<room>_pump", "off"),
    "switch.<room>_relay": ent("switch.<room>_relay", "on"),
    "switch.<room>_heater": ent("switch.<room>_heater", "off"),
  };
  const looks = storeLookSource(entities, { entityMap, ...marks() });
  const relay = deviceBadge("switch.<room>_relay", looks), pump = deviceBadge("switch.<room>_pump", looks);
  ck("a linked entity placed on its own wears its device's colour (it has none of its own)",
     relay.bake.color === "#123456" && relay.subject.id === "switch.<room>_pump", relay);
  ck("  ...and its device's pictogram and category, with its own face (on, while its device is off)",
     relay.bake.iconKey === pump.bake.iconKey && relay.bake.category === pump.bake.category
     && relay.bake.state !== pump.bake.state, { relay: relay.bake, pump: pump.bake });
  ck("a device with a colour of its own wears it", deviceBadge("switch.<room>_heater", looks).bake.color === "#654321");

  const own = { ...entityMap, "switch.<room>_relay": { ...entityMap["switch.<room>_relay"], badgeColor: "#abcdef" } };
  const ownLooks = storeLookSource(entities, { entityMap: own, ...marks() });
  ck("  ...a linked entity's own colour gives way to its device's", deviceBadge("switch.<room>_relay", ownLooks).bake.color === "#123456");
  const lone = { ...own, "switch.<room>_pump": { ...own["switch.<room>_pump"], badgeColor: undefined } };
  ck("  ...and is worn when its device has none", deviceBadge("switch.<room>_relay",
     storeLookSource(entities, { entityMap: lone, ...marks() })).bake.color === "#abcdef");

  const cat = pump.bake.category;
  ck("a badge whose category the map filter hides is not drawn", !badgeShown("switch.<room>_pump", looks, [cat])
     && badgeShown("switch.<room>_pump", looks, []));
  ck("  ...nor a linked entity's own badge, which wears its device's category",
     accessSubject("switch.<room>_relay", looks).category === cat && !badgeShown("switch.<room>_relay", looks, [cat]));
  const hiddenLooks = storeLookSource(entities, { entityMap, ...marks(["switch.<room>_heater"]) });
  ck("a device hidden in the villa's system has no badge", !badgeShown("switch.<room>_heater", hiddenLooks, [], ["switch.<room>_heater"])
     && badgeShown("switch.<room>_heater", looks, []));
}

console.log("\n  the room glow, in the 3D view and in the pictures:");
{
  const entityMap = {
    "camera.<room>_cam": { entityId: "camera.<room>_cam", type: "camera", linkedEntityId: "binary_sensor.<room>_cam_motion" },
  };
  const rooms = { "binary_sensor.<room>_motion": "<room-a>", "camera.<room>_cam": "<room-b>" };
  const entities = [
    ent("binary_sensor.<room>_motion", "on", { device_class: "motion" }),
    ent("binary_sensor.<room>_cam_motion", "on", { device_class: "motion" }),
  ];
  const linked = linkedIndex(entityMap);
  const common = (role) => ({
    entityMap, roomOf: (id) => rooms[id], linkedFrom: (id) => linked.get(id) ?? [],
    motionAllowed: profileView(role).motion, enabled: true,
  });
  // the 3D map draws the sensor from its object, never saved; its camera has a cone
  const map3d = (role) => ({ ...common(role), drawnType: (id) => (id.startsWith("binary_sensor.") ? "binary_sensor" : undefined),
    hasBeam: () => true });
  // the pictures draw the sensor too, and no cones
  const pictures = (role) => ({ ...common(role), drawnType: (id) => (id.startsWith("binary_sensor.") ? "binary_sensor" : undefined) });
  const lit = (source) => motionLit(entities.map((e) => motionRoutingOf(e, source)));

  const owner3d = lit(map3d("owner")), ownerPic = lit(pictures("owner"));
  ck("for the owner, motion glows its room in both views", owner3d.rooms.has("<room-a>") && ownerPic.rooms.has("<room-a>"),
     { owner3d: [...owner3d.rooms.keys()], ownerPic: [...ownerPic.rooms.keys()] });
  ck("  ...a camera's detector lights its cone in 3D, and its room in the pictures, which draw no cones",
     owner3d.beams.has("camera.<room>_cam") && !owner3d.rooms.has("<room-b>")
     && ownerPic.beams.size === 0 && ownerPic.rooms.has("<room-b>"), { owner3d, ownerPic });
  for (const role of ["guest", null]) {
    const a = lit(map3d(role)), b = lit(pictures(role));
    ck(`a profile without motion rights (${role ?? "no profile yet"}) sees no glow and no cone in either view`,
       a.rooms.size + a.beams.size + b.rooms.size + b.beams.size === 0, { a, b });
  }
  const off = lit({ ...pictures("owner"), enabled: false });
  ck("\"Room glow and camera cones\" off: nothing glows", off.rooms.size === 0 && off.beams.size === 0, off);
}

done("✅ one badge and one room glow for both views");
