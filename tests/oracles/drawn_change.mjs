// A device's update draws the map only when something on it looks different (audit, 2026-12-23: every update bought
// about 11 full frames, a power meter behind a room chip included). The real pieces, driven by value: what changed
// (babylon/drawnChange.ts) and the frames that buys (babylon/frameScheduler.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
const { askFrames, badgeChange, ObjectLooks } = await import("@/babylon/drawnChange");
const { FrameScheduler } = await import("@/babylon/frameScheduler");

/** A still villa drawn once; `frames(change, ms, step)` counts what one change draws, the display ticking every `step` ms. */
function villa() {
  let t = 1000;
  let sharp = false;
  const res = { sharpen() { const was = sharp; sharp = true; return !was; }, unsharpen() { sharp = false; }, isSharp: () => sharp, moving() {} };
  const f = new FrameScheduler({ stillMs: 350, animationFrameMs: 33, onDemand: () => true, now: () => t });
  const run = (ms, step = 16) => { let n = 0; for (const end = t + ms; t < end; t += step) if (f.tick(t, res).render) n++; return n; };
  run(2000);
  return { f, run, frames: (change, ms = 2000, step = 16) => { askFrames(f, change); return run(ms, step); } };
}
const shown = (face, reading) => ({ face, reading, shown: true });

test("an update that changes nothing drawn draws no frame", () => {
  const v = villa();
  const change = badgeChange(shown("sensor", "21.4°"), shown("sensor", "21.4°"));
  assert.equal(change, "none");
  assert.equal(v.frames({ object: false, badge: change === "frame" }), 0);
});

test("a new reading or a new face draws, and stops at two frames", () => {
  const v = villa();
  assert.equal(badgeChange(shown("sensor", "21.4°"), shown("sensor", "21.5°")), "frame");
  assert.equal(badgeChange(shown("off", ""), shown("on", "")), "frame");
  assert.equal(v.frames({ object: false, badge: true }), 2);
  assert.equal(v.run(2000), 0);
});

test("a device too slow to draw within 350 ms still draws the change", () => {
  assert.equal(villa().frames({ object: false, badge: true }, 4000, 700), 2);
});

test("a reading nobody can see draws nothing; a hidden badge's new face runs the layout, for the group or chip showing it", () => {
  const hidden = (face, reading) => ({ face, reading, shown: false });
  assert.equal(badgeChange(hidden("sensor", "120 W"), hidden("sensor", "980 W")), "none");
  assert.equal(badgeChange(hidden("off", ""), hidden("on", "")), "layout");
});

test("an object that changed keeps the whole window: a lamp's light comes some frames after it is switched on", () => {
  assert.ok(villa().frames({ object: true, badge: true }) >= 7);
});

test("an object is drawn again only for a look it did not have", () => {
  const looks = new ObjectLooks();
  assert.equal(looks.changed("light.a", "on 80%"), true);
  assert.equal(looks.changed("light.a", "on 80%"), false);
  assert.equal(looks.changed("light.b", "on 80%"), true);
  assert.equal(looks.changed("light.a", "off"), true);
  looks.clear();
  assert.equal(looks.changed("light.a", "off"), true);
});

test("an animation running meanwhile is not cut short", () => {
  const v = villa();
  v.f.animate(1000);
  assert.ok(v.frames({ object: false, badge: true }, 1000) >= 20);
});
