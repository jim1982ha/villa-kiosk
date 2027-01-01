// src/fm/fmDocuments.ts
// Builds an OPERATIONAL annex, suitable for handing to whoever a villa's
// owner statement already goes to — device uptime, maintenance performed
// against the configured schedule, spend against the configured Minor
// Maintenance cap, fault resolution. Deliberately does NOT attempt a
// financial statement (revenue, OTA commissions, payout): that ledger belongs
// to whatever booking/accounting system the property already uses, and
// duplicating it badly here would be worse than leaving it out. Any
// clause/contract reference shown per task is free-text the operator typed
// in (see fmTypes.ts's Schedule.clause) — this file never asserts one of
// its own.
//
// Output is Markdown: it pastes into an email, a WhatsApp message or a
// document unchanged, needs no viewer, and stays readable if it is ever
// archived as plain text years later for a dispute.

import { budgetStatus, capNotes, closedTicketStats, completionsInMonth, dueLine, DUE_WORDS, periodGone, fmAttention, monthBounds, monthKey, monthLabel, recordLife, recordsKeptNote, scheduleBoard, STAGE_WORDS, ticketStats, workedBy } from "./fmEngine";
import { COST_CATEGORY_NAMES, NO_FM_TERMS, type FmData, type FmTerms } from "./fmTypes";
import type { BudgetStatus, FmRetention } from "./fmEngine";
import { AVAILABILITY_CHECK_LABEL, CHECK_WORDS, VERDICT_WORDS, type ReadinessResult } from "./readiness";
import type { OpenWork } from "@/config/attention";
import { docDate, momentText } from "@/utils/dateText";
import { formatMoney } from "@/utils/money";
import { fmtDuration } from "@/components/panels/chartUtils";
import { countOf } from "@/utils/countOf";
import { everyWords } from "./scheduleDraft";

// ⚠️ EVERY DATE IN A DOCUMENT IS dateText.docDate ("05/09/2026", day first as Telegram: owner, 2026-10-29), the form of
// "Generated:" (owner's decision, 2026-10-19): a saved recap or statement is read years later, on any device; its rows were written in the generating
// phone's locale ("05 Sept 2026" / "Sep 5, 2026") beside a fixed stamp. Screens keep the reader's locale (shortDate).

interface RecapInput {
  fm: FmData;
  month: string;
  villaName: string;
  /** What is open for the profile looking (attention.openWork), per card: the figures §5's readiness counts too. */
  openWork: OpenWork;
  /** Optional live readiness snapshot, included as the closing section — and the device availability section's
   *  figures (its `availability`: the devices its "All devices reporting" check covers). ⚠️ THE COUNTS CAME TWICE
   *  (architecture review, 2026-10-19): offlineDeviceCount and totalDeviceCount were passed beside the readiness that
   *  already held them, from a role-blind list the check did not use. */
  readiness?: ReadinessResult | null;
  /** The owner's contract terms (cap, currency, category names). */
  terms?: FmTerms;
  /** How long the server keeps the record; null or absent: not said, every figure is given. */
  retention?: FmRetention | null;
  /** The recap date — "as at recap date" in the standing and readiness sections. The clock, unless a test passes one. */
  now?: number;
}

/**
 * The maintenance-spend lines, for whichever document is asking.
 *
 * ⚠️ WRITTEN TWICE, AND ONLY ONE COPY WOULD HAVE BEEN FIXED. The facility
 * recap and the standalone spend statement each carried this block verbatim —
 * the cap line, the major-maintenance line and the cap warning — so the two
 * documents an owner receives could describe one month's money two ways.
 *
 * ⚠️ AND THE CAP LINE WAS THE "of 0" DEFECT AGAIN. budgetStatus treats
 * cap <= 0 as "no cap configured yet" and reports state "ok" with fraction
 * 0; this line printed the unset value regardless, so an unconfigured villa
 * read "0 of the 0 monthly cap (0%)" in the document it keeps as a record.
 * SpendTab and TodayTab were corrected in 2.496.31 — the pin written alongside
 * them listed only those two files, which is exactly how the rule's third and
 * fourth readers survived the sweep meant to catch them. Roll a shared rule out
 * by what it APPLIES to, not by the call sites you happen to have open.
 */
/**
 * One free-text cell of a markdown table — every title, label, clause, name,
 * note and detail these documents print goes through here.
 *
 * A guest types ticket titles. A pipe would end the CELL; a line break would
 * end the ROW, and whatever followed it — "## Paid in full", "_no faults this
 * month_" — would be laid out as a heading or a notice in the owner's recap,
 * authored by the guest. Before 2.496.206 the pipe was replaced in five
 * hand-written copies and the line break nowhere; the check labels had neither.
 */
export function cell(v: string, max = 200): string {
  const flat = v.replace(/[\r\n\u2028\u2029\u0085]+/g, " ").replace(/\|/g, "/").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function spendSummary(b: BudgetStatus, terms: FmTerms = NO_FM_TERMS): string[] {
  const money = (n: number) => formatMoney(n, terms.currency);
  const out: string[] = [
    b.cap > 0
      ? `- **${COST_CATEGORY_NAMES.minor} maintenance this month:** ${money(b.minorSpend)} of the `
        + `${money(b.cap)} monthly cap (${Math.round(b.fraction * 100)}%)`
      : `- **${COST_CATEGORY_NAMES.minor} maintenance this month:** ${money(b.minorSpend)} `
        + `(no monthly cap configured)`,
  ];
  if (b.majorSpend > 0) {
    out.push(`- **${COST_CATEGORY_NAMES.major} maintenance (outside the cap):** ${money(b.majorSpend)}`);
  }
  // the cap's sentence, the Spend tab's own (fmEngine.capNotes) — this wrote a third one, and none for "approaching"
  out.push(...capNotes(b).map((note) => `- ⚠️ ${note}`));
  return out;
}

/** The itemised spend rows, oldest first: the recap's §2.
 *
 *  ⚠️ EVERY FREE-TEXT COLUMN IS PIPE-ESCAPED. An operator's label containing a
 *  "|" splits the markdown row and shifts every column after it — found once by
 *  rendering the table, and the fix that followed escaped some columns and not
 *  others. Anything an operator typed gets the same treatment here. */
export function spendTable(b: BudgetStatus, terms: FmTerms = NO_FM_TERMS): string[] {
  return [
    `| Date | Item | Category | Amount |`,
    `|---|---|---|---|`,
    ...b.entries.slice().sort((x, y) => Date.parse(x.at) - Date.parse(y.at)).map(
      (c) => `| ${docDate(c.at)} | ${cell(c.label)} `
        + `| ${COST_CATEGORY_NAMES[c.category]} | ${formatMoney(c.amountIdr, terms.currency)} |`),
  ];
}

/** The readiness checks as a table — the recap's §5 and the snapshot print the SAME rows: each check's word
 *  (readiness.CHECK_WORDS, a failing one in bold) and its finding. ⚠️ TWO TABLES (architecture review, 2026-10-19):
 *  "Pass / Attention / **Fail**" under "Detail" in the recap, "Pass / Warning / Fail" under "Finding" in the snapshot. */
export function readinessTable(readiness: Pick<ReadinessResult, "checks">): string[] {
  return [
    `| Check | Result | Finding |`,
    `|---|---|---|`,
    ...readiness.checks.map((c) => {
      const w = CHECK_WORDS[c.state];
      return `| ${cell(c.label)} | ${w.tone === "danger" ? `**${w.word}**` : w.word} | ${cell(c.detail)} |`;
    }),
  ];
}

/** Shared `# title` / Period / Generated / Scope preamble every document opens with — kept in one place so the
 *  financial-reporting disclaimer can't drift between them. */
function documentHeader(titleSuffix: string, villaName: string, month: string, scopeDescription: string): string[] {
  return [
    `# ${villaName}: ${titleSuffix}`,
    `**Period:** ${monthLabel(month)}  `,
    // momentText: the agreement's fixed form on the villa's clock: an
    // archived document should not change shape with a browser.
    `**Generated:** ${momentText()}  `,
    `**Scope:** ${scopeDescription} `
      + `Financial reporting (revenue, commissions and payout) is out of scope and provided separately.`,
    "",
  ];
}

export function buildMonthlyRecap(input: RecapInput): string {
  const { fm, month, villaName, readiness } = input;
  const now = input.now ?? Date.now();
  const L: string[] = [];

  L.push(...documentHeader(
    "operations recap", villaName, month,
    "operational status only: maintenance, spend, faults and device uptime.",
  ));

  // ⚠️ A RECORD ALREADY DELETED IS NOT A ZERO (architecture review, 2027-01-01): a fault closed with no action is kept 90
  // days, so September's recap read "10 with no action" in October and "0" in January. What the server no longer holds
  // whole is not counted, and said: the faults in §3, the work in §1, the spend in §2
  const gone = periodGone(input.retention, monthBounds(month), now);
  const kept = (what: string) => `_${recordsKeptNote(input.retention ?? null, what)}_`;

  // ── 1. Preventive maintenance ─────────────────────────────────────────────
  L.push(`## 1. Preventive maintenance`);
  // Scheduled work only: a fault's resolution is filed as a completion with
  // no schedule and printed here as "(removed task)" — it is in §3.
  const done = completionsInMonth(fm, month).filter(({ completion: c }) => !c.ticketId);
  if (done.length === 0) {
    L.push(gone.records ? kept("Work") : `_No maintenance recorded in this period._`);
  } else {
    L.push(`| Date | Task | Clause | By | Evidence | Note |`);
    L.push(`|---|---|---|---|---|---|`);
    for (const { completion: c, schedule: s } of done) {
      L.push(`| ${docDate(c.at)} | ${cell(s?.title ?? "(removed task)")} | ${cell(s?.clause ?? "—")} `
        + `| ${cell(workedBy(c))} | ${countOf(c.photoIds.length, "photo")} | ${cell(c.note ?? "")} |`);
    }
    if (gone.records) L.push("", kept("Work"));
  }
  L.push("");

  // Current standing against the schedule — the evidence trail for whether the
  // villa is being kept to the agreed maintenance standard. THE BOARD, worst first (fmEngine.scheduleBoard — the
  // Schedule tab's list), and its count of late tasks (fmAttention — the tab's "N tasks need attention", the HUD's).
  // ⚠️ IT WALKED THE STORED ORDER WITH A FILTER OF ITS OWN (architecture review, 2026-10-19): an overdue task sat
  // under on-schedule ones, and the tab's headline number had no line here.
  L.push(`### Standing against schedule (as at recap date)`);
  const board = scheduleBoard(fm, now);
  if (board.length === 0) {
    L.push(`_No maintenance schedule configured._`);
  } else {
    const late = fmAttention(fm, now).lateTasks.length;
    L.push(`- Tasks requiring attention: **${late}** (overdue or never recorded)`);
    L.push("");
    L.push(`| Task | Frequency | Last Performed | Status | Due |`);
    L.push(`|---|---|---|---|---|`);
    for (const st of board) {
      const s = st.schedule;
      // its state's ONE word (DUE_WORDS, the Schedule tab's pill's), the late ones in bold; its sentence (dueLine,
      // the tab's) with the date in the document's form
      const w = DUE_WORDS[st.state];
      const by = Number.isFinite(st.dueAt) && st.dueAt ? ` (by ${docDate(st.dueAt)})` : "";
      // s.title is operator-entered free text (see ScheduleEditor) and, unlike
      // every other table in this file, was never pipe-escaped — a task
      // title containing "|" silently split into extra table columns. Caught
      // by rendering this output as an actual table instead of raw text.
      L.push(`| ${cell(s.title)} | ${everyWords(s.everyDays)} | `
        + `${st.last ? docDate(st.last.at) : "—"} | ${w.tone === "danger" ? `**${w.word}**` : w.word} | ${dueLine(st, now)}${by} |`);
    }
  }
  L.push("");

  // ── 2. Maintenance spend ──────────────────────────────────────────────────
  const terms = input.terms ?? NO_FM_TERMS;
  const b = budgetStatus(fm.costs, month, terms);
  L.push(`## 2. Maintenance spend`);
  L.push(...spendSummary(b, terms));
  L.push("");
  // ⚠️ THE SPEND STATEMENT IS THIS SECTION (owner, 2026-11-05: one document, in the Spend tab): what the statement said
  // of a month with no spend, the recap says
  L.push(...(b.entries.length ? spendTable(b, terms) : gone.records ? [] : ["_No spend recorded in this period._"]));
  if (gone.records) L.push("", kept("Spend"));
  L.push("");

  // ── 3. Faults ──────────────────────────────────────────────────────────────
  // ⚠️ THE MONTH AS IT WAS (review 31): chosen and shown from the fault's steps — reopened in October, a fault fixed in
  // September left September's recap while its cost stayed in §2
  // each fault's life read once (recordLife): listed when it opened or closed this month, told as it stood at its end
  // ⚠️ AS IT STOOD, ITS CLOSE DATE TOO (architecture review round 13): a fault opened on the month's last day whose
  // first step came after it read "Open" beside the next month's resolution date
  const monthEnd = monthBounds(month).end;
  const inMonth = fm.tickets.filter((t) => monthKey(t.openedAt) === month || recordLife(t).resolutions.some((a) => monthKey(a) === month))
    .map((t) => ({ t, then: recordLife(t, monthEnd) }));
  // the resolution figures are THE MONTH'S, as its table is (architecture review, 2026-10-19: "Resolved (all time)" was
  // the record the server still keeps — September's recap made in January read "Closed without action: 0")
  const stats = ticketStats(fm.tickets, monthBounds(month));
  // open work counted per DEVICE card, as the Tickets tab and §5 count it (attention.openWork); the figures that
  // are per record — resolved, the mean — are ticketStats'. ⚠️ This line counted records (architecture review,
  // 2026-10-19): a pump with two faults read "Open: 2" here and "1 detected fault" in §5 of the same recap.
  const open = input.openWork;
  L.push(`## 3. Faults and response`);
  // ⚠️ FAULTS AND TICKETS, EACH NAMED (owner, 2026-11-01: "never a ticket unless the user has explicitly clicked on open
  // a ticket"): "Resolved this month" and its mean counted every closed fault, beside "Tickets in progress", and read
  // as ticket figures. The faults' line counts every record; the tickets' line only the closed tickets (closedTicketStats)
  const taken = closedTicketStats(fm.tickets, monthBounds(month));
  // ⚠️ "AT RECAP DATE", AS §4 AND §5 SAY IT (architecture review, 2027-01-01): this line is now's, the table below the
  // month's end: November's recap made in January read "Open faults: 0" above a fault's "Open"
  L.push(`- Open faults (at recap date): **${open.faults.length}** · Tickets in progress: **${open.tickets.length}** (one per device, as Inbox › Open `
    + `Issues and Tickets count them)`);
  const closed = [gone.repaired ? "" : `**${stats.resolved}** with work done`,
    gone.cleared ? "" : `**${stats.closedWithoutAction}** with no action`].filter(Boolean);
  if (closed.length) L.push(`- Faults closed this month: ${closed.join(", ")}`);
  if (gone.cleared) L.push(`- Faults closed with no action older than ${input.retention!.clearedDays} days are not retained: those of this month are not included.`);
  if (gone.repaired) L.push(`- Faults closed with work done older than ${input.retention!.repairedDays} days are not retained: those of this month are not included.`);
  if (stats.meanResolutionHours !== null && !gone.repaired) {
    // Named when it covers fewer faults than the closed count says, so the two
    // figures cannot be read as describing the same set when they do not.
    const covers = stats.meanCoversTickets === stats.resolved
      ? "" : ` (from ${stats.meanCoversTickets} of ${stats.resolved}, the rest `
        + `carry no usable time)`;
    L.push(`- Mean time from a fault raised to its fix this month: **${fmtDuration(stats.meanResolutionHours * 3_600_000)}**${covers}`);
  }
  // the tickets closed with no action went with their faults: only the count still held whole
  if (!gone.repaired) L.push(`- Tickets closed this month (opened with Open Ticket)${gone.cleared ? ", with work done" : ""}: `
    + `**${taken.resolved + (gone.cleared ? 0 : taken.closedWithoutAction)}**`
    + (taken.meanResolutionHours !== null ? ` · mean time from Open Ticket to done: **${fmtDuration(taken.meanResolutionHours * 3_600_000)}**` : ""));
  L.push("");
  if (inMonth.length) {
    L.push(`| Opened | Fault | Status | Resolved | Evidence |`);
    L.push(`|---|---|---|---|---|`);
    for (const { t, then } of inMonth.sort((x, y) => Date.parse(x.t.openedAt) - Date.parse(y.t.openedAt))) {
      L.push(`| ${docDate(t.openedAt)} | ${cell(t.title)} `
        // its stage's one word, the Tickets tab's pill's (STAGE_WORDS) — it printed the stored status ("in progress")
        + `| ${STAGE_WORDS[then.stage].word} | ${then.resolvedAt ? docDate(then.resolvedAt) : "—"} `
        + `| ${countOf(t.photoIds.length, "photo")} |`);
    }
    L.push("");
  } else {
    L.push(gone.cleared || gone.repaired ? `_Faults of this period are no longer retained._` : `_No faults opened or resolved in this period._`);
    L.push("");
  }

  // ── 4. Device availability ───────────────────────────────────────────────
  // the readiness check's own devices (ReadinessResult.availability) — the ones §5's "All devices reporting" counts
  const avail = readiness?.availability;
  if (avail?.total) {
    const off = avail.offline.length;
    const pct = ((avail.total - off) / avail.total) * 100;
    L.push(`## 4. Device availability (at recap date)`);
    L.push(`- **${avail.total - off} of ${avail.total}** devices reporting `
      + `(${pct.toFixed(1)}%)`);
    // ⚠️ "SEE THE FAULTS SECTION ABOVE" POINTED AT NOTHING (architecture review, 2026-10-19): a device not answering is
    // not a fault record; it is a row of Messages' Open issues, and the readiness check names it below.
    if (off > 0) L.push(`- ${countOf(off, "device")} currently offline, listed under "Open Issues" in the Cockpit's Inbox, `
      + `and under "${AVAILABILITY_CHECK_LABEL}" below.`);
    // ⚠️ A DEVICE WITH A DEAD PART WAS LEFT OUT (2.496.800): the weekly check counted it ("1 device partly
    // unavailable") while this section said every device was fine. It still reports, so it is not offline: named here
    // with its parts, in Open issues' words.
    const partly = avail.partly;
    if (partly.length) {
      L.push(`- ${countOf(partly.length, "device")} partly unavailable, listed under "Open Issues" in the Cockpit's Inbox:`);
      for (const p of partly) L.push(`  - ${p.name}: ${p.parts}`);
    }
    L.push("");
  }

  // ── 5. Readiness ─────────────────────────────────────────────────────────
  if (readiness) {
    L.push(`## 5. Guest-readiness check (at recap date)`);
    L.push(...readinessTable(readiness));
    L.push("");
  }

  L.push(`---`);
  L.push(`_Generated by VESTA. Photographic evidence for each entry `
    + `is retained in VESTA and available on request._`);
  return L.join("\n");
}

/** A saved snapshot's result, from its own words ("**Ready …**, 9 of 11 checks passing."), as its card says it: "Ready … ·
 *  9 of 11 checks passing". Null for a document that says none (a recap). Pure. */
export function snapshotResult(markdown: string): string | null {
  const m = /^\*\*(.+?)\*\*, (\d+ of \d+ checks passing)\.$/m.exec(markdown);
  return m ? `${m[1]} · ${m[2]}` : null;
}

/** A point-in-time readiness snapshot, as markdown.
 *
 * Readiness is computed live from device state, which makes it useless as
 * evidence: "was the villa ready before the last guest arrived?" cannot be
 * answered after the fact, because the answer is recomputed every time anyone
 * looks. Saving one freezes it, exactly like the monthly recap — same store, same "generate then save" shape, so a handover pack
 * can include the check that was actually run on the day.
 */
/** `month`: the month it is filed under (the saved list's; a snapshot is of now — monthlyDocument.monthsOffered). The
 *  same header as the recap (documentHeader: its "Generated:" is the moment taken), the verdict in
 *  the tab's words (readiness.VERDICT_WORDS), the checks as the recap's §5 prints them (readinessTable).
 *  ⚠️ IT HAD A HEADER, A VERDICT AND A TABLE OF ITS OWN (architecture review, 2026-10-19): "READY, WITH FINDINGS"
 *  over a tab saying "Ready, with things worth fixing", "Warning" where the recap said "Attention", and a "Taken"
 *  line in the phone's locale beside the other documents' fixed stamp. */
export function buildReadinessSnapshot(readiness: ReadinessResult, villaName: string, month: string): string {
  const lines = [
    ...documentHeader("readiness snapshot", villaName, month,
      "the guest-readiness checks as they stood when generated, from live device state."),
    `**${VERDICT_WORDS[readiness.overall]}**, ${readiness.passed} of ${readiness.total} checks passing.`,
    "",
    ...readinessTable(readiness),
    "",
    "_Generated by VESTA, from live device state at the moment shown above._",
  ];
  return lines.join("\n");
}
