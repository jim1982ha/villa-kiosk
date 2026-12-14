// src/config/cockpitIssues.ts
// THE COCKPIT'S ISSUES FOR ONE PROFILE, AS DRAWN (architecture review, 2026-10-26): every card of Messages › Open issues, the
// open issues (one per device, cockpitCard) and the Watched list (the faults a person closed that the VESTA Agent reads
// again, fm/faultConfirm), from ONE profile's view of the villa (attention.attentionFor). Pure; Messages only
// draws what this returns, a check reads it by value.
//
// ⚠️ ONE PREDICATE FOR EVERY SECTION (owner, 2026-10-25): the Watched list was built beside the open issues, in the page,
// through a visibility of its own. Every section passes the one the profile's view owns for problems
// (VillaAttention.raises: the profile may open it), and files a hidden device's fault as the open issues do: under
// "Other", on no device card (architecture review item 5, 2026-11-13: hidden is no longer dropped).

import type { AgentCadence } from "@/agent/agentApi";
import type { ConfirmingFault } from "@/fm/faultConfirm";
import { closedTicketsNow, confirmingFaults, confirmingTickets, watchAsOf } from "@/fm/faultStanding";
import { ticketsByDevice } from "@/fm/deviceWork";
import { cardCheck } from "@/fm/faultTiming";
import { faultSource } from "@/fm/issueSource";
import type { FmData } from "@/fm/fmTypes";
import type { HassEntity } from "@/types/ha.types";
import { groupAttention, ticketCases, type AttentionItem, type OnWatch, type TicketCase, type VillaAttention } from "./attention";
import { CARD_TONE_RANK, closedCards, cockpitCard, confirmingCards, ticketCard, ticketLinkWords, type CardView, type TicketAt } from "./cockpitCard";
import type { labelOf } from "./EntityMap";

export interface CockpitIssues {
  /** The open issues, one card per device, in the list's order: what the title counts. */
  open: CardView[];
  /** The Watched list: closed faults the VESTA Agent confirms, never counted, the soonest verdict first. */
  watched: CardView[];
  /** The faults that are over, the last closed first: the Closed section's, with what VESTA told of them. */
  closed: CardView[];
  /** The alerts of the tickets' cards (`tickets`: in progress, being confirmed or closed, the Tickets tab's, one list):
   *  their one card is in the Tickets tab, so VESTA's message of one is listed nowhere in the Inbox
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
}): CockpitIssues {
  const { fmData, cadence, now, entities, entityMap, resolvedRooms } = opts;
  // ⚠️ TICKETS ONLY FOR A PROFILE WITH THE TICKETS TAB (owner, 2026-12-14, the recommended answer: a Guest sees a ticket's
  // alert as an ordinary card under Notifications, with no Tickets link): without it no ticket is shown anywhere, no link
  // line, no ticket's card, no count; the device's problem a ticket is about stays an ordinary Open issues card
  const withTickets = opts.tickets ?? true;
  const cards = { devices: view.devices, entities, entityMap, resolvedRooms, may: view.raises };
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
  }, cadence, now) : [];
  return {
    // ⚠️ IN THEIR COLOUR'S ORDER (owner, 2026-11-05): red, amber, grey, then what is being handled; within a colour the
    // grouping's own order (attention.groupAttention), a stable sort
    open: groupAttention([...split.inbox, ...(withTickets ? ticketLinks(split.tickets) : ticketedLive(split.tickets))])
      .map((g) => cockpitCard(g, cadence, now)).sort((a, b) => CARD_TONE_RANK[a.tone ?? "warn"] - CARD_TONE_RANK[b.tone ?? "warn"]),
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

/** ⚠️ A TICKET'S DEVICE WRONG AGAIN IS SAID IN OPEN ISSUES, AS A LINK (review of 2026-12-14; owner: "one case one card",
 *  "there can be links of course, when relevant"): a leak sounding, a lock jammed, a device offline on a ticket's device
 *  was red on the map and in the top bar's colour while Open issues said "Nothing needs attention.". One line per such
 *  ticket, "Leak sensor: leak detected, ticket in progress" (cockpitCard.ticketLinkWords), its words the link to the
 *  ticket's card in the Tickets tab (`linksTo` "tickets"), in the live state's colour, counted as an open issue; never a card of its own (no buttons, no
 *  Status: those are the ticket's). Its twins share it. Pure. */
function ticketLinks(cases: readonly TicketCase[]): AttentionItem[] {
  const seen = new Set<AttentionItem[]>();
  return cases.flatMap((c) => {
    const live = c.live[0];
    if (!live || seen.has(c.live)) return [];
    seen.add(c.live);
    return [{
      id: `ticket-link:${c.ticketId}`, kind: live.kind, ...(live.critical ? { critical: true } : {}),
      // the words every link to this ticket says (the device window's too: ticketCard `link`)
      title: ticketLinkWords(live),
      source: "live" as const, linksTo: "tickets" as const, ticketId: c.ticketId,
      ...(live.openedAt ? { openedAt: live.openedAt } : {}),
    }];
  });
}

/** Ticket `t`'s one card among `issues.tickets` (cockpitCard.ticketCard): what the Tickets tab draws and a device window's
 *  link to it says. A ticket saved a moment ago, before the cards are read again: its card made the same way, nothing yet
 *  said of its device. Pure. */
export function cardOfTicket(issues: Pick<CockpitIssues, "tickets">, t: FmData["tickets"][number]): CardView {
  return issues.tickets.find((c) => c.ticket === t.id) ?? ticketCard(t);
}

/** Every ticket's one card (cockpitCard.ticketCard), as the Tickets tab lists them: in progress, one group per device
 *  (deviceWork.ticketsByDevice), each saying its device's live state (`live`, by record id: ticketCases), or, its device
 *  right again, its Watch (`watch`), and the soonest next check of its device's tickets; then those VESTA still confirms
 *  (faultStanding.confirmingTickets), then the closed ones (closedTicketsNow). Pure. */
function ticketsOf(fmData: FmData, devices: Pick<VillaAttention, "devices">["devices"],
  states: { live: Record<string, readonly AttentionItem[]>; watch: Record<string, ConfirmingFault> },
  cadence: AgentCadence | null, now: Date): CardView[] {
  const at = (t: FmData["tickets"][number], more: TicketAt): TicketAt => {
    const entityId = devices.recordCard(t).opens;
    return { ...more, ...(entityId ? { entityId } : {}) };
  };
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
