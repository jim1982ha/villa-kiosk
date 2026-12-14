// src/components/panels/DeviceWindowPieces.tsx
// WHAT EVERY DEVICE WINDOW SHOWS BESIDES ITS OWN CONTENT — its open issues' one folded line, Edit, Open Ticket, "Also
// on this device" (DeviceReadings) — defined once, from the open panel's actions (PanelActionsContext), and drawn by
// the one device window frame (BasePanel) in its two looks: the card, and over a full-screen video (the camera).
// The look chooses WHERE a piece sits; whether it shows, what it says and what a tap does are decided here.
// ⚠️ ONE FRAME, NO WARNING SIGN LEFT (architecture review round 1, 2026-12-06): the camera drew its own frame and kept
// the old warning sign (useDeviceWarning, FaultsButton) after every card window had the issue line; both are gone.
//
// ⚠️ THE CAMERA WINDOW PICKED THESE BY HAND (architecture review P, 2026-10-27): it read four of the actions and drew
// none of these, so an offline camera listed in the Cockpit had no warning sign, no Edit and no wrench in its window,
// and its readings were nowhere — each piece added to BasePanel had to be copied into it, and the last few were not.

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Pencil, TriangleAlert } from "lucide-react";
import { WorkButton, useCardWork } from "@/components/fm/WorkButtons";
import { offersTicket } from "@/fm/deviceWork";
import Button from "@/components/common/Button";
import { usePanelActions } from "./PanelActionsContext";
import { cardFocused, lateTaskLink, lateTasksOn, type LateTask } from "@/config/attention";
import { useVillaAttention } from "@/components/cockpit/useVillaAttention";
import { cardsSayState, foldWords, type CardView } from "@/config/cockpitCard";
import { FoldToggle } from "@/components/common/FoldedList";
import { useVillaModel } from "@/config/VillaModel";
import { useAnnouncements } from "@/messages/AnnouncementsContext";
import { CockpitAttentionRow } from "@/components/cockpit/IssueCard";

/** ⚠️ A DEVICE'S WINDOW SAYS WHAT IS WRONG, WITH ITS BUTTONS (owner, 2026-12-06): it showed only the warning sign, a tap
 *  away from the Cockpit's card. The Inbox's own card of the device and of its linked entity's (CockpitAttentionRow,
 *  the same open issues and visits waiting as the Inbox, as told: AnnouncementsContext waitingCards), at the top of the window, with its Done · Not
 *  a problem · Open Ticket · Need help, carried out by the window's one useCardWork. Its name opens
 *  the Cockpit on it. Nothing for a profile that does not manage Facility work (`faults`), nor while none is open. */
export function DeviceIssues({ onOpen }: {
  /** Told when the cards open or fold (over a video, open cards hold the window's controls up). */
  onOpen?: (open: boolean) => void;
} = {}) {
  const { faults } = usePanelActions();
  const cards = useDeviceIssueCards();
  const late = useDeviceLateTasks();
  if (!faults) return null;
  // folded again for another device (its window opened from this one)
  return <>
    {cards.length > 0 && <DeviceIssueCards key={faults.ids.join("|")} cards={cards} faults={faults} onOpen={onOpen} />}
    {late.length > 0 && <LateTaskLinks tasks={late} onOpen={faults.openSchedule} />}
  </>;
}

/** The late tasks of the open window's device and its linked entity, as this profile's Open issues count them
 *  (attention.lateTasksOn): what its amber "!" says. */
function useDeviceLateTasks(): LateTask[] {
  const { faults } = usePanelActions();
  const { attentionItems } = useVillaAttention();
  const { deviceOf } = useVillaModel().devices;
  const key = faults?.ids.join("|") ?? "";
  return useMemo(() => (key ? lateTasksOn(attentionItems, key.split("|"), deviceOf) : []), [attentionItems, deviceOf, key]);
}

/** ⚠️ A LINK, NEVER A SECOND CARD (owner, 2026-12-14: one card per task, on the Schedule tab; "there can be links of
 *  course, when relevant"): a device with a late task keeps its amber "!", and its window says why in one line per task,
 *  "Maintenance late: Clean AC filters", its words the link to the Schedule tab (.fm-text-link, as Open issues' late
 *  tasks' line). No Log, no Status: those are the task's card's. */
function LateTaskLinks({ tasks, onOpen }: { tasks: readonly LateTask[]; onOpen: () => void }) {
  return (
    <div className="panel-issues">
      {tasks.map((t, i) => (
        <p key={`${t.title}-${i}`} className="body-text">
          <button type="button" className="fm-text-link" onClick={onOpen}>{lateTaskLink(t)}</button>
        </p>
      ))}
    </div>
  );
}

/** The Inbox's open issue cards of the open window's device and its linked entity; none for a profile that does not
 *  manage Facility work. DeviceIssues draws them; the footer's Open Ticket gives way to them (OpenTicketButton). */
function useDeviceIssueCards(): CardView[] {
  const { faults } = usePanelActions();
  const { waitingCards } = useAnnouncements();
  const { deviceOf } = useVillaModel().devices;
  const key = faults?.ids.join("|") ?? "";
  return useMemo(() => (key
    ? waitingCards.filter((c) => cardFocused(c.entityId, key.split("|"), deviceOf)) : []),
  [waitingCards, deviceOf, key]);
}

/** Does the window's issue line (DeviceIssues, from the same cards), folded as it is drawn, say `entityId`'s lost
 *  contact or alarm in `words` already (cockpitCard.cardsSayState)? Then the window draws no second pill of it; never for
 *  a profile that sees no issue line (no cards). */
export function useIssueLineSays(kind: "unavailable" | "alarm", entityId: string | undefined, words: string): boolean {
  const cards = useDeviceIssueCards();
  return !!entityId && cardsSayState(cards, kind, entityId, words);
}

function DeviceIssueCards({ cards, faults, onOpen }: {
  cards: CardView[]; faults: NonNullable<ReturnType<typeof usePanelActions>["faults"]>; onOpen?: (open: boolean) => void;
}) {
  // ONE carrier per window, as one per Inbox: a second card's question puts the first one's buttons back
  const work = useCardWork();
  // ⚠️ ONE LINE UNTIL ASKED (owner, 2026-12-06: "collapse the ticket/fault card (to only show 1 liner) in the device
  // modal"): the app's one "this opens more" (FoldToggle), the amber sign of what needs attention and what the cards
  // say (cockpitCard.foldWords); open, the cards as the Inbox draws them, with their buttons. Folded at every opening.
  const [open, setOpen] = useState(false);
  // told as it changes, and folded when the line goes (its last issue closed, another device)
  useEffect(() => { onOpen?.(open); }, [open, onOpen]);
  useEffect(() => () => onOpen?.(false), [onOpen]);
  return (
    <div className="panel-issues">
      <FoldToggle open={open} onToggle={() => setOpen((o) => !o)} className="panel-issue-fold">
        <TriangleAlert size={16} className="cockpit-attention-warn" aria-hidden="true" />
        <span className="panel-issue-fold-words">{foldWords(cards)}</span>
      </FoldToggle>
      {open && cards.map((c) => (
        <CockpitAttentionRow key={c.key} card={c} canManage work={work} onOpenEntity={faults.open}
          onEditTicket={faults.editTicket} onRaiseTicket={faults.raiseTicket} />
      ))}
    </div>
  );
}

/** Edit: this device's own settings (settings/DeviceSettingsWindow), for a profile that may edit devices. The card
 *  look words it; the look over a video, all icons over its picture, draws the pencil (`on="photo"`). */
export function EditButton({ on, style }: { on?: "photo"; style?: CSSProperties }) {
  const { may, onEdit } = usePanelActions();
  if (!may.edit) return null;
  return on
    ? <Button on={on} icon={<Pencil aria-hidden="true" />} label="Edit this device" tip="Edit this device" style={style} onClick={onEdit} />
    : <Button onClick={onEdit}>Edit</Button>;
}

/** ⚠️ THE COCKPIT'S OPEN TICKET (owner, 2026-11-06: an icon-only wrench sat beside Edit, a second look for the act the
 *  Cockpit's cards call Open Ticket): the one WorkButton, the Cockpit's icon, words and look, opening "Open a ticket"
 *  pointed at this device, in the card's footer (none over a video: owner, 2026-12-06, "Remove the Open Ticket button").
 *  ⚠️ NOT BESIDE THE ISSUE CARD (UX review, 2026-12-06: the Gate's card said Edit Ticket and the footer Open Ticket for
 *  the one ticket in progress): it leaves the ticket to the card (DeviceIssues, drawn by the same frame) while one offers
 *  Open Ticket or Edit Ticket (deviceWork.offersTicket). */
export function OpenTicketButton() {
  const { may, onReportFault } = usePanelActions();
  const cards = useDeviceIssueCards();
  if (!may.reportFault) return null;
  if (cards.some((c) => c.lines.some((l) => offersTicket(l.actions)))) return null;
  return <WorkButton kind="raiseTicket" onClick={onReportFault} />;
}
