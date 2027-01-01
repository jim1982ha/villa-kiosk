// THE COCKPIT'S TABS AND FORMS AS THE OWNER CHOSE THEM (owner, 2026-12-06, the choices round), drawn over the pretend
// villa (tests/consistency/villa.mjs) and read as a person reads them: never their source.
//
// D2: the readiness check's tab is named "Readiness" (it was "Recap"); the Spend tab and its Monthly recap unchanged.
// E2: a ticket's Close still opens its form, whose first button, "Close without details", closes it at once as a Done.
import { ck, done } from "../consistency/check.mjs";
import { pretendDevice } from "../consistency/villa.mjs";
pretendDevice();
const { h, drawAs, text } = await import("../consistency/screen.mjs");
const { default: CockpitModal } = await import("@/components/cockpit/CockpitModal");
const { doorsFor } = await import("@/auth/doors");
const { default: StageForm } = await import("@/components/fm/StageForm");
const { applyFmCommand, DONE_STEP } = await import("@/fm/fmCommands");
const { faultTitle } = await import("@/fm/fmEngine");
const { pretendVilla } = await import("../consistency/villa.mjs");

const noop = () => {};
/** The Cockpit as `role` sees it, on `tab`. */
const cockpit = (role, tab) => drawAs(role, h(CockpitModal, { onClose: noop, onOpenEntity: noop, doors: doorsFor(role, true), tab,
  onTab: noop, onFaultFormOpened: noop, onRaiseTicket: noop, onEditTicket: noop, onTicketEditOpened: noop,
  onReportProblem: noop, onOpenFaults: noop }));
/** The window's tab strip, each tab's words. */
const tabs = (html) => [...(html.match(/role="tablist"[\s\S]*?<\/div>/)?.[0] ?? "").matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)]
  .map((m) => text(m[1]).replace(/\|/g, " ").replace("[icon]", "").trim());

console.log("\n  D2: the readiness check's tab is Readiness (owner, 2026-12-06):");
{
  const readiness = await cockpit("owner", "readiness");
  ck("the owner's Cockpit tabs: Inbox, Tickets, Schedule, Readiness, Spend; no Recap",
     tabs(readiness).map((t) => t.replace(/ \(\d+\)$/, "")).join(" · ") === "Inbox · Tickets · Schedule · Readiness · Spend", tabs(readiness));
  ck("  ...Readiness holds the readiness check", /\|\d+ of \d+ checks passing\|/.test(text(readiness)), text(readiness).slice(0, 300));
  const spend = text(await cockpit("owner", "spend"));
  ck("  ...the Spend tab keeps its Monthly Recap", spend.includes("|Monthly Recap|"), spend.slice(0, 300));
}

console.log("\n  E2: a ticket's Close form opens on Close Without Details (owner, 2026-12-06):");
{
  const { fm } = await pretendVilla({ role: "ops" });
  const ticket = fm.data.tickets.find((t) => t.status === "in_progress");
  const form = text(await drawAs("ops", h(StageForm, { tickets: [ticket], to: "resolved", onClose: noop })));
  // in place under its card (owner, 2026-12-23), which names the ticket: the form says "Close", then its first button
  ck("the ticket's Close form: its first button is Close Without Details, then \"Or enter the work performed, then Close:\" over today's fields",
     form.includes("Close|[icon] Close Without Details|Or enter the work performed, then Close:|Performed By") && !form.includes(faultTitle(ticket)),
     form.slice(0, 400));
  ck("  ...and its own Close at the bottom, as today", /\|Cancel\|\[icon\]Close\|$/.test(form), form.slice(-80));
  // what the button writes: the cards' own Done (DONE_STEP) through the store's one write, on the pretend villa's record
  const before = ticket.updates.length;
  const closed = applyFmCommand(fm.data, { type: "advanceTickets", ids: [ticket.id], to: "resolved", step: DONE_STEP },
    { now: new Date().toISOString(), id: (p) => `${p}1`, by: "ops" });
  const t = closed.tickets.find((x) => x.id === ticket.id);
  const added = t.updates.slice(before);
  ck("  ...pressed, the store closes the ticket with exactly one resolve step, nothing said and no cost",
     t.status === "resolved" && added.length === 1 && added[0].status === "resolved" && !added[0].note && !added[0].who
     && closed.costs.length === fm.data.costs.length, added);
  ck("  ...a ticket being reopened or taken on gets no such button", !text(await drawAs("ops",
    h(StageForm, { tickets: [ticket], to: "in_progress", onClose: noop }))).includes("Without Details"));
}

done("✅ the Cockpit as chosen: Readiness, Close Without Details");
