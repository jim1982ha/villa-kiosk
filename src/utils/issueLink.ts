// src/utils/issueLink.ts
// ⚠️ A LINK TO ONE CARD (owner, 2026-12-07): the "#288-P1" of a Telegram message is a link, `<VESTA UI>/?issue=288`,
// that opens the Cockpit on that alert's card, marked. The address says which alert (`?issue=`, the number its card's
// chip shows); VESTA UI opens on it once, then drops it from the address, so a reload is a plain opening.
// The installed app takes the link in the window already open (manifest `launch_handler`: focus-existing), handed
// over by the browser's launch queue (useIssueLink). Pure here: tests/oracles/issue_link.mjs reads each case by value.

/** The alert `href` asks for (`?issue=288`), or null: none, or not an alert number (a positive whole number). */
export function issueAsked(href: string): number | null {
  let raw: string | null;
  try { raw = new URL(href).searchParams.get("issue"); } catch { return null; }
  if (raw === null || !/^\d{1,9}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n > 0 ? n : null;
}

/** `href` without its `?issue=`: what the address says once the card is open (a reload opens VESTA UI plainly). The
 *  rest of the address kept, `?view=` too (deviceVerdict reads and drops that one). */
export function withoutIssueAsked(href: string): string {
  const u = new URL(href);
  u.searchParams.delete("issue");
  return u.toString();
}

/** The words said when the alert asked has no open card (closed since, or never one this profile sees). */
export const issueNotOpen = (n: number): string => `Alert #${n} is no longer open: it may be under Watch, Closed or Visits.`;

/** The words said when the alert asked is a ticket's: its one card is in the Tickets tab, never the Inbox's (owner,
 *  2026-12-14: a ticket lives in the Tickets tab alone). */
export const issueInTickets = (n: number): string => `Alert #${n} is a ticket: its card is in the Tickets tab.`;
