// What could not be read is never said to be fine (architecture review, 2027-01-01): the Readiness checks with a lock or a
// light unavailable; an older month's recap whose closed faults the server no longer keeps; a task due yesterday evening
// or tomorrow at dawn. Driven by value: buildReadiness and the recap itself. Invented ids.
import { ck, done } from "../consistency/check.mjs";
const { deviceFolding, villaDevices, lookFacts } = await import("@/config/deviceGroups");
const { onTheMap } = await import("@/config/onTheMap");
const { buildReadiness } = await import("@/fm/readiness");
const { deriveTiles } = await import("@/config/summaryTiles");
const { buildMonthlyRecap } = await import("@/fm/fmDocuments");
const { monthBounds } = await import("@/fm/fmEngine");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
const { localMidnight, HOUR_MS, DAY_MS } = await import("@/utils/localDay");

const nothingOpen = { faults: [], tickets: [] };
const check = (states, id) => {
  const entities = Object.fromEntries(Object.entries(states).map(([e, state]) => [e, { entity_id: e, state, attributes: { friendly_name: e },
    last_changed: "2026-12-30T08:00:00.000Z", last_updated: "2026-12-30T08:00:00.000Z" }]));
  // the villa's devices as the app builds them: each of these placed on the map, on its own
  const entityMap = Object.fromEntries(Object.keys(entities).map((e) => [e, { entityId: e, type: e.split(".")[0], label: e }]));
  const none = new Set(), map = onTheMap({ sceneEntityIds: new Set(Object.keys(entities)), entityMap, inHa: (e) => e in entities, hidden: none, dismissed: none });
  const folding = deviceFolding(map.placed, [], {}, {});
  const input = { entityMap, deviceGroups: [], dismissed: none, hidden: none, suppressed: none, batteries: none, map, entities,
    entityDeviceIds: {}, deviceUnits: {}, folding };
  const devices = villaDevices({ villaRead: true, ...input, facts: lookFacts(input, folding) });
  return buildReadiness(entities, { devices, attentionItems: [], openWork: nothingOpen }, entityMap).checks.find((c) => c.id === id);
};
const is = (c, state, detail, ids) => c?.state === state && c.detail === detail && c.entityIds.join() === ids;

console.log("  Readiness:");
let c = check({ "lock.front": "unavailable", "lock.back": "unavailable" }, "locks");
ck("both locks unavailable: a warning naming them, never \"All 0 locks secured\"", is(c, "warn", "2 unavailable.", "lock.front,lock.back"), c);
c = check({ "lock.front": "locked", "lock.back": "unavailable" }, "locks");
ck("  ...one of the two: the same", is(c, "warn", "1 unavailable.", "lock.back"), c);
c = check({ "lock.front": "unlocked", "lock.back": "unavailable" }, "locks");
ck("  ...beside an unlocked one: both said", is(c, "warn", "1 unlocked, 1 unavailable.", "lock.front,lock.back"), c);
c = check({ "lock.front": "locked", "lock.back": "locked" }, "locks");
ck("  ...both locked: passes, both counted", is(c, "pass", "All 2 locks locked.", ""), c);
c = check({ "light.a": "unavailable", "light.b": "unavailable" }, "lights");
ck("every light unavailable: a warning, never \"All lights off\"", is(c, "warn", "2 unavailable.", "light.a,light.b"), c);
c = check({ "light.a": "on", "light.b": "unavailable" }, "lights");
ck("  ...one on, one unavailable: both said", is(c, "warn", "1 still on, 1 unavailable.", "light.a,light.b"), c);
c = check({ "light.a": "off", "light.b": "off" }, "lights");
ck("  ...all off: passes", is(c, "pass", "All lights off.", ""), c);

c = check({ "light.a": "unknown", "light.b": "off" }, "lights");
ck("  ...one with no value: a warning too, in the doors' words", is(c, "warn", "1 not reporting.", "light.a"), c);

console.log("\n  the Lights tile says the same:");
const tile = (states) => {
  const entities = Object.fromEntries(Object.entries(states).map(([e, state]) => [e, { entity_id: e, state, attributes: {} }]));
  const t = deriveTiles(entities, {}, {}, { has: () => true, controls: () => true }, null, { has: () => true }).find((x) => x.kind === "lights");
  return [t?.value, t?.tone].join();
};
for (const [states, want] of [[{ "light.a": "unavailable", "light.b": "unavailable" }, "2 Unavailable,warn"],
  [{ "light.a": "unavailable", "light.b": "off" }, "1 Unavailable,warn"], [{ "light.a": "unknown", "light.b": "off" }, "1 Unknown,warn"],
  [{ "light.a": "on", "light.b": "unavailable" }, "1 On,on"], [{ "light.a": "off", "light.b": "off" }, "All Off,off"],
  [{ "light.a": "unavailable" }, "Unavailable,warn"]])
  ck(`  ${Object.values(states).join(" and ")}: ${want.split(",")[0]}`, tile(states) === want, tile(states));

console.log("\n  the recap of an older month:");
const NOW = Date.parse("2027-01-01T04:00:00Z");
const keeps = { clearedDays: 90, repairedDays: 365, recordsDays: 365 };
const recap = (over) => buildMonthlyRecap({ fm: EMPTY_FM_DATA, month: "2026-09", villaName: "V", openWork: nothingOpen, now: NOW, retention: keeps, ...over });
let said = recap();
ck("September's, made in January: no \"0 with no action\" for faults already deleted, and it says why",
   !/\*\*0\*\* with no action/.test(said) && !said.includes("No faults opened or resolved")
   && said.includes("older than 90 days are not retained") && said.includes("**0** with work done"), said);
said = recap({ month: "2026-12" });
ck("  ...December's is held whole: both counts, no such line", said.includes("**0** with work done, **0** with no action")
   && !said.includes("no longer kept") && said.includes("No faults opened or resolved"), said);
for (const [name, retention] of [["not said by the server", null], ["kept for ever", { clearedDays: 0, repairedDays: 0, recordsDays: 0 }]])
  ck(`  ...${name}: as before`, recap({ retention }).includes("**0** with work done, **0** with no action"));
said = recap({ month: "2025-11" });
ck("  ...past all: neither count, nor the tickets', and no \"No maintenance\" or \"No spend recorded\"", !/No maintenance recorded|No spend recorded|Faults closed this month:|Tickets closed this month/.test(said)
   && said.includes("older than 365 days are not retained") && said.includes("Work older than 365 days is not retained")
   && said.includes("Spend older than 365 days is not retained"), said);
// December begins 31 days before this 1 January (the villa's midnight): held whole on the 90th day after it began, not the 91st
const begins = monthBounds("2026-12").start, whole = (days) => recap({ month: "2026-12", now: begins + days * DAY_MS }).includes("with no action\n");
ck("  ...the edge: whole 90 days after the month began, no longer a day later", whole(90) && !whole(91), [whole(90), whole(91)]);

console.log("\n  the recap's due dates are the villa's calendar days:");
const midnight = localMidnight(NOW);
const due = (dueAt, now, everyDays = 3) => {
  const fm = { ...EMPTY_FM_DATA, schedules: [{ id: "s", title: "Pool visit", everyDays, enabled: true }],
    completions: [{ id: "c", scheduleId: "s", at: new Date(dueAt - everyDays * DAY_MS).toISOString(), photoIds: [] }] };
  return recap({ fm, now, month: "2026-12" }).split("\n").find((l) => l.startsWith("| Pool visit")) ?? "";
};
let row = due(midnight - 4 * HOUR_MS, midnight + 7 * HOUR_MS);
ck("due yesterday 20:00, read at 07:00: 1 day overdue", row.includes("1 day overdue (by"), row);
row = due(midnight + 30 * HOUR_MS, midnight + 20 * HOUR_MS);
ck("due tomorrow 06:00, read at 20:00: in 1 day", row.includes("Due in 1 day (by"), row);
row = due(midnight + 22 * HOUR_MS, midnight + 1 * HOUR_MS);
ck("due tonight: today", row.includes("Due today (by"), row);
row = due(midnight + 6 * HOUR_MS, midnight + 20 * HOUR_MS);
ck("due this morning, read tonight: still due today, not overdue", row.includes("Due Soon | Due today (by"), row);
const allDay = [1, 3, 5, 30].flatMap((every) => [1, 9, 15, 23].map((hour) => due(midnight + 20 * HOUR_MS, midnight + hour * HOUR_MS, every)));
ck("  ...at any hour of its due day, whatever its interval: Due Soon, as its line says", allDay.every((r) => r.includes("Due Soon | Due today (by")), allDay.filter((r) => !r.includes("Due Soon | Due today")));
row = due(midnight - 1000, midnight + 1000);
ck("due yesterday, its day just over: overdue, and the line says the same", row.includes("**Overdue** | 1 day overdue (by"), row);
done("✅ what could not be read is never said to be fine: doors, lights, an older month's faults, a due date");
