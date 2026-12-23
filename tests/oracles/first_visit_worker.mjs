// A first visit saves the app's files once the villa is shown, not while its model downloads (audit, 2026-12-23).
// utils/swUpdate.whenToRegister.
import assert from "node:assert/strict";
import { test } from "node:test";
const { whenToRegister } = await import("@/utils/swUpdate");
const settled = async (p, ms) => Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), ms))]);
const never = new Promise(() => {});

test("a device that already has the worker does not wait", async () => assert.equal(await settled(whenToRegister(true, never), 20), true));
test("a first visit waits for its villa, and goes on when it is shown or could not be", async () => {
  let shown; const villa = new Promise((r) => { shown = r; });
  const ready = whenToRegister(false, villa, 5000);
  assert.equal(await settled(ready, 30), false);
  shown();
  assert.equal(await settled(ready, 30), true);
  assert.equal(await settled(whenToRegister(false, Promise.reject(new Error("no model")), 5000), 30), true);
});
test("a page left on the passcode gets its worker all the same", async () => assert.equal(await settled(whenToRegister(false, never, 20), 200), true));
