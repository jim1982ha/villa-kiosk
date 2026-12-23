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
import { CalendarClock, Pencil } from "lucide-react";
import { useFmData } from "@/fm/FmDataContext";
import { useCardRoom, useVillaModel } from "@/config/VillaModel";
import { openCounts } from "@/fm/deviceWork";
import { budgetStatus, scheduleCards, fmAttention, isTicketOpen, stageOf } from "@/fm/fmEngine";
import { COST_CATEGORY_NAMES } from "@/fm/fmTypes";
import { useFmTerms } from "@/fm/useFmTerms";
import RecentWorkList from "./RecentWorkList";
import RecordCard from "./RecordCard";
import TaskCard from "./TaskCard";
import { formatMoney } from "@/utils/money";
import { useListEditor } from "./ListEditor";
import LogCompletion from "./LogCompletion";
import { WorkButton } from "./WorkButtons";
import ScheduleEditor, { useScheduleForm, type ScheduleForm } from "./ScheduleEditor";
import { ListSection } from "@/components/common/FoldedList";
import Button from "@/components/common/Button";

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
      <ListSection title="Maintenance schedule" open={scheduleOpen} onToggle={() => setScheduleOpen((v) => !v)}>
        <ScheduleEditor form={form} />
      </ListSection>
    </>
  );
}

function TaskBoard({ form, onOpenFaults, onOpenTab }: { form: ScheduleForm } & Parameters<typeof TodayTab>[0]) {
  const { data, removeSchedule, updateSchedule } = useFmData();
  const roomOf = useCardRoom();
  const { cardOfRecord } = useVillaModel().devices;
  const terms = useFmTerms();
  // every task, the paused ones last (fmEngine.scheduleCards): a paused task's card is where it is resumed
  const board = scheduleCards(data);
  // the task whose Log is open (ListEditor): paused or erased on another tablet, its form closes
  const log = useListEditor(board.filter((s) => s.schedule.enabled).map((s) => s.schedule.id));

  if (data.schedules.length === 0) {
    // work already logged (a task done, since removed) is part of the record: listed UNDER the empty-state message,
    // never inside it (it took the message's grey, centred text)
    return (
      <div className="fm-stack">
      {/* THE Cockpit card, as every other (owner, 2026-10-22: "make it consistent with the rest of the UI") — it was
          a centred block of its own, in larger grey type */}
      <RecordCard lead={<CalendarClock size={16} className="muted" aria-hidden="true" />} title={<span className="with-tip">
        No maintenance schedule yet
        <InfoTip label="About the maintenance schedule">
          Add your property's own recurring maintenance tasks with Add a task below: air conditioning service, pest
          control, pool and landscaping, whatever your own schedule or agreement calls for. Each task then tracks its
          own interval, due date and the work done.
        </InfoTip></span>} />
      <RecentWorkList />
      </div>
    );
  }

  // The ONE attention rule (fmEngine.fmAttention): late tasks, not due-soon.
  const attention = fmAttention(data).lateTasks;
  // a fault waits on the Overview until someone takes it on; then it is a ticket (owner, 2026-10-14)
  // counted per device, as the Overview and Tickets draw them (openCounts)
  const open = openCounts(data.tickets, cardOfRecord);
  const faultDevices = [...new Set(data.tickets.filter((t) => isTicketOpen(t) && stageOf(t) === "fault" && t.entityId)
    .flatMap((t) => cardOfRecord(t.entityId!) ?? []))];

  return (
    <div className="fm-stack">
      <div className="fm-summary">
        <Stat n={attention.length} label={attention.length === 1 ? "task needs attention" : "tasks need attention"} tone={attention.length ? "bad" : "good"} />
        <Stat n={open.faults} label={open.faults === 1 ? "open fault" : "open faults"} tone={open.faults ? "warn" : "good"}
          onGo={open.faults ? () => onOpenFaults(faultDevices) : undefined} />
        <Stat n={open.tickets} label={open.tickets === 1 ? "ticket in progress" : "tickets in progress"} onGo={open.tickets ? () => onOpenTab("tickets") : undefined} />
        {/* The month's money as the Spend tab and the statement say it: the capped category's spend, in the
              villa's currency (useFmTerms), under the category's name. ⚠️ It read "spent this month" over a bare
              Minor figure with no currency (architecture review, 2026-10-19) — the Spend tab's three totals, a step
              away, said more and said it differently. */}
        <Stat n={formatMoney(budgetStatus(data.costs, undefined, terms).minorSpend, terms.currency)}
          label={`${COST_CATEGORY_NAMES.minor} spend this month`} onGo={() => onOpenTab("spend")} />
      </div>

      <div className="fm-list">
        {board.map((s) => form.editor.inPlace(s.schedule.id, (
          <Fragment key={s.schedule.id}>
          {/* THE task's one card (TaskCard): Log (a running task's), Pause or Resume, Edit and the bin in its bar; its
              Edit opens the task form in its place (useScheduleForm) */}
          <TaskCard status={s} room={roomOf(s.schedule)} onRemove={() => removeSchedule(s.schedule.id)}
            actions={<>
              {s.schedule.enabled && (
                <WorkButton kind="logTask" main onClick={() => (log.editing === s.schedule.id ? log.close() : log.edit(s.schedule.id))} />
              )}
              <Button onClick={() => void updateSchedule(s.schedule.id, { enabled: !s.schedule.enabled })}>
                {s.schedule.enabled ? "Pause" : "Resume"}
              </Button>
              <Button icon={<Pencil size={16} />} onClick={() => form.startEdit(s.schedule)} label={`Edit ${s.schedule.title}`} />
            </>} />
          {/* ⚠️ ITS LOG UNDER ITS CARD (owner, 2026-11-01: a form opened away from what it was asked on): it was drawn
              under Recent work, below every task */}
          {log.editing === s.schedule.id && (
            <LogCompletion scheduleId={s.schedule.id} onClose={log.close} />
          )}
          </Fragment>
        ), () => form.form))}
      </div>

      {/* What has actually been done, under what is still due. Completions
          were previously logged and then never shown anywhere. */}
      <RecentWorkList />

    </div>
  );
}
