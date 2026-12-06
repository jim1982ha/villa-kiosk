// src/components/fm/TodayTab.tsx
// The maintenance board, worst first, with the log-completion flow.
//
// This is the screen the facility manager opens on: it answers "what do I have
// to do" before it answers anything else, which is why it leads rather than the
// 3D map. Overdue work is exactly the kind of gap a management contract's
// maintenance-standard clause exists to prevent, whatever that clause is.

import InfoTip from "@/components/common/InfoTip";
import { Fragment } from "react";
import { CalendarClock } from "lucide-react";
import { useFmData } from "@/fm/FmDataContext";
import { useCardRoom, useVillaModel } from "@/config/VillaModel";
import { openCounts } from "@/fm/deviceWork";
import { budgetStatus, scheduleBoard, fmAttention } from "@/fm/fmEngine";
import { COST_CATEGORY_NAMES } from "@/fm/fmTypes";
import { useFmTerms } from "@/fm/useFmTerms";
import RecentWorkList from "./RecentWorkList";
import RecordCard from "./RecordCard";
import TaskCard from "./TaskCard";
import { formatMoney } from "@/utils/money";
import { useListEditor } from "./ListEditor";
import LogCompletion from "./LogCompletion";
import { WorkButton } from "./WorkButtons";

export default function TodayTab() {
  const { data, removeSchedule } = useFmData();
  const roomOf = useCardRoom();
  const { cardOfRecord } = useVillaModel().devices;
  const terms = useFmTerms();
  const board = scheduleBoard(data);
  // the task whose Log is open (ListEditor): paused or erased on another tablet, its form closes
  const log = useListEditor(board.map((s) => s.schedule.id));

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

  return (
    <div className="fm-stack">
      <div className="fm-summary">
        <div className={`fm-stat ${attention.length ? "bad" : "good"}`}>
          <span className="n">{attention.length}</span>
          <span className="l">tasks need attention</span>
        </div>
        <div className={`fm-stat ${open.faults ? "warn" : "good"}`}>
          <span className="n">{open.faults}</span>
          <span className="l">open faults</span>
        </div>
        <div className="fm-stat">
          <span className="n">{open.tickets}</span>
          <span className="l">tickets in progress</span>
        </div>
        <div className="fm-stat">
          {/* The month's money as the Spend tab and the statement say it: the capped category's spend, in the
              villa's currency (useFmTerms), under the category's name. ⚠️ It read "spent this month" over a bare
              Minor figure with no currency (architecture review, 2026-10-19) — the Spend tab's three totals, a step
              away, said more and said it differently. */}
          <span className="n">{formatMoney(budgetStatus(data.costs, undefined, terms).minorSpend, terms.currency)}</span>
          <span className="l">{COST_CATEGORY_NAMES.minor} spend this month</span>
        </div>
      </div>

      <div className="fm-list">
        {board.map((s) => (
          <Fragment key={s.schedule.id}>
          {/* THE task's card, the Schedule tab's too (TaskCard): Log and the bin in its bar */}
          <TaskCard status={s} room={roomOf(s.schedule)} onRemove={() => removeSchedule(s.schedule.id)}
            actions={
              // ⚠️ THE ONE LOG BUTTON (owner, 2026-12-06): a late task's line on an Inbox card offers the same (WorkButton)
              <WorkButton kind="logTask" main
                onClick={() => (log.editing === s.schedule.id ? log.close() : log.edit(s.schedule.id))} />
            } />
          {/* ⚠️ ITS LOG UNDER ITS CARD (owner, 2026-11-01: a form opened away from what it was asked on): it was drawn
              under Recent work, below every task */}
          {log.editing === s.schedule.id && (
            <LogCompletion scheduleId={s.schedule.id} onClose={log.close} />
          )}
          </Fragment>
        ))}
      </div>

      {/* What has actually been done, under what is still due. Completions
          were previously logged and then never shown anywhere. */}
      <RecentWorkList />

    </div>
  );
}
