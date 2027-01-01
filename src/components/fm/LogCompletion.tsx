// src/components/fm/LogCompletion.tsx
// A maintenance task's completion form, the ONE Log: under its task's one card, on the Schedule tab's board (WorkButtons
// WorkButton "logTask"; owner, 2026-12-14: a late task is no longer a card of the Inbox or of its device's window).
//
// ⚠️ ONE FORM FOR EVERY LOG (owner, 2026-12-06): an overdue task's Inbox card offered a device's Done, which raised a
// fault and closed it while the task stayed overdue. Its Log is this form, never a copy of it.

import { useState } from "react";
import { useFmData } from "@/fm/FmDataContext";
import { parseAmount } from "@/fm/fmEngine";
import EvidenceRow from "./EvidenceRow";
import NotesField from "./NotesField";
import CostFields from "./CostFields";
import FormActions from "./FormActions";
import WorkerName from "./WorkerName";
import { useWorkFields } from "./useWorkFields";
import FmForm from "./FmForm";

/** The task `scheduleId`'s Log, saved as its completion; `onClose` once it is saved or queued, or on Cancel. A refused
 *  save keeps the form, with why (2.496.252). */
export default function LogCompletion({ scheduleId, onClose }: { scheduleId: string; onClose: () => void }) {
  const { logCompletion } = useFmData();
  return (
    <CompletionForm scheduleId={scheduleId} onCancel={onClose}
      onSave={async (payload, cost) => {
        // Close only when saved or queued; a refused save keeps the form (2.496.252).
        const { done, note: why } = await logCompletion(payload, cost);
        if (done) onClose();
        return done ? null : why;
      }} />
  );
}

/** The completion form. Cost is optional and defaults to Minor — but the moment
 *  it would take the month past the owner's monthly cap (see
 *  fmEngine's budgetStatus().cap), the operator is told BEFORE
 *  saving, because that is when the minor-vs-major decision is still theirs
 *  to make. No-op with no cap configured — projectedSpend is never over then. */
function CompletionForm({
  scheduleId, onCancel, onSave,
}: {
  scheduleId: string;
  onCancel: () => void;
  onSave: (
    c: { scheduleId: string; at: string; by: string; who?: string; note?: string; photoIds: string[] },
    cost?: { amountIdr: number; label: string; category: "minor" | "major" },
  ) => Promise<string | null>;   // null = saved/queued; else why it was refused
}) {
  const { data } = useFmData();
  const schedule = data.schedules.find((s) => s.id === scheduleId);
  const { who, setWho, note, setNote, photoIds, setPhotoIds, amount, setAmount, work } = useWorkFields();
  /** Why the save was refused — the form keeps what was typed (2.496.252). */
  const [saveError, setSaveError] = useState<string | null>(null);

  const amountIdr = parseAmount(amount);

  return (
    <FmForm title={`Record Completion: ${schedule?.title ?? ""}`} onCancel={onCancel}>

      {/* the name typed, never offered (WorkerName); `by` is the signed-in profile, stamped by the store */}
      <div className="named-field">
        <span>Performed By</span>
        <WorkerName value={who} onChange={setWho} />
      </div>

      <NotesField
        label="Note (Optional)"
        value={note}
        onChange={setNote}
        placeholder="Work performed, findings, points to follow up"
      />

      {/* A completion's cost is always the capped kind (CostFields). */}
      <CostFields amount={amount} onAmount={setAmount} optional />

      <div className="named-field">
        <span>Photo Evidence</span>
        <EvidenceRow photoIds={photoIds} onChange={setPhotoIds} />
      </div>

      <FormActions
        error={saveError} onCancel={onCancel}
        saveLabel="Save Completion"
        onSave={async () => {
            setSaveError(null);
            const refused = await onSave(
              { scheduleId, at: new Date().toISOString(), by: "", ...work() },
              amountIdr > 0
                ? { amountIdr, label: schedule?.title ?? "Maintenance", category: "minor" }
                : undefined,
            );
            if (refused) setSaveError(refused);
          }}
      />
    </FmForm>
  );
}
