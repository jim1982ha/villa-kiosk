// src/utils/sameData.ts
// "Do these two say the same?", for plain data (records, lists, texts, numbers): by value, whatever objects hold it.
// What a reader that kept its last answer asks before making it again (config/cockpitIssues.cardsKept: the problems
// are listed anew at every push of the villa's states, and nearly always say what they said).

/** The same plain data: the same object, or lists and records whose every entry is the same data; a number that is
 *  not one (NaN) is the same as itself. Anything else (a function, a Set, a Date) only by being the same object. Pure. */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameData(x, b[i]));
  const pa = Object.getPrototypeOf(a) as unknown;
  if (Array.isArray(b) || pa !== Object.getPrototypeOf(b) || (pa !== Object.prototype && pa !== null)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length
    && ka.every((k) => k in b && sameData((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** `held` when `next` holds the same members IN THE SAME ORDER, else `next`: a set made again that says the same stays
 *  the object everything was built on (pages/Dashboard: the devices the map reports it draws).
 *  ⚠️ ITS ORDER IS PART OF WHAT IT SAYS (review, 2026-12-24): what is placed on the map is listed in this set's order
 *  (config/onTheMap), so the same devices reported in another order are another set. Pure. */
export function sameSet<T>(held: Set<T>, next: Set<T>): Set<T> {
  if (held === next || held.size !== next.size) return next;
  const was = held.values();
  for (const x of next) if (was.next().value !== x) return next;
  return held;
}
