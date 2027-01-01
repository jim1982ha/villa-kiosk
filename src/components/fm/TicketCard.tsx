// src/components/fm/TicketCard.tsx
// A TICKET'S CARD, drawn: the Tickets tab's, and a device window's under its folded line (panels/DeviceWindowPieces).
// Taken out of TicketsTab (owner, 2026-12-31: a device with a ticket in progress shows its card in its window, as an
// issue does), so both draw the same card.

import { useCallback, type ReactNode } from "react";
import { useConfig } from "@/config/ConfigContext";
import { recordDevicePill } from "@/config/attention";
import { beganSaid, toldStory, cardFace, type CardView } from "@/config/cockpitCard";
import { cardOfTicket } from "@/config/cockpitIssues";
import { useVillaModel } from "@/config/VillaModel";
import { recordCardRoom } from "@/config/deviceGroups";
import { roomLabel } from "@/config/devicePlace";
import { useFmData } from "@/fm/FmDataContext";
import { useHA } from "@/ha/HAStateStore";
import { faultBegan } from "@/fm/fmEngine";
import { faultHistory, openedBy, storyLines, ticketNote } from "@/fm/faultNotes";
import type { FmTicket } from "@/fm/fmTypes";
import { useFmTerms } from "@/fm/useFmTerms";
import { useAnnouncements } from "@/messages/AnnouncementsContext";
import { issueAsTold } from "@/messages/messagesModel";
import { AnnouncementContent } from "@/components/messages/AnnouncementContent";
import { formatMoney } from "@/utils/money";
import RecordCard, { CardName, DeviceChip } from "./RecordCard";
import { RecordNotes } from "./RecordMeta";
import { SourceIcons } from "./sourceIcons";

/** Each ticket's one card (cockpitIssues `tickets`: its head, as the notice of its alert draws it), joined to VESTA's
 *  message of its alert as that notice joins it (messagesModel.issueAsTold): the message is drawn inside the card
 *  (messagesModel.messagePlaces lists it nowhere else). */
export function useTicketView(): (t: FmTicket) => CardView {
  const { kept, issues } = useAnnouncements();
  return useCallback((t) => issueAsTold(cardOfTicket(issues, t), kept), [issues, kept]);
}

/** One ticket's card. `stated`: the record says its state (its first line, its next check) and who moved it; false for a
 *  ticket's records after its first, whose card says them once. */
export default function TicketCard({ ticket: t, actions, framed = true, stated = true, focused = false, erasable = false, onOpenEntity, onRename }: {
  ticket: FmTicket;
  /** Its buttons (WorkButtons). */
  actions?: ReactNode;
  framed?: boolean;
  stated?: boolean;
  /** Marked: the card a link asked for. */
  focused?: boolean;
  /** A hold on it erases it (superadmin): in the Tickets tab. */
  erasable?: boolean;
  /** Its device's link. */
  onOpenEntity: (id: string) => void;
  /** Its time's pill held, its words given: who opened it is changed (the Tickets tab, whose form does it). */
  onRename?: (pill: string | undefined) => void;
}) {
  const { data, removeTicket } = useFmData();
  const terms = useFmTerms();
  const { recordCard } = useVillaModel().devices;
  const { config, resolvedRooms } = useConfig();
  const { entities } = useHA();
  const cardOf = useTicketView();
  const work = data.completions.find((c) => c.ticketId === t.id && c.costId);
  const cost = work ? data.costs.find((c) => c.id === work.costId) : undefined;
  const pill = recordDevicePill(t, { devices: { recordCard }, entityMap: config.entityMap, entities });
  // ⚠️ ITS HEAD IS THE TICKET'S ONE CARD'S (cockpitCard.ticketCard through cardFace, as its alert's notice draws it;
  // owner, 2026-11-05, the "Status on top" card): its device's name, its alert's name the strip's chip, its time, its icon; its
  // first line its device's live state in its colour (a leak sounding again: red) then its stage, or, its device right
  // again or the ticket being confirmed, when it closes ("Closes 14:49") with its (i); its next check (owner,
  // 2026-12-14: its Inbox card is gone); who moved it, never the stage or the time twice
  const view = cardOf(t), face = cardFace(view), who = face.parts[0]?.who ?? null;
  // its next check: the card's, or, right again ("Closes 14:49" its first line), its part's kept beside it
  const check = face.check ?? face.parts[0]?.check;
  // ⚠️ ITS ALERT'S MESSAGE INSIDE IT (owner, 2026-12-14: a ticket lives here alone): VESTA's card of its alert, its
  // photos, "To:" and Status, as the Inbox's card drew it in place of the record's own story (IssueCard LineWords)
  const told = view.lines[0] && toldStory(view.lines[0]);
  return (
    <RecordCard framed={framed} actions={actions} title={<CardName card={view} />}
      status={stated ? face.status : undefined}
      {...(focused ? { tone: "cockpit-focus" } : {})}
      number={face.number}
      who={stated ? who : null}
      origin={view.lines.flatMap(beganSaid)}
      {...(stated && face.statusTip ? { statusTip: face.statusTip } : {})}
      {...(stated && check ? { check } : {})}
      // where it comes from, the icon its Inbox card leads with (owner, 2026-11-01, the audit)
      lead={face.icons ? <SourceIcons {...face.icons} /> : undefined}
      // ⚠️ WHAT IT SAYS NOW, ITS HISTORY FOLDED (owner, 2026-12-08: "where are the last 2 lines coming from, knowing
      // that I can only see this when I edit the ticket?"): its words are its details, as its form holds them; its
      // steps' notes and its last rename are its Status, folded, as every Cockpit card's (faultNotes.faultHistory)
      when={face.when} onHoldWhen={onRename && openedBy(t) ? () => onRename(face.when) : undefined} notes={[ticketNote(t)]} photoIds={t.photoIds}
      {...(told ? { body: <><RecordNotes notes={[ticketNote(t)]} /><div className="messages-card-body"><AnnouncementContent announcement={told} /></div></> }
        : { story: storyLines(faultHistory(t), faultBegan(t)) })}
      pages={t.documentIds?.map((id, i, all) => (all.length > 1 ? { id, label: `Investigation report ${i + 1}`, short: `Report ${i + 1}` }
        : { id, label: "Investigation report", short: "Report" }))}
      amount={cost ? formatMoney(cost.amountIdr, terms.currency) : undefined}
      erase={erasable ? { title: "Erase this ticket", detail: t.title, run: (token) => removeTicket(t.id, token) } : undefined}
      // its device's room now, the stored one only with no device (owner, 2026-10-30: deviceGroups.recordCardRoom)
      room={roomLabel(recordCardRoom(recordCard(t), t.room, resolvedRooms))}
      // ⚠️ WHAT IT IS ABOUT, THEN ITS DEVICE'S LINK IN PARENTHESES (owner, 2026-12-31: "keep the link to the device in the
      // description, in line with the indicated description (between parentheses)"): its strip names the device, as an
      // issue's card; the device's name and what a tap opens as its Inbox card has them (attention.recordDevicePill)
      device={view.about
        ? <span className="fm-record-about">{view.about}{" "}
            <span className="fm-record-of">(<DeviceChip entityId={pill.opens} onOpenEntity={onOpenEntity} label={pill.label} />)</span></span>
        : <DeviceChip entityId={pill.opens} onOpenEntity={onOpenEntity} label={pill.label} />}
      // a guest reports a symptom from inside the villa, not a diagnosis
      pills={t.reportedBy === "guest" ? <span className="fm-clause guest">guest report</span> : undefined} />
  );
}
