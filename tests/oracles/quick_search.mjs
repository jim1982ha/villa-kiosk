// Search and quick control (config/quickSearch, owner-approved review P3-03, 2026-11-21): what a typed search lists,
// with each profile's real rights (auth/permissions.mayControlDevice over roles.json), by value.
import { ck, done } from "../consistency/check.mjs";
const { quickSearch } = await import("@/config/quickSearch");
const { mayControlDevice } = await import("@/auth/permissions");
const { matchesQuery } = await import("@/config/deviceRecord");
const { runnableScenes, scenesForRoom } = await import("@/config/haScenes");

const ent = (id, name, attributes = {}) => ({ entity_id: id, state: "off", attributes: { friendly_name: name, ...attributes } });
const entities = Object.fromEntries([
  ent("light.master_ceiling", "Ceiling"),
  ent("climate.master_ac", "AC"),
  ent("climate.guest_ac", "AC"),
  ent("sensor.house_power", "House power", { device_class: "power", unit_of_measurement: "W" }),
  ent("siren.gate_siren", "Gate siren"),
  ent("lock.front_door", "Front door"),
].map((e) => [e.entity_id, e]));
const resolvedRooms = {
  "light.master_ceiling": "Master Bedroom", "climate.master_ac": "Master Bedroom", "climate.guest_ac": "Guest Room",
  "sensor.house_power": "Technical Room", "siren.gate_siren": "Entrance", "lock.front_door": "Entrance",
};
const src = { entityMap: {}, entities, resolvedRooms };
const scene = (entityId, name, memberEntityIds) => ({ entityId, name, memberEntityIds,
  rooms: [...new Set(memberEntityIds.map((id) => resolvedRooms[id]).filter(Boolean))] });
const scenes = [
  scene("scene.evening", "Evening", ["light.master_ceiling"]),
  scene("scene.outdoor_pulse", "Outdoor lights", ["input_boolean.press_pulse"]),
  scene("scene.alarm_test", "Alarm test", ["siren.gate_siren", "light.master_ceiling"]),
  scene("scene.power_saving", "Power saving", ["sensor.house_power"]),
];
const rooms = [{ name: "Master Bedroom", floor: 2 }, { name: "Entrance", floor: 1 }];
const mayControl = (role) => (id) => mayControlDevice(role, id, undefined, entities[id]);
// what Dashboard hands every list of scenes: the ones this profile may run
const runnable = (role) => runnableScenes(scenes, { listed: new Set(Object.keys(entities)), mayControl: mayControl(role) });
const search = (role, q) => quickSearch(q, {
  devices: Object.keys(entities), src, rooms, scenes: runnable(role), mayControl: mayControl(role),
});
const ids = (r) => r.devices.join();
const sceneIds = (list) => list.map((s) => s.entityId).sort().join();

ck("each typed word on its own: \"master AC\" finds the master bedroom's AC, not the guest room's",
   ids(search("owner", "master AC")) === "climate.master_ac", search("owner", "master AC"));
ck("  ...in either order", ids(search("owner", "AC master")) === "climate.master_ac");
ck("  ...one word finds every match", ids(search("owner", "ac")).split(",").sort().join() === "climate.guest_ac,climate.master_ac");
ck("  ...the rule every search box shares (matchesQuery): a word in one text, a word in another",
   matchesQuery("kitchen tap", "Tap", "Kitchen") && !matchesQuery("kitchen sink", "Tap", "Kitchen") && matchesQuery("", "x"));
// owner, 2026-12-06: an empty box suggests this profile's scenes (the Scene menu's own list) and every room, no device
ck("an empty search suggests every room and the scenes this profile may run, no device",
   JSON.stringify(search("owner", "  ")) === JSON.stringify({ rooms, devices: [], scenes: runnable("owner") }), search("owner", "  "));
ck("  ...a Guest's suggested scenes are its Scene menu's, none it may not run",
   sceneIds(search("guest", "").scenes) === sceneIds(runnable("guest")) && sceneIds(search("guest", "").scenes) === "scene.evening");

ck("a guest is offered only what it may switch: no energy device", ids(search("guest", "house")) === ""
   && ids(search("owner", "house")) === "sensor.house_power");
ck("  ...nor a scene of devices it may not switch", search("guest", "power").scenes.length === 0
   && search("owner", "power").scenes.map((s) => s.entityId).join() === "scene.power_saving");

ck("a siren is never listed, for any profile", ["owner", "ops", "guest"].every((r) => !ids(search(r, "siren")).includes("siren.")
   && !ids(search(r, "gate")).includes("siren.")), ids(search("owner", "gate")));
ck("  ...nor a scene that sets one", ["owner", "guest"].every((r) => search(r, "alarm").scenes.length === 0));
ck("a scene that only presses a helper (an automation's start) is not listed", search("owner", "outdoor").scenes.length === 0);
ck("a scene of switchable devices is listed, by its name", search("guest", "evening").scenes.map((s) => s.entityId).join() === "scene.evening");
const guestMenu = runnable("guest");
const guestRooms = [...new Set(Object.values(resolvedRooms))].flatMap((r) => scenesForRoom(guestMenu, r));
const guestSearch = scenes.flatMap((s) => search("guest", s.name).scenes);
ck("a Guest's Scene menu, Search and the rooms' scene lists offer the same scenes",
   sceneIds(guestMenu) === "scene.evening" && sceneIds([...new Set(guestRooms)]) === sceneIds(guestMenu)
   && sceneIds([...new Set(guestSearch)]) === sceneIds(guestMenu), { guestMenu, guestRooms, guestSearch });
ck("a room is found by its name, for the fly-to", search("guest", "master").rooms.map((r) => r.name).join() === "Master Bedroom");

done("✅ Search suggests the scenes and rooms before typing, lists what each profile may switch by every typed word, never a siren");
