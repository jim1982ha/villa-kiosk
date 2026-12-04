// The page coming back (src/utils/deviceWake.ts; owner 2026-12-05: "the connection is taking ages to come back"):
// one call per return, a wait that ends at the return, and a feed that reads again at once instead of after 5 s.
import { ck, done } from "../consistency/check.mjs";

const doc = new EventTarget(); doc.hidden = false;
const win = new EventTarget();
globalThis.document = doc;
globalThis.window = Object.assign(win, { location: { pathname: "/" } });
const W = await import("@/utils/deviceWake");
const { watchFeed } = await import("@/messages/feed");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const back = () => { doc.hidden = false; doc.dispatchEvent(new Event("visibilitychange")); win.dispatchEvent(new Event("focus")); };

let calls = 0;
const off = W.onWake(() => calls++);
back();
ck("one return (visible and focused together) is one call", calls === 1, calls);
doc.hidden = true; doc.dispatchEvent(new Event("visibilitychange"));
ck("going to the background is no return", calls === 1, calls);
await sleep(W.WAKE_BURST_MS + 50);
back();
ck("the next return is a call again", calls === 2, calls);
off();

const stop = new AbortController();
const t0 = Date.now();
const waiting = W.wakeablePause(60_000, stop.signal);
await sleep(W.WAKE_BURST_MS + 50);
back();
await waiting;
ck("a wait ends when the page comes back", Date.now() - t0 < 3000, Date.now() - t0);

// a feed whose read fails as the page comes back reads again at once, not after its 5 s pause
{
  const feedStop = new AbortController();
  const reads = [];
  let n = 0;
  const read = async () => {
    reads.push(Date.now());
    n++;
    if (n === 1) { await sleep(W.WAKE_BURST_MS + 50); back(); return null; }   // left dead in the background
    if (n === 2) { feedStop.abort(); return { items: [], last: 1, first: 1, kept: null, said: {} }; }
    return null;
  };
  const neverWait = (ms, s) => new Promise((r) => { const t = setTimeout(r, ms); s.addEventListener("abort", () => { clearTimeout(t); r(); }); });
  await watchFeed(read, () => {}, feedStop.signal, neverWait);
  ck("a feed read that failed as the page came back is read again at once", reads.length === 2 && reads[1] - reads[0] < W.WAKE_BURST_MS + 500,
     reads.map((r) => r - reads[0]));
}
done();
