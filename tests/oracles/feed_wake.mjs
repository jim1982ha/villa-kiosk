// tests/oracles/feed_wake.mjs
// A page that comes back (a phone woken, a tab returned to) and its message feeds (messages/feed watchFeed, audit
// 2026-12-24): it asks the add-on what it missed, never the whole feed again, and the list it shows is the one a whole
// read would give: nothing new, the same list; one erased meanwhile is gone; one that came meanwhile is listed and
// never announced. It reads the whole feed again only when the add-on's store started again or the return's own read
// failed. Driven through the real reader (fetchAnnouncements) against an add-on that answers as supervisor-proxy's Feed.
import { ck, done } from "../consistency/check.mjs";

const doc = new EventTarget(); doc.hidden = false;
const win = new EventTarget();
globalThis.document = doc;
globalThis.window = Object.assign(win, { location: { pathname: "/", href: "http://kiosk/", origin: "http://kiosk" } });
// the page's clock, moved on while it sleeps (the timers stay real)
const realNow = Date.now.bind(Date); let slept = 0;
Date.now = () => realNow() + slept;

const { watchFeed } = await import("@/messages/feed");
const { fetchAnnouncements } = await import("@/messages/announcements");
const { feedAfter, NO_FEED } = await import("@/messages/AnnouncementsContext");
const W = await import("@/utils/deviceWake");
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

// ── the add-on: what it keeps, the last number given, and each read asked of it
const ann = (seq, title = `Message ${seq}`) => ({ seq, at: new Date(realNow() - (100 - seq) * 60_000).toISOString(), message: `<b>${title}</b>\nwords` });
const addOn = { items: [ann(1), ann(2), ann(3)], last: 3, asked: [], held: [], failNext: 0 };
globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
  const q = new URL(String(url), "http://kiosk").searchParams;
  addOn.asked.push(q.toString());
  if (addOn.failNext > 0) { addOn.failNext--; return reject(new TypeError("Failed to fetch")); }
  const after = q.has("after") ? Number(q.get("after")) : null;
  const answer = () => resolve(new Response(J({
    announcements: addOn.items.filter((a) => after === null || a.seq > after), last: addOn.last,
    first: addOn.items.length ? Math.min(...addOn.items.map((a) => a.seq)) : addOn.last + 1, kept: addOn.items.map((a) => a.seq),
  }), { status: 200, headers: { "Content-Type": "application/json" } }));
  const nothing = after !== null && !addOn.items.some((a) => a.seq > after) && addOn.last >= after;
  if (!nothing || q.get("wait") === "0") return answer();
  addOn.held.push(answer);                                  // held open until one comes, or the page ends it
  init.signal.addEventListener("abort", () => reject(new DOMException("ended", "AbortError")));
});
const comes = (a) => { addOn.items.push(a); addOn.last = a.seq; addOn.held.splice(0).forEach((answer) => answer()); };
const asks = () => { const got = addOn.asked.slice(); addOn.asked.length = 0; return got; };

// ── the page: what it lists, and how many times it announced something
let page = NO_FEED;
const listed = () => page.kept.map((a) => a.seq);
const announced = () => page.fresh?.n ?? 0;
const stop = new AbortController();
const shortPause = (ms, s) => new Promise((r) => { const t = setTimeout(r, 30); s.addEventListener("abort", () => { clearTimeout(t); r(); }); });
void watchFeed(fetchAnnouncements, (items, full, first, kept, _got, missed) => { page = feedAfter(page, items, full, first, kept, missed); },
  stop.signal, shortPause);
const sleeps = (ms) => { doc.hidden = true; doc.dispatchEvent(new Event("visibilitychange")); slept += ms; };
const back = async () => { doc.hidden = false; doc.dispatchEvent(new Event("visibilitychange")); win.dispatchEvent(new Event("focus")); await tick(); };

await tick();
ck("the page opens with one whole read, then waits for the next message", J(asks()) === J(["", "after=3"]) && J(listed()) === J([1, 2, 3]),
   [addOn.asked, listed()]);

// a return a moment after the wait began leaves it alone; one after it (3 s) ends it
sleeps(2000); await back();
ck("a return within 3 s of the wait's start asks nothing", asks().length === 0, addOn.asked);
sleeps(60 * 60_000); await back();
{
  const asked = asks();
  ck("a return with nothing new asks what came after the last, to be answered at once, never the whole feed",
     J(asked) === J(["after=3&wait=0", "after=3"]), asked);
  ck("  ...and the list is the one shown before, nothing announced", J(listed()) === J([1, 2, 3]) && announced() === 0, [listed(), announced()]);
}

// erased, and one that came, while the page slept
sleeps(60 * 60_000);
addOn.items = addOn.items.filter((a) => a.seq !== 2);
addOn.items.push(ann(4)); addOn.last = 4;
await back();
{
  const asked = asks();
  ck("a message erased while the page slept is gone at the return, one that came meanwhile is listed",
     J(listed()) === J([1, 3, 4]), listed());
  ck("  ...with no whole read", J(asked) === J(["after=3&wait=0", "after=4"]), asked);
  ck("  ...and what came while it slept is not announced (a ring from an hour ago is no notice)", announced() === 0, announced());
}
comes(ann(5));
await tick();
ck("a message that comes while the page is open is listed and announced, as ever", J(listed()) === J([1, 3, 4, 5]) && announced() === 1,
   [listed(), announced()]);
asks();

// everything the page holds was tidied away while it slept: the add-on's answer holds all it still keeps
sleeps(60 * 60_000);
addOn.items = [ann(10), ann(11)]; addOn.last = 11;
await back();
{
  const asked = asks();
  ck("a page holding only messages tidied away since lists what the add-on keeps now, without a whole read",
     J(listed()) === J([10, 11]) && J(asked) === J(["after=5&wait=0", "after=11"]) && announced() === 1, [listed(), asked, announced()]);
}

// the add-on's store started again (a reinstall): its numbers are below the page's
sleeps(60 * 60_000);
addOn.items = [ann(1, "After the reinstall")]; addOn.last = 1;
await back();
{
  const asked = asks();
  ck("an add-on that no longer knows the page's last number is read whole, once",
     J(asked) === J(["after=11&wait=0", "", "after=1"]), asked);
  ck("  ...and the page lists what it keeps now, nothing announced", J(listed()) === J([1]) && page.kept[0].title === "After the reinstall"
     && announced() === 1, [listed(), announced()]);
}

// the return's own read fails (the network still waking): the whole feed is read, as before
sleeps(60 * 60_000);
addOn.items.push(ann(2)); addOn.last = 2;
addOn.failNext = 1;
await back(); await tick(120);
{
  const asked = asks();
  ck("a return whose read fails is followed by one whole read", J(asked) === J(["after=1&wait=0", "", "after=2"]), asked);
  ck("  ...the list is the add-on's, nothing announced", J(listed()) === J([1, 2]) && announced() === 1, [listed(), announced()]);
}
stop.abort();
await tick(W.WAKE_BURST_MS);
done("✅ a page that comes back asks what it missed, and lists what a whole read would");
