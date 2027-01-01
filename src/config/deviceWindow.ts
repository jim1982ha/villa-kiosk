// src/config/deviceWindow.ts
// WHAT A DEVICE'S WINDOW SAYS OF ITS OPEN CASES, each case once (owner, 2026-12-14: "so we never see double reports or
// faults or cards, for a single case"): its lines in order, whether they say a state already, and whether its footer
// still needs Open Ticket. Pure; panels/DeviceWindowPieces draws it.

import { deviceTickets, offersTicket } from "@/fm/deviceWork";
import type { FmTicket } from "@/fm/fmTypes";
import { cardFocused, lateTasksOn, type AttentionItem, type LateTask } from "./attention";
import { cardsSayState, ticketSaysState, type CardView } from "./cockpitCard";
import type { VillaDevices } from "./deviceGroups";

/** One folded line: the device's issue cards together, or one ticket in progress. */
export type CaseLine =
  | { kind: "issues"; key: "issues"; cards: CardView[] }
  | { kind: "ticket"; key: string; ticket: FmTicket; card: CardView; /** On its issue card already (drawnLines). */ onCard: boolean };

export interface DeviceWindow {
  /** Its lines in order; drawn through drawnLines. */
  lines: CaseLine[];
  /** Its late tasks, each a link under the lines. */
  late: LateTask[];
  /** Do the lines, folded, say `entityId`'s lost contact or alarm in `words` already? */
  says: (kind: "unavailable" | "alarm", entityId: string, words: string) => boolean;
  /** No line holds a ticket or offers to open one: the footer does. */
  needsOpenTicket: boolean;
}

/** The lines to draw: each case once. ⚠️ A FORM BEING FILLED IN STAYS (review, 2027-01-01): the device turning red moves
 *  its ticket to the issue card, and what was typed in the ticket's Close form went with its line; the line stays while
 *  `writing` says its form is open. */
export const drawnLines = (lines: readonly CaseLine[], writing: (ticket: string) => boolean): CaseLine[] =>
  lines.filter((l) => l.kind === "issues" || !l.onCard || writing(l.key));

/** The window on `ids` (the device and its linked entity; none for a profile that does not manage Facility work). */
export function deviceWindow(ids: readonly string[], from: {
  /** The open issues and the visits waiting, as told (AnnouncementsContext waitingCards). */
  cards: readonly CardView[];
  records: readonly FmTicket[];
  /** A ticket's one card (TicketCard.useTicketView). */
  cardOf: (t: FmTicket) => CardView;
  attentionItems: readonly AttentionItem[];
  devices: Pick<VillaDevices, "cardOfRecord" | "deviceOf">;
}): DeviceWindow {
  const { cardOfRecord, deviceOf } = from.devices;
  const cards = from.cards.filter((c) => cardFocused(c.entityId, ids, deviceOf));
  // ⚠️ A TICKET WHOSE DEVICE IS RED IS ON ITS ISSUE CARD ALREADY (cockpitIssues.redAgain), Edit Ticket on it: no line of
  // its own. By its record, never by its device: another ticket of the device keeps its line
  const held = new Set(cards.flatMap((c) => c.lines.flatMap((l) => l.records.map((r) => r.id))));
  const tickets = deviceTickets(from.records, cardOfRecord, (device) => cardFocused(device, ids, deviceOf))
    .map((ticket) => ({ kind: "ticket" as const, key: ticket.id, ticket, card: from.cardOf(ticket), onCard: held.has(ticket.id) }));
  const own = tickets.filter((t) => !t.onCard);
  return {
    lines: [...(cards.length ? [{ kind: "issues" as const, key: "issues" as const, cards }] : []), ...tickets],
    late: lateTasksOn(from.attentionItems, ids, deviceOf),
    says: (kind, entityId, words) => cardsSayState(cards, kind, entityId, words)
      || own.some(({ card }) => cardFocused(card.entityId, [entityId], deviceOf) && ticketSaysState(card, words)),
    needsOpenTicket: !own.length && !cards.some((c) => c.lines.some((l) => offersTicket(l.actions))),
  };
}
