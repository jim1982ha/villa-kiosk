// "Since when" on a card, and how often its history is read (owner, 2026-12-28: "check if there is any redundant checks"):
// a pump's power on a card had all the villa keeps of it read again at each reading, 19 times in seven minutes, 5.4 MB.
import { ck, done } from "../consistency/check.mjs";
const { FIGURE_READ_MS, sinceAsks } = await import("@/hooks/useStateSince");
const { Settling } = await import("@/utils/settling");
const { setMapped, notePush, pushCounts } = await import("@/utils/pushCounts");

const PUMP = "sensor.example_power", DOOR = "binary_sensor.example_door", MIN = 60_000;
/** The hook's own rule over reports `[minute, id, state]`, looked at every second as its timer would: the reads asked. */
function reads(reports, until) {
  const live = {}, s = new Settling(FIGURE_READ_MS), at = []; let key = null, n = 0;
  for (let t = 0; t <= until * MIN; t += 1000) {
    for (; n < reports.length && reports[n][0] * MIN <= t; n++) live[reports[n][1]] = { state: reports[n][2], last_changed: String(reports[n][0]) };
    const { words, figures } = sinceAsks(Object.keys(live), live), k = `${words}#${s.follow(figures, t).held}`;
    if (k !== key) { key = k; at.push(t / MIN); }
  }
  return at;
}
const pump = Array.from({ length: 19 }, (_, i) => [0.4 * (i + 1), PUMP, String(700 + i)]);
ck("nineteen readings of a pump in seven minutes: two reads, not twenty", reads([[0, PUMP, "0"], ...pump], 9).length === 2, reads([[0, PUMP, "0"], ...pump], 9));
ck("a door on the same cards is read at once, each time", reads([[0, DOOR, "off"], [0, PUMP, "0"], [1, DOOR, "on"], [2, DOOR, "off"]], 4).join() === "0,1,2");
ck("a pump gone unavailable, and back: at once too", reads([[0, PUMP, "0"], [1, PUMP, "unavailable"], [2, PUMP, "0"]], 3).join() === "0,1,2");
ck("back at the same value between two reads: read once more when due, never missed", reads([[0, PUMP, "0"], [1, PUMP, "700"], [2, PUMP, "0"]], 9).join() === "0,5");
ck("a restart that rewrites the same word reads nothing", reads([[0, DOOR, "on"], [3, DOOR, "on"]], 9).join() === "0");
const s = new Settling(1000); s.follow("a", 0);
ck("the limit from both sides: just under the time waits, at it follows", s.follow("b", 999).held === "a" && s.follow("b", 999).wait === 1 && s.follow("b", 1000).held === "b");

console.log("\n  the page's redraws, counted:");
notePush([PUMP], 0); ck("nothing is counted before the map is read", Object.keys(pushCounts()).length === 0);
setMapped([DOOR]); notePush([PUMP], 1000); notePush([PUMP, DOOR], 11_000); notePush([PUMP], 21_001); notePush([PUMP], 27_001);
const c = pushCounts();
ck("each batch, and those with no device of the map; a gap over 10 s is not time on screen", c.pushes === 4 && c.pushQuiet === 3 && c.pushMin === 0.3, c);
done("✅ a figure's history is read when it is due, a real change's at once");
