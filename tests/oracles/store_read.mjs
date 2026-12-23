// tests/oracles/store_read.mjs
// The villa's settings between a page and the add-on (config/deviceConfig, utils/storeRead): a refresh with nothing
// new sends the tag of the copy held and keeps that copy; a change gives the new one; "unchanged" about a copy the
// page does not hold is no answer. The Facility record's same read is in fm_record_upload.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";

globalThis.window ??= {};
globalThis.window.location = { pathname: "/", href: "http://kiosk/", origin: "http://kiosk" };
const { fetchSharedConfig } = await import("@/config/deviceConfig");

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function addOn(answers) {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push(init); return answers.shift()(); };
  return sent;
}
const settings = { dismissedEntityIds: ["light.a"], futureKey: { kept: true } };

test("the settings: a refresh with nothing new keeps the settings held; a change gives the new ones", async () => {
  const held = () => sent.at(-1).headers["X-VK-Held"];
  const sent = addOn([
    () => json(200, { config: settings, rev: "4", tag: "a" }),
    () => json(200, { unchanged: true, rev: "4", tag: "a" }),
    () => json(200, { config: { ...settings, dismissedEntityIds: [] }, rev: "5", tag: "b" }),
    () => json(200, { unchanged: true, rev: "4", tag: "a" }),
    () => json(500, {}),
    () => json(200, { unchanged: true, rev: "5", tag: "b" }),
  ]);
  const first = await fetchSharedConfig();
  assert.equal(held(), "");
  assert.deepEqual(first.config.dismissedEntityIds, ["light.a"]);
  const again = await fetchSharedConfig();
  assert.equal(held(), "a");
  assert.deepEqual(again, first);
  assert.deepEqual(again.raw.futureKey, { kept: true });   // what this version does not know is still written back
  const changed = await fetchSharedConfig();
  assert.equal(changed.rev, "5");
  assert.deepEqual(changed.config.dismissedEntityIds, []);
  assert.equal(await fetchSharedConfig(), null);            // "unchanged" about another copy: never the wrong settings
  assert.equal(await fetchSharedConfig(), null);            // not reached: no answer...
  assert.equal((await fetchSharedConfig()).rev, "5");       // ...and the copy held is still the one the add-on names
});

test("the settings: an add-on that gives no tag is read whole each time", async () => {
  const sent = addOn([
    () => json(200, { config: settings, rev: "9" }),
    () => json(200, { config: settings, rev: "9" }),
  ]);
  await fetchSharedConfig();
  assert.equal((await fetchSharedConfig()).rev, "9");
  assert.equal(sent.at(-1).headers["X-VK-Held"], "");
});
