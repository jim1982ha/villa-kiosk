// A device report makes no card again (config/cockpitIssues.cardsKept; owner, 2026-12-24: every report of every device
// rebuilt every card of the Inbox and the Tickets tab, 99 ms per report with 484 records and 344 messages, "an
// extremely bad way of handling the resources"). With 500 records and 350 messages: a report of a device no card is
// about returns the SAME cards (the same objects); a record changed, only its card is made again; a card's device
// reporting, only that device's cards; a device going wrong is on its card in the same reading as before; the clock
// and the profile still make them again; and one report stays under a time set well above what it measures.
// ⚠️ AN ALARM IS NEVER A REPORT LATE (the hard rule: whatever could reach a siren comes with a test): smoke, a leak, a
// jammed lock, a critical door unlocked, a sensor's fault word, a critical device lost: each is among the villa's
// problems and on its red card in the reading of the report that brings it, and gone in the one that clears it, the
// cards being exactly what the reading without memory (cockpitIssues, the derivation before 2026-12-24) makes.
import { ck, done } from "../consistency/check.mjs";
const { devicesOf } = await import("../consistency/devices.mjs");
const { attentionOf, attentionFor } = await import("@/config/attention");
const { cockpitIssues, cardsKept, cardsMemory } = await import("@/config/cockpitIssues");
const { messagePlaces, readAtOpening } = await import("@/messages/messagesModel");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
const { feedAfter } = await import("@/messages/AnnouncementsContext");
const { setVillaTimeZone, villaTimeZone } = await import("@/utils/villaClock");

const NOW = new Date(2026, 11, 24, 20, 0).getTime();
const at = (min) => new Date(NOW + min * 60_000).toISOString();
const CADENCE = { checkMinutes: 5, nightlyAt: "02:00" };
const TICKETS = 500, MESSAGES = 350, WITH_RECORDS = 300, DEVICES = 400;

// the villa: 400 devices, the first 300 named by records, the rest by none
const ids = Array.from({ length: DEVICES }, (_, i) => `${["light", "switch", "sensor", "lock"][i % 4]}.room${i % 20}_thing${i}`);
let entities = Object.fromEntries(ids.map((id, i) => [id, { entity_id: id, state: i % 2 ? "on" : "off",
  attributes: { friendly_name: `Thing ${i}` }, last_changed: at(-300), last_updated: at(-300), context: { id: "" } }]));
let unavailable = [];
// what can go red (attention's alarm lines: deviceLook `alert`, and a critical device lost), at rest; no record names them
const ALARMS = { smoke: "binary_sensor.room1_smoke", leak: "binary_sensor.room2_leak", door: "lock.room3_gate", word: "sensor.room4_panel", pump: "switch.room5_pump" };
const rest = (id, state, attributes = {}) => { ids.push(id); entities[id] = { entity_id: id, state, attributes, last_changed: at(-300), last_updated: at(-300), context: { id: "" } }; };
rest(ALARMS.smoke, "off", { device_class: "smoke", friendly_name: "Smoke detector" });
rest(ALARMS.leak, "off", { device_class: "moisture", friendly_name: "Leak sensor" });
rest(ALARMS.door, "locked", { friendly_name: "Gate lock" });
rest(ALARMS.word, "ok", { friendly_name: "Panel" });
rest(ALARMS.pump, "on", { friendly_name: "Pump" });
// the villa's critical list (VillaDevices.isCritical): the gate's lock, the pump
const critical = new Set([ALARMS.door, ALARMS.pump]);
const ticket = (i) => {
  const age = (TICKETS - i) * 90, open = i >= TICKETS - 6, taken = i % 9 === 0 && !open;
  const updates = [{ at: at(-age), status: "open", photoIds: [], by: "VESTA", note: `Problem ${i} began` },
    { at: at(-age + 5), status: "open", photoIds: [], by: "VESTA", kind: "noted", note: "read again" },
    ...(taken ? [{ at: at(-age + 10), status: "in_progress", photoIds: [], by: "Owner", who: "Owner" }] : []),
    ...(!open && !taken ? [{ at: at(-age + 15), status: "resolved", photoIds: [], by: "Owner", note: "done" }] : [])];
  const last = updates[updates.length - 1];
  return { id: `t${i}`, title: `Problem ${i}`, openedAt: at(-age), entityId: ids[(i * 7) % WITH_RECORDS], photoIds: [], source: "vesta_agent",
    origin: "alert", check: "minutes", alertNumber: 1000 + i, alertPriority: "P2", room: `Room ${i % 20}`,
    status: last.status, ...(last.status === "resolved" ? { resolvedAt: last.at, confirmsBy: at(-age + 45) } : {}), updates };
};
let fmData = { ...EMPTY_FM_DATA, tickets: Array.from({ length: TICKETS }, (_, i) => ticket(i)) };
let messages = Array.from({ length: MESSAGES }, (_, i) => ({ seq: i + 1, at: at(-(MESSAGES - i) * 40), title: `#${1000 + i}-P2 problem`, to: "Owner",
  text: `words of message ${i}`, status: "Closed", photos: [], key: `incident:${1000 + i}`, buttons: [], feed: "vesta", story: [], record: `t${i}` }));

const memory = cardsMemory();
// the settings: the same objects from one reading to the next, as the page's are
const entityMap = {}, resolvedRooms = {};
const keys = (cards) => [cards.length, ...cards.slice(0, 8).map((c) => c.key)];
let role = "owner";
/** One reading, as the page makes it at every report: the villa's problems, this profile's view, its cards. `pushed`:
 *  what the report set (entityStore.pushedChange). */
let cadence = CADENCE;
const read = (pushed, now = NOW) => {
  const devices = devicesOf({ ids, unavailable, entities, critical });
  const opts = { devices, entities, entityMap, resolvedRooms, fmData, cadence, now };
  // a guest may not open one device (`carded`): its cards are not theirs
  const view = attentionFor({ devices, ...attentionOf(opts) }, (id) => role === "owner" || id !== carded);
  const o = { fmData, cadence, now: new Date(now), entities, entityMap, resolvedRooms, tickets: true };
  return { view, issues: cardsKept(memory, view, o, [role, villaTimeZone()], pushed), anew: () => cockpitIssues(view, o) };
};
/** A device reports: the states laid over the last ones, and what the report set. */
const report = (id, patch) => { const from = entities; entities = { ...entities, [id]: { ...entities[id], ...patch } }; return { from, ids: [id] }; };
/** Several devices in one batch of reports. */
const batch = (patches) => { const from = entities; entities = { ...entities };
  for (const [id, patch] of Object.entries(patches)) entities[id] = { ...entities[id], ...patch };
  return { from, ids: Object.keys(patches) }; };
const read_ = read;
const all = (i) => [...i.open, ...i.watched, ...i.closed, ...i.tickets];
const remade = (was, now) => { const had = new Set(all(was)); return all(now).filter((c) => !had.has(c)); };
const says = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const free = ids[WITH_RECORDS + 5], carded = fmData.tickets[20].entityId;

const first = read();
ck("500 records, 350 messages: the cards kept are the cards made anew", says(first.issues, first.anew())
  && first.issues.closed.length > 300 && first.issues.tickets.length > 40 && first.issues.open.length >= 6,
  { closed: first.issues.closed.length, tickets: first.issues.tickets.length, open: first.issues.open.length });

console.log("\n  a device no card is about reports:");
let last = first.issues;
{
  const r = read(report(free, { state: "off", last_updated: at(1) }));
  ck("the same cards, the same objects: none is made again", r.issues === last && remade(last, r.issues).length === 0);
  ck("  ...and they are what a full reading says", says(r.issues, r.anew()));
  // a limit we chose, loose on purpose: a report measures about 9 ms here (the problems are still listed at every
  // report), 100 leaves room for a slow test machine. The objects above are the guard
  const t = performance.now();
  for (let i = 0; i < 20; i++) read(report(free, { state: i % 2 ? "on" : "off" }));
  const ms = (performance.now() - t) / 20;
  ck(`  ...and one report costs under 100 ms (measured ${ms.toFixed(1)} ms)`, ms < 100, ms);
  ck("  ...the same cards still, 20 reports later", read().issues === last);
}

console.log("\n  one record changes (the Agent's save, a person's note):");
{
  const closedOne = fmData.tickets.find((t) => t.status === "resolved");
  fmData = { ...fmData, tickets: fmData.tickets.map((t) => (t === closedOne ? { ...t, title: "Renamed problem" } : t)) };
  const r = read();
  const made = remade(last, r.issues);
  ck("only its card is made again", made.length === 1 && made[0].erases?.[0] === closedOne.id, keys(made));
  ck("  ...saying the new words, as a full reading does", says(r.issues, r.anew()) && JSON.stringify(made[0]).includes("Renamed problem"));
  last = r.issues;
}

console.log("\n  the record read again from the add-on (the Agent's save: every record comes as a new object):");
{
  const { keepSameRecords } = await import("@/fm/fmApi");
  const stepped = fmData.tickets.find((t) => t.status === "resolved" && t.title !== "Renamed problem");
  const gone = fmData.tickets[40];
  const added = { ...ticket(3), id: "t-new", title: "A new problem" };
  // what the add-on answers: the same words in new objects, their keys in another order; one record with a step more,
  // one erased, one new
  const reordered = (r) => Object.fromEntries(Object.entries(r).reverse());
  const read = JSON.parse(JSON.stringify({ ...fmData, tickets: [...fmData.tickets.filter((t) => t !== gone)
    .map((t) => (t === stepped ? { ...t, updates: [...t.updates, { at: at(0), status: t.status, photoIds: [], by: "VESTA", kind: "noted", note: "looked again" }] } : reordered(t))), added] }));
  const before = fmData;
  fmData = keepSameRecords(before, read);
  const was = new Set(before.tickets);
  const other = fmData.tickets.filter((t) => !was.has(t));
  ck("every record that says the same is the record held; the stepped one and the new one are the add-on's; the erased one is gone",
    fmData.tickets.length === TICKETS && other.length === 2 && other[0].id === stepped.id && other[1].id === "t-new"
    && !fmData.tickets.includes(gone) && fmData.tickets.every((t, i) => t.id === read.tickets[i].id), other.map((t) => t.id));
  ck("  ...and each record says what the add-on's answer says, word for word",
    fmData.tickets.every((t, i) => JSON.stringify(Object.entries(t).sort()) === JSON.stringify(Object.entries(read.tickets[i]).sort())));
  const r = read_();
  const made = remade(last, r.issues);
  ck("only the cards of the records that changed are made again (the stepped one's; the new one's device's)", made.length >= 1 && made.length < 8
    && made.some((c) => c.erases?.[0] === stepped.id) && says(r.issues, r.anew()), keys(made));
  // without it every record is another object, and every card is made again: what this guards
  const all_ = cardsKept(cardsMemory(), r.view, { fmData: read, cadence, now: new Date(NOW), entities, entityMap, resolvedRooms, tickets: true }, [role]);
  ck("  ...and they are the cards the add-on's own objects give", says(r.issues, all_));
  // the record as it was, for what follows
  fmData = before;
  last = read_().issues;
}

console.log("\n  one message changes:");
{
  const before = messagePlaces({ ...last, announcements: messages, read: [] });
  ck("the Inbox asked again with the same cards and messages: the same lists (the provider's, then the open Inbox's)",
    messagePlaces({ ...last, announcements: messages, read: [] }).issues === before.issues);
  // a plain note of the villa's, unread then read on this device: the lists are the same, the count its own
  const note = { seq: 9000, at: at(-1), title: "Pool cover closed", to: "Owner", text: "The cover closed.", status: "", photos: [], key: "note:example", buttons: [] };
  const withNote = [...messages, note];
  const unread = messagePlaces({ ...last, announcements: withNote, read: [] });
  const seen = messagePlaces({ ...last, announcements: withNote, read: readAtOpening([], withNote) });
  ck("  ...what is read still counts apart: the same lists, 1 unread then none", seen.issues === unread.issues && unread.unread === 1 && seen.unread === 0,
    [unread.unread, seen.unread]);
  const changed = messages[MESSAGES - 1];
  messages = messages.map((m) => (m === changed ? { ...m, text: "new words" } : m));
  const r = read();
  ck("no card of a record is made again", r.issues === last);
  const after = messagePlaces({ ...r.issues, announcements: messages, read: [] });
  const had = new Set(before.issues.closed);
  const told = after.issues.closed.filter((c) => !had.has(c));
  ck("  ...and only the card holding it is told again, with its new words", told.length === 1 && JSON.stringify(told[0]).includes("new words")
    && after.issues.closed.length === before.issues.closed.length, told.map((c) => c.key));
}

console.log("\n  a read of the messages that brings nothing (the held read answering empty, every 25 s):");
{
  const feed = feedAfter({ kept: [], loaded: false, fresh: null }, messages, true, 0, null);
  ck("the first read is held", feed.loaded && feed.kept.length === MESSAGES);
  ck("an empty read: the page keeps what it has, the same object", feedAfter(feed, [], false, 0, null) === feed);
  ck("the same records read whole again (a wake): the same object", feedAfter(feed, messages.map((m) => ({ ...m })), true, 0, null) === feed);
  const one = { ...messages[0], seq: MESSAGES + 1, key: "incident:9999", title: "#9999-P2 problem" };
  const more = feedAfter(feed, [one], false, 0, null);
  ck("one new record: held with the others, which stay the objects they were, and said as arrived",
    more !== feed && more.kept.length === MESSAGES + 1 && feed.kept.every((m) => more.kept.includes(m)) && more.fresh?.arrived.length === 1);
  // a page that came back (`missed`): what came while it slept is listed, never announced; nothing came, nothing changes
  const two = { ...one, seq: MESSAGES + 2, key: "incident:9998", title: "#9998-P2 problem" };
  const woke = feedAfter(more, [two], false, 0, null, true);
  ck("a return's read bringing one: listed with the others, not announced (the last arrival stays the one said)",
    woke.kept.length === MESSAGES + 2 && woke.kept.includes(two) && woke.fresh === more.fresh);
  ck("a return's read bringing nothing, or what the page holds: the same object",
    feedAfter(more, [], false, 0, null, true) === more && feedAfter(more, [{ ...one }], false, 0, null, true) === more);
  // ...a record sent again by a return's read (the add-on tells a profile without cameras a ring's photos by the clock:
  // supervisor-proxy _feed_handler): saying otherwise, it takes its copy's place and no one is told; the others stay
  const retold = { ...messages[3], photos: [{ id: "0123456789abcdef0123456789abcdef.jpg", label: "Gate", at: at(-5) }] };
  const again = feedAfter(more, [retold, { ...messages[4] }], false, 0, null, true);
  ck("a return's read giving a held record again with other photos: its copy replaced, the rest the objects they were, not announced",
    again !== more && again.kept.length === more.kept.length && again.kept.includes(retold) && !again.kept.includes(messages[3])
    && again.kept.includes(messages[4]) && again.kept.filter((m) => !more.kept.includes(m)).length === 1 && again.fresh === more.fresh);
  const fewer = feedAfter(more, [], false, 0, more.kept.slice(1).map((m) => m.seq));
  ck("one no longer kept by the add-on: gone from the page", fewer !== more && fewer.kept.length === MESSAGES && !fewer.kept.includes(more.kept[0]));
}

console.log("\n  a device with cards reports:");
{
  const r = read(report(carded, { attributes: { friendly_name: "Renamed thing" } }));
  const made = remade(last, r.issues);
  ck("only that device's cards are made again, under its new name", made.length >= 1 && made.length < 6 && made.every((c) => c.entityId === carded && c.title === "Renamed thing"),
    keys(made));
  ck("  ...as a full reading says", says(r.issues, r.anew()));
  last = r.issues;
}

console.log("\n  a device with cards reports a reading no card shows:");
{
  const r = read(report(carded, { state: "off", last_updated: at(2) }));
  ck("the same cards, the same objects (its cards are read again and say the same)", r.issues === last && says(r.issues, r.anew()));
}

console.log("\n  a device goes wrong (what needs attention is never a report late):");
{
  unavailable = [free];
  const r = read(report(free, { state: "unavailable" }));
  const card = r.issues.open.find((c) => c.entityId === free);
  ck("its card is in Open issues in the same reading, saying Unavailable", !!card && card.status?.some((s) => s.text === "Unavailable"), card);
  ck("  ...the only card made", remade(last, r.issues).length === 1 && says(r.issues, r.anew()), keys(remade(last, r.issues)));
  unavailable = [];
  const back = read(report(free, { state: "on" }));
  ck("  ...and gone in the reading it comes back in", !back.issues.open.some((c) => c.entityId === free) && says(back.issues, back.anew()));
  last = back.issues;
}

console.log("\n  an alarm (smoke, a leak, a jammed lock, a critical door unlocked, a fault word, a critical device lost):");
{
  const item = (r, id, kind = "alarm") => r.view.attentionItems.find((i) => i.id === `${kind}:${id}`);
  const card = (r, id) => r.issues.open.find((c) => c.entityId === id);
  const inbox = (r) => messagePlaces({ ...r.issues, announcements: messages, read: [] }).issues.open;
  const red = (c, words) => !!c && c.tone === "danger" && c.status?.some((s) => s.text === words && s.tone === "tone-danger");
  /** `id` goes wrong (`push`: the report that says so, made when asked), then right again (`clear`). */
  const goes = (name, id, words, push, clear, kind = "alarm") => {
    const quiet = read();
    ck(`${name}: at rest, no problem and no card`, !item(quiet, id, kind) && !card(quiet, id) && quiet.issues === last);
    const r = read(push());
    const made = remade(last, r.issues);
    ck(`  ...in the report that brings it: among the villa's problems, on its red card saying "${words}"`,
      item(r, id, kind)?.kind === kind && red(card(r, id), words), [item(r, id, kind), card(r, id)?.status]);
    ck("  ...the cards are those a reading without memory makes, its card the only one made, and the Inbox lists it",
      says(r.issues, r.anew()) && made.length === 1 && made[0] === card(r, id) && inbox(r).some((c) => c.entityId === id), keys(made));
    const kept = read(report(free, { last_updated: at(3) }));
    ck("  ...it stays while another device reports", kept.issues === r.issues && !!card(kept, id));
    const back = read(clear());
    ck("  ...and in the report that clears it: no problem, no card, as a reading without memory",
      !item(back, id, kind) && !card(back, id) && says(back.issues, back.anew()) && !inbox(back).some((c) => c.entityId === id));
    last = back.issues;
  };
  goes("smoke", ALARMS.smoke, "Smoke detected", () => report(ALARMS.smoke, { state: "on" }), () => report(ALARMS.smoke, { state: "off" }));
  goes("a leak", ALARMS.leak, "Leak detected", () => report(ALARMS.leak, { state: "on" }), () => report(ALARMS.leak, { state: "off" }));
  goes("a jammed lock", ALARMS.door, "Jammed", () => report(ALARMS.door, { state: "jammed" }), () => report(ALARMS.door, { state: "locked" }));
  goes("a critical door unlocked", ALARMS.door, "Unlocked", () => report(ALARMS.door, { state: "unlocked" }), () => report(ALARMS.door, { state: "locked" }));
  goes("a sensor's fault word", ALARMS.word, "Triggered", () => report(ALARMS.word, { state: "triggered" }), () => report(ALARMS.word, { state: "ok" }));
  goes("a critical device lost", ALARMS.pump, "Unavailable",
    () => { unavailable = [ALARMS.pump]; return report(ALARMS.pump, { state: "unavailable" }); },
    () => { unavailable = []; return report(ALARMS.pump, { state: "on" }); }, "unavailable");
  // however the states came: with other devices in one batch, with no batch told (a reconnect's read), and behind a
  // batch the page never drew (two batches drawn at once: the store tells only the last)
  goes("smoke, in a batch with two other devices", ALARMS.smoke, "Smoke detected",
    () => batch({ [free]: { state: "on" }, [ALARMS.smoke]: { state: "on" }, [carded]: { last_updated: at(4) } }),
    () => batch({ [free]: { state: "off" }, [ALARMS.smoke]: { state: "off" } }));
  goes("smoke, the states read again with no batch told", ALARMS.smoke, "Smoke detected",
    () => { report(ALARMS.smoke, { state: "on" }); return undefined; }, () => { report(ALARMS.smoke, { state: "off" }); return undefined; });
  goes("smoke, then another device's report before the page draws", ALARMS.smoke, "Smoke detected",
    () => { report(ALARMS.smoke, { state: "on" }); return report(free, { state: "on" }); },
    () => { report(ALARMS.smoke, { state: "off" }); return report(free, { state: "off" }); });

  // a device with records: a ticket in progress about a lock, 500 records around it
  const taken = fmData.tickets.find((t) => t.status === "in_progress" && t.entityId.startsWith("lock."));
  const lock = taken.entityId;
  last = read(report(lock, { state: "locked" })).issues;
  const jam = read(report(lock, { state: "jammed" }));
  const made = remade(last, jam.issues);
  ck("a jammed lock with a ticket in progress: the alarm is among the villa's problems in that report",
    item(jam, lock)?.kind === "alarm", item(jam, lock));
  ck("  ...its ticket's card says it, as a reading without memory does, and only that device's cards are made",
    says(jam.issues, jam.anew()) && JSON.stringify(made).includes("Jammed") && made.length >= 1 && made.length < 8
    && made.every((c) => c.entityId === lock), keys(made));
  const freed = read(report(lock, { state: "locked" }));
  ck("  ...and no card says it in the report that clears it", !item(freed, lock) && says(freed.issues, freed.anew())
    && !JSON.stringify(all(freed.issues).filter((c) => c.entityId === lock)).includes("Jammed"));
  last = freed.issues;
}

console.log("\n  the Agent's status read again (the Cockpit opened, closed, another tab):");
{
  cadence = { ...CADENCE };
  ck("saying the same timing: the same cards, the same objects", read().issues === last);
  cadence = { ...CADENCE, checkMinutes: 7 };
  const other = read();
  ck("another timing: read again, as a full reading says (the next checks move)", other.issues !== last && says(other.issues, other.anew())
    && !says(other.issues, last));
  cadence = CADENCE;
  last = read().issues;
}

console.log("\n  what still makes them again:");
{
  const later = read(undefined, NOW + 60_000);
  ck("the clock (a minute on): read again, as a full reading at that minute", later.issues !== last && says(later.issues, later.anew()));
  last = read(undefined, NOW).issues;
  role = "guest";
  const other = read();
  ck("another profile: read again, the cards of a device it may not open gone", other.issues !== last && says(other.issues, other.anew())
    && all(last).some((c) => c.entityId === carded) && !all(other.issues).some((c) => c.entityId === carded));
  role = "owner";
  // the villa read again with nothing the store calls a batch of reports (a reconnect, two batches drawn at once)
  const before = read().issues;
  entities = { ...entities, [free]: { ...entities[free], state: "off" } };
  ck("the states read again, one device other and no card about it: the same cards", read(undefined).issues === before);
  entities = { ...entities, [carded]: { ...entities[carded], attributes: { friendly_name: "Named again" } } };
  const again = read(undefined);
  ck("  ...a card's device other: only its cards made again", remade(before, again.issues).length >= 1 && remade(before, again.issues).length < 6
    && says(again.issues, again.anew()), keys(remade(before, again.issues)));
  entities = { ...entities, "light.room0_new": { entity_id: "light.room0_new", state: "on", attributes: {}, last_changed: at(0), last_updated: at(0), context: { id: "" } } };
  ids.push("light.room0_new");
  const whole = read(undefined);
  ck("a device added to the villa: everything read again, as a full reading says", says(whole.issues, whole.anew()));
}

console.log("\n  the map reports again the devices it draws (the pictures read again at every return of the page):");
{
  const { sameSet } = await import("@/utils/sameData");
  const held = new Set(ids.slice(0, 50));
  ck("the same devices in a new set, in the same order: the set held", sameSet(held, new Set(held)) === held && sameSet(held, held) === held);
  // ⚠️ its order is part of what it says (review, 2026-12-24): what is placed on the map is listed in this set's order
  // (config/onTheMap), and the placed list is compared in order (sameOnTheMap)
  const turned = new Set([...held].reverse()), swapped = new Set([[...held][1], [...held][0], ...[...held].slice(2)]);
  const { onTheMap, sameOnTheMap } = await import("@/config/onTheMap");
  const placedBy = (scene) => [...onTheMap({ sceneEntityIds: scene, entityMap: {}, inHa: () => true, hidden: new Set(), dismissed: new Set() }).placed];
  ck("the same devices in another order: the new set, and what is placed on the map follows its order",
    sameSet(held, turned) === turned && sameSet(held, swapped) === swapped
    && JSON.stringify(placedBy(sameSet(held, turned))) === JSON.stringify([...turned]) && JSON.stringify(placedBy(held)) !== JSON.stringify(placedBy(turned))
    && sameOnTheMap(onTheMap({ sceneEntityIds: held, entityMap: {}, inHa: () => true, hidden: new Set(), dismissed: new Set() }),
      onTheMap({ sceneEntityIds: sameSet(held, turned), entityMap: {}, inHa: () => true, hidden: new Set(), dismissed: new Set() })).placed.values().next().value === [...turned][0]);
  const more = new Set([...held, ids[60]]), fewer = new Set([...held].slice(1)), other = new Set([...[...held].slice(1), ids[61]]);
  ck("one more, one fewer, one other (the same count): the new set", sameSet(held, more) === more && sameSet(held, fewer) === fewer && sameSet(held, other) === other
    && sameSet(new Set(), held) === held);
  // what stands on it (the villa model's sets, the fold, every card) is made again for another set, whatever it says:
  // counted here by the cards made
  let made = 0;
  const view = read().view;
  const o = { fmData, cadence, now: new Date(NOW), entities, entityMap, resolvedRooms, tickets: true };
  const counting = { ...view, devices: { ...view.devices, recordCard: (t) => { made++; return view.devices.recordCard(t); } } };
  const mine = cardsMemory();
  const first = cardsKept(mine, counting, o, [role, held]);
  made = 0;
  const kept = cardsKept(mine, counting, o, [role, sameSet(held, new Set(held))]);
  const keptMade = made;
  const again = cardsKept(mine, counting, o, [role, new Set(held)]);
  ck(`  ...the set held: no card is made again; another set saying the same: every card was (${made} records asked)`,
    kept === first && keptMade === 0 && made > 400 && says(again, first), { keptMade, made });
}

console.log("\n  a title that says a duration (\"… offline for {since}\": worded from the clock itself, at every reading):");
{
  // ⚠️ review, 2026-12-24: kept with its record, a ticket's title read "offline for 3d 4h" until the record changed
  const realNow = Date.now;
  let clock = NOW + 20_000;
  Date.now = () => clock;
  try {
    const inProgress = fmData.tickets.find((t) => t.status === "in_progress"), closedOne = fmData.tickets.find((t) => t.status === "resolved");
    const plain = fmData.tickets.filter((t) => t.status === "in_progress")[1];
    fmData = { ...fmData, tickets: fmData.tickets.map((t) => (t === inProgress ? { ...t, titlePattern: "Pump offline for {since}", since: new Date(clock - 30_000).toISOString() }
      : t === closedOne ? { ...t, titlePattern: "Gate open for {since}", since: new Date(clock - 3 * 86_400_000).toISOString() } : t)) };
    const titleOf = (i, id) => i.tickets.find((c) => c.ticket === id)?.title;
    const said = (i, id) => JSON.stringify(all(i).filter((c) => c.ticket === id || c.erases?.[0] === id));
    const first = read();
    ck("a ticket 30 s old reads \"offline for 30s\", a closed fault \"open for 3d\", as a reading without memory",
      titleOf(first.issues, inProgress.id) === "Pump offline for 30s" && said(first.issues, closedOne.id).includes("Gate open for 3d") && says(first.issues, first.anew()),
      titleOf(first.issues, inProgress.id));
    ck("  ...read again at the same moment: the same cards, the same objects", read().issues === first.issues);
    clock += 5_000;
    // the page's own case: the villa's problems are not listed again (no report: the same view), the minute has not ticked
    const o = { fmData, cadence, now: new Date(NOW), entities, entityMap, resolvedRooms, tickets: true };
    const later = { issues: cardsKept(memory, first.view, o, [role, villaTimeZone()]), anew: () => cockpitIssues(first.view, o) };
    const made = remade(first.issues, later.issues);
    ck("5 s later, nothing else changed (no report, no tick of the minute): it reads \"offline for 35s\", as a reading without memory",
      titleOf(later.issues, inProgress.id) === "Pump offline for 35s" && says(later.issues, later.anew()), titleOf(later.issues, inProgress.id));
    ck("  ...only that ticket's card is made again (the closed fault still reads 3d; a ticket with a plain title is the card it was)",
      made.length === 1 && made[0].ticket === inProgress.id && titleOf(later.issues, plain.id) === plain.title
      && later.issues.tickets.find((c) => c.ticket === plain.id) === first.issues.tickets.find((c) => c.ticket === plain.id), keys(made));
    clock += 55_000;
    const minute = read(report(free, { last_updated: at(9) }));
    ck("a minute on, at another device's report: \"offline for 2min\" (30 s + 60 s, rounded), as a reading without memory",
      titleOf(minute.issues, inProgress.id) === "Pump offline for 2min" && says(minute.issues, minute.anew()), titleOf(minute.issues, inProgress.id));
    clock += 3_600_000;
    const hour = read();
    ck("an hour on: both read on (\"1h 2min\", \"3d 1h\"), as a reading without memory", titleOf(hour.issues, inProgress.id) === "Pump offline for 1h 2min"
      && said(hour.issues, closedOne.id).includes("Gate open for 3d 1h") && says(hour.issues, hour.anew()), titleOf(hour.issues, inProgress.id));
    last = hour.issues;
  } finally { Date.now = realNow; }
  last = read().issues;
}

console.log("\n  a batch of reports brings a device the villa did not have, or a read takes one away:");
{
  // a record naming two devices is on the card of the first the villa has (deviceGroups.recordCardOf)
  const absent = "sensor.room7_absent", there = ids[WITH_RECORDS + 9];
  const two = fmData.tickets.find((t) => t.status === "resolved" && t.entityId !== carded);
  fmData = { ...fmData, tickets: fmData.tickets.map((t) => (t === two ? { ...t, entityId: `${absent},${there}` } : t)) };
  const before = read();
  const cardOf = (i) => all(i).find((c) => c.erases?.[0] === two.id);
  ck("the record is on the card of the device the villa has", cardOf(before.issues)?.entityId === there && says(before.issues, before.anew()), cardOf(before.issues)?.entityId);
  ids.push(absent);
  const added = read(batch({ [absent]: { entity_id: absent, state: "12", attributes: { friendly_name: "Absent no more" }, last_changed: at(0), last_updated: at(0), context: { id: "" } },
    [free]: { last_updated: at(11) } }));
  ck("its other device arrives in a batch of reports (told as a batch): the record moves to its card in that reading, as a reading without memory",
    cardOf(added.issues)?.entityId === absent && says(added.issues, added.anew()), cardOf(added.issues)?.entityId);
  // gone again, the states told as a batch that set it (a batch never removes: whatever told it, the cards follow)
  const from = entities;
  const { [absent]: _gone, ...rest } = entities;
  entities = rest; ids.splice(ids.indexOf(absent), 1);
  const removed = read({ from, ids: [absent] });
  ck("  ...and back when that device is gone, told the same way", cardOf(removed.issues)?.entityId === there && says(removed.issues, removed.anew()), cardOf(removed.issues)?.entityId);
  last = removed.issues;
}

console.log("\n  the villa's time zone (set once the villa's configuration is read; every moment a card says is written in it):");
{
  const zoneBefore = villaTimeZone();
  setVillaTimeZone("Asia/Makassar");
  const here = read();
  ck("in one zone: the cards kept are the cards made anew", says(here.issues, here.anew()));
  const placed = (i) => messagePlaces({ ...i, announcements: villaNotes, villa: villaNotes, read: [] });
  const pills = (p) => p.visits.map((v) => v.item.card?.nextCheck?.pill);
  const villaNotes = [{ seq: 9100, at: at(-30), title: "Motion at the gate", to: "Owner", text: "seen", status: "Seen", photos: [], key: "visit:example", buttons: [],
    card: { title: "Motion at the gate", stage: "new", status: "Seen", since: at(-30), until: at(600), lines: ["seen"], room: "" } }];
  const placedHere = placed(here.issues);
  setVillaTimeZone("America/New_York");
  const there = read();
  ck("another zone, nothing else changed: the cards are read again and say their moments in it, as a reading without memory",
    there.issues !== here.issues && says(there.issues, there.anew()) && !says(there.issues, here.issues));
  const placedThere = placed(there.issues);
  ck("  ...and the villa's own alert's card says \"monitoring until\" in it (the Inbox's placing is made again)",
    pills(placedHere).length === 1 && pills(placedHere)[0].startsWith("monitoring until") && pills(placedThere)[0].startsWith("monitoring until")
    && pills(placedThere)[0] !== pills(placedHere)[0], [pills(placedHere), pills(placedThere)]);
  // (asked again with the very same cards and messages, the zone alone other)
  setVillaTimeZone("Asia/Makassar");
  const sameCards = placed(there.issues);
  ck("  ...asked with the same cards and messages after the zone alone moved: placed again, in that zone",
    pills(sameCards)[0] === pills(placedHere)[0] && pills(sameCards)[0] !== pills(placedThere)[0], pills(sameCards));
  setVillaTimeZone("America/New_York");
  ck("  ...the same zone again: the same cards, the same objects", read().issues === there.issues);
  if (zoneBefore) setVillaTimeZone(zoneBefore);
  last = read().issues;
}

done("✅ cards kept: a device report makes no card again; a record, a device or the clock makes only its own");
