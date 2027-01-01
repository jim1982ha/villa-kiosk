// WHAT IS TYPED IN A COCKPIT LIST IS NEVER DROPPED UNASKED (owner, 2027-01-01). Edit on one ticket, type, Edit on another:
// the text was gone and nothing was asked; the same in Spend and Schedule, at the next page, at a fold; and a ticket
// opened elsewhere sent the list back to its first page, the form and its text with it. Now VESTA asks its one question,
// "Discard what you typed?", before any of these, asks nothing when nothing is typed, and a list that changes by itself
// keeps the form and its text where they are.
//
// The three tabs themselves, open in a window in the pretend villa, pressed and typed into (consistency/livescreen.mjs).
import { ck, done } from "../consistency/check.mjs";
import { openScreen } from "../consistency/livescreen.mjs";
import { createElement as h } from "react";

const QUESTION = "Discard what you typed?";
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
  await s.press("Next page");
  ck("the next page asks first", s.says(QUESTION) && s.says("1–10 of 12") && s.field("Title") === typed, s.field("Title"));
  await s.press("Discard");
  ck("  ...Discard: the next page, no form", s.says("11–12 of 12") && s.field("Title") === null && !s.says(QUESTION), s.field("Title"));
  await s.press("Edit", 0);
  await s.press("Previous page");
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
  ck("the tab's own Open Ticket opens an empty form", s.says("Open a ticket") && s.field("Title") === "", s.field("Title"));
  await s.type("Title", typed);
  await s.press("Open Ticket", 0);
  ck("  ...pressed again, the form being filled in stays", s.field("Title") === typed && !s.says(QUESTION), s.field("Title"));
  await s.press("Edit", 0);
  ck("  ...a ticket's Edit asks before it goes", s.says(QUESTION) && s.field("Title") === typed, s.field("Title"));
  const at = await tickets(many(1), { tab: "tickets", asked: 1, target: { kind: "raise", device: "switch.example_pool_pump" } });
  ck("a device window's Open Ticket opens it pointed at that device", at.says("Open a ticket") && at.holds("Pool pump"));
  const edit = await tickets(many(12), { tab: "tickets", asked: 2, target: { kind: "edit", record: "t-11" } });
  ck("an issue's Edit Ticket opens that ticket's form on its page", edit.says("11–12 of 12") && edit.field("Title") === "Problem 11", edit.field("Title"));
}

console.log("  Tickets: the list changes by itself");
{
  const s = await tickets(many(12));
  await s.press("Next page");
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
  const now = () => new Date().toISOString();
  const cost = (i) => ({ id: `k-${i}`, at: now(), amountIdr: 1000 * i, label: `Bill ${two(i)}`, category: "minor", photoIds: [] });
  const s = await openScreen((fm) => h(SpendTab, { deviceOptions: [], inputs: { fm, terms: {}, retention: null, readiness: [], villaName: "", openWork: {} } }),
    { record: (own) => ({ ...own, costs: many(12, 1, cost) }) });
  const about = "What the spend is about";
  await s.press("Bill 01");
  await s.press("Bill 02");
  ck("nothing typed: another entry opens at once", !s.says(QUESTION) && s.field(about) === "Bill 02", s.field(about));
  await s.type(about, typed);
  await s.press("Bill 01");
  ck("something typed: another entry asks first", s.says(QUESTION) && s.field(about) === typed, s.field(about));
  await s.press("Discard");
  ck("  ...Discard: that entry's own words", s.field(about) === "Bill 01", s.field(about));
  await s.type(about, typed);
  await s.press("Next page");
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
  await s.press("Maintenance schedule");
  await s.press("Add a task");
  await s.type("Task", typed);
  await s.press("Maintenance schedule");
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
  await day.press("1ticket in progress");
  ck("Schedule's figures ask before they go to another tab", went.length === 0 && day.says(QUESTION) && day.field("Task") === typed, went);
  await day.press("Discard");
  ck("  ...Discard: that tab", went.length === 1, went);

  const asked = await cockpit("tickets", (own) => own, { tab: "tickets", asked: 1, target: { kind: "raise", device: "lock.gate" } });
  ck("a device window's Open Ticket opens the Tickets tab on its form", asked.field("Title") !== null, asked.field("Title"));
}
{
  const s = await tickets(many(12));
  await s.press("Next page");
  await s.press("Open Ticket", 0);
  await s.press("Cancel");
  ck("Open Ticket cancelled: the list stays on its page", s.says("11–12 of 12"));
}

done("✅ what is typed in a Cockpit list is asked about before it goes, and kept when the list changes by itself");
