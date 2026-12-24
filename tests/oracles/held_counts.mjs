// A reading carries how many tickets, Inbox messages and announcements the page holds (owner, 2026-12-24: "Each reading
// VESTA keeps also carries how many tickets and Inbox cards it holds"): each store says its count, the reading reads them.
import { ck, done } from "../consistency/check.mjs";
const { setHeld, heldCounts } = await import("@/utils/heldCounts");

ck("before any store has said its count, a reading carries none (never a made-up 0)", Object.keys(heldCounts()).length === 0, heldCounts());
setHeld("tickets", 3);
ck("a store's count is carried as soon as it is said, the others still absent",
  heldCounts().tickets === 3 && heldCounts().messages === undefined && heldCounts().announcements === undefined, heldCounts());
setHeld("messages", 5);
setHeld("announcements", 2);
setHeld("tickets", 4);
const now = heldCounts();
ck("each store's latest count is the one carried", now.tickets === 4 && now.messages === 5 && now.announcements === 2, now);
setHeld("messages", 0);
ck("a store emptied says 0", heldCounts().messages === 0, heldCounts());
ck("  ...and a reading already taken keeps the counts of its moment", now.messages === 5, now);
done("✅ a reading carries the page's counts of tickets, Inbox messages and announcements");
