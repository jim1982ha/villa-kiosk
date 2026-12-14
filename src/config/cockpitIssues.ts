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
import type { FmData } from "@/fm/fmTypes";
import type { HassEntity } from "@/types/ha.types";
import { groupAttention, ticketCases, type AttentionItem, type OnWatch, type TicketCase, type VillaAttention } from "./attention";
import { alertNumberOf, isTicketRecord, STAGE_WORDS } from "@/fm/fmEngine";
import { CARD_TONE_RANK, closedCards, cockpitCard, confirmingCards, liveStates, ticketCards, type CardView } from "./cockpitCard";
import type { RecordStatus } from "@/components/fm/RecordCard";
import type { labelOf } from "./EntityMap";

export interface CockpitIssues {
  /** The open issues, one card per device, in the list's order: what the title counts. */
  open: CardView[];
  /** The Watched list: closed faults the VESTA Agent confirms, never counted, the soonest verdict first. */
  watched: CardView[];
  /** The faults that are over, the last closed first: the Closed section's, with what VESTA told of them. */
  closed: CardView[];
  /** The alerts whose fault is a ticket this profile is shown (fmEngine.isTicketRecord: in progress, being confirmed or
   *  closed): their one card is in the Tickets tab, so VESTA's message of one is listed nowhere in the Inbox
   *  (messagesModel.messagePlaces "ticket", for a profile with the Tickets tab) and a link to one lands there (caseHome). */
  ticketAlerts: number[];
  /** The card of each ticket this profile is shown (cockpitCard.ticketCards), listed nowhere in the Inbox: what the
   *  notice of a ticket's alert draws and opens (messagesModel.cardOfMessage). */
  tickets: CardView[];
  /** What each ticket in progress this profile is shown says beside its stage, by record id (twins too): its device's
   *  live state (`live`: lost contact, an alarm, from the same lines its Inbox card held: attention.ticketCases) and, its
   *  device right again, its Watch words (`watch`: "Closes 14:49", what it reads since when). */
  ticketStates: Record<string, { live: RecordStatus[]; watch?: ConfirmingFault }>;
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
  const shown = (t: FmData["tickets"][number]) => { const card = view.devices.recordCard(t);
    return card.entityId === undefined || view.raises(card.entityId); };
  const split = ticketCases(view.attentionItems);
  const ticketed = view.attentionItems.filter((i) => !split.inbox.includes(i));
  // ...a ticket whose device is right again: its card says the Watch words, and its alert's notice has its card (M3)
  const rightAgain = (view.clearing ?? []).filter((c) => c.item.stage === "ticket");
  const ticketGroups = groupAttention([...ticketed, ...rightAgain.map((c) => c.item)]);
  const at = now.getTime();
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
      ticketAlerts: [...new Set(fmData.tickets.flatMap((t) => {
        const n = alertNumberOf(t);
        return n !== undefined && isTicketRecord(t) && shown(t) ? [n] : [];
      }))],
      tickets: ticketCards(ticketGroups, confirmingTickets(fmData, cadence, at), closedTicketsNow(fmData, cadence, at), cadence, now, cards),
      ticketStates: Object.fromEntries([
        ...split.tickets.map((c) => [c.ticketId, { live: liveStates(c.live) }] as const),
        ...rightAgain.flatMap((c) => [c.item.ticketId, ...(c.item.twins ?? [])].flatMap((id) => (id
          ? [[id, { live: [], watch: watchAsOf(c.fault, at) }] as const] : []))),
      ]),
      inProgress: ticketGroups.length,
    } : { ticketAlerts: [], tickets: [], ticketStates: {}, inProgress: 0 }),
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
 *  ticket, "Leak sensor: leak detected, ticket in progress", its words the link to the ticket's card in the Tickets tab
 *  (`opens` "tickets"), in the live state's colour, counted as an open issue; never a card of its own (no buttons, no
 *  Status: those are the ticket's). Its twins share it. Pure. */
function ticketLinks(cases: readonly TicketCase[]): AttentionItem[] {
  const seen = new Set<AttentionItem[]>();
  return cases.flatMap((c) => {
    const live = c.live[0];
    if (!live || seen.has(c.live)) return [];
    seen.add(c.live);
    const said = live.detail ? `${live.detail.charAt(0).toLowerCase()}${live.detail.slice(1)}, ` : "";
    return [{
      id: `ticket-link:${c.ticketId}`, kind: live.kind, ...(live.critical ? { critical: true } : {}),
      title: `${live.title}: ${said}${STAGE_WORDS.ticket.card.toLowerCase()}`,
      source: "live" as const, opens: "tickets" as const, ticketId: c.ticketId,
      ...(live.openedAt ? { openedAt: live.openedAt } : {}),
    }];
  });
}
