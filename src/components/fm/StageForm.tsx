// src/components/fm/StageForm.tsx
// Recording WHAT HAPPENED when a fault moves to its next stage: Open Ticket, a ticket's Close, Reopen.
//
// One form for every transition, not one per stage: picking a fault up and closing it out ask the same three
// questions (who, what happened, show me), and only the end differs: whether money was spent.
//
// ⚠️ IN PLACE, UNDER ITS CARD (owner, 2026-12-23: "Yes to all" on "'Open a ticket' opens under its card, like the other
// Cockpit forms"): this was a separate window over the Cockpit (FaultStageModal) while the Tickets tab's Open Ticket, a
// task's Log and the Spend forms opened in place. It is drawn in the one frame of every Cockpit form (FmForm), under
// the card whose button opened it (WorkButtons CardStage), so the form stays beside the alert it is about. The card
// above it names the records: the form does not say them again.
//
// Everything except the transition itself is optional. A form that BLOCKS progress until it is filled in gets
// satisfied with junk, or the fault is left where it is: both worse than a thin but honest record.

import { useState } from "react";

import { useFmData } from "@/fm/FmDataContext";
import { WORK_ACTIONS } from "@/fm/deviceWork";
import { useRecordRoom } from "@/config/VillaModel";
import { faultTitle, isTicketResolved, parseAmount } from "@/fm/fmEngine";
import type { FmTicket, FmTicketStatus } from "@/fm/fmTypes";
import { WHO_OPENED } from "@/fm/faultNotes";
import EvidenceRow from "./EvidenceRow";
import NotesField from "./NotesField";
import CostFields from "./CostFields";
import WorkerName from "./WorkerName";
import { useWorkFields } from "./useWorkFields";
import FmForm from "./FmForm";
import FormActions from "./FormActions";
import Button from "@/components/common/Button";
import { Check } from "lucide-react";
import { DONE_STEP } from "@/fm/fmCommands";

// A fault becomes a TICKET when someone takes it on (owner, 2026-10-14): the form speaks of the ticket.
const STAGE_COPY: Record<FmTicketStatus, { title: string; cta: string; note: string }> = {
  open: { title: "Reopen", cta: "Reopen", note: "Why it's being reopened (optional)" },
  in_progress: {
    title: "Open a ticket", cta: "Open Ticket",
    note: "What you found / what's being done (optional)",
  },
  // the Tickets tab's Done (owner, 2026-10-30): its button's own word, from the one wording (deviceWork.WORK_ACTIONS)
  resolved: {
    title: WORK_ACTIONS.ticketDone.label, cta: WORK_ACTIONS.ticketDone.label,
    note: "What was done (optional)",
  },
};

export default function StageForm({
  tickets, to, onClose,
}: {
  /** One device's faults (one ticket), moved together — usually one. */
  tickets: readonly FmTicket[];
  /** The status this transition moves them to. */
  to: FmTicketStatus;
  onClose: () => void;
}) {
  const { advanceTickets } = useFmData();
  const roomOf = useRecordRoom();
  const ticket = tickets[0];
  const { who, setWho, note, setNote, photoIds, setPhotoIds, amount, setAmount, work } = useWorkFields();
  const [category, setCategory] = useState<"minor" | "major">("minor");
  const [failed, setFailed] = useState<string | null>(null);

  // a closed ticket put back in progress says Reopen, and asks no opener: it keeps its own (fmEngine.openingStep)
  const again = to === "in_progress" && isTicketResolved(ticket);
  const copy = STAGE_COPY[again ? "open" : to];
  // ⚠️ A TICKET CLOSES WITHOUT A WORD FIRST (owner, 2026-12-06, option E2): Close still opens this form, its first button
  // closes the ticket at once as a Done (DONE_STEP, the cards' own Done: one resolve step, nothing asked); the fields
  // under it are for saying what was done
  const closesNow = to === "resolved";
  const [closingNow, setClosingNow] = useState(false);
  const closeNow = async () => {
    setFailed(null);
    setClosingNow(true);
    const { done, note: why } = await advanceTickets(tickets.map((t) => t.id), to, DONE_STEP);
    setClosingNow(false);
    if (done) onClose(); else setFailed(why);
  };
  // Cost belongs to the end of the job, not the middle of it — asking for it
  // while work is still in progress invites a guess.
  const asksCost = to === "resolved";
  const amountIdr = asksCost ? parseAmount(amount) : 0;

  const submit = async () => {
    setFailed(null);
    const result = await advanceTickets(
      tickets.map((t) => t.id), to,
      work(),
      amountIdr > 0
        ? {
            amountIdr, category,
            label: `Ticket: ${faultTitle(ticket)}`,
            note: note.trim() || undefined,
            entityId: ticket.entityId,
            deviceLabel: ticket.deviceLabel,
            // where the work was done: its device's room now (devicePlace.recordRoomNow), as the ticket shows it
            room: roomOf(ticket) || undefined,
          }
        : undefined,
    );
    // Closes when saved or queued; stays, with the reason, only when refused.
    const { done, note: why } = result;
    if (done) onClose(); else setFailed(why);
  };

  return (
    <FmForm title={copy.title} under onCancel={onClose}>
      {closesNow && (
        <>
          <Button className="fm-bar-main fm-close-now" icon={<Check size={16} aria-hidden />} busy={closingNow}
            disabled={closingNow} onClick={() => { void closeNow(); }}> {copy.cta} without details</Button>
          <p className="body-text fm-close-or">or say what was done, then {copy.cta}:</p>
        </>
      )}
      {/* the name typed, never offered (WorkerName) */}
      {!again && <div className="named-field">
        <span>{asksCost ? "Who did the work" : WHO_OPENED} (optional)</span>
        <WorkerName value={who} onChange={setWho} />
      </div>}
      <NotesField
        label={copy.note}
        value={note}
        onChange={setNote}
        rows={3}
        placeholder={asksCost
          ? "e.g. Replaced the capacitor and cleaned the filters"
          : "e.g. Contractor booked for Thursday morning"}
      />
      <div className="named-field">
        <span>Photo (optional)</span>
        {/* Kept on the FAULT as well as this step, so the before/after
            pair lives on one record instead of scattered across steps. */}
        <EvidenceRow photoIds={photoIds} onChange={setPhotoIds} />
      </div>
      {/* The same cost fields and cap line as the Today and Spend forms
          (CostFields) — this was once the one place without the warning. */}
      {asksCost && (
        <CostFields amount={amount} onAmount={setAmount} category={category} onCategory={setCategory} optional />
      )}
      {/* Cancel and the answer, one press at a time, a refusal its line above them: every Cockpit form's end */}
      <FormActions error={failed} onCancel={onClose} saveLabel={copy.cta} onSave={submit} />
    </FmForm>
  );
}
