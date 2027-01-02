// src/fm/fmEngine.ts
// Pure logic behind the Facility Manager screens: when a task is due, how a
// month's spend sits against the owner's monthly cap, and how long faults
// take to resolve.
//
// Deliberately free of React, Babylon and the network so the parts that carry
// contractual meaning can be reasoned about — and tested — on their own. Every
// threshold here traces to a clause; see fmTypes.ts for the citations.

import {
  CLEARED_NOTES, CLEARED_NOTE_PREFIXES, COST_CATEGORY_NAMES, NOT_STATUS_CHANGE_KINDS, NO_FM_TERMS,
  type FmTerms,
  type FmCompletion, type FmCost, type FmData, type FmSchedule, type FmTicket, type FmTicketUpdate, type FmWhoChange,
} from "./fmTypes";
import { docDate, monthYear } from "@/utils/dateText";
import { addLocalDays, DAY_MS, HOUR_MS, localMidnight, localMonthStart } from "@/utils/localDay";
import { villaTime, wallClock } from "@/utils/villaClock";
import { fmtDuration } from "@/components/panels/chartUtils";
import type { Tone } from "./tone";
import { countOf } from "@/utils/countOf";
import { authorStamp, authorWords, type Role } from "@/auth/roles";
import AGENT_CONTRACT from "../../rootfs/usr/share/vesta/agent-contract.json" with { type: "json" };

export type DueState = "never" | "overdue" | "due-soon" | "ok";
/** Where the month's minor spending stands against its cap. */
export type SpendCapState = "ok" | "approaching" | "exceeded";

export interface ScheduleStatus {
  schedule: FmSchedule;
  /** Most recent completion, or null if never performed. */
  last: FmCompletion | null;
  /** When it next falls due. null when never performed (due immediately). */
  dueAt: number | null;
  /** In days and parts of a day, negative once its hour has passed (its order on the board). null when never performed. */
  daysUntilDue: number | null;
  state: DueState;
}

/**
 * "Due soon" opens when 80% of the interval has elapsed, so a 90-day AC service
 * warns with ~18 days left and a 3-day pool visit warns within the same day.
 * Proportional rather than a fixed number of days: a fixed lead time would be
 * meaningless at both ends of a range this wide.
 */
const DUE_SOON_FRACTION = 0.8;

/** The latest completion of a schedule, by the time the work was DONE (`at`),
 *  not by when it happened to be logged — a task logged late is still evidence
 *  of on-time work, and the contract cares about the work. */
function lastCompletion(
  completions: readonly FmCompletion[], scheduleId: string,
): FmCompletion | null {
  let best: FmCompletion | null = null;
  for (const c of completions) {
    if (c.scheduleId !== scheduleId) continue;
    if (!best || Date.parse(c.at) > Date.parse(best.at)) best = c;
  }
  return best;
}

export function scheduleStatus(
  schedule: FmSchedule, completions: readonly FmCompletion[], now = Date.now(),
): ScheduleStatus {
  const last = lastCompletion(completions, schedule.id);
  if (!last) {
    // Never performed. `state` is deliberately "never" rather than "overdue":
    // the two need different words in the UI — one is a gap in the record,
    // the other is a missed obligation — even though both demand action.
    //
    // dueAt/daysUntilDue are NOT null, though (a change from the original
    // never-null contract, safe because every existing caller already treats
    // both as "possibly absent" via `?? 0`/`?? Infinity`): a schedule with no
    // completion yet still needs a target date to SHOW, so the UI isn't stuck
    // saying only "no completion recorded" forever. The baseline is
    // `createdAt` — the date the obligation started existing — falling back
    // to `now` for schedules created before that field existed, which reads
    // as "due in `everyDays`" rather than a wrong date.
    const baseline = schedule.createdAt ? Date.parse(schedule.createdAt) : now;
    const dueAt = addLocalDays(baseline, schedule.everyDays);
    return { schedule, last: null, dueAt, daysUntilDue: (dueAt - now) / DAY_MS, state: "never" };
  }
  const dueAt = addLocalDays(Date.parse(last.at), schedule.everyDays);
  const daysUntilDue = (dueAt - now) / DAY_MS;
  // ⚠️ AN UNREADABLE DATE MUST NOT READ AS COMPLIANT. An unparseable `last.at`
  // makes dueAt NaN, and every comparison against NaN is false — so the ladder
  // below fell through to "ok" and the report printed "On schedule" for a task
  // whose last completion could not be read at all. That is the direction
  // ticketStats' own comment forbids further down this file: "a fault wrongly
  // shown as open is a question someone asks; a fault wrongly shown as resolved
  // is one nobody ever asks again." A maintenance obligation is the same.
  // Reported as "never recorded" — the honest reading of an unusable record,
  // and the state the board already ranks worst.
  if (!Number.isFinite(daysUntilDue)) {
    return { schedule, last: null, dueAt: NaN, daysUntilDue: 0, state: "never" };
  }
  // ⚠️ OVERDUE ONCE ITS DUE DAY IS OVER (architecture review, 2027-01-02): it counted from the hour of the last completion,
  // so a task due this morning was "Overdue" at noon while its line, in calendar days (dueLine), said "Was due today"
  // ...and due soon all of that day, however short its interval: a daily task due tonight read "On Schedule" at dawn
  const daysLeft = calendarDaysUntil(dueAt, now);
  const state: DueState =
    daysLeft < 0 ? "overdue"
      : daysLeft === 0 || daysUntilDue <= schedule.everyDays * (1 - DUE_SOON_FRACTION) ? "due-soon"
        : "ok";
  return { schedule, last, dueAt, daysUntilDue, state };
}

/** Each due state's ONE word and tone, as every screen and document says it: the Schedule's pill (its colour: fm/tone
 *  pillClass), the Overview's late-task line (config/attention), the recap's Standing table. The twin of STAGE_WORDS.
 *  ⚠️ THREE SPELLINGS (architecture review, 2026-10-19): the tab held STATE_LABEL, the recap wrote "**Overdue by 3d**"
 *  and "**Never recorded**" of its own, the Overview a third copy — and the tone sat apart in fm/tone. */
export const DUE_WORDS: Record<DueState, { word: string; tone: Tone }> = {
  overdue: { word: "Overdue", tone: "danger" },
  never: { word: "Never Recorded", tone: "danger" },
  "due-soon": { word: "Due Soon", tone: "warn" },
  ok: { word: "On Schedule", tone: "ok" },
};

/** The villa's calendar days from `now` to `dueAt`: 0 today, negative once the due day is over. A task's state
 *  (scheduleStatus) and its sentence (dueLine) both count by it. */
const calendarDaysUntil = (dueAt: number, now: number): number =>
  Math.round((localMidnight(dueAt) - localMidnight(now)) / DAY_MS);

/** How a task stands, as a sentence WITHOUT its date — "3 days overdue", "Due today", "Due in 12 days", "No completion
 *  recorded yet". The date is the reader's: a screen appends it in its locale (shortDate), a document in the fixed
 *  form (dateText.docDate). ⚠️ The sentence lived in the Schedule tab alone; the recap said "Overdue by 3d". */
export function dueLine(st: Pick<ScheduleStatus, "state" | "dueAt">, now = Date.now()): string {
  if (st.state === "never") return "No completion recorded";
  // ⚠️ CALENDAR DAYS AT THE VILLA (architecture review, 2027-01-01): it rounded 24-hour spans, so a task due yesterday
  // evening read "Due today (by 31/12/2026)" in a recap made the next morning, and so did one due tomorrow at dawn
  const d = calendarDaysUntil(st.dueAt ?? now, now);
  if (d < 0) return `${countOf(Math.abs(d), "day")} overdue`;
  if (d === 0) return "Due today";
  return `Due in ${countOf(d, "day")}`;
}

/** Every enabled schedule's status, worst first — what the FM home screen shows.
 *  Ordering is by urgency, not alphabetically: this list exists to be actioned
 *  from the top. */
export function scheduleBoard(data: FmData, now = Date.now()): ScheduleStatus[] {
  const rank: Record<DueState, number> = { overdue: 0, never: 1, "due-soon": 2, ok: 3 };
  return data.schedules
    .filter((s) => s.enabled)
    .map((s) => scheduleStatus(s, data.completions, now))
    .sort((a, b) =>
      rank[a.state] - rank[b.state]
      || (a.daysUntilDue ?? -Infinity) - (b.daysUntilDue ?? -Infinity));
}

/** Every task's ONE card, as the Schedule tab's board lists them: the running tasks worst first (scheduleBoard), then
 *  the paused ones, by name, so a paused task is still there to resume or edit. ⚠️ ONE TASK, ONE CARD (owner,
 *  2026-12-14: "so we never see double reports or faults or cards, for a single case"): the board listed the running
 *  tasks with their Log, and the folded "Maintenance schedule" listed every task again with its Pause and Edit. */
export function scheduleCards(data: FmData, now = Date.now()): ScheduleStatus[] {
  const paused = data.schedules.filter((s) => !s.enabled).sort((a, b) => a.title.localeCompare(b.title))
    .map((s) => scheduleStatus(s, data.completions, now));
  return [...scheduleBoard(data, now), ...paused];
}

/** "2026-07" for the month containing `at`, in LOCAL time — the villa's month
 *  boundary is the one the operator and the monthly report both mean. */
export function monthKey(at: string | number | Date): string {
  const w = wallClock(new Date(at));   // the villa's month (utils/villaClock)
  return `${w.year}-${String(w.month).padStart(2, "0")}`;
}

/** The first instant of a month key ("2026-09") and of the month after it, in LOCAL time — the one parsing of a
 *  month, on utils/localDay. ⚠️ PARSED THREE TIMES (architecture review, 2026-10-19): the recap's month end, the
 *  documents' default month and the Period heading each split the key by hand. A malformed key gives NaN bounds, and
 *  every reader says so rather than printing "Invalid Date". */
export function monthBounds(month: string): { start: number; end: number } {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  const y = Number(m?.[1]), mo = Number(m?.[2]);
  if (!m || mo < 1 || mo > 12) return { start: NaN, end: NaN };
  const start = villaTime(y, mo, 1);
  return { start, end: localMonthStart(start, 1) };
}

export interface BudgetStatus {
  month: string;
  /** Minor-category spend this month — what the configured cap applies to. */
  minorSpend: number;
  /** The other category's spend, tracked separately and explicitly NOT part
   *  of the cap. */
  majorSpend: number;
  /** Both — the month's whole maintenance spend (the Spend tab shows all three, owner 2026-10-14). */
  totalSpend: number;
  cap: number;
  /** 0–1+ against the cap; can exceed 1. */
  fraction: number;
  state: SpendCapState;
  entries: FmCost[];
}

/**
 * Where this month's maintenance spend sits against the owner's monthly cap
 * on the capped category (FmTerms.monthlyCap; 0 = no cap).
 *
 * "approaching" (at terms.warnAt, 80 % unless the owner set another share)
 * exists because the decision a cap forces — keep this in the capped
 * category, or record it in the other one — has to be made BEFORE the money
 * is spent. With no cap that decision doesn't apply, so spend reads "ok"
 * regardless of amount rather than permanently "exceeded" against a zero cap.
 */
export function budgetStatus(
  costs: readonly FmCost[], month = monthKey(Date.now()),
  terms: Pick<FmTerms, "monthlyCap" | "warnAt"> = NO_FM_TERMS,
): BudgetStatus {
  const cap = terms.monthlyCap;
  const entries = costs.filter((c) => monthKey(c.at) === month);
  const minorSpend = entries.filter((c) => c.category === "minor")
    .reduce((s, c) => s + c.amountIdr, 0);
  const majorSpend = entries.filter((c) => c.category === "major")
    .reduce((s, c) => s + c.amountIdr, 0);
  const fraction = cap > 0 ? minorSpend / cap : 0;
  return {
    month, minorSpend, majorSpend, totalSpend: minorSpend + majorSpend, cap, fraction,
    state: capState(minorSpend, cap, terms.warnAt),
    entries,
  };
}

/** Where a capped total stands against the cap: the one ladder budgetStatus and projectedSpend climb. */
function capState(minorSpend: number, cap: number, warnAt: number): SpendCapState {
  return cap <= 0 ? "ok" : minorSpend >= cap ? "exceeded" : minorSpend / cap >= warnAt ? "approaching" : "ok";
}

/** What the month's cap state asks of the reader, one sentence per state — none when all is well. The ONE wording
 *  for the Spend tab's note, the statement's and the recap's line, and a form's cost banner.
 *  ⚠️ THREE SENTENCES (architecture review, 2026-10-19): the Spend tab, the statement (which had none for
 *  "approaching") and the cost fields each wrote their own. */
export function capNotes(b: Pick<BudgetStatus, "state">): string[] {
  switch (b.state) {
    case "exceeded":
      return [`Cap reached. Further spend this month belongs to ${COST_CATEGORY_NAMES.major}, under the terms of the `
        + "agreement for spend beyond the cap."];
    case "approaching":
      return [`Cap nearly reached. Determine whether upcoming work is ${COST_CATEGORY_NAMES.minor} or is to be `
        + `recorded as ${COST_CATEGORY_NAMES.major}.`];
    default:
      return [];
  }
}

/**
 * What the capped category's month would come to with one more expense — or
 * with one entry CHANGED: `replacing` names an existing entry whose own
 * amount is taken out first. The ONE cap check every form asks (SpendTab used
 * to compute its own, and counted an edited entry's old amount twice).
 *
 * The month is the one the expense lands in: a new entry's is today's (it is
 * stamped now), an edited entry keeps its own date.
 */
export function projectedSpend(
  costs: readonly FmCost[],
  change: { amount: number; category: "minor" | "major"; replacing?: string },
  terms: Pick<FmTerms, "monthlyCap" | "warnAt"> = NO_FM_TERMS,
  now = Date.now(),
): { month: string; minorSpend: number; cap: number; over: boolean; state: SpendCapState } {
  const edited = change.replacing ? costs.find((c) => c.id === change.replacing) : undefined;
  const month = monthKey(edited ? edited.at : now);
  const others = edited ? costs.filter((c) => c.id !== edited.id) : costs;
  const minorSpend = budgetStatus(others, month, terms).minorSpend
    + (change.category === "minor" ? change.amount : 0);
  const cap = terms.monthlyCap;
  const state = capState(minorSpend, cap, terms.warnAt);
  return { month, minorSpend, cap, over: state === "exceeded", state };
}

/** The figures that are PER RECORD — a repair's time, the closed ones. What is OPEN is counted per DEVICE card, as
 *  the Overview and the Tickets tab draw it (config/attention.openWork) — the recap's "Open" line read this per record
 *  while its own readiness section and the Tickets tab counted cards (architecture review, 2026-10-19). */
interface TicketStats {
  resolved: number;
  /** Mean hours from opening to resolution across resolved tickets, or null
   *  when nothing has been resolved yet. This is the number that evidences
   *  the property's own "inspections and supervision" obligation, whatever
   *  the source of that obligation is. */
  meanResolutionHours: number | null;
  /** Tickets the mean is computed from — see ticketStats. Equal to `resolved`
   *  unless some resolved ticket carries no usable resolution time. */
  meanCoversTickets: number;
  /** Resolved with no work done (isClearedStep): counted apart, never in `resolved` nor the mean. */
  closedWithoutAction: number;
}

/** Is this fault closed?
 *
 *  ⚠️ THE STATUS DECIDES, NOT `resolvedAt`. A ticket can carry a resolution
 *  timestamp from an earlier close and be reopened; the status is the field the
 *  UI writes and the field a person sets.
 *
 *  ⚠️ AND ANYTHING ELSE IS OPEN. Missing, empty, or a value this build does not
 *  recognise all mean "not resolved" — a fault wrongly shown open is a question
 *  someone asks, while one wrongly shown resolved is one nobody ever asks
 *  again. `ticketStats` used to disagree with the other seven readers of this
 *  rule via a bare `else`; see 2.496.6. */
// ⚠️ THE STATUS IS OPTIONAL IN THE PARAMETER TYPE, DELIBERATELY. The write
// path in `FmDataContext` asks this of a `Partial<FmTicket>` patch, and a
// signature requiring the field would push that one caller back to an inline
// comparison — which is the exact drift this predicate exists to stop. It also
// matches what the rule already SAYS: a missing status is not resolved.
export function isTicketResolved(t: { status?: FmTicket["status"] }): boolean {
  return t.status === "resolved";
}

/** Where a record stands (owner, 2026-10-14): a FAULT waits on the Overview until someone takes it on, then it is a
 *  TICKET (the Tickets tab), then CLOSED. ONE answer for every screen and count.
 *  ⚠️ SEVEN SCREENS DECIDED IT EACH (architecture review, 2026-10-14): a record with a status this build does not know
 *  showed as a fault on the Overview, titled itself "Edit ticket" and was in no Tickets list. Unknown is a FAULT here,
 *  everywhere — never hidden, never closed. */
export type FmStage = "fault" | "ticket" | "closed";
export function stageOf(t: { status?: FmTicket["status"] }): FmStage {
  if (isTicketResolved(t)) return "closed";
  return t.status === "in_progress" ? "ticket" : "fault";
}

/** How many records stand at each stage now (stageOf): the faults nobody has taken on, the tickets in progress, the
 *  closed ones. Per RECORD: the screens count open work per device card (config/attention.openWork); this is the tablet's
 *  log, which counts what the store holds. ⚠️ Its "open tickets" counted every record not closed, the faults among them
 *  (architecture review round 13). */
export function recordsByStage(records: readonly { status?: FmTicket["status"] }[]): Record<FmStage, number> {
  const n: Record<FmStage, number> = { fault: 0, ticket: 0, closed: 0 };
  for (const t of records) n[stageOf(t)]++;
  return n;
}

/** Each stage's ONE word and tone, as every screen and report says it: the Tickets tab's pill (its colour: fm/tone
 *  pillClass), the recap's Status column, the Overview's line (config/attention faultStatus — which says NOTHING for an
 *  open fault, owner 2026-10-14: "OPEN FAULT:" before every fault said nothing; the open word is for a table).
 *  ⚠️ THREE SPELLINGS (architecture review, 2026-10-19): the pill said "In progress" in the Schedule's due-soon colour,
 *  the recap printed the stored status ("in progress"), and the Overview's item carried a "Fault" nothing read. */
export const STAGE_WORDS: Record<FmStage, { word: string; tone: Tone; card: string; unmoved?: string }> = {
  // `card`: the stage as a card's state line says it, among the Inbox's other states (owner, 2026-11-05); `unmoved`: a
  // fault nobody has moved yet (no ticket, no reopening, no Need help, no alert's Status), which said nothing, so its
  // card began with its quiet line (owner, 2026-11-06: "every card that can have a state has one")
  fault: { word: "Open", tone: "warn", card: "Open", unmoved: "New Fault" },
  ticket: { word: "In Progress", tone: "warn", card: "Ticket in Progress" },
  closed: { word: "Resolved", tone: "ok", card: "Resolved" },
};

/** ⚠️ WHEN A PROBLEM BEGAN, ONE ANSWER (owner, 2026-11-01: a card said "offline for over 8d 19h" under a time 2 days old,
 *  when the record was written): the moment the fault's own words count from (`since`: when its device went offline),
 *  else when it was opened. The time of its Inbox card and of its ticket, closed or not. Pure. */
export function faultBegan(t: Pick<FmTicket, "openedAt" | "since">): string {
  return t.since && Number.isFinite(Date.parse(t.since)) ? t.since : t.openedAt;
}

/** A fault's alert number when it carries a real one (a positive integer), else undefined — the one reading of
 *  FmTicket.alertNumber (faultTitle, the open issue's and the Watch line's link to VESTA's card). */
export const alertNumberOf = (t: Pick<FmTicket, "alertNumber">): number | undefined =>
  typeof t.alertNumber === "number" && Number.isInteger(t.alertNumber) && t.alertNumber > 0 ? t.alertNumber : undefined;

/** An alert's name as Telegram writes it — "#5-P2", or "#5" without a priority — in the agreement's one form
 *  (agent-contract.json ticket.alertLabel, the form the VESTA Agent titles its messages with). Pure. */
export function alertLabel(number: number, priority?: string): string {
  const known = priority !== undefined && (AGENT_CONTRACT.ticket.priorities as readonly string[]).includes(priority);
  const form = known ? AGENT_CONTRACT.ticket.alertLabel : AGENT_CONTRACT.ticket.alertLabelNoPriority;
  return form.replace("{number}", String(number)).replace("{priority}", priority ?? "");
}

/** A fault's alert name ("#5-P2") when it came from a VESTA Agent alert, else undefined: the chip of its card's strip. */
export function faultAlertLabel(t: Pick<FmTicket, "alertNumber" | "alertPriority">): string | undefined {
  const n = alertNumberOf(t);
  return n !== undefined ? alertLabel(n, t.alertPriority) : undefined;
}

/** What a fault is about, as a card's title or line says it beside its strip's alert name: "House Pump Power …". A
 *  duration in it is worded now, from its `since` ("offline for 6 d 2 h"), in the Kiosk's duration words
 *  (chartUtils.fmtDuration): the title the Agent wrote at 02:00 said "129 h" all day (architecture review, 2026-10-15).
 *  ⚠️ NEVER ITS ALERT'S NAME (architecture review, 2026-11-05: "#91-P1 · …" under the strip's "#91-P1" chip). */
export function faultName(t: Pick<FmTicket, "title" | "titlePattern" | "since">, now: number = Date.now()): string {
  return namedByClock(t) ? t.titlePattern!.replace("{since}", fmtDuration(now - Date.parse(t.since!))) : t.title;
}

/** Whether a fault's name says a duration (faultName): it reads another way as the clock moves, with no change of its
 *  record. Whoever keeps a card made from it asks its name again at every reading (config/cockpitIssues.cardsKept);
 *  any other fault's name is its stored title, the same at any moment. */
export function namedByClock(t: Pick<FmTicket, "titlePattern" | "since">): boolean {
  return !!t.titlePattern?.includes("{since}") && Number.isFinite(t.since ? Date.parse(t.since) : NaN);
}

/** A fault's title where no strip carries its alert's name (a form's banner, a picker): "#5-P2 · House Pump Power …"
 *  — its name as its Telegram messages carry it (alertLabel) — else its name alone. */
export function faultTitle(t: Pick<FmTicket, "title" | "alertNumber" | "alertPriority" | "titlePattern" | "since">,
  now: number = Date.now()): string {
  const label = faultAlertLabel(t);
  return label ? `${label} · ${faultName(t, now)}` : faultName(t, now);
}

/** Who did a piece of work: the person, when someone else recorded it (a VESTA Agent completion for a Done on
 *  Telegram), else who recorded it. One reading for every list and report. */
export function workedBy(c: Pick<FmCompletion, "by" | "who" | "role">): string {
  return c.who || authorWords(c) || "—";
}

/** A step that resolved a fault with no work done: the Kiosk's "No action needed" (nothing done), the VESTA Agent's own
 *  clearing of a problem gone (kind "cleared", agent-contract.json). ⚠️ The one place a step written before the kind
 *  existed is read by its note (review 31: such closes counted as repairs in every figure). */
export function isClearedStep(u: FmTicketUpdate): boolean {
  if (u.kind) return u.kind === "cleared";
  const n = u.note ?? "";
  return isTicketResolved(u) && (CLEARED_NOTES.includes(n) || CLEARED_NOTE_PREFIXES.some((p) => n.startsWith(p)));
}

/** The steps that CHANGED a fault's status, in time order — ONE reading for every figure and the card (architecture
 *  review, 2026-10-15). A line from Telegram ("noted": "Reminder sent…") and a title step (retitled, reading) carry
 *  the status the fault had when they were written, and a "noted" line is written minutes after its moment, at the end
 *  of the list: read as a status change, a reminder at 23:50 written after a take-on at 00:10 made September's report
 *  count a fault still OPEN at month end as in progress. A step without a kind changes the status; so do reopened and
 *  cleared. */
const NOT_A_STATUS_CHANGE: ReadonlySet<string> = new Set(NOT_STATUS_CHANGE_KINDS);   // the agreement's (the proxy reads it too)
export function statusChanges(t: Pick<FmTicket, "updates">): FmTicketUpdate[] {
  return stepsInTimeOrder(t).filter((u) => u.status && !(u.kind && NOT_A_STATUS_CHANGE.has(u.kind)));
}

/** The name given on a step as it stands now: its latest correction (FmTicket.whoChanges), else the one typed then;
 *  "" when none. The ONE reading of a step's name: the card's (?), its origin line and the Edit ticket form. */
export function stepWho(t: Pick<FmTicket, "whoChanges">, u: Pick<FmTicketUpdate, "at" | "who"> | undefined): string {
  if (!u) return "";
  const said = (t.whoChanges ?? []).filter((c) => c.of === u.at)
    .reduce<FmWhoChange | undefined>((last, c) => (last && Date.parse(last.at) > Date.parse(c.at) ? last : c), undefined);
  return (said ? said.who : u.who ?? "").trim();
}

/** The step that opened the ticket: the first that took it on since it was last a fault or closed. A second one on a
 *  ticket already in progress (two devices at once) opens nothing: read as the opener, it changed the name with no code
 *  and no trace. A ticket reopened as a ticket keeps its opener: the reopening is not an opening. Undefined for a fault nobody took on, or a record kept from before steps were. */
export function openingStep(t: Pick<FmTicket, "updates">): FmTicketUpdate | undefined {
  let open: FmTicketUpdate | undefined, running = false;
  for (const u of statusChanges(t)) {
    const takes = u.status === "in_progress" && u.kind !== "reopened";
    if (takes && !running) open = u;
    running = u.status === "in_progress";
  }
  return open;
}

/** A ticket whose opener's name is corrected: added beside its steps, never over one (FmWhoChange). The same name, or a
 *  ticket with no opening step: unchanged. The add-on refuses it without the superadmin code. */
export function withOpenerNamed(d: FmData, id: string, who: string, k: Pick<FmStamp, "now">, by?: Role): FmData {
  return { ...d, tickets: d.tickets.map((t) => {
    const step = t.id === id ? openingStep(t) : undefined;
    const was = stepWho(t, step);
    if (!step || was === who.trim()) return t;
    return { ...t, whoChanges: [...(t.whoChanges ?? []),
      { of: step.at, who: who.trim(), was, at: k.now, ...(by ? authorStamp(by) : {}) }] };
  }) };
}

/** The step that last resolved the fault — of its status changes, never a title or a Telegram line written after it
 *  (those carry "resolved" too): what tells how it was closed. ⚠️ ONE ANSWER (architecture review, 2026-10-15): the
 *  Tickets figures took the last step saying "resolved", so a closed Wi-Fi blip renamed afterwards counted as a repair,
 *  and its hours went into the mean. */
export function lastResolution(t: Pick<FmTicket, "updates">): FmTicketUpdate | undefined {
  const done = statusChanges(t).filter((u) => isTicketResolved(u));
  return done[done.length - 1];
}

/** A fault's steps in time order (stable: steps at the same moment keep their order) — a line from Telegram is
 *  written minutes after its moment, at the end of the list. A step whose time cannot be read sorts FIRST, as the
 *  proxy's _fm_last_resolution reads it (agent-contract.json `ticketUpdate.histories`): its NaN compared as "same
 *  moment" and fell back to list position, an order that is no order at all (a before b before c before a).
 *  ⚠️ ORDERED ONCE PER HISTORY, NOT AT EVERY READING (owner, 2026-12-23: "find the hitch"): each card of each record asks
 *  this several times, and the cards are read again at every push of the villa's states; with some 500 records kept,
 *  parsing and sorting every history again took most of a 90 ms stall every push. The answer is kept by the history
 *  list itself (a record's `updates` is replaced, never changed in place), so it lasts exactly as long as that list. */
const IN_TIME_ORDER = new WeakMap<readonly FmTicketUpdate[], readonly FmTicketUpdate[]>();
export function stepsInTimeOrder(t: Pick<FmTicket, "updates">): readonly FmTicketUpdate[] {
  const updates = t.updates;
  if (!updates) return [];
  let ordered = IN_TIME_ORDER.get(updates);
  if (!ordered) {
    ordered = updates.map((u, i) => ({ u, i, at: Date.parse(u.at) || 0 }))
      .sort((a, b) => (a.at - b.at) || (a.i - b.i)).map(({ u }) => u);
    IN_TIME_ORDER.set(updates, ordered);
  }
  return ordered;
}

/**
 * ⚠️ A RECORD'S LIFE, READ ONCE (architecture review round 13, 2026-11-01): "is this a ticket?", "since when?", "closed
 * how?" were each answered by a small rule re-reading the record's steps from the start (stageOf, wasTicket,
 * ticketTimeMs, openTimeMs, ticketAt, resolvedInMonth, ticketUpTo), and each screen combined them its own way: the
 * third round of "189 closed tickets" (owner, 2026-11-01). Every count, list, recap and readiness line reads this.
 *
 * The owner's rule (2026-10-14, 2026-11-01): a problem is a FAULT until a person presses Open Ticket; then it is a
 * TICKET (in progress); a CLOSED TICKET is one closed while it was in progress (a ticket reopened is a fault again unless reopened as a ticket,
 * and closed then, a closed fault); a ticket's time runs from its Open Ticket to its close, never the days it waited
 * as a fault. A record with no steps kept (older than them) was never a ticket: nothing says anyone took it on.
 *
 * `upTo` (ms): the record as it stood then: a past month's report tells that month, never the record as it is today
 * (review 31: reopened in October, a fault vanished from September's recap). Its steps up to then, its status the
 * last of them (none by then: open); a record with no steps at all keeps its stored status. Pure.
 */
interface RecordLife {
  /** Where it stood (now, or at `upTo`): a fault, a ticket, closed. */
  stage: FmStage;
  status: FmTicket["status"];
  /** When it was resolved, if it stood resolved. */
  resolvedAt?: string;
  /** Its status changes (statusChanges), up to `upTo`, in time order. */
  steps: FmTicketUpdate[];
  /** A FAULT since: its opening, or the step that last reopened it. */
  faultSince: string;
  /** How many times it was reopened after a close. */
  reopened: number;
  /** Taken on, a TICKET from: the Open Ticket of the ticket it is (in progress) or was (closed as one); absent when it
   *  is not, or was not, a ticket, or that step's time is not kept. */
  ticketFrom?: string;
  /** In progress, or closed while in progress: a ticket, a closed ticket (the Tickets tab's and the recap's). */
  ticket: boolean;
  /** The step that last closed it (never a title or a Telegram line written after it: lastResolution). */
  closing?: FmTicketUpdate;
  /** Closed, how: with work done, or with no action (isClearedStep); absent while it is not closed. */
  how?: "work" | "no-action";
  /** Every moment it was resolved (from its steps, a close it was later reopened from included; with none, its
   *  resolvedAt). */
  resolutions: string[];
  /** The time it was really open, in ms: from its opening (or a reopening) to each close, never the time it sat closed
   *  in between (review 31: fixed in 2 h, reopened a month later, fixed in 2 h read 722 h). Without steps: opened →
   *  resolved. Null when it cannot be told. */
  openMs: number | null;
  /** A closed ticket's time, in ms: from the Open Ticket that took it on to its close. Null when it is not a closed
   *  ticket, or it cannot be told. */
  ticketMs: number | null;
}

/** A record's life as it stands now, read once per record: every card and list asks it of every record, at every push
 *  of the villa's states. Kept by the record itself (a saved change replaces the record, never edits it in place), so
 *  it lasts exactly as long as that record. */
const LIFE_NOW = new WeakMap<FmTicket, RecordLife>();
export function recordLife(t: FmTicket, upTo?: number): RecordLife {
  if (upTo !== undefined) return lifeOf(t, upTo);
  let life = LIFE_NOW.get(t);
  if (!life) LIFE_NOW.set(t, life = lifeOf(t));
  return life;
}

function lifeOf(t: FmTicket, upTo?: number): RecordLife {
  const all = statusChanges(t);
  const steps = upTo === undefined ? all : all.filter((u) => Date.parse(u.at) <= upTo);
  // its status then: stored (no history at all, or now), else the last step's; nothing by then, open
  const last = steps[steps.length - 1];
  const asStored = upTo === undefined || all.length === 0;
  const status: FmTicket["status"] = asStored ? t.status : last ? last.status : "open";
  const resolvedAt = asStored ? t.resolvedAt : last && isTicketResolved(last) ? last.at : undefined;
  const stage = stageOf({ status });

  // the walk: each close and reopening, and the time open between them
  let since: number | null = Date.parse(t.openedAt), openTotal = 0, reopened = 0, faultSince = t.openedAt;
  let closedLast = -1, wasClosed = false;
  const resolutions: string[] = [];
  steps.forEach((u, i) => {
    const resolved = isTicketResolved(u);
    if (resolved) { closedLast = i; resolutions.push(u.at); }
    else if (wasClosed) { reopened++; faultSince = u.at; }
    wasClosed = resolved;
    const at = Date.parse(u.at);
    if (!Number.isFinite(at)) return;
    if (resolved) {
      if (since !== null && Number.isFinite(since) && at >= since) openTotal += at - since;
      since = null;
    } else if (since === null) since = at;                       // open again
  });
  const closing = closedLast >= 0 ? steps[closedLast] : undefined;
  const openMs = closing ? openTotal : (() => {
    const ms = resolvedAt ? Date.parse(resolvedAt) - Date.parse(t.openedAt) : NaN;
    return Number.isFinite(ms) && ms >= 0 ? ms : null;
  })();

  // a ticket: in progress now, or the step before its last close took it on
  const takenOn = closedLast > 0 && steps[closedLast - 1].status === "in_progress" ? steps[closedLast - 1] : undefined;
  const ticket = stage === "closed" ? !!takenOn : stage === "ticket";
  // a ticket put back in progress has been one since it was first opened, not since its reopening
  const began = (u: FmTicketUpdate) => (u.kind === "reopened" ? openingStep(t) ?? u : u).at;
  let ticketFrom: string | undefined;
  if (stage === "closed" && takenOn) ticketFrom = began(takenOn);
  else if (stage === "ticket") {
    // the step that began the run of in-progress steps it stands in
    let k = steps.length - 1;
    while (k > 0 && steps[k - 1].status === "in_progress") k--;
    if (k >= 0 && steps[k]?.status === "in_progress") ticketFrom = began(steps[k]);
  }
  const ticketMs = (() => {
    if (stage !== "closed" || !takenOn || !closing) return null;
    const ms = Date.parse(closing.at) - Date.parse(began(takenOn));
    return Number.isFinite(ms) && ms >= 0 ? ms : null;
  })();
  return {
    stage, status, ...(resolvedAt !== undefined ? { resolvedAt } : {}), steps, faultSince, reopened,
    ...(ticketFrom !== undefined ? { ticketFrom } : {}), ticket,
    ...(closing ? { closing } : {}), ...(stage === "closed" ? { how: closing && isClearedStep(closing) ? "no-action" as const : "work" as const } : {}),
    resolutions: resolutions.length ? resolutions : resolvedAt ? [resolvedAt] : [],
    openMs, ticketMs,
  };
}

/** A period the figures are about: [start, end) in ms. */
interface TicketWindow { start: number; end: number }

/** How long the server keeps a closed fault (GET /fm-data's `retention`, supervisor-proxy _fm_retention): a close with
 *  no work done, and a repair (the evidence window); and the completions and costs (`recordsDays`, owner 2026-10-20:
 *  "it shouldn't be kept forever" — the repair's window). Days; 0 = for ever. */
export interface FmRetention { clearedDays: number; repairedDays: number; recordsDays: number }

/** The line under a list of work done or money spent: how long it is kept — null when kept for ever or not said. */
export function recordsKeptNote(r: FmRetention | null, what: string): string | null {
  return r && r.recordsDays > 0
    ? `${what} older than ${r.recordsDays} days is not retained (Advanced Settings › System).` : null;
}

/** What the server no longer holds whole of a period: its faults closed with no action, its repairs, its work and spend
 *  (each kept its own time, FmRetention). Nothing missing when kept for ever or not said (an older add-on). */
export function periodGone(r: FmRetention | null | undefined, period: TicketWindow, now = Date.now()): { cleared: boolean; repaired: boolean; records: boolean } {
  const gone = (days: number) => days > 0 && period.start < now - days * DAY_MS;
  return { cleared: !!r && gone(r.clearedDays), repaired: !!r && gone(r.repairedDays), records: !!r && gone(r.recordsDays) };
}

/**
 * The resolution figures, over each record's life (recordLife). `window`: only the records whose last close (as they
 * stood at its end) falls inside it: the recap's month (monthBounds).
 * Without one: every record given.
 *
 * ⚠️ "RESOLVED (ALL TIME)" WAS THE KEPT RECORD (architecture review, 2026-10-19): the server drops a no-action close
 * after 90 days and a repair after the evidence window (_fm_expire), so September's recap regenerated in January read
 * "Closed without action: 0". A figure names its period now, and the period is one the record still holds.
 */
function closeStats(lives: readonly RecordLife[], window: TicketWindow | undefined, timeOf: (l: RecordLife) => number | null): TicketStats {
  let resolved = 0, cleared = 0, totalMs = 0, timed = 0;
  for (const l of lives) {
    // ⚠️ AN UNKNOWN STATUS COUNTS AS OPEN (stageOf). A bare `else` once counted ANY row whose status was missing,
    // empty or corrupt as RESOLVED — a fault silently removed from the facility report by bad data, the one
    // direction this must never fail in. The open ones are config/attention.openWork's, per device.
    if (l.stage !== "closed") continue;
    if (window) {
      const closedAt = Date.parse(l.closing?.at ?? l.resolvedAt ?? "");
      if (!(closedAt >= window.start && closedAt < window.end)) continue;
    }
    // ⚠️ A CLOSE WITH NO WORK IS NOT A REPAIR (review 31): ten 10-minute Wi-Fi blips cleared by the agent made a
    // 48 h fridge repair read "4.5 h", one duplicate closed after 92 days "2208 h"
    if (l.how === "no-action") { cleared++; continue; }
    resolved++;
    const ms = timeOf(l);
    if (ms !== null) { totalMs += ms; timed++; }
  }
  return {
    resolved, closedWithoutAction: cleared,
    meanResolutionHours: timed ? totalMs / timed / HOUR_MS : null,
    // ⚠️ HOW MANY RECORDS THE MEAN ACTUALLY COVERS. `resolved` and `timed` are independent counters: a record resolved
    // with no resolvedAt, or with a resolvedAt before its openedAt, counts as resolved and is skipped by the mean.
    // Without this the report could print "Resolved: 20" beside "Mean time to resolution: 1.4 hours" where the mean
    // covered three, with no signal that the two numbers describe different sets.
    meanCoversTickets: timed,
  };
}

/** ⚠️ A TICKET IS THE TICKETS TAB'S ALONE (owner, 2026-12-14: "so we never see double reports or faults or cards, for a
 *  single case", then "Yes" to a ticket living only in the Tickets tab): a record taken on, in progress or closed as a
 *  ticket (recordLife `ticket`). Its one card is in the Tickets tab (in progress, being confirmed, Closed); the Inbox's
 *  Open issues, Watch and Closed leave it out (config/cockpitIssues, fm/faultStanding). A fault never taken on, or a
 *  ticket reopened (a fault again), stays the Inbox's. */
export function isTicketRecord(t: FmTicket): boolean {
  return recordLife(t).ticket;
}

/** The Tickets tab's Closed list: the records closed as TICKETS (recordLife), never every closed record (owner,
 *  2026-11-01: "189 closed tickets" counted the faults VESTA cleared with nobody taking them on); latest closed first. */
export function closedTickets(records: readonly FmTicket[]): FmTicket[] {
  return records.filter((t) => stageOf(t) === "closed" && isTicketRecord(t))
    .sort((a, b) => Date.parse(b.resolvedAt ?? b.openedAt) - Date.parse(a.resolvedAt ?? a.openedAt));
}

/** The FAULTS' figures: every closed record, each timed from its opening (recordLife openMs): the recap's fault line. */
export function ticketStats(tickets: readonly FmTicket[], window?: TicketWindow): TicketStats {
  return closeStats(tickets.map((t) => recordLife(t, window?.end)), window, (l) => l.openMs);
}

/** The TICKETS' figures (owner, 2026-11-01): the closed tickets alone (recordLife ticket), each timed from its Open
 *  Ticket (ticketMs): the monthly recap's ticket line. */
export function closedTicketStats(records: readonly FmTicket[], window?: TicketWindow): TicketStats {
  return closeStats(records.map((t) => recordLife(t, window?.end)).filter((l) => l.ticket), window, (l) => l.ticketMs);
}

/** Completions falling inside a calendar month — the maintenance section of
 *  the monthly report annex. */
export function completionsInMonth(
  data: FmData, month: string,
): Array<{ completion: FmCompletion; schedule: FmSchedule | undefined }> {
  return data.completions
    .filter((c) => monthKey(c.at) === month)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((completion) => ({
      completion,
      schedule: data.schedules.find((s) => s.id === completion.scheduleId),
    }));
}

/** Short human date, local time (e.g. "24 Jul 2026") — for a target/due date
 *  or a report table row, where the full time-of-day in dateText.momentText() is more
 *  precision than the reader needs. Was previously private to fmDocuments.ts;
 *  moved here (and imported back from there) so TodayTab and ScheduleEditor
 *  can show the exact same date format the report annex uses, rather than
 *  each screen inventing its own. */
export function shortDate(at: string | number | Date): string {
  // ⚠️ THE READER'S LOCALE, NOT "en-GB". A fixed locale here is the same
  // per-site assumption formatMoney's currency was: this report is generated on
  // the reader's own device and read there, and every other clock and date in
  // the app already asks the platform. The FIELDS stay fixed — day, short
  // month, year — so the shape is stable and unambiguous wherever it renders;
  // only the ordering and spelling follow the reader.
  return docDate(at);
}

/** The month a report covers, spelled for a heading (e.g. "July 2026").
 *  Same reasoning as shortDate: fixed fields, reader's locale. Lived in
 *  fmDocuments.ts with its own hardcoded "en-GB". */
export function monthLabel(month: string): string {
  const { start } = monthBounds(month);
  // A malformed month key would otherwise render "Invalid Date" into the
  // report's own Period heading; say what was actually stored instead.
  return Number.isFinite(start) ? monthYear(start) : month;
}

// ── How a record changes (round 10, 2.496.159) ──────────────────────────────
// These lived inside FmDataContext's React mutators, where no check could
// reach them — and each carries a rule someone's report depends on. Pure: the
// clock and the id maker are passed in (FmDataContext passes the real ones;
// tests/oracles/fm_changes.mjs passes fixed ones).

/** "Now" and a fresh id for a record of `prefix` — the only impure inputs. */
export interface FmStamp { now: string; id: (prefix: string) => string }

/** Log a completion, with what it cost in the same action: the cost inherits
 *  the completion's photos and date — one event, and the report lines them up. */
export function withCompletion(
  d: FmData, c: Omit<FmCompletion, "id" | "costId">, cost: Omit<FmCost, "id" | "at" | "photoIds"> | undefined, k: FmStamp,
): FmData {
  const costId = cost ? k.id("co") : undefined;
  return {
    ...d,
    completions: [...d.completions, { ...c, id: k.id("cp"), costId }],
    costs: cost ? [...d.costs, { ...cost, id: costId!, at: c.at, photoIds: c.photoIds }] : d.costs,
  };
}

/** Erase a spend entry. A completion pointing at it keeps the work but loses
 *  the link — a job "with an unknown price" otherwise. */
export function withoutCost(d: FmData, id: string): FmData {
  return {
    ...d,
    costs: d.costs.filter((c) => c.id !== id),
    completions: d.completions.map((c) => (c.costId === id ? { ...c, costId: undefined } : c)),
  };
}

/** Erase a completion AND the cost logged with it — one event; money left
 *  behind would be attributed to work with no record. */
export function withoutCompletion(d: FmData, id: string): FmData {
  const gone = d.completions.find((c) => c.id === id);
  return {
    ...d,
    completions: d.completions.filter((c) => c.id !== id),
    costs: gone?.costId ? d.costs.filter((c) => c.id !== gone.costId) : d.costs,
  };
}

/**
 * ⚠️ WHAT A FAULT'S CLOSE LEAVES ON IT, AND A STAGE CHANGE TAKES AWAY, IN ONE PLACE (architecture review i_k1,
 * 2026-10-23): when it was resolved, and when the VESTA Agent reads the close again (`confirmsBy`). Both belong to ONE
 * close. The Kiosk's Reopen kept every field but `resolvedAt`, so a later Cockpit Close showed "Closed (Owner) · VESTA
 * confirms it at its next look" with the earlier close's watch time, while the Agent watched nothing: a watch is the
 * Agent's to write on THIS close (agent-contract.json ticket.fields.confirmsBy). The Agent's own reopen drops the same
 * two (kiosk.py reopen_ticket), and `notWatched` (a close the Agent watches nothing after) with them. Not `closesAt`: an OPEN fault's field, set and taken away by the Agent at each look.
 * Every stage move here starts from this (withTicketAdvanced, withTicketClosed, withTicketPatch): a close also drops a
 * watch left by a Reopen made before this build. tests/oracles/fault_confirm.mjs.
 */
export const CLOSE_ONLY_FIELDS = ["resolvedAt", "confirmsBy", "notWatched"] as const satisfies readonly (keyof FmTicket)[];

/** `t` without what its last close left on it (CLOSE_ONLY_FIELDS). */
export function withoutClose(t: FmTicket): FmTicket {
  const out = { ...t };
  for (const k of CLOSE_ONLY_FIELDS) delete out[k];
  return out;
}

/** Patch a fault. The resolution time is stamped when — and only when — the
 *  status becomes resolved (the operator marks it done, the app records WHEN:
 *  the mean-time-to-resolution evidence rests on it). A status that moves takes the last close's fields away
 *  (withoutClose). */
export function withTicketPatch(d: FmData, id: string, patch: Partial<FmTicket>, k: Pick<FmStamp, "now">, by?: Role): FmData {
  return {
    ...d,
    tickets: d.tickets.map((t) => {
      if (t.id !== id) return t;
      const moves = patch.status !== undefined && patch.status !== t.status;
      const next = { ...(moves ? withoutClose(t) : t), ...patch };
      if (isTicketResolved(patch) && !next.resolvedAt) next.resolvedAt = k.now;
      // ⚠️ A PERSON'S RENAME IS A STEP (review 29): it left no trace — the card's "Was: …" named the title two renames
      // back, and the VESTA Agent could only guess a person's title by comparing titles
      if (patch.title !== undefined && patch.title !== t.title) {
        next.updates = [...(t.updates ?? []), {
          at: k.now, status: next.status, kind: "retitled" as const, title: patch.title, was: t.title, photoIds: [],
          ...(by ? authorStamp(by) : {}),
        }];
        // ⚠️ THEIR TITLE, AS IT IS, AT ONCE (architecture review, 2026-10-19): the Agent's duration pattern kept winning
        // over the new title (faultTitle) until the Agent read this step and cleared it — never with the Agent off.
        // Absent is the contract's shape for a retitled fault (agent-contract.json ticket.fields.titlePattern); the
        // Agent's own clearing stays the same rule for a fault renamed before this build.
        delete next.titlePattern;
        delete next.since;
      }
      return next;
    }),
  };
}

/**
 * Move a fault to its next stage and record the proof. The resolution time is
 * stamped on the way IN to resolved and cleared on reopening (a stale one
 * corrupts every MTTR figure); the step's photos join the fault's own; and
 * only a RESOLUTION files a completion (with its cost) — picking a fault up is
 * a step, not work done, and counting it would inflate every "work done" figure.
 */
/**
 * `step.who` is the name typed for who handles it; `by` the signed-in profile that recorded it — the same as the
 * one-step close records (architecture review 26: "Mark resolved" kept only the typed name, often empty, so the
 * agent's Telegram note and the card said "by Facility manager" for one close and nothing for the other).
 * Reopening a resolved fault is a step of its own kind ("reopened"): the VESTA Agent reads it, never guesses it.
 */
/** A stage change's own record (who, what, photos) and, when resolving, what it cost. */
export type TicketStep = { who?: string; note?: string; photoIds: string[] };
export type TicketCost = Omit<FmCost, "id" | "at" | "photoIds">;

/** Did a person type or attach something to this step or completion (who did the work, a note, a photo, a cost)? */
export const saysSomething = (s: { who?: string; note?: string; photoIds: readonly string[]; costId?: string }): boolean =>
  !!s.who?.trim() || !!s.note?.trim() || s.photoIds.length > 0 || !!s.costId;

/** Is the work of `t`'s last close filed already, a completion since it was last open? None after a close with nothing
 *  done (No Action Needed, the VESTA Agent's clear). */
export function closeFiled(completions: readonly FmCompletion[], t: FmTicket): boolean {
  const opened = statusChanges(t).filter((u) => !isTicketResolved(u)).pop();
  const since = opened ? Date.parse(opened.at) : -Infinity;
  return completions.some((c) => c.ticketId === t.id && Date.parse(c.at) >= since);
}

export function withTicketAdvanced(
  d: FmData, id: string, to: FmTicket["status"], step: TicketStep, cost: TicketCost | undefined, k: FmStamp, by?: Role,
): FmData {
  const ticket = d.tickets.find((t) => t.id === id);
  if (!ticket) return d;
  const at = k.now;
  const resolving = to === "resolved";
  // ⚠️ A CLOSE COUNTS ONCE (architecture review, 2027-01-02): a ticket closed meanwhile on another device and closed again
  // here took a second close and filed the work twice. Its first close stays, as withTicketClosed's; what was typed or
  // attached to this one is kept as work on it, never lost, and so is the work itself when the first close filed none
  const closedAlready = resolving && isTicketResolved(ticket);
  if (closedAlready && !cost && !saysSomething(step) && closeFiled(d.completions, ticket)) return d;
  const costId = resolving && cost ? k.id("co") : undefined;
  return {
    ...d,
    tickets: d.tickets.map((t) => (t.id !== id ? t : closedAlready ? { ...t, photoIds: [...t.photoIds, ...step.photoIds] } : {
      ...withoutClose(t),
      status: to,
      ...(resolving ? { resolvedAt: at } : {}),
      photoIds: [...t.photoIds, ...step.photoIds],
      costId: costId ?? t.costId,
      updates: [...(t.updates ?? []), {
        at, status: to, ...step, ...(by ? authorStamp(by) : {}),
        ...(!resolving && isTicketResolved(t) ? { kind: "reopened" as const } : {}),
      }],
    })),
    completions: resolving
      ? [...d.completions, {
          // ⚠️ WRITTEN AS THE STEP IS (owner, 2026-10-19): `by` the profile that recorded it, `who` the name typed for
          // who did the work — the shape a VESTA Agent completion has had all along (its `by` the agent's, `who` the
          // person). The typed name went into `by` (to 2.496.427), so the same field meant "did it" for a person and
          // "recorded it" for the Agent. workedBy reads both, old rows included.
          id: k.id("cp"), scheduleId: "", ticketId: id, at,
          ...(by ? authorStamp(by) : { by: "—" }), ...(step.who ? { who: step.who } : {}), note: step.note, photoIds: step.photoIds, costId,
        }]
      : d.completions,
    costs: costId ? [...d.costs, { ...cost!, id: costId, at, photoIds: step.photoIds }] : d.costs,
  };
}

/** One device's faults moved together, in ONE edit (owner, 2026-10-14: "Mark in progress" takes on a whole card —
 *  one ticket per device, each fault still its own record so the VESTA Agent can clear it alone). The cost, when
 *  resolving, is filed once, on the first. One closed meanwhile comes
 *  after those still open, and is left out once its work is filed, unless they all are (withTicketAdvanced). */
export function withTicketsAdvanced(
  d: FmData, ids: readonly string[], to: FmTicket["status"], step: TicketStep, cost: TicketCost | undefined,
  k: FmStamp, by?: Role,
): FmData {
  const closed = new Map(to === "resolved" ? d.tickets.filter(isTicketResolved).map((t) => [t.id, t]) : []);
  const left = [...ids.filter((id) => !closed.has(id)), ...ids.filter((id) => { const t = closed.get(id); return !!t && !closeFiled(d.completions, t); })];
  return (left.length > 0 ? left : ids).reduce((acc, id, i) => withTicketAdvanced(acc, id, to, step, i === 0 ? cost : undefined, k, by), d);
}

/** The note a one-step close leaves on the fault's history. */
export const CLOSED_WITHOUT_ACTION = "Closed without action";

/**
 * Close a fault in ONE step, nothing done: an obsolete or duplicate fault
 * (often one the VESTA Agent raised automatically and that has since gone
 * away). Resolved, stamped now, with a "Closed without action" update — and
 * deliberately NO completion and NO cost: nothing was done, and counting it
 * as work would inflate every "work done" figure (see withTicketAdvanced).
 * A fault already resolved, or unknown, is left exactly as it is.
 */
/** `by`: the profile that closed it (stamped with its id and its label: roles.authorStamp) — the VESTA Agent's note on the alert's Telegram
 *  messages says who and when (owner, 2026-10-10). */
export function withTicketClosed(d: FmData, id: string, k: Pick<FmStamp, "now">, by?: Role, lasting = false): FmData {
  const t = d.tickets.find((x) => x.id === id);
  if (!t || isTicketResolved(t)) return d;
  const at = k.now;
  return {
    ...d,
    tickets: d.tickets.map((x) => (x.id !== id ? x : {
      ...withoutClose(x),
      status: "resolved",
      resolvedAt: at,
      updates: [...(x.updates ?? []), { at, status: "resolved", kind: "cleared" as const, note: CLOSED_WITHOUT_ACTION, photoIds: [],
        ...(by ? authorStamp(by) : {}), ...(lasting ? { lasting: true as const } : {}) }],
    })),
  };
}

/** Closed as "Not a problem while it lasts" (FmTicketUpdate.lasting): its last close says so. */
export function closedAsLasting(t: Pick<FmTicket, "status" | "updates">): boolean {
  return isTicketResolved(t) && lastResolution(t)?.lasting === true;
}


/** One device's faults closed together, in ONE edit ("no action needed"). */
export function withTicketsClosed(d: FmData, ids: readonly string[], k: Pick<FmStamp, "now">, by?: Role,
  lasting = false): FmData {
  return ids.reduce((acc, id) => withTicketClosed(acc, id, k, by, lasting), d);
}

/** ⚠️ NEED HELP ON EVERY CARD (owner, 2026-10-30: Done · Need help · Open Ticket on every issue card): Need help pressed
 *  on a card writes a "help" step on each of its open records, `by` the profile — its status unchanged (the agreement's
 *  notStatusChanges); the VESTA Agent reads it and asks the owner to act. A closed record gets none. */
export function withTicketsHelped(d: FmData, ids: readonly string[], k: Pick<FmStamp, "now">, by?: Role): FmData {
  const asked = new Set(ids);
  return {
    ...d,
    tickets: d.tickets.map((t) => (!asked.has(t.id) || isTicketResolved(t) ? t : {
      ...t,
      updates: [...(t.updates ?? []), { at: k.now, status: t.status, kind: "help" as const, photoIds: [], ...(by ? authorStamp(by) : {}) }],
    })),
  };
}

/** A Need help that stands: who pressed it (the profile) and when. */
export interface HelpAsked { at: string; by?: string }

/** ⚠️ A NEED HELP NOTHING HAS ANSWERED YET (architecture review round 6, 2026-10-30: pressed, the card stayed exactly as
 *  it was, so it looked failed and was pressed again, asking twice): the record's latest "help" step while it is open
 *  and the VESTA Agent has written no line of its story after it ("noted": the escalation it sent then says the rest).
 *  AFTER IN THE LIST, never by `at`: the tablet stamps the press with its own clock, the Agent its line with the
 *  server's, and a tablet a minute ahead would have kept the press unanswered for good. undefined otherwise. */
export function standingHelp(t: Pick<FmTicket, "status" | "updates">): HelpAsked | undefined {
  if (isTicketResolved(t)) return undefined;
  const ups = t.updates ?? [];
  const i = ups.map((u) => u.kind).lastIndexOf("help");
  if (i < 0 || ups.slice(i + 1).some((u) => u.kind === "noted")) return undefined;
  const by = authorWords(ups[i]);
  return { at: ups[i].at, ...(by ? { by } : {}) };
}

/** Its standing Need help is the last thing that moved it, so its card's who line says it (faultNotes.faultMove): no
 *  status step after it. ⚠️ SAID ONCE (architecture review 23): the pill said "Need help asked by Owner, on …" and the
 *  line above the buttons "🆘 Need help asked … (Owner)" again; that line now says only a help the pill does not
 *  (deviceWork.helpAsked). */
export function helpIsLatest(t: Pick<FmTicket, "status" | "updates">): boolean {
  const help = standingHelp(t);
  if (!help) return false;
  const steps = statusChanges(t);
  const last = steps[steps.length - 1];
  return !last || Date.parse(help.at) >= Date.parse(last.at);
}

// ── Rules that lived in the screens (round 13, 2.496.183) ─────────────────
// Each was written in a component or the store's context, where only a regex
// could reach it, and several already disagreed with the engine or with each
// other. tests/oracles/fm_rules.mjs drives them by value.

/**
 * An amount typed by an operator, as a whole number of the currency's units.
 * Grouping separators are dropped; a trailing ".xx" / ",xx" (one or two
 * digits) is a FRACTION and is rounded, not glued on — "12.50" was 1250.
 * Written three times before (Today, Spend, the fault resolution).
 */
export function parseAmount(text: string): number {
  const t = text.replace(/\s/g, "");
  const frac = /^(.*\d)[.,](\d{1,2})$/.exec(t);
  const whole = Number((frac ? frac[1] : t).replace(/[^\d]/g, "")) || 0;
  return frac ? Math.round(whole + Number(`0.${frac[2]}`)) : whole;
}

/** Erase a fault WITH its history: the completion that resolved it and the
 *  cost logged against it — the store's own docstring promised this, and the
 *  context only removed the ticket, leaving the rows "a fault since erased". */
export function withoutTicket(d: FmData, id: string): FmData {
  const t = d.tickets.find((x) => x.id === id);
  const fromIt = d.completions.filter((c) => c.ticketId === id);
  const costIds = new Set([t?.costId, ...fromIt.map((c) => c.costId)].filter((x): x is string => !!x));
  return {
    ...d,
    tickets: d.tickets.filter((x) => x.id !== id),
    completions: d.completions.filter((c) => c.ticketId !== id),
    costs: d.costs.filter((c) => !costIds.has(c.id)),
  };
}

/** What a completion answered: a scheduled task, a fault, or something since
 *  removed — one reading for the report and the recent-work list. */
export function completionSource(
  d: Pick<FmData, "schedules" | "tickets">, c: Pick<FmCompletion, "scheduleId" | "ticketId">,
): { kind: "schedule" | "fault"; title: string | undefined } {
  if (c.ticketId) return { kind: "fault", title: d.tickets.find((t) => t.id === c.ticketId)?.title };
  return { kind: "schedule", title: d.schedules.find((s) => s.id === c.scheduleId)?.title };
}


/** Every record not closed (fmAttention's `unresolved`), for a reader that asks nothing of the schedule: the board is
 *  not laid out for it (the runtime scan, 2026-12-24: "since when" listed its devices at every device report through
 *  fmAttention, and the schedule's board was laid out twice per report). Pure. */
export function unresolvedRecords(d: FmData): FmTicket[] {
  return d.tickets.filter((t) => stageOf(t) !== "closed");
}
/**
 * What NEEDS ATTENTION in the Facility record — ONE rule for the HUD badge,
 * the Cockpit and the Today tab: open faults, and tasks overdue or never
 * recorded. Due-soon is not attention (it is not late yet); Today counted it
 * under the same words, so its number and the HUD's could differ. The late
 * tasks are ONE line of Open issues, with their count (config/attention).
 */
export function fmAttention(d: FmData, now = Date.now()): {
  /** Every record not closed — the faults and the tickets both stand on the Overview's list. */
  unresolved: FmTicket[]; lateTasks: ReturnType<typeof scheduleBoard>; total: number;
} {
  const unresolved = unresolvedRecords(d);
  const lateTasks = scheduleBoard(d, now).filter((s) => s.state === "overdue" || s.state === "never");
  return { unresolved, lateTasks, total: unresolved.length + lateTasks.length };
}
