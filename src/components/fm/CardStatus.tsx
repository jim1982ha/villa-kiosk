// src/components/fm/CardStatus.tsx
// A card's Status, folded: the part of every card's anatomy (rules/RULES.md, "Every card has the same anatomy") that
// each kind of card used to put together on its own. Its room is never in it: every card says its room in its (?) pill
// (RecordCard CardTip; owner, 2026-12-18: "when `status` is expanded: remove the redundant line `Other: ...`").

import { useState, type ReactNode } from "react";
import { FoldToggle } from "@/components/common/FoldedList";

/** ⚠️ A CARD'S STATUS, FOLDED (owner, 2026-12-07: "keep it line by line, but collapse by default the status"): every
 *  Cockpit card's Status is the app's one "this opens more" (FoldToggle), folded when the card is drawn; opened, its
 *  story line by line, then where it stands; no line of its room and "To:" first (owner, 2026-12-18: "remove the
 *  redundant line `Other: ...`": the story says whom each alert went to). A record's history
 *  (RecordCard `story`), an alert's (messages/AnnouncementContent) and a fault's Telegram story (cockpit/IssueCard)
 *  alike. Nothing when it has nothing. A press on it is its own, never the card's tap or hold. */
export function StatusFold({ lines, status }: {
  lines: readonly ReactNode[];
  /** Where it stands now, after its story (an announcement's bottom line). */
  status?: string;
}) {
  const [open, setOpen] = useState(false);
  if (lines.length === 0 && !status) return null;
  return (
    <div className="card-status-fold" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <FoldToggle open={open} onToggle={() => setOpen((o) => !o)} className="card-status-toggle">Status</FoldToggle>
      {/* folded, its lines are hidden, never gone: the page holds the card's words whole */}
      <div className="announcement-full-status" hidden={!open}>
        {lines.map((line, i) => <span key={i} className="announcement-story-line">{line}</span>)}
        {status && <span>{status}</span>}
      </div>
    </div>
  );
}
