// src/components/fm/TodayTab.tsx
// The Schedule tab: the maintenance board, worst first, each task's ONE card with its Log, Pause and Edit, then the
// folded "Maintenance schedule" section (Add a task, Delete all).
//
// ⚠️ ONE TASK, ONE CARD (owner, 2026-12-14: "so we never see double reports or faults or cards, for a single case"):
// a late task was a card of the Inbox with its own Log, a card of this board with its Log, and a third card in the
// folded section with its Pause and Edit. Its card is this board's alone; the Inbox says "2 maintenance tasks late",
// a link to this tab (config/attention).
//
// This is the screen the facility manager opens on: it answers "what do I have
// to do" before it answers anything else, which is why it leads rather than the
// 3D map. Overdue work is exactly the kind of gap a management contract's
// maintenance-standard clause exists to prevent, whatever that clause is.

import InfoTip from "@/components/common/InfoTip";
import { Fragment, useState, type ReactNode } from "react";
import { CalendarClock } from "lucide-react";
import { useFmData } from "@/fm/FmDataContext";
import { useCardRoom } from "@/config/VillaModel";
import { openDevices } from "@/config/attention";
import { useVillaAttention } from "@/components/cockpit/useVillaAttention";
import { budgetStatus, scheduleCards, fmAttention } from "@/fm/fmEngine";
import { COST_CATEGORY_NAMES } from "@/fm/fmTypes";
import { useFmTerms } from "@/fm/useFmTerms";
import RecentWorkList from "./RecentWorkList";
import RecordCard from "./RecordCard";
import TaskCard from "./TaskCard";
import { formatMoney } from "@/utils/money";
import LogCompletion from "./LogCompletion";
import { WorkButton } from "./WorkButtons";
import ScheduleEditor, { logOf, useScheduleForm, type ScheduleForm } from "./ScheduleEditor";
import { ListSection } from "@/components/common/FoldedList";

/** A figure at the top of the board; with `onGo` it opens the list it counts (owner, 2026-12-23), as a readiness check's
 *  words do. */
function Stat({ n, label, tone, onGo }: { n: ReactNode; label: string; tone?: "good" | "warn" | "bad"; onGo?: () => void }) {
  const inside = <><span className="n">{n}</span><span className="l">{label}</span></>;
  const cls = `fm-stat${tone ? ` ${tone}` : ""}`;
  return onGo ? <button type="button" className={`${cls} opens`} onClick={onGo}>{inside}</button> : <div className={cls}>{inside}</div>;
}

export default function TodayTab({ onOpenFaults, onOpenTab }: {
  /** Inbox › Open issues on these devices' faults. */
  onOpenFaults: (devices: string[]) => void;
  onOpenTab: (tab: "tickets" | "spend") => void;
}) {
  // the task form, one for Add a task and a card's Edit (useScheduleForm), and the folded section holding Add a task
  const form = useScheduleForm();
  const [scheduleOpen, setScheduleOpen] = useState(false);
  return (
    <>
      <TaskBoard form={form} onOpenFaults={onOpenFaults} onOpenTab={onOpenTab} />
      {/* folded at first, as Recent work (owner, 2026-11-05): Add a task behind its name */}
      <ListSection title="Maintenance Schedule" open={scheduleOpen} onToggle={() => {
        const fold = () => setScheduleOpen((v) => !v);
        // a new task's form is in it: asked before it is folded away
        if (form.editor.adding) form.editor.leave(fold); else fold();
      }}>
        <ScheduleEditor form={form} />
      </ListSection>
    </>
  );
}

function TaskBoard({ form, onOpenFaults, onOpenTab }: { form: ScheduleForm } & Parameters<typeof TodayTab>[0]) {
  const { data, removeSchedule, updateSchedule } = useFmData();
  const roomOf = useCardRoom();
  // a fault waits in Open issues until someone takes it on; then it is a ticket (owner, 2026-10-14)
  const { faults, tickets } = useVillaAttention().openWork;
  const terms = useFmTerms();
  // every task, the paused ones last (fmEngine.scheduleCards): a paused task's card is where it is resumed
  const board = scheduleCards(data);
  const { editor } = form;
  /** Its Log is open, under its card. */
  const logging = (s: (typeof board)[number]) => editor.editing === logOf(s.schedule.id);

  if (data.schedules.length === 0) {
    // work already logged (a task done, since removed) is part of the record: listed UNDER the empty-state message,
    // never inside it (it took the message's grey, centred text)
    return (
      <div className="fm-stack">
      {/* THE Cockpit card, as every other (owner, 2026-10-22: "make it consistent with the rest of the UI") — it was
          a centred block of its own, in larger grey type */}
      <RecordCard lead={<CalendarClock size={16} className="muted" aria-hidden="true" />} title={<span className="with-tip">
        No Maintenance Schedule Defined
        <InfoTip label="Maintenance Schedule Information">
          Use Add Task below to define the recurring maintenance tasks of the property: air conditioning service, pest
          control, pool and landscaping, as required by the schedule or agreement. Each task records its interval, due
          date and work performed.
        </InfoTip></span>} />
      <RecentWorkList />
      </div>
    );
  }

  // The ONE attention rule (fmEngine.fmAttention): late tasks, not due-soon.
  const attention = fmAttention(data).lateTasks;

  return (
    <div className="fm-stack">
      <div className="fm-summary">
        <Stat n={attention.length} label={attention.length === 1 ? "Task Requiring Attention" : "Tasks Requiring Attention"} tone={attention.length ? "bad" : "good"} />
        <Stat n={faults.length} label={faults.length === 1 ? "Open Fault" : "Open Faults"} tone={faults.length ? "warn" : "good"}
          onGo={faults.length ? () => onOpenFaults(openDevices(faults)) : undefined} />
        <Stat n={tickets.length} label={tickets.length === 1 ? "Ticket in Progress" : "Tickets in Progress"} onGo={tickets.length ? () => onOpenTab("tickets") : undefined} />
        {/* The month's money as the Spend tab and the statement say it: the capped category's spend, in the
              villa's currency (useFmTerms), under the category's name. ⚠️ It read "spent this month" over a bare
              Minor figure with no currency (architecture review, 2026-10-19) — the Spend tab's three totals, a step
              away, said more and said it differently. */}
        <Stat n={formatMoney(budgetStatus(data.costs, undefined, terms).minorSpend, terms.currency)}
          label={`${COST_CATEGORY_NAMES.minor} Spend This Month`} onGo={() => onOpenTab("spend")} />
      </div>

      <div className="fm-list">
        {board.map((s) => editor.inPlace(s.schedule.id, (
          <Fragment key={s.schedule.id}>
          {/* THE task's one card (TaskCard): Log (a running task's), Pause or Resume, Edit and the bin in its bar; its
              Edit opens the task form in its place (useScheduleForm) */}
          <TaskCard status={s} room={roomOf(s.schedule)} onRemove={() => removeSchedule(s.schedule.id)}
            actions={<>
              {s.schedule.enabled && (
                <WorkButton kind="logTask" main onClick={() => (logging(s) ? editor.leave(() => {}) : editor.edit(logOf(s.schedule.id)))} />
              )}
              <WorkButton kind={s.schedule.enabled ? "pauseTask" : "resumeTask"}
                onClick={() => {
                  const turn = () => void updateSchedule(s.schedule.id, { enabled: !s.schedule.enabled });
                  // paused, its Log goes
                  if (logging(s)) editor.leave(turn); else turn();
                }} />
              <WorkButton kind="editTask" onClick={() => form.startEdit(s.schedule)} ariaLabel={`Edit ${s.schedule.title}`} />
            </>} />
          {/* ⚠️ ITS LOG UNDER ITS CARD (owner, 2026-11-01: a form opened away from what it was asked on): it was drawn
              under Recent work, below every task */}
          {logging(s) && <LogCompletion scheduleId={s.schedule.id} onClose={editor.close} />}
          </Fragment>
        )))}
      </div>
      {form.task !== null && editor.drawn(() => form.form)}

      {/* What has actually been done, under what is still due. Completions
          were previously logged and then never shown anywhere. */}
      <RecentWorkList />

    </div>
  );
}
