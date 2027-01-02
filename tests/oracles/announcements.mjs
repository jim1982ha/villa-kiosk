// The villa's announcements on the tablet (ticket 13 of "One inbox", owner 2026-10-28): what the add-on keeps is read
// into its parts — never shown as HTML — and each one kept after the page opened is a notice, once; a reload does not
// announce the last ring again. Texts in the shape the villa's layout writes (custom_templates/vesta_message.jinja's
// own example and a ring), with placeholder words.
import { readFileSync } from "node:fs";
import { h, draw, React } from "../consistency/screen.mjs";
import { ck, done, hasClass } from "../consistency/check.mjs";
import { parseTsx, elements, propText } from "../consistency/jsx.mjs";
const { readLayout, parseAnnouncement, parseVestaMessage, ANNOUNCEMENT_NOTICE_MS, noticeFor, pressOf, PRESS_SAID, titleSentences,
  photoCaption, photoOrder } = await import("@/messages/announcements");
const { setVillaTimeZone } = await import("@/utils/villaClock");
setVillaTimeZone("UTC");   // the photos' times below are written in the villa's zone: one fixed here
const { AnnouncementContent } = await import("@/components/messages/AnnouncementContent");
const { watchFeed } = await import("@/messages/feed");
const { afterRead, announcementWords } = await import("@/messages/messagesModel");
const { pressesOf } = await import("@/messages/presses");
const { AnnouncementNoticeView } = await import("@/components/hud/AnnouncementNotice");
const { noticeTime } = await import("@/components/hud/Notice");
const src = (f) => readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8");

console.log("  an announcement read into its parts:");
const alert = "<b>🔥 Mains phase overload</b>\nTo: Owner\n<blockquote>Phase C 4450 W</blockquote>\n\nStatus:\n"
  + "<blockquote><i>⚠️ New alert</i></blockquote>";
ck("the layout: title, who it is for, what it says, its bottom line",
   JSON.stringify(readLayout(alert)) === JSON.stringify(
     { title: "🔥 Mains phase overload", to: "Owner", text: "Phase C 4450 W", status: "⚠️ New alert" }), readLayout(alert));
const ring = "<b>🔔 Visitor at Gate A</b>\nTo: Owner &amp; FM\n<blockquote>Someone is at the door.</blockquote>";
ck("  ...without a bottom line, and its escaped & read back", JSON.stringify(readLayout(ring)) === JSON.stringify(
  { title: "🔔 Visitor at Gate A", to: "Owner & FM", text: "Someone is at the door.", status: "" }), readLayout(ring));
// owner, 2027-01-02: no role in a title, the recipients in the bottom line; messages kept from before read the same
const sent = (title, last) => `<b>${title}</b>\n<blockquote>Phase C 4450 W</blockquote>` + (last ? `\n<blockquote><i>${last}</i></blockquote>` : "");
for (const [what, message, want] of [
  ["a shared alert", sent("🔥 Mains phase overload", "⚠️ New alert (Owner and FM)"), ["Owner and FM", "⚠️ New alert"]],
  ["one role's alert", sent("🔥 Mains phase overload", "⚠️ New alert"), ["", "⚠️ New alert"]],
  ["a person's act, its recipients before the full stop", sent("🔥 Mains phase overload, Closed", "✅ Done on Telegram at 07:12 by Jm (Owner and FM)."),
    ["Owner and FM", "✅ Done on Telegram at 07:12 by Jm."]],
  ["no bottom line of its own", sent("🔥 Mains phase overload", "Recipients: Owner and FM"), ["Owner and FM", ""]],
  ["one kept from before, its roles in its title", sent("🔥 Mains phase overload, Owner &amp; FM", "⚠️ New alert"), ["Owner & FM", "⚠️ New alert"]],
  ["one kept from before, over", sent("🔥 Mains phase overload, Owner &amp; FM (closed)", "✅ Done on Telegram at 07:12 (Owner)."),
    ["Owner & FM", "✅ Done on Telegram at 07:12 (Owner)."]],
]) {
  const r = readLayout(message);
  ck(`  ...${what}: the title alone, whom, its bottom line`, r.title === "🔥 Mains phase overload" && r.text === "Phase C 4450 W"
    && r.to === want[0] && r.status === want[1], r);
}
const tags = "<b>A &lt;b&gt; title</b>\nTo: Owner\n<blockquote><a href=\"x\">link</a> &#8364;5</blockquote>";
ck("  ...a tag inside is dropped and an escaped one stays words (it is never drawn as HTML)",
   readLayout(tags).title === "A <b> title" && readLayout(tags).text === "link €5", readLayout(tags));
ck("  ...plain text (the layout missing): its first line is the title",
   JSON.stringify(readLayout("Water leak\nUnder the sink")) === JSON.stringify(
     { title: "Water leak", to: "", text: "Under the sink", status: "" }), readLayout("Water leak\nUnder the sink"));
ck("a stored record becomes an announcement; one this build cannot read is left out",
   parseAnnouncement({ seq: 3, at: "2026-10-28T10:00:00+00:00", message: ring })?.title === "🔔 Visitor at Gate A"
   && parseAnnouncement({ seq: "3", message: ring }) === null && parseAnnouncement({ seq: 3, message: "  " }) === null
   && parseAnnouncement(null) === null);

console.log("\n  each one kept after the page opened is shown once:");
const a = (seq) => ({ seq, at: "", title: `T${seq}`, to: "", text: "", status: "", photos: [], key: null, buttons: [] });
const answers = [{ items: [a(1), a(2)], last: 2, kept: [1, 2] }, null, { items: [a(3)], last: 3 }, { items: [], last: 3 },
  { items: [a(4), a(5)], last: 5 }, { items: [], last: 1 }, { items: [a(2)], last: 2 }];
const asked = [];
const shown = [];
const stop = new AbortController();
const pauses = [];
const reads = [];
const keptSaid = [];
// the add-on's feed, watched as every feed is (messages/feed, review Q 4): what is NEW is a read that is not a baseline
await watchFeed(async (after) => {
  asked.push(after);
  if (!answers.length) { stop.abort(); return null; }
  return answers.shift();
}, (items, full, _first, kept) => {
  reads.push([full, items.map((x) => x.seq)]);
  keptSaid.push(kept ?? null);
  const { arrived } = afterRead([], items, full);
  if (arrived.length) shown.push(arrived.map((x) => x.announcement.seq));
}, stop.signal, async (ms) => { pauses.push(ms); });
ck("each read hands on what the add-on says it keeps", JSON.stringify(keptSaid[0]) === "[1,2]" && keptSaid[1] === null, keptSaid);
ck("the first read is the baseline (nothing shown); then each read asks for what came after the last",
   JSON.stringify(asked) === JSON.stringify([null, 2, null, 3, 3, 5, null, 2]), asked);
ck("  ...what arrived is shown, together when it came together; nothing when nothing came",
   JSON.stringify(shown) === JSON.stringify([[4, 5]]), shown);
ck("  ...a store started again (a reinstall: its count went back) is read again whole, at once, as a new baseline:"
   + " what it holds is listed, nothing of it shown as news", asked[6] === null && pauses.length === 1, { asked, pauses });
ck("  ...an unreachable add-on (or a read a sleeping tablet left open) is asked again after a pause, and what came"
   + " meanwhile is not shown: the next read is a new baseline", pauses.length === 1 && pauses[0] > 0 && asked[2] === null
   && !shown.flat().includes(3), { pauses, asked, shown });
ck("every read also reaches the page's list (the Cockpit's Notifications): all the add-on keeps on a baseline,"
   + " only what came after on the others; a store started again is read whole",
   JSON.stringify(reads) === JSON.stringify([[true, [1, 2]], [true, [3]], [false, []], [false, [4, 5]], [true, [2]]]), reads);

console.log("\n  a rewrite is known from what the page held (review Q 1):");
const ringA = { ...a(7), key: "run-1", title: "🔔 Visitor", status: "⚠️ New alert" };
const answered = { ...a(8), key: "run-1", title: "🔔 Visitor", status: "🔕 Not opened: nobody answered within 2min." };
const baseline = afterRead([], [a(6), ringA], true);
const then = afterRead(baseline.kept, [answered], false);
ck("a ring read in a baseline (a reload, a wake-up), then its rewrite: a rewrite, so it never takes the screen",
   baseline.arrived.length === 0 && then.arrived.length === 1 && then.arrived[0].announcement.seq === 8
   && then.arrived[0].rewrite === true && then.kept.map((x) => x.seq).join() === "6,8", then);
ck("  ...a baseline is what the add-on keeps now: what the page held before is replaced (a store that started again)",
   afterRead([a(1), a(2)], [a(3)], true).kept.map((x) => x.seq).join() === "3");
ck("  ...what the add-on no longer keeps (below the first number it still keeps) goes from the page (review Q round 2)",
   afterRead([a(1), a(2), a(3)], [a(4)], false, 3).kept.map((x) => x.seq).join() === "3,4"
   && afterRead([a(1), a(2)], [], false, 0).kept.length === 2);
ck("  ...one erased (held, then the superadmin code; owner 2026-10-29) goes too: the page keeps only what the add-on names",
   afterRead([a(1), a(2), a(3)], [a(4)], false, 0, [1, 3, 4]).kept.map((x) => x.seq).join() === "1,3,4"
   && afterRead([a(1), a(2)], [], false, 0, null).kept.length === 2);
ck("  ...a new ring (no key held) is not; every one of a read arrives, oldest first (one in a read with another is shown)",
   afterRead(baseline.kept, [{ ...a(9), key: "run-2" }], false).arrived[0]?.rewrite === false
   && afterRead([], [a(10), a(12), a(11)], false).arrived.map((x) => x.announcement.seq).join() === "10,11,12");
// VESTA's card, as the add-on keeps it: a step that rang, then one that did not (owner, 2026-11-08, visit #154)
const card = (seq, status, more = {}) => parseVestaMessage({ seq, key: "incident:154", title: "#154-P1", status: [status], ...more });
const rang = afterRead([], [card(20, "⚠️ New alert")], true).kept;
ck("VESTA's card at a step that rang pops up; at a quiet step (an escalation, a repeat) it changes but pops nothing up",
   afterRead(rang, [card(21, "Reminder sent 09:00")], false).arrived.length === 1
   && afterRead(rang, [card(22, "Escalation sent 09:30", { quiet: true })], false).arrived.length === 0
   && afterRead(rang, [card(22, "Escalation sent 09:30", { quiet: true })], false).kept.map((x) => x.seq).join() === "22"
   && card(23, "x", { quiet: "yes" })?.quiet === undefined);
const notice = src("components/hud/AnnouncementNotice.tsx");
ck("  ...the notice sends each to the notice model and keeps no memory of its own",
   /for \(const \{ announcement, rewrite \} of fresh\?\.arrived \?\? \[\]\)/.test(notice)
   && /useReducer\(noticeStep, NO_NOTICE\)/.test(notice) && !/seenKeys|useRef\(new Set/.test(notice));

{
  const { fetchFeed } = await import("@/messages/feed");
  const saved = globalThis.fetch;
  globalThis.window = globalThis.window ?? { location: { pathname: "/" } };
  globalThis.fetch = async () => new Response(JSON.stringify({ announcements: [{ seq: 4, message: "<b>R</b>" }, { seq: "x" }], last: 4, first: 3, kept: [3, 4] }));
  const got = await fetchFeed("announcements", "announcements", parseAnnouncement, null, new AbortController().signal);
  globalThis.fetch = async () => new Response(JSON.stringify({ announcements: [], last: 4, first: 3 }));
  const older = await fetchFeed("announcements", "announcements", parseAnnouncement, null, new AbortController().signal);
  globalThis.fetch = saved;
  ck("a read carries the first number still kept and every one kept, and leaves out a record it cannot read",
     got?.first === 3 && got.last === 4 && got.items.map((x) => x.seq).join() === "4" && got.kept?.join() === "3,4", got);
  ck("  ...an add-on that does not name what it keeps: nothing dropped for it", older?.kept === null, older);
  const { eraseMessage } = await import("@/messages/announcements");
  const sent = [];
  const send = async (url, init) => { sent.push([url, init.method, init.body]); return { ok: true, status: 200 }; };
  const ok = await eraseMessage({ ...a(7), feed: "vesta" }, "tok", send);
  await eraseMessage(a(5), "tok2", send);
  ck("an erase names the message's feed and number with its one-shot authorisation",
     ok === null && JSON.stringify(sent) === JSON.stringify([
       ["/message-erase", "POST", JSON.stringify({ feed: "vesta", seq: 7, elevation: "tok" })],
       ["/message-erase", "POST", JSON.stringify({ feed: "villa", seq: 5, elevation: "tok2" })]]), sent);
  const no = await eraseMessage(a(5), "tok3", async () => ({ ok: false, status: 403, json: async () => ({ error: "Only the owner may delete." }) }));
  const off = await eraseMessage(a(5), "tok4", async () => { throw new TypeError("Failed to fetch"); });
  const down = await eraseMessage(a(5), "tok5", async () => ({ ok: false, status: 502 }));
  const gone = await eraseMessage(a(5), "tok6", async () => ({ ok: false, status: 404, json: async () => ({ error: "This message is no longer available." }) }));
  ck("  ...one already gone is done, never \"could not be reached\" (owner, 2026-12-18)", gone === null, gone);
  ck("  ...one that did not happen answers with its line (it answered nobody): the server's no, or out of reach",
     no === "Change rejected by the server: Only the owner may delete."
     && off === "Not deleted: server not responding, no change was made. Retry." && down === off, { no, off, down });
  const tab = src("components/cockpit/MessagesTab.tsx");
  ck("  ...a notification's and a report's card are held to erase them, as every record (RecordCard `erase`), the code asked first (never a button)",
     /erase=\{\{ title: "Delete Message", detail: a\.title, writes: erases\.length, run:/.test(tab) && /eraseMessage\(m, token, backendFetch\)/.test(tab)
     && !/useSuperadminDelete/.test(tab));
  const ctx = src("messages/AnnouncementsContext.tsx");
  ck("  ...and the page's watch hands what is kept to the merge", /\(items, full, first, kept, _got, missed\) =>/.test(ctx)
     && /feedAfter\(s, items, full, first, kept, missed\)/.test(ctx) && /afterRead\(s\.kept, items, full, first, kept\)/.test(ctx));
}
const settingsSrc = src("components/settings/MessagesSettings.tsx");
ck("\"Full-Screen Announcements\" offers the titles of the villa's own announcements the page holds (never VESTA's cards), never a read of its own",
   /const \{ villa: kept, loaded \} = useAnnouncements\(\);/.test(settingsSrc) && !/fetchAnnouncements/.test(settingsSrc));

console.log("\n  what is on screen, announcement by announcement (owner, 2026-10-29: every notice its few seconds, none replacing another):");
{
  const { noticeStep, NO_NOTICE, NOTICES_SHOWN } = await import("@/messages/noticeModel");
  const S = { fullScreen: [{ title: "🔔 Visitor at Gate A", seconds: 60 }], ringsFullScreen: true };
  const go = (state, ...events) => events.reduce(noticeStep, state);
  const arrive = (x, rewrite = false, settings = S) => ({ type: "arrived", announcement: x, rewrite, settings });
  const seqs = (st) => st.shown.map((x) => x.announcement.seq).join();
  const ringB = { ...a(40), key: "ring-b", title: "🔔 Visitor at Gate B", buttons: [{ label: "Unlock", command: "/u" }] };
  const power = { ...a(41), title: "⚡ Power dropped", status: "⚠️ New alert" };
  let st = go(NO_NOTICE, arrive(ringB), arrive(power));
  ck("a ring offering Unlock and another arriving after it are BOTH shown, each for the one notice time (10s)",
     seqs(st) === "40,41" && st.shown.every((x) => noticeFor(x.announcement, S).noticeMs === noticeTime("passes")), st);
  st = go(st, { type: "dismissed", id: "40" });
  ck("  ...the ring's time over, it goes (its card keeps the Unlock in the Inbox); the other is still there",
     seqs(st) === "41", st);
  st = go(NO_NOTICE, arrive(ringB), arrive({ ...ringB, seq: 42, buttons: [], status: "✅ Opened at 14:05" }, true));
  ck("  ...a rewrite (answered) takes its place, for its own time", seqs(st) === "42" && st.steps.includes("42"), st);
  const ringA = { ...a(50), key: "ring-a", title: "🔔 Visitor at Gate A", buttons: [{ label: "Unlock", command: "/u" }] };
  st = go(NO_NOTICE, arrive(ringA), arrive(power));
  ck("a picked ring takes the whole screen for its own seconds; another arriving shows its notice, the screen stays the ring's",
     st.full?.announcement.seq === 50 && st.full.ms === 60_000 && seqs(st) === "41", st);
  st = go(st, { type: "fullEnded" });
  ck("  ...its time over (or Close, or this tablet's switch off), it goes: no notice after it", st.full === null && seqs(st) === "41", st);
  ck("  ...not on a tablet that does not let rings take the screen, nor for its rewrite",
     go(NO_NOTICE, arrive(ringA, false, { ...S, ringsFullScreen: false })).full === null
     && go(NO_NOTICE, arrive(ringA, true)).full === null);
  const burst = Array.from({ length: NOTICES_SHOWN + 2 }, (_, k) => arrive({ ...power, seq: 60 + k }));
  ck(`  ...a burst shows its newest ${NOTICES_SHOWN}, never a wall over the map; ✕ or its time ends one, never another`,
     seqs(go(NO_NOTICE, ...burst)).split(",").length === NOTICES_SHOWN
     && seqs(go(NO_NOTICE, arrive(ringB), arrive(power), { type: "dismissed", id: "40" })) === "41");
}

console.log("\n  one record of presses for the page (review Q 2):");
{
  const sent = [];
  let answer;
  const presses = pressesOf((rec, command) => { sent.push([rec.key, command]); return new Promise((r) => { answer = r; }); });
  const ring = { ...a(20), key: "run-9", buttons: [{ label: "Unlock", command: "/unlock" }] };
  let told = 0;
  presses.subscribe(() => { told += 1; });
  presses.press(ring, "/unlock");                                   // pressed on the notice
  const notice1 = presses.get(ring), messages1 = presses.get({ ...ring });   // read by the notice and by Messages
  presses.press({ ...ring }, "/unlock");                            // pressed again in Messages while it is sent
  answer("sent");
  await new Promise((r) => setTimeout(r, 0));
  ck("pressed on one screen, every screen shows it: one send, the same outcome", sent.length === 1
     && notice1 === messages1 && notice1["/unlock"] === "sending" && presses.get(ring)["/unlock"] === "sent" && told >= 2,
     { sent, state: presses.get(ring) });
  presses.press(ring, "/unlock");
  ck("  ...a button already sent is not sent again", sent.length === 1, sent);
  const failing = pressesOf(async () => "failed");
  const other = { ...ring, seq: 21 };
  failing.press(other, "/unlock");
  await new Promise((r) => setTimeout(r, 0));
  ck("  ...one that failed may be pressed again; a rewrite (a new number) starts afresh",
     failing.get(other)["/unlock"] === "failed" && Object.keys(presses.get({ ...ring, seq: 22 })).length === 0);
  // architecture review, 2026-10-30: VESTA's card, pressed, then redrawn under a new number with the same step
  const card = { seq: 5, key: "thread:ap1", feed: "vesta", status: "Waiting for approval", buttons: [] };
  const sentCard = pressesOf(async () => "sent");
  sentCard.press(card, "a:ap1:y");
  await new Promise((r) => setTimeout(r, 0));
  ck("  ...VESTA's card keeps its press through a quiet rewrite (same step, new number); a new step starts afresh",
     sentCard.get({ ...card, seq: 6 })["a:ap1:y"] === "sent"
     && Object.keys(sentCard.get({ ...card, seq: 7, status: "Approved" })).length === 0);
}

// ⚠️ ONE BUTTON ROW, ONE ROW OF PHOTOS, ON EVERY SCREEN (owner, 2026-10-29: "DRY, centralising all the configuration and
// layout"; rules "One card, every case"). Drawn by value over the pretend villa (tests/consistency/villa.mjs: a visit at
// the gate with two photos and its Unlock, VESTA's card of the gate's alert #212 with its photo and Done · Need help,
// VESTA asking an approval, a conversation whose answer carries a photo and Continue), as the owner, the facility
// manager and a guest: the notice, the Inbox, the conversation and the Cockpit's issue show each record's same buttons
// and photos, and a press made anywhere on the page is seen on every one of them (architecture review round 3,
// 2026-12-06: these were source-text pins, as no screen could be opened with an inbox).
console.log("\n  every screen shows a record's same buttons and photos, for every profile:");
{
  const { pretendVilla } = await import("../consistency/villa.mjs");
  const { drawAs, inside } = await import("../consistency/screen.mjs");
  const { OneNotice } = await import("@/components/hud/AnnouncementNotice");
  const { default: MessagesTab } = await import("@/components/cockpit/MessagesTab");
  const { default: VestaWindow } = await import("@/components/messages/VestaThread");
  const { default: TicketsTab } = await import("@/components/fm/TicketsTab");
  const { useAnnouncementPress } = await import("@/messages/AnnouncementsContext");
  const { pressableOf } = await import("@/messages/conversation");
  const { doorsFor } = await import("@/auth/doors");
  const J = JSON.stringify;
  const { messages, conversation } = await pretendVilla();
  const [visit] = messages.villa.items, [alert, approval] = messages.vesta.items, answer = conversation.read.items[1];
  const notice = (rec) => h(OneNotice, { announcement: rec, onDismiss: () => {}, step: false, card: null });
  const inbox = (role, start) => h(MessagesTab, { onOpenEntity() {}, doors: doorsFor(role, true), onRaiseTicket() {},
    onEditTicket() {}, onReportProblem() {}, landing: { tab: "messages", filter: start, asked: 1 }, onLanded() {} });
  const thread = h(VestaWindow, { onClose() {}, canOpenPage: true });
  /** A press made by the page's one record (useAnnouncementPress), drawn before the screens that read it. */
  const Press = ({ record, command }) => { useAnnouncementPress(record).press(command); return null; };
  /** A screen's buttons in the one row: each label, and whether it is held while its press is sent. */
  const buttons = (html) => [...html.matchAll(/<button[^>]*class="[^"]*\bvesta-notice-action\b[^"]*"([^>]*)>([^<]*)<\/button>/g)]
    .map((m) => m[2] + (/disabled=""/.test(m[1]) ? " (sending)" : ""));
  /** A screen's photos in the one row: each tile's photo, opened full size by its button. */
  const photos = (html) => [...html.matchAll(/<figure class="photo-tile[^"]*"><button type="button" class="photo-tile-open"[^>]*><img src="\/announcement-photo\/([0-9a-f]{32}\.jpg)" alt=""\/><\/button>/g)]
    .map((m) => m[1]);
  /** The Inbox's card that names `title` (each card its own `messages-card`). */
  const cardOf = (html, title) => html.split('<div class="messages-card">').slice(1).find((c) => c.includes(title)) ?? "";
  for (const role of ["owner", "ops", "guest"]) {
    console.log(`    as ${role}:`);
    const acts = role !== "guest";
    const notes = await drawAs(role, inbox(role, "notifications"));
    const issues = await drawAs(role, inbox(role, "issues"));
    // the gate's visit is listed under Visits alone (owner, 2026-12-14)
    const visits = await drawAs(role, inbox(role, "visits"));
    const visitNotice = await drawAs(role, notice(visit)), approvalNotice = await drawAs(role, notice(approval));
    const alertNotice = await drawAs(role, notice(alert));
    // #212's fault is a ticket in progress: its one card is the Tickets tab's (owner, 2026-12-14), VESTA's card inside it
    const tickets = acts ? await drawAs(role, h(TicketsTab, { onOpenEntity() {}, deviceOptions: [] })) : "";
    ck("    the gate's visit: its Unlock on the notice and on its Inbox card alike, for every profile",
       J(buttons(visitNotice)) === J(["🔓 Unlock"]) && J(buttons(cardOf(visits, "Visitor at the gate"))) === J(["🔓 Unlock"])
       && cardOf(notes, "Visitor at the gate") === "",
       [buttons(visitNotice), buttons(cardOf(visits, "Visitor at the gate"))]);
    ck("      ...its two photos on its notice, in the one row, in order", J(photos(visitNotice)) === J(visit.photos.map((x) => x.id)), photos(visitNotice));
    ck(`    VESTA's approval: ${acts ? "Approve · Refuse" : "no button (a guest acts on nothing)"} on the notice and on its Inbox card alike`,
       J(buttons(approvalNotice)) === J(acts ? ["Approve", "Refuse"] : []) && J(buttons(cardOf(notes, approval.title))) === J(buttons(approvalNotice)),
       [buttons(approvalNotice), buttons(cardOf(notes, approval.title))]);
    // ...a Guest has no Tickets tab: its alert an ordinary card under Notifications (owner, 2026-12-14, the recommended answer)
    ck(`    VESTA's alert #212: ${acts ? "Done · Need help" : "no button"} on its notice, its photo there ${acts ? "and in its ticket's card (Tickets), never in the Inbox" : "and its card under Notifications"}`,
       J(buttons(alertNotice)) === J(acts ? ["Done", "Need help"] : []) && J(photos(alertNotice)) === J(alert.photos.map((x) => x.id))
       && (!acts ? !!cardOf(notes, alert.title) && !cardOf(issues, alert.title) : (J(photos(inside(tickets, "messages-card-body"))) === J(photos(alertNotice))
         && !cardOf(issues, alert.title) && !cardOf(notes, alert.title))),
       [buttons(alertNotice), photos(alertNotice), photos(inside(tickets, "messages-card-body"))]);
    const talk = await drawAs(role, thread);
    ck("    the conversation: VESTA's answer with its photo and its Continue (it acts on nothing: every profile)",
       J(photos(talk)) === J(answer.photos) && J(buttons(talk)) === J(["Continue"]), [photos(talk), buttons(talk)]);
    // a press made on the page is the page's one record: every screen drawn after it shows it being sent
    const pressed = await drawAs(role, h(React.Fragment, null, h(Press, { record: visit, command: "/unlock" }),
      h(Press, { record: pressableOf(answer), command: answer.buttons[0].command }), notice(visit), inbox(role, "visits"),
      inbox(role, "notifications"), thread));
    ck("      ...Unlock pressed once: held while it is sent on the notice and on the Inbox card alike; Continue likewise in the conversation",
       J(buttons(pressed)) === J(["🔓 Unlock (sending)", "🔓 Unlock (sending)", ...(acts ? ["Approve", "Refuse"] : []), "Continue (sending)"]),
       buttons(pressed));
  }
}

console.log("\n  one wording on every screen (review Q 5):");
const statusOnly = { ...a(30), title: "Weekly siren test", status: "✅ Done at 10:00" };
ck("an announcement's line is the first of what it says, else its bottom line",
   announcementWords(statusOnly).line === "✅ Done at 10:00" && announcementWords({ ...statusOnly, text: "Sirens\nmore" }).line === "Sirens");
ck("  ...the notice says it so too (it showed the title alone)",
   draw(h(AnnouncementNoticeView, { announcement: statusOnly })).includes("Weekly siren test · ✅ Done at 10:00"));

console.log("\n  drawn as every notice, for 10s, in the villa view's column:");
const html = draw(h(AnnouncementNoticeView, { announcement: { ...a(1), title: "🔔 Visitor", text: "At the door\nmore" } }));
ck("the one notice, news tone, title then the first line of what it says",
   hasClass(html, "vesta-notice") && html.includes("--tone:var(--accent)")
   && html.includes("🔔 Visitor · At the door") && !html.includes("more"), html);
ck("  ...shown for 10s", ANNOUNCEMENT_NOTICE_MS === 10_000, ANNOUNCEMENT_NOTICE_MS);
globalThis.window = { location: { pathname: "/" } };   // the add-on's own address (no Ingress prefix)
const ringPhoto = [{ id: "x.jpg", label: "", at: "2026-11-06T18:30:05+00:00" }];
const photoHtml = draw(h(AnnouncementNoticeView, { announcement: { ...a(1), title: "🔔 Visitor", photos: ringPhoto } }));
// owner, 2026-10-28 (2.496.562): the pill's round ends around a photo read "pretty much wrong"; the photo keeps its size
// (its squared corners are every notice's now: tests/oracles/notices.mjs); a ring's one photo is a row of one
ck("  ...a ring's photo under its words (owner, 2026-11-19), served by the add-on, its time under it; none drawn without one",
   /<span class="vesta-notice-text">🔔 Visitor<div class="photo-row"><figure class="photo-tile"><button type="button" class="photo-tile-open"[^>]*><img src="\/announcement-photo\/x\.jpg" alt=""\/><\/button><figcaption>18:30<\/figcaption><\/figure><\/div><\/span>/.test(photoHtml)
   && !html.includes("<img") && !html.includes("photo-row"), photoHtml);

console.log("\n  what a record says about itself:");
// ("One visit, one story", owner 2026-11-06): a visit's every camera, each labelled camera + time, the strongest first
const ID = (c) => `${c.repeat(32)}.jpg`;
const visitPhotos = [
  { id: ID("a"), label: "Entrance lock", at: "2026-11-06T18:35:40+00:00" }, { id: ID("b"), label: "Parking", at: "2026-11-06T18:34:10+00:00" },
  { id: ID("c"), label: "Entrance left", at: "2026-11-06T18:34:47+00:00" }, { id: ID("d"), label: "Main door", at: "2026-11-06T18:35:41+00:00" }];
const rec = parseAnnouncement({ seq: 4, message: ring, key: "visit:v1", photos: visitPhotos });
ck("its photos, by the add-on's ids, in the record's order (the main one first), each with its camera and time",
   JSON.stringify(rec?.photos) === JSON.stringify(visitPhotos), rec);
const sly = parseAnnouncement({ seq: 5, message: ring, photos: [{ id: "../../options.json", label: "x", at: "" }, "x", null,
  { id: ID("e"), label: "  Gate  ", at: 5 }] });
ck("  ...a photo name that is not one of the add-on's ids is not drawn; a label trimmed, a time that is no text none",
   JSON.stringify(sly?.photos) === JSON.stringify([{ id: ID("e"), label: "Gate", at: "" }]), sly);
const legacy = parseAnnouncement({ seq: 6, message: ring, photo: ID("f") });
ck("  ...the single `photo` of an older record is never read here: the add-on hands every record on as `photos`",
   JSON.stringify(legacy?.photos) === "[]" && !("photo" in (legacy ?? {})), legacy);
const vesta = parseVestaMessage({ seq: 7, key: "incident:125", title: "#125-P1", photos: visitPhotos });
ck("  ...VESTA's card reads its photos the same way", JSON.stringify(vesta?.photos) === JSON.stringify(visitPhotos), vesta);
ck("a photo's words: its camera and its time, the time alone when no camera is named",
   photoCaption(visitPhotos[0]) === "Entrance lock · 18:35" && photoCaption({ id: ID("g"), label: "", at: "2026-11-06T18:30:05+00:00" }) === "18:30"
   && photoCaption({ id: ID("g"), label: "Gate", at: "" }) === "Gate", visitPhotos.map(photoCaption));
{
  const card = draw(h(AnnouncementContent, { announcement: { ...a(8), title: "Visit", photos: visitPhotos } }));
  const tiles = [...card.matchAll(/<figure class="photo-tile"><button type="button" class="photo-tile-open" aria-label="([^"]*)"><img src="\/announcement-photo\/([0-9a-f]{32}\.jpg)" alt=""\/><\/button><figcaption>([^<]*)<\/figcaption><\/figure>/g)]
    .map((m) => [m[1], m[2], m[3]]);
  ck("a visit's card draws its four photos in one row, in order, the main one first, each labelled camera + time, each a "
     + "button that opens it full size",
     card.includes('<div class="photo-row">') && JSON.stringify(tiles) === JSON.stringify([
       ["View Photo 1 of 4, Entrance lock · 18:35", ID("a"), "Entrance lock · 18:35"], ["View Photo 2 of 4, Parking · 18:34", ID("b"), "Parking · 18:34"],
       ["View Photo 3 of 4, Entrance left · 18:34", ID("c"), "Entrance left · 18:34"], ["View Photo 4 of 4, Main door · 18:35", ID("d"), "Main door · 18:35"]]),
     [tiles, card]);
  const one = draw(h(AnnouncementContent, { announcement: { ...a(9), title: "Ring", photos: [visitPhotos[1]] } }));
  // (ONE ROW ON EVERY SCREEN, the notice, the Inbox, the issue and the conversation alike: drawn over the pretend villa
  // above, "every screen shows a record's same buttons and photos")
  ck("  ...a ring's one photo: a row of one; none: no row", (one.match(/class="photo-tile"/g) ?? []).length === 1
     && !draw(h(AnnouncementContent, { announcement: { ...a(9), title: "Ring" } })).includes("photo-"), one);
  // the tap: the tile opens the one viewer, every photo of the row in it (its words under each), never a second viewer
  const row = parseTsx("components/messages/AnnouncementContent.tsx");
  const viewer = elements(row, "PhotoLightbox");
  const opens = elements(row, "button").map((b) => propText(b, "onClick")).filter((c) => /setViewing\(i\)/.test(c ?? ""));
  ck("  ...a tap opens the one full-size viewer (PhotoLightbox), the row's every photo in it with its words",
     viewer.length === 1 && propText(viewer[0], "photos") === "shown.map((p) => ({ src: announcementPhotoUrl(p.id), label: photoCaption(p) }))"
     && propText(viewer[0], "index") === "viewing" && opens.length === 1, [viewer.map((v) => propText(v, "photos")), opens]);
}
{
  // WORDS FIRST, ON EVERY CARD (owner, 2026-12-18): its words right under its state line, then its photos, then its
  // Status folded where it was
  const card = draw(h(AnnouncementContent, { announcement: { ...a(13), title: "Visit", text: "Activity while the villa is empty",
    photos: visitPhotos, story: ["- Alert sent 03:03"], status: "✅ Cleared" } }));
  const words = card.indexOf("Activity while the villa is empty"), photos = card.indexOf("photo-row"), status = card.indexOf("card-status-fold");
  ck("a card with words and photos draws its words, then its photos, then its Status",
     words >= 0 && words < photos && photos < status, card);
  // "WHAT TO DO" GONE FROM EVERY CARD (owner, 2026-12-18): a message stored before the Agent stopped writing it
  const old = "<b>#328-P1 Parking</b>\nTo: Owner\n<blockquote>Activity while the villa is empty\nWhat to do: Look at the camera before anything else.</blockquote>";
  const vestaOld = parseVestaMessage({ seq: 14, key: "incident:328", title: "#328-P1", lead: "Activity while the villa is empty",
    body: "What to do: Look at the camera before anything else." });
  ck("a message's \"What to do:\" line is left out of its words; its first line unchanged",
     readLayout(old).text === "Activity while the villa is empty" && vestaOld?.text === "Activity while the villa is empty"
     && readLayout("Water leak\nUnder the sink\nWhat to do: Close the valve.").text === "Under the sink"
     && !draw(h(AnnouncementContent, { announcement: { ...a(15), title: "X", text: "Kept" } })).includes("What to do"),
     [readLayout(old), vestaOld]);
}
{
  // THE STRONGEST STEP'S PHOTO LARGER (owner, 2026-11-07): flagged by the VESTA Agent, first and about twice a tile, the
  // others after it in time order; none flagged, or one photo alone: every tile alike, as recorded
  const flagged = [{ ...visitPhotos[2], strongest: true }, visitPhotos[0], visitPhotos[1], visitPhotos[3]];
  const read = parseAnnouncement({ seq: 10, message: ring, key: "visit:v2", photos: flagged });
  ck("the strongest step's flag is read with its photo (`strongest: true` only)",
     read?.photos[0]?.strongest === true && read.photos.slice(1).every((p) => !("strongest" in p))
     && !("strongest" in (parseAnnouncement({ seq: 11, message: ring, photos: [{ ...visitPhotos[0], strongest: "yes" }] })?.photos[0] ?? {})), read?.photos);
  const card = draw(h(AnnouncementContent, { announcement: { ...a(10), title: "Visit", photos: flagged } }));
  const tiles = [...card.matchAll(/<figure class="(photo-tile[^"]*)">.*?\/announcement-photo\/([0-9a-f]{32}\.jpg)/g)].map((m) => [m[1], m[2]]);
  ck("  ...its card draws it first, larger, the others in time order after it (Parking 18:34:10, Entrance lock, Main door)",
     JSON.stringify(tiles) === JSON.stringify([["photo-tile photo-tile-strongest", ID("c")], ["photo-tile", ID("b")],
       ["photo-tile", ID("a")], ["photo-tile", ID("d")]]), [tiles, card]);
  const later = photoOrder([visitPhotos[0], { ...visitPhotos[3], strongest: true }, visitPhotos[1]]);
  ck("  ...a flagged photo not first is put first", later.big && later.photos.map((p) => p.id).join() === [ID("d"), ID("b"), ID("a")].join());
  const zones = photoOrder([{ id: ID("m"), label: "Waterwall", at: "2026-11-20T12:18:30+08:00", strongest: true },
    { id: ID("p"), label: "Parking", at: "2026-11-20T04:20:12+00:00" }, { id: ID("s"), label: "Staircase", at: "2026-11-20T12:19:32+08:00" }]);
  ck("  ...in time order whatever zone a time is written in (owner, 2026-11-20, #204: Parking 12:20 before Staircase 12:19)",
     zones.photos.map((p) => p.id).join() === [ID("m"), ID("s"), ID("p")].join(), zones.photos.map((p) => p.label));
  const plain = photoOrder(visitPhotos);
  ck("  ...none flagged: the record's order, every tile alike; one photo alone, even flagged: as today",
     !plain.big && plain.photos.map((p) => p.id).join() === visitPhotos.map((p) => p.id).join()
     && !draw(h(AnnouncementContent, { announcement: { ...a(11), title: "Visit", photos: visitPhotos } })).includes("photo-tile-strongest")
     && !draw(h(AnnouncementContent, { announcement: { ...a(12), title: "Ring", photos: [{ ...visitPhotos[0], strongest: true }] } })).includes("photo-tile-strongest"),
     plain);
  const css = src("styles/08-shared.css");
  ck("  ...twice a tile, never wider than the card on a phone; the notice keeps its small tiles",
     /\.photo-tile-strongest \{ --tile-w: 248px; max-width: 100%; \}/.test(css)
     && /\.vesta-notice \.photo-tile, \.vesta-notice \.photo-tile-strongest \{ --tile-w: 88px; \}/.test(css), "08-shared.css");
}
ck("  ...in the column, before the passing notice (a motion notice never replaces a ring)",
   /<AnnouncementNotice( go=\{go\})? \/>\s*<AppNotice /.test(src("pages/Dashboard.tsx")));
{
  // owner, 2026-12-06: an alert's notice offered only its ✕; its Open opens its card where it lives (review of 2026-12-14:
  // messagesModel.caseHome, decided before moving). ⚠️ A TICKET'S ALERT (owner, 2026-12-14: a ticket lives in the Tickets
  // tab alone): over the pretend villa, the gate's alert #212 is a ticket in progress; its notice draws the ticket's card
  // head, and its Open lands on that ticket in the Tickets tab, never the Inbox, which no longer lists it
  const { pretendVilla } = await import("../consistency/villa.mjs");
  const { drawAs, inside } = await import("../consistency/screen.mjs");
  const { useAnnouncements } = await import("@/messages/AnnouncementsContext");
  const { OneNotice } = await import("@/components/hud/AnnouncementNotice");
  const { messages } = await pretendVilla();
  const [alert] = messages.vesta.items;
  const J = JSON.stringify;
  /** What the page gives the notice (AnnouncementNotice): its card and where its card lives. */
  const seenAs = async (role) => {
    let seen = null;
    const Read = () => { const { cardOf, homeOf } = useAnnouncements(); const card = cardOf(alert); seen = { card, home: card && homeOf({ message: alert }) }; return null; };
    await drawAs(role, h(Read));
    return seen;
  };
  const owner = await seenAs("owner");
  const drawn = owner?.card ? await drawAs("owner", h(OneNotice, { announcement: alert, onDismiss() {}, step: false, card: owner.card, home: owner.home, go() {} })) : "";
  ck("a ticket's alert: its notice is its ticket's card (its name and its alert's chip), its Open lands on the ticket see Tickets",
     owner?.card?.ticket === "t-212" && /#212-P2/.test(inside(drawn, "fm-record-strip")) && />Open<\/button>/.test(drawn)
     && J(owner.home) === J({ tab: "tickets", target: { kind: "ticket", id: "t-212" } }), { ticket: owner?.card?.ticket, home: owner?.home });
  // owner, 2026-12-14 (the recommended answer): a Guest has no Tickets tab: the alert is an ordinary message, a bell
  // notice with no Open, its card under Notifications where a link to it lands
  const guest = await seenAs("guest");
  ck("  ...for a Guest: a plain notice (no ticket's card, no Open)", guest !== null && guest.card === null, guest);
}

// the shared settings' empty defaults ("Full-screen announcements" empty), a tablet that allows full screen
const NONE_FULL = { fullScreen: [], ringsFullScreen: true };

console.log("\n  a button the announcement offers (ticket 15: the doorbell's Unlock, pressed on the tablet):");
const offered = parseAnnouncement({ seq: 6, message: ring, key: "run-1", buttons: [[["🔓 Unlock", "/unlock"], ["Later", "/later"]]] });
ck("its buttons, label and command as the villa sent them, and its key",
   JSON.stringify(offered?.buttons) === JSON.stringify([{ label: "🔓 Unlock", command: "/unlock" }, { label: "Later", command: "/later" }])
   && offered?.key === "run-1", offered);
ck("  ...none without a key: the press must name its ring, or no automation can tell it is for it",
   parseAnnouncement({ seq: 7, message: ring, buttons: [[["🔓 Unlock", "/unlock"]]] })?.buttons.length === 0);
ck("  ...a malformed button is left out, never drawn blank",
   parseAnnouncement({ seq: 8, message: ring, key: "k", buttons: [[["", "/x"], ["ok", 3], "z", ["Fine", "/f"]]] })
     ?.buttons.map((b) => b.label).join() === "Fine");
ck("every notice goes after the one notice time, one offering a button too (owner, 2026-10-29: its card keeps it)",
   noticeFor(offered, NONE_FULL).noticeMs === ANNOUNCEMENT_NOTICE_MS
   && noticeFor(parseAnnouncement({ seq: 9, message: ring, key: "run-1" }), NONE_FULL).noticeMs === ANNOUNCEMENT_NOTICE_MS);
const pressed = [];
const { RecordButtons, ButtonRow } = await import("@/components/messages/AnnouncementContent");
const btnHtml = draw(h(AnnouncementNoticeView, { announcement: offered, onDismiss: () => {},
  buttons: h(RecordButtons, { record: offered }) }));
ck("each button drawn with the announcement's own label (the Kiosk names no device and no command)",
   /<button[^>]*class="[^"]*\bvesta-notice-action\b[^"]*"[^>]*>🔓 Unlock<\/button>/.test(btnHtml) && btnHtml.includes(">Later</button>")
   && !btnHtml.includes("/unlock"), btnHtml);
{
  const { WorkButton } = await import("@/components/fm/WorkButtons");
  const cls = /<button[^>]*class="([^"]*)"[^>]*>🔓 Unlock<\/button>/.exec(btnHtml)?.[1] ?? "";
  const work = /<button[^>]*class="([^"]*)"/.exec(draw(h(WorkButton, { kind: "openTicket", onClick: () => {} })))?.[1] ?? "?";
  ck("  ...in the one look of every button on a card, a work button's (owner, 2026-10-30: Done filled beside Open Ticket outlined)",
     work.split(" ").every((c) => cls.split(" ").includes(c)) && !cls.split(" ").includes("primary"), [cls, work]);
}
ck("  ...with its ✕ while it stays", btnHtml.includes('aria-label="Dismiss"'), btnHtml);
// owner, 2026-10-30: "No, thanks" pressed left both buttons, the pressed one greyed, and its words again beside them —
// "i expected the button to disappear, and to update to the selected choice"
const row = (presses, answer) => draw(h(ButtonRow, { buttons: offered.buttons, onPress: () => {}, presses, answer }));
const buttonsIn = (html) => (html.match(/<button/g) ?? []).length;
{
  const sent = row({ "/unlock": "sent" });
  ck("  ...a press accepted: the buttons give way to the choice made, with the add-on's word",
     buttonsIn(sent) === 0 && sent.includes(`✓ 🔓 Unlock · ${PRESS_SAID.sent}`), sent);
  const same = row({ "/unlock": "sent" }, "🔓 Unlock");
  ck("  ...VESTA's answer that only repeats the label is not said twice", buttonsIn(same) === 0
     && (same.match(/🔓 Unlock/g) ?? []).length === 1 && !same.includes(PRESS_SAID.sent), same);
  const more = row({ "/unlock": "sent" }, "The gate is opening.");
  ck("  ...VESTA's answer that says more follows the choice", more.includes("✓ 🔓 Unlock · The gate is opening."), more);
  const sending = row({ "/unlock": "sending" });
  ck("  ...while it is sent: the buttons stay, that one disabled",
     /<button[^>]*disabled=""[^>]*>🔓 Unlock<\/button>/.test(sending) && buttonsIn(sending) === offered.buttons.length, sending);
  const failed = row({ "/unlock": "failed" });
  ck("  ...not sent: every button back, pressable, and it says so",
     buttonsIn(failed) === offered.buttons.length && !failed.includes('disabled=""') && failed.includes(PRESS_SAID.failed), failed);
  const gone = row({ "/unlock": "withdrawn" });
  ck("  ...no longer offered: no button, and it says so", buttonsIn(gone) === 0 && gone.includes(PRESS_SAID.withdrawn), gone);
}
const replies = { 200: "sent", 409: "withdrawn", 502: "failed", 401: "failed" };
for (const [status, want] of Object.entries(replies)) {
  const { outcome: got } = await pressOf({ key: "run-1" }, "/unlock", async (url, init) => {
    pressed.push([url, init.method, init.body]);
    return { ok: Number(status) === 200, status: Number(status) };
  });
  ck(`  ...the add-on's ${status}: ${want}`, got === want, got);
}
ck("the press names the ring's key and the button's command, posted to the add-on",
   JSON.stringify(pressed[0]) === JSON.stringify(["/announcement-press", "POST", JSON.stringify({ key: "run-1", command: "/unlock" })]),
   pressed[0]);
ck("  ...a lost connection is not sent", (await pressOf({ key: "k" }, "/c", async () => { throw new Error("offline"); })).outcome === "failed");

console.log("\n  how it shows (ticket 16: full screen for what the owner picked, a problem stays, the rest 10s):");
const { stageOf } = await import("@/messages/announcements");
// the layout writes the stage as a mark before the status, before the rule's own words when it has some — the marks the
// agreement lists (agent-contract.json `stageMarks`, review Q 3): read from the file, so a mark the Agent changes
// there is the one checked here
const MARKS = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/agent-contract.json", import.meta.url), "utf8")).stageMarks;
const WANT = { new: "new", existing: "existing", watch: "closed", closed: "closed" };
ck("its stage, from the agreement's mark that opens its bottom line (both ends, watch and closed, an ended problem)",
   Object.keys(WANT).every((st) => MARKS[st] && stageOf(`${MARKS[st]} Some words`) === WANT[st])
   && stageOf(`${MARKS.existing} Still not clear after 10min`) === "existing" && stageOf(`${MARKS.new} Power dropped`) === "new",
   Object.fromEntries(Object.entries(MARKS).filter(([k]) => !k.startsWith("_")).map(([k, m]) => [k, stageOf(`${m} x`)])));
ck("  ...none without a mark (the weekly test, a ring not opened) or without a bottom line",
   stageOf("Test message: no action needed.") === null && stageOf("🔕 Not opened: nobody answered within 2min.") === null
   && stageOf("") === null, ["Test message", "🔕", ""].map(stageOf));

const said = (title, status, extra = {}) => ({ ...a(1), title, status, ...extra });
const picked = { fullScreen: [{ title: "🔥 Overload", seconds: 300 }, { title: "🔔 Visitor at Gate A", seconds: 45 }], ringsFullScreen: true };
// owner, 2026-10-28 (2.496.562): "the notification disappears after 10sec, as the user shall not have to press the X"
ck("every announcement's notice goes by itself after 10s: a problem (raised, still open), cleared, a test, a digest",
   [said("🔥 Overload", "⚠️ New alert"), said("🔥 Overload", "⚙️ Still open"), said("🔥 Overload", "✅ Cleared on 28/10/2026 14:05."),
    said("Weekly test", "Test message: no action needed."), said("Digest", "")]
     .every((x) => JSON.stringify(noticeFor(x, NONE_FULL)) === JSON.stringify({ fullScreenMs: null, noticeMs: 10_000 })),
   noticeFor(said("Digest", ""), NONE_FULL));
ck("a title the owner picked takes the whole screen for ITS OWN seconds, then is gone (owner, 2026-11-03: per announcement)",
   JSON.stringify(noticeFor(said("🔔 Visitor at Gate A", ""), picked)) === JSON.stringify({ fullScreenMs: 45_000, noticeMs: 0 })
   && JSON.stringify(noticeFor(said("🔥 Overload", "⚠️ New alert"), picked)) === JSON.stringify({ fullScreenMs: 300_000, noticeMs: 0 }),
   [noticeFor(said("🔔 Visitor at Gate A", ""), picked), noticeFor(said("🔥 Overload", "⚠️ New alert"), picked)]);
ck("  ...a problem too: no notice once the full screen ends",
   JSON.stringify(noticeFor(said("🔔 Visitor at Gate A", "⚠️ New alert"), picked)) === JSON.stringify({ fullScreenMs: 45_000, noticeMs: 0 }),
   noticeFor(said("🔔 Visitor at Gate A", "⚠️ New alert"), picked));
ck("  ...a picked ring offering its button: its full screen, then gone (its card keeps the button)",
   JSON.stringify(noticeFor({ ...offered, title: "🔔 Visitor at Gate A" }, picked)) === JSON.stringify({ fullScreenMs: 45_000, noticeMs: 0 }));
ck("  ...never on a tablet that refuses full screen: its notice instead",
   JSON.stringify(noticeFor(said("🔔 Visitor at Gate A", "⚠️ New alert"), { ...picked, ringsFullScreen: false }))
     === JSON.stringify({ fullScreenMs: null, noticeMs: 10_000 }));
ck("  ...nor for a title not picked, nor when the ring is answered (its cleared rewrite is a 10s notice)",
   noticeFor(said("🔔 Visitor at Gate B", ""), picked).fullScreenMs === null
   && JSON.stringify(noticeFor(said("🔔 Visitor at Gate A", "✅ Opened at 14:05:10 from the tablet"), picked))
     === JSON.stringify({ fullScreenMs: null, noticeMs: 10_000 }));

const { AnnouncementFullScreenView, countdownOf } = await import("@/components/hud/AnnouncementNotice");
const fullHtml = draw(h(AnnouncementFullScreenView, { announcement: { ...offered, photos: ringPhoto, text: "Someone is at the door.\nGate A",
  status: "⚠️ New alert", to: "FM" }, onDismiss: () => {}, buttons: h(RecordButtons, { record: offered }), totalMs: 45_000, leftMs: 24_000 }));
// owner, 2026-11-04: proposal 5, "Night, the countdown around Close"; and a timer counting down to when it goes
ck("full screen, the night look: its title, all it says, its photo large, its buttons, and Close in its countdown ring",
   /class="modal-header announcement-night-head"[\s\S]*class="modal-body announcement-night-body"[\s\S]*class="modal-footer announcement-night-actions"/.test(fullHtml)
   && fullHtml.includes(">🔔 Visitor at Gate A</h2>")
   && /class="photo-row photo-row-lead"><figure class="photo-tile">[\s\S]*?<img src="\/announcement-photo\/x\.jpg"/.test(fullHtml)
   && fullHtml.includes("Gate A</p>") && fullHtml.includes("⚠️ New alert") && fullHtml.includes(">🔓 Unlock</button>")
   && /aria-label="Close. Closes automatically in 24s"/.test(fullHtml) && fullHtml.includes(">Closes in 24s<"), fullHtml);
ck("  ...no \"To:\" line: whom Telegram sent it to, never who is looking (it read \"To: FM\" on the owner's tablet)",
   !/To: FM/.test(fullHtml));
const nightRing = /class="announcement-night-left" stroke-dasharray="([\d.]+) ([\d.]+)"/.exec(fullHtml);
ck("  ...its ring as full as the share of its time left", !!nightRing && Math.abs(nightRing[1] / nightRing[2] - 24 / 45) < 1e-3, nightRing && nightRing.slice(1));
ck("the countdown in the shared duration words, never below 1s, its share clamped",
   JSON.stringify(countdownOf(45_000, 24_000)) === JSON.stringify({ words: "24s", fraction: 24 / 45 })
   && countdownOf(45_000, 90_000).words === "45s" && countdownOf(45_000, 90_000).fraction === 1
   && countdownOf(45_000, -5).words === "1s" && countdownOf(45_000, -5).fraction === 0 && countdownOf(120_000, 120_000).words === "2min");
{
  const src = readFileSync(new URL("../../src/components/hud/AnnouncementNotice.tsx", import.meta.url), "utf8");
  // owner, 2026-11-04: the ✕ drawn the ring's size, over the ring, because the ring's rule named every svg in Close
  const shared = readFileSync(new URL("../../src/styles/08-shared.css", import.meta.url), "utf8");
  ck("  ...the ring's size rule names the ring alone, never Close's ✕ inside it",
     /\.announcement-night-close > \.announcement-night-ring \{[^}]*width: 84px/.test(shared) && !/\.announcement-night-close svg/.test(shared)
     && /<svg className="announcement-night-ring"/.test(src) && /<X size=\{26\}/.test(src));
  ck("  ...ticked every second from when it came on screen, a new announcement starting its own",
     /const now = useNow\(1000\);/.test(src) && /leftMs=\{ms - Math\.max\(0, now - shownAt\)\}/.test(src)
     && /<OneFullScreen key=\{idOf\(state\.full\.announcement\)\}/.test(src));
}
const problemHtml = draw(h(AnnouncementNoticeView, { announcement: said("🔥 Overload", "⚠️ New alert"), onDismiss: () => {} }));
ck("a notice that goes by itself carries its ✕ too (owner, 2026-10-30: closed before its 10s)", problemHtml.includes('aria-label="Dismiss"'), problemHtml);
{
  const { elements, parseTsx, propText } = await import("../consistency/jsx.mjs");
  const view = elements(parseTsx("components/hud/AnnouncementNotice.tsx"), "NoticeView");
  ck("  ...its ✕ and its time tell the notices' record (noticeModel \"dismissed\"), whatever the notice offers",
     view.length === 1 && /onDismiss/.test(propText(view[0], "onGone") || "") && propText(view[0], "leaves") === '"passes"'
     && !/buttons\.length/.test(view[0].getText()),
     view.map((v) => v.getText().slice(0, 120)));
}
ck("  ...the tablet's notice decides by this rule (the notice model calls it), with the villa's and this tablet's settings",
   /noticeFor\(a, e\.settings, \{ rewrite: e\.rewrite \}\)/.test(src("messages/noticeModel.ts"))
   && /send\(\{ type: "arrived", announcement, rewrite, settings: settings\.current \}\)/.test(src("components/hud/AnnouncementNotice.tsx")));

ck("a ring's rewrite (its answer, its time out) never takes the screen again: its own notice, in place",
   JSON.stringify(noticeFor(said("🔔 Visitor at Gate A", "🔕 Not opened: nobody answered within 2min."), picked, { rewrite: true }))
     === JSON.stringify({ fullScreenMs: null, noticeMs: 10_000 })
   && JSON.stringify(noticeFor(said("🔔 Visitor at Gate A", "⚙️ Still open"), picked, { rewrite: true }))
     === JSON.stringify({ fullScreenMs: null, noticeMs: 10_000 }));

console.log("\n  Settings › Messages › \"Full-Screen Announcements\": what the villa has announced, never named in code:");
const { announcedTitles } = await import("@/messages/announcements");
ck("a title picked while it held the roles still takes the screen, and is not offered twice",
   noticeFor(said("🔔 Visitor at Gate A", ""), { fullScreen: [{ title: "🔔 Visitor at Gate A, Owner & FM", seconds: 45 }], ringsFullScreen: true }).fullScreenMs === 45_000
   && announcedTitles([said("🔔 Visitor at Gate A", "")], ["🔔 Visitor at Gate A, Owner & FM"]).length === 0);
const kept = [said("🔔 Visitor at Gate A", ""), said("🔥 Overload", "⚠️ New alert"), said("🔔 Visitor at Gate A", "✅ Opened"),
  said("Weekly test", "")];
ck("each title the store holds, once, in order, without the ones already picked",
   JSON.stringify(announcedTitles(kept, ["🔥 Overload"])) === JSON.stringify(["🔔 Visitor at Gate A", "Weekly test"]),
   announcedTitles(kept, ["🔥 Overload"]));

console.log("\n  VESTA's words in this tablet's language (ticket 28 of \"One inbox\", owner 2026-10-30):");
{
  const { parseVestaMessage, inLanguage, tabletLanguages, languageName, DEFAULT_TABLET_LANGUAGE } = await import("@/messages/announcements");
  const { announcementWords } = await import("@/messages/messagesModel");
  const { AnnouncementContent } = await import("@/components/messages/AnnouncementContent");
  const { DEFAULT_CONFIG } = await import("@/config/AppConfig");
  const J = JSON.stringify;
  const card = parseVestaMessage({ seq: 5, key: "incident:91", title: "#91-P2 (existing)", to: "Owner & FM",
    lead: "🔓 Door unlocked", body: "Door open for 10min", status: ["Alert sent 09:20 (to: FM)", "⚠️ Still open"],
    languages: { fr: { body: "Porte ouverte depuis 10min", status: ["⚠️ Toujours ouverte"] }, de: { status: ["⚠️ Noch offen"] } } });
  const fr = inLanguage(card, "fr"), de = inLanguage(card, "de");
  ck("VESTA's card read in the tablet's language: its words under the same lead line, its bottom line",
     fr.text === "🔓 Door unlocked\nPorte ouverte depuis 10min" && fr.status === "⚠️ Toujours ouverte"
     && fr.title === card.title && J(fr.story) === J(card.story) && fr.to === card.to, fr);
  ck("  ...a version holding only its bottom line keeps the words as written", de.text === card.text && de.status === "⚠️ Noch offen", de);
  ck("  ...a language VESTA did not write it in, or English, leaves it as written (the same record)",
     inLanguage(card, "it") === card && inLanguage(card, DEFAULT_TABLET_LANGUAGE) === card, card);
  const ring = { seq: 1, at: "", title: "Visitor", to: "", text: "Someone is at the door.", status: "", photo: null, key: "r1",
    buttons: [], versions: { fr: { body: "Quelqu'un" } } };
  ck("  ...the villa's own announcement is always as written", inLanguage(ring, "fr") === ring);
  // the notice's line is a card's first line: VESTA's lead line, when it has one, is sent in English only (the Agent's
  // `languages` hold body and status) — a card without one shows its words in the tablet's language there too
  const noLead = inLanguage(parseVestaMessage({ seq: 7, key: "note:n1", title: "Note", body: "Pump checked",
    languages: { fr: { body: "Pompe vérifiée" } } }), "fr");
  ck("  ...every screen's words follow: the notice's line", announcementWords(noLead).line === "Pompe vérifiée", announcementWords(noLead));
  ck("  ...and the card's body as drawn", draw(h(AnnouncementContent, { announcement: fr })).includes("Porte ouverte depuis 10min"));
  // owner, 2026-11-03 ("i still don't understand the difference"): the chats' languages, never the kept cards'
  const chats = { "notify.chat_b": "fr", "notify.chat_a": "de", "notify.chat_c": "fr", "notify.chat_d": "en" };
  ck("the languages offered: English first, then each language a chat gets VESTA's messages in, each once",
     J(tabletLanguages(chats)) === J(["en", "de", "fr"]), tabletLanguages(chats));
  ck("  ...every chat in English: English alone (no lone button)", J(tabletLanguages({})) === J(["en"]), tabletLanguages({}));
  ck("  ...named in English (the code itself without the browser's names)", languageName("fr") === "French" && languageName("en") === "English");
  ck("  ...English by default on every tablet", DEFAULT_CONFIG.tabletLanguage === "en");
  const provider = readFileSync(new URL("../../src/messages/AnnouncementsContext.tsx", import.meta.url), "utf8");
  ck("ONE pick: the provider every screen reads applies it to VESTA's records and to what just came, with this tablet's language",
     /v = inLanguage\(a, lang\)/.test(provider) && /kept: vestaRead\.kept\.map\(inLang\)/.test(provider)
     && /announcement: inLang\(x\.announcement\)/.test(provider) && /const lang = config\.tabletLanguage;/.test(provider));
  const { readdirSync, statSync } = await import("node:fs");
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = `${d}/${f}`; return statSync(p).isDirectory() ? walk(p) : [p]; });
  const root = new URL("../../src", import.meta.url).pathname;
  const pickers = walk(root).filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith("messages/announcements.ts")
    && /\.versions\b/.test(readFileSync(f, "utf8")));
  ck("  ...no screen picks a version itself", pickers.length === 0, pickers);
  const settings = readFileSync(new URL("../../src/components/settings/SettingsModal.tsx", import.meta.url), "utf8");
  const { SETTINGS_KEYS } = await import("@/config/configSlice");
  ck("the tablet's own setting, in Settings › Messages, in this dialog's draft (Save / Cancel)",
     SETTINGS_KEYS.includes("tabletLanguage") && SETTINGS_KEYS.includes("chatLanguages") && /ariaLabel="Language on This Device"/.test(settings)
     && /tabletLanguages\(v\.chatLanguages\)/.test(settings));
  // owner, 2026-11-03 ("very badly explained … clearer and also shorter"): nothing to choose, nothing drawn; the chats'
  // column says what their menu is
  const { elements, guardsOf, parseTsx, propText } = await import("../consistency/jsx.mjs");
  // a setting line as every other (architecture review 19 #5: it was a section title over a loose control)
  const pick = elements(parseTsx("components/settings/SettingsModal.tsx"), "SettingRow")
    .filter((e) => propText(e, "label") === '"Language on This Device"');
  ck("  ...drawn only while there is a language to choose besides English, title and all",
     pick.length === 1 && guardsOf(pick[0]).includes("languages.length > 1") && !/so far|Only English/.test(settings), pick.map(guardsOf));
  // owner, 2026-11-06: each chat the Cockpit's card, its menu its one field, named as the column was
  // 2026-11-06: "Language", to fit the cards' one name column (the card names the chat, the section says VESTA writes)
  ck("  ...each chat's menu named \"Language\"",
     /<CardField label="Language">\s*<Dropdown className="recipients-language"/.test(
       readFileSync(new URL("../../src/components/settings/WhoGetsMessages.tsx", import.meta.url), "utf8")));
}

// owner, 2026-11-05: a message's card names it by its title's FIRST sentence (its strip), the rest its first line; a
// sentence ends at a period then a space or the end, never inside a number or a date
console.log("\n  a message's title, its name and the rest:");
{
  const cases = [
    ["The Example House, daily report on 05/11/2026.", "The Example House, daily report on 05/11/2026", ""],
    ["The Example House, devices offline on 4 Nov, 08:56. All back to normal.", "The Example House, devices offline on 4 Nov, 08:56", "All back to normal."],
    ["Pump drew 2.5 kW for 1.5h. Check it. Then reset", "Pump drew 2.5 kW for 1.5h", "Check it. Then reset"],
    ["🔔 Visitor", "🔔 Visitor", ""],
    ["Pressure 1.2 bar", "Pressure 1.2 bar", ""],
    ["Wait... then go.", "Wait... then go", ""],                                  // an ellipsis ends no sentence
    ["  Spaced title.  ", "Spaced title", ""],
  ];
  const got = cases.map(([t]) => titleSentences(t));
  ck("its first sentence its name, the rest as written; a number or a date never cut", cases.every(([, name, rest], i) =>
    got[i].name === name && got[i].rest === rest), cases.map(([t], i) => [t, got[i]]));
}

done("✅ the villa's announcements: read into words, shown once, each in the one notice");

