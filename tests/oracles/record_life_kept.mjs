// A RECORD'S HISTORY IS READ ONCE PER RECORD, AND NEVER STALE (owner, 2026-12-23: "find the hitch"). The Inbox's and
// the Tickets tab's cards are read again at every push of the villa's states; with hundreds of records kept, ordering
// every history and walking every record's life again at each push stalled the page. Each answer is now kept by the
// record it was read from. What a person sees must not move: a push that touches no record leaves every card as it
// was, the kept answer is the one a fresh copy of the same records gives, and a record that changes (the store
// replaces it) is read anew. Driven through the real path (attentionOf → attentionFor → cockpitIssues → messagePlaces).
import { ck, done } from "../consistency/check.mjs";
/** `got` is `want` (shown on failure). */
const same = (what, got, want) => ck(what, got === want, got);
const { devicesOf } = await import("../consistency/devices.mjs");
const { attentionOf, attentionFor } = await import("@/config/attention");
const { cockpitIssues } = await import("@/config/cockpitIssues");
const { messagePlaces } = await import("@/messages/messagesModel");
const { recordLife, stepsInTimeOrder } = await import("@/fm/fmEngine");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");

const NOW = new Date(2026, 11, 14, 10, 0).getTime();
const at = (min) => new Date(NOW + min * 60_000).toISOString();
const CADENCE = { checkMinutes: 5, nightlyAt: "02:00" };
const step = (min, status, extra = {}) => ({ at: at(min), status, photoIds: [], by: "Owner", ...extra });
const record = (id, entityId, steps, extra = {}) => {
  const last = steps[steps.length - 1];
  return { id, title: `Problem ${id}`, openedAt: at(-300), entityId, photoIds: [], source: "vesta_agent", origin: "alert",
    check: "minutes", status: last.status, ...(last.status === "resolved" ? { resolvedAt: last.at } : {}), updates: steps, ...extra };
};
const ids = ["switch.a", "switch.b", "switch.c", "sensor.other"];
const entitiesOf = (other) => Object.fromEntries(ids.map((id) => [id, { entity_id: id, state: id === "sensor.other" ? other : "on",
  attributes: {}, last_changed: at(-400), last_updated: at(-400), context: { id: "" } }]));
// a step written after its moment (a line from Telegram, at the end of the list): the order is by time, not position
const late = record("f1", "switch.a", [step(-200, "open"), step(-100, "resolved"), step(-150, "open", { kind: "noted", note: "Reminder sent" })],
  { alertNumber: 91, confirmsBy: at(-90), resolvedAt: at(-100), status: "resolved" });
const closedTicket = record("t2", "switch.b", [step(-200, "open"), step(-180, "in_progress"), step(-120, "resolved")], { alertNumber: 92, confirmsBy: at(-110) });
const open = record("f3", "switch.c", [step(-30, "open")], { alertNumber: 93 });
const ann = (seq, n) => ({ seq, at: at(-1), title: `#${n}-P2 told`, to: "", text: "", status: "", photos: [], key: `incident:${n}`, buttons: [], feed: "vesta" });
const messages = [ann(1, 91), ann(2, 92), ann(3, 93)];

// what a person is shown: every card of every list, and where each message is listed
function shown(fmData, entities) {
  const devices = devicesOf({ ids, entities });
  const view = attentionFor({ devices, ...attentionOf({ devices, entities, entityMap: {}, resolvedRooms: {}, fmData, cadence: CADENCE, now: NOW }) }, () => true);
  const issues = cockpitIssues(view, { fmData, cadence: CADENCE, now: new Date(NOW), entities, entityMap: {}, resolvedRooms: {} });
  const places = messagePlaces({ ...issues, announcements: messages, villa: [] });
  return JSON.stringify({ issues, listed: places.issues, of: messages.map((a) => places.of(a)), unread: places.unread });
}
const closedIds = (s) => JSON.parse(s).issues.closed.map((c) => c.key);

const fmData = { ...EMPTY_FM_DATA, tickets: [late, closedTicket, open] };
const first = shown(fmData, entitiesOf("1"));

// the order is by time: the late-written reminder sits between the opening and the close
same("a history is ordered by time, a late-written line in its place",
  stepsInTimeOrder(late).map((u) => u.kind ?? u.status).join(","), "open,noted,resolved");

// a push of the villa's states that touches no record: every card as it was
same("a state push touching no record leaves every card and every message's place as it was",
  shown(fmData, entitiesOf("2")), first);

// the kept answer is the answer: the same records copied afresh (nothing kept for them yet) read the same
const copy = JSON.parse(JSON.stringify(fmData));
same("records read for the first time give the same cards as records read before", shown(copy, entitiesOf("1")), first);
same("...and the same life", JSON.stringify(recordLife(copy.tickets[1])), JSON.stringify(recordLife(closedTicket)));

// a record changes as the store changes it: a new record, with one step more
same("the closed ticket is in the Tickets tab's closed cards before it is reopened", JSON.parse(first).issues.tickets.some((c) => c.ticket === "t2"), true);
same("...closed once, never reopened", [recordLife(closedTicket).reopened, recordLife(closedTicket).resolutions.length].join(","), "0,1");
const reopened = { ...closedTicket, status: "in_progress", resolvedAt: undefined, confirmsBy: undefined,
  updates: [...closedTicket.updates, step(-10, "in_progress", { kind: "reopened" })] };
const after = shown({ ...fmData, tickets: [late, reopened, open] }, entitiesOf("2"));
same("a reopened record is read anew: its life says reopened", recordLife(reopened).reopened, 1);
same("...its last step is the reopening", stepsInTimeOrder(reopened).at(-1).kind, "reopened");
same("...and the cards change with it", after !== first, true);
same("...the record it replaced still reads as it did", recordLife(closedTicket).reopened, 0);
same("a fault never taken on stays closed under Issues › Closed through all of it", closedIds(after).join(","), closedIds(first).join(","));
done("✅ a record's history and life are read once per record: nothing shown moves, a changed record is read anew");
