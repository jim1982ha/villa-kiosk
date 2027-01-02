// src/fm/fmApi.ts
// Client for the Facility Manager store (/fm-data) and evidence photos
// (/fm-evidence), both served from the add-on's own /data volume — so the
// maintenance record is central and every device sees the same one, exactly
// like the shared device configuration and scenes.

import { ingressPath } from "@/ha/ingress";
import {
  EMPTY_FM_DATA, FM_COLLECTIONS, NOT_STATUS_CHANGE_KINDS,
  type FmCollection, type FmCompletion, type FmData, type FmSavedDocument, type FmTicket, type FmTicketUpdate, recapKind,
} from "./fmTypes";
import { backendFetch } from "@/auth/sessionLost";
import { heldReader } from "@/utils/storeRead";
import { sameData } from "@/utils/sameData";
import { refusalOf, storeSaveResult } from "@/utils/storeSave";
import { closeFiled, isTicketResolved, saysSomething, type FmRetention } from "./fmEngine";
import {
  keyBy, diffKeyed, applyKeyedMerging, keepItems, keyedDiffIsEmpty, mergeItem, mineWins, names,
  type FieldMerge, type KeyedDiff, type StoreFetch, type StoreSaveResult,
} from "@/utils/keyedSync";
import type { UnsentCopy, UnsentKeeper } from "@/utils/syncedDocument";
import { readString, removeStored, storedKeys, writeJson } from "@/utils/storedJson";

/** Narrow an arbitrary parsed value to FmData, dropping anything unrecognised.
 *  A store written by a newer app version must not be able to inject unknown
 *  shapes; a store written by an older one must not crash this one. */
function parseFmData(raw: unknown): FmData {
  if (!raw || typeof raw !== "object") return { ...EMPTY_FM_DATA };
  const b = raw as Record<string, unknown>;
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  return {
    schedules: arr(b.schedules),
    completions: arr(b.completions),
    costs: arr(b.costs),
    tickets: arr(b.tickets),
    // Absent on a store written before saved documents existed — defaults to
    // empty rather than dropping the field, same as every array above.
    savedDocuments: arr<FmSavedDocument>(b.savedDocuments).map(recapKind),
  };
}

/** Returns null on a transport failure so the caller can tell "server has
 *  nothing" from "couldn't reach it" — the latter must never overwrite local
 *  state or be shown as an empty maintenance record.
 *
 *  Also returns the revision and the RAW stored object: this store is edited
 *  by the owner AND the facility manager, frequently from different devices
 *  at the same time, so writes need optimistic concurrency and unknown-key
 *  carry-over exactly like the device-config store. See utils/keyedSync.ts. */
/** The server's retention windows, read beside the record (null: not said — an older add-on). */
export function parseRetention(raw: unknown): FmRetention | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const day = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  const clearedDays = day(r.clearedDays), repairedDays = day(r.repairedDays);
  if (clearedDays === null || repairedDays === null) return null;
  // an add-on before 2.496.449 does not say `recordsDays`: it kept completions and costs for ever (0)
  return { clearedDays, repairedDays, recordsDays: day(r.recordsDays) ?? 0 };
}

type FmFetch = StoreFetch<FmData> & { retention: FmRetention | null };

/** The Facility record as the add-on gives it to this profile; a refresh with nothing new gives the copy held
 *  (utils/storeRead heldReader, the one read the villa's settings use too). */
export const fetchFmData: (signal?: AbortSignal) => Promise<FmFetch | null> = heldReader("fm-data", (d) => ({
  doc: parseFmData(d.data),
  rev: typeof d.rev === "string" ? d.rev : "0",
  raw: d.data && typeof d.data === "object" ? (d.data as Record<string, unknown>) : {},
  retention: parseRetention(d.retention),
}));

/** A body smaller than this is sent as it is. */
const PACK_FROM = 32_000;
/** The next save goes unpacked: the one before, packed, was not understood or got no answer. */
let plainNext = false;

/** `text` gzipped, or null where it is not worth it or this browser cannot (iOS before 16.4). */
async function packed(text: string): Promise<ArrayBuffer | null> {
  if (plainNext || text.length < PACK_FROM || typeof CompressionStream === "undefined") return null;
  try {
    return await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
  } catch {
    return null;
  }
}

/** Whether an answer says the packed body could not be READ (a gateway on the way that spoiled it), as opposed to a
 *  record refused: the add-on's one line for a body that is no JSON, or an answer that is not the add-on's own. */
async function unreadable(r: Response): Promise<boolean> {
  if (r.status !== 400 && r.status !== 415) return false;
  const e = (await r.clone().json().catch(() => null)) as { error?: unknown } | null;
  return typeof e?.error !== "string" || e.error === "invalid JSON body";
}

/** PUT the record, packed where the browser can: a save sends the whole of it, 850 KB for one word changed, and on a
 *  slow connection that took longer than a push may (syncedDocument PUSH_DEADLINE_MS). Not understood: sent once more
 *  as it is (nothing was written, nor a single-use code spent: the add-on reads the body before anything else). */
async function putRecord(text: string, signal?: AbortSignal): Promise<Response> {
  const send = (body: BodyInit, headers: Record<string, string> = {}) => backendFetch(ingressPath("fm-data"), {
    method: "PUT", signal, credentials: "same-origin", headers: { "Content-Type": "application/json", ...headers }, body,
  });
  const small = await packed(text);
  plainNext = false;
  if (!small) return send(text);
  let r: Response;
  try {
    r = await send(small, { "Content-Encoding": "gzip" });
  } catch (e) {
    plainNext = true;
    throw e;
  }
  if (await unreadable(r)) return send(text);
  if (r.status >= 500) plainNext = true;
  return r;
}

/** Write the store. Owner and facility manager only (the server enforces it
 *  too).
 *
 *  `expectedRev` is the revision this write was computed against — the server
 *  rejects it with 409 if another device wrote in the gap, so a concurrent
 *  edit is rebased instead of silently overwritten. `carryOver` writes back
 *  keys this app version doesn't recognise, so an older client can't delete a
 *  newer one's field. This used to be a bare whole-document PUT with neither:
 *  the owner resolving a ticket on one device and the facility manager logging
 *  a completion on another would simply lose whichever landed first, with no
 *  error shown — on the records that evidence the property's maintenance. */
export async function saveFmData(
  data: FmData,
  expectedRev: string | null,
  carryOver: Record<string, unknown> = {},
  /** Single-use superadmin token, required by the server for any write that
   *  removes an evidence record (see auth/elevation.ts). Sent alongside the
   *  document, never inside it — it authorises this one request and is
   *  consumed by it, so it must not be stored. */
  elevation?: string,
  /** Aborts the request: the push it belongs to ran out of time (utils/syncedDocument PUSH_DEADLINE_MS). */
  signal?: AbortSignal,
): Promise<StoreSaveResult> {
  try {
    const merged = { ...carryOver, ...data };
    const r = await putRecord(JSON.stringify({
      data: merged,
      ...(expectedRev === null ? {} : { rev: expectedRev }),
      ...(elevation ? { elevation } : {}),
    }), signal);
    // The server's NO is an answer, with its reason, not a blip to retry: one reading for both stores (utils/storeSave).
    return await storeSaveResult(r);
  } catch {
    return { ok: false, conflict: false };
  }
}

// ── Per-item diff/merge for the FM document ──────────────────────────────
// Every FM collection is a list of records with their own `id`, so the shared
// keyed machinery applies directly — no bespoke merge logic here.
// The collections are the shared table's (fmTypes.FM_COLLECTIONS, read from
// fm-records.json — the same list the add-on judges writes by).

type FmDataDiff = Record<FmCollection, KeyedDiff<{ id: string }>>;

const keyFm = (d: FmData, k: FmCollection) =>
  keyBy(d[k] as { id: string }[], (r) => r.id);

/** A fault changed on two devices merges field by field (keyedSync mergeItem): its status goes with when it was
 *  resolved and the cost filed with it; its steps are append-only, by their whole content (a step has no id), and a
 *  status step of this device's is left out when the status kept the other device's (the record must read as one fault:
 *  fmEngine.recordLife takes the status from the last status step). The VESTA Agent writes the same faults. */
const NOT_A_STATUS_STEP: ReadonlySet<string> = new Set(NOT_STATUS_CHANGE_KINDS);
const TICKET_FIELDS: FieldMerge = {
  groups: [["status", "resolvedAt", "costId"]],
  lists: {
    whoChanges: { id: (c) => JSON.stringify(c) },
    updates: {
      id: (u) => JSON.stringify(u),
      dropMine: (u, clashed) => clashed.has("status") && !NOT_A_STATUS_STEP.has((u as FmTicketUpdate).kind ?? ""),
    },
  },
};
export const mergeTicket = (was: FmTicket, mine: FmTicket, theirs: FmTicket) => mergeItem(was, mine, theirs, TICKET_FIELDS);

/** Every record keeps its `was` (what this device changed it from): a record removed on another device meanwhile stays
 *  removed, whatever its kind (keyedSync removedElsewhere). Only a fault merges field by field; every other record is
 *  replaced whole. ⚠️ FAULTS ONLY TO 2.496.516 (architecture review K): a cost or a schedule erased on the phone came
 *  back, everywhere, when a tablet that had edited it offline caught up. */
export function diffFmData(base: FmData, next: FmData): FmDataDiff {
  const out = {} as FmDataDiff;
  for (const k of FM_COLLECTIONS) out[k] = diffKeyed(keyFm(base, k), keyFm(next, k), true);
  return out;
}

/** ⚠️ A RECORD READ AGAIN THAT SAYS THE SAME IS THE RECORD HELD (the runtime scan, 2026-12-24: the Agent's save of one
 *  fault brought the whole record as new objects, and every card of every record was made again, 190 ms at 485 records
 *  for one step added). `fresh` as the add-on gave it, each of its records that says what `held`'s record of that id
 *  says being that one, the same object: what is built per record (its card: config/cockpitIssues.cardsKept) is built
 *  again only for a record that changed. The lists and their order are `fresh`'s. Pure. */
export function keepSameRecords(held: FmData, fresh: FmData): FmData {
  const out = { ...fresh } as Record<string, unknown>;
  for (const k of FM_COLLECTIONS) {
    const was = new Map((held[k] as { id: string }[]).map((r) => [r.id, r]));
    out[k] = (fresh[k] as { id: string }[]).map((r) => { const h = was.get(r.id); return h !== undefined && sameData(h, r) ? h : r; });
  }
  return out as unknown as FmData;
}

export function fmDiffIsEmpty(diff: FmDataDiff): boolean {
  return FM_COLLECTIONS.every((k) => keyedDiffIsEmpty(diff[k]));
}

/** The completions in `diff` of a close that came second: in `store`, the record as the other devices left it, the fault
 *  was closed since this device read it, by a close that is not this device's own, and its work is filed.
 *  ⚠️ A CLOSE COUNTS ONCE (architecture review, 2027-01-02): Done pressed on two devices kept the first close (mergeTicket)
 *  and both completions, the work listed and counted twice. One that says something a person typed or attached stays
 *  (fmEngine.saysSomething). ⚠️ A CLOSE THIS DEVICE KNEW IS NOT A SECOND ONE (release review, 2027-01-02): a ticket it
 *  reopened and closed again while out of reach lost the work of that new close. */
function secondCloses(diff: FmDataDiff, store: FmData): ReadonlySet<string> {
  return new Set(Object.values(diff.completions.set).filter((r) => {
    const c = r as FmCompletion, id = c.ticketId;
    if (!id || (diff.completions.was && c.id in diff.completions.was) || saysSomething(c) || !names(diff.tickets, id)) return false;
    const theirs = store.tickets.find((t) => t.id === id), was = diff.tickets.was?.[id] as FmTicket | undefined;
    if (!theirs || !isTicketResolved(theirs) || (was && isTicketResolved(was) && was.resolvedAt === theirs.resolvedAt)) return false;
    // its close is the step of the same moment: in the store's history, it is this one that counted
    return !(theirs.updates ?? []).some((u) => u.at === c.at && u.status === "resolved") && closeFiled(store.completions, theirs);
  }).map((c) => c.id));
}

/** Replay one device's changes onto the server's freshest copy. A fault `target` holds changed since the copy the
 *  change was made against is merged field by field, `target`'s value kept on a field both changed (mergeTicket); the
 *  completion of a close that came second goes with it (secondCloses). */
export function applyFmDiff(target: FmData, sent: FmDataDiff): FmData {
  const second = secondCloses(sent, target);
  const diff = second.size === 0 ? sent : keepItems(sent, (part, id, _item, deleted) => part !== "completions" || deleted || !second.has(id));
  const out = { ...target } as Record<string, unknown>;
  for (const k of FM_COLLECTIONS) {
    out[k] = Object.values(k === "tickets"
      ? applyKeyedMerging(keyFm(target, k), diff[k], (was, mine, theirs) =>
        mergeTicket(was as FmTicket, mine as FmTicket, theirs as FmTicket).item)
      : applyKeyedMerging(keyFm(target, k), diff[k], (_was, mine) => mine));
  }
  return out as unknown as FmData;
}

/** `doc` with every correction of who opened a ticket that `store` holds. ⚠️ ONCE STORED, A CORRECTION IS NEVER TAKEN BACK
 *  (release review, 2026-12-30): one whose save landed and whose answer was lost was undone on the screen, then taken
 *  back from the store by the next save of anything, which has no superadmin code: refused, and that save's own work
 *  undone. So it stays in the store (applyToStore) and comes back on the screen (foldOthers `next`). */
function withCorrections(doc: FmData, store: FmData): FmData {
  const held = new Map(store.tickets.filter((t) => t.whoChanges?.length).map((t) => [t.id, t.whoChanges!]));
  if (held.size === 0) return doc;
  let changed = false;
  const tickets = doc.tickets.map((t) => {
    const theirs = held.get(t.id);
    if (!theirs) return t;
    const had = new Set(theirs.map((c) => JSON.stringify(c)));
    const mine = (t.whoChanges ?? []).filter((c) => !had.has(JSON.stringify(c)));
    if (mine.length + theirs.length === (t.whoChanges ?? []).length) return t;
    changed = true;
    return { ...t, whoChanges: [...theirs, ...mine] };
  });
  return changed ? { ...doc, tickets } : doc;
}

/** applyFmDiff onto the STORE's copy (the sync machine's): what it holds that no save may take away stays. */
export const applyToStore = (store: FmData, diff: FmDataDiff): FmData => withCorrections(applyFmDiff(store, diff), store);

/** What a push that landed brings to the screen: the other devices' changes (`others`, utils/syncedDocument) laid on
 *  the screen as it is NOW, under every record this device has changed itself since `synced` (keyedSync mineWins, the
 *  config store's rule too), except a fault: changed on both sides it is merged field by field, as the push merged it
 *  in the store (mergeTicket), and `changedOnBoth` names it when a field both changed kept the other device's value.
 *  FmDataContext mutate says it. */
export function foldOthers(screen: FmData, pushed: { synced: FmData; others: FmDataDiff; next?: FmData }): {
  doc: FmData; changedOnBoth: string[];
  /** Records this device changed that another device removed meanwhile, with their kind: they stay removed (keyedSync
   *  removedElsewhere). */
  removedElsewhere: { kind: FmCollection; id: string }[];
} {
  const mine = diffFmData(pushed.synced, screen);
  const removedElsewhere = FM_COLLECTIONS.flatMap((k) => pushed.others[k].del
    .filter((id) => !!mine[k].was && id in mine[k].was!).map((id) => ({ kind: k, id })));
  const was = keyFm(pushed.synced, "tickets"), now = keyFm(screen, "tickets");
  const merged: Record<string, FmTicket> = {};
  const changedOnBoth: string[] = [];
  for (const [id, theirs] of Object.entries(pushed.others.tickets.set)) {
    if (!names(mine.tickets, id) || !(id in was) || !(id in now)) continue;
    const r = mergeTicket(was[id] as FmTicket, now[id] as FmTicket, theirs as FmTicket);
    merged[id] = r.item;
    if (r.clashed.length > 0) changedOnBoth.push(id);
  }
  const laid = applyFmDiff(screen, mineWins(pushed.others, mine));
  // ...and the completion of a close of its own that came second leaves the screen, as the push left it out of the store
  const second = secondCloses(mine, applyFmDiff(pushed.synced, pushed.others));
  const doc = { ...laid, tickets: laid.tickets.map((t) => merged[t.id] ?? t), completions: laid.completions.filter((c) => !second.has(c.id)) };
  return { doc: pushed.next ? withCorrections(doc, pushed.next) : doc, changedOnBoth, removedElsewhere };
}

// ── This device's unsent Facility work, kept across a reload ────────────
// ⚠️ "SAVED ON THIS DEVICE" WAS THE PAGE'S MEMORY (architecture review i_k3, 2026-10-23): a fault reported, or work
// logged, while the add-on could not be reached was told "it will be sent automatically", and the 04:00 reload, iOS
// dropping the tab or a pull to refresh lost it, nothing said. Kept here (utils/syncedDocument spec.keep) from the moment
// it is handed to a push until the add-on has it; read back when the store starts, and sent by the first refresh onto the
// store's fresh copy, item by item: a fault changed meanwhile on another device is merged field by field (mergeTicket),
// so an older copy here never overwrites a newer value there.
//
// Only the change and the records it touches as the add-on last held them (`was` for a fault's merge, a removed record's
// id): never the whole record, which is the add-on's. Photos and documents are not in it: a photo is uploaded on its own
// before the fault or the work that names it (uploadEvidence; with the add-on out of reach it fails there, said by the
// form), so what is kept names only photos the add-on already holds.
//
// ⚠️ FM_UNSENT_FORMAT goes up whenever the record's shape or the change's shape (FmDataDiff) changes: a copy written in
// another format is dropped, never replayed blindly. Storage refused (private mode, full): nothing is kept, as before.

// ⚠️ ONE COPY PER PROFILE (architecture review J, 2026-10-23): one per tablet was shown to, and sent as, whoever signed
// in next (utils/syncedDocument spec.author). The single copy written before (FM_UNSENT_KEY itself) cannot tell whose
// it was: it is dropped, once, never replayed.
export const FM_UNSENT_KEY = "villa-kiosk:fm-unsent";
export const FM_UNSENT_FORMAT = 1;
/** Where one profile's unsent Facility work is kept. */
export const fmUnsentKey = (author: string) => `${FM_UNSENT_KEY}:${author}`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isRecordMap = (v: unknown) => isObj(v) && Object.entries(v).every(([id, r]) => isObj(r) && r.id === id);

/** A stored change, if it is one: every collection's set (records under their own id), removed ids and `was`. */
function parseFmDiff(raw: unknown): FmDataDiff | null {
  if (!isObj(raw)) return null;
  const out = {} as FmDataDiff;
  for (const k of FM_COLLECTIONS) {
    const d = raw[k];
    if (!isObj(d) || !isRecordMap(d.set) || !Array.isArray(d.del) || !d.del.every((id) => typeof id === "string")) return null;
    if (d.was !== undefined && !isRecordMap(d.was)) return null;
    out[k] = { set: d.set as Record<string, { id: string }>, del: d.del as string[],
      ...(d.was !== undefined ? { was: d.was as Record<string, { id: string }> } : {}) };
  }
  return out;
}

/** The records of `baseline` the change touches (changed, removed, or merged against): what a replay needs of it. */
function touchedBy(baseline: FmData, unsent: FmDataDiff): FmData {
  const out = { ...EMPTY_FM_DATA } as Record<string, unknown>;
  for (const k of FM_COLLECTIONS) {
    const d = unsent[k];
    const ids = new Set([...Object.keys(d.set), ...d.del, ...Object.keys(d.was ?? {})]);
    out[k] = (baseline[k] as { id: string }[]).filter((r) => ids.has(r.id));
  }
  return out as unknown as FmData;
}

/** The Facility store's keeper (FmDataContext). */
export const fmUnsentKeeper: UnsentKeeper<FmData, FmDataDiff> = {
  load: (author): UnsentCopy<FmData, FmDataDiff> | null => {
    removeStored(FM_UNSENT_KEY);   // the single copy of before: whose, unknown
    const key = fmUnsentKey(author);
    const text = readString(key);
    if (text === null) return null;
    let raw: unknown = null;
    try { raw = JSON.parse(text); } catch { /* not JSON: dropped below */ }
    const unsent = isObj(raw) && raw.v === FM_UNSENT_FORMAT ? parseFmDiff(raw.unsent) : null;
    if (!isObj(raw) || unsent === null || !isObj(raw.baseline)) {
      removeStored(key);   // another format, or not one at all: dropped, never replayed
      return null;
    }
    return { baseline: parseFmData(raw.baseline), unsent };
  },
  save: (author, copy) => {
    if (copy === null) removeStored(fmUnsentKey(author));
    else writeJson(fmUnsentKey(author), { v: FM_UNSENT_FORMAT, baseline: touchedBy(copy.baseline, copy.unsent), unsent: copy.unsent });
  },
  authors: () => storedKeys().filter((k) => k.startsWith(`${FM_UNSENT_KEY}:`)).map((k) => k.slice(FM_UNSENT_KEY.length + 1)),
};

/** Short, URL-safe, collision-resistant enough for one villa's records. */
export function fmId(prefix = ""): string {
  const rand = typeof crypto?.randomUUID === "function"
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `${prefix}${Date.now().toString(36)}${rand}`;
}

/** Longest edge, in pixels, an evidence photo is downscaled to before upload.
 *  Enough to read a serial number or see a stain; small enough that a year of
 *  evidence is tens of megabytes, and comfortably inside the Supervisor's
 *  ingress body cap (which a raw modern phone photo would blow straight past). */
const EVIDENCE_MAX_EDGE = 1600;
const EVIDENCE_QUALITY = 0.8;

/** Downscale + re-encode a captured image to a modest JPEG.
 *  Done on the CLIENT deliberately: it keeps the upload small on a villa's
 *  patchy uplink, and means the add-on never has to carry an image library. */
async function downscaleToJpeg(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, EVIDENCE_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Photo processing failed on this device.");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const blob = await new Promise<Blob | null>((res) =>
    canvas.toBlob(res, "image/jpeg", EVIDENCE_QUALITY));
  if (!blob) throw new Error("Photo processing failed on this device.");
  return blob;
}

/** Downscale, upload, and return the id to store on the completion/ticket.
 *  Throws with a message safe to show the operator. */
export async function uploadEvidence(file: Blob): Promise<string> {
  const jpeg = await downscaleToJpeg(file);
  const id = fmId("ph");
  const r = await backendFetch(`${ingressPath("fm-evidence")}?id=${encodeURIComponent(id)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "image/jpeg" },
    body: jpeg,
  });
  if (!r.ok) {
    // the add-on's own reason, never one guessed from the status (utils/storeSave refusalOf)
    const why = await refusalOf(r);
    throw new Error(why ? `Photo rejected by the server: ${why}` : `Upload failed (HTTP ${r.status}).`);
  }
  return id;
}

/** URL for displaying a stored evidence photo. */
export function evidenceUrl(photoId: string): string {
  return `${ingressPath("fm-evidence")}/${encodeURIComponent(photoId)}`;
}

/** URL for opening a fault's document (an investigation report): served sandboxed by the add-on, nothing fetched. */
export function documentUrl(documentId: string): string {
  return ingressPath(`fm-document/${encodeURIComponent(documentId)}`);
}
