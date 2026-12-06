// A chosen room's strip (owner, 2026-12-06: "tap a room: its controls in one strip", hud/RoomStrip) and the room's
// list it opens, driven by value.
import { ck, done } from "../consistency/check.mjs";
const { lightsWords } = await import("@/components/hud/RoomStrip");
const { START, screenReducer } = await import("@/pages/screen");

console.log("  what the strip says of the room's lights");
ck("a room with no light says nothing of lights", lightsWords(0, 0) === null);
ck("none on: 'No lights on'", lightsWords(3, 0) === "No lights on");
ck("one on: '1 light on'", lightsWords(3, 1) === "1 light on");
ck("two on: '2 lights on'", lightsWords(3, 2) === "2 lights on");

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

done("✅ a chosen room says its lights, and its list opens at its scenes");
