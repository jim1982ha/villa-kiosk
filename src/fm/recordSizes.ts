// src/fm/recordSizes.ts
// How full each of VESTA's records is (owner, 2026-12-16 retro item 1: the Facility record hit its limit unseen). The
// add-on's proxy answers each record's size against its limit (GET /record-sizes, its table RECORDS); the Readiness
// page turns it into one check (readiness.recordsCheck). The same numbers are on the villa's sensor for the owner.

import { ingressPath } from "@/ha/ingress";
import { backendFetch } from "@/auth/sessionLost";

/** One record: its name in plain words, its size now and its limit in bytes, and how full it is in whole percent, as
 *  the add-on reads it (floored: 99.99% is 99), the one reading the villa's sensor shows too. `rolls`: past its ring the oldest go, so
 *  it never refuses for being full (VESTA's messages, the announcements, the conversations). */
export interface RecordSize {
  name: string;
  bytes: number;
  limit: number;
  percent: number;
  rolls: boolean;
}

/** The records of GET /record-sizes, or null for an answer that is not one. Pure. */
export function parseRecordSizes(body: unknown): RecordSize[] | null {
  const list = (body as { records?: unknown } | null)?.records;
  if (!Array.isArray(list)) return null;
  return list.flatMap((r): RecordSize[] => {
    const x = r as Partial<RecordSize> | null;
    return x && typeof x.name === "string" && typeof x.bytes === "number" && typeof x.limit === "number" && x.limit > 0
      && typeof x.percent === "number"
      ? [{ name: x.name, bytes: x.bytes, limit: x.limit, percent: x.percent, rolls: x.rolls === true }] : [];
  });
}

/** null = not read (an older add-on, a refusal, no answer): the Readiness page then has no records check at all. */
export async function fetchRecordSizes(): Promise<RecordSize[] | null> {
  try {
    const r = await backendFetch(ingressPath("record-sizes"), { credentials: "same-origin" });
    return r.ok ? parseRecordSizes(await r.json()) : null;
  } catch {
    return null;
  }
}
