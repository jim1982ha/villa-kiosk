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

console.log("\n  a device with a part in another room: each room lists what is in it (owner, 2026-12-06, the Gym Room)");
{
  const { roomMembers } = await import("@/config/villaVisibility");
  const map = { "light.top": { type: "light" }, "light.bottom": { type: "light" } };
  const ctx = { entityMap: map, entities: Object.fromEntries(Object.keys(map).map((id) => [id, { entity_id: id, state: "off", attributes: {} }])),
    dismissed: new Set(), suppressed: new Set(), mapped: new Set(Object.keys(map)),
    deviceOf: () => "light.bottom", roomOf: (id) => (id === "light.top" ? "Gym Room" : "Outdoor 2F") };
  ck("the Gym Room lists its light, though the device's row is outdoors", roomMembers("owner", "Gym Room", ctx).join() === "light.top");
  ck("  ...and outdoors, the device's row", roomMembers("owner", "Outdoor 2F", ctx).join() === "light.bottom");
  const same = { ...ctx, roomOf: () => "Gym Room" };
  ck("  ...both parts in one room: each on the map, each listed (a badge each)", roomMembers("owner", "Gym Room", same).join() === "light.top,light.bottom");
}

done("✅ a chosen room opens and closes by its rules, says its lights, and its list opens at its scenes");
