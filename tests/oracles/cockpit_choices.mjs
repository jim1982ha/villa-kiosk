// THE COCKPIT'S TABS AND FORMS AS THE OWNER CHOSE THEM (owner, 2026-12-06, the choices round), drawn over the pretend
// villa (tests/consistency/villa.mjs) and read as a person reads them: never their source.
//
// D2: the readiness check's tab is named "Readiness" (it was "Recap"); the Spend tab and its Monthly recap unchanged.
import { ck, done } from "../consistency/check.mjs";
import { pretendDevice } from "../consistency/villa.mjs";
pretendDevice();
const { h, drawAs, text } = await import("../consistency/screen.mjs");
const { default: CockpitModal } = await import("@/components/cockpit/CockpitModal");
const { doorsFor } = await import("@/auth/doors");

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
  ck("  ...the Spend tab keeps its Monthly recap", spend.includes("|Monthly recap|"), spend.slice(0, 300));
}

done("✅ the Cockpit as chosen: Readiness");
