// A DEVICE'S WINDOW LISTS EACH CASE ONCE (owner, 2026-12-14: "so we never see double reports or faults or cards, for a
// single case"). A ticket whose device is red is in its device's issue card, Edit Ticket on it, and was a folded line of
// its own under it too: one leak, two lines for the same ticket. What the window draws, then what decides it
// (config/deviceWindow), by value.
import { ck, done } from "../consistency/check.mjs";
import { h, text } from "../consistency/screen.mjs";
import { pretendVilla, withinVilla } from "../consistency/villa.mjs";
const { renderToStaticMarkup } = await import("react-dom/server");
const { DeviceIssues, OpenTicketButton } = await import("@/components/panels/DeviceWindowPieces");
const { PanelActionsProvider, NO_PANEL_ACTIONS } = await import("@/components/panels/PanelActionsContext");
globalThis.window = globalThis.window ?? { location: { pathname: "/" } };

const LEAK = "binary_sensor.example_bath_leak";
const moment = (min) => new Date(Date.now() + min * 60_000).toISOString();
// each opened an hour before the one named first: the newest first, never by the millisecond
const opened = (id) => moment(-120 - 60 * (id.charCodeAt(0) - 97));
const ticket = (id, title, status = "in_progress") => ({ id, title, status, openedAt: opened(id), entityId: LEAK, photoIds: [], source: "owner",
  updates: [{ at: opened(id), status: "open", photoIds: [] }, ...(status === "open" ? [] : [{ at: moment(-60), status, by: "Owner", photoIds: [] }])] });

/** The leak sensor's window: its folded lines' words, and whether its footer offers Open Ticket. */
async function windowOf(tickets, { red = true } = {}) {
  const world = await pretendVilla({ role: "owner" });
  if (red) world.ha.state.entities[LEAK] = { ...world.ha.state.entities[LEAK], state: "on" };
  world.fm.data = { ...world.fm.data, tickets };
  const none = () => {};
  const faults = { ids: [LEAK], open: none, editTicket: none, raiseTicket: none, showTicket: none, openSchedule: none };
  const draw = async (el) => renderToStaticMarkup(await withinVilla(world, h(PanelActionsProvider,
    { value: { ...NO_PANEL_ACTIONS, may: { edit: true, reportFault: true }, faults } }, el)));
  const html = await draw(h(DeviceIssues));
  return { lines: [...html.matchAll(/panel-issue-fold-words">([^<]*)</g)].map((m) => m[1]), openTicket: /Open Ticket/.test(text(await draw(h(OpenTicketButton)))) };
}

console.log("  the window, as drawn:");
const A = ticket("a", "Water under the bath"), B = ticket("b", "Replace the sensor battery");
const alone = await windowOf([A]);
ck("a red device with its ticket: one line, the issue card's, and no second Open Ticket",
   alone.lines.length === 1 && /Ticket in Progress/.test(alone.lines[0]) && !alone.openTicket, alone);
const two = await windowOf([A, B]);
ck("  ...with a second, different ticket: each on one line", two.lines.length === 2
   && [A, B].every((t) => two.lines.filter((l) => l.includes(t.title)).length === 1) && !two.openTicket, two);
const quiet = await windowOf([A, B], { red: false });
ck("the device reading right: its tickets' lines alone", quiet.lines.length === 2 && quiet.lines.every((l) => /^Ticket in Progress · /.test(l)) && !quiet.openTicket, quiet);
const bare = await windowOf([], { red: false });
ck("nothing open: no line, Open Ticket offered", bare.lines.length === 0 && bare.openTicket, bare);

console.log("\n  what decides it, by value:");
{
  const { deviceWindow, drawnLines } = await import("@/config/deviceWindow");
  const { attentionFor, attentionOf } = await import("@/config/attention");
  const { cockpitIssues, cardOfTicket } = await import("@/config/cockpitIssues");
  const { devicesOf } = await import("../consistency/devices.mjs");
  const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
  const of = (tickets, state, writing = null) => {
    const entities = { [LEAK]: { entity_id: LEAK, state, attributes: { device_class: "moisture" }, last_changed: moment(-5), last_updated: moment(-5), context: { id: "" } } };
    const devices = devicesOf({ ids: [LEAK], entities, unavailable: state === "unavailable" ? [LEAK] : [] }), fmData = { ...EMPTY_FM_DATA, tickets };
    const view = attentionFor({ devices, ...attentionOf({ devices, entities, entityMap: {}, resolvedRooms: {}, fmData }) }, () => true);
    const issues = cockpitIssues(view, { fmData, cadence: null, now: new Date(), entities, entityMap: {}, resolvedRooms: {} });
    const w = deviceWindow([LEAK], { cards: issues.open, records: tickets, cardOf: (t) => cardOfTicket(issues, t), attentionItems: view.attentionItems, devices });
    return { lines: drawnLines(w.lines, (id) => id === writing).map((l) => l.key).join(), leak: w.says("alarm", LEAK, "Leak detected"), lost: w.says("unavailable", LEAK, "Unavailable"), footer: w.needsOpenTicket };
  };
  const is = (name, got, want) => ck(name, JSON.stringify(got) === JSON.stringify(want), got);
  is("red with its ticket: the issue card's line, which says the leak", of([A], "on"), { lines: "issues", leak: true, lost: false, footer: false });
  is("  ...and a second ticket: its own line after it", of([A, B], "on"), { lines: "issues,b", leak: true, lost: false, footer: false });
  is("  ...its Close form being filled in when the device turned red: its line stays, in its place", of([A, B], "on", "a"), { lines: "issues,a,b", leak: true, lost: false, footer: false });
  is("  ...and a fault nobody took on: on the issue card", of([A, ticket("c", "Seal is loose", "open")], "on"), { lines: "issues", leak: true, lost: false, footer: false });
  is("red with no record: the issue card offers Open Ticket, not the footer", of([], "on"), { lines: "issues", leak: true, lost: false, footer: false });
  is("offline with its ticket: the ticket's line alone, which says it", of([A], "unavailable"), { lines: "a", leak: false, lost: true, footer: false });
  is("reading right with two tickets: their lines", of([A, B], "off"), { lines: "a,b", leak: false, lost: false, footer: false });
  is("nothing open: no line, the footer offers Open Ticket", of([], "off"), { lines: "", leak: false, lost: false, footer: true });
}
done("✅ a device's window lists each case once");
