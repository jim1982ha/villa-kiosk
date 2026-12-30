// src/config/cockpitCard.ts
// ONE COCKPIT CARD, AS IT IS DRAWN (architecture review scan 1, 2026-10-19): its title and room, the icons before its
// name, its "Next check" and the date and time behind it, its buttons, and each problem's line — words, icons, what
// last happened on Telegram. Pure; IssueCard draws exactly this, a check reads it by value.
//
// ⚠️ FIVE CALLS, ONE CARD: the page asked attention for a line's words (twice: once for its hover text), its icons,
// its buttons and the card's, and faultTiming for its next check, and worked out a line's latest Telegram note itself
// (`item.move ?? item.fault?.move`) — each reading the shape the grouping leaves behind (`fault`, `twins`). The
// "one line per problem" bugs of the week (10-13 a repeated icon, 10-17 "(6 times)", 10-18 "UNLOCKED — … UNLOCKED")
// were each fixed in one of those calls; the page now knows none of them.
//
// ⚠️ AND THE FIVE CALLS ARE THIS FILE'S OWN (architecture review, 2026-10-19): attention still exported them, and the
// checks read them one by one — a line's words could be right in a check and wrong on the card. attention groups the
// problems; how a card SAYS them lives here only, and a check reads what cockpitCard returns.

import { MOVING_PILL, QUIET_PILL, pillClass } from "@/fm/tone";
import type { RecordStatus } from "@/components/fm/RecordCard";
import type { AgentCadence } from "@/agent/agentApi";
import { cardCheck, LIVE_CHECK, watchedLive, type CheckSaid } from "@/fm/faultTiming";
import { closedActions, helpAsked, overviewActions, workRecord, type WorkAction, type WorkRecord } from "@/fm/deviceWork";
import type { HelpAsked } from "@/fm/fmEngine";
import { faultSource, type IssueSource } from "@/fm/issueSource";
import { clockTime, docDate, momentText } from "@/utils/dateText";
import { sinceText } from "./presence";
import { closedTold, confirmParts, type ConfirmingFault } from "@/fm/faultConfirm";
import { closedFaults } from "@/fm/faultStanding";
import { STAGE_WORDS, alertNumberOf, faultAlertLabel, faultBegan, faultName, namedByClock } from "@/fm/fmEngine";
import { faultHistory, faultMove, openedPill, storyLines, type StoryStep, moveState, moveWho, type FaultMove } from "@/fm/faultNotes";
import type { FmData, FmTicket } from "@/fm/fmTypes";
import type { HassEntity } from "@/types/ha.types";
import { alertStage, statusWords, type Announcement } from "@/messages/announcements";
import { labelOf } from "./EntityMap";
import { recordCardRoom, type VillaDevices } from "./deviceGroups";
import { faultOrigin, lineOrigin } from "@/fm/faultOrigin";
import { attentionSeverity, cardDevice, cardFocused, cardHead, friendlyIn, stateLineId, type AttentionGroup, type AttentionItem, type AttentionSeverity, type LinkTab } from "./attention";

/** The records of one line — its fault, or the fault folded onto its live state, with their copies. A copy shares its
 *  line's standing Need help: one press on the card asks about every record of it, the copies included. */
function itemRecords(i: AttentionItem): WorkRecord[] {
  const f = i.kind === "fault" ? i : i.fault;
  return f ? [f.ticketId, ...(f.twins ?? [])].flatMap((id) => (id
    ? [{ id, stage: f.stage ?? "fault", ...(f.help ? { help: f.help } : {}), ...(f.helpInPill ? { helpInPill: f.helpInPill } : {}) }] : [])) : [];
}

/** ⚠️ EACH PROBLEM HAS ITS OWN BUTTONS (owner, 2026-11-01: "for each issue of a potential merged cards", Edit Ticket on
 *  the fault with a ticket, Open Ticket on the one without; it was one row for the card, its Done closing all of it):
 *  on the records of its line, or its device when it holds none (deviceWork.overviewActions). */
const lineWork = (records: WorkRecord[], device: string | undefined): Pick<CardLine, "records" | "actions" | "asked"> =>
  ({ records, actions: overviewActions(records, device), asked: helpAsked(records) });

/** A problem's own buttons: its records', or its device's when it holds none (lineWork); none on a link line (the late
 *  tasks' "2 maintenance tasks late": each task's Log is its card's, on the Schedule tab, owner 2026-12-14). */
const itemWork = (item: AttentionItem, device: string | undefined): Pick<CardLine, "records" | "actions" | "asked"> =>
  (item.linksTo ? { records: [], actions: [], asked: null } : lineWork(itemRecords(item), device));

/** A problem's line inside ITS row: under a device, what attentionLine says ("Unlocked", "Entrance door unlocked");
 *  in a row that is the problem itself (no device), nothing: its title is the row's (its stage is its state line's,
 *  faultNotes.moveState). Every row shows its problems this way, one or several. */
function attentionLineIn(group: AttentionGroup, item: AttentionItem): string {
  return group.key.startsWith("device:") ? attentionLine(item) : "";
}

/** The word of a device's own state that a line says BESIDE the fault folded onto it, the fault not saying it already
 *  ("Missing" before an unlocked-door alert); undefined when there is none (no fault, or its title says it, or an
 *  "Unavailable" its fault is about: mergeFaults folds an offline device's fault onto that line). */
function stateBesideFault(item: AttentionItem): string | undefined {
  if (!item.fault) return undefined;
  const word = item.detail ?? "";
  const said = !word || (item.kind === "unavailable" && word === "Unavailable") || saysWord(item.fault.title, word);
  return said ? undefined : word;
}

/** ⚠️ A CARD'S ICONS SAY EVERY KIND OF PROBLEM IT HOLDS (owner, 2026-10-30: the onsen pump's row showed only #96's
 *  alert while its card also held the night check's finding — "i expect to see the existing icon + the moon one"):
 *  each source once, in its lines' order (the most serious line's first), in the colour of the first line saying it.
 *  The list's row and the card's head both draw this. null for a card with no line. */
function cardSources(items: readonly AttentionItem[]): LineSources | null {
  const out: LineSources = { sources: [], severities: [] };
  for (const s of items.map(lineSources)) {
    s.sources.forEach((src, i) => {
      if (out.sources.includes(src)) return;
      out.sources.push(src);
      out.severities.push(s.severities[i] ?? s.severities[0]);
    });
  }
  return out.sources.length ? out : null;
}

/** Where an OPEN card draws its icons, from its lines in the order drawn (after othersFirst): one place decides it.
 *  - Every line of one kind (or one line): the icons before the card's name (its `lead`), none on the lines.
 *  - Lines of several kinds: each line its own icons, none before the name — each icon drawn once, beside what it
 *    says.
 *  ⚠️ ONE PLACE FOR THE ICONS (owner, 2026-10-30, review round 4: three icon fixes in one afternoon — "a card's icons
 *  say every problem", "i see twice the same icons", "the icons appear outside the cards"): a line's icon was decided
 *  before the lines were put in their order, then patched three times (the first line's dropped for the name, given
 *  back to the alert drawn second, taken off the name, the emptied column padded). ⚠️ ONE ICON PER MEANING (owner,
 *  2026-10-13: "the icon is redundant"): a line never repeats an icon the name shows. Pure. */
function partIcons(card: Pick<CardView, "lines">): (LineSources | null)[] {
  // ⚠️ THE STRIP SAYS EVERY SOURCE, EACH PROBLEM ITS OWN (owner, 2026-11-05, the "Status on top" card): the card's strip
  // carries every kind of problem it holds (cardSources); a card of several problems draws each one's own icons in that
  // problem's header line, beside its state and its time. One problem: its icons are the strip's, none repeated.
  return card.lines.map((l) => (card.lines.length > 1 ? l.own ?? null : null));
}

/** A line's source icons and the status colour of each (owner, 2026-10-14: the source as an icon, in place of the
 *  warning sign; two stacked when a line holds a device's live state and its fault). */
export interface LineSources { sources: IssueSource[]; severities: AttentionSeverity[] }
function lineSources(item: AttentionItem): LineSources {
  const own = { sources: [item.source ?? "live"], severities: [attentionSeverity(item)] } as LineSources;
  return item.fault ? { sources: [...own.sources, item.fault.source ?? "person"], severities: [...own.severities, attentionSeverity(item.fault)] } : own;
}

/** "(6 times)" after a line that stands for several identical records (foldTwins); "" for one. */
function timesSaid(item: AttentionItem): string {
  const n = 1 + (item.twins?.length ?? 0);
  return n > 1 ? ` (${n} times)` : "";
}

/** Does `title` already say `word` ("Laundry Room door unlocked" says "Unlocked"), or a phrase ("… is missing from the
 *  villa's system."), as whole words, whatever its case and its closing stop?
 *  ⚠️ THE ONE COMPARER OF "THIS TEXT ALREADY SAYS THAT" (architecture review round 16, 2026-11-03): a device's state beside
 *  its fault and a card's pills used whole words, an "Also:" line under an alert a plain substring, so a short "Open"
 *  line went as told by an alert saying "Reopened". stateBesideFault, othersFirst and issueAsTold's pills all ask this. */
export function saysWord(title: string, word: string): boolean {
  const w = norm(word);
  if (!w) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "u")
    .test(title.toLowerCase());
}

/** One problem's line inside a device's row. A state needs no more than its
 *  word ("Unlocked", "Unavailable"); a fault or a schedule names itself, since
 *  its title is what is wrong, not the device ("Entrance door unlocked"). */
function attentionLine(item: AttentionItem): string {
  if (item.fault) {
    const fault = `${item.fault.title}${timesSaid(item.fault)}`;
    return fault.charAt(0).toUpperCase() + fault.slice(1);
  }
  return item.kind === "fault" || item.kind === "schedule" ? `${item.title}${timesSaid(item)}` : "";
}

/** ⚠️ A CARD'S STATE IS ITS PILLS, NEVER ITS WORDS (owner, 2026-11-01, option A): the Inbox wrote it three ways, "In
 *  progress: …", "Missing, #100-P1", "Unavailable", while Tickets and Schedule draw a status pill. Each distinct state
 *  of its problems, once: its device's own word its fault does not say (stateBesideFault: "Missing"), a state with no
 *  fault ("Unavailable", "Unlocked", a task's "Overdue"). A ticket's stage is said with them by how it was last moved
 *  (faultNotes.moveState, cardStrip). The line under them only ever says what is wrong (attentionLine, issueAsTold).
 *  Drawn in the card's strip (RecordCard). Pure. */
function cardStatuses(items: readonly AttentionItem[]): RecordStatus[] {
  const out = new Map<string, RecordStatus>();
  for (const s of items.flatMap(itemState)) out.set(s.text, s);
  return [...out.values()];
}

/** One problem's own state word, in its severity's colour: a device out of contact grey (owner, 2026-11-05: red act
 *  now, amber a fault, grey no contact, as the map's badges). [] for a fault, which names itself. */
function itemState(i: AttentionItem): RecordStatus[] {
  const word = i.fault ? stateBesideFault(i) : i.kind === "fault" ? undefined : i.detail;
  return word ? [{ text: word, tone: SEVERITY_PILL[attentionSeverity(i)] }] : [];
}

const SEVERITY_PILL: Record<AttentionSeverity, string> = { danger: pillClass("danger"), warn: pillClass("warn"), lost: QUIET_PILL };

/** How a card stands, for its colour and its place in Open issues: its worst problem's severity, or "handled" when
 *  every problem of it is a ticket someone took on. */
export type CardTone = AttentionSeverity | "handled";
const CARD_TONE_PILL: Record<CardTone, string> = { ...SEVERITY_PILL, handled: MOVING_PILL };
/** ⚠️ OPEN ISSUES IN THEIR COLOUR'S ORDER (owner, 2026-11-05): red, then amber, then grey, then what is being handled. */
export const CARD_TONE_RANK: Record<CardTone, number> = { danger: 0, warn: 1, lost: 2, handled: 3 };

function cardTone(lead: LineSources | null, lines: readonly CardLine[]): CardTone {
  if (lines.length > 0 && lines.every((l) => l.records?.some((r) => r.stage === "ticket"))) {
    // ⚠️ A TICKET'S DEVICE WRONG AGAIN IS ITS LIVE STATE'S COLOUR (owner, 2026-12-15, its card back in Open issues): a
    // leak sounding on a ticket's sensor is red (only red has a card there with the Tickets tab: cockpitIssues.redAgain);
    // the ticket alone is being handled
    const live = lines.flatMap((l) => (l.own?.sources ?? []).flatMap((s, i) => (s === "live" ? [l.own!.severities[i] ?? l.own!.severities[0]] : [])));
    return (["danger", "warn", "lost"] as const).find((t) => live.includes(t)) ?? "handled";
  }
  const sev = lead?.severities ?? [];
  return (["danger", "warn", "lost"] as const).find((t) => sev.includes(t)) ?? "warn";
}

/** ⚠️ WHAT A CARD'S STRIP SAYS (owner, 2026-11-05, the "Status on top" card): its alert's name ("#91-P1"), then where it
 *  stands: its states and, for one problem, how it was last moved (a ticket's stage, "Reopened", a close's word:
 *  faultNotes.moveState); "2 problems" in its worst colour when it holds several, each problem's own in its header line
 *  (lineStrip). `tone`: the colour when nothing is said. Pure. */
export function cardStrip(card: Pick<CardView, "lines" | "status" | "tone" | "look">): { status: RecordStatus[]; number?: string; tone: string } {
  const tone = CARD_TONE_PILL[card.tone ?? "warn"];
  if (card.lines.length > 1) return { status: [{ text: `${card.lines.length} problems`, tone }], tone };
  const lead = leadLine(card);
  const status = dedupe([...(card.status ?? []), ...(lead ? lineState(lead, tone, card.look) : [])]);
  return { status, tone, ...(lead?.alertLabel ? { number: lead.alertLabel } : {}) };
}

/** A problem's header line on a card of several: its own states and how it was last moved, its alert's name. Pure. */
export function lineStrip(line: CardLine): { status: RecordStatus[]; number?: string; tone: string } {
  const tone = CARD_TONE_PILL[cardTone(line.own ?? null, [line])];
  return { status: dedupe([...(line.state ?? []), ...lineState(line, tone)]), tone, ...(line.alertLabel ? { number: line.alertLabel } : {}) };
}

/** ⚠️ A CARD'S TOP, SAID ONCE (UI scan, 2026-11-10; the rules: "the same name and the same Status everywhere"): its
 *  strip (cardStrip: its alert's name, its colour), its time (rowWhen) and its first line: where it stands, or, on the
 *  Watch list, when it closes with its (i) (owner, 2026-11-05: "Closes 15:06"), its next check then no pill. The
 *  Cockpit's card worked this out as it drew, and the alert's notice over the villa said a title and a line of its
 *  own; both draw this now (cockpit/IssueCard, hud/AnnouncementNotice). Pure. */
export function cardTop(card: Pick<CardView, "lines" | "status" | "tone" | "look" | "nextCheck">): {
  status: RecordStatus[]; statusTip?: string; number?: string; tone: string; when?: string; check?: { pill: string; tip: string };
  origin?: string[];
} {
  const strip = cardStrip(card);
  const watch = card.look === "watched" && card.nextCheck ? card.nextCheck : null;
  return {
    ...strip,
    ...(watch ? { status: [{ text: watch.when, tone: MOVING_PILL }], statusTip: watch.tip } : {}),
    ...(card.lines.length ? { when: rowWhen(card) } : {}),
    ...(card.nextCheck && !watch ? { check: { pill: card.nextCheck.pill, tip: card.nextCheck.tip } } : {}),
    // what made it (the (?) pill): the card's for one problem, each part's own on a card of several (cardFace)
    ...(card.lines.length === 1 ? { origin: originSaid(card.lines[0]) } : {}),
  };
}

/** When a ticket's problem began, for its (?): its header says when it was opened (rowWhen), so another moment is said
 *  here, on every card of it; nothing when they are the same, or for what is no ticket. Pure. */
export function beganSaid(line: Pick<CardLine, "move" | "openedAt" | "openedBefore">): string[] {
  const opened = line.move?.opened;
  if (!opened || !line.openedAt || momentText(opened.at) === momentText(line.openedAt)) return [];
  return [`The problem began ${line.openedBefore ? "before" : "on"} ${momentText(line.openedAt)}.`];
}

/** A line's (?) words: what made it, then when its problem began if its header does not say it. */
const originSaid = (line: CardLine): string[] => [...lineOrigin(line.origin), ...beganSaid(line)];

/** One part of a card's head (RecordCard's part, or a lone record's head): where it stands, its alert's name, its time,
 *  its colour, its own pill, its icons, its who line. */
export interface PartFace {
  key: string;
  status: RecordStatus[];
  number?: string;
  when?: string;
  tone: string;
  check?: { pill: string; tip: string };
  /** What made it (its (?) pill's words: fm/faultOrigin), on a part of a card of several. */
  origin?: string[];
  icons: LineSources | null;
  who: string | null;
}

/** ⚠️ ONE CARD HEAD FOR EVERY TAB (architecture review, 2026-11-13): an Inbox card's head was put together as it was
 *  drawn (cockpit/IssueCard: its state the card's for one problem, its header's for one of several, the who line's
 *  fallbacks), the notice over the villa read the card's top on its own, and the Tickets tab made its own of the same
 *  record inline (its stage, its alert's name, who moved it): a fix of the card's name or its who line had to be made on
 *  both paths. The whole head of a card, here: its top (cardTop), its icons, and each part's head. A ticket's one
 *  card (ticketCard) is drawn through it too, by the Tickets tab and by its alert's notice. Pure: IssueCard, the Tickets
 *  tab and the notice draw it, a check reads it. */
export interface CardFace extends ReturnType<typeof cardTop> {
  /** The icons before its name (cardSources). */
  icons: LineSources | null;
  parts: PartFace[];
}

/** Who moved it, under its head: the move's words never saying its state or its time again (faultNotes.moveWho). */
const whoUnder = (move: FaultMove | null | undefined, status: readonly RecordStatus[], when: string | undefined) =>
  // a ticket's opening is its header's pill, never again under it
  move?.kind === "opened" && move.opened ? null : moveWho(move, status.map((s) => s.text), when, momentText);

export function cardFace(card: CardView): CardFace {
  const top = cardTop(card), icons = partIcons(card);
  const alone = card.lines.length === 1;
  return {
    ...top,
    icons: card.lead,
    parts: card.lines.map((line, i) => {
      const own = lineStrip(line);
      // its time and its state as the card says them: the card's for one problem, its header's for one of several
      const said = alone ? top.status : own.status, at = alone ? top.when : rowWhen({ lines: [line] });
      return {
        key: line.key, status: own.status, number: own.number, when: at, tone: own.tone,
        ...(line.check ? { check: { pill: line.check.pill, tip: line.check.tip } } : {}),
        ...(alone ? {} : { origin: originSaid(line) }),
        icons: icons[i] ?? null,
        // the record's own ending (the villa's visit card), a Watch card's how it was cleared, else who moved it
        who: line.who ?? (card.look === "watched" ? line.closing : whoUnder(line.move, said, at)),
      };
    }),
  };
}

/** One problem of a card of several, as the card it would be alone: its own icons, state and colour (lineStrip's),
 *  the card's name, room and look. What the notice of ITS alert draws (messagesModel.cardOfMessage). Pure. */
export function cardOfLine(card: CardView, line: CardLine): CardView {
  return cardOfLines(card, [line]);
}

/** Some problems of a card of several, as the card they would be alone: their icons merged, their colour; one problem
 *  its own state (cardOfLine), several the card's. What stays of a device's card once its visit is listed apart
 *  (messagesModel.messagePlaces). Pure. */
export function cardOfLines(card: CardView, lines: readonly CardLine[]): CardView {
  const lead = lines.reduce<LineSources | undefined>((a, l) => mergedSources(a, l.own), undefined) ?? null;
  return { ...card, lines: [...lines], lead, status: lines.length === 1 ? lines[0].state ?? [] : card.status ?? [], tone: cardTone(lead, lines) };
}

/** How a problem was last moved (a ticket's stage, "Reopened", a close's word: faultNotes.moveState), else where its
 *  alert stands as VESTA's message says it (toldState), else where its open fault stands (faultState). */
const lineState = (l: CardLine, tone: string, look?: CardView["look"]): RecordStatus[] => {
  const m = moveState(l.move);
  if (m) return [m];
  const told = toldState(l, tone, look);
  return told.length ? told : faultState(l, tone, look);
};

/** ⚠️ EVERY OPEN FAULT SAYS WHERE IT STANDS (owner, 2026-11-06: "House Pump Power", a maintenance check's fault nobody had
 *  moved, had no first line, its card starting with its quiet line): a fault's state came only from how it was last
 *  moved or from its alert's Status, and a fault nobody moved has neither. Nobody moved it: "New fault"; moved with no
 *  state of its own (a Need help, said by its who line): its stage's word ("Open"); in its card's colour (amber for a
 *  maintenance check's), from the one table of stage words (fmEngine.STAGE_WORDS). A live state with no record keeps
 *  its device's word (itemState); the Watch list and Closed say their own. Pure. */
function faultState(l: CardLine, tone: string, look?: CardView["look"]): RecordStatus[] {
  if (look || !l.records?.some((r) => r.stage === "fault")) return [];
  const words = STAGE_WORDS.fault;
  return [{ text: l.move ? words.card : words.unmoved ?? words.card, tone }];
}

/** ⚠️ AN ALERT'S CARD SAYS WHERE IT STANDS FIRST (architecture review 29, 2026-11-06): with nothing moved on its record,
 *  its card's state line was empty and its stage ("⚠️ New alert", Telegram's Status) a small line under its words,
 *  while every other card says its state first and the "(new)" of Telegram's title was dropped as "the card's state
 *  says it" (round 26). VESTA's Status, its mark read as the colour: the problem's while it is open, grey once over.
 *  Not on the Watch list, whose state is when it closes. Pure. */
function toldState(l: CardLine, tone: string, look?: CardView["look"]): RecordStatus[] {
  const words = look === "watched" || !l.told ? "" : statusWords(l.told.status);
  if (!words) return [];
  const over = ["watch", "closed"].includes(alertStage(l.told!) ?? "");
  return [{ text: words, tone: over ? QUIET_PILL : tone }];
}

/** VESTA's message of a problem with what only its record knows in its Status: who opened its ticket, corrected (owner,
 *  2026-12-30: "The ticket's Status says what changed"); the rest of the record's history VESTA tells itself. The same
 *  message when there is none. Pure. */
export function toldStory(l: Pick<CardLine, "told" | "story" | "openedAt">): Announcement | undefined {
  const mine = storyLines(l.story.filter((s) => s.correction), l.openedAt);
  return l.told && mine.length ? { ...l.told, story: [...(l.told.story ?? []), ...mine] } : l.told;
}

/** VESTA's message of a problem as its words draw it: its Status said once, by the state line when that line says it
 *  (toldState), as Telegram says it once under "Status:"; its words without a line naming the card's device again
 *  (unrepeated). Pure. */
export function toldShown(l: CardLine, card?: Pick<CardView, "look"> & Partial<Pick<CardView, "title" | "names">>): Announcement | undefined {
  const told = toldStory(l);
  if (!l.told || !told) return undefined;
  const text = unrepeated(l.told.text, [card?.title ?? "", ...(card?.names ?? [])]);
  const status = !moveState(l.move) && toldState(l, "", card?.look).length ? "" : l.told.status;
  return text === l.told.text && status === l.told.status ? told : { ...told, text, status };
}

/** Is this the card of alert `n` (a link's `?issue=`, utils/issueLink): one of its problems carries that number. Pure. */
export function cardOfIssue(card: Pick<CardView, "lines">, n: number): boolean {
  return card.lines.some((l) => l.alertNumber === n);
}

/** A name as compared: its case, its spaces and a closing stop aside. */
const nameKey = (s: string) => s.replace(/\s+/g, " ").trim().replace(/[.:]$/, "").toLowerCase();

/** ⚠️ A CARD NEVER NAMES ITS DEVICE TWICE (owner, 2026-12-07: "remove the redundant line that is already stated in the
 *  card title", "Motion6 Battery" under "🪫 Low battery" on the card the strip names "Motion6 Occupancy"): a line of its
 *  words that is only one of its device's names (`names`: CardView.names, the device's every entity, by the fold) is
 *  dropped; a line saying more than a name stays whole. Pure. */
export function unrepeated(text: string, names: readonly string[]): string {
  const known = new Set(names.map(nameKey).filter(Boolean));
  if (known.size === 0 || !text) return text;
  const lines = text.split("\n");
  const kept = lines.filter((line) => !known.has(nameKey(line)));
  return kept.length === lines.length ? text : kept.join("\n").trim();
}
const dedupe = (all: RecordStatus[]) => all.filter((s, i) => all.findIndex((x) => x.text === s.text) === i);

/** ⚠️ A FAULT WAITING TO CLOSE SAYS SO (owner, 2026-10-21): a door locked at 14:38:50 was still a fault at 14:45 under
 *  "Next check: within 5 min" — the VESTA Agent closes it once it has stayed right for its clear wait, and nothing said
 *  it. "Locked since 14:38 · closes at about 14:49 if it stays locked"; its moment past: "at the next check". */
function closingText(c: AttentionItem["closing"], now: Date): string | null {
  if (!c) return null;
  const at = Date.parse(c.at);
  const when = at > now.getTime() ? `closes at about ${clockTime(at)}` : "closes at the next check";
  if (!c.word) return `Back to normal · ${when} if it stays so`;
  const said = sinceText(c.since ?? null, clockTime, docDate);
  const since = said ? ` since ${said}` : "";
  return `${c.word}${since} · ${when} if it stays ${c.word.toLowerCase()}`;
}

/** One problem's line inside the card. */
export interface CardLine {
  key: string;
  /** Its words ("Unlocked", "In progress: Back door stiff"); whole on hover. */
  text: string;
  /** The records it stands for, each with its stage; what its buttons act on. */
  records: WorkRecord[];
  /** Done · Not a problem · Open Ticket (or Edit Ticket) · Need help on them, or the device when it holds none (lineWork);
   *  none on a link line (itemWork). */
  actions: WorkAction[];
  /** The Need help pressed on it that nothing has answered yet (deviceWork.helpAsked): its buttons say so. */
  asked: HelpAsked | null;
  /** Its own source icons (where they are drawn: cardFace); absent for a line that has none to say. */
  own?: LineSources;
  /** What happened about it on Telegram, in time order — the alert sent, a reminder, an escalation, a button pressed
   *  (ticket 19 of "One inbox"); [] when nothing was told. */
  story: StoryStep[];
  /** When its fault began (fmEngine.faultBegan, ISO); null for a live state with no fault. */
  openedAt: string | null;
  /** Who last moved its fault, when, and its stage (faultNotes.faultMove): the card's state and the who line; absent
   *  or null: nobody yet. */
  move?: FaultMove | null;
  /** Its own state words (a device's "Unavailable", a task's "Overdue"): its header's on a card of several. */
  state?: RecordStatus[];
  /** Its alert's name ("#91-P1", fmEngine.alertLabel): the chip of the strip. */
  alertLabel?: string;
  /** `openedAt` is only as far back as the villa keeps. */
  openedBefore?: true;
  /** The alert number of its fault ("#91"), whose VESTA card the open issue shows; absent without one. */
  alertNumber?: number;
  /** When the VESTA Agent closes it if it stays as it is now — "Locked since 14:38 · closes at about 14:49 if it stays
   *  locked" (closingText); null when it is not waiting to close. */
  closing: string | null;
  /** VESTA's message of its alert, joined to it once (messagesModel issueAsTold): its words drawn in the line, the
   *  line named by the message's title. Absent on a line VESTA holds no message for, and before the join. */
  told?: Announcement;
  /** Its who line when the record itself says how it ended (the villa's own visit card: "Done on Telegram on … (Jm)",
   *  messagesModel.villaAlertCards), in place of a move's; absent everywhere else. */
  who?: string;
  /** Its own pill on its header, on a card of several whose pill says another check: "checked live" for a problem
   *  watched live (faultTiming.LIVE_CHECK). */
  check?: CheckSaid;
  /** What made it, one sentence per record it holds (a device's live state and its fault: two), its (?) pill's words
   *  (fm/faultOrigin, owner 2026-11-21); absent or empty: "Source not recorded.". */
  origin?: string[];
  /** The keys of the lines it took over and tells now (othersFirst: a device's "Unavailable" said by the alert's
   *  message); absent when it took none. cardsSayState reads them as its own. */
  holds?: string[];
}

/** `{ alertNumber }` when there is one, else nothing (an optional field stays absent). */
const alertNumberIn = (n: number | undefined) => (n !== undefined ? { alertNumber: n } : {});

export interface CardView {
  key: string;
  /** "watched": a cleared fault the VESTA Agent still watches (fm/faultConfirm) — in the Watch section, never counted,
   *  its frame marked `fault-watched`; "closed": one over, in the Closed section; absent on every open issue. */
  look?: "watched" | "closed";
  /** When a closed card closed (ISO): its place among what is closed. */
  closedAt?: string;
  /** The Facility records a hold on the card erases (superadmin), with VESTA's messages it tells: a closed card's
   *  fault, as every other record under Closed (owner, 2026-11-07); absent on a card nothing erases. */
  erases?: string[];
  /** The ticket it stands for: on a ticket's one card (ticketCard), drawn by the Tickets tab and by its alert's notice,
   *  whose Open opens that ticket there (messagesModel.caseHome). */
  ticket?: string;
  /** A ticket's card: the words of a link to it (ticketLinkWords, else its title), a device window's line. */
  link?: string;
  /** A ticket's card: what the ticket is about, its own title, said under its strip, which names the device
   *  (ticketCard); absent when the strip says it already (a ticket naming no device). */
  about?: string;
  /** A watched card's two halves (fm/faultConfirm.confirmParts): its compact row says "Done on 25/10/2026 14:10 (JM)" in its text and
   *  "Closes 15:06" in its pill. */
  watched?: { did: string; when: string; tip: string };
  title: string;
  room?: string;
  /** Every name its device goes by (attention.deviceNames): a line of its words that is one of them is not said again
   *  under the strip that names it (unrepeated); absent or empty: its title alone. */
  names?: readonly string[];
  /** What a tap on the card opens; undefined: the card is the problem itself (no device). */
  entityId?: string;
  /** The icons before its name: where each of its problems comes from (cardSources). */
  lead: LineSources | null;
  /** "Next check: 02:00", and its moment ("20/10/2026 02:00") (faultTiming.cardCheck); `pill`: the pill's words beside
   *  its refresh icon ("next check 02:00", "checked live"); `when`: a watched card's first line ("Closes 02:00"); `tip`:
   *  what hovering the pill says. null: nothing checks it again. */
  nextCheck: CheckSaid | null;
  lines: CardLine[];
  /** Its state, as pills (cardStatuses); absent on a card with none of its own (the Watch list's). */
  status?: RecordStatus[];
  /** How it stands (cardTone): its strip's colour when nothing is said, its place in Open issues. */
  tone?: CardTone;
  /** A link line, never a card (AttentionItem `linksTo`: "2 maintenance tasks late"): its title is its words, and a tap
   *  opens this Cockpit tab, where each problem it counts has its one card. Counted as one open issue. */
  linksTo?: LinkTab;
}

/** ⚠️ EVERY CARD SAYS WHEN, AND A PROBLEM HAS ONE TIME (owner, 2026-11-01: an issue's row said 01:07, its escalation, its
 *  ticket said 00:19, the opening, of the same alert: "it shall be the same time"): when its lead problem began
 *  (fmEngine.faultBegan), on every screen. What was told of it since is its Status. A new alert had no time before this (2026-10-29); every
 *  line has a moment (attention openedAt), a live state too; null only for a device gone longer than the villa keeps.
 *  Pure. */
export function rowTime(card: Pick<CardView, "lines">): string | null {
  return leadLine(card)?.openedAt ?? null;
}

/** The time pill of a card: a ticket's who opened it and when (owner, 2026-12-30; faultNotes.openedPill), else its moment (rowTime), "Before" one past what the villa keeps, and never an empty pill. Pure. */
export function rowWhen(card: Pick<CardView, "lines">): string {
  const opened = leadLine(card)?.move?.opened;
  if (opened) return openedPill(opened);
  const at = rowTime(card);
  if (!at) return TIME_UNKNOWN;
  return leadLine(card)?.openedBefore ? `Before ${momentText(at)}` : momentText(at);
}

/** A card's time pill when nothing says when its problem began. */
export const TIME_UNKNOWN = "Time unknown";

/** The line a card's row in the Inbox names: its alert's (the first line VESTA holds a message for: issueAsTold puts
 *  the other problems first in the opened card), else its first. ⚠️ AN ALERT LEADS ITS ROW (owner, 2026-10-30), in
 *  the words its opened card says it. Undefined for a card with no line. Pure. */
export function leadLine(card: Pick<CardView, "lines">): CardLine | undefined {
  return card.lines.find((l) => l.told) ?? card.lines[0];
}

/** What a card holding an alert says before each of its other problems. */
export const ALSO = "Also: ";

/** ⚠️ THE OTHER PROBLEM READ AS THE ALERT'S HISTORY (owner, 2026-10-30: the onsen pump's night-check line, drawn
 *  under #96's Status lines, "feels like it belongs to the history section"): on a card showing VESTA's message of an
 *  alert (`hasMessage`), every other problem comes first, as one "Also: …" line under the card's name, then the alert
 *  (its icons: cardFace). The card keeps its height; the row of the list still leads with the alert (lines[0] of
 *  cockpitCard). A card with no alert message, or nothing else, is drawn as it is. Pure. */
export function othersFirst(card: CardView, hasMessage: (line: CardLine) => boolean): CardView {
  const alerts = card.lines.filter(hasMessage), others = card.lines.filter((l) => !hasMessage(l));
  if (alerts.length === 0 || others.length === 0) return card;
  // ⚠️ A PROBLEM AN ALERT TELLS ALREADY IS NO "ALSO" (owner, 2026-11-01: the night check's "… is missing from the villa's
  // system" under #103's same words): its line goes, its icon and its records stay on the alert that tells it
  const tells = (alert: CardLine, other: CardLine) => !!other.text && saysWord(alert.told?.text ?? "", other.text);
  return { ...card, lines: [
    ...others.filter((l) => l.text && !alerts.some((a) => tells(a, l))).map((l) => ({ ...l, text: ALSO + l.text })),
    ...alerts.map((a) => others.filter((l) => tells(a, l)).reduce((line, l) => ({ ...line, own: mergedSources(line.own, l.own),
      origin: [...new Set([...(line.origin ?? []), ...(l.origin ?? [])])],
      // the problems it tells now, its own and the line's it took: a device window still knows its state is said
      holds: [...new Set([...(line.holds ?? []), l.key, ...(l.holds ?? [])])],
      ...lineWork([...line.records, ...l.records], card.entityId) }), a)),
  ] };
}

/** Words as compared: their case and closing stop aside. */
const norm = (s: string) => s.trim().replace(/\.$/, "").toLowerCase();

/** Two lines' icons on one line, each source once. */
function mergedSources(a: LineSources | undefined, b: LineSources | undefined): LineSources | undefined {
  if (!a || !b) return a ?? b;
  const fresh = b.sources.flatMap((s, i) => (a.sources.includes(s) ? [] : [{ s, sev: b.severities[i] ?? b.severities[0] }]));
  return { sources: [...a.sources, ...fresh.map((f) => f.s)], severities: [...a.severities, ...fresh.map((f) => f.sev)] };
}

/** The card of `group`, as drawn. `cadence`: the VESTA Agent's own timing (null: it did not say). */
export function cockpitCard(group: AttentionGroup, cadence: AgentCadence | null, now: Date = new Date()): CardView {
  const line = (item: AttentionItem): CardLine => ({
    key: item.id,
    ...itemWork(item, group.entityId),
    text: attentionLineIn(group, item),
    own: lineSources(item),
    story: item.story ?? item.fault?.story ?? [],
    // the fault's moment first: what is told of a device's problem counts from it, not from its state
    openedAt: item.fault?.openedAt ?? item.openedAt ?? null,
    move: item.move ?? item.fault?.move,
    state: itemState(item),
    ...((item.alertLabel ?? item.fault?.alertLabel) ? { alertLabel: item.alertLabel ?? item.fault?.alertLabel } : {}),
    ...(!item.fault && item.openedBefore ? { openedBefore: true as const } : {}),
    ...alertNumberIn(item.alertNumber ?? item.fault?.alertNumber),
    closing: closingText(item.closing ?? item.fault?.closing, now),
    origin: [item.origin, item.fault?.origin].filter((o): o is string => !!o),
  });
  const lead = cardSources(group.items), nextCheck = cardCheck(group.items, cadence, now);
  // ⚠️ A PROBLEM WATCHED LIVE ON A CARD OF SEVERAL (owner, 2026-11-06): its own "checked live" pill on its header when
  // the card's pill says another check (a fault's); never when the card's says it already
  const lines = group.items.map((item) => ({ ...line(item),
    ...(watchedLive(item) && nextCheck !== LIVE_CHECK ? { check: LIVE_CHECK } : {}) }));
  return {
    key: group.key, title: group.title, room: group.room, names: group.names, entityId: group.entityId,
    lead,
    nextCheck,
    lines,
    status: cardStatuses(group.items),
    tone: cardTone(lead, lines),
    ...(group.items[0]?.linksTo ? { linksTo: group.items[0].linksTo } : {}),
  };
}

/** ⚠️ A CLEARED FAULT VESTA STILL WATCHES IS NOT AN OPEN ISSUE (owner, 2026-10-23: never counted as a problem; its own
 *  Watch section since 2026-10-28). Its card, one per fault: titled by its device and its room as an open issue's is,
 *  its fault's title as its line and "Done on 25/10/2026 14:10 (JM)" under it, "Closes 15:06" in its pill — no buttons
 *  (it is cleared). Only the faults whose device `may` be shown: the
 *  profile's own predicate for problems (VillaAttention.raises), passed by config/cockpitIssues, the one caller;
 *  `confirming`: what fm/faultStanding puts on Watch. */
export function confirmingCards(confirming: readonly ConfirmingFault[], opts: CardsOpts): CardView[] {
  return oneCardPerDevice(confirming.flatMap((c): CardView[] => {
    const said = confirmParts(c);
    // ⚠️ THE SAME CARD AS AN OPEN ISSUE'S (owner, 2026-10-23: "the same piece of code … the same style and the same
    // card layout; only the height of the card changes, and no Open Ticket / Close buttons"): its pill is the open
    // issues' pill, saying VESTA closes it then ("Closes 02:00", then "Closes within 5 min", owner 2026-10-31), who
    // cleared it the line under its fault
    // ...one about to be watched too, its next look in its pill (owner, 2026-11-07: no kind of Watch card without it)
    return clearedCard(c.ticket, said.did, opts, { key: `watched:${c.ticket.id}`, look: "watched", watched: said,
      nextCheck: { text: said.tip, at: null, when: said.when, pill: said.when, tip: said.tip } });
  }));
}

/** ⚠️ ONE CARD PER DEVICE ON WATCH, AS IN OPEN ISSUES (owner, 2026-11-02: two LED Strip cards on Watch, "the same issue
 *  being reported in 2 distinct cards"; rules: One line per problem): Open issues groups a device's problems in one card
 *  (attention.groupAttention), Watch drew one card per watched fault. A device's watched faults are now the lines of
 *  its one card, which stays on Watch until the last of them closes: its pill the latest close (`watched` comes soonest
 *  first, confirmingFaults). A fault with no device keeps its own card. Pure. */
function oneCardPerDevice(cards: readonly CardView[]): CardView[] {
  const byKey = new Map<string, CardView>();
  for (const c of cards) {
    const key = c.entityId ? `${c.look}:device:${c.entityId}` : c.key;
    const had = byKey.get(key);
    byKey.set(key, had ? { ...had, lines: [...had.lines, ...c.lines], nextCheck: c.nextCheck ?? had.nextCheck, watched: c.watched } : { ...c, key });
  }
  return [...byKey.values()];
}

/** Every closed fault as its card, for the Closed section (owner, 2026-11-01): a watched card's, with nothing left to
 *  check, the last closed first (faultStanding.closedFaults).
 *  ⚠️ TAKEN BACK WHEN NOTHING CHECKS IT AGAIN (owner, 2026-11-04: "just add this button for the faults that have been
 *  closed with the Not a problem while it lasts status"; architecture review 23: one rule with Tickets › Closed,
 *  faultConfirm.closedTold): such a close had no way back. ⚠️ TOLD AS TICKETS › CLOSED TELLS IT (review 23): its strip
 *  and who line, who closed it, how and when (faultNotes.faultMove), never words of its own. */
export function closedCards(fmData: FmData, cadence: AgentCadence | null, now: Date, opts: CardsOpts): CardView[] {
  const kept = opts.kept ?? ((_t, _said, make) => make());
  // each made once and kept while its record and its device say the same (CardsOpts.kept): hundreds of them, at every push
  return closedFaults(fmData, cadence, now.getTime()).flatMap((c) => kept(c.ticket, nameSaid(c.ticket, c.closedAt), () => clearedCard(c.ticket, "", opts,
    { key: `closed:${c.ticket.id}`, look: "closed", nextCheck: null, erases: [c.ticket.id],
      ...(Number.isNaN(c.closedAt) ? {} : { closedAt: new Date(c.closedAt).toISOString() }) })));
}

/** ⚠️ A NAME THAT SAYS A DURATION IS SAID BESIDE ITS RECORD (review, 2026-12-24: a ticket titled "… offline for
 *  {since}" read "offline for 3d 4h" until its record changed; made anew at every report, it was worded at each): what
 *  a kept card of `t` is kept by, `beside` and, for a fault named by the clock (fmEngine.namedByClock), its name as it
 *  reads now. A card is kept only while that name reads the same, to the second. */
export const nameSaid = (t: FmTicket, beside: unknown): unknown => (namedByClock(t) ? [beside, faultName(t)] : beside);

/** A card as it was made last for `of` (a record; an open issue's group by its key), while what is said beside it
 *  (`said`) is the same and no device it was made from reported; else `make`'s, kept in turn
 *  (config/cockpitIssues.cardsKept). */
export type KeptCard = <T>(of: FmTicket | string, said: unknown, make: () => T) => T;

/** What a ticket's card says beside its record (config/cockpitIssues, the one caller): its device's live lines while it
 *  is in progress (attention.ticketCases `live`: lost contact, an alarm), its Watch once its device reads right again or
 *  once it is closed and VESTA still confirms it (fm/faultConfirm), its device's next check (the soonest of that device's
 *  tickets'), the device a tap on its chip opens, and "closed" under Tickets › Closed. */
export interface TicketAt {
  live?: readonly AttentionItem[];
  watch?: ConfirmingFault;
  check?: CheckSaid | null;
  entityId?: string;
  /** Its device's name, as its Inbox card says it (attention.recordDevicePill). */
  device?: string;
  closed?: boolean;
}

/** ⚠️ A TICKET HAS ONE CARD, SAID ONE WAY (architecture review, 2026-12-14, item 6: "the same name and the same Status
 *  everywhere"): the Tickets tab built its card's head by hand (its stage, its device's live state, its Watch words, its
 *  next check) while the notice of the same ticket's alert drew its device's Inbox card, another head. This is the
 *  ticket's one card: the Tickets tab draws its head (cardFace) and so does the notice of its alert
 *  (messagesModel.cardOfMessage), and a link to it says `link`. ⚠️ ITS NAME ITS DEVICE'S, AS AN ISSUE'S CARD (owner,
 *  2026-12-31: "make sure the device name appear in the header and the description in the ticket card"), the ticket's own
 *  title under it (`about`); naming no device, its title is its name. Its alert's name its chip, its
 *  time who opened it and when, its icon where it came from; its first line its device's live state in that state's
 *  colour, then how it was last moved (its stage: faultNotes.moveState); its device right again or the ticket closed and
 *  confirmed, when it closes with its (i) and how it was cleared under it, as the Watch says it, its next check kept;
 *  under Closed, its close. Its device's live state stays on its first line whatever VESTA's message says
 *  (messagesModel.issueAsTold). Pure. */
export function ticketCard(t: FmTicket, at: TicketAt = {}): CardView {
  const watch = at.watch ? confirmParts(at.watch) : null;
  const live = cardStatuses(at.live ?? []);
  // (a ticket saved a moment ago, its device not read yet: the name stored with it)
  const said = faultName(t), device = at.device ?? t.deviceLabel;
  return {
    key: `ticket:${t.id}`, ticket: t.id, title: device || said, ...(device && device !== said ? { about: said } : {}),
    ...(at.entityId ? { entityId: at.entityId } : {}),
    ...(watch ? { look: "watched" as const, watched: watch } : at.closed ? { look: "closed" as const } : {}),
    lead: { sources: [faultSource(t)], severities: ["warn"] },
    nextCheck: watch ? { text: watch.tip, at: null, when: watch.when, pill: watch.when, tip: watch.tip } : at.check ?? null,
    lines: [{ key: `fault:${t.id}`, records: [], actions: [], asked: null, text: "", story: faultHistory(t), openedAt: faultBegan(t),
      // right again, its next check kept beside "Closes 14:49" (its part's pill: cardFace), and how it was cleared as
      // its who line, which no message of its alert blanks (`closing` is the Inbox's Watch line: issueAsTold)
      move: faultMove(t), state: live, closing: null, ...(watch ? { who: watch.did } : {}),
      ...(watch && at.check ? { check: at.check } : {}),
      ...alertNumberIn(alertNumberOf(t)), ...(faultAlertLabel(t) ? { alertLabel: faultAlertLabel(t) } : {}) }],
    status: live,
    tone: "handled",
    link: at.live?.[0] ? ticketLinkWords(at.live[0]) : faultName(t),
  };
}

/** ⚠️ A LINK TO A TICKET SAYS IT ONE WAY (architecture review, 2026-12-14, item 6: the Inbox said "Leak sensor: leak
 *  detected, ticket in progress", the device's window "Ticket in progress: Replace leak sensor battery"): while its
 *  device is wrong (`live`, the line of its lost contact or alarm), "<device>: <its state>, ticket in progress", in the
 *  device's window (ticketCard `link`); its device reading right, the ticket's title alone. Pure. */
export function ticketLinkWords(live: AttentionItem): string {
  const said = live.detail ? `${live.detail.charAt(0).toLowerCase()}${live.detail.slice(1)}, ` : "";
  return `${live.title}: ${said}${STAGE_WORDS.ticket.card.toLowerCase()}`;
}

interface CardsOpts {
  devices: Pick<VillaDevices, "recordCard"> & Partial<Pick<VillaDevices, "deviceOf">>;
  entities: Record<string, HassEntity>;
  entityMap: Parameters<typeof labelOf>[1];
  resolvedRooms: Record<string, string>;
  may: (entityId: string) => boolean;
  /** The cards made before, when a reader keeps them (cardsKept); absent: each is made anew. */
  kept?: KeptCard;
}

/** The card of a fault no longer open: titled by its device and its room as an open issue's is, its fault's title as
 *  its line and how it closed (`did`) under it; a Reopen only under Closed, on a "Not a problem while it lasts".
 *  None when the profile may not see its device; on no device card, in its device's room, when its device is hidden in the
 *  villa's system (as attention.attentionOf files the open one). */
function clearedCard(t: FmTicket, did: string, opts: CardsOpts, own: Pick<CardView, "key" | "look" | "nextCheck" | "watched" | "closedAt" | "erases">): CardView[] {
  const { devices, entities, entityMap, resolvedRooms, may } = opts;
  // its card as an open issue's (VillaDevices.recordCard: its device, or its own card for a hidden one)
  const card = devices.recordCard(t);
  if (card.entityId !== undefined && !may(card.entityId)) return [];
  const device = cardDevice(card, t.room, { entityMap, entities, resolvedRooms, deviceOf: devices.deviceOf });
  const title = faultName(t);
  return [{
    ...own,
    // a hidden device's card has its room too (recordCardRoom, owner 2026-12-18)
    ...cardHead(device, title, recordCardRoom(card, t.room, resolvedRooms)),
    entityId: device?.key,
    // ⚠️ A CLOSED CARD NEVER WEARS THE WATCH (owner, 2026-11-07: Closed cards showed the Watch list's green check):
    // the check is the Watch card's alone; a closed one wears where it came from, as an open issue does, in the status
    // vocabulary's grey of what is over (its strip's tone)
    lead: own.look === "closed" ? { sources: [faultSource(t)], severities: ["lost"] } : null,
    lines: [{ key: `fault:${t.id}`, origin: [faultOrigin(t, friendlyIn(entities))], records: [], actions: own.look === "closed" ? closedActions(workRecord(t), closedTold(t).reopen) : [], asked: null, text: device && title !== device.label ? title : "",
      // its history, its Status as an open one's (faultNotes.faultHistory)
      story: faultHistory(t), openedAt: faultBegan(t),
      closing: own.look === "closed" ? null : did, state: [],
      ...(own.look === "closed" ? { move: faultMove(t) } : {}),
      ...alertNumberIn(alertNumberOf(t)),
      ...(faultAlertLabel(t) ? { alertLabel: faultAlertLabel(t) } : {}) }],
    // a watched one is being handled (VESTA closes it), a closed one is over: both quiet but the watch's green
    tone: own.look === "watched" ? "handled" : "lost",
  }];
}

/** A problem's words without the device's name the window's title already says, nor its period: "Sensor_1234 has
 *  been offline for over 8d 13h." on that sensor's card says "offline for over 8d 13h". The card's own words
 *  (its line, else the title of VESTA's message of it); "" when it says none. */
function shortWords(card: Pick<CardView, "title">, line: CardLine): string {
  let words = (line.text || line.told?.title || "").trim().replace(/\.$/, "");
  // another of the device's names before "has been" (the night check's "<entity name> has been offline for …")
  const named = /^\S+\s+has been\s+(.+)$/i.exec(words);
  if (words.toLowerCase().startsWith(`${card.title.toLowerCase()} `)) words = words.slice(card.title.length).trim();
  else if (named) words = named[1];
  return words.replace(/^(?:has been|is|was)\s+/i, "");
}

/** ⚠️ ONE CASE IS SAID ONCE (owner, 2026-12-14: "so we never see double reports or faults or cards, for a single case"):
 *  does a device window's issue line, folded as drawn (foldWords), say `entityId`'s own live state, lost contact or an
 *  alarm (`words`: "Unavailable", "Missing", "Leak detected")? One of `cards` holds that state (its line,
 *  attention.stateLineId, or the alert's line that took it over: CardLine.holds), and the folded line shows it: its
 *  words, or, when that state's own line is the only problem, that line itself (its state, or the words of the fault
 *  folded onto it, which the card says in the state's place: stateBesideFault). Then the window draws no second pill of
 *  it (UnavailableNotice, the sensor window's alarm). Pure. */
export function cardsSayState(cards: readonly CardView[], kind: "unavailable" | "alarm", entityId: string, words: string): boolean {
  const key = stateLineId(kind, entityId);
  const lines = cards.flatMap((c) => c.lines);
  if (!lines.some((l) => l.key === key || !!l.holds?.includes(key))) return false;
  return (lines.length === 1 && lines[0].key === key) || saysWord(foldWords(cards), words);
}

/** Is an alert open about the device of one of `ids` (cardFocused, the device window's rule)? A card among `cards` (the
 *  open issues and the visits waiting) that is not over and holds an alert: VESTA's (`alertNumber`) or a message of it
 *  (`told`: VESTA's or the villa's own). Its notice is the case's: a fresh "Motion detected" of that device is not said
 *  again (Dashboard). A ticket, a late task or a device's state alone is no alert. Pure. */
export function alertCovers(cards: readonly CardView[], ids: readonly string[], deviceOf: (entityId: string) => string): boolean {
  return cards.some((c) => !c.look && c.lines.some((l) => l.alertNumber !== undefined || !!l.told)
    && cardFocused(c.entityId, ids, deviceOf));
}

/** ⚠️ A DEVICE WINDOW'S ISSUES, FOLDED TO ONE LINE (owner, 2026-12-06: "collapse the ticket/fault card (to only show 1
 *  liner) in the device modal"): what its open cards say, in the cards' own words. One problem: where it stands, then
 *  what is wrong ("Ticket in progress · offline for over 8d 13h"); several: their count, then each one's state once
 *  ("2 problems · Ticket in progress, Unavailable"). DeviceIssues draws it. Pure. */
export function foldWords(cards: readonly CardView[]): string {
  const parts = cards.flatMap((card) => card.lines.map((line) => ({ card, line })));
  if (parts.length === 1) {
    const { card, line } = parts[0];
    const state = cardStrip(card).status.map((s) => s.text).join(", ");
    return [state, shortWords(card, line)].filter(Boolean).join(" · ");
  }
  const states = parts.map(({ line }) => lineStrip(line).status[0]?.text ?? "").filter(Boolean);
  const once = states.filter((s, i) => states.indexOf(s) === i);
  return [`${parts.length} problems`, once.join(", ")].filter(Boolean).join(" · ");
}
