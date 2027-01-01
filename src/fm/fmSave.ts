// src/fm/fmSave.ts
// A Facility write's result, and what a screen does with it — pure, so
// tests/oracles/fm_write_outcome.mjs drives it by value.

/**
 * What happened to one Facility write — returned by EVERY mutator, so a screen
 * can say it (round 13, 2.496.184). They all returned nothing: a guest was
 * told "that's been reported" and the report dialogs said "Saved" whatever
 * the add-on did.
 *   saved     — on the add-on.
 *   refused   — the add-on said no (the reason is in saveError); undone here.
 *   offline   — could not reach it; kept on this device and re-sent on the
 *               next refresh.
 *   unchanged — nothing to send.
 */
export type FmWriteResult = "saved" | "refused" | "offline" | "unchanged";

/**
 * What a Facility screen does with a write's result — THE one decision, for
 * every form and every button that saves (2.496.252). ⚠️ APPLIED BY THE
 * STORE, NOT BY EACH SCREEN (architecture review, 2026-10-19): every mutator
 * of FmDataContext returns this (run), so no form can skip it — the 2.496.252
 * defect was one that did. This function is internal to the store; a screen
 * reads `done` and `note` off what its mutator returned.
 *
 *   result — the write's own result, for the one screen that says "Saved"
 *            only when saved (useMonthlyDocument).
 *   done   — the form may empty or the dialog close: the change is saved, or
 *            it is QUEUED on this device and will be sent on its own (offline).
 *   note   — what to tell the person, or null.
 *   queued — kept on this device, to be sent on its own (offline).
 *
 * ⚠️ OFFLINE IS DONE, NOT "TRY AGAIN". An offline write stays on this device
 * and the next refresh re-sends it (mutate, syncedDocument), so the old words —
 * "nothing was sent… try again" — were false, and obeying them filed a SECOND
 * copy: a guest pressing Send again reported the same fault twice. And three
 * forms (Faults, Spend, Today) plus the schedule editor emptied themselves
 * whatever happened, so a REFUSED save threw away what the facility manager
 * had typed. Refused is the only result that keeps the form.
 */
export interface FmSaveOutcome { result: FmWriteResult; done: boolean; note: string | null; queued: boolean }
/** `once`: the write carried a single-use superadmin code, so one that did not land is never queued, whatever stopped it;
 *  its cause is the screen's own line (storeSave notDoneLine). */
export function fmSaveOutcome(r: FmWriteResult, once = false): FmSaveOutcome {
  if (once && r === "refused") return { result: r, done: false, note: "Save Failed. The entered data is retained in the form.", queued: false };
  if (r === "refused") return { result: r, done: false, note: "Save Failed: rejected by the server. The entered data is retained in the form.", queued: false };
  if (r === "offline") return { result: r, done: true, note: "Saved on this device. The record will be sent automatically once the server is available.", queued: true };
  return { result: r, done: true, note: null, queued: false };
}

/** What a screen says while work kept on this tablet waits for a profile that is not signed in and that the one signed in
 *  does not send (utils/syncedDocument heldAuthors; architecture review K, 2026-10-24: it was never said). */
export function heldLine(labels: string[]): string | null {
  if (!labels.length) return null;
  // a profile's name as it is written everywhere ("Facility Manager", capital M: owner, 2026-10-30), never lower-cased
  return `Entries by the ${labels.join(" and the ")} are pending on this device. They will be sent when an authorised user signs in on this device.`;
}

/** What this device says when a fault it changed had just been changed on another device, and a field both changed kept
 *  the other device's value (fmApi foldOthers `changedOnBoth`). */
export const CHANGED_ON_ANOTHER_DEVICE = "This fault was modified on another device.";

/** What this device says when a fault it changed had been removed on another device meanwhile: its step is not applied,
 *  and the fault stays removed (fmApi foldOthers `removedElsewhere`). */
export const REMOVED_ON_ANOTHER_DEVICE = "This fault was deleted on another device. The step was not saved.";

/** The same, for any kind of record (architecture review K, 2026-10-24: a cost or a schedule erased on the phone came
 *  back): "This cost was removed on another device, so this change was not saved." */
const RECORD_WORD: Record<string, string> = { tickets: "fault", costs: "cost", schedules: "task", completions: "completion",
  savedDocuments: "document" };
export function removedOnAnotherDevice(kinds: string[]): string {
  const ks = [...new Set(kinds)];
  if (ks.length === 1 && ks[0] === "tickets") return REMOVED_ON_ANOTHER_DEVICE;
  const words = ks.map((k) => RECORD_WORD[k] ?? "record");
  return ks.length === 1
    ? `This ${words[0]} was deleted on another device. The change was not saved.`
    : `Some records (${words.join(", ")}) were deleted on another device. The changes were not saved.`;
}

/**
 * The line a screen of the maintenance record shows INSTEAD of it while the record has not been read (FmDataContext
 * `ready`, `unreachable`): never an empty record shown as the villa's (architecture review H, 2026-10-23: unread on
 * opening, the Cockpit and every Facility tab showed no fault and said nothing). Null once read.
 */
export function fmRecordLine(s: { ready: boolean; unreachable: boolean }): string | null {
  if (s.ready) return null;
  return s.unreachable ? "Server not responding. Retrying." : "Loading maintenance records…";
}
