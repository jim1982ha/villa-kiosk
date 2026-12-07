// A link to one alert's card (owner, 2026-12-07): a Telegram message's "#288-P1" opens VESTA UI at `?issue=288`, the
// Cockpit on that card. What the address asks, and the address once it was taken, read by value (utils/issueLink).
import { ck, done } from "../consistency/check.mjs";
const { issueAsked, withoutIssueAsked, issueNotOpen } = await import("@/utils/issueLink");
const { cardOfIssue } = await import("@/config/cockpitCard");

console.log("  the alert an address asks for:");
ck("?issue=288 asks for alert 288, wherever VESTA UI is served and whatever else the address says",
   issueAsked("https://villa.localhost/?issue=288") === 288 && issueAsked("https://villa.localhost/index.html?view=pictures&issue=7") === 7
   && issueAsked("http://127.0.0.1:8099/?issue=%20288") === 288);
ck("  ...nothing else asks: no ?issue=, an empty one, a word, zero, a negative or a fraction, an address that is none",
   [issueAsked("https://v.localhost/"), issueAsked("https://v.localhost/?issue="), issueAsked("https://v.localhost/?issue=abc"),
    issueAsked("https://v.localhost/?issue=0"), issueAsked("https://v.localhost/?issue=-3"), issueAsked("https://v.localhost/?issue=2.5"),
    issueAsked("not an address")].every((n) => n === null));
ck("once taken, the address no longer asks; the rest of it (?view= too) kept",
   withoutIssueAsked("https://v.localhost/?issue=288") === "https://v.localhost/"
   && withoutIssueAsked("https://v.localhost/index.html?view=3d&issue=288#x") === "https://v.localhost/index.html?view=3d#x");
ck("its card: the one whose problem carries that alert's number",
   cardOfIssue({ lines: [{ alertNumber: 12 }, { alertNumber: 288 }] }, 288) && !cardOfIssue({ lines: [{}, { alertNumber: 28 }] }, 288));
ck("an alert with no open card is said so, by its number", issueNotOpen(288).startsWith("Alert #288 is no longer open"));

done("✅ a link opens its alert's card");
