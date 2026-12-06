// THE INBOX AS THE OWNER CHOSE IT (owner, 2026-12-06, the choices round), drawn over the pretend villa
// (tests/consistency/villa.mjs) and read as a person reads it: never its source.
//
// A2: the Issues / Notifications / Reports buttons stay; Notifications and Reports carry the app's count badge of what
// came unread, until that filter is looked at.
import { ck, done } from "../consistency/check.mjs";
import { pretendDevice } from "../consistency/villa.mjs";
pretendDevice();
const { h, drawAs, text } = await import("../consistency/screen.mjs");
const { default: MessagesTab } = await import("@/components/cockpit/MessagesTab");
const { doorsFor } = await import("@/auth/doors");

const inbox = (role, start, onOpenEntity = () => {}) => h(MessagesTab, { onOpenEntity, doors: doorsFor(role, true),
  onRaiseTicket() {}, onEditTicket() {}, onReportProblem() {}, start });
/** The Inbox's filter buttons, each its words and its count badge ("Notifications 2"), as a reader sees them. */
const filters = (html) => {
  const line = html.slice(html.indexOf('aria-label="Show"'), html.indexOf("</div>", html.indexOf('aria-label="Show"')));
  return [...line.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => text(m[1]).replace(/\|/g, " ").trim());
};

console.log("\n  A2: the filters carry what came unread (owner, 2026-12-06):");
{
  // the pretend villa's notifications, unread on this new device: the gate's ring and VESTA's approval; no report
  const onIssues = filters(await drawAs("owner", inbox("owner", "issues")));
  ck("opened on Issues: Notifications carries its 2 unread in the count badge, Reports none, Issues its open count",
     onIssues.length === 3 && /^Issues \(\d+\)$/.test(onIssues[0]) && onIssues[1] === "Notifications 2" && onIssues[2] === "Reports",
     onIssues);
  const onNotes = filters(await drawAs("owner", inbox("owner", "notifications")));
  ck("  ...opened on Notifications (being looked at): no badge on it", onNotes[1] === "Notifications", onNotes);
}

done("✅ the Inbox as chosen: unread on its filters");
