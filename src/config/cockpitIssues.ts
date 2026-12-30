// src/config/cockpitIssues.ts
// THE COCKPIT'S ISSUES FOR ONE PROFILE, AS DRAWN (architecture review, 2026-10-26): every card of Messages › Open issues, the
// open issues (one per device, cockpitCard) and the Watched list (the faults a person closed that the VESTA Agent reads
// again, fm/faultConfirm), from ONE profile's view of the villa (attention.attentionFor). Pure; Messages only
// draws what this returns, a check reads it by value.
//
// ⚠️ ONE PREDICATE FOR EVERY SECTION (owner, 2026-10-25): the Watched list was built beside the open issues, in the page,
// through a visibility of its own. Every section passes the one the profile's view owns for problems
// (VillaAttention.raises: the profile may open it), and files a hidden device's fault as the open issues do:
// on a card of its own, no device card (architecture review item 5, 2026-11-13: hidden is no longer dropped).

import type { AgentCadence } from "@/agent/agentApi";
import type { ConfirmingFault } from "@/fm/faultConfirm";
import { closedTicketsNow, confirmingFaults, confirmingTickets, watchAsOf } from "@/fm/faultStanding";
import { ticketsByDevice } from "@/fm/deviceWork";
import { cardCheck } from "@/fm/faultTiming";
import { faultSource } from "@/fm/issueSource";
import type { FmData } from "@/fm/fmTypes";
import type { HassEntity } from "@/types/ha.types";
import { attentionSeverity, groupAttention, recordDevicePill, ticketCases, type AttentionItem, type OnWatch, type TicketCase, type VillaAttention } from "./attention";
import { CARD_TONE_RANK, closedCards, cockpitCard, confirmingCards, nameSaid, ticketCard as cardOf, type CardView, type KeptCard, type TicketAt } from "./cockpitCard";
import { faultName, namedByClock } from "@/fm/fmEngine";
import { entityReads, reported } from "@/ha/entityReads";
import { pushedChange, type PushedChange } from "@/ha/entityStore";
import { sameData } from "@/utils/sameData";
import { busy } from "@/utils/busyMark";
import type { labelOf } from "./EntityMap";
import type { AppConfig } from "./AppConfig";

export interface CockpitIssues {
  /** The open issues, one card per device, in the list's order: what the title counts. */
  open: CardView[];
  /** The Watched list: closed faults the VESTA Agent confirms, never counted, the soonest verdict first. */
  watched: CardView[];
  /** The faults that are over, the last closed first: the Closed section's, with what VESTA told of them. */
  closed: CardView[];
  /** The alerts of the tickets' cards (`tickets`: in progress, being confirmed or closed, the Tickets tab's, one list):
   *  their one card is in the Tickets tab, so VESTA's message of one is listed in the Inbox only on its device's card while that device is red
   *  (messagesModel.messagePlaces "ticket", for a profile with the Tickets tab) and a link to one lands there (caseHome). */
  ticketAlerts: number[];
  /** Each ticket's one card (cockpitCard.ticketCard), in progress, being confirmed and closed, listed nowhere in the
   *  Inbox: what the Tickets tab draws, what the notice of a ticket's alert draws and opens (messagesModel.cardOfMessage),
   *  and the words of a link to it (`link`: a device window's). */
  tickets: CardView[];
  /** How many tickets in progress this profile is shown, one per device (the Tickets tab's cards): what Open issues'
   *  empty line says when they are all that is open. */
  inProgress: number;
}

/** Everything on Watch: the open faults right again or held as expected (`clearing`, each with its card's fields, made
 *  from its own record: fm/faultStanding) and the closed faults VESTA confirms (faultStanding.confirmingFaults), the
 *  soonest close first, those awaiting their moment last. ⚠️ NEVER LOOKED UP AGAIN (architecture review, 2026-11-13): a
 *  fault right again was found again here by its id in `fmData`, and dropped when it was not there: in neither list. */
function watchList(clearing: readonly OnWatch[], fmData: FmData, cadence: AgentCadence | null, now: Date): ConfirmingFault[] {
  const right = clearing.map((c) => watchAsOf(c.fault, now.getTime()));
  const order = (c: ConfirmingFault) => (Number.isNaN(c.at) ? Infinity : c.at);
  return [...right, ...confirmingFaults(fmData, cadence, now.getTime())].sort((a, b) => order(a) - order(b));
}

/** Every card Open issues draws for the profile whose view is `view` (useVillaAttention). `fmData`: the fault
 *  records; `cadence`: the VESTA Agent's own timing (null: it did not say); `now`: the moment the cards are read at. */
export function cockpitIssues(view: Pick<VillaAttention, "attentionItems" | "devices" | "raises" | "clearing">, opts: {
  fmData: FmData;
  cadence: AgentCadence | null;
  now: Date;
  entities: Record<string, HassEntity>;
  entityMap: Parameters<typeof labelOf>[1];
  resolvedRooms: Record<string, string>;
  /** The profile has the Tickets tab (auth/doors `facility`); absent: it has. */
  tickets?: boolean;
  /** The records' cards made before (cardsKept); absent: each is made anew. */
  kept?: KeptCard;
}): CockpitIssues {
  const { fmData, cadence, now, entities, entityMap, resolvedRooms } = opts;
  // ⚠️ TICKETS ONLY FOR A PROFILE WITH THE TICKETS TAB (owner, 2026-12-14, the recommended answer: a Guest sees a ticket's
  // alert as an ordinary card under Notifications, with no Tickets link): without it no ticket is shown anywhere, no link
  // line, no ticket's card, no count; the device's problem a ticket is about stays an ordinary Open issues card
  const withTickets = opts.tickets ?? true;
  const cards = { devices: view.devices, entities, entityMap, resolvedRooms, may: view.raises, ...(opts.kept ? { kept: opts.kept } : {}) };
  // ⚠️ A TICKET IS THE TICKETS TAB'S ALONE (owner, 2026-12-14: "so we never see double reports or faults or cards, for a
  // single case"): a ticket in progress was a card under Open issues (its Edit Ticket) and again in the Tickets tab.
  // Open issues, Watch and Closed leave every ticket out (attention.withoutTickets, faultStanding's lists); the villa's
  // problems keep it (the map's mark, the villa's health, the Recap's readiness: attention.attentionFor)
  const clearing = (view.clearing ?? []).filter((c) => c.item.stage !== "ticket");
  const split = ticketCases(view.attentionItems);
  const ticketed = view.attentionItems.filter((i) => !split.inbox.includes(i));
  // ...a ticket whose device is right again: its card says the Watch words (ticketCard `watch`)
  const rightAgain = (view.clearing ?? []).filter((c) => c.item.stage === "ticket");
  // the tickets in progress this profile is shown, one per device, as the Tickets tab's cards are counted
  const ticketGroups = groupAttention([...ticketed, ...rightAgain.map((c) => c.item)]);
  const at = now.getTime();
  const tickets = withTickets ? ticketsOf(fmData, view.devices, {
    live: Object.fromEntries(split.tickets.map((c) => [c.ticketId, c.live])),
    watch: Object.fromEntries(rightAgain.flatMap((c) => [c.item.ticketId, ...(c.item.twins ?? [])]
      .flatMap((id) => (id ? [[id, watchAsOf(c.fault, at)] as const] : [])))),
  }, cadence, now, { entities, entityMap }, opts.kept) : [];
  return {
    // ⚠️ IN THEIR COLOUR'S ORDER (owner, 2026-11-05): red, amber, grey, then what is being handled; within a colour the
    // grouping's own order (attention.groupAttention), a stable sort
    open: groupAttention([...split.inbox, ...(withTickets ? redAgain(split.tickets, ticketed) : ticketedLive(split.tickets))])
      // each kept while its problems, the clock and the Agent's timing say the same (cardsKept)
      .map((g) => (opts.kept ? opts.kept(g.key, [g, cadence, at], () => cockpitCard(g, cadence, now)) : cockpitCard(g, cadence, now))).sort((a, b) => CARD_TONE_RANK[a.tone ?? "warn"] - CARD_TONE_RANK[b.tone ?? "warn"]),
    // ⚠️ RIGHT AGAIN IS ON WATCH (owner, 2026-11-12): a fault waiting out the Agent's clear wait (attention's `clearing`)
    // beside the closed faults VESTA confirms, one card per device, the soonest close first
    watched: confirmingCards(watchList(clearing, fmData, cadence, now), cards),
    closed: closedCards(fmData, cadence, now, cards),
    ...(withTickets ? {
      tickets,
      // ...the alerts of those same cards, one list: a ticket's alert is never listed in the Inbox while its card is here
      ticketAlerts: [...new Set(tickets.flatMap((c) => c.lines.flatMap((l) => (l.alertNumber !== undefined ? [l.alertNumber] : []))))],
      inProgress: ticketGroups.length,
    } : { ticketAlerts: [], tickets: [], inProgress: 0 }),
  };
}

/** The live states the tickets in progress are about (ticketCases' `live`: a device offline, an alarm), each once, as
 *  ordinary problems: Open issues' cards of them for a profile without the Tickets tab, who is shown no ticket. Pure. */
function ticketedLive(cases: readonly TicketCase[]): AttentionItem[] {
  return [...new Set(cases.flatMap((c) => c.live))];
}

/** ⚠️ A TICKET IS IN OPEN ISSUES ONLY WHILE ITS DEVICE IS RED (owner, 2026-12-31: a ticket about an offline sensor
 *  was a card there and in Tickets, one about a pump's power in Tickets alone: "so that it's consistent"). An alarm
 *  (a leak, a jammed lock) or a critical device offline must be seen at once (attention.attentionSeverity): its device's ordinary card (2026-12-15: a card, never a link), its live state with
 *  the ticket's line folded on it (attention.groupAttention), "Ticket in progress" its move and Edit Ticket its button,
 *  counted as an open issue. Any other device offline, or reading right, the ticket is the Tickets tab's alone, whose card says
 *  "Unavailable". `ticketed`: the problems ticketCases took out of the Inbox. Pure. */
function redAgain(cases: readonly TicketCase[], ticketed: readonly AttentionItem[]): AttentionItem[] {
  const wrong = cases.filter((c) => c.live.some((i) => attentionSeverity(i) === "danger"));
  const ids = new Set(wrong.map((c) => c.ticketId));
  const live = new Set(wrong.flatMap((c) => c.live));
  return ticketed.filter((i) => live.has(i)
    || (i.kind === "fault" && [i.ticketId, ...(i.twins ?? [])].some((id) => id !== undefined && ids.has(id))));
}

/** Ticket `t`'s one card among `issues.tickets` (cockpitCard.ticketCard): what the Tickets tab draws and a device window's
 *  link to it says. A ticket saved a moment ago, before the cards are read again: its card made the same way, nothing yet
 *  said of its device. Pure. */
export function cardOfTicket(issues: Pick<CockpitIssues, "tickets">, t: FmData["tickets"][number]): CardView {
  return issues.tickets.find((c) => c.ticket === t.id) ?? cardOf(t);
}

/** Every ticket's one card (cockpitCard.ticketCard), as the Tickets tab lists them: in progress, one group per device
 *  (deviceWork.ticketsByDevice), each saying its device's live state (`live`, by record id: ticketCases), or, its device
 *  right again, its Watch (`watch`), and the soonest next check of its device's tickets; then those VESTA still confirms
 *  (faultStanding.confirmingTickets), then the closed ones (closedTicketsNow). Pure. */
function ticketsOf(fmData: FmData, devices: Pick<VillaAttention, "devices">["devices"],
  states: { live: Record<string, readonly AttentionItem[]>; watch: Record<string, ConfirmingFault> },
  cadence: AgentCadence | null, now: Date, names: Pick<Parameters<typeof recordDevicePill>[1], "entities" | "entityMap">,
  kept: KeptCard = (_t, _said, make) => make()): CardView[] {
  const at = (t: FmData["tickets"][number], more: TicketAt): TicketAt => {
    const { opens, label } = recordDevicePill(t, { devices, ...names });
    return { ...more, ...(opens ? { entityId: opens } : {}), ...(label ? { device: label } : {}) };
  };
  // each ticket's card made once and kept while its record and what is said beside it are the same (cardsKept)
  // (...and its name, when it says a duration: cockpitCard.nameSaid)
  const ticketCard = (t: FmData["tickets"][number], beside: TicketAt) => kept(t, nameSaid(t, beside), () => cardOf(t, beside));
  return [
    ...ticketsByDevice(fmData.tickets, devices.cardOfRecord).flatMap((g) => {
      const check = cardCheck(g.records.map((t) => ({ source: faultSource(t), check: t.check, openedAt: t.openedAt,
        ...(t.monitoredUntil ? { monitoredUntil: t.monitoredUntil } : {}) })), cadence, now);
      return g.records.map((t) => ticketCard(t, at(t, { check, ...(states.live[t.id]?.length ? { live: states.live[t.id] } : {}),
        ...(states.watch[t.id] ? { watch: states.watch[t.id] } : {}) })));
    }),
    ...confirmingTickets(fmData, cadence, now.getTime()).map((c) => ticketCard(c.ticket, at(c.ticket, { watch: c }))),
    ...closedTicketsNow(fmData, cadence, now.getTime()).map((t) => ticketCard(t, at(t, { closed: true }))),
  ];
}

/** The same cards in the same order (the same objects), the same counts: nothing of `b` is new beside `a`. */
function sameCards(a: CockpitIssues, b: CockpitIssues): boolean {
  const same = <T>(x: readonly T[], y: readonly T[]) => x.length === y.length && x.every((c, i) => c === y[i]);
  return same(a.open, b.open) && same(a.watched, b.watched) && same(a.closed, b.closed) && same(a.tickets, b.tickets)
    && same(a.ticketAlerts, b.ticketAlerts) && a.inProgress === b.inProgress;
}

/** The settings the cards stand on (cardsKept's `standing`): the three the villa's devices and a profile's rights to a
 *  problem are built from (config/VillaModel: the devices' rows, the devices shown as one, the ones removed).
 *  ⚠️ THE WHOLE SETTINGS STOOD HERE (the runtime scan, 2026-12-24: any setting saved, the villa's name or "Only on",
 *  made every card again, 104 ms at 485 records): a card is made from the problems, the records and the devices, and
 *  no other setting reaches it (cockpitIssues is handed none; what a profile is told of asks deviceAccess `has`, which
 *  reads neither the map's filter nor "Only on"). tests/oracles/cards_kept_differential.mjs changes every setting. */
export function cardSettings(config: Pick<AppConfig, "entityMap" | "deviceGroups" | "dismissedEntityIds">): readonly unknown[] {
  return [config.entityMap, config.deviceGroups, config.dismissedEntityIds];
}

/** What a profile's cards were last made from (cardsKept): one per reader, for as long as it reads. */
export interface CardsMemory {
  last?: { view: unknown; inputs: readonly unknown[]; entities: Record<string, HassEntity>; read: ReadonlySet<string>; issues: CockpitIssues;
    /** The records whose name says a duration (fmEngine.namedByClock), each with its name as it read before the cards
     *  were made: the one thing a card says of the clock itself, between two ticks of `now`. */
    named: readonly (readonly [FmData["tickets"][number], string])[] };
  /** Each record's card and each open issue's (by its group's key), with what was said beside it and the devices it was made from. */
  cards: Map<object | string, { said: unknown; read: ReadonlySet<string>; made: unknown }>;
}
export const cardsMemory = (): CardsMemory => ({ cards: new Map() });

/** ⚠️ THE CARDS ARE MADE AGAIN ONLY WHEN SOMETHING THEY SAY CHANGED (owner, 2026-12-24: every device report rebuilt
 *  every card, the Inbox closed or not, "an extremely bad way of handling the resources"). cockpitIssues' answer for the
 *  reader holding `memory`:
 *  - the SAME cards (the same objects) when the problems say the same (by value: they are listed anew at every report),
 *    the records, the clock and the settings are the same, and no device a card was made from reported;
 *  - else made again, each record's card (Closed's, a ticket's) kept when its own record and its own device did not move.
 *  `standing`: everything but the devices' states that the villa's devices and the profile's rights are built from (the
 *  settings, the registry, the fold, the role): the same objects, the same answers about which card a record goes on
 *  and who may see it. `pushed`: the batch of reports that made `opts.entities`, when one did (entityStore.pushedChange). */
export function cardsKept(memory: CardsMemory, view: Parameters<typeof cockpitIssues>[0], opts: Omit<Parameters<typeof cockpitIssues>[1], "kept">,
  standing: readonly unknown[], pushed: PushedChange | undefined = pushedChange(opts.entities)): CockpitIssues {
  // (timed: the reading window's longest piece of work is named in the `frames` reading, utils/busyMark)
  return busy("cards", () => cardsNow(memory, view, opts, standing, pushed));
}

function cardsNow(memory: CardsMemory, view: Parameters<typeof cockpitIssues>[0], opts: Omit<Parameters<typeof cockpitIssues>[1], "kept">,
  standing: readonly unknown[], pushed: PushedChange | undefined): CockpitIssues {
  const { last } = memory;
  // what the cards read of the view: its problems by value, the rest (the devices, the rights) through `standing`
  // ...and the Agent's timing by value too: its status is read again when the Cockpit opens, closes or changes tab, and
  // says the same (the runtime scan, 2026-12-24: every card was rebuilt on those presses)
  const seen = { attentionItems: view.attentionItems, clearing: view.clearing ?? [], cadence: opts.cadence };
  const fixed = [opts.entityMap, opts.resolvedRooms, opts.tickets ?? true, ...standing];
  const inputs = [opts.fmData, opts.now.getTime(), ...fixed];
  const same = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const news = last ? reported(last.entities, opts.entities, pushed) : null;
  const untouched = (read: ReadonlySet<string>) => !!news && !news.some((id) => read.has(id));
  // ⚠️ ...AND NO NAME THAT SAYS A DURATION READS ANOTHER WAY NOW (review, 2026-12-24): a card's title "… offline for 42s"
  // is worded from the clock itself (fmEngine.faultName), not from `now`, the minute's
  if (last && same(last.inputs, inputs) && untouched(last.read) && sameData(last.view, seen)
    && last.named.every(([t, name]) => faultName(t) === name)) {
    last.entities = opts.entities;
    return last.issues;
  }
  // read BEFORE any card is made: a name that reads the same at a later reading then read the same all the while (a
  // duration only grows), so every card made below says it
  const named = opts.fmData.tickets.filter(namedByClock).map((t) => [t, faultName(t)] as const);
  // a record's card stays while the standing answers are the same and its own devices did not report
  // (the cards as they were are still compared with: one made again that says the same stays the same object)
  const before = new Map(memory.cards);
  if (!last || !news || !same(last.inputs.slice(2), fixed)) memory.cards.clear();
  else for (const [key, c] of memory.cards) if (!untouched(c.read)) memory.cards.delete(key);
  const reads = entityReads(opts.entities);
  const next: CardsMemory["cards"] = new Map();
  const kept: KeptCard = (record, said, make) => {
    // one card per record in a reading (a closed fault is no ticket); a record asked twice is made, not kept
    const had = next.has(record) ? undefined : memory.cards.get(record);
    if (had && sameData(had.said, said)) {
      for (const id of had.read) reads.ids.add(id);
      next.set(record, had);
      return had.made as ReturnType<typeof make>;
    }
    const read = new Set<string>();
    reads.note(read);
    const anew = make();
    reads.note(null);
    // made again and saying what it said (its device reported a reading no card shows): the card it was
    const was = next.has(record) ? undefined : before.get(record);
    const made = was && sameData(was.made, anew) ? was.made as typeof anew : anew;
    if (!next.has(record)) next.set(record, { said, read, made });
    return made;
  };
  const made = cockpitIssues(view, { ...opts, entities: reads.seen, kept });
  // every card kept (its device reported and it says the same, a record saved as it was): the same answer, so what
  // is built on it (the Inbox's lists, the unread mark: messagesModel.messagePlaces) is not built again
  const issues = last && sameCards(last.issues, made) ? last.issues : made;
  memory.cards = next;
  memory.last = { view: seen, inputs, entities: opts.entities, read: reads.ids, issues, named };
  return issues;
}
