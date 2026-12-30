// A chosen room's strip (owner, 2026-12-06: "tap a room: its controls in one strip", hud/RoomStrip), the chosen room's
// life (pages/chosenRoom: one way in, step by step) and the room's list it opens, driven by value.
import { ck, done } from "../consistency/check.mjs";
const { START, screenReducer } = await import("@/pages/screen");
const { chosenRoomReducer: step, NO_ROOM, shownRoom } = await import("@/pages/chosenRoom");
const { h, draw, text } = await import("../consistency/screen.mjs");
const { default: RoomStrip } = await import("@/components/hud/RoomStrip");
const { storeLookSource, lookMarks, NO_MARKS } = await import("@/utils/deviceActivity");

console.log("\n  the strip's Scenes opens the room's list at its scenes, and Back keeps it there");
{
  const DOORS = { settings: true, facility: true, agent: true, updates: true, editDevices: true };
  const list = { kind: "room", room: "<room>", entityIds: ["light.a"], at: "scenes" };
  const open = screenReducer(START, { type: "openList", list }, DOORS);
  ck("the list opens at its scenes", open.list?.at === "scenes");
  const dev = screenReducer(open, { type: "openFromList", panel: { entityId: "light.a" } }, DOORS);
  const back = screenReducer(dev, { type: "back" }, DOORS);
  ck("  ...a device opened from it, Back reopens the same list at its scenes", back.list?.at === "scenes" && back.list?.room === "<room>");
}

console.log("\n  the chosen room, step by step (one way in: how it was chosen)");
{
  const pt = (name) => ({ name, floor: 1, position: { x: 0, y: 0, z: 0 } });
  const choose = (s, choice, scene = true) => step(s, { type: "choose", choice, scene });
  const framed = (s) => step(s, { type: "framed" });

  let s = framed(choose(NO_ROOM, { how: "picker", point: pt("<room-a>") }));
  ck("choosing a room opens its strip", s.room === "<room-a>" && shownRoom(s, false) === "<room-a>");
  s = framed(choose(s, { how: "ring", point: pt("<room-b>") }));
  ck("another room replaces it", s.room === "<room-b>");
  for (const c of [{ how: "search", point: pt("<room-c>") }, { how: "chip", rooms: ["<room-c>"] }, { how: "sheet", room: "<room-c>" },
    { how: "pictures", room: "<room-c>" }]) {
    ck(`  ...every way in opens it (${c.how})`, framed(choose(NO_ROOM, c)).room === "<room-c>");
  }
  ck("a merged chip's several rooms are framed together, with no strip",
    choose(NO_ROOM, { how: "chip", rooms: ["<room-a>", "<room-b>"] }).room === null
    && choose(NO_ROOM, { how: "chip", rooms: ["<room-a>", "<room-b>"] }).toFrame?.rooms.length === 2);
  ck("the villa pictures have no scene: the strip alone, nothing to frame",
    choose(NO_ROOM, { how: "pictures", room: "<room-a>" }, false).toFrame === null);

  // first person: the glide there crosses other rooms; arriving, then leaving, closes it
  let w = framed(choose(NO_ROOM, { how: "picker", point: pt("<room-a>") }));
  w = step(w, { type: "cameraIn", room: "<room-b>" });
  ck("walking through another room on the way does not close it", w.room === "<room-a>");
  w = step(w, { type: "cameraIn", room: "<room-a>" });
  ck("  ...arriving keeps it", w.room === "<room-a>" && w.arrived);
  w = step(w, { type: "cameraIn", room: "<room-b>" });
  ck("  ...leaving after arriving closes it", w.room === null);

  ck("zooming out of it in the overview closes it", step(s, { type: "zoomedOut" }).room === null);
  ck("a switch of camera closes it", step(s, { type: "cameraSwitched" }).room === null);
  ck("a switch of view (3D, pictures) closes it", step(s, { type: "viewSwitched" }).room === null);
  ck("its ✕ closes it", step(s, { type: "close" }).room === null);
  ck("hidden while a window is open over the map", shownRoom(s, true) === null);
  ck("  ...and back when it closes", shownRoom(s, false) === "<room-b>");

  // ⚠️ chosen while the 3D scene loads: the picker said nothing at all (architecture review, 2026-12-06)
  let l = choose(NO_ROOM, { how: "picker", point: pt("<room-a>") });
  ck("a choice made while the 3D scene loads shows its strip at once", shownRoom(l, false) === "<room-a>");
  ck("  ...and waits to be framed", l.toFrame?.kind === "point" && l.toFrame.point.name === "<room-a>");
  l = step(l, { type: "cameraSwitched" });
  l = step(l, { type: "zoomedOut" });
  l = step(l, { type: "cameraIn", room: "<room-b>" });
  ck("  ...the scene's own start (its camera, where it stands) does not lose it", l.room === "<room-a>" && !!l.toFrame);
  l = framed(l);
  ck("  ...framed once the scene is shown, the strip still open", l.room === "<room-a>" && l.toFrame === null);
  ck("  ...a switch of view still closes a waiting choice", step(choose(NO_ROOM, { how: "ring", point: pt("<room-a>") }),
    { type: "viewSwitched" }).room === null);
}

console.log("\n  the strip holds the room and its devices, no word of what is on (owner, 2026-12-06)");
{
  // drawn as the villa view draws it, its buttons pressed (the strip is the room, its Devices and its Scenes)
  const strip = { room: "<room>", entityIds: ["light.a", "switch.b", "sensor.c"], hasScenes: true };
  const opened = [];
  const props = { strip, onDevices: (s) => opened.push(["devices", s]), onScenes: (s) => opened.push(["scenes", s]), onClose: () => {} };
  const buttons = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.props?.onClick && typeof n.props.children === "string") buttons.push(n);
    walk(n.props?.children);
  };
  walk(RoomStrip(props));
  buttons.forEach((b) => b.props.onClick());
  ck("the strip's Devices opens every device of the room, and its Scenes the room's scenes",
     opened.length === 2 && opened.every(([, s]) => s.entityIds.length === 3) && opened.map(([k]) => k).join() === "devices,scenes", opened);
  const said = text(draw(h(RoomStrip, props)));
  ck("  ...and it says nothing of lights: the room and its two buttons, no other words",
     !/\b(on|off|lights?)\b/i.test(said.replace(/\[[^\]]*\]/g, "")) && /<room>/.test(said), said);
}

console.log("\n  what the owner placed stands for itself; only what nobody placed folds (owner, 2026-12-06: \"no exceptions\")");
{
  // Built as the villa model builds it (onTheMap → deviceFolding → lookFacts → villaDevices), its lists as the Dashboard
  // draws them (roomMembers on the same ListSource), its badges as the map and the pictures draw them (the profile's
  // one answer: deviceAccess.onMap, pictureLayout.picturedBadges). Invented ids.
  // `objects`: 3D objects (or the pictures' badges) named after a device, whether it has a row or not; `off`: rows
  // switched off in Settings.
  const { deviceFolding, villaDevices, lookFacts, deviceReadings, groupMemberIds } = await import("@/config/deviceGroups");
  const { roomMembers, categoryMembers } = await import("@/config/villaVisibility");
  const { onTheMap } = await import("@/config/onTheMap");
  const { deviceAccess } = await import("@/auth/deviceAccess");
  const { picturedBadges } = await import("@/components/canvas/pictureLayout");
  const villa = ({ placed, rooms, registry, hidden = [], groups = [], objects = [], off = [] }) => {
    const entityMap = Object.fromEntries(Object.entries(placed).map(([id, type]) => [id, { entityId: id, type, label: id,
      ...(off.includes(id) ? { disabled: true } : {}) }]));
    const ids = [...new Set([...Object.keys(entityMap), ...Object.keys(registry), ...objects])];
    const entities = Object.fromEntries(ids.map((id) => [id, { entity_id: id, state: "off", attributes: {} }]));
    const map = onTheMap({ sceneEntityIds: new Set(objects), entityMap, inHa: (id) => id in entities, hidden: new Set(hidden),
      dismissed: new Set() });
    const input = { entityMap, deviceGroups: groups, dismissed: new Set(), hidden: new Set(hidden), suppressed: new Set(hidden),
      batteries: new Set(), map, entities, entityDeviceIds: registry, deviceUnits: {} };
    const folding = deviceFolding(map.placed, groups, registry, {});
    const facts = lookFacts(input, folding);
    const devices = villaDevices({ villaRead: true, ...input, folding, facts });
    const access = deviceAccess({ role: "owner", entityMap, entities, map, marks: NO_MARKS });
    const list = { access, entityMap, entities, placed: map.placed, grouped: groupMemberIds(groups), roomOf: (id) => rooms[id] ?? "" };
    return {
      devices,
      room: (r) => roomMembers(r, list).join(),
      lights: () => categoryMembers("light", list).join(),
      badge: (id) => access.onMap(id),
      pictured: () => picturedBadges(ids.map((id) => ({ id })), access).map((b) => b.id).join(),
      window: (id) => deviceReadings(devices.deviceOf(id), folding, facts.partsOf, entities).join(),
    };
  };
  const cases = [
    ["a two-gang wall switch, its light in the Gym Room and its row outdoors: the Gym Room lists its light", () => {
      const v = villa({ placed: { "light.bottom": "light", "light.top": "light" }, rooms: { "light.top": "Gym Room", "light.bottom": "Outdoor 2F" },
        registry: { "light.bottom": "gang", "light.top": "gang" } });
      return v.room("Gym Room") === "light.top" && v.room("Outdoor 2F") === "light.bottom" && v.lights() === "light.bottom,light.top"
        && v.badge("light.top") && v.badge("light.bottom") && v.devices.ids.join() === "light.bottom";
    }],
    ["a lock wrapping a relay hidden in the villa's system: the lock keeps its badge, is listed and is the device", () => {
      const v = villa({ placed: { "switch.relay": "switch", "lock.parking": "lock" }, rooms: { "switch.relay": "Parking", "lock.parking": "Parking" },
        registry: { "switch.relay": "box", "lock.parking": "box" }, hidden: ["switch.relay"] });
      return v.badge("lock.parking") && !v.badge("switch.relay") && v.room("Parking") === "lock.parking"
        && v.devices.ids.join() === "lock.parking" && !v.devices.isHidden("lock.parking") && v.devices.deviceOf("switch.relay") === "lock.parking";
    }],
    ["a reading nobody placed folds under its device: listed in that device's window, no row of its own", () => {
      const v = villa({ placed: { "switch.pump": "switch" }, rooms: { "switch.pump": "Plant" },
        registry: { "switch.pump": "plug", "sensor.pump_power": "plug" } });
      return v.devices.deviceOf("sensor.pump_power") === "switch.pump" && v.window("switch.pump") === "sensor.pump_power"
        && v.room("Plant") === "switch.pump" && v.devices.ids.join() === "switch.pump";
    }],
    ["two placed readings of one device: two badges, two rows, one device and one window with both readings", () => {
      const v = villa({ placed: { "sensor.combo_temperature": "sensor", "sensor.combo_humidity": "sensor" },
        rooms: { "sensor.combo_temperature": "Gym Room", "sensor.combo_humidity": "Gym Room" },
        registry: { "sensor.combo_temperature": "combo", "sensor.combo_humidity": "combo", "sensor.combo_battery": "combo" } });
      return v.badge("sensor.combo_temperature") && v.badge("sensor.combo_humidity")
        && v.room("Gym Room") === "sensor.combo_temperature,sensor.combo_humidity" && v.devices.ids.join() === "sensor.combo_temperature"
        && v.window("sensor.combo_humidity") === "sensor.combo_battery,sensor.combo_humidity"
        && v.window("sensor.combo_temperature") === v.window("sensor.combo_humidity");
    }],
    ["a reading the owner grouped under another's badge: no badge's row, its reading in that window", () => {
      const v = villa({ placed: { "sensor.a_temperature": "sensor", "sensor.a_humidity": "sensor" },
        rooms: { "sensor.a_temperature": "Gym Room", "sensor.a_humidity": "Gym Room" }, registry: {},
        groups: [{ id: "g", primaryEntityId: "sensor.a_temperature", memberEntityIds: ["sensor.a_humidity"] }] });
      return v.room("Gym Room") === "sensor.a_temperature" && v.window("sensor.a_temperature") === "sensor.a_humidity"
        && v.devices.ids.join() === "sensor.a_temperature";
    }],
    // architecture review, 2026-12-07, item 1: "on the map" has one answer (config/onTheMap)
    ["a 3D object named after a device with no row in Settings: its badge, its room's list and its family's, by itself", () => {
      const v = villa({ placed: { "light.desk": "light" }, objects: ["light.desk", "light.shelf"],
        rooms: { "light.desk": "Gym Room", "light.shelf": "Gym Room" }, registry: { "light.desk": "strip", "light.shelf": "strip" } });
      return v.badge("light.shelf") && v.room("Gym Room") === "light.desk,light.shelf" && v.lights() === "light.desk,light.shelf"
        && v.pictured() === "light.desk,light.shelf";
    }],
    ["a row switched off in Settings: nowhere on the map, the pictures taken before it included", () => {
      const v = villa({ placed: { "light.desk": "light", "light.spare": "light" }, off: ["light.spare"], objects: ["light.desk", "light.spare"],
        rooms: { "light.desk": "Gym Room", "light.spare": "Gym Room" }, registry: {} });
      return !v.badge("light.spare") && v.pictured() === "light.desk" && v.room("Gym Room") === "light.desk"
        && v.lights() === "light.desk" && v.devices.ids.join() === "light.desk";
    }],
  ];
  for (const [name, holds] of cases) ck(name, holds());
}

done("✅ a chosen room opens and closes by its rules, says its lights, and its list opens at its scenes");
