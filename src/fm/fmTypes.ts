// src/fm/fmTypes.ts
// The Facility Manager working set: maintenance schedules, their completions,
// cost entries and fault tickets — evidence a property-management contract
// dispute would accept: a preventive-maintenance schedule with a completion
// history, spend tracked against a monthly cap, and fault tickets with a
// time-to-resolution.
//
// Deliberately carries NO contract's own numbers: an earlier version of this
// module was modelled directly against one specific property-management
// agreement (its clause numbers, its maintenance intervals, its IDR cap) and
// shipped those as the default schedule/cap for every install — meaning a
// different villa, under a different contract, silently inherited terms that
// were never theirs. Every schedule, clause reference and cap here is now
// entirely operator-entered (Schedule tab / Spend tab), the same "no
// per-site value ships in the app" rule the rest of the config follows.
//
// Everything is stored in ONE document (see fmApi) rather than several: every
// write comes from one operator on one device, and an atomic whole-document
// replace is far easier to reason about than four stores that can disagree
// mid-edit.

// ⚠️ THE VOCABULARY IS ONE TABLE, SHARED WITH THE ADD-ON (2.496.245): a fault's
// statuses, a cost's categories and the record's collections live in
// rootfs/usr/share/vesta/fm-records.json, which supervisor-proxy.py reads to
// judge every write (_fm_record_errors). They were two literal copies, one per
// side. The literal union TYPES stay below — the compiler needs words — and
// tests/oracles/fm_records.mjs fails when they and the table part.
import FM_RECORDS from "../../rootfs/usr/share/vesta/fm-records.json" with { type: "json" };
import AGENT_CONTRACT from "../../rootfs/usr/share/vesta/agent-contract.json" with { type: "json" };
import type { Role } from "@/auth/roles";

/** Who last created or changed a record, when it was not a person
 *  (docs/agent-integration/PLAN.md F6). Set by the ADD-ON, never by this app:
 *  every record the VESTA Agent writes is stamped server-side, so the mark
 *  cannot be forgotten by the writer. Absent on a person's record. */
export interface FmProvenance {
  source?: "vesta_agent";       // the agreement's ticket.source (AGENT_SOURCE)
  /** ISO time of the agent's last change to this record. */
  updatedAt?: string;
}

/** A recurring obligation. `everyDays` is the contractual interval. */
export interface FmSchedule extends FmProvenance {
  id: string;
  title: string;
  /** Free-text clause reference, shown in the UI and the monthly recap. */
  clause?: string;
  everyDays: number;
  /** Optional binding so the task can highlight a room on the 3D map. */
  room?: string;
  /** Optional binding to a specific device. */
  entityId?: string;
  enabled: boolean;
  /** Set when this task was added from a named template rather than typed
   *  from scratch — kept so the UI can explain where it came from and a
   *  re-apply of the same template doesn't duplicate it. No templates ship
   *  with the app itself (see the removed DEFAULT_SCHEDULES — one specific
   *  property's contract clauses have no universal default for any other
   *  villa); this field exists for whatever an operator or a future
   *  per-install template feature sets. */
  builtinKey?: string;
  /** ISO timestamp of when the task was created. The fallback baseline for its
   *  first target date (see fmEngine.scheduleStatus): a task that has never
   *  been completed still needs a "due by" date to show, and the only honest
   *  anchor for that before anyone has done the work once is when the
   *  obligation itself started existing. Optional only because schedules
   *  created before this field existed don't have one — scheduleStatus falls
   *  back to "now" for those, which reads as "due in `everyDays`" rather than
   *  a wrong date. */
  createdAt?: string;
}

/** One performance of a scheduled task. */
export interface FmCompletion extends FmProvenance {
  id: string;
  /** The scheduled task this completes. Empty for work that answers a FAULT
   *  rather than a schedule — see ticketId. */
  scheduleId: string;
  /** The fault this work resolved, when the completion was logged from a
   *  ticket. Without it a fault and the work that fixed it are two unrelated
   *  records, and no report can say "this fault, fixed on this date, at this
   *  cost" — which is the sentence the evidence exists to support. */
  ticketId?: string;
  /** ISO timestamp of when the work was done (not when it was logged). */
  at: string;
  /** Who RECORDED it: the signed-in profile's label ("Facility Manager"), or the VESTA Agent (stamped by the Kiosk's
   *  proxy). A completion written before 2.496.428 from a fault, or before 2.496.623 from a schedule, may hold the typed
   *  name here instead — workedBy reads both. */
  by: string;
  /** The profile that recorded it (roles.authorStamp): its words are read from the role table, never from `by`. */
  role?: Role;
  /** Who DID the work, when a name was given: typed in the Kiosk ("Resolved by"), or the person a VESTA Agent
   *  completion is for. Absent: the recorder did it. Read through fmEngine.workedBy — the same two fields as a step's. */
  who?: string;
  note?: string;
  photoIds: string[];
  /** Set when logging the completion also recorded what it cost. */
  costId?: string;
}

/** A maintenance expense. "minor" counts against the monthly cap and is a
 *  shared direct expense; "major" is the Owner's and is excluded from the
 *  cap — whatever the underlying contract calls that split. */
export interface FmCost extends FmProvenance {
  id: string;
  at: string;
  /** The amount, in the install's own currency (FmTerms.currency, Home Assistant's own).
   *  ⚠️ THE NAME IS A STORED FIELD, NOT A CLAIM ABOUT THE CURRENCY: every
   *  install's Facility records carry `amountIdr`, so renaming it needs a
   *  migration of that data (the code-only names — the cap, the month's minor
   *  and major spend — lost their "Idr" in 2.496.163). */
  amountIdr: number;
  label: string;
  category: FmCostCategory;
  /** Free note — what the spend was actually for, beyond its one-line label.
   *  The same field faults have, for the same reason: the person reading this
   *  in six months is not the person who typed it. */
  note?: string;
  room?: string;
  entityId?: string;
  /** The device this spend is against, as text — the entity's display name at
   *  the time of entry when `entityId` resolved to a known device, or
   *  whatever the operator typed when it didn't (a spare part, a device not
   *  yet in Home Assistant). Denormalized on purpose: a device renamed or
   *  removed later must not turn this record's device column blank. */
  deviceLabel?: string;
  photoIds: string[];
}

export type FmTicketStatus = "open" | "in_progress" | "resolved";

/** A cost's category — see FmCost. */
export type FmCostCategory = "minor" | "major";

/** One recorded step in a fault's life — raised, picked up, resolved.
 *
 *  A status used to be a bare word with a timestamp: the record could say a
 *  fault moved to "in progress" but not who picked it up or what they found,
 *  and mean-time-to-resolution rested on exactly that. An update is the proof
 *  behind the transition, captured at the moment it happens rather than
 *  reconstructed afterwards. Everything but the timestamp and the status is
 *  optional — a dialog that BLOCKS progress until it is filled in gets
 *  satisfied with junk, or the fault is simply left where it is. */
export interface FmTicketUpdate {
  at: string;
  /** The status this update moved the fault TO. */
  status: FmTicketStatus;
  /** The words of who recorded it: the profile's label when stamped ("Facility Manager"), or "VESTA Agent". Shown
   *  through roles.authorWords, which reads `role` first. */
  by?: string;
  /** The profile that recorded it (roles.authorStamp, since 2.496.623). ⚠️ A STEP STORED ONLY ITS PROFILE'S WORDS
   *  before: a renamed profile left its old steps under the old name (architecture review round 8, 2026-10-30). */
  role?: Role;
  /** The name typed for who handles it or did the work ("Wayan / AC contractor"). */
  who?: string;
  note?: string;
  photoIds: string[];
  /** What this step is, said once in the agreement (agent-contract.json `ticketUpdate`) — none: a status step.
   *  ⚠️ NEVER READ FROM A NOTE'S FIRST WORDS (architecture review 26): the card guessed "Now: …" by its prefix. */
  kind?: FmTicketUpdateKind;
  /** noted: a line of what happened on Telegram ("Reminder sent to Facility Manager") — neither a status change nor a
   *  title (faultNotes.statusSteps leaves it out); its words are `note`, its time `at`. */
  /** The title the VESTA Agent gave the fault at this step (retitled, reading, reopened, raised). */
  title?: string;
  /** retitled: the title before. */
  was?: string;
  /** A person's close (kind "cleared") as "Not a problem while it lasts" (owner, 2026-11-02; the agreement's
   *  ticketUpdate): the VESTA Agent never reads it again while the problem lasts, and the device's live state of it is no
   *  open issue (attention.attentionOf). Back after it ended, the problem is new. */
  lasting?: true;
}

/** Who opened a ticket, corrected afterwards under the superadmin code (owner, 2026-12-30). The step keeps the name first
 *  given: a correction is added beside the steps, so two devices' changes merge as steps do, and a step is never
 *  rewritten. The latest of a step's corrections is the name shown (fmEngine.stepWho). */
export interface FmWhoChange {
  /** The step it corrects: its `at`. */
  of: string;
  /** The name now; "" when taken away. */
  who: string;
  /** The name before; "" when none was given. */
  was: string;
  at: string;
  by?: string;
  role?: Role;
}

export type FmTicketUpdateKind = "reopened" | "retitled" | "reading" | "noted" | "cleared" | "help";
/** The kinds that carry the status the fault already had and never change it (fmEngine.statusChanges), and the notes a
 *  close written before kinds existed said "nothing done" with — the agreement's, read by this app AND by the proxy's
 *  expiry of old closed faults (architecture review, 2026-10-15: the proxy kept its own copy, and it had drifted). */
export const NOT_STATUS_CHANGE_KINDS = AGENT_CONTRACT.ticketUpdate.notStatusChanges as readonly FmTicketUpdateKind[];
export const CLEARED_NOTES = AGENT_CONTRACT.ticketUpdate.clearedNotes as readonly string[];
export const CLEARED_NOTE_PREFIXES = AGENT_CONTRACT.ticketUpdate.clearedNotePrefixes as readonly string[];

/** Where the VESTA Agent made a fault from (FmTicket.origin), and the mark its records carry — from the agreement's
 *  `ticket` (agent-contract.json), the one place both apps read them (architecture review, 2026-10-15). */
export type FmTicketOrigin = "alert" | "night" | "chat";
export const AGENT_ORIGINS = AGENT_CONTRACT.ticket.origins as readonly FmTicketOrigin[];
export const AGENT_SOURCE = AGENT_CONTRACT.ticket.source as "vesta_agent";
/** How the VESTA Agent reads a fault again to close it (FmTicket.check): at every look, or at its nightly check only
 *  — the card's "Next check" (fm/faultTiming.nextCheck), from the agreement's `ticket.checks`. */
export type FmTicketCheck = "minutes" | "nightly";
export const AGENT_CHECKS = AGENT_CONTRACT.ticket.checks as readonly FmTicketCheck[];

/** What made a fault (FmTicket.raisedBy): a villa automation's entity id, or a skill's check (its id, its name). */
export interface FaultRaiser { automation?: string; skill?: string; check?: string; name?: string }

/** A fault raised against a device or room. */
export interface FmTicket extends FmProvenance {
  id: string;
  title: string;
  status: FmTicketStatus;
  openedAt: string;
  resolvedAt?: string;
  entityId?: string;
  /** See FmCost.deviceLabel — same reasoning, same denormalization. */
  deviceLabel?: string;
  room?: string;
  note?: string;
  photoIds: string[];
  /** Documents kept with the fault — the VESTA Agent's investigation report, attached when a person pressed "Create
   *  this fault" under it (owner, 2026-10-11). Served sandboxed at /fm-document/{id}; deleted with the fault, as its
   *  photos are (supervisor-proxy FM_EVIDENCE_KINDS). Absent on every fault made before. */
  documentIds?: string[];
  costId?: string;
  /** The number the VESTA Agent's messages give the alert this fault came from ("#5" in Telegram) — written by the
   *  Agent (0.12.195+), shown before the title (fmEngine.faultTitle) so the message and the card read as one problem
   *  (owner, 2026-10-14). Absent on a person's fault and on a night check's (no message numbers those). */
  alertNumber?: number;
  /** Its alert's priority ("P2"), kept current by the VESTA Agent: the label reads "#5-P2" as on Telegram (owner,
   *  2026-10-28). Absent where the Agent did not write it (older Agent, a night check's fault, a person's). */
  alertPriority?: string;
  /** Where the VESTA Agent made it from (0.12.198+): an alert, its nightly check, or a chat ("Create this fault") — the
   *  card's source icon (issueSource.faultSource). Absent on a person's fault and on the Agent's older ones. */
  origin?: FmTicketOrigin;
  /** How the VESTA Agent reads it again to close it (0.12.212+): its card's "Next check". Absent on a person's fault, a
   *  chat's, and the Agent's older ones until its repair tags them. */
  check?: FmTicketCheck;
  /** Its title with "{since}" where a duration goes, and the moment that duration counts from (0.12.215+): the card
   *  words it each time it is shown (fmEngine.faultTitle) — "offline for 129 h", written at 02:00, was a day old by
   *  evening (architecture review, 2026-10-15). Absent when the title holds no duration or a person retitled it. */
  titlePattern?: string;
  since?: string;
  /** When the VESTA Agent closes it if what it reported stays over (its alert desk's clear wait, owner 2026-10-21: a
   *  door locked at 14:38:50 still a fault at 14:45, nothing said why) — an ISO moment; absent while it still holds. */
  closesAt?: string;
  /** On an OPEN fault of a visit (the villa's presence automation): when the visit closes if nothing more is seen (the
   *  villa's record's closes_at), moved later at each step (owner, 2026-11-07): its pill says "monitoring until 06:40"
   *  in place of its next check. Set and taken away by the VESTA Agent. */
  monitoredUntil?: string;
  /** On an OPEN alert fault the VESTA Agent holds instead of asking anyone, because it is expected (a pump that runs
   *  only when people are in, silent while the villa is empty): why, in the Agent's words. On Watch, never counted,
   *  while the Agent is online (config/attention). Set and taken away by the VESTA Agent at its looks, as closesAt. */
  expected?: string;
  /** On a fault a PERSON closed (a Done on Telegram, a Close in the Cockpit): when the VESTA Agent reads it again to
   *  confirm the close (its alert desk's wait, owner 2026-10-23) — an ISO moment; absent once read, or on a fault nobody
   *  watches. The Overview lists it last among the open issues (fm/faultConfirm); it is resolved in every count. */
  confirmsBy?: string;
  /** On a fault the VESTA Agent closed and watches NOTHING after (a visit, which ends once: owner's drills, 2026-11-06):
   *  Closed at once, never "about to be watched" (fm/faultStanding). Taken away with its close. */
  notWatched?: boolean;
  /** What made it, written by the VESTA Agent (agent-contract.json ticket.fields.raisedBy): the villa automation of its
   *  alert, or the skill's check that found it. Its card's (?) pill says it (fm/faultOrigin). Absent on a person's
   *  fault, a chat's and an older one. */
  raisedBy?: FaultRaiser;
  /** Every status change, in order. Optional because faults raised before
   *  this existed have none — read it as "no steps recorded", never as an
   *  error. */
  updates?: FmTicketUpdate[];
  /** Corrections of who opened it: only added under the superadmin code (the add-on's _fm_renames_opener). */
  whoChanges?: FmWhoChange[];
  /** Set when a GUEST raised this rather than the owner or facility manager.
   *  Kept because it changes how the row should be read: a guest reports a
   *  symptom from inside the villa ("the aircon in bedroom 2 is noisy"), not
   *  a diagnosis, and whoever triages it should know that before acting. */
  reportedBy?: "guest";
}

/** A generated markdown document the operator chose to keep — the monthly
 *  recap (the Spend tab: its spend and the month's operations, one document) or a
 *  point-in-time readiness snapshot (ReadinessTab). Kept
 *  verbatim as generated (not recomputed live) so a saved document stays a
 *  point-in-time record even if the underlying schedules/costs/tickets
 *  change afterwards — the same reasoning the recap's own "Generate" button
 *  (an explicit action, not a live re-render) already follows. */
export interface FmSavedDocument extends FmProvenance {
  id: string;
  kind: "recap" | "readiness";
  /** The period the document is ABOUT ("2026-06"), not when it was saved. */
  month: string;
  markdown: string;
  generatedAt: string;
}

/** ⚠️ A RECAP SAVED BEFORE 2.496.274 IS STORED AS kind "report" (the tab was
 *  renamed: "report" is what the VESTA Agent sends), and a spend statement saved before 2.496.707 as kind "spend"
 *  (owner, 2026-11-05: the monthly recap and the spend statement are ONE document, in the Spend tab). Both are read as
 *  "recap" in fmApi.parseFmData, the one door every stored record comes in by, so the saved list keeps showing them
 *  and no screen ever meets an old word. */
export function recapKind(d: FmSavedDocument): FmSavedDocument {
  return ["report", "spend"].includes(d.kind as string) ? { ...d, kind: "recap" } : d;
}

export interface FmData {
  schedules: FmSchedule[];
  completions: FmCompletion[];
  costs: FmCost[];
  tickets: FmTicket[];
  savedDocuments: FmSavedDocument[];
}

/** One of the record's collections — each a list of records with an `id`. */
export type FmCollection = keyof FmData;
/** Every collection, in the table's order (fm-records.json) — the add-on's
 *  FM_RECORD_COLLECTIONS is held to the same table by tests/proxy-rules.py. */
export const FM_COLLECTIONS = FM_RECORDS.collections as readonly FmCollection[];

export const EMPTY_FM_DATA: FmData = {
  schedules: [], completions: [], costs: [], tickets: [], savedDocuments: [],
};

/** The maintenance contract's money rules, as the OWNER sets them — stored
 *  in the shared config (`fmContract`, so every device reads the same terms)
 *  and edited on the Spend tab. Before 2.496.225 these were code: a cap of 0
 *  and a currency of "" that nothing could set, the words "Minor"/"Major" and
 *  "Owner's account" typed in the report and three screens, and the 80 %
 *  warning inline in the engine — one contract's shape in a redistributable
 *  add-on (CLAUDE.md, the hard rule).
 *
 *  Stored EMPTY by default ("" and 0) and resolved by fmTerms(): an empty
 *  name reads as the generic word, a cap of 0 as "no cap", so a fresh install
 *  shows no invented number. The stored category ids stay "minor"/"major"
 *  (FmCost.category) — only their NAMES are the owner's. */
export interface FmContract {
  /** The monthly cap on MINOR spend, in the install's currency. 0 = no cap. */
  monthlyCap: number;
  /** Warn when the month reaches this share of the cap, in percent (0 → 80). */
  warnAtPercent: number;
}
// ⚠️ THE TWO CATEGORY NAMES ARE GONE (owner, 2026-10-14: "why is there a need to display both?"). The settings held a
// name for each category ("Minor", "Major" by default) as free text, and read like a choice of which one the cap
// applies to — it never was: the cap is always on minor spend. The categories are "Minor" and "Major" everywhere
// (COST_CATEGORY_NAMES); a name an older store still holds is simply not read.

// No contract (no cap, the default warning) is the villa setting's default: its row in villa-settings.json
// (config/villaSettings VILLA_DEFAULTS.fmContract).

/** The contract as every Facility screen, the engine and the report read it:
 *  names and threshold resolved, plus the currency Home Assistant is set to
 *  (Settings → System → General) — the app keeps no currency of its own. */
export interface FmTerms {
  /** The monthly cap on minor spend; 0 = none. */
  monthlyCap: number;
  currency: string;
  /** 0–1. */
  warnAt: number;
}

/** The warning's usual share of the cap, in % — also what its field shows when empty (ContractTermsEditor). */
export const WARN_DEFAULT_PERCENT = 80;

/** A usable "warn at" percentage (1–99), or null — so a blank or out-of-range
 *  value falls back to the default. One rule for the stored terms (fmTerms)
 *  and the Spend tab's editor, which restated it and read "8.5" as 85. */
export function validWarnPercent(v: unknown): number | null {
  const n = typeof v === "string" ? (v.trim() === "" ? NaN : Number(v.trim())) : Number(v);
  return Number.isFinite(n) && n >= 1 && n <= 99 ? n : null;
}

/** Resolve stored terms (any shape an older or hand-edited store may hold). */
export function fmTerms(contract: Partial<FmContract> | undefined, haCurrency: string | undefined): FmTerms {
  const c = contract ?? {};
  const cap = Number(c.monthlyCap);
  return {
    monthlyCap: Number.isFinite(cap) && cap > 0 ? cap : 0,
    currency: typeof haCurrency === "string" ? haCurrency.trim() : "",
    warnAt: (validWarnPercent(c.warnAtPercent) ?? WARN_DEFAULT_PERCENT) / 100,
  };
}

/** Terms with nothing configured — what a caller that has none passes. */
export const NO_FM_TERMS: FmTerms = fmTerms(undefined, undefined);

/** What each cost category is called, everywhere: the cap is on minor spend, major spend is outside it. */
export const COST_CATEGORY_NAMES: Readonly<Record<FmCostCategory, string>> = { minor: "Minor", major: "Major" };
