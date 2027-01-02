// The Cockpit's Messages tab (ticket 17 of "One inbox", owner 2026-10-28): one pure model turns the open issues, the
// watched faults and the villa's announcements into what the tab lists, its filters' counts and the item open on the
// right. Every Messages screen reads it. Driven by value; placeholder titles.
import { ck, done, hasClass } from "../consistency/check.mjs";
import { h, draw, inside, text } from "../consistency/screen.mjs";
import { readFileSync } from "node:fs";
const { messagesView, mergeAnnouncements, FILTERS, messagePlaces, readAtOpening, openingFilter, followingFilter, shownTogether,
  afterRead, cardsOfIssue, supersedes, unreadBadges, caseHome } = await import("@/messages/messagesModel");
// the unread mark, as the page's provider reads it (messagePlaces), `issues` the open issues
const unreadOf = (kept, read, issues = []) => messagePlaces({ open: issues, watched: [], announcements: kept, read }).unread;
const { parseVestaMessage, inLanguage } = await import("@/messages/announcements");
const { noticeStep, NO_NOTICE } = await import("@/messages/noticeModel");

const card = (key, extra = {}) => ({ key, title: `Device ${key}`, lead: null, nextCheck: null, actions: [], lines: [], ...extra });
const ann = (seq, extra = {}) => ({ seq, at: `2026-10-28T1${seq % 10}:00:00+08:00`, title: `T${seq}`, to: "", text: "",
  status: "", photos: [], key: null, buttons: [], ...extra });
const J = JSON.stringify;

console.log("  the filters, on one line:");
ck("Issues · Notifications · Reports · Visits, in that order, no All (owner, 2026-10-30; 2026-11-01: \"Notifications if it fits\": it does, so no short word is kept; 2026-10-28: \"Issues\" holds open, watched and closed; ticket 20: Reports; 2026-12-06: Visits)",
   J(FILTERS.map((f) => f.label)) === J(["Issues", "Notifications", "Reports", "Visits"]) && FILTERS.every((f) => !("short" in f)));
const base = { open: [card("a"), card("b")], watched: [card("w", { look: "watched" })], announcements: [ann(1), ann(2), ann(3)] };
const issues = messagesView({ ...base, filter: "issues", selected: null });
ck("  ...Issues counts the open issues only (the watched never counted); the others no count",
   J(issues.filters.map((f) => [f.id, f.count])) === J([["issues", 2], ["notifications", null], ["reports", null], ["visits", null]]), issues.filters);

console.log("\n  what each filter lists:");
ck("Issues: the open issues in their order, the watched folded after them, no notification",
   J(issues.issues.map((i) => i.key)) === J(["a", "b"]) && J(issues.watched.map((i) => i.key)) === J(["w"])
   && issues.notifications.length === 0, issues);
const notes = messagesView({ ...base, filter: "notifications", selected: null });
ck("  ...Notifications: the notifications alone, newest first", notes.issues.length === 0 && notes.watched.length === 0
   && J(notes.notifications.map((i) => i.key)) === J(["n3", "n2", "n1"]), notes);

console.log("\n  the card open:");
ck("the one asked for, wherever it is listed (an issue, a watched fault, a notification)",
   messagesView({ ...base, filter: "issues", selected: "b" }).selected?.key === "b"
   && messagesView({ ...base, filter: "issues", selected: "w" }).selected?.key === "w"
   && messagesView({ ...base, filter: "notifications", selected: "n2" }).selected?.key === "n2");
// owner, 2026-11-01: "directly display the cards (in their collapsed version)"
ck("  ...none asked: every card folded",
   issues.selected === null && notes.selected === null
   && messagesView({ open: [], watched: [], announcements: [], filter: "issues", selected: null }).selected === null);
ck("  ...one the filter does not list is not kept: every card folded",
   messagesView({ ...base, filter: "notifications", selected: "a" }).selected === null);
ck("  ...one gone (an issue that cleared) leaves no other open in its place",
   messagesView({ ...base, filter: "issues", selected: "gone" }).selected === null);
ck("which parts each filter shows (the tab draws those, never its own rule)",
   J(issues.shows) === J({ issues: true, notifications: false, reports: false, visits: false })
   && J(notes.shows) === J({ issues: false, notifications: true, reports: false, visits: false }));

console.log("\n  the facility manager's reports (ticket 20 of \"One inbox\"):");
const digest = parseVestaMessage({ seq: 30, at: "2026-10-29T07:00:00+08:00", key: "note:d1", title: "Daily digest", to: "FM",
  body: "New since yesterday", report: "reports:fm-daily" });
// a tablet reads VESTA's records through the provider's one pick (announcements.inLanguage), English by default
const weeklyAsWritten = parseVestaMessage({ seq: 31, at: "2026-10-29T08:00:00+08:00", key: "note:w1", title: "Weekly report", to: "FM",
  body: "Deux choses", report: "reports:fm-weekly", page: "page-fr-0001", language: "fr",
  languages: { en: { body: "Two things", page: "page-en-0001" }, de: { body: "Zwei", page: "page-de-0001" } } });
const weekly = weeklyAsWritten && inLanguage(weeklyAsWritten, "en");
const french = inLanguage(parseVestaMessage({ seq: 32, at: "2026-10-29T08:01:00+08:00", key: "note:w2", title: "Rapport", to: "FM",
  body: "Trois choses", report: "reports:fm-weekly", page: "page-fr-0002", language: "fr",
  languages: { de: { body: "Drei", page: "page-de-0002" } } }), "en");
const card91 = parseVestaMessage({ seq: 33, at: "2026-10-29T09:00:00+08:00", key: "incident:91", title: "#91-P2 (new)",
  body: "Door open", status: ["⚠️ New alert"], stage: "new" });
ck("a report is read with its job and its page; a card is no report",
   digest?.report === "reports:fm-daily" && !digest.page && french?.page === "page-fr-0002" && !card91?.report, [digest, french]);
ck("  ...shown in the tablet's language (English) when VESTA wrote it, its page with it",
   weekly?.text === "Two things" && weekly.page === "page-en-0001", weekly);
ck("  ...else in the language it was written in, with that language's page",
   french?.text === "Trois choses" && french.page === "page-fr-0002", french);
const withReports = { ...base, announcements: [ann(1), digest, weekly, french, card91] };
const onReports = messagesView({ ...withReports, filter: "reports", selected: null });
ck("Reports lists the reports alone, newest first, folded",
   J(onReports.reports.map((i) => i.announcement.seq)) === J([32, 31, 30]) && onReports.notifications.length === 0
   && onReports.issues.length === 0 && onReports.selected === null,
   onReports);
const onNotes = messagesView({ ...withReports, filter: "notifications", selected: null });
ck("  ...a report is never also a notification (one place per thing)",
   J(onNotes.notifications.map((i) => i.announcement.seq)) === J([33, 1]) && onNotes.reports.length === 0, onNotes.notifications);
const asked = messagesView({ ...withReports, filter: "reports", selected: "v:note:d1" });
ck("  ...one asked for opens on Reports",
   asked.reports.length === 3 && asked.selected?.key === "v:note:d1", asked.reports);
ck("  ...Messages opens on Reports when only reports are unread, on Notifications when anything else is",
   openingFilter(2, {}, 2) === "reports" && openingFilter(3, {}, 2) === "notifications" && openingFilter(2, { warning: true }, 2) === "issues");

console.log("\n  a ring and its rewrite are one notification:");
const ring = ann(4, { key: "run-1", status: "⚠️ New alert" });
const rewrite = ann(6, { key: "run-1", status: "✅ Opened at 14:05:10" });
const merged = mergeAnnouncements([ann(1), ring, ann(5)], [rewrite]);
ck("the rewrite (same key, a new number) replaces the ring it rewrites, at its own place in time",
   J(merged.map((a) => a.seq)) === J([1, 5, 6]) && merged.find((a) => a.key === "run-1")?.status === "✅ Opened at 14:05:10", merged);
ck("  ...one without a key is its own line, and one already held is not listed twice",
   J(mergeAnnouncements([ann(1)], [ann(1), ann(2)]).map((a) => a.seq)) === J([1, 2]));
ck("  ...an older copy arriving late never replaces the newer",
   mergeAnnouncements([rewrite], [ring])[0].status === "✅ Opened at 14:05:10");

console.log("\n  unread, per tablet (ticket 18 of \"One inbox\"):");
const kept3 = [ann(1), ann(2), ann(3)];
const seen = readAtOpening([], kept3);
ck("an announcement not yet read on this tablet is unread; once the Cockpit opened it is read",
   unreadOf(kept3, []) === 3 && unreadOf(kept3, seen) === 0, seen);
const kept4 = [...kept3, ann(4)];
ck("  ...a new one makes one unread, the ones already shown stay read", unreadOf(kept4, seen) === 1);
const rung = ann(5, { key: "run-1" });
const rewritten = ann(7, { key: "run-1", at: "2026-10-28T19:00:00+08:00" });
ck("  ...a rewrite of one already read is news again (it came with a new number): unread",
   unreadOf([rewritten], readAtOpening([], [rung])) === 1);
const restarted = ann(1, { at: "2026-10-29T08:00:00+08:00" });
ck("  ...the add-on's store started again: its first new one, with an old number, is unread",
   unreadOf([restarted], readAtOpening([], [ann(1)])) === 1);
const pruned = readAtOpening(seen, [ann(3), ann(4)]);
ck("  ...the Cockpit opened before the messages came, or by a profile not given them all, forgets nothing read",
   unreadOf(kept3, readAtOpening(seen, [])) === 0 && unreadOf(kept3, readAtOpening(seen, [ann(3)])) === 0 && pruned.length === 4, pruned);
const ids = (n) => Array.from({ length: n }, (_, i) => `gone@${i}`);
ck("  ...up to 5000 remembered, none is dropped; one more drops the oldest",
   readAtOpening([...ids(4997)], kept3).length === 5000 && readAtOpening(ids(4997), kept3).includes("gone@0")
   && readAtOpening(ids(4998), kept3).length === 5000 && !readAtOpening(ids(4998), kept3).includes("gone@0"));
const long = Array.from({ length: 6000 }, (_, i) => `gone@${i}`);
const bounded = readAtOpening([...seen, ...long], kept3);
ck("  ...the list stays bounded: the oldest no longer held go first, what is held stays read",
   bounded.length === 5000 && unreadOf(kept3, bounded) === 0 && bounded.includes("gone@5999") && !bounded.includes("gone@0"), bounded.length);

ck("something unread: Messages opens on Notifications; nothing unread, on Issues (the default)",
   openingFilter(1) === "notifications" && openingFilter(0) === "issues");
// owner, 2026-12-14: a ring or a visit is Visits' alone, so an unread one opens the Inbox there (someone may be at the
// door), a device window's warning still first; its unread is no badge on Notifications
ck("an unread ring or visit opens the Inbox on Visits, a warning still on Issues; Notifications' badge counts only its own",
   openingFilter(3, {}, 1, 1) === "visits" && openingFilter(3, { warning: true }, 1, 1) === "issues"
   && JSON.stringify(unreadBadges({ unread: 3, unreadReports: 1, unreadVisits: 1 }, new Set())) === JSON.stringify({ notifications: 1, reports: 1 }));
ck("  ...opened for a device window's warning, never on Notifications, so nothing is read unseen: on Issues",
   openingFilter(1, { warning: true }) === "issues"
   && openingFilter(0, { warning: true }) === "issues");

console.log("\n  one line per item, drawn:");
const { InboxCard } = await import("@/components/cockpit/MessagesTab");
// an issue whole, a notification or a report folded until tapped (owner, 2026-11-01)
const listed = (item) => draw(h(InboxCard, { item, opened: item.kind === "issue", onToggle: item.kind === "issue" ? undefined : () => {}, canManage: false, onOpenEntity() {}, onEditTicket() {}, onRaiseTicket() {} }));
const issueLine = listed({ kind: "issue", key: "a", card: card("a", { room: "Kitchen",
  lines: [{ key: "l", text: "Too warm", icons: null, story: [], closing: null, actions: [] }] }) });
// owner, 2026-11-01: the room on its own line, then its first problem; 2026-11-05 ("Status on top"): its quiet line;
// 2026-11-05 (the second card): its device named in its strip
const room = '<div class="fm-record-meta"><span>Kitchen</span></div>';
const nameOf = (html) => inside(inside(html, "fm-record-strip"), "fm-record-name");
// 2026-12-07: "remove the line with the room name (for all cards)": nothing told, its room is said in its (?)
ck("an open issue: its device in its strip; no room line; then its first problem",
   /class="fm-record-card/.test(issueLine) && nameOf(issueLine) === '<span class="fm-record-name">Device a</span>' && !/role="button"/.test(issueLine)
   && !issueLine.includes(room) && !issueLine.includes("Kitchen")
   && issueLine.includes('<span class="cockpit-attention-sub-title">Too warm</span>'), issueLine);
{
  const { AttentionCard } = await import("@/components/cockpit/IssueCard");
  const opened = draw(h(AttentionCard, { card: card("a", { room: "Kitchen", lines: [{ key: "l", text: "Too warm", story: [], closing: null }] }),
    onOpenEntity() {} }));
  ck("  ...the opened card draws no room line either", !opened.includes("Kitchen"), opened);
}
{
  // owner, 2026-12-08: a weekly report's folded card read only "Energy this week:", the daily's "New since yesterday:"
  const { summaryLines, foldedLines, announcementWords } = await import("@/messages/messagesModel");
  const weekly = "Energy this week:\n- 287 kWh (+4%), 1,150,000 IDR.\n\nAlerts and problems:\n- 3 alert(s), 1 still open.\n- Details in the attached page.";
  ck("a report's summary: each section's label joined to its first item, every other item its own line, never a bare label",
     JSON.stringify(summaryLines(weekly)) === JSON.stringify(["Energy this week: 287 kWh (+4%), 1,150,000 IDR.",
       "Alerts and problems: 3 alert(s), 1 still open.", "Details in the attached page."]), summaryLines(weekly));
  const daily = ann(7, { title: "V, daily report on 07/12/2026.", report: "daily",
    text: "New since yesterday:\n- P3 a\n- P3 b\n\nStill open:\n- #5-P2 · c" });
  ck("  ...a folded card says its first three summary lines, none ending in \":\"",
     JSON.stringify(foldedLines(daily)) === JSON.stringify(["New since yesterday: P3 a", "P3 b", "Still open: #5-P2 · c"]), foldedLines(daily));
  ck("  ...and a notice's line is the first of them (announcementWords)", announcementWords(daily).line === "New since yesterday: P3 a");
}
const noteLine = listed({ kind: "notification", key: "n1", announcement: ann(1, { title: "🔔 Visitor",
  text: "Someone is at the door.\nGate A", at: "2026-10-28T10:00:00+08:00" }) });
ck("  ...a notification, folded: the same card: its title and when it came in its strip, its first lines (foldedLines)",
   /class="fm-record-card/.test(noteLine) && /^<span class="fm-record-name"><button[^>]*data-opens-card[^>]*>🔔 Visitor<\/button><\/span>$/.test(nameOf(noteLine)) && !noteLine.includes("fm-record-state") && !noteLine.includes("fm-record-meta") && noteLine.includes('<span class="fm-card-folded">Someone is at the door.</span><span class="fm-card-folded">Gate A</span>') && /fm-record-when">28\/10\/2026 \d\d:00</.test(inside(noteLine, "fm-record-strip")), noteLine);

{
  // owner, 2026-11-01: "show their number between () in the tab Ticket label"
  const { default: ModalTabs } = await import("@/components/common/ModalTabs");
  const { Wrench, Inbox } = await import("lucide-react");
  const strip = (n) => draw(h(ModalTabs, { tabs: [{ id: "messages", label: "Inbox", icon: Inbox }, { id: "tickets", label: "Tickets", icon: Wrench }],
    active: "messages", onSelect() {}, label: "x", counts: { tickets: n } }));
  ck("the Tickets tab says how many are in progress: \"Tickets (3)\"; none, its name alone",
     strip(3).includes("<span>Tickets (3)</span>") && strip(0).includes("<span>Tickets</span>") && strip(3).includes("<span>Inbox</span>"), strip(3));
  // the window's own strip, in the pretend villa (one ticket in progress); every reader's figure: open_counts.mjs
  const { default: CockpitModal } = await import("@/components/cockpit/CockpitModal");
  const { doorsFor } = await import("@/auth/doors");
  const noop = () => {};
  const shown = draw(h(CockpitModal, { onClose: noop, onOpenEntity: noop, doors: doorsFor("owner", true), tab: "messages", onTab: noop,
    landing: null, onLanded: noop, onLand: noop, inboxFilter: null, onInboxFilter: noop, onReportProblem: noop }));
  ck("  ...the Cockpit's own strip says it", shown.includes("<span>Tickets (1)</span>"), text(shown).slice(0, 300));
}

console.log("\n  the window and the tab read the model:");
const { parseTsx, elements, guardsOf, propText } = await import("../consistency/jsx.mjs");
const modal = parseTsx("components/cockpit/CockpitModal.tsx");
const strip = elements(modal, "ModalTabs")[0];
ck("a guest (one tab, Messages) gets no tab strip: the strip is drawn only with more than one tab",
   !!strip && guardsOf(strip).some((g) => /tabs\.length > 1/.test(g)), strip && guardsOf(strip));
const tab = readFileSync(new URL("../../src/components/cockpit/MessagesTab.tsx", import.meta.url), "utf8");
ck("  ...the tab lists, counts and opens what messagesView says, from the open issues and the page's announcements",
   /const \{ kept, villa, complete, unread, unreadReports, unreadVisits, issues \} = useAnnouncements\(\);/.test(tab) && /const \{ open, watched, closed, ticketAlerts(, inProgress)? \} = issues;/.test(tab)
   && /messagesView\(\{\s*open, watched, closed, announcements: kept, villa, ticketAlerts, filter, selected \}/.test(tab)
   && /view\.filters\.map\(/.test(tab) && /const item = view\.selected;/.test(tab)
   && /const \{ issues: showsIssues, notifications: showsNotes, reports: showsReports, visits: showsVisits \} = view\.shows;/.test(tab));

{
  // owner, 2026-11-01: "I expect to see them go in the closed section"
  const gone = card("closed:f", { look: "closed", closedAt: "2026-10-30T10:00:00+08:00", nextCheck: null, lines: [{ key: "l", text: "Pump", story: [], closing: "Done" }] });
  const told = card("closed:g", { look: "closed", closedAt: "2026-10-30T10:00:00+08:00", nextCheck: null, lines: [{ key: "m", text: "Lock", story: [], alertNumber: 90, closing: "Done" }] });
  const msg = ann(50, { feed: "vesta", key: "incident:90", at: "2026-10-31T10:00:00+08:00", status: "✅ Closed" });
  const v = messagesView({ ...base, announcements: [], closed: [gone, told], filter: "issues", selected: null });
  const w = messagesView({ ...base, announcements: [msg], closed: [gone, told], filter: "issues", selected: null });
  ck("a fault that left Watch is in Closed, a card of its own", v.closed.map((i) => i.key).join() === "closed:f,closed:g", v.closed);
  // ⚠️ BY ITS FAULT'S CARD, ITS MESSAGE INSIDE (owner, 2026-11-07: #133-P1 under Closed was VESTA's message drawn as a
  // notification, a bell and no device, state or room): the one card of every case, as on Open issues and Watch
  const g = w.closed.find((i) => i.key === "closed:g");
  ck("  ...one VESTA holds a message for is listed once, by its fault's card, VESTA's message joined inside it",
     w.closed.length === 2 && g?.kind === "issue" && g.card.lines[0].told?.key === "incident:90"
     && !w.closed.some((i) => i.kind !== "issue") && messagePlaces({ open: [], watched: [], closed: [gone, told], announcements: [msg] }).of(msg) === "issue",
     w.closed);
}

{
  // owner, 2026-11-01: "shall not have a collapsed version", "the header … shall always be visible"
  const propsOf = elements(parseTsx("components/cockpit/MessagesTab.tsx"), "InboxCard")[0];
  const css = readFileSync(new URL("../../src/styles/08-shared.css", import.meta.url), "utf8");
  // ...and under Visits (owner, 2026-12-06, option B1: each ring and visit whole, its Watch live in view)
  ck("under Issues and Visits every card is whole and not pressed; a notification or a report folds",
     /const whole = showsIssues \|\| showsVisits;/.test(readFileSync(new URL("../../src/components/cockpit/MessagesTab.tsx", import.meta.url), "utf8"))
     && propText(propsOf, "opened") === "whole || item?.key === i.key" && /^whole \? undefined : /.test(propText(propsOf, "onToggle")), propText(propsOf, "onToggle"));
  ck("  ...and the filters' line stays in view, over what scrolls", /\.messages-toolbar \{[^}]*position: sticky;[^}]*background: var\(--bg-modal\);/.test(css));
  // owner, 2026-11-06: a card's "Reopened … next check" read through above and beside the pills on a phone: a sticky bar
  // stops at the body's padding, so it stops at the body's very top and spans its gutters, in the window's solid colour
  const modals = readFileSync(new URL("../../src/styles/04-modals.css", import.meta.url), "utf8");
  const layout = readFileSync(new URL("../../src/styles/05-layout.css", import.meta.url), "utf8");
  const bar = css.match(/\n\.messages-toolbar \{([^}]*)\}/)?.[1] ?? "";
  ck("  ...nothing shows behind it: it stops at the body's very top and spans its whole width, in the window's solid colour",
     /top: calc\(-1 \* var\(--body-top, 0px\)\);/.test(bar) && /margin: -4px calc\(-1 \* var\(--body-right, 0px\)\) 0 calc\(-1 \* var\(--body-left, 0px\)\);/.test(bar)
     && /padding: 4px var\(--body-right, 0px\) 8px var\(--body-left, 0px\);/.test(bar) && /background: var\(--bg-modal\);/.test(bar)
     && /\n\.modal-body \{ --body-top: \d+px; --body-left: \d+px; --body-right: \d+px;\s*[^}]*padding: var\(--body-top\) var\(--body-right\) var\(--body-top\) var\(--body-left\);/.test(modals)
     && /\.modal-body \{\s*--body-left: calc\([^;]*inset-left[^;]*\); --body-right: calc\([^;]*inset-right[^;]*\);\s*\}/.test(layout)
     // the colour solid in each theme (light, dark, and the explicit dark): a hex, never a see-through mix
     && [...readFileSync(new URL("../../src/styles/01-base.css", import.meta.url), "utf8").matchAll(/--bg-modal: ([^;]+);/g)].every((m) => /^#[0-9A-Fa-f]{6}$/.test(m[1])), bar);
}

console.log("\n  opening the Cockpit clears the unread mark (owner, 2026-10-31):");
{
  // twelve notifications (a page holds ten: two on page 2), two reports, VESTA's card at a reminder step
  const notes12 = Array.from({ length: 12 }, (_, i) => ann(i + 1));
  const reports2 = [ann(20, { feed: "vesta", key: "note:r1", report: "weekly" }), ann(21, { feed: "vesta", key: "note:r2", report: "weekly" })];
  const step = parseVestaMessage({ seq: 22, at: "2026-10-31T09:00:00+08:00", key: "incident:95", title: "#95-P2 (existing)",
    body: "Door", status: ["⚙️ Reminder sent"], stage: "existing" });
  const keptNow = [...notes12, ...reports2, step];
  const before = unreadOf(keptNow, []), beforeReports = unreadOf(keptNow.filter((a) => !!a.report), []);
  const read = readAtOpening([], keptNow);
  ck("unread on page 2, under Reports and at a reminder step: the Cockpit opened, the mark is out",
     before === 15 && beforeReports === 2
     && unreadOf(keptNow, read) === 0 && unreadOf(keptNow.filter((a) => !!a.report), read) === 0, { before, read });
  ck("  ...the Inbox opens on Notifications all the same: its filter is picked from what was unread before the opening",
     openingFilter(before, {}, beforeReports) === "notifications"
     && followingFilter(openingFilter(before, {}, beforeReports), unreadOf(keptNow, read)) === "notifications");
  ck("  ...on Reports when only reports were unread; on Issues when nothing was",
     openingFilter(beforeReports, {}, beforeReports) === "reports" && openingFilter(0) === "issues");
  const later = [...keptNow, ann(30, { at: "2026-10-31T10:00:00+08:00" })];
  const nextStep = [...keptNow.filter((a) => a !== step), { ...step, seq: 23, status: "🚨 Escalated" }];
  ck("  ...something after the opening lights it again: a new one, or VESTA's card at a new step",
     unreadOf(later, read) === 1 && unreadOf(nextStep, read) === 1);
  ck("  ...and the open Inbox follows it to Notifications unless a filter was chosen",
     followingFilter("issues", 1) === "notifications" && followingFilter("issues", 0) === "issues");
  ck("  ...opening again with nothing new gives the same list, in the order it was read (so nothing draws again)",
     J(readAtOpening(read, keptNow)) === J(read) && J(readAtOpening(["gone@1", ...read], keptNow)) === J(["gone@1", ...read])
     && J(readAtOpening([...read].reverse(), keptNow)) === J([...read].reverse()));
  // the wiring, read through the compiler's tree (whatever its layout): the window's one opening, the page's one mark
  const ts = (await import("typescript")).default;
  const { parseTsx: tree } = await import("../consistency/jsx.mjs");
  const calls = (t, name) => { const out = []; const v = (n) => { if (ts.isCallExpression(n) && n.expression.getText() === name) out.push(n); ts.forEachChild(n, v); }; v(t); return out; };
  const cockpit = tree("components/cockpit/CockpitModal.tsx");
  const fromHook = calls(cockpit, "useAnnouncements").map((c) => c.parent).filter(ts.isVariableDeclaration)
    .map((d) => d.name.getText().replace(/\s+/g, " "));
  const onOpen = calls(cockpit, "useEffect").filter((c) => calls(c.arguments[0], "opened").length > 0);
  ck("  ...the Cockpit window marks it once, at its opening, whichever tab it opens on",
     fromHook.length === 1 && /^\{ opened\b/.test(fromHook[0]) && onOpen.length === 1 && onOpen[0].arguments[1]?.getText() === "[]"
     && calls(cockpit, "opened").length === 1, { fromHook, effects: onOpen.map((c) => c.getText()) });
  // (what the page does with it, over time: unread_memory.mjs)
}

console.log("\n  the unread mark, drawn where the model says (ticket 18):");
const hud = parseTsx("components/hud/HUD.tsx");
const mark = elements(hud, "span").find((e) => propText(e, "className") === '"unread-mark"');
ck("the light mark is drawn only while something is unread, the count read from the page's announcements",
   !!mark && guardsOf(mark).some((g) => /^unread > 0$/.test(g))
   // handed in by the page, which reads them (audit, 2026-12-23: the bar is not drawn again at every push)
   && /const \{[^}]*\bunread\b[^}]*\} = useAnnouncements\(\);/.test(parseTsx("pages/Dashboard.tsx").getText())
   && /unread=\{unread\}/.test(parseTsx("pages/Dashboard.tsx").getText()), mark && guardsOf(mark));
// the top bar's buttons, a <button> or the one Button (common/Button): its name is `label` there
const buttons = [...elements(hud, "button"), ...elements(hud, "Button")];
const buttonName = (b) => propText(b, "aria-label") ?? propText(b, "label") ?? "";
const holds = (pick) => buttons.filter(pick).some((b) => b.getText().includes("{unreadMark}"));
ck("  ...on the robot, apart from its count of open issues", holds((b) => propText(b, "onClick") === "onOpenCockpit"));
// ⚠️ ONE COCKPIT BUTTON ON BOTH BARS (owner, 2026-12-06): the phone draws the roomy screen's own button beside its gear,
// so the mark is on it there too; the gear and the menu's Cockpit row it used to sit on are gone from the phone's way in
const group = (cls) => elements(hud, "div").find((e) => propText(e, "className") === `"${cls}"`)?.getText() ?? "";
ck("  ...on a phone, on that same Cockpit button beside the gear",
   /const cockpitButton = \(\s*<Button[\s\S]*?\{unreadMark\}\s*<\/Button>\s*\);/.test(hud.getText())
   && group("hud-group hud-overflow").includes("{cockpitButton}") && group("hud-right-inline hud-group").includes("{cockpitButton}"));
ck("Messages opens where its opening says (the top bar: Issues), else where the model says, and marks nothing itself (the Cockpit's opening does: readAtOpening)",
   /const startFilter = landing\?\.filter \?\? lastFilter;/.test(tab) && /useState<MessagesFilter>\(\(\) => startFilter \?\? openingFilter\(unread, \{\}, unreadReports, unreadVisits\)\)/.test(tab) && !/shown\(/.test(tab)
   // ...and until a filter is chosen it follows what is unread (VESTA's feed read after the Cockpit opened)
   && /if \(!chosen\) setFilter\(\(f\) => followingFilter\(f, unread, \{\}, unreadReports, unreadVisits\)\);/.test(tab)
   && /onChange=\{pickFilter\}/.test(tab));

console.log("\n  a report, drawn (ticket 20):");
const { NoteDetail } = await import("@/components/cockpit/MessagesTab");
globalThis.window = globalThis.window ?? { location: { pathname: "/" } };   // the add-on's own address (no Ingress prefix)
const opened = draw(h(NoteDetail, { announcement: weekly, canOpenPage: true }));
// ⚠️ THE COCKPIT'S ONE CARD (owner, 2026-10-29: "notification cards shall use the same shared card component used across
// all Cockpit lists"): its frame, title and when as an issue's, its buttons under its words
{
  const ring = ann(9, { title: "🔔 Visitor", text: "Someone is at the door.", key: "R1",
    buttons: [{ label: "Unlock", command: "/unlock" }] });
  const card = draw(h(NoteDetail, { announcement: ring }));
  ck("an open notification is the shared card (RecordCard): its title in the card's strip, its words in its body, its "
     + "buttons in the card's own bar, its last part", /class="fm-record-card"/.test(card) && text(nameOf(card)) === "|🔔 Visitor|"
     && /fm-record-main[\s\S]*Someone is at the door\.[\s\S]*fm-record-actions[\s\S]*Unlock/.test(card)
     && /fm-record-actions[^<]*>[\s\S]*Unlock<\/button><\/span><\/div><\/div><\/div>$/.test(card), card);
  ck("  ...a report too", /class="fm-record-card"/.test(opened));
  // owner, 2026-11-05: its strip its title's first sentence, its first line the rest, then its words; none, its words
  // directly; the title kept whole (its delete question says it)
  const back = draw(h(NoteDetail, { announcement: ann(10, { title: "The Example House, devices offline on 4 Nov, 08:56. All back to normal.",
    text: "Two devices came back." }) }));
  const daily = draw(h(NoteDetail, { announcement: ann(11, { title: "The Example House, daily report on 05/11/2026.", text: "New since yesterday: none." }) }));
  ck("  ...its strip names it by its title's first sentence, its first line the rest, then its words; no rest, its words directly",
     text(nameOf(back)) === "|The Example House, devices offline on 4 Nov, 08:56|"
     && /<div class="fm-record-main"><div class="fm-record-state strip-neutral"><span class="fm-record-status">All back to normal\.<\/span><\/div><div class="messages-card-body">/.test(back)
     && text(nameOf(daily)) === "|The Example House, daily report on 05/11/2026|"
     && /<div class="fm-record-main"><div class="messages-card-body">/.test(daily) && !daily.includes("fm-record-state"), [back, daily]);

  // it owns its press (architecture review 2026-10-29 #4): no screen passes one, so a card wherever it shows (an issue's
  // VESTA card, a report) draws the buttons it carries
  ck("  ...its buttons drawn with no press handed in: the card presses them itself",
     /fm-record-actions[\s\S]*Unlock/.test(draw(h(NoteDetail, { announcement: ring }))));
}
// ⚠️ AN ALERT'S ISSUE IS ONE CARD (owner, 2026-10-29: "no need to split the card into 2 distinct components, since the
// same button shall consistently appear for any type"): the issue's head, VESTA's message in its line, every card's
// buttons. ⚠️ AND IT IS TOLD ONCE (architecture review round 13): the issue is joined to VESTA's messages in the model
// (issueAsTold), and the row, the opened card and the Watch card read the same lines.
{
  const { AttentionCard, CockpitAttentionRow } = await import("@/components/cockpit/IssueCard");
  const { issueAsTold, messageOfLine, toldTitle } = await import("@/messages/messagesModel");
  const { elements, guardsOf, parseTsx } = await import("../consistency/jsx.mjs");
  const alert = parseVestaMessage({ seq: 30, key: "incident:92", title: "#92-P2 (new)", to: "To: Facility manager",
    body: "The pool pump stopped.", status: ["⚠️ New alert"],
    buttons: [{ label: "Done", kind: "i", id: "92:done" }, { label: "Need help", kind: "i", id: "92:need_help" }] });
  const issue = card("p", { lines: [{ key: "l1", text: "Pump stopped", story: [{ at: "2026-10-29T10:00:00+08:00",
    note: "SHORT STORY" }], alertNumber: 92 }] });
  const told = (c, kept = [alert]) => issueAsTold(c, kept);
  const drawn = draw(h(AttentionCard, { card: told(issue), onOpenEntity() {} }));
  ck("an alert's issue is ONE card: the issue's strip, VESTA's message inside its line, in place of its short story",
     (drawn.match(/class="fm-record-card/g) ?? []).length === 1 && text(nameOf(drawn)) === "|Device p|"
     && drawn.includes("The pool pump stopped.") && !drawn.includes("SHORT STORY"), drawn);
  const watched = draw(h(AttentionCard, { card: told({ ...issue, look: "watched", lines: [{ ...issue.lines[0],
    text: "#92-P2 · LINE WORDS", closing: "CLOSING WORDS" }] }), onOpenEntity() {} }));
  // ⚠️ THE CHIP IS THE NAME (architecture review, 2026-11-05): VESTA's title's alert name in the strip, Telegram's step
  // word "(new)" said by the strip's state, never a line's words again
  ck("  ...each thing said once: the alert named by VESTA's title in its strip, its words and how it closed in VESTA's message "
     + "(owner, 2026-10-29 screenshot)", watched.includes('<span class="fm-record-number">#92-P2</span>') && !watched.includes("(new)")
     && (watched.match(/#92-P2/g) ?? []).length === 1 && !watched.includes("LINE WORDS")
     && !watched.includes("CLOSING WORDS"), watched);
  ck("  ...an open issue's \"closes at about …\" kept (VESTA's message does not say it)",
     draw(h(AttentionCard, { card: told({ ...issue, lines: [{ ...issue.lines[0], closing: "CLOSES SOON" }] }),
       onOpenEntity() {} })).includes("CLOSES SOON"));
  ck("  ...a line whose alert VESTA holds no card for keeps its story", messageOfLine(issue.lines[0], []) === null
     && draw(h(AttentionCard, { card: told(issue, []), onOpenEntity() {} })).includes("SHORT STORY"));
  // owner, 2026-10-30: the onsen pump's night-check line, drawn under #96's Status, "feels like it belongs to the
  // history section": another problem of the device comes first, as "Also: …", then the alert with its icon
  const both = { ...issue, lead: { sources: ["alert", "night"], severities: ["warn", "warn"] }, lines: [
    { ...issue.lines[0], own: { sources: ["alert"], severities: ["warn"] } },
    { key: "l2", text: "Pump ran shorter than expected", story: [], own: { sources: ["night"], severities: ["warn"] } }] };
  const two = draw(h(AttentionCard, { card: told(both), onOpenEntity() {} }));
  const at = (t) => two.indexOf(t);
  ck("  ...a device's other problem comes first, \"Also: …\", then the alert's message, never under its Status",
     at("Also: Pump ran shorter than expected") > -1 && at("Also: Pump ran shorter than expected") < at('fm-record-number">#92-P2<')
     && at('fm-record-number">#92-P2<') < at("The pool pump stopped.")
     && (two.match(/class="fm-record-part"/g) ?? []).length === 2, two);
  // owner, 2026-11-05 ("Status on top"): its strip says every source, its first line "2 problems"; each problem's header
  // line its own icon and its own state
  const strip = inside(two, "fm-record-strip"), heads = [...two.matchAll(/class="fm-record-part-head[\s\S]*?fm-record-when/g)].map((m) => m[0]);
  const iconsIn = (html) => (html.match(/cockpit-attention-icon/g) ?? []).length;
  ck("  ...its strip: each source once and its name; its first line how many problems; each problem's header: its own icon",
     iconsIn(strip) === 2 && text(nameOf(two)) === "|Device p|" && !strip.includes("problems")
     && text(inside(two, "fm-record-state")) === "|2 problems|" && heads.length === 2 && heads.every((x) => iconsIn(x) === 1), [strip, heads]);
  ck("  ...every icon inside the card: in its strip or a problem's header", (two.match(/class="fm-record-lead"/g) ?? []).length === 3, two);
  ck("  ...a card with only the alert says no \"Also\"", !draw(h(AttentionCard, { card: told(issue), onOpenEntity() {} })).includes("Also:"));
  // owner, 2026-10-30: "a unique configuration … Done / Need Help / Open Ticket consistently for all of them" — the alert's
  // card drew VESTA's own Done · Need help, a fault's Open Ticket · Close
  const ic = parseTsx("components/cockpit/IssueCard.tsx");
  ck("  ...its buttons the row of every issue card (LineActions, each problem's Done · Need help · Open Ticket), never VESTA's own",
     elements(ic, "LineActions").length === 1 && elements(ic, "RecordButtons").length === 0);
  const tab = parseTsx("components/cockpit/MessagesTab.tsx");
  ck("  ...the Inbox draws every issue, alert or not, watched or not, as THE issue card (a watched one has no buttons to draw)",
     elements(tab, "CockpitAttentionRow").length === 1 && elements(tab, "AttentionCard").length === 0
     && elements(tab, "NoteDetail").every((e) => !/cardsOfIssue|messageOfLine/.test(e.getText())));

  console.log("\n  the row, the opened card and the Watch card say an alert alike (architecture review round 13):");
  // the review's case: the lock missing from the villa's system, its alert taken on, another problem of the device
  const lock = card("lock", { lines: [
    { key: "fault:t1", text: "In Progress: #100-P1 · Outdoor entrance lock is missing",
      story: [{ at: "2026-11-01T08:00:00+08:00", note: "Ticket Opened in the Cockpit" }], alertNumber: 100, closing: null },
    { key: "night:x", text: "Battery low", story: [], closing: null }], status: [{ text: "Missing", tone: "tone-warn" }, { text: "In Progress", tone: "tone-warn" }] });
  // owner, 2027-01-02: "#100-P1, Existing"; the forms kept from before read the same
  ck("a title's state is never drawn beside its alert's name, in any form sent",
     ["#100-P1, New", "#100-P1, Existing", "#100-P1, Escalation", "#100-P1, Cleared", "#100-P1, Closed", "#100-P1 (existing)",
       "#100-P1, Owner & FM (closed)"].every((t) => { const r = toldTitle(t, 100); return r.name === "#100-P1" && r.words === ""; })
     && toldTitle("#100-P1 · Pump stopped", 100).words === "Pump stopped");
  const msg100 = parseVestaMessage({ seq: 40, key: "incident:100", title: "#100-P1 (existing)", to: "To: Owner",
    body: "The outdoor entrance lock is missing.", status: ["⚠️ New alert"], buttons: [] });
  const msg92 = parseVestaMessage({ seq: 41, key: "incident:92", title: "#92-P2 (cleared)", to: "To: Owner",
    body: "The pool pump runs again.", status: ["✅ Cleared"], buttons: [] });
  const pumpWatch = card("watched:p", { look: "watched", lines: [{ key: "fault:p", text: "#92-P2 · Pool pump stopped",
    story: [], alertNumber: 92, closing: "Done on 01/11/2026 09:00 by JM" }] });
  const v = messagesView({ open: [lock], watched: [pumpWatch], announcements: [msg100, msg92], filter: "issues", selected: null });
  const words = (html, cls) => (html.match(new RegExp(`class="${cls}">([^<]*)<`)) ?? [])[1];
  const lines = (html) => [...html.matchAll(/class="cockpit-attention-sub-title">([^<]*)</g)].map((m) => m[1]);
  const chips = (html) => [...html.matchAll(/class="fm-record-number">([^<]*)</g)].map((m) => m[1]);
  for (const [what, item, Card] of [["an open issue", v.issues[0], CockpitAttentionRow], ["a watched one", v.watched[0], AttentionCard]]) {
    const row = listed(item);
    const opened = draw(h(Card, { card: item.card, onOpenEntity() {}, canManage: false, onEditTicket() {}, onRaiseTicket() {} }));
    const alertName = chips(opened)[0];
    ck(`${what}: listed and drawn alone it names the alert as Telegram does, in its strip's chip, never in its words`,
       !!alertName && chips(row).includes(alertName) && /^#(100-P1|92-P2)$/.test(alertName)
       && ![...lines(row), ...lines(opened)].some((l) => l.includes("#")), { row: [chips(row), lines(row)], card: [chips(opened), lines(opened)] });
  }
  {
    // owner, 2026-11-01: "isn't it already covered by the 2 above lines ?"
    const same = card("same", { lines: [
      { key: "a", text: "x", story: [], alertNumber: 100, closing: null, own: { sources: ["alert"], severities: ["warn"] }, records: [{ id: "r1", stage: "fault" }] },
      { key: "n", text: "the outdoor entrance lock is missing", story: [], closing: null, own: { sources: ["night"], severities: ["warn"] }, records: [{ id: "r2", stage: "fault" }] },
      { key: "o", text: "Battery low", story: [], closing: null, own: { sources: ["night"], severities: ["warn"] } }] });
    const told = messagesView({ open: [same], watched: [], announcements: [msg100], filter: "issues", selected: null }).issues[0].card;
    ck("a problem an alert tells already is no \"Also\": its words go, its icon stays on the alert; another stays",
       told.lines.map((l) => l.text).join("|") === "Also: Battery low|" && told.lines[1].alertLabel === "#100-P1"
       && told.lines[1].own.sources.join() === "alert,night", told.lines);
    ck("  ...and its record: the alert's Done closes both", told.lines[1].actions.find((x) => x.kind === "done")?.ids.join() === "r1,r2", told.lines[1]);
  }
  {
    // ⚠️ ONE COMPARER OF "THIS TEXT ALREADY SAYS THAT" (architecture review round 16, 2026-11-03): a device's state beside
    // its fault and a card's pills judged it by whole words, an "Also:" line under an alert by a plain substring. Each
    // pair is driven through the three places that ask it: the "Also" line under an alert (othersFirst), a state pill
    // beside the words of the card's lines (issueAsTold), a device's own state beside the fault folded onto it
    // (stateBesideFault, through the card's pills); each must answer as the comparer does, and the comparer as the table.
    const { saysWord, cockpitCard, ALSO } = await import("@/config/cockpitCard");
    const { groupAttention } = await import("@/config/attention");
    const PAIRS = [
      // [the text, the shorter words, does the text say them?]
      ["Laundry Room door unlocked", "Unlocked", true],
      ["Pump offline for 3h", "Offline", true],
      ["The outdoor entrance lock is missing.", "the outdoor entrance lock is missing", true],   // the owner's case, 2026-11-01
      ["The outdoor entrance lock is missing", "The outdoor entrance lock is missing.", true],   // a closing stop aside
      ["Door reopened at 10:00", "Open", false],                                                // a substring, not the word
      ["Battery lower than expected", "Battery low", false],
      ["Pump monitoring stopped", "On", false],
    ];
    const asked = [];
    for (const [text, words, says] of PAIRS) {
      const one = saysWord(text, words);
      // an "Also:" line under an alert whose message is `text`
      const alert = parseVestaMessage({ seq: 70, key: "incident:170", title: "#170-P1 (new)", to: "To: Owner", body: text, status: ["⚠️ New alert"], buttons: [] });
      const also = card("also", { lines: [{ key: "a", text: "x", story: [], alertNumber: 170, closing: null, records: [] }, { key: "o", text: words, story: [], closing: null, records: [] }] });
      const alsoKept = messagesView({ open: [also], watched: [], announcements: [alert], filter: "issues", selected: null }).issues[0].card
        .lines.some((l) => l.text === ALSO + words);
      // a state pill beside a line saying `text`
      const pilled = card("pill", { lines: [{ key: "p", text, story: [], closing: null }], status: [{ text: words, tone: "tone-warn" }] });
      const pillKept = (messagesView({ open: [pilled], watched: [], announcements: [], filter: "issues", selected: null }).issues[0].card.status ?? [])
        .some((x) => x.text === words);
      // a device's own state (`words`) beside its fault titled `text`
      const dev = { key: "lock.example_says", label: "Lock", room: "Hall" };
      const [g] = groupAttention([
        { id: "alarm:lock.example_says", kind: "alarm", title: "Lock", detail: words, entityId: dev.key, source: "live", device: dev },
        { id: "fault:s1", kind: "fault", title: text, detail: "Fault", entityId: dev.key, ticketId: "s1", stage: "fault", source: "alert", device: dev }]);
      const besideKept = cockpitCard(g, null).status.some((x) => x.text === words);
      asked.push({ text, words, says, one, alsoKept, pillKept, besideKept, folded: !!g.items[0].fault });
    }
    const wrong = asked.filter((a) => a.one !== a.says || a.alsoKept === a.one || a.pillKept === a.one || a.besideKept === a.one || !a.folded);
    ck("each pair: the comparer answers as the table, and the \"Also\" line, the state pill and a device's state beside its fault all follow it",
       wrong.length === 0, wrong);
  }
  const opened = draw(h(CockpitAttentionRow, { card: v.issues[0].card, onOpenEntity() {}, canManage: false, onEditTicket() {}, onRaiseTicket() {} }));
  // owner, 2026-11-01: "Missing" beside words saying it was clutter; a state nothing says stays
  const stated = /class="fm-record-status">Missing</;
  const quiet = card("q", { lines: [{ key: "q", text: "Battery low", story: [], closing: null }], status: [{ text: "Missing", tone: "tone-warn" }] });
  ck("  ...a state its words say is no pill, on the card; a state nothing says stays one",
     !stated.test(opened) && !stated.test(listed(v.issues[0])) && stated.test(listed(messagesView({ open: [quiet], watched: [], announcements: [], filter: "issues", selected: null }).issues[0])));
  ck("  ...the open one: the alert named alone, the other problem as \"Also\", VESTA's words in it",
     JSON.stringify(lines(opened)) === JSON.stringify(["Also: Battery low"]) && JSON.stringify(chips(opened)) === JSON.stringify(["#100-P1"])
     && opened.includes("The outdoor entrance lock is missing."), lines(opened));
  const rowTimeShown = words(listed(v.issues[0]), "fm-record-when");
  ck("  ...and its time pill is its alert's, not the other problem's", !!rowTimeShown && rowTimeShown.length > 0, rowTimeShown);
}
ck("its words, then its page opened in the document viewer (the add-on's sandboxed page)",
   opened.includes("Two things") && opened.includes('href="/fm-document/page-en-0001"') && opened.includes("Open Document"), opened);
ck("  ...no page link for a profile the add-on serves no page to, nor for a report without a page",
   !draw(h(NoteDetail, { announcement: weekly, canOpenPage: false })).includes("Open Document")
   && !draw(h(NoteDetail, { announcement: digest, canOpenPage: true })).includes("Open Document"));
// owner, 2026-11-03: "show the button directly in the collapsed version of the card": the page sits in the card's own
// button row, drawn folded or opened, the same for a report and for a notification carrying a page
{
  const actionsOf = (html) => html.slice(html.indexOf("fm-record-actions"));
  const foldedReport = draw(h(NoteDetail, { announcement: weekly, canOpenPage: true, folded: "Two things", onToggle: () => {} }));
  const note = { ...ann(12, { title: "🔎 Pump checked", text: "See the page." }), page: "page-en-0002" };
  const foldedNote = draw(h(NoteDetail, { announcement: note, canOpenPage: true, folded: "See the page.", onToggle: () => {} }));
  ck("  ...folded, its page is in the card's button row, one tap away (a report and a notification alike)",
     /Open Document/.test(actionsOf(foldedReport)) && /fm-card-folded/.test(foldedReport)
     && /href="\/fm-document\/page-en-0002"[\s\S]*Open Document/.test(actionsOf(foldedNote)), [actionsOf(foldedReport), actionsOf(foldedNote)]);
  const cardFn = parseTsx("components/cockpit/MessagesTab.tsx").statements.find((st) => st.name?.getText() === "AnnouncementCard");
  const inboxNotes = elements(cardFn, "NoteDetail");
  ck("  ...the Inbox hands every report and notification the profile's right to the page (canManage)",
     inboxNotes.length === 1 && propText(inboxNotes[0], "canOpenPage") === "canManage", inboxNotes.map((e) => propText(e, "canOpenPage")));
  ck("  ...and opened, in the same row (never a second place)",
     /Open Document/.test(actionsOf(opened)) && opened.split("Open Document").length === 2, opened);
}
const reportLine = listed(onReports.reports[0]);
ck("  ...folded: its title in its strip and its first words", text(nameOf(reportLine)) === "|Rapport|" && reportLine.includes('<span class="fm-card-folded">Trois choses</span>'), reportLine);
const sections = elements(parseTsx("components/cockpit/MessagesTab.tsx"), "ListSection").map((e) => propText(e, "title"));
ck("the tab draws a Reports section, its lines from the model's reports",
   sections.includes('"Reports"') && /reportsPaged = usePaged\(view\.reports\b/.test(tab), sections);


// ── VESTA's card in place of the villa's own message (tickets 26-27 of "One inbox", owner 2026-10-28: "update the
// existing card, the same way it is done on Telegram") ──────────────────────────────────────────────────────────────
console.log("\n  VESTA's card, one per alert, as on Telegram:");
{
  const record = (seq, extra = {}) => ({ seq, key: "incident:90", at: `2026-10-28T20:${10 + seq}:00+08:00`,
    title: "#90-P2 (new)", roles: ["Owner", "FM"], to: "Owner & FM", lead: "", body: "🔓 Door unlocked\nWhat to do: Check it.",
    status: ["⚠️ New alert"], takes: ["RUN-A"], ...extra });
  const card90 = parseVestaMessage(record(1));
  ck("a record reads as Telegram heads it: number and priority, To:, the alert, its bottom line; no button drawn",
     card90.title === "#90-P2 (new)" && card90.to === "Owner & FM" && card90.text.startsWith("🔓 Door unlocked")
     && card90.status === "⚠️ New alert" && J(card90.story) === "[]" && card90.buttons.length === 0 && card90.feed === "vesta",
     card90);
  const later = parseVestaMessage(record(2, { title: "#90-P2 (watch)",
    status: ["- Alert sent 19:42 (to: FM)", "- Reminder sent 20:02 (to: FM)", "✅ Cleared 20:58: back to normal."] }));
  ck("  ...its Status story above its bottom line, in order",
     J(later.story) === J(["- Alert sent 19:42 (to: FM)", "- Reminder sent 20:02 (to: FM)"]) && later.status.startsWith("✅"), later);
  const villa = [ann(1, { run: "RUN-A", title: "Entrance door unlocked", at: "2026-10-28T19:42:00+08:00" }),
                 ann(2, { run: "RUN-A", title: "Entrance door unlocked", at: "2026-10-28T20:12:00+08:00" }),
                 ann(3, { run: "RUN-B", title: "Weekly test", at: "2026-10-28T20:30:00+08:00" })];
  // numbered by its own feed (9), yet listed by time: two feeds' numbers never compare
  const shown = shownTogether(villa, [{ ...later, seq: 9 }]);
  ck("the villa's own messages of a run VESTA took over give way to its ONE card; another run's stay; newest last by time",
     J(shown.map((a) => a.title)) === J(["#90-P2 (watch)", "Weekly test"]), shown.map((a) => a.title));
  ck("  ...without VESTA's card (VESTA stopped) the villa's own show: never blank",
     shownTogether(villa, []).length === 3);
  // ("One visit, one story", owner 2026-11-06): a visit is ONE villa announcement (key "visit:<id>"), rewritten at each
  // step by another automation run; VESTA's card takes it by its key, whatever run wrote it last
  const step1 = ann(4, { key: "visit:v1", run: "RUN-1", title: "Parking motion while the villa is empty", at: "2026-11-06T18:20:00+08:00",
    photos: [{ id: "p1.jpg", label: "Parking", at: "2026-11-06T18:20:00+08:00" }] });
  const step4 = ann(7, { key: "visit:v1", run: "RUN-4", title: "Entrance lock opened while the villa is empty", at: "2026-11-06T18:35:40+08:00",
    photos: [{ id: "p4.jpg", label: "Entrance lock", at: "2026-11-06T18:35:40+08:00" }, { id: "p1.jpg", label: "Parking", at: "2026-11-06T18:20:00+08:00" }] });
  const otherVisit = ann(8, { key: "visit:v2", run: "RUN-9", title: "Another visit", at: "2026-11-06T21:00:00+08:00" });
  const held = mergeAnnouncements([step1, villa[2]], [step4, otherVisit]);
  ck("a visit's next step REPLACES its announcement on the page (one line per key, its title and photos the step's)",
     J(held.map((x) => [x.seq, x.title])) === J([[3, "Weekly test"], [7, "Entrance lock opened while the villa is empty"], [8, "Another visit"]])
     && J(held.find((x) => x.seq === 7).photos.map((p) => p.id)) === J(["p4.jpg", "p1.jpg"]), held.map((x) => x.seq));
  const visitCard = { ...parseVestaMessage(record(4, { key: "incident:125", title: "#125-P1 (new)", takes: ["visit:v1"] })), seq: 11 };
  const one = shownTogether(held, [visitCard]);
  ck("  ...VESTA's card takes the visit by its key, whatever run wrote it: one card per visit; another visit stays",
     J(one.map((x) => x.title)) === J(["#125-P1 (new)", "Weekly test", "Another visit"]), one.map((x) => x.title));
  ck("  ...never a VESTA card by another's key (one feed's key is not the other's)",
     !supersedes({ ...visitCard, takes: ["incident:90"] }, card90) && supersedes(visitCard, step4) && supersedes(visitCard, step1)
     && !supersedes(visitCard, otherVisit));
  // ⚠️ THE SAME LIST AS ASKING EVERY PAIR (2026-12-24: shownTogether answers from two tables read once): on made-up
  // feeds with every case at once (the same number twice, a key rewritten in either feed, a card taking a run or a key,
  // one taking itself, a card present in both lists, no key, no run), each list is the one the rule gives pair by pair
  {
    const { byTime } = await import("@/messages/feed");
    let seed = 7;
    const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const pick = (l) => l[rnd(l.length)];
    const make = (n, feed) => Array.from({ length: n }, () => ({
      seq: rnd(n * 2) + 1, at: `2026-11-0${rnd(9) + 1}T1${rnd(9)}:00:00+08:00`, title: "t", text: "", status: "", photos: [], buttons: [],
      key: pick([null, null, `visit:v${rnd(8)}`, `incident:${rnd(8)}`, `note:${rnd(8)}`]),
      ...(rnd(3) ? { run: `RUN-${rnd(10)}` } : {}),
      ...(feed ? { feed } : {}),
      ...(rnd(4) === 0 ? { takes: [pick([`RUN-${rnd(10)}`, `visit:v${rnd(8)}`, `incident:${rnd(8)}`]), ...(rnd(2) ? [`RUN-${rnd(10)}`] : [])] } : {}),
    }));
    const pairs = (villa, vesta) => [...villa.filter((a) => !vesta.some((c) => supersedes(c, a))), ...vesta].sort(byTime);
    const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
    let differ = 0, dropped = 0, runs = 0;
    for (const size of [0, 1, 2, 5, 12, 40, 120]) for (let i = 0; i < 60; i++) {
      const villa = [...make(size, undefined), ...(rnd(3) === 0 ? make(3, "vesta") : [])];
      const own = make(rnd(size + 2), "vesta");
      // a card also among the villa's (one list handed twice), a villa's message taking its own run, and one among the cards
      const vesta = [...own, ...(villa.length && rnd(2) ? [villa[0]] : []), ...(rnd(4) === 0 ? make(2, undefined) : [])];
      if (villa.length && rnd(3) === 0) villa[villa.length - 1] = { ...villa[villa.length - 1], takes: [villa[villa.length - 1].run ?? "RUN-0", villa[villa.length - 1].key ?? "x"] };
      for (const [a, b] of [[villa, vesta], [villa, villa], [vesta, villa], [villa, []]]) {
        const want = pairs(a, b);
        if (!sameList(shownTogether(a, b), want)) differ++;
        dropped += a.length + b.length - want.length; runs++;
      }
    }
    ck(`shownTogether lists what the rule gives pair by pair, on ${runs} made-up pairs of feeds (${dropped} messages given way)`,
       differ === 0 && dropped > 500, { differ, dropped });
    // ...and which of them tell a ring or a visit (tellsVisit: VESTA's card that took one over is asked of two tables,
    // the visits' runs and keys): the same answer as asking the card of every visit
    const { tellsVisit, isVisit } = await import("@/messages/messagesModel");
    let other = 0, telling = 0, asked = 0, taking = 0, notTaking = 0;
    for (const size of [0, 1, 3, 12, 60]) for (let i = 0; i < 40; i++) {
      const villa = [...make(size, undefined).map((a) => (rnd(3) === 0 ? { ...a, buttons: [{ label: "Unlock" }] } : rnd(5) === 0 ? { ...a, asked: true } : a)),
        ...(rnd(3) === 0 ? make(2, "vesta") : [])];
      const cards = [...make(size + 3, "vesta"), ...villa.slice(0, 2), ...make(2, undefined)];
      for (const a of cards) {
        const want = isVisit(a) || (a.feed === "vesta" && villa.filter(isVisit).some((v) => supersedes(a, v)));
        if (tellsVisit(a, villa) !== want) other++;
        if (want) telling++;
        if (a.feed === "vesta") { if (want) taking++; else notTaking++; }
        asked++;
      }
    }
    ck(`  ...tellsVisit answers as asking every visit does, on ${asked} messages (${telling} telling one, ${taking} of them a card of VESTA's that took one over)`,
       other === 0 && taking > 100 && notTaking > 100, { other, telling, asked, taking, notTaking });
    // ...and its time grows with the lists, not with their product: 4,000 of each under a time set far above what it measures
    const big = make(4000, undefined), cards = make(4000, "vesta");
    // a limit we chose, loose on purpose (it measures about 50 ms here, the order by time most of it; asking every pair
    // measures 270 to 400 ms): the best of three, so a busy machine does not fail it
    let ms = Infinity, out = [];
    for (let i = 0; i < 3; i++) { const t = performance.now(); out = shownTogether(big, cards); ms = Math.min(ms, performance.now() - t); }
    const t0 = performance.now(); const want = pairs(big, cards); const pairMs = performance.now() - t0;
    ck(`  ...4,000 of the villa's and 4,000 cards in under 400 ms (measured ${ms.toFixed(1)} ms; pair by pair ${pairMs.toFixed(0)} ms)`, ms < 400 && sameList(out, want), ms);
  }
  const view = messagesView({ open: [], watched: [], announcements: shown, filter: "notifications", selected: null });
  ck("  ...listed newest first by time, VESTA's card keyed by its thread (one line as it is rewritten)",
     J(view.notifications.map((i) => i.key)) === J(["n3", "v:incident:90"]), view.notifications.map((i) => i.key));
  const step = afterRead([card90], [later], false, 0);
  ck("a rewrite that is a new step (cleared) replaces the card and is news", step.kept.length === 1
     && step.kept[0].title === "#90-P2 (watch)" && step.arrived.length === 1 && step.arrived[0].rewrite, step);
  const quiet = afterRead([later], [parseVestaMessage(record(3, { title: "#90-P2 (closed)",
    status: later.story.concat(later.status) }))], false, 0);
  ck("  ...a quiet rewrite (its bottom line unchanged: a title retouched) replaces it and is no news, as a quiet edit",
     quiet.kept[0].title === "#90-P2 (closed)" && quiet.arrived.length === 0, quiet);
  const settings = { fullScreen: [], ringsFullScreen: true };
  // the villa's alarm offering a button (it stays on screen), then VESTA's card of it
  const staying = { ...villa[0], key: "k1", buttons: [{ label: "Silence", command: "/silence" }] };
  let n = noticeStep(NO_NOTICE, { type: "arrived", announcement: staying, rewrite: false, settings });
  n = noticeStep(n, { type: "arrived", announcement: card90, rewrite: false, settings });
  ck("the villa's notice of the alert gives way to VESTA's card of it",
     n.shown.length === 1 && n.shown[0].announcement.feed === "vesta", n);
  // the ring's end never arrived on this page (asleep, offline): the add-on keeps only its end now
  const ringing = noticeStep(NO_NOTICE, { type: "arrived", announcement: staying, rewrite: false, settings });
  const ringEnd = { ...staying, seq: 7, buttons: [], status: "🔕 Not opened" };
  const ended = noticeStep(ringing, { type: "kept", kept: [ringEnd] });
  ck("a ring that ended while the page was not listening leaves the screen at the next read (owner, 2026-10-28)",
     ringing.shown.length === 1 && ended.shown.length === 0, ended);
  ck("  ...and one still kept as it was stays", noticeStep(ringing, { type: "kept", kept: [staying] }).shown.length === 1);
  ck("  ...and VESTA's card of the villa's alarm takes its place there too, by the same rule as the list (supersedes)",
     noticeStep(ringing, { type: "kept", kept: [staying, { ...card90, takes: ["RUN-A"] }] }).shown.length === 0);
  const issue = card("d", { lines: [{ key: "fault:t1", text: "#90 · Door", icons: null, story: [], closing: null,
    actions: [], alertNumber: 90 }] });
  const contract = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/agent-contract.json", import.meta.url), "utf8"));
  const { incidentKey } = await import("@/messages/announcements");
  ck("the card's key is the agreement's form (vestaMessage.incidentKey), the one the Agent writes",
     incidentKey(90) === contract.vestaMessage.incidentKey.replace("{number}", "90") && incidentKey(90) === "incident:90");
  ck("an alert's open issue finds VESTA's card of it (its number); one with no alert number none",
     J(cardsOfIssue(issue, shown).map((a) => a.title)) === J(["#90-P2 (watch)"])
     && cardsOfIssue(card("e", { lines: [{ key: "x", text: "", icons: null, story: [], closing: null, actions: [] }] }), shown).length === 0);
  const { AnnouncementContent } = await import("@/components/messages/AnnouncementContent");
  const drawn = draw(h(AnnouncementContent, { announcement: later })).replace(/<[^>]+>/g, "|");
  // owner, 2026-12-18: its Status opens on its story, no line of its room and "To:" first
  ck("the card is drawn as Telegram shows it: the alert, then its Status: each story line, then where it stands (no \"To:\" line first, owner 2026-12-18)",
     /🔓 Door unlocked\|+Status\|+- Alert sent 19:42.*- Reminder sent 20:02.*✅ Cleared/s.test(drawn)
     && !/To: Owner/.test(drawn), drawn);
  const watchedCard = card("w90", { look: "watched", lines: [{ key: "fault:t9", text: "", icons: null, story: [], closing: null,
    actions: [], alertNumber: 90 }] });
  const withWatch = messagesView({ open: [], watched: [watchedCard], announcements: shown, filter: "notifications", selected: null });
  const watchList = messagesView({ open: [], watched: [watchedCard], announcements: shown, filter: "issues", selected: null });
  ck("an alert in Watch is listed there only: its card leaves Notifications (owner, 2026-10-28)",
     J(withWatch.notifications.map((i) => i.key)) === J(["n3"]) && watchList.watched.length === 1, withWatch.notifications);
  const closed90 = parseVestaMessage(record(5, { key: "incident:89", title: "#89-P2 (closed)", stage: "closed",
    status: ["✅ Closed on 28/10/2026 21:58."] }));
  const withClosed = messagesView({ open: [], watched: [], announcements: [...shown, closed90], filter: "issues", selected: null });
  const closedNotes = messagesView({ open: [], watched: [], announcements: [...shown, closed90], filter: "notifications",
    selected: null });
  const onlyNotes = messagesView({ open: [], watched: [watchedCard], announcements: [...shown, closed90], filter: "notifications",
    selected: null });
  const onlyIssues = messagesView({ open: [], watched: [watchedCard], announcements: [...shown, closed90], filter: "issues",
    selected: null });
  ck("Watch and Closed are the issues' (a problem's later life), never the notifications' (owner, 2026-10-28)",
     onlyNotes.closed.length === 0 && onlyNotes.watched.length === 0 && onlyNotes.notifications.length > 0
     && onlyIssues.closed.length === 1 && onlyIssues.watched.length === 1 && onlyIssues.notifications.length === 0,
     { notes: onlyNotes, issues: onlyIssues });
  ck("an alert that is over goes to Closed, after Watch, never among the notifications (owner, 2026-10-28)",
     J(withClosed.closed.map((i) => i.key)) === J(["v:incident:89"])
     && !closedNotes.notifications.some((i) => i.key === "v:incident:89"), withClosed);
  const villaClosed = ann(8, { at: "2026-10-28T21:00:00+08:00", title: "Doorbell", status: "✅ Opened at 21:00 at the gate" });
  const both = messagesView({ open: [], watched: [], announcements: [villaClosed, closed90], filter: "issues", selected: null });
  const bothNotes = messagesView({ open: [], watched: [], announcements: [villaClosed, closed90], filter: "notifications",
    selected: null });
  ck("  ...by ONE reader of the stage (alertStage): the villa's own closed message goes to Closed too, an alert not over stays",
     J(both.closed.map((i) => i.announcement.title)) === J(["Doorbell", "#89-P2 (closed)"]) && bothNotes.notifications.length === 0
     && messagesView({ open: [], watched: [], announcements: [ann(9, { status: "⚠️ New alert" })], filter: "notifications", selected: null })
       .notifications.length === 1, both);
  ck("  ...and is no unread: the mark never stays lit for a folded card", unreadOf([closed90], []) === 0
     && unreadOf([later], []) === 1);
  const seenStep = readAtOpening([], [card90]);
  const quietAgain = { ...card90, seq: 40, at: "2026-10-28T23:00:00+08:00", title: "#90-P2 (existing)" };
  ck("a quiet rewrite of a card read already stays read; a new step (its bottom line) is unread (spec review, 2026-10-29)",
     unreadOf([quietAgain], seenStep) === 0 && unreadOf([{ ...quietAgain, status: "⚙️ Reminder sent" }], seenStep) === 1);
  const openIssue = card("o90", { lines: [{ key: "fault:t1", text: "#90-P2 · Door", icons: null, story: [], closing: null,
    actions: [], alertNumber: 90 }] });
  const withOpen = messagesView({ open: [openIssue], watched: [], announcements: shown, filter: "issues", selected: null });
  const openNotes = messagesView({ open: [openIssue], watched: [], announcements: shown, filter: "notifications", selected: null });
  ck("an OPEN alert with a ticket is listed once, as its open issue: its card leaves Notifications (owner, 2026-10-29)",
     J(openNotes.notifications.map((i) => i.key)) === J(["n3"]) && withOpen.issues.length === 1, openNotes.notifications);
  ck("  ...and its card is read once the Cockpit opens, as everything kept",
     withOpen.issues.length === 1 && unreadOf(shown, readAtOpening([], shown)) === 0);
  ck("what this tablet read of one feed is not read of the other (two feeds number apart)",
     unreadOf([ann(1), { ...card90, seq: 1, at: ann(1).at }], readAtOpening([], [ann(1)])) === 1);
}

const ctx = readFileSync(new URL("../../src/messages/AnnouncementsContext.tsx", import.meta.url), "utf8");
ck("what this tablet has read is kept through storedJson alone (private mode or a full store never throws)",
   /readJson\(READ_KEY, isIds\)/.test(ctx) && /writeJson\(READ_KEY, read\)/.test(ctx) && !/localStorage/.test(ctx));

console.log("\n  architecture review 2026-10-29, round 1:");
const newCard = parseVestaMessage({ seq: 12, at: "2026-10-29T09:00:00+08:00", key: "incident:90", title: "#90-P2 (new)",
  body: "Door open", status: ["⚠️ New alert"], stage: "new" });
const withIssue = card("d", { lines: [{ key: "l", text: "Open", icons: null, story: [], closing: null, actions: [], alertNumber: 90 }] });
ck("a card listed under its open issue lights no unread mark (the issue has its own count); without the issue it does",
   unreadOf([newCard], [], [withIssue]) === 0 && unreadOf([newCard], []) === 1);
ck("  ...so Messages opens on Issues' own place, never on an empty Notifications",
   openingFilter(unreadOf([newCard], [], [withIssue])) === "issues");
{
  // the provider hands messagePlaces the issues WHOLE (useCockpitIssues, the list Messages draws): it cannot pick a subset
  const ts = (await import("typescript")).default;
  const calls = [];
  const visit = (n) => {
    if (ts.isCallExpression(n) && n.expression.getText() === "messagePlaces") calls.push(n.arguments[0]);
    ts.forEachChild(n, visit);
  };
  const ctxTree = parseTsx("messages/AnnouncementsContext.tsx");
  visit(ctxTree);
  const arg = calls[0];
  const spread = arg && ts.isObjectLiteralExpression(arg) ? arg.properties.filter(ts.isSpreadAssignment).map((p) => p.expression.getText()) : [];
  const issuesFrom = /const issues = useCockpitIssues\(\);/.test(ctxTree.text);
  ck("  ...and the page's unread count is read by messagePlaces from the Cockpit's issues, whole (open AND watched)",
     calls.length === 1 && spread.join() === "issues" && issuesFrom, { calls: calls.length, spread });
}

console.log("\n  architecture review 2026-10-29, round 2: one rule places a record and counts it:");
const { placeOf } = await import("@/messages/messagesModel");
const stageCard = (seq, stage, n) => parseVestaMessage({ seq, at: `2026-10-29T1${seq % 10}:00:00+08:00`, key: `incident:${n}`,
  title: `#${n}-P2 (${stage})`, body: "Door", status: ["- Alert sent"], stage });
const mixes = [];
// ⚠️ ONE FUNCTION PLACES AND COUNTS (architecture review round 16): every stage, with no issue, under an open issue or a
// watched one: the place messagePlaces gives is the section messagesView lists it in, and the mark counts exactly what
// Notifications and Reports list
const holdsMsg = (i, a) => (i.kind === "issue" ? cardsOfIssue(i.card, [a]).length > 0 : i.announcement === a);
const sectionOf = (v, a) => [["issue", [...v.issues, ...v.watched.filter((i) => i.kind === "issue")]],
  ["notification", v.notifications], ["report", v.reports], ["watch", v.watched.filter((i) => i.kind !== "issue")], ["closed", v.closed]]
  .filter(([, items]) => items.some((i) => holdsMsg(i, a))).map(([p]) => p);
for (const stage of ["new", "existing", "watch", "closed", "report"]) {
  for (const held of ["none", "open", "watched"]) {
    const a = stage === "report" ? digest : stageCard(40, stage, 77);
    const iss = held === "none" ? [] : [card("h", { lines: [{ key: "l", text: "", icons: null, story: [], closing: null, actions: [], alertNumber: 77 }] })];
    const lists = { open: held === "open" ? iss : [], watched: held === "watched" ? iss : [] };
    const views = ["issues", "notifications", "reports"].map((filter) => messagesView({ ...lists, announcements: [a], filter, selected: null }));
    const listed = new Set(views.flatMap((v) => sectionOf(v, a)));
    const places = messagePlaces({ ...lists, announcements: [a], read: [] });
    const listedNew = views.reduce((n, v) => n + v.notifications.length + v.reports.length, 0);
    const tag = `${stage}${held === "none" ? "" : `+${held}`}`;
    if ([...listed].join() !== places.of(a)) mixes.push(`${tag}: placed ${places.of(a)}, listed ${[...listed].join("|")}`);
    if (places.unread !== listedNew) mixes.push(`${tag}: unread ${places.unread}, listed ${listedNew}`);
    if (places.unreadReports !== views[2].reports.length) mixes.push(`${tag}: unread reports ${places.unreadReports}, listed ${views[2].reports.length}`);
    const read = messagePlaces({ ...lists, announcements: [a], read: readAtOpening([], [a]) });
    if (read.unread !== 0 || read.unreadReports !== 0) mixes.push(`${tag}: read, still unread ${read.unread}/${read.unreadReports}`);
  }
}
ck("every stage, with no issue, an open one or a watched one: one place, the section it is listed in, and the mark counts exactly what Notifications and Reports list",
   mixes.length === 0, mixes);
// ⚠️ EVERY CARD IN ONE FILTER (owner, 2026-12-14: "#318-P1" under Notifications and again under Visits, "so we never see
// double reports or faults or cards, for a single case"): each ring and visit, waiting or over, told by the villa or by
// VESTA, with no issue, an open one or a watched one, is listed under exactly one filter, Visits; the badge and the
// filter's count say it waits only while it does
{
  const twice = [];
  const visitAnn = ann(90, { key: "visit:x", buttons: [{ label: "Done", kind: "done", id: "x" }] });
  const ring = ann(91, { key: "ring:2", buttons: [{ label: "Unlock", kind: "unlock", id: "r" }] });
  const answered = ann(92, { key: "ring:3", asked: true, buttons: [] });
  const told = (stage) => ({ ...stageCard(93, stage, 78), takes: ["visit:x"] });
  const cases = [["villa visit", visitAnn, [visitAnn], true], ["ring waiting", ring, [ring], true], ["ring answered", answered, [answered], false],
    ...["new", "existing", "watch", "closed"].map((st) => [`VESTA's ${st}`, told(st), [visitAnn], st === "new" || st === "existing"])];
  const all = (v) => [...v.issues, ...v.watched, ...v.notifications, ...v.reports, ...v.closed, ...v.visits];
  for (const [name, a, villa, waits] of cases) {
    for (const held of ["none", "open", "watched"]) {
      if (held !== "none" && a.feed !== "vesta") continue;
      const iss = held === "none" ? [] : [card("h", { lines: [{ key: "l", text: "", icons: null, story: [], closing: null, actions: [], alertNumber: 78 }] })];
      const lists = { open: held === "open" ? iss : [], watched: held === "watched" ? iss : [] };
      const views = FILTERS.map((f) => [f.id, messagesView({ ...lists, announcements: [a], villa, filter: f.id, selected: null })]);
      const where = views.flatMap(([f, v]) => all(v).filter((i) => holdsMsg(i, a)).map(() => f));
      const tag = `${name}${held === "none" ? "" : `+${held}`}`;
      if (where.join() !== "visits") twice.push(`${tag}: listed under ${where.join(", ") || "nothing"}`);
      const p = messagePlaces({ ...lists, announcements: [a], villa });
      const waiting = held === "open" || (held === "none" && waits);
      if (p.waitingVisits !== (waiting ? 1 : 0)) twice.push(`${tag}: waiting ${p.waitingVisits}`);
      const count = views.find(([f]) => f === "visits")[1].filters.find((f) => f.id === "visits").count;
      if ((count ?? 0) !== p.waitingVisits) twice.push(`${tag}: Visits says ${count}, waiting ${p.waitingVisits}`);
    }
  }
  ck("every ring and visit, waiting or over, by the villa or VESTA, with or without an issue: under Visits alone, its count what waits",
     twice.length === 0, twice);
  // review of 2026-12-14: a gate left open AND a visit at that gate were one device card; moved whole, "left open"
  // left Open issues. The visit is its own card under Visits, the device's other problem stays an open issue
  const line = (key, extra = {}) => ({ key, text: key, icons: null, story: [], closing: null, actions: [], records: [], ...extra });
  const gate = card("gate", { entityId: "lock.gate", lines: [line("left open"), line("visit", { told: visitAnn })] });
  const mixed = messagePlaces({ open: [gate], watched: [], announcements: [visitAnn] });
  ck("  ...a device with a visit and another problem: the problem stays one open issue, the visit its own card under Visits",
     mixed.issues.open.length === 1 && mixed.issues.open[0].lines.map((l) => l.key).join() === "left open"
     && mixed.visits.length === 1 && mixed.visits[0].item.card.lines.map((l) => l.key).join() === "visit"
     && mixed.visits[0].waiting && mixed.waitingVisits === 1, [mixed.issues.open, mixed.visits]);
  // ...and a link, a warning or a notice lands where the case's card lives (caseHome), decided before moving
  const door = card("door", { entityId: "lock.door", lines: [line("visit", { told: visitAnn, alertNumber: 78 })] });
  const onlyVisit = messagePlaces({ open: [door], watched: [], announcements: [visitAnn] });
  const FM = { facility: true };
  const same = (x) => x;
  ck("  ...a link to a visit's alert lands on its card under Visits (never \"no longer open\"); a device's warning on its open issue first",
     J(caseHome({ alert: 78 }, FM, { open: [door], watched: [], announcements: [visitAnn] }))
       === J({ tab: "messages", filter: "visits", target: { kind: "cards", keys: ["door"] } })
     && J(caseHome({ devices: ["lock.gate"], deviceOf: same }, FM, { open: [gate], watched: [], announcements: [visitAnn] }))
       === J({ tab: "messages", filter: "issues", target: { kind: "cards", keys: ["gate"] } })
     && caseHome({ alert: 5 }, FM, { open: [door], watched: [], announcements: [visitAnn] }) === null);
  ck("  ...the top bar opens on Issues, or on Visits when only visits wait",
     onlyVisit.start === "visits" && mixed.start === "issues" && messagePlaces({ open: [], watched: [], announcements: [] }).start === "issues");
}
// review of 2026-12-14: where a case's card lives is decided once, before moving (caseHome), for every move alike
console.log("\n  where a case's card lives (caseHome):");
{
  const FM = { facility: true }, GUEST = { facility: false };
  const line = (key, extra = {}) => ({ key, text: key, icons: null, story: [], closing: null, actions: [], records: [], ...extra });
  // a ticket's alert #91: its card is the ticket's (t-91), its message VESTA's card of #91
  const ticketCard = card("ticket:device:lock.door", { entityId: "lock.door", ticket: "t-91", lines: [line("fault:t-91", { alertNumber: 91 })] });
  const msg91 = stageCard(51, "existing", 91);
  const lists = { open: [], watched: [], announcements: [msg91], ticketAlerts: [91], tickets: [ticketCard] };
  ck("a ticket's alert, for a profile with the Tickets tab: the ticket's card there, never the Inbox",
     J(caseHome({ alert: 91 }, FM, lists)) === J({ tab: "tickets", target: { kind: "ticket", id: "t-91" } })
     && J(caseHome({ message: msg91 }, FM, lists)) === J({ tab: "tickets", target: { kind: "ticket", id: "t-91" } }));
  // owner, 2026-12-14 (the recommended answer): a Guest has no Tickets tab: shown no ticket (config/cockpitIssues), its
  // alert is an ordinary card under Notifications
  const guestLists = { ...lists, ticketAlerts: [], tickets: [] };
  const guestHome = caseHome({ alert: 91 }, GUEST, guestLists);
  const guestView = messagesView({ ...guestLists, filter: "notifications", selected: null });
  ck("  ...for a Guest (no Tickets tab): VESTA's message of it, an ordinary card under Notifications, where the link lands",
     guestHome?.tab === "messages" && guestHome.filter === "notifications" && guestHome.target.kind === "cards"
     && guestView.notifications.length === 1 && guestView.notifications[0].announcement === msg91
     && guestHome.target.keys[0] === guestView.notifications[0].key
     && messagesView({ ...lists, filter: "notifications", selected: null }).notifications.length === 0, { guestHome, guestView: guestView.notifications });
  ck("  ...and a link to its ticket: nothing for a Guest", caseHome({ ticket: "t-91" }, GUEST, lists) === null
     && J(caseHome({ ticket: "t-91" }, FM, lists)) === J({ tab: "tickets", target: { kind: "ticket", id: "t-91" } }));
  // a closed alert: its fault's card under Issues › Closed, where the link lands (no "no longer open")
  const closedCard = card("closed:t-60", { look: "closed", nextCheck: null, lines: [line("fault:t-60", { alertNumber: 60 })] });
  const closedLists = { open: [], watched: [], closed: [closedCard], announcements: [stageCard(52, "closed", 60)] };
  ck("  ...a closed alert: its card under Issues (Closed), marked",
     J(caseHome({ alert: 60 }, FM, closedLists)) === J({ tab: "messages", filter: "issues", target: { kind: "cards", keys: ["closed:t-60"] } })
     && messagesView({ ...closedLists, filter: "issues", selected: null }).closed.some((i) => i.key === "closed:t-60"));
  // owner, 2027-01-01: the header of a pump's open issue opened the Cockpit on an old closed card of the same pump
  const of = (key, entityId, extra = {}) => card(key, { entityId, lines: [line(`l:${key}`)], ...extra });
  const old = { look: "closed", nextCheck: null };
  const pump = { open: [of("pump", "sensor.pump"), of("lamp", "light.lamp")], watched: [of("watch:lamp", "light.lamp", { look: "watched" })],
    closed: [of("closed:2", "sensor.pump", old), of("closed:1", "sensor.pump", old), of("closed:3", "light.other", old)], announcements: [] };
  const keys = (ask, lists) => caseHome(ask, FM, lists)?.target.keys.join();
  const itself = (x) => x;
  ck("an open issue asked for from its device's window, or a device with one: that card alone, never its old closed ones",
     keys({ card: "pump" }, pump) === "pump" && keys({ devices: ["sensor.pump"], deviceOf: itself }, pump) === "pump",
     [keys({ card: "pump" }, pump), keys({ devices: ["sensor.pump"], deviceOf: itself }, pump)]);
  ck("  ...several devices with an open issue: each one's open card", keys({ devices: ["sensor.pump", "light.lamp", "light.other"], deviceOf: itself }, pump) === "pump,lamp");
  ck("  ...a device with two open cards: both marked", keys({ devices: ["sensor.pump"], deviceOf: itself }, { ...pump, open: [pump.open[0], of("alert:pump", "sensor.pump")] }) === "pump,alert:pump");
  ck("  ...nothing open any more: its newest closed card alone",
     keys({ devices: ["sensor.pump"], deviceOf: itself }, { ...pump, open: [], watched: [] }) === "closed:2");
  ck("  ...a card gone since: nowhere to land (the Inbox as it opens)", caseHome({ card: "gone" }, FM, pump) === null);
}
{
  const placed = (a, watched = []) => messagePlaces({ open: [], watched, announcements: [a] }).of(a);
  const held = card("h", { lines: [{ key: "l", text: "", story: [], actions: [], alertNumber: 77 }] });
  const got = [placed(stageCard(40, "new", 77)), placed(digest), placed(stageCard(40, "watch", 77)), placed(stageCard(40, "closed", 77)),
    placed(stageCard(40, "new", 77), [held])];
  ck("  ...the table reaches every place (a notification, a report, Watch, Closed, with its issue)",
     got.join() === "notification,report,watch,closed,issue", got);
}
const cleared = messagesView({ open: [], watched: [], announcements: [stageCard(41, "watch", 78)], filter: "issues", selected: null });
const clearedNotes = messagesView({ open: [], watched: [], announcements: [stageCard(41, "watch", 78)], filter: "notifications",
  selected: null });
ck("  ...an alert that cleared, with no ticket, is parked in Watch (owner, 2026-10-28), never a notification",
   placeOf(stageCard(41, "watch", 78)) === "watch" && cleared.watched.length === 1 && clearedNotes.notifications.length === 0, cleared);
ck("  ...a report under Reports, an open alert a notification, a closed one in Closed",
   placeOf(digest) === "report" && placeOf(stageCard(42, "new", 79)) === "notification" && placeOf(stageCard(43, "closed", 80)) === "closed");

// ⚠️ NOTIFICATIONS HOLD WHAT STILL WAITS FOR SOMEONE (owner, 2026-10-29: "anything finished goes to Closed … in a generic
// and consistent way"): one rule for every record that asked — whoever asked it
{
  const { parseAnnouncement } = await import("@/messages/announcements");
  const { isFinished } = await import("@/messages/messagesModel");
  const ring = (extra) => parseAnnouncement({ seq: 60, at: "2026-10-29T14:17:00+08:00", key: "R9",
    message: "🔔 Visitor\nSomeone is at the door.", ...extra });
  const approval = (extra) => parseVestaMessage({ seq: 61, key: "thread:ap9", title: "Approval request",
    body: "Turn on the light?", ...extra });
  ck("a request answered or over is Closed, whoever asked: a ring opened or missed, an approval approved, refused or "
     + "expired (the add-on's `asked`, no button left)", placeOf(ring({ asked: true })) === "closed"
     && placeOf(approval({ asked: true })) === "closed" && isFinished(approval({ asked: true })));
  ck("  ...still waiting (its buttons offered) is a notification, rewritten or not",
     placeOf(ring({ buttons: [["Unlock", "/unlock"]] })) === "notification"
     && placeOf(approval({ asked: true, buttons: [{ label: "Approve", kind: "a", id: "ap9:y" }] })) === "notification");
  ck("  ...a note that never asked stays a notification; an alert goes by its stage (Done pressed, still open: a "
     + "notification)", placeOf(ring({})) === "notification"
     && placeOf(parseVestaMessage({ seq: 62, key: "incident:5", title: "#5-P2 (existing)", body: "Door",
       stage: "existing", asked: true })) === "notification");
  // its count is its title's (owner, 2026-11-03: no "n closed items" line under it, fault_confirm.mjs)
  ck("  ...the Closed section says what it holds",
     ((c) => !!c && /^"Completed records:/.test(String(propText(c, "tip"))))(
       elements(parseTsx("components/cockpit/MessagesTab.tsx"), "FoldedList").find((e) => propText(e, "title") === '"Closed"')));
}

// owner, 2026-10-30: two doorbell rings, both answered (so under Issues › Closed), and Notifications said "Nothing
// announced yet"
{
  const { NOTHING_YET, NOTHING_WAITING } = await import("@/messages/messagesModel");
  const answered = ann(9, { asked: true, buttons: [] });
  const none = messagesView({ open: [], watched: [], announcements: [], filter: "notifications", selected: null });
  const done_ = messagesView({ open: [], watched: [], announcements: [answered], filter: "notifications", selected: null });
  ck("Notifications empty with a finished ring under Closed says where it went; with nothing at all, nothing yet",
     done_.notifications.length === 0 && done_.notificationsEmpty === NOTHING_WAITING && none.notificationsEmpty === NOTHING_YET
     && NOTHING_WAITING.includes("Issues › Closed"), [done_.notificationsEmpty, none.notificationsEmpty]);
  ck("  ...the tab says the view's words", readFileSync(new URL("../../src/components/cockpit/MessagesTab.tsx", import.meta.url), "utf8")
     .includes("{view.notificationsEmpty}") && !readFileSync(new URL("../../src/components/cockpit/MessagesTab.tsx", import.meta.url), "utf8").includes("No pending notifications"));
}

// owner, 2026-11-07 (drill #138, VESTA stopped): the villa's visit showed under Notifications as a bell card, its first
// line only and no photo; with VESTA away the tablet shows the visit as the alert it is, its every photo and line
{
  const { villaAlertCards } = await import("@/messages/messagesModel");
  const { parseAnnouncement } = await import("@/messages/announcements");
  const { AttentionCard } = await import("@/components/cockpit/IssueCard");
  const layout = (title, lines, status) => `<b>${title}</b>\nTo: Owner &amp; FM\n<blockquote>${lines.join("\n")}</blockquote>\n\nStatus:\n<blockquote><i>${status}</i></blockquote>`;
  const photo = (n) => ({ id: `${String(n).repeat(32)}.jpg`, label: `Camera ${n}`, at: "2026-11-07T07:10:23+08:00" });
  const step1 = parseAnnouncement({ seq: 50, at: "2026-11-07T07:09:59+08:00", key: "visit:example-1",
    message: layout("Activity while the villa is empty", ["Seen at Parking, 07:09"], "⚠️ New alert, Monitored until 07:39"), photos: [photo(1)] });
  const step2 = parseAnnouncement({ seq: 51, at: "2026-11-07T07:10:23+08:00", key: "visit:example-1",
    message: layout("Garden Door opened while the villa is empty", ["Seen at Parking, 07:09", "Garden Door opened, 07:10"],
      "⚠️ New alert, Monitored until 07:40"), photos: [photo(1), photo(2)] });
  const kept = mergeAnnouncements([step1], [step2]);
  // owner, 2026-12-14: a visit is listed under Visits alone, whole, as the alert's card it is
  const view = messagesView({ open: [], watched: [], announcements: kept, filter: "visits", selected: null });
  const issues_ = messagesView({ open: [], watched: [], announcements: kept, filter: "issues", selected: null });
  const notes_ = messagesView({ open: [], watched: [], announcements: kept, filter: "notifications", selected: null });
  ck("a villa's alert told step by step (its key) is ONE card under Visits, its latest step; never a notification nor an issue",
     view.visits.length === 1 && view.visits[0].kind === "issue" && view.visits[0].card.title.startsWith("Garden Door")
     && notes_.notifications.length === 0 && issues_.issues.length === 0
     && view.filters.find((f) => f.id === "visits").count === 1 && !view.filters[0].count, [view.visits, notes_.notifications]);
  // architecture review, 2026-11-12: the heading said 0 with "Nothing needs attention." over this card, the top bar nothing
  const placesOf = (a) => messagePlaces({ open: [], watched: [], announcements: a });
  ck("  ...counted once everywhere: the Visits filter's waiting count and the top bar's badge (open issues + visits waiting), not Open Issues",
     view.openCount === 0 && placesOf(kept).waitingVisits === 1 && placesOf(kept).issues.open.length === 0,
     [view.openCount, placesOf(kept).waitingVisits]);
  const html = draw(h(AttentionCard, { card: view.visits[0].card, onOpenEntity: () => {} }));
  ck("  ...drawn as every alert's card: its state first, every line, every photo",
     html.includes("New alert") && html.includes("Seen at Parking, 07:09") && html.includes("Garden Door opened, 07:10")
     && (html.match(/announcement-photo\//g) ?? []).length === 2, html);
  const over = parseAnnouncement({ seq: 52, at: "2026-11-07T07:16:00+08:00", key: "visit:example-1",
    message: layout("Garden Door opened while the villa is empty", ["Seen at Parking, 07:09", "Garden Door opened, 07:10"],
      "✅ Cleared at 07:16: no further signal for 5min."), photos: [photo(1), photo(2)] });
  const overKept = mergeAnnouncements(kept, [over]);
  const closedView = messagesView({ open: [], watched: [], announcements: overKept, filter: "visits", selected: null });
  const closedIssues = messagesView({ open: [], watched: [], announcements: overKept, filter: "issues", selected: null });
  ck("  ...over, still under Visits as that card, closed and no longer waiting; never under Issues › Closed",
     closedView.visits.length === 1 && closedView.visits[0].kind === "issue" && closedView.visits[0].card.look === "closed"
     && placesOf(overKept).waitingVisits === 0 && closedIssues.closed.length === 0, closedView.visits);
  const vesta = parseVestaMessage({ seq: 60, at: "2026-11-07T07:17:00+08:00", key: "incident:138", title: "#138-P1 (new)",
    status: ["⚠️ New alert"], stage: "new", takes: ["visit:example-1"] });
  ck("  ...VESTA's card takes its place by its key: no villa card left",
     villaAlertCards(shownTogether(kept, [vesta])).open.length === 0 && villaAlertCards(kept).open.length === 1);
  ck("  ...an announcement that is no alert (a ring, no stage) stays a notification",
     villaAlertCards([ann(70, { key: "ring:1" })]).open.length === 0);
  // owner, 2026-11-07 (drill 08:48-08:53, VESTA stopped): beside VESTA's card of the same visit, the villa's wore the live
  // state's icon, no room line, its lines as words (no "Status:"), its whole bottom line as its state, and the press's
  // time once answered: the same fields at the same place now
  const { momentText } = await import("@/utils/dateText");
  const { cardStrip, cardFace, rowWhen } = await import("@/config/cockpitCard");
  // its lines' and its pill's times are the villa's clock (+08:00 here, the fixture's): read on it, wherever the check
  // runs (CI is UTC)
  const { setVillaTimeZone } = await import("@/utils/villaClock");
  setVillaTimeZone("Etc/GMT-8");
  const at2 = { ...step2, since: step1.at };
  const openCard = villaAlertCards([at2]).open[0];
  const openHtml = draw(h(AttentionCard, { card: openCard, onOpenEntity: () => {} }));
  ck("  ...the alert's icon, no \"Other · To:\" line (owner, 2026-12-18), the visit's first send as its one time",
     openCard.lead.sources.join() === "alert" && !/Other · To: /.test(openHtml) && rowWhen(openCard) === momentText(step1.at)
     && openHtml.includes(momentText(step1.at)), [openCard.lead, rowWhen(openCard), openHtml]);
  ck("  ...its state \"New alert\" alone, \"Monitored until 07:40\" in the pill at its right, its lines under \"Status:\"",
     cardStrip(openCard).status.map((x) => x.text).join() === "New alert" && openCard.nextCheck?.pill === "Monitored until 07:40"
     && openHtml.includes("Monitored until 07:40") && !openHtml.includes("New alert, monitoring")
     && /Status<\/button>[\s\S]*Seen at Parking, 07:09[\s\S]*Garden Door opened, 07:10/.test(openHtml), openHtml);
  const done_ = parseAnnouncement({ seq: 53, at: "2026-11-07T07:12:00+08:00", key: "visit:example-1", since: step1.at,
    message: layout("Garden Door opened while the villa is empty", ["Seen at Parking, 07:09", "Garden Door opened, 07:10"],
      "✅ Done on Telegram on 07/11/2026 07:12 by Jm"), photos: [] });
  const doneCard = villaAlertCards([done_]).closed[0];
  const doneHtml = draw(h(AttentionCard, { card: doneCard, onOpenEntity: () => {} }));
  ck("  ...answered: the closed stage's word, the answer who moved it (its (?)), its time still the first send's",
     cardStrip(doneCard).status.map((x) => x.text).join() === "Resolved" && doneCard.lines[0].who === "Done on Telegram on 07/11/2026 07:12 by Jm"
     && cardFace(doneCard).parts[0].who === doneCard.lines[0].who && !/Done on Telegram/.test(doneHtml) && rowWhen(doneCard) === momentText(step1.at)
     && doneCard.lines[0].actions.length === 0, [cardStrip(doneCard), doneHtml]);
  // owner, 2026-11-07: a visit card kept before 2.496.742 (no `since`) showed its close, 07:16, for its first send, 07:09
  // its lines' times are the villa's clock (+08:00 here, the fixture's): read on it, wherever the check runs (CI is UTC)
  const { firstMoment } = await import("@/messages/messagesModel");
  const keptBefore = { ...over, photos: [] };
  const keptCard = villaAlertCards([keptBefore]).closed[0];
  const first = new Date("2026-11-07T07:09:00+08:00");
  ck("  ...kept with no first send: its time the earliest it holds, its first line's (07:09) or its first photo's, never its close",
     rowWhen(keptCard) === momentText(first.toISOString()) && rowWhen(keptCard) !== momentText(over.at)
     && firstMoment(over) === new Date(Math.min(Date.parse(photo(1).at), first.getTime())).toISOString()
     && firstMoment({ ...keptBefore, text: "" }) === new Date(over.at).toISOString() && firstMoment(at2) === step1.at,
     [rowWhen(keptCard), firstMoment(over)]);
  // owner, 2026-11-07: the villa's card was named by its title's words and had no buttons, VESTA's by the device with
  // Done · Not a problem · Open Ticket · Need help
  // a press on it, as every work button's (fm/workPress): its outcome, carried out with a stand-in add-on
  const { pressOutcome, carryOut } = await import("@/fm/workPress");
  const visitWrite = (a, send) => { const o = pressOutcome(a); return o.does === "write" && o.write.kind === "visit" ? carryOut(o.write, { send }) : null; };
  const named = parseAnnouncement({ seq: 54, at: "2026-11-07T07:10:23+08:00", key: "visit:example-1", since: step1.at,
    device: "Test door", entity_id: "binary_sensor.example_door", record: "sensor.example_visit",
    message: layout("TEST: Test door opened while the villa is empty", ["Test door opened, 07:10"], "⚠️ New alert, Monitored until 07:40"), photos: [] });
  const namedCard = villaAlertCards([named]).open[0];
  const namedHtml = draw(h(AttentionCard, { card: namedCard, onOpenEntity: () => {}, buttons: (l) => l.actions.map((a) => a.label).join(" · ") }));
  // architecture review 2026-11-07, card 4: its title's words are its message's first words, as VESTA's lead line is
  ck("  ...named by its strongest step's device, which it opens; the title's words its message's first",
     namedCard.title === "Test door" && namedCard.entityId === "binary_sensor.example_door"
     && namedCard.lines[0].text === "" && namedCard.lines[0].told.text === "TEST: Test door opened while the villa is empty" && namedHtml.includes(">Test door<")
     && namedHtml.includes("TEST: Test door opened while the villa is empty"), [namedCard.title, namedCard.lines[0].text]);
  ck("  ...a card kept before names no device: its title, as before", openCard.title.startsWith("Garden Door") && openCard.lines[0].text === "");
  const acts = namedCard.lines[0].actions;
  ck("  ...open: Done · Not a problem · Open Ticket · Need help, each the villa's option, on its card's key",
     J(acts.map((a) => [a.label, a.step.kind, a.step.option, a.ids[0]])) === J([["Done", "visit", "done", "visit:example-1"],
       ["Not a problem", "visit", "not_a_problem", "visit:example-1"], ["Open Ticket", "visit", "open_ticket", "visit:example-1"],
       ["Need help", "visit", "need_help", "visit:example-1"]]) && namedHtml.includes("Done · Not a problem · Open Ticket · Need help"), acts);
  ck("  ...over, none; a villa alert that is no visit, none; a card naming no record (kept before), none", doneCard.lines[0].actions.length === 0
     && openCard.lines[0].actions.length === 0
     && villaAlertCards([{ ...named, key: "alarm:1" }]).open[0].lines[0].actions.length === 0);
  const sent = [];
  const send = (status) => async (url, init) => { sent.push([url, JSON.parse(init.body)]); return { ok: status === 200, status, json: async () => ({ ok: true }) }; };
  const okW = await visitWrite(acts[0], send(200)), goneW = await visitWrite(acts[3], send(409)), failW = await visitWrite(acts[1], send(502));
  ck("  ...a press goes to the add-on's visit door with the card's key and the option, nothing else; refused, the card says why",
     sent.length === 3 && sent[0][0].endsWith("visit-press") && J(sent[0][1]) === J({ key: "visit:example-1", command: "done" })
     && sent[1][1].command === "need_help" && okW.done && okW.note === null && !goneW.done && goneW.note === "No Longer Available"
     && !failW.done && failW.note === "Send Failed, Retry" && visitWrite({ ...acts[0], step: { kind: "help" } }, send(200)) === null, [sent, okW, goneW, failW]);
}
// UI scan, 2026-11-10 (the rules: "the same name and the same Status everywhere"): over the villa an alert's notice was
// a bell, its title and a line in the app's accent, an alarm and a doorbell alike; it is its Cockpit card's head now
{
  const { cardOfMessage } = await import("@/messages/messagesModel");
  const { parseAnnouncement } = await import("@/messages/announcements");
  const { AnnouncementNoticeView } = await import("@/components/hud/AnnouncementNotice");
  const { AttentionCard } = await import("@/components/cockpit/IssueCard");
  const { setVillaTimeZone } = await import("@/utils/villaClock");
  setVillaTimeZone("Etc/GMT-8");
  const told = parseVestaMessage({ seq: 80, at: "2026-11-10T14:05:00+08:00", key: "incident:91", title: "#91-P2 (new)", to: "FM",
    body: "Stopped for 20min", status: ["⚠️ New alert"], stage: "new" });
  const line = (key, extra = {}) => ({ key, text: "", story: [], closing: null, actions: [], records: [], asked: null,
    openedAt: "2026-11-10T14:05:00+08:00", ...extra });
  const alertLead = { sources: ["alert"], severities: ["danger"] };
  const issue = card("device:pump", { title: "Device pump", tone: "danger", lead: alertLead,
    lines: [line("alert", { alertNumber: 91, own: alertLead })] });
  const of = (a, open = [issue]) => cardOfMessage(a, { open, watched: [], announcements: [] });
  const its = of(told);
  ck("VESTA's message of an alert an open issue holds: that issue's card, as told",
     its?.title === "Device pump" && its.lines.length === 1 && its.lines[0].told === told && its.lines[0].alertLabel === "#91-P2", its);
  ck("  ...a message no issue holds yet, and a ring: no card (a notification)",
     of(told, []) === null && of(ann(70, { key: "ring:1" })) === null);
  const visit = parseAnnouncement({ seq: 81, at: "2026-11-10T07:10:23+08:00", key: "visit:example-2",
    message: "<b>Activity while the villa is empty</b>\nTo: Owner\n<blockquote>Seen at Parking, 07:09</blockquote>\n\nStatus:\n<blockquote><i>⚠️ New alert, Monitored until 07:39</i></blockquote>" });
  ck("  ...the villa's own alert: its card", of(visit, [])?.key === "villa:visit:example-2", of(visit, []));
  const notice = draw(h(AnnouncementNoticeView, { announcement: told, card: its }));
  const cardHtml = draw(h(AttentionCard, { card: its, onOpenEntity() {} }));
  const strip = (html) => inside(html, "fm-record-strip");
  ck("its notice is its card's head: the very strip (its icon, #91-P2, its device, its time)",
     strip(notice) !== "" && strip(notice) === strip(cardHtml) && /#91-P2[\s\S]*Device pump[\s\S]*10\/11\/2026 14:05/.test(strip(notice)), [strip(notice), strip(cardHtml)]);
  ck("  ...then its state first, as its card's first line says it, and the first of its words",
     text(inside(notice, "fm-record-state")) === "|New alert| · Stopped for 20min|"
     && text(inside(cardHtml, "fm-record-state")).startsWith("|New alert|"), [text(inside(notice, "fm-record-state")), text(inside(cardHtml, "fm-record-state"))]);
  ck("  ...in its strip's colour (red: act now), no bell; its ✕ kept",
     hasClass(notice, "vesta-notice", "strip-danger") && notice.includes("--tone:var(--strip)") && !notice.includes("lucide-bell")
     && notice.includes('aria-label="Dismiss"'), notice);
  // one problem of a card of several: the alert's own head, never "2 problems"
  const two = card("device:pump", { title: "Device pump", tone: "danger", lead: alertLead,
    status: [{ text: "Unavailable", tone: "tone-quiet" }],
    lines: [line("alert", { alertNumber: 91, own: alertLead }),
      line("night", { text: "Runs too long", own: { sources: ["night"], severities: ["warn"] } })] });
  const one = of(told, [two]);
  const noticeOfTwo = draw(h(AnnouncementNoticeView, { announcement: told, card: one }));
  ck("  ...the alert of a device with another problem: its own state and colour, not \"2 problems\"",
     one?.lines.length === 1 && text(inside(noticeOfTwo, "fm-record-state")) === "|New alert| · Stopped for 20min|"
     && hasClass(noticeOfTwo, "vesta-notice", "strip-danger"), noticeOfTwo);
  // a reminder on a ticket someone took on: the state is the ticket's, the words say what changed
  const reminded = parseVestaMessage({ seq: 82, at: "2026-11-10T14:25:00+08:00", key: "incident:91", title: "#91-P2 (existing)", to: "FM",
    body: "Stopped for 20min", status: ["- Alert sent 14:05", "⏰ Reminder sent 14:25"], stage: "existing" });
  const stepNotice = draw(h(AnnouncementNoticeView, { announcement: reminded, card: of(reminded), step: true }));
  ck("  ...a later step of it says the same head again (a rewrite never falls back to the bell)",
     strip(stepNotice).includes("#91-P2") && !stepNotice.includes("lucide-bell"), stepNotice);
  const ring = ann(71, { title: "🔔 Visitor", text: "At the door" });
  const ringNotice = draw(h(AnnouncementNoticeView, { announcement: ring, card: of(ring) }));
  ck("  ...a ring keeps the bell, its title and its line in the app's accent",
     ringNotice.includes("🔔 Visitor · At the door") && ringNotice.includes("--tone:var(--accent)") && ringNotice.includes("lucide-bell")
     && !ringNotice.includes("fm-record-strip"), ringNotice);
}


// architecture review of 2026-11-07, card 4 (owner-approved): ONE tablet card whoever tells the visit. The villa's card
// was rebuilt from its message's text and drawn apart from VESTA's, so each field VESTA's card gained (its name, its
// time, its state, its pill, its buttons) was copied over by hand. The villa now sends the card's facts (`card`), and
// both are drawn by one builder: the same visit told by the villa and by VESTA is the same card, apart from the chip
// (the villa numbers no alert) and the buttons
{
  const { groupAttention } = await import("@/config/attention");
  const { cockpitCard } = await import("@/config/cockpitCard");
  const { parseAnnouncement } = await import("@/messages/announcements");
  const { AttentionCard } = await import("@/components/cockpit/IssueCard");
  const since = "2026-11-07T07:09:59+08:00", until = "2026-11-07T07:40:23+08:00", at = "2026-11-07T07:10:23+08:00";
  const title = "TEST: Test door opened while the villa is empty", lines = ["Seen at Parking, 07:09", "Test door opened, 07:10"];
  const photos = [{ id: `${"a".repeat(32)}.jpg`, label: "Camera 1", at }, { id: `${"b".repeat(32)}.jpg`, label: "Camera 2", at }];
  const facts = { title, stage: "new", status: "⚠️ New alert", since, until, lines, room: "Hall" };
  // the villa's message as today's blueprint writes it, its facts beside it (the text says other words: the facts win)
  const villa = parseAnnouncement({ seq: 80, at, key: "visit:example-2", device: "Test door", entity_id: "binary_sensor.example_door",
    record: "sensor.example_visit", photos, card: facts,
    message: `<b>Old words</b>\nTo: Owner &amp; FM\n<blockquote>Old line, 06:00</blockquote>\n\nStatus:\n<blockquote><i>⚠️ Old state, monitoring until 06:30</i></blockquote>` });
  const vesta = parseVestaMessage({ seq: 81, at, key: "incident:148", title: "#148-P1 (new)", to: "Owner & FM", lead: title, body: "",
    status: [...lines, "⚠️ New alert"], stage: "new", photos, buttons: [{ label: "Done", kind: "done", id: "148" }] });
  const [g] = groupAttention([{ id: "fault:v148", kind: "fault", title: "Test door", detail: "Fault", entityId: "binary_sensor.example_door",
    ticketId: "v148", stage: "fault", source: "alert", check: "minutes", openedAt: since, monitoredUntil: until, alertNumber: 148,
    alertLabel: "#148-P1", device: { key: "binary_sensor.example_door", label: "Test door", room: "Hall" } }]);
  const byVilla = messagesView({ open: [], watched: [], announcements: [villa], filter: "visits", selected: null }).visits[0].card;
  const byVesta = messagesView({ open: [cockpitCard(g, { checkMinutes: 5, nightlyAt: "02:00" })], watched: [], announcements: [vesta],
    filter: "issues", selected: null }).issues[0].card;
  // what the owner sees, drawn; the chip (the strip's alert name) taken out
  const face = (card) => draw(h(AttentionCard, { card: { ...card, lines: card.lines.map((l) => ({ ...l, alertLabel: undefined })) }, onOpenEntity: () => {} }));
  ck("the same visit told by the villa (its facts) and by VESTA: the same card drawn, apart from the chip and the buttons",
     face(byVilla) === face(byVesta) && face(byVilla).includes("New alert") && !face(byVilla).includes("Hall · To:")
     && face(byVilla).includes("Test door opened, 07:10") && face(byVilla).includes(title), [face(byVilla), face(byVesta)]);
  ck("  ...the chip VESTA's only; the buttons each its own (the villa's four, VESTA's for its record)",
     draw(h(AttentionCard, { card: byVesta, onOpenEntity: () => {} })).includes("#148-P1")
     && !draw(h(AttentionCard, { card: byVilla, onOpenEntity: () => {} })).includes("#148")
     && byVilla.lines[0].actions.map((a) => a.step.kind).join() === "visit,visit,visit,visit", byVilla.lines[0].actions);
  ck("  ...the villa's facts drawn, never its text cut apart: its old words, line and state nowhere",
     !/Old words|Old line|Old state|06:30/.test(face(byVilla)) && byVilla.nextCheck.pill === byVesta.nextCheck.pill, face(byVilla));
  // a message with no facts (kept before, or today's blueprint until the new one is saved): its text read, as before
  const { villaFields } = await import("@/messages/messagesModel");
  const noFacts = { ...villa, card: undefined };
  const read = villaFields(noFacts);
  ck("  ...a message with no facts: read from its text (the earlier checks draw such cards), its monitoring time a moment",
     read.title === "Old words" && read.status === "⚠️ Old state" && read.lines.join() === "Old line, 06:00"
     && read.stage === "new" && Date.parse(read.until) > Date.parse(at), read);
}
done("✅ the Messages model: what the tab lists, its counts and the card open");
