// src/messages/messagesModel.ts
// The Cockpit's Messages tab (ticket 17 of "One inbox", owner 2026-10-28): what it lists, its filters' counts and the
// card open, from the open issues (config/cockpitIssues), the watched faults and the villa's
// announcements (messages/announcements), and what this tablet has not seen yet (ticket 18). One pure model every
// Messages screen reads; the later tickets add the reports and VESTA's conversation to it. Pure:
// tests/oracles/messages_model.mjs.

import { VILLA_ALERT_ORIGIN } from "@/fm/faultOrigin";
import { CARD_TONE_RANK, cardOfIssue, cardOfLine, cardOfLines, cockpitCard, leadLine, othersFirst, saysWord, toldShown, type CardLine, type CardView } from "@/config/cockpitCard";
import { cardFocused, groupAttention, type AttentionItem, type VillaHealthLevel } from "@/config/attention";
import { countOf } from "@/utils/countOf";
import type { Doors } from "@/auth/doors";
import { alertStage, incidentKey, statusWords, versionOf, VISIT_PRESS, type Announcement, type VillaCardFields } from "./announcements";
import { WORK_ACTIONS, type WorkAction, type WorkActionKind } from "@/fm/deviceWork";
import { STAGE_WORDS } from "@/fm/fmEngine";
import { QUIET_PILL } from "@/fm/tone";
import { byTime, stillKept } from "./feed";
import { villaTime, villaTimeZone, wallClock } from "@/utils/villaClock";

export type MessagesFilter = "issues" | "notifications" | "reports" | "visits";

/** The filters, in their order on their one line. ⚠️ NO "ALL" (owner, 2026-10-30: "remove the All tab, and make Issues
 *  the default"): each filter lists one kind. */
export const FILTERS: readonly { id: MessagesFilter; label: string }[] = [
  // ⚠️ "ISSUES", NOT "OPEN ISSUES" (owner, 2026-10-28): it lists a problem's whole life — open, watched, closed —
  // its count the open ones only
  { id: "issues", label: "Issues" },
  // ⚠️ THE WHOLE WORD, ON EVERY SCREEN (owner, 2026-11-01: "Notifications if it fits"): the three fit a 360px phone
  // in the one choice control (measured 301px with a two-figure count, on a 324px line), so its short "Notifs" went
  { id: "notifications", label: "Notifications" },
  // ticket 20 of "One inbox": the facility manager's daily, weekly and monthly reports, the night check's message
  { id: "reports", label: "Reports" },
  // ⚠️ THE VILLA'S RINGS AND VISITS ALONE (owner, 2026-12-06, option B1): open and closed (tellsVisit), and ONLY there
  // (owner, 2026-12-14: "#318-P1" under Notifications and under Visits, "so we never see double reports or faults or
  // cards, for a single case"): its count the visits waiting for someone, as Issues counts the open ones
  { id: "visits", label: "Visits" },
];

export type MessageItem =
  | { kind: "issue"; key: string; card: CardView }
  | { kind: "notification"; key: string; announcement: Announcement }
  | { kind: "report"; key: string; announcement: Announcement };

interface MessagesView {
  /** Each filter with its count (Issues: the open issues; Visits: the visits waiting, inboxPlaces; the others none). */
  filters: { id: MessagesFilter; label: string; count: number | null }[];
  /** How many open issues there are, whatever the filter: the Open issues heading's count (listedIssues). */
  openCount: number;
  /** The open issues, in their order; then the watched faults and VESTA's cards of alerts that cleared (placeOf
   *  "watch"), folded after them, never counted. */
  issues: MessageItem[];
  watched: MessageItem[];
  /** The announcements, newest first. */
  notifications: MessageItem[];
  /** What is over — a closed fault (VESTA's message of its alert inside its card), VESTA's card "#90-P2 (closed)" no
   *  fault holds, the villa's own ✅ message — newest first: their own folded section, after Watch (owner, 2026-10-28), never among the notifications (announcements.alertStage). */
  closed: MessageItem[];
  /** VESTA's reports, newest first: their own filter and section, never among the notifications. */
  reports: MessageItem[];
  /** The villa's rings and visits, the ones waiting first, then the others, each newest first (inboxPlaces): listed
   *  here and nowhere else. */
  visits: MessageItem[];
  /** What Notifications says when it lists nothing (NOTHING_YET, or NOTHING_WAITING when finished records sit under
   *  Issues › Closed). */
  notificationsEmpty: string;
  /** The notification or report open: the one asked for when listed; null: every one folded (owner, 2026-11-01), so an
   *  item that went never leaves another open by itself. Issues are never folded. */
  selected: MessageItem | null;
  /** Which parts the filter shows: the issues' (Open issues, Watch, Closed), the notifications', the reports'. */
  shows: { issues: boolean; notifications: boolean; reports: boolean; visits: boolean };
}

/** A notification's key: VESTA's card its thread's (one card per alert, replaced as VESTA rewrites it); an
 *  announcement's own key (a ring and its rewrite are one line, kept while it is rewritten), else its number in the
 *  add-on's store. */
const noteKey = (a: Announcement) => (a.feed === "vesta" ? `v:${a.key}` : a.key ? `k:${a.key}` : `n${a.seq}`);

/** VESTA's report (the job that sent it is named): listed under Reports, never as a notification. */
export const isReport = (a: Announcement): boolean => !!a.report;

/** Where a record no issue holds and that tells no visit is listed. */
export type Place = "notification" | "report" | "watch" | "closed";

/** ⚠️ THE ONE RULE OF WHERE A RECORD IS LISTED (architecture review 2026-10-29, round 2: the list and the unread mark
 *  each had their own, and they drifted three times — the mark lit for what the list put elsewhere, or not for what it
 *  showed): a report under Reports; an alert by its stage — over in Watch (cleared, still watched) or Closed, "parked in
 *  Watch or Closed" (owner, 2026-10-28), else a notification —; any other record that asked and is answered or over
 *  (isFinished) in Closed; anything else a notification. ⚠️ NOTIFICATIONS HOLD WHAT STILL WAITS FOR SOMEONE (owner,
 *  2026-10-29: "anything finished goes to Closed … in a generic and consistent way"): answered approvals and every ring
 *  sat there for ever. messagesView lists by it, messagePlaces counts by it. VESTA's card of an alert with an issue is the
 *  issue's (cardsOfIssue), before this. */
export function placeOf(a: Announcement): Place {
  if (isReport(a)) return "report";
  const s = alertStage(a);
  if (s === "watch" || s === "closed") return s;
  return s === null && isFinished(a) ? "closed" : "notification";
}

/** A record whose question is answered or over: it offered buttons (the add-on's `asked`, agent-contract.json `_asked`)
 *  and offers none now — whoever asked (VESTA's approval, the villa's ring, any later one). Pure. */
export const isFinished = (a: Announcement): boolean => a.asked === true && a.buttons.length === 0;

/**
 * ⚠️ A RING OR A VISIT (owner, 2026-12-06, option B1: the Inbox's Visits): the villa's own announcement (never VESTA's
 * card, never a report) that is one of
 *  - a VISIT CARD: its key is a visit's (`visit:<id>`, VISIT_PRESS.keyPrefix: the key the villa's presence guard gives
 *    each visit's one announcement, the one its Done · Not a problem · Open Ticket · Need help are pressed by);
 *  - a RING: it offers, or offered, a button (the doorbell's Unlock; `asked` once it was answered or timed out).
 * Not "a key and a photo" (the prototype's): a photo is not named to a profile that may not view cameras, and an
 * alert with a snapshot has one too. Pure: tests/oracles/inbox_choices.mjs.
 */
export function isVisit(a: Announcement): boolean {
  if (a.feed !== undefined || a.key === null || isReport(a)) return false;
  const visitCard = a.key.startsWith(VISIT_PRESS.keyPrefix) && a.key.length > VISIT_PRESS.keyPrefix.length;
  return visitCard || a.buttons.length > 0 || a.asked === true;
}

/** Whether `a` tells a ring or a visit: one itself (isVisit), or VESTA's card that took one of the villa's over
 *  (supersedes: the visit's key or run among its `takes`), so a visit VESTA tells is still one. `villa`: the villa's own
 *  announcements, before VESTA's cards took any over (AnnouncementsContext `villa`). Pure. */
export function tellsVisit(a: Announcement, villa: readonly Announcement[]): boolean {
  if (isVisit(a)) return true;
  if (a.feed !== "vesta") return false;
  // the villa's rings and visits, picked out once per list (a list is never changed in place): every card of the
  // Inbox asks, for each of its lines
  // ...as what `supersedes` asks of them: a card of VESTA's stands in place of one of the villa's by its `takes` alone
  // (a run or a key of that one; never by its own key: two feeds), so the runs and the keys of the visits are two
  // tables, and a card is asked of them, not of every visit (the runtime scan, 2026-12-24: every card of every visit)
  let visits = VISITS.get(villa);
  if (!visits) {
    const all = villa.filter(isVisit);
    VISITS.set(villa, visits = { runs: new Set(all.map((v) => v.run)), keys: new Set(all.map((v) => v.key)) });
  }
  const { runs, keys } = visits;
  return (a.takes ?? []).some((t) => runs.has(t) || keys.has(t));
}
const VISITS = new WeakMap<readonly Announcement[], { runs: Set<string | undefined>; keys: Set<string | null> }>();

/** The record an Inbox item tells a ring or a visit by (tellsVisit): a notification's own, an issue's line's message (the
 *  villa's visit card, or VESTA's card of it); null for any other item. Its photos are the visit's. Pure. */
export function visitOf(item: MessageItem, villa: readonly Announcement[]): Announcement | null {
  const told = item.kind === "issue" ? item.card.lines.flatMap((l) => (l.told ? [l.told] : [])) : [item.announcement];
  return told.find((a) => tellsVisit(a, villa)) ?? null;
}

/** When a ring or a visit came: its card's line's first moment (the visit's first send), else the record's (firstMoment).
 *  Pure. */
function visitAt(item: MessageItem, a: Announcement): number {
  const line = item.kind === "issue" ? item.card.lines.find((l) => l.told === a) : undefined;
  return Date.parse(line?.openedAt ?? firstMoment(a) ?? a.at) || 0;
}

/** One record's identity on the page: two feeds number apart, so VESTA's numbers are marked. */
export const idOf = (a: Announcement): string => `${a.feed === "vesta" ? "v" : ""}${a.seq}`;

/** The issues as Messages lists them, each as told (issueAsTold): VESTA's open, watched and closed cards and the villa's
 *  own alerts no fault holds (villaAlertCards), the open ones in their colour's order (CARD_TONE_RANK). The one list the
 *  Open issues heading, its filter, its empty line and the top bar's badge all count.
 *  ⚠️ "OPEN ISSUES 0" ABOVE A VISIT (architecture review, 2026-11-12): the villa's own cards were added in three
 *  places, so with VESTA away the filter said 1, the heading 0 with "Nothing needs attention." over the visit's card,
 *  and the top bar nothing. Pure. */
export function listedIssues({ open, watched, closed = [] }: {
  open: readonly CardView[]; watched: readonly CardView[]; closed?: readonly CardView[];
}, announcements: readonly Announcement[]): { open: CardView[]; watched: CardView[]; closed: CardView[] } {
  const villa = villaAlertCards(announcements);
  const told = (c: CardView) => issueAsTold(c, announcements);
  return {
    open: [...open, ...villa.open].map(told).sort((a, b) => CARD_TONE_RANK[a.tone ?? "warn"] - CARD_TONE_RANK[b.tone ?? "warn"]),
    watched: watched.map(told),
    closed: [...closed, ...villa.closed].map(told),
  };
}

/**
 * ⚠️ THE VILLA'S OWN ALERT IS AN ALERT'S CARD (owner, 2026-11-07: VESTA stopped, a visit showed under Notifications as a
 * bell card, "TEST: Test door opened while the villa is empty" with its first line only, no photo, while Telegram had the
 * villa's whole story; rules: "Never in the critical path", "One card, every case"). A villa announcement that is an
 * alert (its stage) and is rewritten at each step (its `key`: a visit's one announcement, "visit:<id>") is drawn as every
 * alert is: under Open issues while it is open, under Closed once over. VESTA's card takes its place by that key
 * (supersedes, shownTogether) the moment VESTA tells it, its fault then holding it. Pure: tests/oracles/messages_model.mjs.
 *
 * ⚠️ ONE CARD, WHOEVER TELLS THE VISIT (architecture review of 2026-11-07, card 4): this card was rebuilt here field by
 * field (its name, its time, its state, its pill, its buttons: each added again by hand after VESTA's card had it). It
 * is now VESTA's card's own builder's (attention.groupAttention, cockpitCard.cockpitCard, the told line issueAsTold
 * joins), fed by two thin adapters: VESTA's fault and message, and the villa's facts (villaFields: the blueprint's
 * `card`, its text read only for a card that has none). What differs is only what the villa does not have: no chip (it
 * numbers no alert) and its own four buttons (visitActions), pressed through the add-on to the villa as on Telegram.
 * Over: the closed stage's word, its bottom line ("Done on Telegram on … by Jm") its who line, in the grey of what is over.
 */
export function villaAlertCards(kept: readonly Announcement[]): { open: CardView[]; closed: CardView[] } {
  const open: CardView[] = [], closed: CardView[] = [];
  for (const a of kept) {
    const f = a.feed === undefined && a.key !== null && !isReport(a) ? villaFields(a) : null;
    if (!f) continue;
    // made once per record (a record is never changed in place, and its card says nothing of the clock: the villa's
    // alert has no check of VESTA's, its "monitoring until" is the record's own)
    // ...in the villa's time zone: its moments ("monitoring until 06:40") are written in it
    const had = VILLA_CARD.get(a), zone = villaTimeZone();
    const card = had && had.zone === zone ? had.card : villaCard(a, f);
    if (card !== had?.card) VILLA_CARD.set(a, { zone, card });
    (card.look === "closed" ? closed : open).push(card);
  }
  return { open, closed };
}

const VILLA_CARD = new WeakMap<Announcement, { zone: string | undefined; card: CardView }>();

/** A villa alert's facts, the card's one input: its own (the blueprint's `card`), else read from its text, for a card
 *  kept before or a blueprint not sending them: its lines split, its state cut before ", monitoring until …", its first
 *  send the earliest moment it holds (firstMoment). null: no alert (no stage). Pure. */
export function villaFields(a: Announcement): VillaCardFields | null {
  if (a.card) return { ...a.card, since: a.card.since || firstMoment(a) || "" };
  const stage = alertStage(a);
  if (!stage) return null;
  const over = stage === "watch" || stage === "closed";
  const cut = over ? -1 : a.status.indexOf(", ");
  return { title: a.title, stage, status: cut < 0 ? a.status : a.status.slice(0, cut).trim(), since: firstMoment(a) ?? "",
    until: cut < 0 ? "" : (onVillaDayOf(a.status.slice(cut + 2), a.at, "after") ?? ""), lines: a.text.split("\n").map((l) => l.trim()).filter(Boolean), room: "" };
}

/** The card of a villa alert, from its facts: built as VESTA's card of the same visit is (one fault line of the
 *  alert's, its device's name and room, its first send its time, "monitoring until" in its pill: cockpitCard), the
 *  villa's message its told line (its title its words when a device names the card, its lines under "Status:"). */
function villaCard(a: Announcement, f: VillaCardFields): CardView {
  const over = f.stage === "watch" || f.stage === "closed";
  const named = !!(a.device && a.entityId);
  const room = f.room || undefined;
  const item: AttentionItem = { id: `villa:${a.key}`, kind: "fault", title: named ? a.device! : f.title, source: "alert", stage: "fault",
    origin: VILLA_ALERT_ORIGIN,
    ...(room ? { room } : {}), ...(named ? { entityId: a.entityId, device: { key: a.entityId!, label: a.device!, names: [a.device!], ...(room ? { room } : {}) } } : {}),
    ...(f.since ? { openedAt: f.since } : {}), ...(!over && f.until ? { monitoredUntil: f.until } : {}) };
  const base = cockpitCard(groupAttention([item])[0], null);
  const key = `villa:${a.key}`;
  const told: Announcement = { ...a, text: named ? f.title : "", story: f.lines, status: over ? "" : f.status };
  const line: CardLine = { ...base.lines[0], key, text: "", records: [], asked: null, told,
    actions: over || !a.record ? [] : visitActions(a.key!), ...(over && f.status ? { who: statusWords(f.status) } : {}) };
  if (!over) return { ...base, key, lines: [line] };
  return { ...base, key, lines: [line], nextCheck: null, lead: { sources: base.lead?.sources ?? ["alert"], severities: ["lost"] },
    status: [{ text: STAGE_WORDS.closed.card, tone: QUIET_PILL }], tone: "lost", look: "closed", ...(a.at ? { closedAt: a.at } : {}) };
}

/** When the villa's message was first sent: its `since` (kept by the add-on since 2.496.742), else, for one kept before,
 *  the earliest moment it holds — a photo's time, its first line's time ("Seen at Parking, 07:09", on its own last
 *  step's day at the villa, the day before when later than it), its last step's. ⚠️ OWNER, 2026-11-07: a visit kept before showed its
 *  close (07:16) for its first send (07:09). Pure. */
export function firstMoment(a: Pick<Announcement, "since" | "at" | "photos" | "text">): string | null {
  if (a.since) return a.since;
  const last = Date.parse(a.at ?? "");
  const times = a.photos.map((p) => Date.parse(p.at)).filter(Number.isFinite);
  const line = onVillaDayOf(a.text.split("\n").map((l) => l.trim()).find(Boolean) ?? "", a.at, "before");
  if (line) times.push(Date.parse(line));
  if (Number.isFinite(last)) times.push(last);
  return times.length ? new Date(Math.min(...times)).toISOString() : a.at || null;
}

/** The first "07:09" of `words` as a moment on the villa's clock, on the day of `ref`: the day before when later than
 *  it ("before": a line it tells of), the day after when earlier ("after": until when it is monitored); null without
 *  a time or a moment. Pure. */
function onVillaDayOf(words: string, ref: string | undefined, side: "before" | "after"): string | null {
  const last = Date.parse(ref ?? ""), m = /\b(\d{1,2}):(\d{2})\b/.exec(words);
  if (!m || !Number.isFinite(last)) return null;
  const w = wallClock(last), on = (day: number) => villaTime(w.year, w.month, day, Number(m[1]), Number(m[2]));
  const t = side === "before" ? (on(w.day) > last ? on(w.day - 1) : on(w.day)) : (on(w.day) < last ? on(w.day + 1) : on(w.day));
  return new Date(t).toISOString();
}

/** The buttons of the villa's own open visit card (its key `visit:<id>`), in the order of every card's (Done · Not a
 *  problem · Open Ticket · Need help, deviceWork.overviewActions), each the villa's option (ha-commands.json
 *  visitPress); none for any other villa alert. Pure. */
export function visitActions(key: string): WorkAction[] {
  if (!key.startsWith(VISIT_PRESS.keyPrefix) || key.length === VISIT_PRESS.keyPrefix.length) return [];
  const kinds: WorkActionKind[] = ["done", "notAProblem", "openTicket", "needHelp"];
  return kinds.flatMap((kind) => {
    const option = VISIT_PRESS.options[kind];
    return option ? [{ kind, ids: [key], ...WORK_ACTIONS[kind], step: { kind: "visit" as const, option } }] : [];
  });
}

/** VESTA's card of each alert an open issue carries, in the order of its lines (its thread `incident:<n>`, the Agent's
 *  kiosk_messages.thread_key): what the issue shows above its own buttons, as Telegram shows it. Pure. */
export function cardsOfIssue(card: CardView, kept: readonly Announcement[]): Announcement[] {
  return card.lines.flatMap((l) => { const a = messageOfLine(l, kept); return a ? [a] : []; });
}

/** VESTA's card of one line's alert (its thread `incident:<n>`), or null: the line's message inside the issue's one card
 *  (issueAsTold). Pure. */
export function messageOfLine(line: CardView["lines"][number], kept: readonly Announcement[]): Announcement | null {
  return messageOfAlert(line.alertNumber, kept);
}

/** VESTA's card of alert `n` (its thread `incident:<n>`), or null: what an issue's line draws (messageOfLine), and a
 *  ticket's card in the Tickets tab (the ticket's alert is listed nowhere else: messagePlaces "ticket"). Pure. */
export function messageOfAlert(n: number | undefined, kept: readonly Announcement[]): Announcement | null {
  if (n === undefined) return null;
  const key = incidentKey(n);
  // a short list is looked through (a notice asks about one message); the page's is indexed once per list: each line of
  // each card asks, hundreds of times per reading
  if (kept.length < 8) return kept.find((a) => a.feed === "vesta" && a.key === key) ?? null;
  let byKey = VESTA_BY_KEY.get(kept);
  if (!byKey) {
    VESTA_BY_KEY.set(kept, byKey = new Map());
    for (const a of kept) if (a.feed === "vesta" && a.key !== null && !byKey.has(a.key)) byKey.set(a.key, a);
  }
  return byKey.get(key) ?? null;
}
/** VESTA's messages of one kept list by their key, the first of each (messageOfAlert); a list is never changed in place. */
const VESTA_BY_KEY = new WeakMap<readonly Announcement[], Map<string, Announcement>>();

/** A message's title split as its line draws it: its alert's name as Telegram writes it ("#100-P1": the strip's chip,
 *  the record's own name when the record knows no priority), and its other words (Telegram's step word, ", Existing" — "(existing)"
 *  and its roles before 2027-01-02 —, which the card's state says, dropped). ⚠️ THE CHIP IS THE NAME (architecture review, 2026-11-05: "#100-P1
 *  (existing)" under the strip's "#100-P1"). A title not opening with alert `n`'s name is all words. Pure. */
export function toldTitle(title: string, n: number): { name?: string; words: string } {
  const m = new RegExp(`^#${n}(?:-[A-Za-z0-9]+)?(?![A-Za-z0-9])`).exec(title);
  if (!m) return { words: title };
  const rest = title.slice(m[0].length).replace(/^\s*·\s*/, "").trim();
  return { name: m[0], words: /^(?:, (?:New|Existing|Escalation|Cleared|Closed)|(?:, .+ )?\([a-z]+\))$/.test(rest) ? "" : rest };
}

/**
 * ⚠️ AN ISSUE AS TOLD: JOINED TO VESTA'S MESSAGES ONCE (architecture review round 13, 2026-11-01): the card was put
 * together before VESTA's messages were joined to it, then each screen reworded it on its own, or did not. The Inbox's
 * line said "Missing, in progress: #100-P1 · …", its opened card "Missing, #100-P1 (existing)", the Watch line
 * "#92-P2 · …" or "#92-P2 (cleared)"; four fixes in a row were this one cause ("said once", "Missing beside its alert",
 * "icons say every problem", "an alert leads its row").
 *
 * Each line VESTA holds a message for is named as Telegram names the alert, by its strip's chip ("#100-P1"; its words
 * the title's others: toldTitle), and nothing else, whatever the device (owner, 2026-11-01: "Missing, #100-P1" was one kind of card with its own format:
 * a device's state is the card's status pill, CardView.status). The message is the line's (`told`: its words in place of its short story) and, on the Watch list, its Status says how it closed (no
 * closing line of the card's own: said once, owner 2026-10-29). The card's other problems come first as "Also: …"
 * (othersFirst, owner 2026-10-30). The card and the Watch card read THIS card. Pure.
 */
export function issueAsTold(card: CardView, kept: readonly Announcement[]): CardView {
  // told once per card and the messages its lines hold (cards and messages are never changed in place): a new
  // message tells one card again, not the Inbox's every card
  const messages = card.lines.map((l) => messageOfLine(l, kept));
  const had = AS_TOLD.get(card);
  if (had && had.messages.length === messages.length && had.messages.every((a, i) => a === messages[i])) return had.told;
  const told = toldBy(card, messages);
  AS_TOLD.set(card, { messages, told });
  return told;
}
const AS_TOLD = new WeakMap<CardView, { messages: (Announcement | null)[]; told: CardView }>();
function toldBy(card: CardView, messages: readonly (Announcement | null)[]): CardView {
  const lines = card.lines.map((l, i) => {
    const a = messages[i];
    if (!a) return l;
    const { name, words } = toldTitle(a.title, l.alertNumber!);
    return { ...l, text: words, ...(name ? { alertLabel: name } : {}), closing: card.look === "watched" ? null : l.closing, told: a };
  });
  // ⚠️ A PILL NEVER REPEATS THE CARD'S WORDS (owner, 2026-11-01: "Missing" beside "… is missing from the villa's system"):
  // a state its lines say already is no pill; a state nothing says stays one (a device with no fault: "Unavailable")
  // ...except on a ticket's one card (cockpitCard.ticketCard): its device's live state is always its first line (owner,
  // 2026-12-14: a ticket's card says its device's live state; review of the ticket's one card)
  const said = card.ticket === undefined ? lines.flatMap((l) => [l.text, l.told?.title ?? "", l.told?.text ?? ""]) : [];
  const unsaid = (s: { text: string }) => !said.some((words) => saysWord(words, s.text));
  const status = card.status?.filter(unsaid);
  // ...nor a problem's own state, in its header on a card of several (cockpitCard.lineStrip)
  return othersFirst({ ...card, lines: lines.map((l) => (l.state ? { ...l, state: l.state.filter(unsaid) } : l)), ...(status ? { status } : {}) },
    (l) => l.told !== undefined);
}

/** ⚠️ THE CARD THE COCKPIT DRAWS FOR A MESSAGE (UI scan, 2026-11-10; the rules: "the same name and the same Status
 *  everywhere"): VESTA's message of an alert, the issue holding that alert, as told (issueAsTold, `a` its message; its
 *  alert's own problem when the card holds several: cardOfLine); the villa's own alert, its card (villaAlertCards);
 *  null for what the Cockpit lists as a notification (a ring, an approval, an alert whose issue is not read yet). The
 *  notice over the villa draws this card's head, so it names the alert, its device, its time and its state as its
 *  card does. From the same pieces messagePlaces lists by. Pure. */
export function cardOfMessage(a: Announcement, { open, watched, closed = [], tickets = [], announcements }: {
  open: readonly CardView[]; watched: readonly CardView[]; closed?: readonly CardView[];
  /** The tickets' cards (config/cockpitIssues `tickets`): a ticket's alert is drawn as its ticket's card, listed in the
   *  Tickets tab alone (owner, 2026-12-14). */
  tickets?: readonly CardView[];
  announcements: readonly Announcement[];
}): CardView | null {
  if (a.feed !== "vesta") {
    const villa = villaAlertCards([a]);
    return villa.open[0] ?? villa.closed[0] ?? null;
  }
  const card = [...open, ...watched, ...closed, ...tickets].find((c) => c.lines.some((l) => messageOfLine(l, [a])));
  if (!card) return null;
  // `a` first: its line tells this message, whatever step the page keeps of it
  const told = issueAsTold(card, [a, ...announcements]);
  const line = told.lines.find((l) => l.told === a);
  return line && told.lines.length > 1 ? cardOfLine(told, line) : told;
}

/** What a card's notice says after its state: the first of its words, as an announcement's notice says them
 *  (announcementWords: a step says what changed, its bottom line, unless the state says it already: toldShown). Pure. */
export function cardWords(card: Pick<CardView, "lines" | "look">, opts: { step?: boolean } = {}): string {
  const line = leadLine(card), told = line && toldShown(line, card);
  if (!line || !told) return line?.text ?? "";
  return announcementWords({ ...told, text: line.text || told.text || told.story?.[0] || "" }, opts).line;
}

// the list's one order (feed.byTime): two feeds' numbers do not compare

/**
 * What the tablet lists as notifications (tickets 26-27 of "One inbox", owner 2026-10-28: "update the existing card,
 * the same way it is done on Telegram"): VESTA's cards, and the villa's own announcements EXCEPT those a card took over —
 * an alert VESTA took over is ONE card, whatever the villa sent for it (the alert, its repeat, its all-clear), as on
 * Telegram. Without VESTA (stopped, not installed) nothing is taken over and the villa's own show, so the list never
 * goes blank. Oldest first. Pure: tests/oracles/messages_model.mjs.
 */
export function shownTogether(villa: readonly Announcement[], vesta: readonly Announcement[]): Announcement[] {
  // ⚠️ EVERY ONE OF THE VILLA'S WAS ASKED OF EVERY CARD (the runtime scan, 2026-12-24: at every arriving message, growing
  // with the two lists multiplied). What `supersedes` asks of the cards, answered from two tables read once: the newest
  // number under each key of each feed, and who takes each run or key (two takers at most are kept: enough to tell
  // "another than itself").
  const newest = new Map<Announcement["feed"], Map<string, number>>();
  const takers = new Map<string, Announcement[]>();
  for (const c of vesta) {
    if (c.key !== null) {
      let of = newest.get(c.feed);
      if (!of) newest.set(c.feed, of = new Map());
      if (c.seq > (of.get(c.key) ?? -Infinity)) of.set(c.key, c.seq);
    }
    for (const t of c.takes ?? []) {
      const by = takers.get(t);
      if (!by) takers.set(t, [c]);
      else if (by.length < 2 && by[0] !== c) by.push(c);
    }
  }
  const taken = (a: Announcement, t: string | null | undefined) => (takers.get(t as string) ?? []).some((c) => c !== a);
  const replaced = (a: Announcement) => (a.key !== null && (newest.get(a.feed)?.get(a.key) ?? -Infinity) > a.seq)
    || (a.feed !== "vesta" && (taken(a, a.run) || (a.key !== null && taken(a, a.key))));
  return [...villa.filter((a) => !replaced(a)), ...vesta].sort(byTime);
}

/**
 * Whether `newer` stands in place of `older` — ⚠️ THE ONE RULE (owner, 2026-10-28: "the same code … consistently used"),
 * read by the Messages list (shownTogether) and by the notice (noticeModel), on arrival and against what is kept: its
 * rewrite (the same key, the same feed: a ring answered, VESTA's card at its next step), or VESTA's card that took the
 * villa's own message over: its run, or its key, among the card's `takes` (a visit's one announcement, rewritten at each
 * step, each by another run: "One visit, one story", 2026-11-06). Pure.
 */
export const supersedes = (newer: Announcement, older: Announcement): boolean => newer !== older
  && ((newer.key !== null && newer.key === older.key && newer.feed === older.feed && newer.seq > older.seq)
    || (older.feed !== "vesta" && (newer.takes ?? []).some((t) => t === older.run || (older.key !== null && t === older.key))));

/** Every kept message a delete of `a` removes: `a`, and each of the villa's own it stands in place of (supersedes: a
 *  VESTA card's `takes`). ⚠️ OWNER, 2026-12-18: #336's card was deleted, and came back at once from the villa's visit
 *  message it had taken over. Pure. */
export const messagesToErase = (a: Announcement, villa: readonly Announcement[]): Announcement[] =>
  [a, ...villa.filter((v) => v.feed !== "vesta" && supersedes(a, v))];

/** What the page holds after `incoming`: each one added once, a rewrite (same key, a newer number) in place of what
 *  it rewrites, an older copy never over a newer. Ordered by number, oldest first, as the add-on keeps them. */
export function mergeAnnouncements(held: readonly Announcement[], incoming: readonly Announcement[]): Announcement[] {
  // each record once (a re-read brings the same number again), then none another stands in place of (supersedes)
  const all = [...new Map([...held, ...incoming].map((a) => [idOf(a), a] as const)).values()];
  // ⚠️ EVERY RECORD WAS ASKED OF EVERY OTHER (audit, 2026-12-24: 47 ms at 1,500 messages, at every arriving one). What
  // `supersedes` asks, answered from two tables read once: the newest number under each key of a feed, and who takes
  // each run or key (two takers at most are kept: enough to tell "another than itself").
  const newest = new Map<string, number>();
  const takers = new Map<string, Announcement[]>();
  const keyOf = (a: Announcement) => `${a.feed ?? ""}\n${a.key}`;
  for (const a of all) {
    if (a.key !== null && !((newest.get(keyOf(a)) ?? -Infinity) >= a.seq)) newest.set(keyOf(a), a.seq);
    for (const t of a.takes ?? []) {
      const by = takers.get(t);
      if (!by) takers.set(t, [a]);
      else if (by.length < 2 && by[0] !== a) by.push(a);
    }
  }
  const taken = (a: Announcement, t: string | null | undefined) => (takers.get(t as string) ?? []).some((b) => b !== a);
  const replaced = (a: Announcement) => (a.key !== null && (newest.get(keyOf(a)) as number) > a.seq)
    || (a.feed !== "vesta" && (taken(a, a.run) || (a.key !== null && taken(a, a.key))));
  return all.filter((a) => !replaced(a)).sort((x, y) => x.seq - y.seq);
}

/** What a read of the add-on's feed (messages/feed watchFeed) changes on the page: what it holds now, and what just
 *  ARRIVED for the notice — every one of a read that is not a baseline, oldest first, each saying whether it rewrites
 *  one the page already held (the ring answered, timed out: it never takes the screen again). ⚠️ DECIDED FROM WHAT THE
 *  PAGE HELD (review Q 1, 2026-10-28): the notice kept its own memory of the rings it had shown, empty after a reload or
 *  a wake-up, so the rewrite of a ring the page had read in its baseline took the whole screen a second time.
 *  ⚠️ EVERY ONE, not the newest alone (review Q round 2): a ring arriving with another in one read was never shown. */
export function afterRead(held: readonly Announcement[], items: readonly Announcement[], full: boolean, first = 0,
  kept: readonly number[] | null = null):
  { kept: Announcement[]; arrived: { announcement: Announcement; rewrite: boolean }[] } {
  // ⚠️ WHAT THE ADD-ON NO LONGER KEEPS GOES (review Q round 2): a tablet left on kept every announcement it ever read —
  // past the records-kept days, their photos refused — while one opened later listed what the add-on keeps
  // ...and one erased (held, then the superadmin code: owner, 2026-10-29), named no longer in what it keeps
  const merged = mergeAnnouncements(full ? [] : stillKept(held, first, kept), items);
  if (full) return { kept: merged, arrived: [] };
  const arrived = [...items].sort((x, y) => x.seq - y.seq)
    .map((a) => ({ announcement: a,
      was: a.key !== null ? held.find((h) => h.key === a.key && h.feed === a.feed && h.seq < a.seq) : undefined }))
    // ⚠️ A QUIET REWRITE IS NO NEWS (ticket 27): VESTA redraws a card whose bottom line stays (a title retouched, its
    // words translated) — on Telegram a quiet edit, never a ping; a new step (reminder, escalation, cleared) changes it
    // ⚠️ A STEP THAT DID NOT RING IS NO NEWS EITHER (owner, 2026-11-08, visit #154: "fewer notifications for one
    // issue"): only the first alert, its return, a stronger step and the one reminder ring on Telegram; VESTA marks
    // every other step `quiet`, and the tablet pops nothing up for it (the card itself changes as always)
    .filter(({ announcement: a, was }) => !(a.feed === "vesta" && (a.quiet || (was && was.status === a.status))))
    .map(({ announcement, was }) => ({ announcement, rewrite: was !== undefined }));
  return { kept: merged, arrived };
}

/** An announcement in words, the same on every screen (review Q 5): its title, the line under it — the first of
 *  what it says, else its bottom line ("✅ Done at 10:00") — and when it came. The notice draws "title · line", the
 *  Messages list the two lines. */
export function announcementWords(a: Announcement, { step = false }: { step?: boolean } = {}):
  { title: string; line: string; at: string } {
  // ⚠️ A REWRITE SAYS WHAT CHANGED (owner, 2026-10-29: refused, its notice still read "Approval request · Turn on Indoor
  // Top?" as if it waited): the notice of a rewrite (`step`: a reminder, a decision, a ring answered) says its bottom line
  return { title: a.title, line: (step && a.status) || summaryLines(a.text)[0] || a.status, at: a.at };
}

/** How many lines a folded card says of its words (foldedLines): a report's first sections, a notification's lines. */
export const FOLDED_LINES = 3;

/** ⚠️ A SECTION'S LABEL NEVER STANDS ALONE (owner, 2026-12-08: a weekly report's folded card read only "Energy this
 *  week:", the daily's "New since yesterday:"): VESTA's messages are written in one shape (the Agent's message_format:
 *  a section's label is a line ending ":", its items "- …" lines under it), so a card that says only its first line
 *  said a heading. `text`'s lines as a summary says them: each label joined to its first item ("Energy this week: 287
 *  kWh (+4%)."), every other item its own line without its "- ", empty lines dropped. Whatever the message, one rule.
 *  Pure. */
export function summaryLines(text: string): string[] {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const item = (l: string) => l.replace(/^[-•]\s+/, "");
    const next = lines[i + 1];
    if (lines[i].endsWith(":") && next !== undefined && !next.endsWith(":")) {
      out.push(`${lines[i]} ${item(next)}`);
      i++;
    } else out.push(item(lines[i]));
  }
  return out;
}

/** What a folded Inbox card says of a message (InboxCard): the first FOLDED_LINES of its summary (summaryLines), else
 *  its bottom line. Pure. */
export function foldedLines(a: Announcement): string[] {
  const lines = summaryLines(a.text).slice(0, FOLDED_LINES);
  return lines.length ? lines : [a.status].filter(Boolean);
}

/** What this tablet remembers it has shown: one announcement as the add-on stored it, its number and when it came. A
 *  rewrite (a new number) is news again; so is the first of a store that started again (an old number, a new time). */
// ⚠️ VESTA'S CARD BY ITS STEP, NOT ITS NUMBER (spec review, 2026-10-29): a quiet rewrite (its bottom line unchanged)
// comes under a new number and lit the unread mark again; a new step (reminder, escalation) changes the bottom line
// (VESTA's card: its version, announcements.versionOf — the identity its presses are kept by too)
const readId = (a: Announcement) => (a.feed === "vesta" ? versionOf(a) : `${idOf(a)}@${a.at}`);

/** Where a kept record is listed: under Visits when it tells a ring or a visit (tellsVisit), else with its issue
 *  (VESTA's card of an alert an open or watched issue holds, cardsOfIssue), else "ticket" when it is VESTA's message of
 *  an alert whose fault is a ticket (listed in the Inbox only on its device's Open issues card while that device is red: cockpitIssues.redAgain), else where
 *  placeOf puts it. */
export type MessagePlace = Place | "issue" | "visit" | "ticket";

/** A card's line that tells a ring or a visit (issueAsTold's `told`: VESTA's message of the visit, or the villa's own
 *  visit card's). Pure. */
const tellsVisitLine = (l: CardLine, tells: (a: Announcement) => boolean): boolean => l.told !== undefined && tells(l.told);

/** ⚠️ A DEVICE'S VISIT IS ITS OWN CARD (review of 2026-12-14): a device's problems are one card (attention
 *  groupByDevice), so a gate left open, offline or with a ticket, and a visit at that gate, were one card; moved whole
 *  to Visits, its other problems left Open issues and its count. The visit's lines become their own card (cardOfLine,
 *  one per visit), what is left stays the device's issue (cardOfLines). Pure. */
function splitVisits(card: CardView, tells: (a: Announcement) => boolean): { issue: CardView | null; visits: CardView[] } {
  const told = card.lines.filter((l) => tellsVisitLine(l, tells));
  if (told.length === 0) return { issue: card, visits: [] };
  const rest = card.lines.filter((l) => !told.includes(l));
  if (rest.length === 0 && told.length === 1) return { issue: null, visits: [card] };
  return { issue: rest.length ? cardOfLines(card, rest) : null,
    visits: told.map((l) => ({ ...cardOfLine(card, l), key: `${card.key}|${l.key}` })) };
}

/** Where the Inbox lists every card, and how many of them wait for someone (inboxPlaces). */
interface InboxPlaces {
  of: (a: Announcement) => MessagePlace;
  /** The issues, the visits' cards taken out: Issues' Open issues, Watch and Closed. */
  issues: { open: CardView[]; watched: CardView[]; closed: CardView[] };
  /** Every ring and visit, whole: an issue's card that tells one, else the record itself; `waiting` while its card is
   *  open or its record still waits for a press (placeOf "notification": a ring, a visit's Done · Not a problem · Open
   *  Ticket · Need help); the waiting first, each newest first. */
  visits: { item: MessageItem; waiting: boolean }[];
  /** How many visits wait: the Visits filter's count, added to the open issues on the top bar's badge. */
  waitingVisits: number;
  /** The filter the top bar's Cockpit button opens on: Issues, or Visits when only visits wait. */
  start: MessagesFilter;
  unread: number;
  unreadReports: number;
  /** How many of the unread are rings and visits: the Inbox opens on Visits for them. */
  unreadVisits: number;
}

/** Each kept record's place, and how many of them this tablet has not seen yet (readAtOpening): the light mark on the
 *  robot, the phone's gear and the menu's Cockpit row (`unread`), the reports among them (`unreadReports`, which
 *  Messages opens on when they are all that is new), the visits (`unreadVisits`). The open issues are not in it: they
 *  have their own count, and so have the visits waiting.
 *
 *  ⚠️ ONE RULE LISTS AND COUNTS (architecture review round 16, 2026-11-03): which cards take VESTA's message of an alert
 *  away from Notifications was worked out twice, by messagesView for the list and by the page's provider for the mark
 *  (it built the open and watched cards again for unreadOf), and two checks matched the source to keep them alike.
 *  Both read this now, from the same `open` and `watched` (config/cockpitIssues).
 *  ⚠️ EVERY CARD IN ONE FILTER (owner, 2026-12-14: "#318-P1" listed under Notifications and again under Visits, "so we
 *  never see double reports or faults or cards, for a single case"): Visits gathered every ring and visit from where it
 *  was already listed. A ring or a visit is now Visits' alone, from its first ring until it is closed: never a
 *  notification, never an open, watched or closed issue. Pure. */
export function messagePlaces({ open, watched, closed = [], announcements, villa = announcements, read = [], ticketAlerts = [] }: {
  open: readonly CardView[];
  watched: readonly CardView[];
  /** The alerts whose fault is a ticket (config/cockpitIssues `ticketAlerts`): VESTA's message of one is the ticket's,
   *  in the Tickets tab, never a notification nor a Watch or Closed item here. */
  ticketAlerts?: readonly number[];
  /** The faults that are over (config/cockpitIssues): VESTA's card of an alert one of them holds is listed with it. */
  closed?: readonly CardView[];
  announcements: readonly Announcement[];
  /** The villa's own announcements, before VESTA's cards took any over (AnnouncementsContext `villa`): which of VESTA's
   *  cards tell a visit (tellsVisit). By default `announcements`. */
  villa?: readonly Announcement[];
  /** What this tablet has read (readAtOpening); none: everything unread. */
  read?: readonly string[];
}): InboxPlaces {
  const { of, waits, issues, visits, waitingVisits, start } = placedOf(open, watched, closed, announcements, villa, ticketAlerts);
  const seen = new Set(read);
  // ⚠️ LISTED WITH ITS ISSUE, NO UNREAD (architecture review 2026-10-29 #2): counted, the mark opened Messages on an
  // empty Notifications and stayed lit until someone opened that issue's line. What Notifications, Reports and Visits
  // list, not yet shown: an alert that is over is parked in Watch or Closed, folded (owner, 2026-10-28); counted, it
  // would keep the mark lit with nothing to read there
  const unseen = announcements.filter((a) => !seen.has(readId(a)));
  // ...a ring or a visit while it waits for a press, as when it was a notification (one an issue holds, or over, never)
  const counted = unseen.filter((a) => { const p = of(a); return p === "notification" || p === "report" || (p === "visit" && waits(a)); });
  return {
    of, issues, visits, waitingVisits, start,
    unread: counted.length,
    unreadReports: counted.filter((a) => of(a) === "report").length,
    unreadVisits: counted.filter((a) => of(a) === "visit").length,
  };
}

/** Where everything is listed, what this device has read aside (messagePlaces). */
type Placed = Omit<InboxPlaces, "unread" | "unreadReports" | "unreadVisits"> & { waits: (a: Announcement) => boolean };
/** The last placing and what it was made of: the page's provider and the open Inbox ask with the same cards and the
 *  same messages (AnnouncementsContext, messagesView), and what is read changes none of it. */
let LAST_PLACED: { given: readonly unknown[]; placed: Placed } | null = null;

function placedOf(open: readonly CardView[], watched: readonly CardView[], closed: readonly CardView[],
  announcements: readonly Announcement[], villa: readonly Announcement[], ticketAlerts: readonly number[]): Placed {
  // (...and the villa's time zone: the villa's own alerts' cards say their moments in it)
  const given = [open, watched, closed, announcements, villa, ticketAlerts, villaTimeZone()];
  if (LAST_PLACED && LAST_PLACED.given.every((g, i) => g === given[i])) return LAST_PLACED.placed;

  // ⚠️ A WATCHED ALERT IS LISTED ONCE, IN WATCH (owner, 2026-10-28), AN ALERT WITH A TICKET ONCE, WITH ITS ISSUE (owner,
  // 2026-10-29, as Telegram shows one message): its card opens on its Open issues or Watch line, never also a notification
  // ⚠️ ...AND A CLOSED ALERT ONCE, BY ITS FAULT'S CARD (owner, 2026-11-07: #133-P1 under Closed was VESTA's message drawn
  // as a notification, a bell and "#133-P1 (closed)" with no device, no state, no room): the one card of every case,
  // its message's words, photos and Status inside it as on Open issues and Watch
  const listed = listedIssues({ open, watched, closed }, announcements);
  const cards = [...listed.open, ...listed.watched, ...listed.closed];
  // every record a card's line tells, looked up by itself or by its key in its feed (once for the page's messages, not
  // once per message per card: this is read again at every push of the villa's states)
  const toldRecords = new Set(cards.flatMap((c) => c.lines.flatMap((l) => (l.told !== undefined ? [l.told] : []))));
  const inFeed = (a: Pick<Announcement, "feed" | "key">) => `${a.feed ?? ""}\n${a.key}`;
  const toldKeys = new Set([...toldRecords].flatMap((t) => (t.key !== null ? [inFeed(t)] : [])));
  const cardKeys = new Set(cards.map((c) => c.key));
  const withIssue = new Set([...cards.flatMap((c) => cardsOfIssue(c, announcements)),
    // the villa's own alert by its card's key: the card draws a copy of it (its lines as its Status)
    ...announcements.filter((a) => a.feed === undefined && cardKeys.has(`villa:${a.key}`)),
    // ...and any record a card's line tells (issueAsTold `told`, or a copy of it: the same key in the same feed), so a
    // record drawn inside a card is never listed again beside it
    ...announcements.filter((a) => toldRecords.has(a) || (a.key !== null && toldKeys.has(inFeed(a))))]);
  // ⚠️ A TICKET'S ALERT IS THE TICKET'S (owner, 2026-12-14: a ticket lives in the Tickets tab alone): its card left the
  // Inbox, and VESTA's message of it fell back to Notifications, a second card of the same case
  const tickets = new Set(ticketAlerts.map(incidentKey));
  const ofTicket = (a: Announcement) => a.feed === "vesta" && a.key !== null && tickets.has(a.key);
  // each record asked once (its place is asked by every list and every count)
  const told = new Map<Announcement, boolean>();
  const tells = (a: Announcement): boolean => {
    let t = told.get(a);
    if (t === undefined) told.set(a, t = tellsVisit(a, villa));
    return t;
  };
  const places = new Map<Announcement, MessagePlace>();
  const of = (a: Announcement): MessagePlace => {
    let p = places.get(a);
    if (p === undefined) places.set(a, p = tells(a) ? "visit" : withIssue.has(a) ? "issue" : ofTicket(a) ? "ticket" : placeOf(a));
    return p;
  };
  // a ring or a visit waiting for a press: its record no issue holds, not over (placeOf "notification")
  const waits = (a: Announcement) => !withIssue.has(a) && !ofTicket(a) && placeOf(a) === "notification";
  const split = (cs: CardView[]) => cs.map((c) => splitVisits(c, tells));
  const parts = { open: split(listed.open), watched: split(listed.watched), closed: split(listed.closed) };
  const left = (ps: { issue: CardView | null }[]) => ps.flatMap((p) => (p.issue ? [p.issue] : []));
  const issues = { open: left(parts.open), watched: left(parts.watched), closed: left(parts.closed) };
  // every ring and visit once: the issue's card that tells it (its record drawn inside it), else the record itself
  const issueItem = (card: CardView): MessageItem => ({ kind: "issue", key: card.key, card });
  const visitCards = (ps: { visits: CardView[] }[], waiting: boolean) => ps.flatMap((p) => p.visits.map((c) => ({ item: issueItem(c), waiting })));
  const visits = [
    ...visitCards(parts.open, true), ...visitCards(parts.watched, false), ...visitCards(parts.closed, false),
    ...announcements.filter((a) => of(a) === "visit" && !withIssue.has(a))
      .map((a) => ({ item: { kind: "notification", key: noteKey(a), announcement: a } as MessageItem, waiting: waits(a) })),
  ].map((v) => { const a = visitOf(v.item, villa); return { ...v, at: a ? visitAt(v.item, a) : 0 }; })
    .sort((x, y) => Number(y.waiting) - Number(x.waiting) || y.at - x.at)
    .map(({ item, waiting }) => ({ item, waiting }));
  const waitingVisits = visits.filter((v) => v.waiting).length;
  const placed: Placed = { of, waits, issues, visits, waitingVisits, start: issues.open.length === 0 && waitingVisits > 0 ? "visits" : "issues" };
  LAST_PLACED = { given, placed };
  return placed;
}

/** A case a move asks for: one alert (a link's `?issue=288`), one message (a notice's Open), one ticket (a link to it),
 *  one card as it is drawn elsewhere (a device window's own card: its key here), or the open issues of these devices (a
 *  readiness check's "faults", Schedule's figure: each folded onto its device by `deviceOf`, as the cards are). */
export type CaseAsk =
  | { alert: number }
  | { message: Announcement }
  | { ticket: string }
  | { card: string }
  | { devices: readonly string[]; deviceOf: (entityId: string) => string };

/** Where a case's card lives: the Cockpit tab, the Inbox's filter holding it, and the card itself (the Inbox's cards by
 *  their keys, the one to bring into view first; a ticket by its record). */
export interface CaseHome {
  tab: "messages" | "tickets";
  filter?: MessagesFilter;
  target: { kind: "cards"; keys: string[] } | { kind: "ticket"; id: string };
}

/** The lists a case's home is found in: messagePlaces' own, and the tickets' cards (config/cockpitIssues `tickets`). */
export type CaseLists = Omit<Parameters<typeof messagePlaces>[0], "read"> & { tickets?: readonly CardView[] };

/** Is `x` the record `a`, or a copy of it (the same key in the same feed)? */
const sameRecord = (x: Announcement, a: Announcement): boolean => x === a || (a.key !== null && x.key === a.key && x.feed === a.feed);

/**
 * ⚠️ WHERE A CASE'S CARD LIVES, DECIDED ONCE, BEFORE MOVING (review of 2026-12-14): a notice's Open, a link, a device
 * window and a readiness check each worked out where a card is listed (a notice by its own rule, the Inbox once open,
 * then a bounce to the Tickets tab for a ticket's alert, the window by its own ticket lookup), and they disagreed: a
 * link to a ticket's alert flashed the Inbox, then sent every later tap on the Inbox back to Tickets. Every move asks
 * this, then lands there once (pages/screen "land").
 *
 * The Inbox first, from the places it lists by (messagePlaces, with this profile's `doors`): the open issues and the
 * visits waiting, then the notifications and reports, then Watch, Closed and the visits over: the first of these lists
 * holding the case, and its card there. ⚠️ ONE LIST, NEVER TWO (owner, 2027-01-01: the header of an open issue
 * opened the Cockpit on an old closed one): every card of the device in that filter was marked, Closed included, and the
 * last one marked took the view. Then, for a profile with the Tickets tab, the ticket's card
 * there (a ticket's alert is in the Inbox only on its device's Open issues card, while that device is red). null: no card of the case for this profile. Pure.
 */
export function caseHome(ask: CaseAsk, doors: Pick<Doors, "facility">, lists: CaseLists): CaseHome | null {
  if ("ticket" in ask) return doors.facility ? { tab: "tickets", target: { kind: "ticket", id: ask.ticket } } : null;
  const card: (c: CardView) => boolean = "alert" in ask ? (c) => cardOfIssue(c, ask.alert)
    : "message" in ask ? (c) => c.lines.some((l) => (l.told !== undefined && sameRecord(l.told, ask.message)) || messageOfLine(l, [ask.message]) !== null)
    : "card" in ask ? (c) => c.key === ask.card
    : (c) => cardFocused(c.entityId, ask.devices, ask.deviceOf);
  const note: (a: Announcement) => boolean = "alert" in ask ? (a) => a.feed === "vesta" && a.key === incidentKey(ask.alert)
    : "message" in ask ? (a) => sameRecord(a, ask.message) : () => false;
  const places = messagePlaces(lists);
  const { issues, visits, of } = places;
  const notes = (place: MessagePlace) => lists.announcements.filter((a) => of(a) === place);
  // what a card is the one card of: its device, when several are asked about; else the one case asked for
  const subject = (c: CardView): string => ("devices" in ask && c.entityId ? ask.deviceOf(c.entityId) : "");
  // every list of the Inbox, the ones still waiting for someone first
  type Listed = { filter: MessagesFilter; key: string; is: boolean; of: string; over?: boolean };
  const cards = (filter: MessagesFilter, cs: readonly CardView[]): Listed[] => cs.map((c) => ({ filter, key: c.key, is: card(c), of: subject(c) }));
  const records = (filter: MessagesFilter, as: readonly Announcement[]): Listed[] => as.map((a) => ({ filter, key: noteKey(a), is: note(a), of: "" }));
  const visit = (v: InboxPlaces["visits"][number]): Listed => ({ filter: "visits", key: v.item.key,
    ...(v.item.kind === "issue" ? { is: card(v.item.card), of: subject(v.item.card) } : { is: note(v.item.announcement), of: "" }) });
  const inbox: Listed[][] = [
    cards("issues", issues.open), visits.filter((v) => v.waiting).map(visit),
    records("notifications", notes("notification")), records("reports", notes("report")),
    [...cards("issues", issues.watched), ...records("issues", notes("watch"))],
    [...cards("issues", issues.closed), ...records("issues", notes("closed"))].map((l) => ({ ...l, over: true })),
    visits.filter((v) => !v.waiting).map((v) => ({ ...visit(v), over: true })),
  ];
  const found = inbox.map((list) => list.filter((l) => l.is)).find((list) => list.length > 0);
  // a device's open cards are all its case; of its closed ones, the newest alone
  const one = (l: Listed, i: number) => !l.over || found!.findIndex((x) => x.of === l.of) === i;
  if (found) return { tab: "messages", filter: found[0].filter,
    target: { kind: "cards", keys: found.filter(one).map((l) => l.key) } };
  // a ticket in progress before one being confirmed or closed
  const tickets = [...(lists.tickets ?? [])].sort((a, b) => Number(!!a.look) - Number(!!b.look));
  const ticket = doors.facility ? tickets.find((c) => c.ticket && card(c))?.ticket : undefined;
  return ticket ? { tab: "tickets", target: { kind: "ticket", id: ticket } } : null;
}

/** What this tablet has read once the Cockpit OPENED: everything kept at that moment (owner, 2026-10-31: "Shall opening
 *  the Cockpit clear the dot?" "Yes"); only what comes after (a new one, VESTA's card at a new step) lights it again.
 *  In the order it was read, so opening again with nothing new gives the same list (AnnouncementsContext then draws
 *  nothing again).
 *  ⚠️ WHAT IS NOT HELD NOW STAYS READ (owner, 2026-12-30: "wrong numbers in the pills", 99+ and all 95 reports): only
 *  what was held was remembered, so the Cockpit opened before the messages came, or by a profile that is not given
 *  every announcement, forgot everything, and every message was unread at the next opening. The oldest of those no longer held go
 *  past READ_MAX, so the list stays bounded.
 *  ⚠️ IT WAS WHAT THE PAGE ON SCREEN SHOWED (readOnScreen): one on Notifications' page 2, under the other filter, or a
 *  reminder's step kept the mark lit for ever. */
export function readAtOpening(read: readonly string[], kept: readonly Announcement[]): string[] {
  const still = new Set(kept.map(readId));
  const all = [...new Set([...read, ...still])];
  let over = all.length - READ_MAX;
  return over > 0 ? all.filter((id) => still.has(id) || over-- <= 0) : all;
}
/** How many read messages a device remembers (what it holds now is always remembered): a few times what the add-on keeps. */
const READ_MAX = 5000;

/** The filter Messages opens on: a device window's warning on Issues, its issue open; else, while something is unread
 *  (the robot opens on what was not seen), Visits when a ring or a visit waits unread (`unreadVisits` of `unread`:
 *  someone may be at the door), Notifications when one of them is a notification, Reports when the unread are reports
 *  only (`unreadReports`); else Issues (owner, 2026-10-30: the default). Decided from what was unread BEFORE the opening
 *  marked it all read (readAtOpening): after it, nothing is. */
export function openingFilter(unread: number, opening: { warning?: boolean } = {}, unreadReports = 0, unreadVisits = 0):
  MessagesFilter {
  if (opening.warning || unread <= 0) return "issues";
  if (unreadVisits > 0) return "visits";
  return unread > unreadReports ? "notifications" : "reports";
}

/** The filter while none is chosen, as what is unread changes: something unread moves it as the opening would (VESTA's
 *  feed read a moment after the Cockpit opened); nothing unread leaves it, so the opening's own mark (readAtOpening)
 *  never sends the Inbox off the Notifications it opened on. */
export function followingFilter(current: MessagesFilter, unread: number,
  opening: { warning?: boolean } = {}, unreadReports = 0, unreadVisits = 0): MessagesFilter {
  return unread > 0 ? openingFilter(unread, opening, unreadReports, unreadVisits) : current;
}

/** ⚠️ EACH FILTER'S UNREAD, ON ITS BUTTON (owner, 2026-12-06, option A2: the Issues / Notifications / Reports buttons
 *  stay, Notifications and Reports carry the count badge): what was unread when the Cockpit OPENED (`atOpening`, read in
 *  the Inbox's first draw: the opening marks it all read, readAtOpening), on Notifications and Reports, until that
 *  filter is looked at (`looked`, the one shown now among them). Issues keeps its open count in its words. Pure. */
export function unreadBadges(atOpening: { unread: number; unreadReports: number; unreadVisits?: number },
  looked: ReadonlySet<MessagesFilter>): Partial<Record<MessagesFilter, number>> {
  // the visits unread are not badged: Visits says how many wait in its words, as Issues does
  const counts: [MessagesFilter, number][] = [
    ["notifications", Math.max(0, atOpening.unread - atOpening.unreadReports - (atOpening.unreadVisits ?? 0))],
    ["reports", Math.max(0, atOpening.unreadReports)]];
  return Object.fromEntries(counts.filter(([f, n]) => n > 0 && !looked.has(f)));
}

/** Notifications listing nothing, and nothing anywhere else either. */
export const NOTHING_YET = "No Records Available";
/** ⚠️ "NOTHING ANNOUNCED YET" WAS NOT TRUE (owner, 2026-10-30: the doorbell had rung twice, both rings answered and so
 *  under Issues › Closed, while Notifications said nothing had been announced): what Notifications says when what was
 *  announced is finished, and where it went. */
export const NOTHING_WAITING = "No pending notifications. Completed items are listed under Issues › Closed, doorbell rings and visits under Visits.";

export function messagesView({ open, watched, closed: closedFaults = [], announcements, villa = announcements, ticketAlerts = [], filter, selected }: {
  open: readonly CardView[];
  watched: readonly CardView[];
  /** The alerts whose fault is a ticket (messagePlaces `ticketAlerts`). */
  ticketAlerts?: readonly number[];
  /** The faults that are over (config/cockpitIssues), each its card, VESTA's message of its alert joined inside it. */
  closed?: readonly CardView[];
  announcements: readonly Announcement[];
  /** The villa's own announcements, before VESTA's cards took any over (AnnouncementsContext `villa`): which of VESTA's
   *  cards tell a visit (tellsVisit). By default `announcements`. */
  villa?: readonly Announcement[];
  filter: MessagesFilter;
  /** The item asked for (its key); null: none. */
  selected: string | null;
}): MessagesView {
  // every issue as told, once (listedIssues), each record and card in ONE filter, the one the unread mark counts by
  // (messagePlaces): VESTA's card of an alert an open or watched issue holds is listed with that issue, never also as a
  // notification; a ring or a visit under Visits alone
  const places = messagePlaces({ open, watched, closed: closedFaults, announcements, villa, ticketAlerts });
  const { of, issues: listedCards } = places;
  const issueItem = (card: CardView): MessageItem => ({ kind: "issue", key: card.key, card });
  const showIssues = filter === "issues";
  const showNotes = filter === "notifications";
  const showReports = filter === "reports";
  const showVisits = filter === "visits";
  const issues = showIssues ? listedCards.open.map(issueItem) : [];
  const watchedItems = showIssues ? listedCards.watched.map(issueItem) : [];
  // newest first, by time (two feeds: their numbers do not compare)
  const asNotes = (shown: boolean, place: MessagePlace, kind: "notification" | "report" = "notification"):
    MessageItem[] => (shown
    ? announcements.filter((a) => of(a) === place).sort((x, y) => byTime(y, x))
      .map((a) => ({ kind, key: noteKey(a), announcement: a }))
    : []);
  // ⚠️ A PROBLEM'S LIFE IS ONE PLACE (owner, 2026-10-28): open, then watched once it cleared, then closed — Watch and
  // Closed are shown with the issues, never with the notifications
  // each record in ONE place (placeOf): a report under Reports, an alert that is over in Watch or Closed
  // every closed fault its card, as told (issueAsTold): VESTA's message of its alert inside it, never a card of its own
  const closedIssues = showIssues ? listedCards.closed.map(issueItem) : [];
  const closedAt = (i: MessageItem) => Date.parse((i.kind === "issue" ? i.card.closedAt : i.announcement.at) ?? "") || 0;
  const closed = [...closedIssues, ...asNotes(showIssues, "closed")].sort((a, b) => closedAt(b) - closedAt(a));
  const watchedCards = asNotes(showIssues, "watch");
  const notifications = asNotes(showNotes, "notification");
  const reports = asNotes(showReports, "report", "report");
  const watchedAll = [...watchedItems, ...watchedCards];
  // every ring and visit, its one card: the waiting first (messagePlaces)
  const visits = showVisits ? places.visits.map((v) => v.item) : [];
  const listed = [...issues, ...notifications, ...reports, ...watchedAll, ...closed, ...visits];
  return {
    filters: FILTERS.map((f) => ({ ...f,
      count: f.id === "issues" ? listedCards.open.length : f.id === "visits" ? places.waitingVisits || null : null })),
    openCount: listedCards.open.length,
    issues,
    watched: watchedAll,
    notifications,
    closed,
    reports,
    visits,
    notificationsEmpty: announcements.some((a) => of(a) === "closed" || of(a) === "visit") ? NOTHING_WAITING : NOTHING_YET,
    selected: listed.find((i) => i.key === selected) ?? null,
    shows: { issues: showIssues, notifications: showNotes, reports: showReports, visits: showVisits },
  };
}

/** What the top bar's Cockpit button says, read from the Inbox's own lists: its number, its colour and its tip. */
export interface CockpitButton {
  /** The Inbox's open issues (Issues filter). */
  open: number;
  /** The rings and visits waiting for a press (Visits filter). */
  visits: number;
  /** Its number: the open issues and the visits waiting, the Issues and Visits filters' counts added up. */
  count: number;
  /** The tickets someone has taken on (the Tickets tab's count), said in the tip, never counted nor coloured. */
  ticketsInProgress: number;
  /** "danger" (pulsing) for an open issue in danger (an alarm, a critical device offline), "warn" (amber) for any other
   *  open issue or a visit waiting, "ok" when nothing waits: the one status colour table's meanings. */
  level: VillaHealthLevel;
  /** Its parts in words ("1 open issue · 1 visit waiting · 1 ticket in progress"); "" when there is none. */
  summary: string;
}

/** ⚠️ THE BUTTON SAYS WHAT THE INBOX SAYS (architecture review, 2026-12-14; owner: "do the recommended ones"): its colour
 *  and tip were the villa's health (all of attention's rows) and its number the Inbox's, so a ticket in progress on a
 *  device reading right turned it amber with no number and "1 thing needs attention", while the Inbox said "Nothing else
 *  needs attention. 1 ticket in progress". Number, colour and tip are all read here, from the same lists. */
export function cockpitButtonOf(places: Pick<InboxPlaces, "issues" | "waitingVisits">, ticketsInProgress: number): CockpitButton {
  const open = places.issues.open.length;
  const visits = places.waitingVisits;
  const level: VillaHealthLevel = places.issues.open.some((c) => c.tone === "danger") ? "danger"
    : open + visits > 0 ? "warn" : "ok";
  const summary = [
    open > 0 ? countOf(open, "open issue") : "",
    visits > 0 ? `${countOf(visits, "visit")} pending` : "",
    ticketsInProgress > 0 ? `${countOf(ticketsInProgress, "ticket")} in progress` : "",
  ].filter(Boolean).join(" · ");
  return { open, visits, count: open + visits, ticketsInProgress, level, summary };
}
