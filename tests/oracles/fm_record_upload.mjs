// tests/oracles/fm_record_upload.mjs
// The Facility record between a page and the add-on (fm/fmApi): a large save goes packed and is sent again as it is
// when something on the way spoiled it; a refresh with nothing new gives the copy the page holds.
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { test } from "node:test";

globalThis.window ??= {};
globalThis.window.location = { pathname: "/", href: "http://kiosk/", origin: "http://kiosk" };
const { fetchFmData, saveFmData } = await import("@/fm/fmApi");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");

const fault = (id, title) => ({ id, title, status: "open", openedAt: "2026-10-01T00:00:00Z", photoIds: [] });
const big = { ...EMPTY_FM_DATA, tickets: Array.from({ length: 600 }, (_, i) => fault(`t${i}`, `Pump ${i} is noisy`)) };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const enc = (init) => init.headers["Content-Encoding"];
const read = (init) => JSON.parse(enc(init) === "gzip" ? gunzipSync(Buffer.from(init.body)).toString() : init.body);

function addOn(answers) {
  const sent = [];
  globalThis.fetch = async (_url, init) => { sent.push(init); return answers[Math.min(sent.length, answers.length) - 1](); };
  return sent;
}
const saved = () => json(200, { ok: true, rev: "2" });

test("a large save is packed, and holds the whole record", async () => {
  const sent = addOn([saved]);
  assert.deepEqual(await saveFmData(big, "1"), { ok: true, rev: "2" });
  assert.equal(enc(sent[0]), "gzip");
  assert.deepEqual(read(sent[0]), { data: big, rev: "1" });
  assert.ok(sent[0].body.byteLength < JSON.stringify(big).length / 4);
});

test("a small save, or a browser that cannot pack, sends it as it is", async () => {
  let sent = addOn([saved]);
  await saveFmData({ ...EMPTY_FM_DATA, tickets: [fault("t1", "Pump")] }, "1");
  assert.equal(enc(sent[0]), undefined);
  const had = globalThis.CompressionStream;
  delete globalThis.CompressionStream;
  sent = addOn([saved]);
  assert.equal((await saveFmData(big, "1")).ok, true);
  assert.equal(enc(sent[0]), undefined);
  globalThis.CompressionStream = had;
});

test("a packed save that arrived spoiled is sent again as it is, and lands", async () => {
  for (const spoiled of [() => json(400, { error: "invalid JSON body" }), () => new Response("Bad Request", { status: 400 })]) {
    const sent = addOn([spoiled, saved]);
    assert.equal((await saveFmData(big, "1", {}, "one-use")).ok, true);
    assert.deepEqual(sent.map(enc), ["gzip", undefined]);
    assert.equal(read(sent[1]).elevation, "one-use");
  }
});

test("a record the add-on refuses is refused once, with its reason", async () => {
  const sent = addOn([() => json(400, { error: "a cost has no amount" })]);
  assert.equal((await saveFmData(big, "1")).message, "a cost has no amount");
  assert.equal(sent.length, 1);
});

test("a packed save with no answer: the next goes as it is, the one after is packed again", async () => {
  addOn([() => { throw new TypeError("Failed to fetch"); }]);
  assert.deepEqual(await saveFmData(big, "1"), { ok: false, conflict: false });
  const sent = addOn([saved]);
  await saveFmData(big, "1");
  await saveFmData(big, "2");
  assert.deepEqual(sent.map(enc), [undefined, "gzip"]);
});

test("a refresh with nothing new gives the copy held; a change gives the new one", async () => {
  const held = () => sent.at(-1).headers["X-VK-Held"];
  const sent = addOn([
    () => json(200, { data: big, rev: "1", tag: "a", retention: { clearedDays: 7, repairedDays: 90, recordsDays: 90 } }),
    () => json(200, { unchanged: true, rev: "1", tag: "a" }),
    () => json(200, { data: { ...big, tickets: [] }, rev: "2", tag: "b" }),
    () => json(200, { unchanged: true, rev: "1", tag: "a" }),
  ]);
  const first = await fetchFmData();
  assert.equal(held(), "");
  const again = await fetchFmData();
  assert.equal(held(), "a");
  assert.deepEqual(again, first);
  assert.equal((await fetchFmData()).doc.tickets.length, 0);
  assert.equal(await fetchFmData(), null);        // "unchanged" about another copy: not read, never a wrong record
});
