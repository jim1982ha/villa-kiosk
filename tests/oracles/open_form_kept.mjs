// WHAT IS TYPED IN A COCKPIT LIST IS NEVER DROPPED UNASKED (owner, 2027-01-01). Edit on one ticket, type, Edit on another:
// the text was gone and nothing was asked; the same in Spend and Schedule, at the next page, at a fold; and a ticket
// opened elsewhere sent the list back to its first page, the form and its text with it. Now VESTA asks its one question,
// "Discard what you typed?", before any of these, asks nothing when nothing is typed, and a list that changes by itself
// keeps the form and its text where they are. The same for a form under a card, and for a notice over the window.
//
// The three tabs themselves, open in a window in the pretend villa, pressed and typed into (consistency/livescreen.mjs).
import { ck, done } from "../consistency/check.mjs";
import { openScreen } from "../consistency/livescreen.mjs";
import { createElement as h } from "react";

const QUESTION = "Discard Changes?";
const ago = (hours) => new Date(Date.now() - hours * 3600_000).toISOString();
const nothing = () => {};
const two = (i) => String(i).padStart(2, "0");

const ticket = (i, over = {}) => ({ id: `t-${i}`, title: `Problem ${two(i)}`, status: "in_progress", openedAt: ago(i), deviceLabel: `Thing ${two(i)}`, photoIds: [],
  updates: [{ at: ago(i), status: "in_progress", by: "Owner", role: "owner", photoIds: [] }], ...over });
const closedTicket = (i) => ticket(i, { status: "resolved", openedAt: ago(200 + i), resolvedAt: ago(100 + i), updates: [
  { at: ago(200 + i), status: "in_progress", by: "Owner", role: "owner", photoIds: [] }, { at: ago(100 + i), status: "resolved", by: "Owner", role: "owner", photoIds: [] }] });
const many = (n, from = 1, make = ticket) => Array.from({ length: n }, (_, i) => make(from + i));

const { default: TicketsTab } = await import("@/components/fm/TicketsTab");
const tickets = (list, landing = null) => openScreen(() => h(TicketsTab, { onOpenEntity: nothing, deviceOptions: [], landing, onLanded: nothing }),
  { record: (own) => ({ ...own, tickets: list }) });
const typed = "Gate lock jams: part ordered";

console.log("  Tickets: another ticket, another page, a fold");
{
  const s = await tickets(many(12));
  await s.press("Edit", 0);
  await s.press("Edit", 0);                       // the first card is its form now: this is the second ticket's
  ck("nothing typed: Edit on another ticket opens it at once", !s.says(QUESTION) && s.field("Title") === "Problem 02", s.field("Title"));
  await s.type("Title", typed);
  await s.press("Edit", 0);
  ck("something typed: Edit on another ticket asks first", s.says(QUESTION) && s.field("Title") === typed, s.field("Title"));
  await s.press("Keep");
  ck("  ...Keep: the form and the text stay", !s.says(QUESTION) && s.field("Title") === typed, s.field("Title"));
  await s.press("Close", 0);
  ck("another ticket's Close form asks first too", s.says(QUESTION) && s.field("Title") === typed, s.field("Title"));
  await s.press("Keep");
  await s.press("Next Page");
  ck("the next page asks first", s.says(QUESTION) && s.says("1–10 of 12") && s.field("Title") === typed, s.field("Title"));
  await s.press("Discard");
  ck("  ...Discard: the next page, no form", s.says("11–12 of 12") && s.field("Title") === null && !s.says(QUESTION), s.field("Title"));
  await s.press("Edit", 0);
  await s.press("Previous Page");
  ck("nothing typed: another page at once", s.says("1–10 of 12") && !s.says(QUESTION) && s.field("Title") === null);
  await s.press("Edit", 0);
  await s.type("Title", typed);
  await s.press("Edit", 0);
  await s.press("Discard");
  ck("  ...Discard on another ticket's Edit: that ticket's form, with its own words, asked once", s.field("Title") === "Problem 02" && !s.says(QUESTION), s.field("Title"));
}
{
  const s = await tickets(many(3, 1, closedTicket));
  await s.press("Closed (3)");
  await s.press("Edit", 1);
  await s.type("Title", typed);
  await s.press("Closed (3)");
  ck("folding Closed over a form typed in asks first", s.says(QUESTION) && s.field("Title") === typed, s.field("Title"));
  await s.press("Discard");
  ck("  ...Discard: folded", s.field("Title") === null && s.buttons("Edit") === 0, s.buttons("Edit"));
}

// owner, 2026-11-02: "Move the Open Ticket button from the Inbox page to the Tickets page"
{
  const s = await tickets(many(1));
  await s.press("Open Ticket");
  ck("the tab's own Open Ticket opens an empty form", s.says("Open Ticket") && s.field("Title") === "", s.field("Title"));
  await s.type("Title", typed);
  await s.press("Open Ticket", 0);
  ck("  ...pressed again, the form being filled in stays", s.field("Title") === typed && !s.says(QUESTION), s.field("Title"));
  await s.press("Edit", 0);
  ck("  ...a ticket's Edit asks before it goes", s.says(QUESTION) && s.field("Title") === typed, s.field("Title"));
  const at = await tickets(many(1), { tab: "tickets", asked: 1, target: { kind: "raise", device: "switch.example_pool_pump" } });
  ck("a device window's Open Ticket opens it pointed at that device", at.says("Open Ticket") && at.holds("Pool pump"));
  const edit = await tickets(many(12), { tab: "tickets", asked: 2, target: { kind: "edit", record: "t-11" } });
  ck("an issue's Edit Ticket opens that ticket's form on its page", edit.says("11–12 of 12") && edit.field("Title") === "Problem 11", edit.field("Title"));
}

console.log("  Tickets: the list changes by itself");
{
  const s = await tickets(many(12));
  await s.press("Next Page");
  const opened = (i, over) => ticket(0, { id: `e-${i}`, title: `Elsewhere ${i}`, deviceLabel: `Elsewhere ${i}`, openedAt: ago(0), ...over });
  const add = (...more) => s.elsewhere((r) => ({ ...r, tickets: [...r.tickets, ...more] }));
  await add(opened(0));
  ck("nobody typing: a ticket opened elsewhere leaves the reader on their page", s.says("11–13 of 13"));
  await s.press("Edit", 2);
  await s.type("Title", typed);
  await add(...many(8, 1, opened));
  ck("tickets opened elsewhere push it to another page: the form goes along, its text kept", s.says("21–21 of 21") && s.field("Title") === typed && !s.says(QUESTION), s.field("Title"));
  await add(opened(9, { deviceLabel: "Thing 12", openedAt: ago(20) }));
  ck("a second ticket of the same device: the text kept", s.says("Elsewhere 9") && s.field("Title") === typed, s.field("Title"));
  await s.elsewhere((r) => ({ ...r, tickets: r.tickets.map((t) => (t.id === "t-12" ? { ...closedTicket(12), id: "t-12" } : t)) }));
  ck("the ticket itself closed elsewhere: the form and its text kept", s.says("Closed (1)") && s.field("Title") === typed && !s.says(QUESTION), s.field("Title"));
  await s.elsewhere((r) => ({ ...r, tickets: r.tickets.filter((t) => t.id !== "t-12") }));
  ck("erased elsewhere: its form closes, nothing asked", s.field("Title") === null && !s.says(QUESTION), s.field("Title"));
}

console.log("  Spend");
{
  const { default: SpendTab } = await import("@/components/fm/SpendTab");
  const now = new Date().toISOString();      // one moment for all, so they stay in this order
  const cost = (i) => ({ id: `k-${i}`, at: now, amountIdr: 1000 * i, label: `Bill ${two(i)}`, category: "minor", photoIds: [] });
  const s = await openScreen((fm) => h(SpendTab, { deviceOptions: [], inputs: { fm, terms: {}, retention: null, readiness: [], villaName: "", openWork: {} } }),
    { record: (own) => ({ ...own, costs: many(12, 1, cost) }) });
  const about = "Description";
  await s.press("Bill 01");
  await s.press("Bill 02");
  ck("nothing typed: another entry opens at once", !s.says(QUESTION) && s.field(about) === "Bill 02", s.field(about));
  await s.type(about, typed);
  await s.press("Bill 01");
  ck("something typed: another entry asks first", s.says(QUESTION) && s.field(about) === typed, s.field(about));
  await s.press("Discard");
  ck("  ...Discard: that entry's own words", s.field(about) === "Bill 01", s.field(about));
  await s.type(about, typed);
  await s.press("Next Page");
  ck("the next page asks first", s.says(QUESTION) && s.field(about) === typed, s.field(about));
  await s.press("Keep");
  await s.elsewhere((r) => ({ ...r, costs: [...r.costs, { ...cost(13), at: new Date(Date.now() + 1000).toISOString(), label: "Elsewhere" }] }));
  ck("an entry added elsewhere: the form and its text kept", s.says("of 13") && s.field(about) === typed && !s.says(QUESTION), s.field(about));
}

console.log("  Schedule");
{
  const { default: TodayTab } = await import("@/components/fm/TodayTab");
  const s = await openScreen(() => h(TodayTab, { onOpenFaults: nothing, onOpenTab: nothing }));
  await s.press("Edit Pool water test");
  await s.press("Edit Clean AC filters");
  ck("nothing typed: another task's Edit opens at once", !s.says(QUESTION) && s.field("Task") === "Clean AC filters", s.field("Task"));
  await s.type("Task", typed);
  await s.press("Edit Pool water test");
  ck("something typed: another task's Edit asks first", s.says(QUESTION) && s.field("Task") === typed, s.field("Task"));
  await s.press("Discard");
  ck("  ...Discard: that task's own words", s.field("Task") === "Pool water test", s.field("Task"));
  await s.press("Cancel");
  await s.press("Log", 0);
  await s.type("Note", typed);
  await s.press("Edit Clean AC filters");
  ck("a task's Log typed in: its Edit asks first", s.says(QUESTION) && s.field("Note") === typed, s.field("Note"));
  await s.press("Discard");
  await s.press("Cancel");
  await s.press("Maintenance Schedule");
  await s.press("Add Task");
  await s.type("Task", typed);
  await s.press("Maintenance Schedule");
  ck("folding the section over a new task typed in asks first", s.says(QUESTION) && s.field("Task") === typed, s.field("Task"));
}

console.log("  The Cockpit's own ways to another place, pressed inside a tab");
{
  const { default: CockpitModal } = await import("@/components/cockpit/CockpitModal");
  const went = [];
  const doors = { facility: true, updates: false };
  const cockpit = (tab, record, landing = null) => openScreen(() => h(CockpitModal, { tab, landing, doors, inboxFilter: null, onClose: nothing, onLanded: nothing,
    onInboxFilter: nothing, onReportProblem: nothing, onOpenEntity: (id) => went.push(id), onTab: (to) => went.push(to), onLand: (to) => went.push(to.tab) }), { record });
  const s = await cockpit("tickets", (own) => ({ ...own, tickets: [ticket(1), ticket(2, { entityId: "lock.gate", deviceLabel: "Gate" })] }));
  await s.press("Gate");
  ck("nothing typed: a device's name opens its window at once", went.join() === "lock.gate" && !s.says(QUESTION), went);
  await s.press("Edit", 0);
  await s.type("Title", typed);
  await s.press("Gate");
  ck("something typed: a device's name on another card asks first", went.length === 1 && s.says(QUESTION) && s.field("Title") === typed, went);
  await s.press("Discard");
  ck("  ...Discard: its window", went.join() === "lock.gate,lock.gate", went);

  went.length = 0;
  const day = await cockpit("schedule", (own) => ({ ...own, tickets: [ticket(1)] }));
  await day.press("Edit Pool water test");
  await day.type("Task", typed);
  await day.press("1Ticket in Progress");
  ck("Schedule's figures ask before they go to another tab", went.length === 0 && day.says(QUESTION) && day.field("Task") === typed, went);
  await day.press("Discard");
  ck("  ...Discard: that tab", went.length === 1, went);

  const asked = await cockpit("tickets", (own) => own, { tab: "tickets", asked: 1, target: { kind: "raise", device: "lock.gate" } });
  ck("a device window's Open Ticket opens the Tickets tab on its form", asked.field("Title") !== null, asked.field("Title"));
}
{
  const s = await tickets(many(12));
  await s.press("Next Page");
  await s.press("Open Ticket", 0);
  await s.press("Cancel");
  ck("Open Ticket cancelled: the list stays on its page", s.says("11–12 of 12"));
}

// ⚠️ A FORM UNDER A CARD IS KEPT AS AN EDIT IS (architecture review, 2027-01-02): a ticket's Close and a fault's Open Ticket
// went with what was typed in them when another device moved their card
const WORK = "Work Performed", PLAN = "Findings / Planned Actions";
const closeElsewhere = (r, id, when = 0) => ({ ...r, tickets: r.tickets.map((t) => (t.id === id ? { ...t, status: "resolved", resolvedAt: ago(when),
  updates: [...t.updates, { at: ago(when), status: "resolved", by: "Facility Manager", role: "ops", photoIds: [] }] } : t)),
  completions: [...r.completions, { id: `c-${id}`, scheduleId: "", ticketId: id, at: ago(0), by: "Facility Manager", role: "ops", photoIds: [] }] });
const edited = (r, id, over) => ({ ...r, tickets: r.tickets.map((t) => (t.id === id ? { ...t, ...over } : t)) });
const erased = (r, id) => ({ ...r, tickets: r.tickets.filter((t) => t.id !== id) });

console.log("  A ticket's Close form, its ticket changed on another device");
{
  let fm;
  const closing = async (list = [{ ...ticket(200), id: "t-1" }, ticket(2), ticket(3)]) => {
    const s = await openScreen((now) => { fm = now; return h(TicketsTab, { onOpenEntity: nothing, deviceOptions: [], landing: null, onLanded: nothing }); },
      { record: (own) => ({ ...own, tickets: list, completions: [], costs: [] }) });
    await s.press("Close", s.buttons("Close") - 1);      // the oldest, t-1: the last card in progress
    return s;
  };
  const s = await closing();
  await s.type(WORK, typed);
  await s.elsewhere((r) => edited(r, "t-1", { entityId: "switch.example_pool_pump", deviceLabel: "Pool pump" }));
  ck("its device set elsewhere: the form and its text stay", s.field(WORK) === typed && !s.says(QUESTION), s.field(WORK));
  await s.elsewhere((r) => closeElsewhere(r, "t-1", 100));
  ck("closed elsewhere: the form goes with its card to Closed, its text kept", s.says("Closed (1)") && s.field(WORK) === typed && !s.says(QUESTION), s.field(WORK));
  const steps = () => fm.data.tickets.find((t) => t.id === "t-1").updates.filter((u) => u.status === "resolved").length;
  await s.press("Close", s.buttons("Close") - 1);
  ck("  ...Close pressed there: no second close, what was typed kept as work done, and the screen says it was closed elsewhere",
     steps() === 1 && fm.data.completions.some((c) => c.note === typed) && /another device/.test(fm.saveError ?? "") && s.field(WORK) === null,
     { steps: steps(), completions: fm.data.completions, said: fm.saveError });

  const quiet = await closing();
  await quiet.elsewhere((r) => closeElsewhere(r, "t-1"));
  await quiet.press("Close Without Details");
  ck("closed elsewhere, then Close Without Details: one close, the work counted once, said", steps() === 1 && fm.data.completions.length === 1
     && /another device/.test(fm.saveError ?? ""), { steps: steps(), completions: fm.data.completions.length, said: fm.saveError });

  const gone = await closing();
  await gone.type(WORK, typed);
  await gone.elsewhere((r) => erased(r, "t-1"));
  ck("erased elsewhere: its form closes, nothing asked", gone.field(WORK) === null && !gone.says(QUESTION), gone.field(WORK));

  const same = (i) => ticket(i, { entityId: "switch.example_pool_pump", deviceLabel: "Pool pump" });
  const pair = await closing([same(1), same(2)]);      // one card, one Close
  await pair.type(WORK, typed);
  await pair.elsewhere((r) => closeElsewhere(r, "t-1"));
  ck("one of a device's two tickets closed elsewhere: the form stays with the other, once", pair.field(WORK) === typed && pair.buttons("Close Without Details") === 1, pair.field(WORK));
  await pair.press("Close", 0);
  ck("  ...and its card's Close asks before the form goes, as the button that opened it", pair.says(QUESTION));
}

console.log("  What the form files, its records changed on another device");
{
  const { default: StageForm } = await import("@/components/fm/StageForm");
  let fm, closed;
  const form = (list, to) => { closed = 0; const opened = list.map((t) => ({ ...t }));
    return openScreen((now) => { fm = now; return h(StageForm, { tickets: opened, to, onClose: () => { closed += 1; } }); },
      { record: (own) => ({ ...own, tickets: list, completions: [], costs: [] }) }); };
  const s = await form([ticket(1)], "resolved");
  await s.type("Cost", "5000");
  await s.elsewhere((r) => edited(r, "t-1", { title: "Pump bearing worn", entityId: "switch.example_pool_pump", deviceLabel: "Pool pump" }));
  await s.press("Close");
  const cost = fm.data.costs[0];
  ck("renamed and set on a device meanwhile: the cost names the ticket and the device as they are now",
     cost?.entityId === "switch.example_pool_pump" && cost.deviceLabel === "Pool pump" && /Pump bearing worn/.test(cost.label), cost);

  const fault = (i) => ticket(i, { status: "open", updates: [] });
  const stage = (id) => fm.data.tickets.find((t) => t.id === id).status;
  const two = await form([fault(1), fault(2)], "in_progress");
  await two.type(PLAN, typed);
  await two.elsewhere((r) => closeElsewhere(r, "t-1"));
  await two.press("Open Ticket");
  ck("one of two faults closed meanwhile: Open Ticket takes the other on, the closed one stays closed", closed === 1 && stage("t-1") === "resolved" && stage("t-2") === "in_progress",
     { closed, one: stage("t-1"), two: stage("t-2") });
}

console.log("  A fault's Open Ticket form in the Inbox");
{
  const { default: MessagesTab } = await import("@/components/cockpit/MessagesTab");
  const fault = (i) => ticket(i, { status: "open", updates: [] });
  const opening = async () => {
    const s = await openScreen(() => h(MessagesTab, { onOpenEntity: nothing, onOpenTab: nothing, doors: { facility: true, reportFault: true }, onRaiseTicket: nothing,
      onEditTicket: nothing, onReportProblem: nothing, landing: null, onLanded: nothing, lastFilter: "issues" }), { record: (own) => ({ ...own, tickets: [fault(1), fault(2)] }) });
    for (let i = 0; i < s.buttons("Open Ticket") && s.field(PLAN) === null; i++) await s.press("Open Ticket", i);
    await s.type(PLAN, typed);
    return s;
  };
  const s = await opening();
  await s.elsewhere((r) => [1, 2].reduce((d, i) => closeElsewhere(d, `t-${i}`), r));
  ck("the fault closed elsewhere: the form and its text stay", s.field(PLAN) === typed && !s.says(QUESTION), s.field(PLAN));
  await s.press("Open Ticket", s.buttons("Open Ticket") - 1);
  ck("  ...Open Ticket pressed there does not reopen it: the form says why, its text kept", s.field(PLAN) === typed && s.says("modified on another device"), s.field(PLAN));
  const taken = await opening();
  await taken.elsewhere((r) => [1, 2].reduce((d, i) => edited(d, `t-${i}`, ticket(i)), r));
  ck("taken on as a ticket elsewhere, its card gone from the Inbox: the text stays", taken.field(PLAN) === typed && !taken.says(QUESTION), taken.field(PLAN));
}

console.log("  A ticket's Close form in its device's window");
{
  const { DeviceIssues } = await import("@/components/panels/DeviceWindowPieces");
  const { PanelActionsProvider, NO_PANEL_ACTIONS } = await import("@/components/panels/PanelActionsContext");
  const LEAK = "binary_sensor.example_bath_leak";
  const faults = { ids: [LEAK], open: nothing, editTicket: nothing, raiseTicket: nothing, showTicket: nothing, showCard: nothing, openSchedule: nothing };
  const s = await openScreen(() => h(PanelActionsProvider, { value: { ...NO_PANEL_ACTIONS, may: { edit: true, reportFault: true }, faults } }, h(DeviceIssues)),
    { record: (own) => ({ ...own, tickets: [ticket(1, { entityId: LEAK, title: "Water under the bath" })] }) });
  const line = s.says("Water under the bath");
  await s.press("OTicket in Progress · Water under the bath");   // its line, the Owner's letter its icon
  await s.press("Close", 0);
  await s.type(WORK, typed);
  await s.elsewhere((r) => closeElsewhere(r, "t-1"));
  ck("closed elsewhere: the form and its text stay", line && s.field(WORK) === typed && !s.says(QUESTION), s.field(WORK));
  await s.press("Cancel");
  ck("  ...cancelled: nothing of it left in the window", s.field(WORK) === null && !s.says("Water under the bath"));
}

// ⚠️ A NOTICE OVER THE WINDOW ASKS TOO (architecture review, 2027-01-02): its Open took the page elsewhere, and what was typed
// with it, nothing asked
console.log("  A notice over the Cockpit, and the update notice");
{
  const { useState, Fragment } = await import("react");
  const { default: CockpitModal } = await import("@/components/cockpit/CockpitModal");
  const { OneNotice } = await import("@/components/hud/AnnouncementNotice");
  const { screenReducer, START } = await import("@/pages/screen");
  const { closeWindowsForFreshView } = await import("@/hooks/useBackToClose");
  const { DEFAULT_CONFIG } = await import("@/config/AppConfig");
  const doors = { facility: true, updates: false, reportFault: true, cockpit: true };
  const card = { key: "k", title: "Gate", lines: [], lead: null, nextCheck: null, actions: [] };
  let left = 0;
  const page = async (home, start, tickets, filter = null) => {
    let screen;
    const Page = () => {
      const [s, set] = useState(() => ({ ...screenReducer(START, { type: "openWindow", window: "cockpit", tab: start }, doors), inboxFilter: filter }));
      screen = s;
      const go = (a) => set((was) => screenReducer(was, a, doors));
      return h(Fragment, null,
        h(OneNotice, { announcement: { key: "a", title: "Gate", text: "", at: ago(0), buttons: [], photos: [] }, step: false, card, go, home, onDismiss: () => { left += 1; } }),
        s.windows.cockpit && h(CockpitModal, { tab: s.cockpitTab, landing: s.landing, doors, inboxFilter: s.inboxFilter, onClose: () => go({ type: "closeWindow", window: "cockpit" }),
          onLanded: () => go({ type: "landed" }), onInboxFilter: (f) => go({ type: "inboxFilter", filter: f }), onReportProblem: nothing, onOpenEntity: nothing,
          onTab: (tab) => go({ type: "cockpitTab", tab }), onLand: (to) => go({ type: "land", home: to }) }));
    };
    left = 0;
    const s = await openScreen(() => h(Page), { record: (own) => ({ ...own, tickets }) });
    return { s, at: () => screen };
  };
  const { s, at } = await page({ tab: "messages", filter: "issues" }, "tickets", many(2));
  await s.press("Edit", 0);
  await s.type("Title", typed);
  await s.press("Open");
  ck("a notice's Open while a ticket is being edited asks first, the notice still there", s.says(QUESTION) && at().cockpitTab === "tickets" && left === 0, { tab: at().cockpitTab, left });
  await s.press("Keep");
  ck("  ...Keep: the form, its text and the notice stay", s.field("Title") === typed && left === 0 && s.buttons("Open") === 1, s.field("Title"));
  ck("  ...a new version's tap does not say the windows closed", closeWindowsForFreshView(DEFAULT_CONFIG) === false);
  await s.press("Open");
  await s.press("Discard");
  ck("  ...Discard: the card's tab, the notice gone, asked once", at().cockpitTab === "messages" && left === 1 && !s.says(QUESTION), { tab: at().cockpitTab, left });

  const inbox = await page({ tab: "messages", filter: "visits" }, "messages", [ticket(1, { status: "open", updates: [] })], "issues");
  for (let i = 0; i < inbox.s.buttons("Open Ticket") && inbox.s.field(PLAN) === null; i++) await inbox.s.press("Open Ticket", i);
  await inbox.s.type(PLAN, typed);
  await inbox.s.press("Open");
  ck("the notice's card under another Inbox filter: asked first", inbox.s.says(QUESTION) && inbox.s.field(PLAN) === typed && left === 0, inbox.s.field(PLAN));
  await inbox.s.press("Discard");
  ck("  ...Discard: that filter, the form gone", inbox.at().inboxFilter === "visits" && inbox.s.field(PLAN) === null && left === 1, inbox.at().inboxFilter);

  const same = await page({ tab: "tickets", target: { kind: "ticket", id: "t-2" } }, "tickets", many(2));
  await same.s.press("Edit", 0);
  await same.s.press("Open");
  ck("nothing typed: it opens at once", !same.s.says(QUESTION) && left === 1);
  await same.s.press("Edit", 0);
  await same.s.type("Title", typed);
  await same.s.press("Open");
  await same.s.press("Discard");
  ck("its card on the same tab, something typed, Discard: the form is gone", same.s.field("Title") === null && !same.s.says(QUESTION), same.s.field("Title"));
}

done("✅ what is typed in a Cockpit list is asked about before it goes, and kept when the list changes by itself");
