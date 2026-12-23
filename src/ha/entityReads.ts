// src/ha/entityReads.ts
// WHICH DEVICES AN ANSWER WAS MADE FROM, so it is made again only when one of them reports.
//
// ⚠️ EVERY CARD WAS REBUILT AT EVERY DEVICE REPORT (owner, 2026-12-24: "that seems like a extremely bad way of handling
// the resources"): the villa's states come as one new object per batch of reports (entityStore), and whatever read
// that object was made again whole, 500 records' cards for a light switched on. A reader now takes the states through
// `entityReads`, which notes each device it looks at, and asks `reported` before making its answer again.

import type { HassEntity } from "@/types/ha.types";
import type { PushedChange } from "./entityStore";

type Entities = Record<string, HassEntity>;

/** The states as a reader is handed them (`seen`), and `ids`: each device it looked at, there or not. Listing which
 *  devices there are is no look: `reported` answers null when one was added or removed.
 *  `note`: where each look is also written (a part of the answer keeping its own list). */
export interface EntityReads { seen: Entities; ids: Set<string>; note: (also: Set<string> | null) => void }

export function entityReads(entities: Entities): EntityReads {
  const ids = new Set<string>();
  let also: Set<string> | null = null;
  const look = (k: string | symbol) => { if (typeof k === "string") { ids.add(k); also?.add(k); } };
  const seen = new Proxy(entities, {
    get: (t, k, r) => { look(k); return Reflect.get(t, k, r) as unknown; },
    has: (t, k) => { look(k); return Reflect.has(t, k); },
  });
  return { seen, ids, note: (s) => { also = s; } };
}

/** What kind of device it is, as the villa's system files it: what a profile may see is decided on it (auth/deviceAccess). */
const kindOf = (e: HassEntity | undefined) => e?.attributes?.device_class as unknown;

/** The devices whose state is another object between the states `from` and `now`: [] when nothing moved. Told by the
 *  store when one batch of reports made `now` from `from` (`change`: entityStore.pushedChange of `now`); else looked
 *  for, device by device (several batches drawn at once, a reconnect's read that changed some: the store keeps only
 *  the last batch). null when a device was added or removed, or is now filed as another kind: every reader looks at
 *  everything again. */
export function reported(from: Entities, now: Entities, change: PushedChange | undefined): readonly string[] | null {
  if (from === now) return [];
  let ids = change?.from === from ? change.ids : null;
  if (!ids) {
    const all = Object.keys(now);
    if (all.length !== Object.keys(from).length || all.some((id) => !(id in from))) return null;
    ids = all.filter((id) => from[id] !== now[id]);
  }
  // ⚠️ A BATCH OF REPORTS CAN BRING A DEVICE THE VILLA DID NOT HAVE (review, 2026-12-24: entityStore lays a new device's
  // first report like any other, and the cards that list a device's parts, or choose a record's card by which of its
  // devices the villa has, stayed as they were): told or looked for, a device added or gone is never "these moved"
  if (ids.some((id) => !(id in from) || !(id in now))) return null;
  return ids.some((id) => kindOf(from[id]) !== kindOf(now[id])) ? null : ids;
}
