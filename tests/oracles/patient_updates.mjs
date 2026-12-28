// A page redrawn less for what no map shows (owner, 2026-12-28: 81 of 102 redraws of his page carried no device of the
// map): one more figure of a technical sensor waits about 2 s for company, and nothing else waits longer than before.
import { ck, done } from "../consistency/check.mjs";
const { PushBatch, PATIENT_MS } = await import("@/utils/pushBatch");
const { canWait, setMapped } = await import("@/utils/pushCounts");

const NET = "sensor.example_traffic", LOAD = "sensor.example_load", TEMP = "sensor.example_room", LOCK = "lock.example_door";
ck("before the map is read, nothing waits", !canWait(NET, "1", "2"));
setMapped([TEMP, LOCK]);
ck("one more figure of a sensor the map does not show can wait", canWait(NET, "1.5", "2"));
for (const [why, args] of [["a sensor on the map", [TEMP, "21", "22"]], ["a sensor going unavailable", [NET, "2", "unavailable"]], ["one coming back", [NET, "unavailable", "2"]],
  ["its first report", [NET, undefined, "2"]], ["a word", ["sensor.example_mode", "heat", "cool"]], ["a slider", ["number.example_level", "10", "20"]], ["a switch not on the map", ["switch.example", "off", "on"]]])
  ck(`  ...never ${why}`, !canWait(...args));

/** Reports `[ms, id, state, waits]` through the real batch on a pretend clock: when each redraw came, with what. */
function redraws(reports, hold) {
  let now = 0, n = 0; const timers = new Map(), out = [];
  const b = new PushBatch(250, (m) => out.push([now, [...m.keys()].join("+")]), (fn, ms) => { timers.set(++n, [now + ms, fn]); return n; }, (t) => timers.delete(t));
  for (let i = 0; now <= 12000; now += 10) {
    for (const [k, [at, fn]] of [...timers]) if (at <= now && timers.has(k)) { timers.delete(k); fn(); }
    if (hold && now === hold[0]) b.hold(); if (hold && now === hold[1]) b.release();
    for (; i < reports.length && reports[i][0] <= now; i++) b.push({ entity_id: reports[i][1], state: reports[i][2] }, reports[i][3]);
  }
  return out;
}
const busy = Array.from({ length: 40 }, (_, i) => [i * 250, i % 2 ? NET : LOAD, String(i), true]);
ck("ten seconds of technical readings, four a second: five redraws, not forty", redraws(busy).length === 5, redraws(busy).map((r) => r[0]));
ck("a lock among them is shown as soon as ever, and takes the waiting ones along",
  JSON.stringify(redraws([[0, NET, "1", true], [500, LOCK, "unlocked", false]])) === JSON.stringify([[750, `${NET}+${LOCK}`]]), redraws([[0, NET, "1", true], [500, LOCK, "unlocked", false]]));
ck("a reading after a lock does not hold the lock back", redraws([[0, LOCK, "unlocked", false], [100, NET, "1", true]])[0][0] === 250);
ck("alone, a reading waits its 2 s and no more", redraws([[0, NET, "1", true]]).join() === `${PATIENT_MS},${NET}`);
ck("a hidden page draws nothing, and all of it at once when shown", redraws([[0, NET, "1", true], [500, LOCK, "locked", false]], [100, 5000]).join() === `5000,${NET}+${LOCK}`);
console.log("\n  through the app's own store:");
const noop = () => {};
globalThis.window = { addEventListener: noop, removeEventListener: noop, location: { protocol: "http:", host: "localhost", origin: "http://localhost", pathname: "/" } };
globalThis.document = { hidden: false, addEventListener: noop, removeEventListener: noop, querySelector: () => null };
const { EntityStore } = await import("@/ha/entityStore");
let say = null; const said = (id, state) => say({ data: { entity_id: id, new_state: { entity_id: id, state, attributes: {}, last_updated: String(Math.random()) } } });
const store = new EntityStore({ connect: async () => {}, subscribeEvents: async (t, f) => { if (t === "state_changed") say = f; }, disconnect: noop }, {});
await store.connect();
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), shows = (id) => store.getState().entities[id]?.state;
said(NET, "1"); said(LOCK, "locked"); await wait(400);
ck("a first report and a lock: on screen within the usual moment", shows(NET) === "1" && shows(LOCK) === "locked");
said(NET, "2"); await wait(600);
ck("the sensor's next figure is still waiting", shows(NET) === "1");
ck("  ...though what reads the villa at once has it (the map, a badge)", store.snapshot()[NET].state === "2");
await wait(1700); ck("  ...and on screen after its 2 s", shows(NET) === "2");
said(NET, "3"); await wait(300); said(LOCK, "unlocked"); await wait(400);
ck("a lock that opens meanwhile: at once, with the figure", shows(LOCK) === "unlocked" && shows(NET) === "3");
store.dispose();

done("✅ technical readings wait for company; everything a person acts on does not");
