// A TICKET IS LISTED IN ONE PLACE (owner, 2026-12-14: "so we never see double reports or faults or cards, for a single
// case", then "Yes" to a ticket living only in the Tickets tab). A ticket in progress was a card under Inbox › Open
// issues and again in the Tickets tab; a closed one under Issues › Closed and Tickets › Closed; one VESTA confirmed on
// Watch and already in Tickets › Closed. Driven through the real path: the villa's items (attentionOf), the profile's
// view (attentionFor), the Inbox's lists (cockpitIssues → messagePlaces) and the Tickets tab's (ticketsByDevice,
// confirmingTickets, closedTicketsNow). Each record is counted in every list; a ticket is in exactly one, the Tickets
// tab's, at each stage, and a fault never taken on stays in the Inbox.
import { ck, done } from "../consistency/check.mjs";
const { devicesOf } = await import("../consistency/devices.mjs");
const { attentionOf, attentionFor } = await import("@/config/attention");
const { cockpitIssues } = await import("@/config/cockpitIssues");
const { messagePlaces } = await import("@/messages/messagesModel");
const { ticketsByDevice, deviceTickets } = await import("@/fm/deviceWork");
const { closedTicketsNow, confirmingTickets } = await import("@/fm/faultStanding");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");

const NOW = new Date(2026, 11, 14, 10, 0).getTime();
const at = (min) => new Date(NOW + min * 60_000).toISOString();
const CADENCE = { checkMinutes: 5, nightlyAt: "02:00" };
const step = (min, status, extra = {}) => ({ at: at(min), status, photoIds: [], by: "Owner", ...extra });
const record = (id, entityId, steps, extra = {}) => {
  const last = steps[steps.length - 1];
  return { id, title: `Problem ${id}`, openedAt: at(-120), entityId, photoIds: [], source: "vesta_agent", origin: "alert",
    check: "minutes", status: last.status, ...(last.status === "resolved" ? { resolvedAt: last.at } : {}), updates: steps, ...extra };
};

// a ticket in progress on a lock that is offline too (its live line is the same case), from alert #91
const open = record("t1", "lock.door", [step(-120, "open"), step(-60, "in_progress")], { alertNumber: 91 });
// a ticket closed, VESTA still confirming it (confirmsBy ahead), from alert #92
const confirming = record("t2", "lock.gate", [step(-120, "open"), step(-60, "in_progress"), step(-2, "resolved", { who: "JM" })],
  { alertNumber: 92, confirmsBy: at(30) });
// a ticket closed long ago, nothing left to confirm
const closed = record("t3", "switch.light", [step(-120, "open"), step(-90, "in_progress"), step(-80, "resolved")],
  { confirmsBy: at(-70) });
// faults nobody took on: one open, one closed
const fault = record("f1", "switch.pump", [step(-30, "open")]);
const faultClosed = record("f2", "switch.fan", [step(-120, "open"), step(-80, "resolved")], { confirmsBy: at(-70) });

const ids = ["lock.door", "lock.gate", "switch.light", "switch.pump", "switch.fan"];
const entities = Object.fromEntries(ids.map((id) => [id, { entity_id: id, state: id === "lock.door" ? "unavailable" : "on",
  attributes: {}, last_changed: at(-200), last_updated: at(-200), context: { id: "" } }]));
const devices = devicesOf({ ids, unavailable: ["lock.door"], entities });
const fmData = { ...EMPTY_FM_DATA, tickets: [open, confirming, closed, fault, faultClosed] };
const villa = attentionOf({ devices, entities, entityMap: {}, resolvedRooms: {}, fmData, cadence: CADENCE, now: NOW });
const view = attentionFor({ devices, ...villa }, () => true);
const issues = cockpitIssues(view, { fmData, cadence: CADENCE, now: new Date(NOW), entities, entityMap: {}, resolvedRooms: {} });
const ann = (seq, extra) => ({ seq, at: at(-1), title: `T${seq}`, to: "", text: "", status: "", photos: [], key: null, buttons: [], ...extra });
const told91 = ann(1, { feed: "vesta", key: "incident:91" });
const places = messagePlaces({ ...issues, announcements: [told91], villa: [] });

// every record of a card (its lines' records, a closed or watched card's line by its key), and the device it is on
const cardIds = (cards) => cards.flatMap((c) => c.lines.flatMap((l) => [...(l.records ?? []).map((r) => r.id),
  ...(/^fault:/.test(l.key) && !(l.records ?? []).length ? [l.key.slice(6)] : [])]));
const lists = {
  "Open issues": cardIds(places.issues.open),
  "Watch": cardIds(places.issues.watched),
  "Issues › Closed": cardIds(places.issues.closed),
  "Tickets": ticketsByDevice(fmData.tickets, devices.cardOfRecord).flatMap((g) => g.records.map((t) => t.id)),
  "Tickets, being confirmed": confirmingTickets(fmData, CADENCE, NOW).map((c) => c.ticket.id),
  "Tickets › Closed": closedTicketsNow(fmData, CADENCE, NOW).map((t) => t.id),
};
const where = (id) => Object.entries(lists).filter(([, got]) => got.includes(id)).map(([name]) => name);

console.log("  each record, in every list:");
ck("a ticket in progress: in Tickets alone", where("t1").join() === "Tickets", where("t1"));
ck("a closed ticket VESTA still confirms: in the Tickets tab, being confirmed, alone (never Watch, never Closed)",
   where("t2").join() === "Tickets, being confirmed", where("t2"));
ck("a closed ticket: in Tickets › Closed alone", where("t3").join() === "Tickets › Closed", where("t3"));
ck("a fault never taken on stays in Open issues, alone", where("f1").join() === "Open issues", where("f1"));
ck("a closed fault never taken on stays in Issues › Closed, alone", where("f2").join() === "Issues › Closed", where("f2"));

console.log("\n  the same case, nowhere else:");
ck("the ticket's offline lock has no Open issues card of its own (its offline line is the ticket's case)",
   !places.issues.open.some((c) => c.entityId === "lock.door" || c.lines.some((l) => (l.records ?? []).some((r) => r.id === "t1"))),
   places.issues.open.map((c) => c.key));
ck("VESTA's message of the ticket's alert is listed nowhere in the Inbox (never a notification), nor counted unread",
   places.of(told91) === "ticket" && places.unread === 0, { place: places.of(told91), unread: places.unread });
ck("the alerts of the tickets are told for a link (#91 in progress, #92 being confirmed)",
   [91, 92].every((n) => issues.ticketAlerts.includes(n)), issues.ticketAlerts);

console.log("\n  a ticket's device wrong again (review of 2026-12-14, B2):");
const links = places.issues.open.filter((c) => c.linksTo === "tickets");
ck("Open issues holds ONE link line for the ticket whose device is offline, opening that ticket (no buttons, no Status), in the offline grey",
   links.length === 1 && links[0].ticket === "t1" && links[0].lines.every((l) => l.actions.length === 0)
   && /ticket in progress$/.test(links[0].title) && /unavailable/i.test(links[0].title) && links[0].tone === "lost",
   links.map((c) => ({ title: c.title, ticket: c.ticket, tone: c.tone })));
ck("  ...counted as an open issue: the Issues count is the fault and that link", places.issues.open.length === 2,
   places.issues.open.map((c) => c.key));
{
  const { cardFace } = await import("@/config/cockpitCard");
  const t1 = issues.tickets.find((c) => c.ticket === "t1");
  const said = t1 ? cardFace(t1).status.map((x) => x.text) : [];
  ck("  ...the ticket's card says its device's live state, from the same line (Unavailable), before its stage",
     said.join() === "Unavailable,Ticket in progress", said);
  ck("  ...the link line and the ticket's own card say one link, the same words for the device's window",
     t1?.link === links[0]?.title, { card: t1?.link, line: links[0]?.title });
}
{
  // review of the ticket's one card: what the Tickets tab and the notice draw (its card joined to VESTA's message of its
  // alert, messagesModel.issueAsTold, through cardFace)
  const { cardFace, ticketCard } = await import("@/config/cockpitCard");
  const { issueAsTold } = await import("@/messages/messagesModel");
  const drawn = (card, kept) => cardFace(issueAsTold(card, kept));
  const t1 = issues.tickets.find((c) => c.ticket === "t1");
  const saying = ann(3, { feed: "vesta", key: "incident:91", title: "#91-P2", text: "Door lock unavailable" });
  ck("  ...its device's live state stays on its first line when VESTA's message of its alert says it too",
     !!t1 && drawn(t1, [saying]).status.map((x) => x.text).join() === "Unavailable,Ticket in progress", t1 && drawn(t1, [saying]).status);
  const t2 = issues.tickets.find((c) => c.ticket === "t2");
  const told92 = ann(4, { feed: "vesta", key: "incident:92", title: "#92-P2", text: "Gate lock jams" });
  const who2 = t2 && drawn(t2, [told92]).parts[0]?.who;
  ck("  ...a closed ticket VESTA confirms keeps how it was closed under \"Closes …\", its alert's message joined or not",
     !!who2 && who2 === (t2 && drawn(t2, []).parts[0]?.who) && /JM/.test(who2), who2);
  const watch = confirmingTickets(fmData, CADENCE, NOW)[0];
  const check = { text: "x", at: null, when: "02:00", pill: "next check 02:00", tip: "x" };
  const right = drawn(ticketCard(open, { watch, check }), [ann(5, { feed: "vesta", key: "incident:91", title: "#91-P2", text: "Lock back" })]);
  ck("  ...a ticket whose device reads right again: \"Closes …\" first, its next check still beside it, how it cleared under it",
     (/^Closes/.test(right.status[0]?.text ?? "") && (right.check ?? right.parts[0]?.check)?.pill === "next check 02:00"
       && !!right.parts[0]?.who), { status: right.status, check: right.parts[0]?.check, who: right.parts[0]?.who });
  ck("  ...the alerts kept for the Tickets tab are those of its cards, one list (#91 in progress, #92 being confirmed)",
     JSON.stringify([...issues.ticketAlerts].sort()) === JSON.stringify([...new Set(issues.tickets.flatMap((c) => c.lines.map((l) => l.alertNumber)).filter((n) => n !== undefined))].sort()),
     issues.ticketAlerts);
}
ck("one ticket in progress is told to Open issues' empty line (never \"Nothing needs attention\" over a ticket)", issues.inProgress === 1, issues.inProgress);
{
  // a leak sounding again on a ticket's sensor: a red link, first in Open issues
  const leakIds = ["binary_sensor.leak"];
  const ents = { "binary_sensor.leak": { entity_id: "binary_sensor.leak", state: "on", attributes: { device_class: "moisture" },
    last_changed: at(-5), last_updated: at(-5), context: { id: "" } } };
  const devs = devicesOf({ ids: leakIds, entities: ents });
  const fm2 = { ...EMPTY_FM_DATA, tickets: [record("t9", "binary_sensor.leak", [step(-120, "open"), step(-60, "in_progress")])] };
  const v2 = attentionFor({ devices: devs, ...attentionOf({ devices: devs, entities: ents, entityMap: {}, resolvedRooms: {}, fmData: fm2, now: NOW }) }, () => true);
  const i2 = cockpitIssues(v2, { fmData: fm2, cadence: CADENCE, now: new Date(NOW), entities: ents, entityMap: {}, resolvedRooms: {} });
  const alarmed = v2.attentionItems.some((i) => i.kind === "alarm");
  ck("  ...a leak sounding on a ticket's sensor: one red link line first in Open issues, and the ticket's card says it in red",
     alarmed && (i2.open.length === 1 && i2.open[0].ticket === "t9" && i2.open[0].tone === "danger"
       && (i2.tickets.find((c) => c.ticket === "t9")?.status ?? []).some((x) => /danger/.test(x.tone))),
     { alarmed, open: i2.open.map((c) => ({ title: c.title, tone: c.tone })), card: i2.tickets.find((c) => c.ticket === "t9") });
  // owner, 2026-12-14 (the recommended answer): a Guest has no Tickets tab, so it is shown no ticket anywhere: the leak an
  // ordinary open issue (no link line, no "ticket in progress"), no ticket's card, no alert kept for one, nothing counted
  const g2 = cockpitIssues(v2, { fmData: fm2, cadence: CADENCE, now: new Date(NOW), entities: ents, entityMap: {}, resolvedRooms: {}, tickets: false });
  const { cockpitButtonOf: buttonOfPlaces } = await import("@/messages/messagesModel");
  const gb = buttonOfPlaces(messagePlaces({ ...g2, announcements: [] }), g2.inProgress);
  const words = JSON.stringify(g2.open);
  ck("  ...for a Guest: the leak an ordinary open issue in red, no \"ticket in progress\" anywhere, the button one open issue",
     g2.open.length === 1 && !g2.open[0].ticket && !g2.open[0].linksTo && g2.open[0].tone === "danger" && !/in progress/i.test(words)
     && g2.tickets.length === 0 && g2.ticketAlerts.length === 0 && g2.inProgress === 0
     && gb.count === 1 && gb.level === "danger" && gb.summary === "1 open issue",
     { open: g2.open.map((c) => ({ title: c.title, tone: c.tone, linksTo: c.linksTo, ticket: c.ticket })), button: gb });
  const { cockpitButtonOf } = await import("@/messages/messagesModel");
  const b2 = cockpitButtonOf(messagePlaces({ ...i2, announcements: [] }), i2.inProgress);
  ck("  ...and the top bar's Cockpit button counts it 1, pulsing, the ticket said in its tip",
     b2.count === 1 && b2.level === "danger" && b2.summary === "1 open issue · 1 ticket in progress", b2);
}

ck("the device window links to each of its tickets in the Tickets tab (deviceTickets), none for a device without one",
   deviceTickets(fmData.tickets, devices.cardOfRecord, (d) => d === "lock.door").map((t) => t.id).includes("t1")
   && deviceTickets(fmData.tickets, devices.cardOfRecord, (d) => d === "switch.pump").length === 0);

console.log("\n  links open the ticket's card (M1) and a closed ticket being confirmed keeps its Reopen (B1):");
{
  const { screenReducer, START } = await import("@/pages/screen");
  const { caseHome } = await import("@/messages/messagesModel");
  const home = caseHome({ ticket: "t1" }, { facility: true }, { open: [], watched: [], announcements: [] });
  const shown = screenReducer(START, { type: "land", home }, { facility: true });
  ck("a link to a ticket opens the Cockpit on the Tickets tab, that ticket's card asked for, never its form",
     !!shown.windows.cockpit && shown.cockpitTab === "tickets" && shown.landing?.target?.kind === "ticket" && shown.landing.target.id === "t1"
     && screenReducer(shown, { type: "landed" }, { facility: true }).landing === null
     && caseHome({ ticket: "t1" }, { facility: false }, { open: [], watched: [], announcements: [] }) === null);
}
console.log("\n  the top bar's Cockpit button says what the Inbox says (architecture review, 2026-12-14):");
{
  const { cockpitButtonOf } = await import("@/messages/messagesModel");
  // the villa's items, the profile's view, the Inbox's lists and the button, as the page reads them (AnnouncementsProvider)
  const buttonOf = (tickets, announcements = [], doors) => {
    const ents = Object.fromEntries(ids.map((id) => [id, { entity_id: id, state: "on", attributes: {},
      last_changed: at(-200), last_updated: at(-200), context: { id: "" } }]));
    const devs = devicesOf({ ids, entities: ents });
    const fm = { ...EMPTY_FM_DATA, tickets };
    const v = attentionFor({ devices: devs, ...attentionOf({ devices: devs, entities: ents, entityMap: {}, resolvedRooms: {}, fmData: fm, cadence: CADENCE, now: NOW }) }, () => true);
    const iss = cockpitIssues(v, { fmData: fm, cadence: CADENCE, now: new Date(NOW), entities: ents, entityMap: {}, resolvedRooms: {}, tickets: doors?.facility });
    return cockpitButtonOf(messagePlaces({ ...iss, announcements, villa: announcements }), iss.inProgress);
  };
  const said = (b) => ({ count: b.count, level: b.level, tip: b.summary });
  const taken = record("t5", "switch.light", [step(-120, "open"), step(-60, "in_progress")]);
  const ring = ann(5, { key: "ring:5", buttons: [{ label: "Unlock", kind: "unlock", id: "r" }] });
  const alone = buttonOf([taken]);
  ck("a ticket in progress on a device reading right: no number, not amber, its tip \"1 ticket in progress\"",
     alone.count === 0 && alone.level === "ok" && alone.summary === "1 ticket in progress", said(alone));
  // a Guest has no Tickets tab: the ticket's alert is an ordinary notification to it, never a ticket on its button
  const guest = buttonOf([taken], [], { facility: false });
  ck("  ...for a Guest (no Tickets tab): no ticket in progress said, no number, not amber",
     guest.count === 0 && guest.level === "ok" && guest.summary === "" && guest.ticketsInProgress === 0, said(guest));
  const visit = buttonOf([], [ring]);
  ck("a visit waiting alone: number 1, amber, its tip \"1 visit waiting\"",
     visit.count === 1 && visit.level === "warn" && visit.summary === "1 visit waiting", said(visit));
  const both = buttonOf([taken, fault]);
  ck("a ticket in progress and another issue: number 1, amber, its tip \"1 open issue · 1 ticket in progress\"",
     both.count === 1 && both.level === "warn" && both.summary === "1 open issue · 1 ticket in progress", said(both));
  // a ticket whose device is critical and offline: its link line counts, pulsing
  {
    const critDevs = devicesOf({ ids, unavailable: ["lock.door"], entities, critical: new Set(["lock.door"]) });
    const cv = attentionFor({ devices: critDevs, ...attentionOf({ devices: critDevs, entities, entityMap: {}, resolvedRooms: {}, fmData: { ...EMPTY_FM_DATA, tickets: [open] }, cadence: CADENCE, now: NOW }) }, () => true);
    const ci = cockpitIssues(cv, { fmData: { ...EMPTY_FM_DATA, tickets: [open] }, cadence: CADENCE, now: new Date(NOW), entities, entityMap: {}, resolvedRooms: {} });
    const cb = cockpitButtonOf(messagePlaces({ ...ci, announcements: [] }), ci.inProgress);
    ck("a ticket in progress on a critical device offline: number 1, pulsing, \"1 open issue · 1 ticket in progress\"",
       cb.count === 1 && cb.level === "danger" && cb.summary === "1 open issue · 1 ticket in progress", said(cb));
  }
  const none = buttonOf([]);
  ck("nothing at all: no number, not amber, no parts (the quiet tip)", none.count === 0 && none.level === "ok" && none.summary === "", said(none));
}
{
  // a person's own ticket, closed with No action needed: VESTA confirms it at the nightly check, its Reopen kept meanwhile
  const { pretendVilla, withinVilla } = await import("../consistency/villa.mjs");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { h, text } = await import("../consistency/screen.mjs");
  const { default: TicketsTab } = await import("@/components/fm/TicketsTab");
  globalThis.window = globalThis.window ?? { location: { pathname: "/" } };
  const world = await pretendVilla({ role: "ops" });
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString(), ahead = new Date(Date.now() + 600 * 60_000).toISOString();
  const s2 = (a, status, extra = {}) => ({ at: a, status, photoIds: [], by: "Owner", ...extra });
  world.fm.data.tickets.push({ id: "t-mine", title: "Pantry door sticks", status: "resolved", openedAt: ago(120), resolvedAt: ago(2),
    source: "owner", photoIds: [], confirmsBy: ahead,
    updates: [s2(ago(120), "open"), s2(ago(60), "in_progress"), s2(ago(2), "resolved", { kind: "cleared" })] });
  const tab = text(renderToStaticMarkup(await withinVilla(world, h(TicketsTab, { onOpenEntity() {}, deviceOptions: [] }))));
  const before = tab.split("|Closed (")[0];
  ck("a person's own closed ticket VESTA still confirms is listed with the tickets, with its Reopen, not under Closed",
     /Pantry door sticks/.test(before) && /Reopen/.test(before.slice(before.indexOf("Pantry door sticks"))), before);
}

done("✅ a ticket is listed in one place, the Tickets tab, open, being confirmed and closed");
