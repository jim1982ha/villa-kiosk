// The model's download says how far it is, and gives up on a transfer that stopped, whatever the server announced
// (audit, 2026-12-23: a compressed model has no Content-Length, and lost both). utils/fetchProgress.readWithProgress.
import assert from "node:assert/strict";
import { test } from "node:test";
const { readWithProgress } = await import("@/utils/fetchProgress");

const part = (n, v) => new Uint8Array(n).fill(v);
const answer = (parts, headers = {}, end = true) => new Response(new ReadableStream({
  start(c) { for (const p of parts) c.enqueue(p); if (end) c.close(); },
}), { headers });
const whole = [part(400, 1), part(400, 2), part(200, 3)];
const bytes = (buf) => [...new Uint8Array(buf)];
const expected = whole.flatMap((p) => [...p]);

test("with no length announced, the size the add-on said gives the percentage", async () => {
  const seen = [];
  const got = await readWithProgress(answer(whole), (f) => seen.push(f), 1000, undefined, 1000);
  assert.deepEqual(seen, [0.4, 0.8, 1]);
  assert.deepEqual(bytes(got), expected);
});

test("a compressed length is not taken for the model's size", async () => {
  const seen = [];
  await readWithProgress(answer(whole, { "Content-Length": "500" }), (f) => seen.push(f), 1000, undefined, 1000);
  assert.deepEqual(seen, [0.4, 0.8, 1]);
});

test("a transfer that stops moving ends with an error, its size known or not", async () => {
  for (const size of [1000, null]) {
    await assert.rejects(readWithProgress(answer([part(400, 1)], {}, false), () => {}, 30, undefined, size), /stalled/);
  }
});

test("a wrong or unknown size still gives the whole file, exactly", async () => {
  for (const size of [300, 5000, null]) {
    const got = await readWithProgress(answer(whole), () => {}, 1000, undefined, size);
    assert.deepEqual(bytes(got), expected);
  }
});

// ── A download cut halfway continues where it stopped (owner, 2026-12-28: "a page closed or refreshed halfway continues
// where it stopped instead of starting again from zero... never mix two versions of the villa") ──────────────────────
const { fetchModelWithRetry } = await import("@/utils/fetchProgress");
const { openPart, purgeParts, partsAllowed, PART_BYTES, PART_MS, STORE_ANSWER_MS } = await import("@/utils/modelPart");

const SIZE = 1000;
const file = (seed) => Uint8Array.from({ length: SIZE }, (_, i) => (i * 7 + seed) % 251);
const OLD = { version: "a1-3e8", bytes: file(1) }, NEW = { version: "a2-3e8", bytes: file(2) };
const address = (f, base = "/") => `http://villa${base}model/villa.glb?v=${f.version}`;

/** A device's store, as the browser's: what is written stays from one page to the next. */
function device() {
  const kept = new Map();
  return {
    kept,
    ready: async () => {},
    read: async (key) => {
      for (const k of kept.keys()) if (JSON.parse(k)[0] !== key) kept.delete(k);
      return [...kept].map(([k, v]) => [JSON.parse(k)[1], v]).sort((a, b) => a[0] - b[0]);
    },
    add: async (key, offset, bytes) => { kept.set(JSON.stringify([key, offset]), bytes.slice().buffer); },
    clear: async () => { kept.clear(); },
  };
}

/** The add-on: serves the file it holds NOW whatever ?v= says, as nginx does; compressed answers have a weak ETag; a
 *  broken stream errors, or ends as if whole (what the villa's system's gateways do). `cuts`: after how many bytes each
 *  answer breaks, in turn. */
function addon(holds, { cuts = [], quietCut = false, ranges = true } = {}) {
  const asked = [];
  const a = { holds, asked };
  globalThis.fetch = async (input, init = {}) => {
    const range = init.headers?.Range, path = new URL(input).pathname;
    asked.push({ path, range });
    const etag = `"${a.holds.version}"`;
    const partial = ranges && range && path.includes("/model-rest/") && init.headers["If-Range"] === etag;
    const from = partial ? Number(/bytes=(\d+)-/.exec(range)[1]) : 0;
    const body = a.holds.bytes.slice(from), cut = cuts.shift();
    return new Response(new ReadableStream({
      async start(c) {
        const upTo = Math.min(cut ?? Infinity, body.length);
        for (let i = 0; i < upTo; i += 100) c.enqueue(body.slice(i, Math.min(i + 100, upTo)));
        if (upTo === body.length || quietCut) return c.close();
        await new Promise((r) => setTimeout(r, 5));   // what came is read before the break is
        c.error(new TypeError("cut"));
      },
    }), {
      status: partial ? 206 : 200,
      headers: { ETag: partial ? etag : `W/${etag}`, ...(partial ? { "Content-Range": `bytes ${from}-${SIZE - 1}/${SIZE}` } : {}) },
    });
  };
  return a;
}
const page = (f, store, seen = []) => fetchModelWithRetry(address(f), (p) => seen.push(p), undefined, undefined, SIZE,
  (key, size) => openPart(key, size, store));
/** A page that received `n` bytes of `f`, then was closed. */
async function closedAfter(f, n, store) {
  const part = await openPart(address(f), SIZE, store);
  part.bytes.set(f.bytes.subarray(0, n));
  part.length = n;
  await new Promise((r) => setTimeout(r, PART_MS + 20));
  part.grew();
  await new Promise((r) => setTimeout(r, 0));
}

test("a page refreshed halfway asks only for the rest, and the villa is whole", async () => {
  const store = device(), a = addon(OLD), seen = [];
  await closedAfter(OLD, 400, store);
  const got = await page(OLD, store, seen);
  assert.deepEqual(a.asked, [{ path: "/model-rest/villa.glb", range: "bytes=400-" }]);
  assert.deepEqual(bytes(got.data), [...OLD.bytes]);
  assert.equal(got.resumedFrom, 400);
  assert.equal(seen[0], 0.4, "the percentage starts where it stopped");
});

test("inside the villa's system the rest is asked under its own prefix", async () => {
  const { modelRestUrl } = await import("@/utils/centralModel");
  assert.equal(modelRestUrl("/api/hassio_ingress/tok/model/villa.glb?v=1"), "/api/hassio_ingress/tok/model-rest/villa.glb?v=1");
});

test("the model replaced in between: the part of the old one is never used", async () => {
  const store = device(), a = addon(NEW);
  await closedAfter(OLD, 400, store);
  assert.deepEqual(bytes((await page(NEW, store)).data), [...NEW.bytes]);
  assert.deepEqual(a.asked, [{ path: "/model/villa.glb", range: undefined }]);
  assert.equal([...store.kept.keys()].filter((k) => k.includes(OLD.version)).length, 0, "and it is gone from the device");
});

test("the model replaced while the page still asks for the old one: the new one whole, never the two joined", async () => {
  const store = device(), a = addon(NEW);
  await closedAfter(OLD, 400, store);
  const got = await page(OLD, store);
  assert.deepEqual(bytes(got.data), [...NEW.bytes]);
  assert.equal(got.resumedFrom, 0);
  assert.equal(a.asked.length, 2);
  assert.equal(store.kept.size, 0, "nor are the new one's bytes kept under the old one's address");
});

test("a way in that gives no ranges: the whole file again, still right", async () => {
  const store = device();
  addon(OLD, { ranges: false });
  await closedAfter(OLD, 400, store);
  assert.deepEqual(bytes((await page(OLD, store)).data), [...OLD.bytes]);
});

test("a transfer that breaks continues on the same page, even when the break looks like the end", async () => {
  for (const quietCut of [false, true]) {
    const a = addon(OLD, { cuts: [300, 200], quietCut });
    assert.deepEqual(bytes((await page(OLD, device())).data), [...OLD.bytes]);
    assert.deepEqual(a.asked.map((x) => x.range), [undefined, "bytes=300-", "bytes=500-"]);
  }
});

test("received whole but closed before it was kept: nothing is asked again", async () => {
  const store = device(), a = addon(OLD);
  await closedAfter(OLD, SIZE, store);
  assert.deepEqual(bytes((await page(OLD, store)).data), [...OLD.bytes]);
  assert.equal(a.asked.length, 0);
  const almost = device();
  await closedAfter(OLD, SIZE - 1, almost);
  await page(OLD, almost);
  assert.deepEqual(a.asked.map((x) => x.range), [`bytes=${SIZE - 1}-`]);
});

test("a piece that never reached the device ends what is used before it", async () => {
  const store = device(), a = addon(OLD);
  await store.add(address(OLD), 0, OLD.bytes.subarray(0, 200));
  await store.add(address(OLD), 300, OLD.bytes.subarray(300, 500));
  assert.deepEqual(bytes((await page(OLD, store)).data), [...OLD.bytes]);
  assert.equal(a.asked[0].range, "bytes=200-");
});

test("a device that cannot keep anything downloads as before", async () => {
  const no = async () => { throw new Error("storage refused"); };
  addon(OLD);
  assert.deepEqual(bytes((await page(OLD, { ready: no, read: no, add: no, clear: no })).data), [...OLD.bytes]);
});

test("a piece is written at its size or its time, not before", async () => {
  const at = async (length, wait) => {
    const store = device(), part = await openPart("k", PART_BYTES * 2, store);
    if (wait) await new Promise((r) => setTimeout(r, wait));
    part.length = length;
    part.grew();
    await new Promise((r) => setTimeout(r, 0));
    return store.kept.size;
  };
  assert.equal(await at(PART_BYTES, 0), 1);
  assert.equal(await at(PART_BYTES - 1, 0), 0);
  assert.equal(await at(10, PART_MS + 20), 1);
  assert.equal(await at(10, PART_MS - 200), 0);
});

test("a sign-out clears the part, and a download still running keeps nothing until someone signs in", async () => {
  const store = device(), big = PART_BYTES * 4;
  const part = await openPart("k", big, store);
  const come = async (n) => { part.length = n; part.grew(); await new Promise((r) => setTimeout(r, 0)); };
  await come(PART_BYTES);
  assert.equal(store.kept.size, 1);
  await purgeParts(store);
  assert.equal(store.kept.size, 0);
  await come(PART_BYTES * 2);
  assert.equal(store.kept.size, 0);
  partsAllowed();
  await come(PART_BYTES * 3);
  assert.equal((await openPart("k", big, store)).length, PART_BYTES * 3, "kept again from its first byte");
});

test("a way in that gives no ranges and breaks every time ends with an error, never an endless download", async () => {
  const realNow = Date.now, realTimer = globalThis.setTimeout, t0 = realNow();
  addon(OLD, { ranges: false, cuts: Array(100_000).fill(400) });
  Date.now = () => t0 + (realNow() - t0) * 1000;                                  // a second a millisecond
  globalThis.setTimeout = (fn, ms, ...a) => realTimer(fn, ms > 100 ? ms / 1000 : ms, ...a);
  try {
    const stop = new Promise((_, no) => realTimer(() => no(new Error("still downloading")), 3000));
    await assert.rejects(Promise.race([page(OLD, device()), stop]), /cut/);
  } finally { Date.now = realNow; globalThis.setTimeout = realTimer; }
});

test("a store slow to answer is waited for up to its limit, then the villa downloads without it", async () => {
  const after = async (ms) => {
    const store = device();
    await closedAfter(OLD, 400, store);
    store.ready = () => new Promise((r) => setTimeout(r, ms));
    return (await openPart(address(OLD), SIZE, store)).length;
  };
  assert.deepEqual(await Promise.all([after(STORE_ANSWER_MS - 300), after(STORE_ANSWER_MS + 300)]), [400, 0]);
});
