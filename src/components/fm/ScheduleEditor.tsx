// src/components/fm/ScheduleEditor.tsx
// Add and edit maintenance tasks: the task form (useScheduleForm), opened by "Add a task" here or by a task's Edit on its
// one card, the Schedule tab's board (TodayTab), in that card's place. The schedule starts empty: every
// task is entered by the operator. Presets exist because "every 3 months" is
// how an obligation is actually written, and making someone convert that to
// 90 by hand is a step where mistakes get made.
//
// A task can bind to a room, said on its card.

import InfoTip from "@/components/common/InfoTip";
import { useState } from "react";
import Dropdown from "@/components/common/Dropdown";
import SegmentedGroup from "@/components/common/SegmentedGroup";
import { Plus, Trash2 } from "lucide-react";
import { useConfig } from "@/config/ConfigContext";
import { useFmData } from "@/fm/FmDataContext";
import type { FmSchedule } from "@/fm/fmTypes";
import { EMPTY_SCHEDULE_DRAFT as EMPTY, TASK_REMOVED_KEEPS, scheduleToDraft as toDraft, draftDays, scheduleWrite, SCHEDULE_PRESETS, type ScheduleDraft as Draft } from "@/fm/scheduleDraft";
import FormActions from "./FormActions";
import FmForm from "./FmForm";
import { useListEditor } from "./ListEditor";
import ProblemLine from "@/components/common/ProblemLine";
import Button from "@/components/common/Button";
import AskFirstButton from "@/components/common/AskFirstButton";

/** A task's Log as the editor knows it, beside the task's own form (its id). */
export const logOf = (taskId: string) => `log:${taskId}`;

/** The task form, ONE for a new task and a task's Edit: what it has open (ListEditor: erased on another tablet, its form
 *  closes and Add a task is back), and the form itself, drawn where it was asked (a new task's under Add a task, an
 *  edit's in its card's place on the board). */
export function useScheduleForm() {
  const { data, addSchedule, updateSchedule } = useFmData();
  const { config } = useConfig();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  /** Why the last save was refused — the draft is kept (2.496.252). */
  const [formError, setFormError] = useState<string | null>(null);
  // the one form open in the Schedule tab (ListEditor): a task's, erased on another tablet, closes and Add a task is back;
  // a running task's Log, paused or erased there, closes too
  const editor = useListEditor(data.schedules.flatMap((s) => (s.enabled ? [s.id, logOf(s.id)] : [s.id])),
    () => { setFormError(null); setDraft(EMPTY); });
  const editingId = data.schedules.some((s) => s.id === editor.editing) ? editor.editing : null;

  const rooms = [...new Set(
    config.teleportPoints.map((p) => p.name).filter(Boolean),
  )].sort();

  // The form's rules are scheduleDraft's (2.496.259): an edit never resumes
  // a paused task, "1.5" is not 15, and a mistyped interval is not "every day".
  const days = draftDays(draft.everyDays);
  const write = scheduleWrite(draft, editingId);
  const valid = write.ok;

  const startAdd = () => editor.add();
  const startEdit = (s: FmSchedule) => editor.edit(s.id, () => setDraft(toDraft(s)));

  const save = async () => {
    if (!write.ok) { setFormError(write.problem); return; }
    const { done, note: why } = write.kind === "edit" ? await updateSchedule(write.id, write.patch) : await addSchedule(write.fields);
    // Close only when saved or queued; a refused save keeps the draft (2.496.252).
    if (done) editor.close(); else setFormError(why);
  };

  const form = (
    <FmForm title={editingId ? "Edit Task" : "New Maintenance Task"} onDiscard={editor.close}>

      <label className="named-field">
        <span>Task</span>
        <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          placeholder="e.g. Generator service" />
      </label>

      <div className="named-field">
        <span>Frequency</span>
        <SegmentedGroup ariaLabel="Frequency" active={SCHEDULE_PRESETS.some((p) => p.days === days) ? String(days) : null}
          onChange={(everyDays) => setDraft({ ...draft, everyDays })}
          options={SCHEDULE_PRESETS.map((p) => ({ key: String(p.days), label: p.label }))} />
      </div>

      <label className="named-field" style={{ maxWidth: 200 }}>
        <span>Interval (Days)</span>
        <input value={draft.everyDays} inputMode="numeric"
          onChange={(e) => setDraft({ ...draft, everyDays: e.target.value })} />
      </label>

      <label className="named-field" style={{ maxWidth: 260 }}>
        <span>Room (Optional)</span>
        <Dropdown value={draft.room} ariaLabel="Room" onChange={(room) => setDraft({ ...draft, room })}
          options={[{ value: "", label: "Entire Villa" }, ...rooms.map((r) => ({ value: r, label: r }))]} />
      </label>

      <label className="named-field" style={{ maxWidth: 260 }}>
        <span>Contract Reference (Optional)</span>
        <input value={draft.clause} onChange={(e) => setDraft({ ...draft, clause: e.target.value })}
          placeholder="e.g. 3.7(i)" />
      </label>

      {!write.ok && draft.everyDays.trim() !== "" && days === null && (
        <ProblemLine>{write.problem}</ProblemLine>
      )}
      <FormActions error={formError} onCancel={editor.close} onSave={save} disabled={!valid}
        saveLabel={editingId ? "Save Changes" : "Add Task"} />
    </FmForm>
  );

  /** `task`: the task whose own form is open (never its Log). */
  return { editor, task: editingId, startAdd, startEdit, form };
}

/** The task form's state and its drawing (useScheduleForm), held by the Schedule tab for its board and this section. */
export type ScheduleForm = ReturnType<typeof useScheduleForm>;

/** The folded "Maintenance schedule" section's content: Add a task and a new task's form, and Delete all. ⚠️ NO SECOND
 *  LIST OF THE TASKS (owner, 2026-12-14: one card per task, on the board, with Log, Pause and Edit together): every task
 *  was drawn here again, with its Pause and Edit, under the board's card of it. */
export default function ScheduleEditor({ form: { editor, task, startAdd, form } }: { form: ScheduleForm }) {
  const { data, removeAllSchedules } = useFmData();
  return (
    <div className="fm-stack">
      {/* the description and "Add a task" on one line (owner, 2026-10-14) */}
      <div className="fm-desc-row">
        {!editor.adding && task === null && (
          <Button icon={<Plus size={16} />} onClick={startAdd}> Add Task</Button>
        )}
        <InfoTip label="Task Information">
          Each task recurs at its defined interval. It is due one interval after its last completion, and overdue once
          its due day has ended. Each task has one card in the list above, with the actions Log, Pause and Edit.
        </InfoTip>
      </div>

      {/* a new task's form here; an edit's in its task's card's place, on the board (FmForm) */}
      {editor.adding && form}

      {/* ⚠️ UNDER THE TASKS IT DELETES (owner, 2026-12-06): it sat on the Today tab, above the daily task cards; the
          board's cards are above this section. Bulk delete is destructive across every task at once: it asks first
          (AskFirstButton). data.schedules.length, the
          paused tasks too: removeAllSchedules clears every schedule, so the confirm count is what gets deleted. From two
          tasks: one task has its own delete on its card (no "Delete all 1 tasks?"). */}
      {data.schedules.length > 1 && (
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <AskFirstButton icon={<Trash2 size={16} />} ask={{ question: `Delete All ${data.schedules.length} Tasks?`,
            message: TASK_REMOVED_KEEPS, confirmLabel: "Delete All", danger: true }}
            onConfirm={removeAllSchedules}> Delete All</AskFirstButton>
        </div>
      )}
    </div>
  );
}
