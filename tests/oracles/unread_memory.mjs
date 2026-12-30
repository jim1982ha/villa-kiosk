// tests/oracles/unread_memory.mjs
// What a device remembers having read, over time, in the app's own provider under React (owner, 2026-12-30: "wrong
// numbers in the pills", 99+ notifications and all 95 reports unread again): the Cockpit opened before the messages
// came, a device that remembers nothing, and a message that comes later.
import { mountRoot } from "../consistency/fakedom.mjs";
import { pretendVilla, withinVilla } from "../consistency/villa.mjs";

const { React, render, act, unmount } = mountRoot();
globalThis.location ??= { search: "", href: "http://localhost/", pathname: "/", origin: "http://localhost", hash: "" };
globalThis.screen ??= { width: 390, height: 844 };
globalThis.document.querySelector ??= () => null;
globalThis.sessionStorage ??= globalThis.localStorage;
let failed = 0;
const ck = (what, ok, saw) => { console.log(`    ${ok ? "ok  " : "FAIL"}  ${what}${ok ? "" : `  →  ${JSON.stringify(saw)}`}`); if (!ok) failed++; };

const KEY = "villa-kiosk:messages-read";
const report = (seq) => ({ seq, at: `2026-10-0${seq}T08:00:00+00:00`, key: `note:r${seq}`, title: `Report ${seq}`, body: "Words", report: "weekly" });
/** The add-on's two feeds, each read answered when the check says so. */
const waiting = { "/announcements": [], "/vesta-messages": [] };
globalThis.fetch = (url) => {
  const feed = Object.keys(waiting).find((p) => String(url).includes(p));
  return feed ? new Promise((done) => waiting[feed].push(done)) : new Promise(() => {});
};
const answer = (feed, field, items, last) => act(async () => {
  waiting[feed].shift()({ ok: true, status: 200, headers: new Map(), json: async () => ({ [field]: items, last, first: 1, kept: [1, 2, 3].slice(0, last) }) });
  await new Promise((r) => setTimeout(r, 0));
});

const { useAnnouncements } = await import("@/messages/AnnouncementsContext");
let page = null, most = 0, atLoad = null;
const Probe = () => {
  page = useAnnouncements();
  most = Math.max(most, page.unread);
  // what the Inbox's pills take: the first draw that has every message (MessagesTab atOpening)
  if (page.complete && atLoad === null) atLoad = page.unreadReports;
  return null;
};
const world = await pretendVilla({ role: "owner" });
const open = async () => {
  most = 0; atLoad = null;
  waiting["/announcements"].length = 0; waiting["/vesta-messages"].length = 0;
  await render(await withinVilla({ ...world, messages: undefined }, React.createElement(Probe)));
};
const kept = () => JSON.parse(localStorage.getItem(KEY) ?? "[]").length;

await open();
await act(async () => page.opened());
await answer("/announcements", "announcements", [], 0);
await answer("/vesta-messages", "messages", [report(1), report(2)], 2);
ck("a device that remembers nothing starts from now: what was kept before is not unread", page.unreadReports === 0 && kept() === 2, [page.unreadReports, kept()]);
ck("  ...in no draw on the way, the Cockpit open while they load", most === 0 && atLoad === 0, [most, atLoad]);
await answer("/vesta-messages", "messages", [report(3)], 3);
ck("  ...the next report is unread, alone", page.unreadReports === 1, page.unreadReports);
await act(async () => page.opened());
ck("  ...and read once the Cockpit opens", page.unreadReports === 0 && kept() === 3, [page.unreadReports, kept()]);
await render(null);

localStorage.setItem(KEY, JSON.stringify(JSON.parse(localStorage.getItem(KEY)).slice(0, 2)));
await open();
await act(async () => page.opened());
ck("the Cockpit opened before the messages came forgets nothing", kept() === 2, kept());
await answer("/announcements", "announcements", [], 0);
await answer("/vesta-messages", "messages", [report(1), report(2), report(3)], 3);
ck("  ...and what then comes is read, as in a Cockpit opened over them", page.unreadReports === 0 && kept() === 3, [page.unreadReports, kept()]);
ck("  ...its pill saying the one that was new", atLoad === 1, atLoad);
await render(null);

localStorage.setItem(KEY, JSON.stringify(JSON.parse(localStorage.getItem(KEY)).slice(0, 2)));
await open();
let closed = null;
await act(async () => { closed = page.opened(); });
await act(async () => closed());
await answer("/announcements", "announcements", [], 0);
await answer("/vesta-messages", "messages", [report(1), report(2), report(3)], 3);
ck("opened and shut before they came, only the report not read yet is unread", page.unreadReports === 1, page.unreadReports);
await render(null);

localStorage.setItem(KEY, "[]");
await open();
await answer("/announcements", "announcements", [], 0);
await answer("/vesta-messages", "messages", [report(1)], 1);
ck("a device that had started with no message at all counts its first one", page.unreadReports === 1, page.unreadReports);
await unmount();
process.exit(failed ? 1 : 0);
