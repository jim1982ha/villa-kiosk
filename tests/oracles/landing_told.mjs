// WHERE VESTA PUT THE VISITOR DOWN IS IN ITS REPORT (retro of 2026-12-24, item 2): "i land on the bed in walking mode
// (see the log on prod)" had no log to read — the landing's lines went to the debug channel only, so its cause was
// worked out from the code and the model file. Each landing now goes into the device telemetry (`spawn`), and its line
// in Settings › Advanced › Device telemetry says the room, whether it was moved and why, the floor and the time.
import { ck, done } from "../consistency/check.mjs";
const { summarise } = await import("@/components/settings/telemetryLines");

const moved = summarise({ kind: "spawn", at: "2026-12-24T07:28:00Z", room: "Bedroom 3", movedM: 1.2,
  why: "not clear above the room's floor 3.06", floorY: 3.06, ms: 140 });
ck("a landing moved off a bed: its room, how far and why, its floor, its time",
  moved.includes("Bedroom 3") && moved.includes("1.2 m") && moved.includes("not clear") && moved.includes("3.06")
  && moved.includes("140"), moved);

const asked = summarise({ kind: "spawn", at: "2026-12-24T07:28:00Z", room: "Living Room", movedM: 0, floorY: 0, ms: 20 });
ck("a landing where it was asked says so", asked.includes("Living Room") && asked.includes("where asked"), asked);

const dflt = summarise({ kind: "spawn", at: "2026-12-24T07:28:00Z", room: "Living Room", asked: false, movedM: 0, floorY: 0, ms: 20 });
ck("the default landing (no room picked) says so, never \"where asked\"", dflt.includes("default landing") && !dflt.includes("where asked"), dflt);
const stuck = summarise({ kind: "spawn", at: "2026-12-24T07:28:00Z", room: "Bedroom 3", asked: true, movedM: 0,
  why: "not clear above the room's floor 3.06", floorY: 3.06, ms: 840 });
ck("a spot blocked with no clear one near keeps its reason", stuck.includes("no clear spot") && stuck.includes("not clear"), stuck);

done("✅ every landing is told in the device telemetry");
