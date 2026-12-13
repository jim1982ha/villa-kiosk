// src/components/fm/CardStatus.tsx
// A card's Status, folded, and where its room is said: the part of every card's anatomy (rules/RULES.md, "Every card
// has the same anatomy") that each kind of card used to put together on its own.
//
// ⚠️ ONE PLACE FOR THE ROOM AND THE STATUS (architecture review, owner 2026-12-14: "do the recommended ones"): "the room
// goes first in the Status, else in the (?)" was decided by the record card and again by the Inbox's issue card, and
// the Status' first line ("room · To: …") was built by an alert's content. Here: `roomSaid` decides where the room goes,
// RecordCard applies it once for every kind of card (a ticket, a task, a spend line, work done, an issue, an alert,
// VESTA's messages), and every Status fold drawn on the card reads the card's room from it (CardStatusRoom) and draws its
// first line itself (statusHead). A card kind only says what goes in it: its room, its Status's lines, its "To:".

import { createContext, useContext, useState, type ReactNode } from "react";
import { FoldToggle } from "@/components/common/FoldedList";

/** ⚠️ WHERE A CARD'S ROOM IS SAID (owner, 2026-12-07: "remove the line with the room name (for all cards)"; 2026-12-08:
 *  the Status folded, the room its first line): never a line of its own; the first line of its Status on a card that has
 *  a Status, else in its (?) pill (RecordCard CardTip). Pure: a check reads it. */
export function roomSaid(room: string | undefined, hasStatus: boolean): { inStatus?: string; inTip?: string } {
  return hasStatus ? { inStatus: room } : { inTip: room };
}

/** The room the Status folds of a card say first (roomSaid's `inStatus`), handed down by RecordCard. */
const StatusRoom = createContext<string | undefined>(undefined);

/** RecordCard's: its room, said by every Status fold drawn inside it, its own and its parts' words' alike. */
export function CardStatusRoom({ room, children }: { room: string | undefined; children: ReactNode }) {
  return <StatusRoom.Provider value={room}>{children}</StatusRoom.Provider>;
}

/** A Status fold's first line: the card's room, then whom it was for ("To: …"), " · " between. Pure. */
export function statusHead(room: string | undefined, to: string | undefined): string {
  return [room, to ? `To: ${to}` : ""].filter(Boolean).join(" · ");
}

/** ⚠️ A CARD'S STATUS, FOLDED (owner, 2026-12-07: "keep it line by line, but collapse by default the status … move the
 *  line with the To: inside the Status (collapsed) section, on the same line as the room name"): every Cockpit card's
 *  Status is the app's one "this opens more" (FoldToggle), folded when the card is drawn; opened, its first line where
 *  the card is (its card's room: CardStatusRoom) and whom it was for (`to`: "Side Back · To: Owner & FM"), then its
 *  story line by line. A record's history (RecordCard `story`), an alert's (messages/AnnouncementContent) and a fault's
 *  Telegram story (cockpit/IssueCard) alike. Nothing when it has nothing. A press on it is its own, never the card's tap
 *  or hold. */
export function StatusFold({ lines, to, status }: {
  lines: readonly ReactNode[];
  /** Whom it was for (an announcement's "To:"), after the room on its first line. */
  to?: string;
  /** Where it stands now, after its story (an announcement's bottom line). */
  status?: string;
}) {
  const [open, setOpen] = useState(false);
  const head = statusHead(useContext(StatusRoom), to);
  if (!head && lines.length === 0 && !status) return null;
  return (
    <div className="card-status-fold" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <FoldToggle open={open} onToggle={() => setOpen((o) => !o)} className="card-status-toggle">Status</FoldToggle>
      {/* folded, its lines are hidden, never gone: the page holds the card's words whole */}
      <div className="announcement-full-status" hidden={!open}>
        {head && <span className="card-status-head">{head}</span>}
        {lines.map((line, i) => <span key={i} className="announcement-story-line">{line}</span>)}
        {status && <span>{status}</span>}
      </div>
    </div>
  );
}
