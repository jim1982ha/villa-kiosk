// src/messages/feed.ts
// A feed the add-on keeps for every page (supervisor-proxy.py Feed, review Q 4, 2026-10-28): a numbered list, read whole
// or after the page's last, the add-on holding a read open until the next one comes. ONE watch for every feed: the
// villa's announcements are its first kind (messages/announcements); the reports and VESTA's conversation (tickets
// 20-21 of "One inbox") bring only their address and how a record is read, so a tablet that slept recovers every
// list the same way.

import { lastWake, onWake, WAKE_BURST_MS } from "@/utils/deviceWake";
import { ingressPath } from "@/ha/ingress";
import { backendFetch } from "@/auth/sessionLost";

/** One read: the records, the last number given, the first still kept (a page drops what it holds below it), and
 *  every number still kept (a page drops what it holds that is not: one erased); null from an add-on before 2.496.581.
 *  `said`: what else the add-on answered beside them (the conversation's: whether VESTA runs). */
export interface FeedRead<T> { items: T[]; last: number; first: number; kept: number[] | null; said: Record<string, unknown> }

/** What a page holds that the add-on still keeps, after a read said `first` (the first number it keeps) and `kept`
 *  (every number it keeps; null from an older add-on: nothing more dropped). ⚠️ ONE RULE FOR EVERY FEED (architecture
 *  review, 2026-10-30): the announcements' and the conversation's readers each wrote it. Pure. */
export function stillKept<T extends { seq: number }>(held: readonly T[], first: number, kept: readonly number[] | null): T[] {
  return held.filter((h) => h.seq >= first && (kept === null || kept.includes(h.seq)));
}

/** A list's one order: by when each record came, oldest first, then by number. ⚠️ NEVER BY NUMBER ALONE (architecture
 *  review, 2026-10-30): a rewrite takes a new number, and a spoken question whose words VESTA wrote after a typed one
 *  dropped below it — the conversation's last line was the question, the dots ran on. Pure. */
export function byTime<T extends { at: string; seq: number }>(x: T, y: T): number {
  return (Date.parse(x.at) || 0) - (Date.parse(y.at) || 0) || x.seq - y.seq;
}

/** Pause before asking again when the add-on could not be reached. */
const RETRY_MS = 5_000;
/** A read the add-on holds open waits at most 25s (ANNOUNCEMENT_WAIT_S); one still open well after that is a
 *  connection a sleeping tablet left behind, given up so the next read can start. */
const READ_GIVE_UP_MS = 40_000;

/** A held read older than this when the page comes back is taken as dead (fetchFeed). */
const STALE_READ_MS = 3000;

/** One read of the feed at `path` (its records under `field`, each read by `parse`; one it cannot read left out); with
 *  `after`, only newer ones, the add-on waiting for one to come unless `atOnce` (a page that came back asks what it
 *  missed: supervisor-proxy _feed_handler `wait=0`). null = not reached. */
export async function fetchFeed<T>(path: string, field: string, parse: (raw: unknown) => T | null,
  after: number | null, stop: AbortSignal, atOnce = false): Promise<FeedRead<T> | null> {
  const ctl = new AbortController();
  const abort = () => ctl.abort();
  stop.addEventListener("abort", abort);
  const giveUp = setTimeout(abort, READ_GIVE_UP_MS);
  // ⚠️ A READ THE BACKGROUND LEFT DEAD (owner, 2026-12-05): a held read open when the phone put the page away lived
  // until its 40 s give-up. The page coming back ends one older than STALE_READ_MS; watchFeed reads again at once.
  const started = Date.now();
  const offWake = onWake(() => { if (Date.now() - started > STALE_READ_MS) abort(); });
  try {
    const r = await backendFetch(ingressPath(after === null ? path : `${path}?after=${after}${atOnce ? "&wait=0" : ""}`),
      { credentials: "same-origin", signal: ctl.signal });
    if (!r.ok) return null;
    const b = (await r.json()) as Record<string, unknown>;
    const raw = b[field];
    const items = Array.isArray(raw) ? raw.map(parse) : [];
    const last = typeof b.last === "number" ? b.last : 0;
    // an add-on before review Q round 2 does not say it: nothing is dropped
    const kept = Array.isArray(b.kept) && b.kept.every((n) => typeof n === "number") ? (b.kept as number[]) : null;
    return { items: items.filter((x): x is T => x !== null), last, first: typeof b.first === "number" ? b.first : 0, kept,
      said: b };
  } catch {
    return null;
  } finally {
    clearTimeout(giveUp);
    offWake();
    stop.removeEventListener("abort", abort);
  }
}

/** Reads the feed until `stop`, calling `onRead` with each read (and the read itself, for what else it said): `full` when it is everything the add-on keeps (the
 *  first read, after a pause, after the store started again), else what came after the last — what is NEW: what was
 *  kept before a full read never is (a page reloaded does not announce the last ring again), nor what a page that came
 *  back `missed` while it was away (a tablet waking up does not announce what came while it slept). `first`: the
 *  first number the add-on still keeps — what the page holds below it was tidied away; `kept`: every number it keeps
 *  (null: not said). `read` is a fetchFeed (a check passes its own).
 *  ⚠️ A PAGE THAT CAME BACK ASKS WHAT IT MISSED, NOT EVERYTHING (audit, 2026-12-24: every return read both message
 *  feeds whole again, 220 KB packed and 1.2 MB to read on the live villa, to learn nothing). Its read is `after` its
 *  last, answered at once (`atOnce`), and says like any other which numbers are still kept: one erased or tidied
 *  away meanwhile goes at the same moment as before, and so does what the add-on tells this profile of a record by
 *  the clock (a ring's photos, to a profile without cameras): its answer carries those records again, as told now,
 *  and each takes the place of the copy held. Read whole as ever: the first time, after a read that failed
 *  with no return to explain it, after the return's own read failed, and when the store started again. */
export async function watchFeed<T>(
  read: (after: number | null, stop: AbortSignal, atOnce?: boolean) => Promise<FeedRead<T> | null>,
  onRead: (items: T[], full: boolean, first: number, kept: number[] | null, got: FeedRead<T>, missed: boolean) => void,
  stop: AbortSignal,
  pause: (ms: number, stop: AbortSignal) => Promise<void>,
): Promise<void> {
  let last: number | null = null;
  const offWake = onWake(() => {});      // heard for the feed's life: lastWake knows when the page came back
  stop.addEventListener("abort", offWake);
  let retriedWake = lastWake();
  let cameBack = false;                  // the next read is the one a return asks for
  while (!stop.aborted) {
    const asked = Date.now();
    const missed = cameBack && last !== null;
    cameBack = false;
    const got = await read(last, stop, missed);
    if (stop.aborted) return;
    if (got === null && lastWake() >= asked - WAKE_BURST_MS && lastWake() !== retriedWake) {
      // the page came back while (or just before) this read failed: read again at once, once per return, asking what
      // came after the last it holds
      retriedWake = lastWake();
      cameBack = true;
      continue;
    }
    if (got === null) {
      // Not reached, or a read a sleeping tablet left open: what was kept meanwhile is not news now, and the next
      // read starts again from what is kept (a ring from an hour ago is never a notice).
      last = null;
      await pause(RETRY_MS, stop);
      continue;
    }
    if (last !== null && got.last < last) {
      // The add-on's store started again (a reinstall: its count went back): this read asked for what came after a
      // number it never reached, so it holds nothing; read it again whole, at once, as a new baseline.
      last = null;
      continue;
    }
    onRead(got.items, last === null, got.first, got.kept, got, missed);
    last = got.last;
  }
}
