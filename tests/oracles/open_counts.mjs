// ONE COUNT OF WHAT IS OPEN (owner, 2026-11-12: a fault right again, or held as expected, is on Watch, "counted, marked
// and signed nowhere"). The Schedule tab and the monthly recap counted it, and the Readiness missed a ticket whose device
// is right again while the Tickets tab counted it. One table: each case's record alone in the pretend villa, and what
// every reader says of it, as drawn: the Schedule's figures, the Readiness check, the recap's line, the Tickets tab's
// name, the top bar's button.
import { ck, done } from "../consistency/check.mjs";
import { h, text } from "../consistency/screen.mjs";
import { pretendVilla, withinVilla } from "../consistency/villa.mjs";
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: CockpitModal } = await import("@/components/cockpit/CockpitModal");
const { doorsFor } = await import("@/auth/doors");
const { useAnnouncements } = await import("@/messages/AnnouncementsContext");
const { useVillaAttention } = await import("@/components/cockpit/useVillaAttention");
const { useFmData } = await import("@/fm/FmDataContext");
const { DOCUMENT_KINDS } = await import("@/fm/monthlyDocument");
const { NO_FM_TERMS } = await import("@/fm/fmTypes");
globalThis.window = globalThis.window ?? { location: { pathname: "/" } };

const PUMP = "switch.example_pool_pump", LEAK = "binary_sensor.example_bath_leak", HOOD = "fan.example_kitchen_hood";
const moment = (min) => new Date(Date.now() + min * 60_000).toISOString();
const noop = () => {};
let made = 0;
const record = (status, entityId, more = {}) => ({ id: `t-${++made}`, title: `Problem ${made}`, status, openedAt: moment(-120), entityId,
  photoIds: [], source: "vesta_agent", origin: "alert", check: "minutes", updates: [{ at: moment(-120), status: "open", photoIds: [] },
    ...(status === "in_progress" ? [{ at: moment(-60), status, by: "Owner", photoIds: [] }] : [])], ...more });
const RIGHT = { closesAt: moment(8) };

/** What every reader says of `tickets`; `red`: the leak sensor sounding; `hidden`: devices hidden in the villa's system. */
async function readers(tickets, { red = false, hidden = [], role = "owner" } = {}) {
  const world = await pretendVilla({ role });
  const set = (id, state) => { world.ha.state.entities[id] = { ...world.ha.state.entities[id], state }; };
  set("sensor.example_study_temperature", "21");
  if (red) set(LEAK, "on");
  world.ha.state.hiddenInHaEntityIds = new Set(hidden);
  // (the late task aside: an open issue of its own)
  world.fm.data = { ...world.fm.data, tickets, schedules: world.fm.data.schedules.filter((s) => s.id === "s-pool") };
  const draw = async (el) => text(renderToStaticMarkup(await withinVilla(world, el)));
  const cockpit = (tab) => draw(h(CockpitModal, { onClose: noop, onOpenEntity: noop, doors: doorsFor(role, true), tab, onTab: noop,
    landing: null, onLanded: noop, onLand: noop, inboxFilter: null, onInboxFilter: noop, onReportProblem: noop }));
  let button, recap;
  const Read = () => {
    button = useAnnouncements().cockpit;
    const { openWork } = useVillaAttention();
    recap = DOCUMENT_KINDS.recap.build({ fm: useFmData().data, terms: NO_FM_TERMS, villaName: "V", openWork,
      readiness: { checks: [], passed: 0, total: 0, overall: "pass", availability: { total: 0, offline: [], partly: [] } } }, moment(0).slice(0, 7));
    return null;
  };
  await draw(h(Read));
  const schedule = await cockpit("schedule"), readiness = await cockpit("readiness");
  const n = (said, words) => Number(words.exec(said)?.[1] ?? 0);
  const check = /No Open Faults or Tickets|(?:\d+ Open Faults?)?(?: · )?(?:\d+ Tickets? in Progress)?(?=\|)/g;
  const line = [...readiness.matchAll(check)].map((m) => m[0]).find(Boolean) ?? "(no check)";
  return {
    schedule: [n(schedule, /(\d+)\|Open Faults?\|/), n(schedule, /(\d+)\|Tickets? in Progress\|/)],
    readiness: [n(line, /(\d+) Open Fault/), n(line, /(\d+) Ticket/)],
    recap: [n(recap, /Open faults \(at recap date\): \*\*(\d+)\*\*/), n(recap, /Tickets in progress: \*\*(\d+)\*\*/)],
    tab: n(schedule, /Tickets \((\d+)\)/), bar: [button.open, button.ticketsInProgress],
    said: { readiness: line, recap: recap.split("\n").find((l) => l.startsWith("- Open faults")), bar: button.summary },
  };
}

// each case: its records, the faults and tickets every reader counts, and the cards the top bar's number counts
const CASES = [
  ["an Open Fault", [record("open", PUMP)], 1, 0, 1],
  ["a fault right again (on Watch)", [record("open", PUMP, RIGHT)], 0, 0, 0],
  ["a fault held as expected (on Watch)", [record("open", PUMP, { expected: "Expected while the villa is empty" })], 0, 0, 0],
  ["a Ticket in Progress", [record("in_progress", PUMP)], 0, 1, 0],
  ["a ticket whose device is right again", [record("in_progress", PUMP, RIGHT)], 0, 1, 0],
  ["a ticket whose device is red", [record("in_progress", LEAK)], 0, 1, 1, { red: true }],
  ["all of them, each on its device", [record("open", PUMP), record("open", HOOD, RIGHT), record("in_progress", LEAK),
    record("in_progress", "lock.example_gate", RIGHT)], 1, 2, 2, { red: true }],
  ["two tickets of one device, one right again: one card", [record("in_progress", PUMP), record("in_progress", PUMP, RIGHT)], 0, 1, 0],
  // a record no device of the villa stands for is a card of its own, never dropped
  ["faults naming no device, one the villa no longer has, and a hidden one", [record("open", undefined), record("open", "switch.gone"),
    record("open", HOOD)], 3, 0, 3, { hidden: [HOOD] }],
  ["tickets naming no device and a hidden one, right again", [record("in_progress", undefined, RIGHT), record("in_progress", HOOD, RIGHT)],
    0, 2, 0, { hidden: [HOOD] }],
  ["a status this version does not know: an Open Fault", [record("escalated", PUMP)], 1, 0, 1],
];
for (const [name, tickets, faults, inProgress, cards, villa] of CASES) {
  const got = await readers(tickets, villa), want = [faults, inProgress];
  ck(`${name}: ${faults} open, ${inProgress} in progress, on the Schedule, the Readiness, the recap, the Tickets tab's name and the top bar`,
     [got.schedule, got.readiness, got.recap].every((x) => x.join() === want.join()) && got.tab === inProgress
     && got.bar.join() === [cards, inProgress].join(), got);
}
{
  // the count is the profile's: a problem of a device it may not open is in no figure
  const { attentionFor, attentionOf } = await import("@/config/attention");
  const { devicesOf } = await import("../consistency/devices.mjs");
  const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
  const devices = devicesOf({ ids: [PUMP, HOOD] });
  const problems = { devices, ...attentionOf({ devices, entities: {}, entityMap: {}, resolvedRooms: {},
    fmData: { ...EMPTY_FM_DATA, tickets: [record("open", PUMP), record("in_progress", HOOD, RIGHT)] } }) };
  const count = (may) => { const { openWork: w } = attentionFor(problems, may); return [w.faults.length, w.tickets.length].join(); };
  ck("a profile counts only what it may open", count(() => true) === "1,1" && count((id) => id !== PUMP) === "0,1" && count((id) => id !== HOOD) === "1,0");
}
done("✅ every screen gives the same count of Open Faults and tickets");
