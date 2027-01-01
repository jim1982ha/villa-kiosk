// src/fm/faultNotes.ts
// What a fault's card says about its history: who last moved it (its state line, its who line) and its notes. Pure, so the
// oracle drives it (tests/oracles/agent_view.mjs).
//
// ⚠️ A STEP SAYS WHAT IT IS (architecture review 26): the card used to recognise the VESTA Agent's title changes by
// their first words ("Now: …") and took them for status steps — "in progress since 03:00 by VESTA Agent" replaced the
// facility manager's own time and name the night the agent updated the title, and the kept "Now: …" line repeated the
// title word for word. Each step now carries its kind (FmTicketUpdate.kind, agent-contract.json `ticketUpdate`).

import { NEED_HELP } from "./deviceWork";
import { closedTold } from "./faultConfirm";
import { MOVING_PILL, QUIET_PILL, pillClass } from "./tone";
import { STAGE_WORDS, type FmStage, isTicketResolved, helpIsLatest, recordLife, stageOf, standingHelp, statusChanges, stepsInTimeOrder, stepWho, openingStep } from "./fmEngine";
import type { FmTicket, FmTicketUpdate, FmWhoChange } from "./fmTypes";
import { authorWords } from "@/auth/roles";
import { cardWords } from "@/messages/announcements";
import { agentOwned } from "./issueSource";
import { momentText, statusMoment } from "@/utils/dateText";

/** A note written before steps had a kind (VESTA Agent before 0.12.151): its title change read "Now: <new title>".
 *  The one place the old words are still read — stored history is never rewritten. */
const OLD_TITLE_NOTE = "Now: ";

/** The new title a step gave the fault, when it is a title step: the agent's change, or its reading under a person's
 *  title. Undefined for a status step. */
function titleOf(u: FmTicketUpdate): string | undefined {
  if (u.kind === "retitled" || u.kind === "reading") return u.title ?? "";
  if (!u.kind && (u.note ?? "").startsWith(OLD_TITLE_NOTE)) return u.note!.slice(OLD_TITLE_NOTE.length);
  return undefined;
}

/** The steps that changed the fault's status — raised, picked up, resolved, reopened; never a title change, never a
 *  line of what happened on Telegram ("noted": a reminder sent is not the fault moving). */
export function statusSteps(t: Pick<FmTicket, "updates">): FmTicketUpdate[] {
  // fmEngine.statusChanges, less a title change only an old "Now: …" note says
  return statusChanges(t).filter((u) => titleOf(u) === undefined);
}

/** A stage's pill colour: its tone (fmEngine.STAGE_WORDS), a ticket in progress in between (tone.MOVING_PILL). The Tickets tab's stage pill and every card's who-moved-it pill alike. */
export function stagePillClass(stage: FmStage): string {
  // a closed record is quiet: its card grey (owner, 2026-11-05, the "Status on top" card)
  return stage === "ticket" ? MOVING_PILL : stage === "closed" ? QUIET_PILL : pillClass(STAGE_WORDS[stage].tone);
}

/** ⚠️ WHO LAST MOVED IT, IN PARTS (owner, 2026-11-05, the "Status on top" card): the card says where it stands
 *  (its first line) and since when (its strip), its who line only who moved it (moveState, moveWho). It was one sentence in one pill ("Ticket opened
 *  by Wayan, on 31/10/2026 09:55 · In progress"); that sentence went with the pill (architecture review, 2026-11-05): nothing
 *  draws it. Who: the name typed for who does the work, else the profile that recorded it. A stage only for a ticket
 *  (owner, 2026-11-04: "the status in the pill shall only appear for real ticket opened in the Ticket tab"). `word`: what the step did ("Ticket opened", "Reopened",
 *  "Done", "Need help asked", a close's word); `stage`: a ticket's, said on a ticket only; `tone`: its stage's colour. */
export interface FaultMove {
  kind: "help" | "opened" | "reopened" | "closed";
  word: string;
  who?: string;
  at: string;
  stage?: FmStage;
  tone: string;
  /** A ticket's, in progress or closed: who opened it and when, its header's pill (openedPill). */
  opened?: { who: string; at: string };
}

/** ⚠️ WHO OPENED A TICKET AND WHEN, ONE PILL IN ITS HEADER (owner, 2026-12-30: "the pill must be: opened by ###, on ###";
 *  2026-12-31: "Just use 'by'", shorter):
 *  the name given, else the profile that opened it. On its card, its alert's notice and its Edit ticket form alike. */
export const openedPill = (o: { who: string; at: string }): string =>
  `${o.who ? `By ${o.who},` : "Opened"} on ${momentText(o.at)}`;

/** Who opened ticket `t` and when: null for a fault, or a ticket whose opening was never recorded. Pure. */
export function openedBy(t: FmTicket): { who: string; at: string; name: string } | null {
  const step = recordLife(t).ticket ? openingStep(t) : undefined;
  if (!step) return null;
  const name = stepWho(t, step);
  return { who: name || authorWords(step), at: step.at, name };
}

/** The latest of its status steps, as its parts: null while it is only a fault nobody moved. Pure. */
export function faultMove(t: FmTicket): FaultMove | null {
  const stage = stageOf(t);
  const ticket = recordLife(t).ticket;
  const by = openedBy(t);
  const said = (kind: FaultMove["kind"], word: string, at: string, who?: string): FaultMove =>
    ({ kind, word, at, ...(who ? { who } : {}), ...(ticket ? { stage } : {}), ...(by ? { opened: { who: by.who, at: by.at } } : {}), tone: stagePillClass(stage) });
  const steps = statusSteps(t);
  const last = steps[steps.length - 1];
  const help = standingHelp(t);
  if (help && helpIsLatest(t)) return said("help", `${NEED_HELP} requested`, help.at, help.by);
  if (!last) {
    if (t.resolvedAt && isTicketResolved(t)) return said("closed", "Done", t.resolvedAt);
    return stage === "ticket" ? said("opened", "Ticket Opened", t.openedAt) : null;
  }
  // closed: told as every Closed section tells it (faultConfirm.closedTold), the action's word and who
  if (isTicketResolved(last)) { const c = closedTold(t); return said("closed", c.word, last.at, c.who); }
  // a ticket's opener is one answer for the card and its form: the step that opened it (fmEngine.openingStep)
  const opening = last.status === "in_progress" && last.kind !== "reopened" ? openingStep(t) ?? last : last;
  const who = stepWho(t, opening) || authorWords(opening);
  if (last.kind === "reopened") return said("reopened", "Reopened", last.at, who);
  return last.status === "in_progress" ? said("opened", "Ticket Opened", last.at, who) : null;
}

/** What the card's state line says of the move: a ticket its stage ("Ticket in progress", "Resolved"), a reopening or a
 *  close its word; a Need help nothing (its who line says it, with when). Pure. */
export function moveState(m: FaultMove | null | undefined): { text: string; tone: string } | null {
  if (!m) return null;
  if (m.stage) return { text: STAGE_WORDS[m.stage].card, tone: m.tone };
  if (m.kind === "reopened" || m.kind === "closed") return { text: m.word, tone: m.tone };
  return null;
}

/** ⚠️ WHO MOVED IT, SAID ONCE (owner, 2026-11-05: "Opened by Fab & Jm", "By VESTA Agent", "Done by Wayan"): the move's
 *  word unless the card's state says it (`strip`: the state's words; a ticket's opening is "Opened" under its stage), who, and
 *  its moment unless the strip's time is that moment (`when`). null when nothing is left to say. Pure. */
export function moveWho(m: FaultMove | null | undefined, strip: readonly string[], when: string | undefined,
  stamp: (at: string) => string): string | null {
  if (!m) return null;
  const word = strip.includes(m.word) ? "" : m.kind === "opened" && m.stage && strip.includes(STAGE_WORDS[m.stage].card) ? "Opened" : m.word;
  const moment = stamp(m.at) === when ? "" : stamp(m.at);
  const head = word && m.who ? `${word} by ${m.who}` : m.who ? `By ${m.who}` : word;
  if (!head) return moment ? `On ${moment}` : null;
  return moment ? `${head}${m.who ? "," : ""} on ${moment}` : head;
}

/** "renamed by Owner" when the step says who (its profile's name today, roles.authorWords). */
const renamedBy = (u: FmTicketUpdate) => (authorWords(u) ? ` (renamed by ${authorWords(u)})` : "");

/** The name of the field, and of its line in the Status: one wording (StageForm, FaultForm, openerChanged). */
export const WHO_OPENED = "Opened By";
export const NOT_GIVEN = "Not Specified";

/** A correction of who opened a ticket, as its Status says it (owner, 2026-12-30). */
function openerChanged(c: FmWhoChange): string {
  const by = authorWords(c);
  return `${WHO_OPENED} changed from ${c.was || NOT_GIVEN} to ${c.who || NOT_GIVEN}${by ? ` (by ${by})` : ""}`;
}

/** One line of a record's Status: what happened, and when. */
export interface StoryStep {
  note: string; at: string;
  /** A correction of who opened it: said after VESTA's own Status of an alert too, which never tells it (cockpitCard.toldStory). */
  correction?: true;
}

/** ⚠️ A RECORD'S HISTORY IS ITS STATUS, NEVER ITS WORDS (owner, 2026-12-08: a ticket card listed "Improve Matter coverage
 *  … (31/10/2026 10:04)" and "Was: … (renamed by VESTA Agent, …)" under its details, lines its edit form never shows):
 *  every step's note, in time order — a person's ("On my way"), the VESTA Agent's line of what happened on Telegram
 *  ("Reminder sent to FM") —, and of its title changes only the LAST (owner, 2026-10-11: "only show the latest one"),
 *  said as the title it replaced, the old title alone (owner, 2026-12-18: the "Was: " before it was redundant; it read
 *  "Was: …" since review 26), since the title above already says what it is now; the
 *  agent's reading under a title a person wrote is "VESTA reads: …". Each with its moment: the card's folded Status
 *  (StatusFold) draws them line by line, newest last, as an alert's Status. The record's own words (its `note`, what
 *  its form's Details hold) are the card's words. One answer for every card of a record: the Tickets tab's, an open
 *  issue's, a watched or closed one's. Pure. */
/** A fault's note as its card says it: the VESTA Agent's without its "What to do" line (messages/announcements cardWords,
 *  owner 2026-12-18); a person's whole, whatever it starts with. Pure. */
export function ticketNote(t: Pick<FmTicket, "note" | "source">): string | undefined {
  return t.note !== undefined && agentOwned(t) ? cardWords(t.note) : t.note;
}

export function faultHistory(t: Pick<FmTicket, "updates" | "whoChanges">): StoryStep[] {
  const named = (t.whoChanges ?? []).map((c) => ({ at: c.at, note: openerChanged(c), correction: true as const }));
  if (!named.length) return stepsHistory(t);
  // among the steps by their moment (stable: a line whose time cannot be read stays first, as stepsInTimeOrder)
  const when = (s: StoryStep) => Date.parse(s.at) || 0;
  return [...stepsHistory(t), ...named].sort((a, b) => when(a) - when(b));
}

function stepsHistory(t: Pick<FmTicket, "updates">): StoryStep[] {
  const ups = stepsInTimeOrder(t);
  const titled = ups.map(titleOf);
  // ⚠️ A REOPENING THAT GIVES A NEW TITLE IS A RENAME TOO (review 31): it is a status step, and its `was` the title it
  // replaced — read as a status step only, "Was:" named the title two renames back
  const renamed = ups.map((u, i) => titled[i] ?? (u.kind === "reopened" && u.was && u.title ? u.title : undefined));
  const lastTitle = renamed.map((x) => x !== undefined).lastIndexOf(true);
  const out: StoryStep[] = [];
  const say = (note: string, at: string) => { if (note.trim()) out.push({ note: note.trim(), at }); };
  ups.forEach((u, i) => {
    if (titled[i] === undefined) {
      if (u.note) say(u.note, u.at);
      if (i === lastTitle) say(`${u.was}${renamedBy(u)}`, u.at);
      return;
    }
    if (i !== lastTitle) return;
    if (u.kind === "reading") {
      say(`VESTA reading: ${u.title}`, u.at);
      return;
    }
    // an old "Now: …" step names only the new title: what it replaced is the title step before it, when there is one
    const before = u.kind === "retitled" ? u.was : renamed.slice(0, i).filter((x) => x !== undefined).pop();
    // who renamed it, when the step says (a person's rename in the editor, the VESTA Agent's own) — review 29
    if (before) say(`${before}${renamedBy(u)}`, u.at);
  });
  return out;
}

/** A Status's lines as every card draws them (StatusFold): "<what happened> · <when>", its time alone when it is the
 *  day `day` (the problem's first day), else its day and time (dateText.statusMoment). Pure. */
export function storyLines(story: readonly StoryStep[], day?: string | number | Date | null): string[] {
  return story.map((s) => `${s.note} · ${statusMoment(s.at, day)}`);
}
