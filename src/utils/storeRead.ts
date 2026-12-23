// src/utils/storeRead.ts
// ONE read of a store the add-on keeps whole (supervisor-proxy _store_get_handler): the Facility record and the
// villa's settings ask the same way, so a refresh with nothing new costs the same few bytes for both.
//
// ⚠️ THE WHOLE DOCUMENT CAME AGAIN AT EVERY REFRESH (audit, 2026-12-23: the Facility record, 850 KB, unpacked and read
// each time with nothing new in it; audit, 2026-12-24: the settings still did, their reader never sent the tag). The
// reader sends the tag of the answer it holds; the add-on says "unchanged" while it would give this profile the same
// copy, and the held one is it.

import { ingressPath } from "@/ha/ingress";
import { backendFetch } from "@/auth/sessionLost";

/** The tag of the answer a reader holds (supervisor-proxy HELD_HEADER), empty the first time. */
const HELD_HEADER = "X-VK-Held";

/** A reader of the store at `path`: each call gives what `parse` reads from the add-on's answer, or a copy of the
 *  answer held when the add-on says nothing changed; null when the add-on was not reached, or said "unchanged" about
 *  another copy than the one held (never a wrong document). An add-on that gives no tag is read whole each time. */
export function heldReader<T extends object>(path: string, parse: (body: Record<string, unknown>) => T):
  (signal?: AbortSignal) => Promise<T | null> {
  let last: { tag: string; got: T } | null = null;
  return async (signal) => {
    const held = last;
    try {
      const r = await backendFetch(ingressPath(path),
        { credentials: "same-origin", signal, headers: { [HELD_HEADER]: held?.tag ?? "" } });
      if (!r.ok) return null;
      const d = (await r.json()) as Record<string, unknown>;
      if (d.unchanged === true) return held && d.tag === held.tag ? { ...held.got } : null;
      const got = parse(d);
      last = typeof d.tag === "string" && d.tag ? { tag: d.tag, got } : null;      // an older add-on gives none
      return { ...got };
    } catch {
      return null;
    }
  };
}
