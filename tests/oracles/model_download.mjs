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
