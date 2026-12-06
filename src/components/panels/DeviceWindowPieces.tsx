// src/components/panels/DeviceWindowPieces.tsx
// WHAT EVERY DEVICE WINDOW SHOWS BESIDES ITS OWN CONTENT — its open issues' cards (the camera: a warning sign), Edit, Open Ticket, "Also on this
// device" (DeviceReadings) — defined once, from the open panel's actions (PanelActionsContext), and drawn by both
// frames: the card window (BasePanel) and the camera's full screen (CameraPanel). Each frame chooses WHERE a piece
// sits and its look (`className`); whether it shows, what it says and what a tap does are decided here.
//
// ⚠️ THE CAMERA WINDOW PICKED THESE BY HAND (architecture review P, 2026-10-27): it read four of the actions and drew
// none of these, so an offline camera listed in the Cockpit had no warning sign, no Edit and no wrench in its window,
// and its readings were nowhere — each piece added to BasePanel had to be copied into it, and the last few were not.

import { useMemo, useState } from "react";
import { Pencil, TriangleAlert } from "lucide-react";
import { WorkButton, useCardWork } from "@/components/fm/WorkButtons";
import { offersTicket } from "@/fm/deviceWork";
import Button from "@/components/common/Button";
import { usePanelActions } from "./PanelActionsContext";
import { useDeviceIssue } from "@/components/cockpit/useVillaAttention";
import { cardFocused, type AttentionSeverity } from "@/config/attention";
import { foldWords, type CardView } from "@/config/cockpitCard";
import { FoldToggle } from "@/components/common/FoldedList";
import { useVillaModelOrNull } from "@/config/VillaModel";
import { useAnnouncements } from "@/messages/AnnouncementsContext";
import { listedIssues } from "@/messages/messagesModel";
import { CockpitAttentionRow } from "@/components/cockpit/IssueCard";

/** The device's warning while the Cockpit's Overview lists an issue for it or its linked entity (useDeviceIssue: a
 *  fault, an offline device, an alarm, late maintenance): what a tap opens and the issue's colour; null otherwise. */
export function useDeviceWarning(): { open: () => void; severity: AttentionSeverity } | null {
  const { faults } = usePanelActions();
  // the Overview's own list, live: the warning appears with the device's first issue and goes with its last
  const issue = useDeviceIssue(faults?.ids ?? []);
  return faults && issue ? { open: faults.open, severity: issue } : null;
}

/** The camera's warning over its picture (the card window draws its issue's card instead: DeviceIssues, owner
 *  2026-12-06): the Cockpit's own sign in the colour of the
 *  most serious issue its Overview lists for the device (attention severity: .cockpit-attention-danger red, -warn
 *  amber, -lost grey, as the Overview's cards). Pure: a check draws it. */
export function FaultsButton({ onOpen, severity, on }: {
  onOpen: () => void; severity: AttentionSeverity;
  /** Over the camera's picture; a window's header button unless said. */
  on?: "photo";
}) {
  return (
    <Button on={on} icon={<TriangleAlert size={18} aria-hidden="true" />}
      label="Open this device's issues in the Cockpit"
      className={`panel-faults-btn cockpit-attention-${severity}`} onClick={onOpen} />
  );
}

/** ⚠️ A DEVICE'S WINDOW SAYS WHAT IS WRONG, WITH ITS BUTTONS (owner, 2026-12-06): it showed only the warning sign, a tap
 *  away from the Cockpit's card. The Inbox's own card of the device and of its linked entity's (CockpitAttentionRow,
 *  the same open issues as the Inbox, as told: messagesModel.listedIssues), at the top of the window, with its Done · Not
 *  a problem · Open Ticket · Need help or a late task's Log, carried out by the window's one useCardWork. Its name opens
 *  the Cockpit on it. Nothing for a profile that does not manage Facility work (`faults`), nor while none is open. */
export function DeviceIssues() {
  const { faults } = usePanelActions();
  const cards = useDeviceIssueCards();
  // folded again for another device (its window opened from this one)
  return faults && cards.length > 0 ? <DeviceIssueCards key={faults.ids.join("|")} cards={cards} faults={faults} /> : null;
}

/** The Inbox's open issue cards of the open window's device and its linked entity; none for a profile that does not
 *  manage Facility work. DeviceIssues draws them; the footer's Open Ticket gives way to them (OpenTicketButton). */
function useDeviceIssueCards(): CardView[] {
  const { faults } = usePanelActions();
  const { issues, kept } = useAnnouncements();
  const deviceOf = useVillaModelOrNull()?.devices.deviceOf;
  const key = faults?.ids.join("|") ?? "";
  return useMemo(() => (key && deviceOf
    ? listedIssues(issues, kept).open.filter((c) => cardFocused(c.entityId, key.split("|"), deviceOf)) : []),
  [issues, kept, deviceOf, key]);
}

function DeviceIssueCards({ cards, faults }: { cards: CardView[]; faults: NonNullable<ReturnType<typeof usePanelActions>["faults"]> }) {
  // ONE carrier per window, as one per Inbox: a second card's question puts the first one's buttons back
  const work = useCardWork();
  // ⚠️ ONE LINE UNTIL ASKED (owner, 2026-12-06: "collapse the ticket/fault card (to only show 1 liner) in the device
  // modal"): the app's one "this opens more" (FoldToggle), the amber sign of what needs attention and what the cards
  // say (cockpitCard.foldWords); open, the cards as the Inbox draws them, with their buttons. Folded at every opening.
  const [open, setOpen] = useState(false);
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

/** Edit: this device's own settings (settings/DeviceSettingsWindow), for a profile that may edit devices. The card window words it; the
 *  camera's chrome, all icons over its picture, draws the pencil (`on="photo"`). */
export function EditButton({ on }: { on?: "photo" }) {
  const { may, onEdit } = usePanelActions();
  if (!may.edit) return null;
  return on
    ? <Button on={on} icon={<Pencil size={16} aria-hidden="true" />} label="Edit this device" tip="Edit this device" onClick={onEdit} />
    : <Button onClick={onEdit}>Edit</Button>;
}

/** ⚠️ THE COCKPIT'S OPEN TICKET (owner, 2026-11-06: an icon-only wrench sat beside Edit, a second look for the act the
 *  Cockpit's cards call Open Ticket): the one WorkButton, the Cockpit's icon, words and look, opening "Open a ticket"
 *  pointed at this device, in every device window (the card window's footer, the camera's header).
 *  ⚠️ NOT BESIDE THE ISSUE CARD (UX review, 2026-12-06: the Gate's card said Edit Ticket and the footer Open Ticket for
 *  the one ticket in progress): `besideIssues` (the card window, which draws DeviceIssues) leaves the ticket to the
 *  card while one offers Open Ticket or Edit Ticket (deviceWork.offersTicket); a late task's card, Log alone, keeps it. */
export function OpenTicketButton({ besideIssues }: { besideIssues?: boolean }) {
  const { may, onReportFault } = usePanelActions();
  const cards = useDeviceIssueCards();
  if (!may.reportFault) return null;
  if (besideIssues && cards.some((c) => c.lines.some((l) => offersTicket(l.actions)))) return null;
  return <WorkButton kind="raiseTicket" onClick={onReportFault} />;
}
