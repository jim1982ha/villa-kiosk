// WHAT ONE EVENT COSTS DOES NOT GROW WITH THE STORES (owner, 2026-12-24, approved from the review page: "Every build
// counts how many cards VESTA rebuilds when one device reports, once at your size and once at three times your size. If
// the count grows with the number of tickets, the build is refused."). Until 2.496.1091 every device report made every
// card of the Inbox and the Tickets tab again, and no test saw it: they ran at a small size, and at ONE size.
//
// The same villa (400 devices, the same problems open now) read over generated stores at 1x (500 records, 350 of
// VESTA's messages) and at 3x (1,500 and 1,050: consistency/stores.mjs), through the app's own pieces as the page calls
// them (attentionOf, attentionFor, cockpitIssues.cardsKept, messagesModel.messagePlaces, fmApi.keepSameRecords,
// AnnouncementsContext.feedAfter). For each event that has nothing to do with the stores, WORK IS COUNTED, NEVER TIMED:
//   - cards made anew: the cards of Open issues, Watch, Closed, the Tickets tab and the Inbox's own lists that are not
//     the objects of the reading before;
//   - questions asked of the villa's devices (which card is this record on, is this device hidden, lost, critical...):
//     every call of the device list handed in, counted while the problems are listed and while the cards are read.
//   - records looked at: the records any field of which was read, counted the same two ways.
// The count at 3x must equal the count at 1x, or stay within the cards the event is about.
// ⚠️ NOT GUARDED, PRINTED AT THE END (measured 2026-12-24; each is work that grows with the stores and makes no card):
//   - listing the villa's problems looks at every record at every event (500 at 1x, 1,500 at 3x);
//   - a device a card names reporting, and the clock's minute: the reading of the cards looks at every record, and the
//     device's report asks each which card it is on (912 questions at 1x, 2,115 at 3x).
// Move a line of that list into the guarded checks when its reading stops walking the records.
import { ck, done } from "../consistency/check.mjs";
const { devicesOf } = await import("../consistency/devices.mjs");
const { storesOf, STORES_NOW: NOW, WITH_RECORDS } = await import("../consistency/stores.mjs");
const { attentionOf, attentionFor } = await import("@/config/attention");
const { cardsKept, cardsMemory } = await import("@/config/cockpitIssues");
const { messagePlaces } = await import("@/messages/messagesModel");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
const { keepSameRecords } = await import("@/fm/fmApi");
const { feedAfter } = await import("@/messages/AnnouncementsContext");
const { villaTimeZone } = await import("@/utils/villaClock");

const CADENCE = { checkMinutes: 5, nightlyAt: "02:00" };
const TICKETS = 500, MESSAGES = 350;

/** The villa over stores `x` times the owner's size: every event below played once, each with what it cost. */
function played(x) {
  const stores = storesOf({ tickets: TICKETS * x, messages: MESSAGES * x });
  const { ids, at } = stores;
  // every record looked at (any field of it read), by the part of the reading that looked
  const looked = { problems: new Set(), cards: new Set() };
  const watched = (t) => new Proxy(t, { get: (o, k, r) => { looked[asking].add(o.id); return Reflect.get(o, k, r); } });
  let entities = stores.entities, fmData = { ...EMPTY_FM_DATA, tickets: stores.tickets.map(watched) };
  let feed = feedAfter({ kept: [], loaded: false, fresh: null }, stores.messages, true, 0, null);
  const memory = cardsMemory(), entityMap = {}, resolvedRooms = {};
  // every question asked of the villa's devices, by the part of the reading that asked it
  const asked = { problems: 0, cards: 0 };
  let asking = "problems";
  const counted = (devices) => Object.fromEntries(Object.entries(devices).map(([k, v]) => [k, typeof v === "function" ? (...a) => { asked[asking]++; return v(...a); } : v]));
  const cardsOf = (r) => [...r.issues.open, ...r.issues.watched, ...r.issues.closed, ...r.issues.tickets,
    ...r.inbox.issues.open, ...r.inbox.issues.watched, ...r.inbox.issues.closed];
  let last = null;
  /** One reading, as the page makes it after an event. `pushed`: what a report set (entityStore.pushedChange). */
  const read = (pushed, now = NOW) => {
    asked.problems = asked.cards = 0;
    looked.problems.clear(); looked.cards.clear();
    asking = "problems";
    const devices = counted(devicesOf({ ids, unavailable: [], entities }));
    const view = attentionFor({ devices, ...attentionOf({ devices, entities, entityMap, resolvedRooms, fmData, cadence: CADENCE, now }) }, () => true);
    asking = "cards";
    const issues = cardsKept(memory, view, { fmData, cadence: CADENCE, now: new Date(now), entities, entityMap, resolvedRooms, tickets: true }, ["owner", villaTimeZone()], pushed);
    const reading = { issues, inbox: messagePlaces({ ...issues, announcements: feed.kept, read: [] }) };
    const had = new Set(last ? cardsOf(last) : []);
    const made = cardsOf(reading).filter((c) => !had.has(c));
    last = reading;
    asking = "problems";
    return { made, cards: cardsOf(reading), problemsAsked: asked.problems, cardsAsked: asked.cards, problemsLooked: looked.problems.size, cardsLooked: looked.cards.size };
  };
  const report = (id, patch) => { const from = entities; entities = { ...entities, [id]: { ...entities[id], ...patch } }; return { from, ids: [id] }; };
  const cost = (r) => { out.looked.push([r.problemsLooked, r.cardsLooked]); return { made: r.made.length, problemsAsked: r.problemsAsked, cardsAsked: r.cardsAsked }; };
  const about = (id) => (c) => c.entityId === id;

  const first = read();
  // a device no record names, and one that a record in progress and closed ones name
  const free = ids[WITH_RECORDS + 5], carded = stores.tickets[TICKETS * x - 480].entityId;
  const out = { size: { records: fmData.tickets.length, messages: feed.kept.length, cards: first.cards.length }, events: {}, looked: [] };

  out.events["a device no card names reports"] = cost(read(report(free, { state: "off", last_updated: at(1) })));
  {
    const r = read(report(carded, { state: "off", last_updated: at(2) }));
    out.looked.push([r.problemsLooked, r.cardsLooked]);
    out.events["a device a card names reports a reading no card shows"] = { made: r.made.length, problemsAsked: r.problemsAsked };
    out.notGuarded = r.cardsAsked;
  }
  {
    const r = read(report(carded, { attributes: { friendly_name: "Renamed thing" } }));
    out.named = { made: r.made.length, itsOwn: r.made.filter(about(carded)).length, naming: r.cards.filter(about(carded)).length, problemsAsked: r.problemsAsked };
  }
  out.events["the clock: a minute on"] = cost(read(undefined, NOW + 60_000));
  out.events["the clock: the minute after"] = cost(read(undefined, NOW + 120_000));
  {
    // the add-on answers "unchanged" to the tag held: the page keeps the record it has, the same object
    out.events["the record store answers \"unchanged\""] = cost(read(undefined, NOW + 120_000));
    // ...and read whole again saying the same (a return of the page): every record held is the record it was
    fmData = keepSameRecords(fmData, JSON.parse(JSON.stringify(fmData)));
    out.events["the record store read whole again, saying the same"] = cost(read(undefined, NOW + 120_000));
  }
  {
    feed = feedAfter(feed, [], false, 0, null);
    out.events["the messages' held read answers empty"] = cost(read(undefined, NOW + 120_000));
    feed = feedAfter(feed, feed.kept.map((m) => ({ ...m })), true, 0, null);
    out.events["the messages read whole again, saying the same"] = cost(read(undefined, NOW + 120_000));
  }
  return out;
}

const one = played(1), three = played(3);
const says = (a, b) => JSON.stringify(a) === JSON.stringify(b);
ck(`the stores: ${one.size.records} records, ${one.size.messages} messages (${one.size.cards} cards), then ${three.size.records} and ${three.size.messages} (${three.size.cards} cards)`,
  three.size.records === 3 * one.size.records && three.size.messages === 3 * one.size.messages && three.size.cards > 2.5 * one.size.cards, [one.size, three.size]);

console.log("\n  what each event costs, at 1x then at 3x (cards made anew; questions asked of the devices: listing the problems, reading the cards):");
for (const [name, a] of Object.entries(one.events)) {
  const b = three.events[name];
  const line = (c) => `${c.made} made, ${c.problemsAsked}${c.cardsAsked === undefined ? "" : ` + ${c.cardsAsked}`} asked`;
  ck(`${name}: ${line(a)} | ${line(b)}`, says(a, b), [a, b]);
}

console.log("\n  events that make no card at any size:");
for (const name of ["a device no card names reports", "a device a card names reports a reading no card shows", "the record store answers \"unchanged\"",
  "the record store read whole again, saying the same", "the messages' held read answers empty", "the messages read whole again, saying the same"])
  ck(`${name}: none`, one.events[name].made === 0 && three.events[name].made === 0, [one.events[name].made, three.events[name].made]);
{
  const names = Object.keys(one.events);
  const quiet = ["a device no card names reports", "the record store answers \"unchanged\"", "the messages' held read answers empty", "the messages read whole again, saying the same"];
  ck("a device no card names, an \"unchanged\" answer, the messages read again: for the cards no question is asked and no record looked at",
    quiet.every((n) => one.events[n].cardsAsked === 0 && three.events[n].cardsAsked === 0 && one.looked[names.indexOf(n)][1] === 0 && three.looked[names.indexOf(n)][1] === 0),
    quiet.map((n) => [one.events[n].cardsAsked, three.events[n].cardsAsked, one.looked[names.indexOf(n)][1], three.looked[names.indexOf(n)][1]]));
}
ck("the clock's minute makes again the cards that say a moment, as many at both sizes, and far fewer than there are",
  one.events["the clock: a minute on"].made > 0 && one.events["the clock: a minute on"].made < one.size.cards / 5, one.events["the clock: a minute on"].made);

console.log("\n  a device a card names reports another name:");
for (const [x, v] of [[1, one], [3, three]])
  ck(`${x}x: only the cards naming it are made again (${v.named.made} made, ${v.named.naming} name it)`,
    v.named.made > 0 && v.named.made === v.named.itsOwn && v.named.made <= v.named.naming, v.named);
ck("  ...and the problems are listed with as many questions at both sizes", one.named.problemsAsked === three.named.problemsAsked, [one.named.problemsAsked, three.named.problemsAsked]);

console.log("\n  not guarded, it grows with the stores: records looked at (listing the problems + reading the cards), at 1x | at 3x:");
Object.keys(one.events).forEach((name, i) => console.log(`    ${name}: ${one.looked[i].join(" + ")} | ${three.looked[i].join(" + ")}`));
console.log(`  not guarded: a device a card names reporting, the reading of the cards asks ${one.notGuarded} questions at 1x, ${three.notGuarded} at 3x`);

done("✅ cards growth: what a device report, the clock or an unchanged store costs is the same at three times the stores");
