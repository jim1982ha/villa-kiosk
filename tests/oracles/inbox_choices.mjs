// THE INBOX AS THE OWNER CHOSE IT (owner, 2026-12-06, the choices round), drawn over the pretend villa
// (tests/consistency/villa.mjs) and read as a person reads it: never its source.
//
// A2: the Issues / Notifications / Reports buttons stay; Notifications and Reports carry the app's count badge of what
// came unread, until that filter is looked at.
// B1: a fourth button, Visits: the villa's rings and visits alone, open and closed, newest first, each with Watch live
// opening the camera that took its main photo, for a profile that may watch it.
import { ck, done } from "../consistency/check.mjs";
import { pretendDevice } from "../consistency/villa.mjs";
pretendDevice();
const { h, drawAs, text, React } = await import("../consistency/screen.mjs");
const { pretendVilla, withinVilla } = await import("../consistency/villa.mjs");
const { renderToStaticMarkup } = await import("react-dom/server");
const { parseAnnouncement } = await import("@/messages/announcements");
const { default: MessagesTab } = await import("@/components/cockpit/MessagesTab");
const { doorsFor } = await import("@/auth/doors");

const inbox = (role, start, onOpenEntity = () => {}) => h(MessagesTab, { onOpenEntity, doors: doorsFor(role, true),
  onRaiseTicket() {}, onEditTicket() {}, onReportProblem() {}, landing: start ? { tab: "messages", filter: start, asked: 1 } : null, onLanded() {} });
/** The Inbox's filter buttons, each its words and its count badge ("Notifications 2"), as a reader sees them. */
const filters = (html) => {
  const line = html.slice(html.indexOf('aria-label="Display"'), html.indexOf("</div>", html.indexOf('aria-label="Display"')));
  return [...line.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => text(m[1]).replace(/\|/g, " ").trim());
};

console.log("\n  A2: the filters carry what came unread (owner, 2026-12-06):");
{
  // the pretend villa's unread on this new device: VESTA's approval, a notification, and the gate's ring, a visit (owner,
  // 2026-12-14: a ring is listed under Visits alone, which counts what waits in its words, as Issues does); no report
  const onIssues = filters(await drawAs("owner", inbox("owner", "issues")));
  ck("opened on Issues: Notifications carries its 1 unread in the count badge, Reports none, Issues its open count, Visits the ring waiting",
     /^Issues \(\d+\)$/.test(onIssues[0]) && onIssues[1] === "Notifications 1" && onIssues[2] === "Reports" && onIssues[3] === "Visits (1)",
     onIssues);
  const onNotes = filters(await drawAs("owner", inbox("owner", "notifications")));
  ck("  ...opened on Notifications (being looked at): no badge on it", onNotes[1] === "Notifications", onNotes);
  // the owner's review page (2026-12-14): "tap Inbox → the Inbox, on the filter you last chose" (screen.inboxFilter)
  const back = await drawAs("owner", h(MessagesTab, { onOpenEntity() {}, doors: doorsFor("owner", true), onRaiseTicket() {},
    onEditTicket() {}, onReportProblem() {}, landing: null, onLanded() {}, lastFilter: "reports" }));
  const plain = await drawAs("owner", h(MessagesTab, { onOpenEntity() {}, doors: doorsFor("owner", true), onRaiseTicket() {},
    onEditTicket() {}, onReportProblem() {}, landing: null, onLanded() {} }));
  ck("  ...back from another tab after choosing Reports: the Inbox on Reports, as if opened there; none chosen, its own choice",
     back === await drawAs("owner", inbox("owner", "reports")) && back !== plain);
}

console.log("\n  B1: Visits, the villa's rings and visits alone, each with Watch live (owner, 2026-12-06):");
{
  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  const photo = (c, label, at) => ({ id: `${c.repeat(32)}.jpg`, label, at });
  /** The pretend villa (its visit at the gate: key `visit:…`, two photos, Unlock), and the villa's other kinds of
   *  announcement beside it: a doorbell ring answered (the run's own key, no button left, `asked`), an alert keyed
   *  with a camera's snapshot (no button ever: not a ring), a presence alert with a photo and no key. The Gate camera
   *  is named otherwise in the app ("Street gate") than in the villa (its friendly name "Gate camera"). */
  const world = async (role) => {
    const w = await pretendVilla({ role });
    const msg = (title, line) => `<b>${title}</b>\nTo: Owner &amp; FM\n<blockquote>${line}</blockquote>`;
    const more = [
      { seq: 2, at: ago(2 * 3600_000), key: "01JRINGCONTEXT", asked: true, buttons: [],
        message: msg("🔔 Visitor at Parking Doorbell", "Someone is at the door."), photos: [photo("e", "Parking camera", ago(2 * 3600_000))] },
      { seq: 3, at: ago(3600_000), key: "pump-snapshot", message: msg("Pool pump room", "Water on the floor."),
        photos: [photo("f", "Entrance camera", ago(3600_000))] },
      { seq: 4, at: ago(30 * 60_000), message: msg("Person seen at the parking", "While the villa is empty."),
        photos: [photo("9", "Parking camera", ago(30 * 60_000))] },
    ].map(parseAnnouncement);
    w.messages.villa = { ...w.messages.villa, items: [...w.messages.villa.items, ...more], last: 4 };
    w.config.config = { ...w.config.config, entityMap: { ...w.config.config.entityMap,
      "camera.example_gate": { ...w.config.config.entityMap["camera.example_gate"], label: "Street gate" } } };
    return w;
  };
  const drawIn = async (role, start) => {
    const w = await world(role);
    return renderToStaticMarkup(await withinVilla(w, inbox(role, start)));
  };
  /** Each Inbox card: its title words, and the camera its Watch … live names (the camera it opens), "" without one. */
  const cards = (html) => html.split('<div class="messages-card">').slice(1).map((c) => {
    const live = /<button[^>]*>(?:(?!<\/button>)[\s\S])*Live View: ([^<]*)<\/button>/.exec(c);
    return { card: text(c), camera: live ? live[1] : "" };
  });

  const owner = await drawIn("owner", "visits");
  const listed = cards(owner);
  ck("Visits lists exactly the gate's visit and the doorbell's ring, newest first; never the snapshot alert or the presence alert",
     listed.length === 2 && listed[0].card.includes("Visitor at the gate") && listed[1].card.includes("Visitor at Parking Doorbell")
     && !owner.includes("Pool pump room") && !owner.includes("Person seen at the parking"), listed.map((c) => c.card.slice(0, 80)));
  ck("  ...Watch live on each opens the camera that took its main photo: the gate's visit the Gate camera (\"Street gate\" in the app), the ring the Parking camera",
     listed[0]?.camera === "Street gate" && listed[1]?.camera === "Parking camera", listed.map((c) => c.camera));
  ck("  ...Visits is the fourth filter button, counting the gate's ring that waits", filters(owner).at(-1) === "Visits (1)", filters(owner));
  // ⚠️ ONE CARD, ONE FILTER (owner, 2026-12-14: "#318-P1" under Notifications and under Visits)
  const elsewhere = await Promise.all(["issues", "notifications", "reports"].map(async (f) => cards(await drawIn("owner", f))));
  ck("  ...and never under Issues, Notifications or Reports: no card listed under two filters",
     elsewhere.flat().every((c) => !c.card.includes("Visitor at the gate") && !c.card.includes("Visitor at Parking Doorbell")),
     elsewhere.map((l) => l.map((c) => c.card.slice(0, 40))));
  const guest = cards(await drawIn("guest", "visits"));
  ck("a guest, who may not watch cameras: the same visits, no Watch live",
     guest.length === 2 && guest.every((c) => c.camera === ""), guest.map((c) => [c.card.slice(0, 40), c.camera]));
}

done("✅ the Inbox as chosen: unread on its filters, Visits with Watch live");
