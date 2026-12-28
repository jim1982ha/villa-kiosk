// "Lower it only if that is clearly faster" (owner, 2026-12-28): the fair test of a device's sharpness, and what the moves
// are drawn at after it. Devices are played through the real test and the real governor: a picture's time is a fixed part
// plus one that follows the dots, shown on the screen's next beat. His Mac's Safari is the first two: it was drawn soft for
// a whole session on one 77 ms reading taken as the villa opened.
import { ck, done } from "../consistency/check.mjs";
const { ResolutionTrial, SETTLE_MS, STILL_MS, CLEARLY_FASTER } = await import("@/babylon/resolutionTrial");
const { ResolutionGovernor, startingScale, HW_SCALE_FLOOR } = await import("@/babylon/resolutionGovernor");
const { FrameScheduler } = await import("@/babylon/frameScheduler");

let seed = 7; const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

/** A device in the app's own loop (SceneManager's order: the test, then FrameScheduler, over the governor): `cost(dots, t,
 *  view)` ms a picture, dots 1 = a CSS pixel each. Changing the scaling empties the canvas; `blank`: the longest it stayed so. */
function device({ cost, dpr = 2, beat = 1000 / 60, stall = () => 0 }) {
  let scale = startingScale(dpr), t = 0, trial = null, result, view = "overview", empty = null;
  const seen = new Set(), verdicts = [];
  const set = (v) => { if (v !== scale) { scale = v; empty ??= t; } };
  const g = new ResolutionGovernor({ get: () => scale, set, dpr: () => dpr, moving: () => {}, view: () => view });
  const f = new FrameScheduler({ stillMs: 350, animationFrameMs: 33, onDemand: () => true, now: () => t });
  const wait = (ms) => Math.max(1, Math.ceil(ms / beat - 1e-9)) * beat;
  const draw = () => { const ms = wait(cost(1 / scale ** 2, t, view) + stall(t)); if (empty !== null) { d.blank = Math.max(d.blank, t - empty); empty = null; } t += ms; return ms; };
  const flush = () => { g.flush(); if (g.trialWanted) d.arm(); };
  const d = {
    g, seen, verdicts, blank: 0, get scale() { return g.motionScale; }, get shown() { return scale; }, get result() { return result; }, get waiting() { return trial !== null; },
    look(v) { view = v; return d; },
    arm() { if (trial) return; trial = new ResolutionTrial({ now: t, soft: HW_SCALE_FLOOR, begin: () => g.trialBegins(), set: (v) => { seen.add(v); set(v); },
      restore: () => { g.trialEnds(); f.repaint(); }, view: () => view, done: (r, v) => { trial = null; result = r; verdicts.push(g.settle(r, v)); f.repaint(); } }); },
    /** The loop for `ms`; `touch`: a finger moving the villa all along. */
    run(ms, touch = false) {
      for (const end = t + ms; t < end;) {
        if (touch) f.motion();
        if (trial?.step(t, f.stillFor(t))) { draw(); continue; }
        const x = f.tick(t, g);
        if (x.flush) flush();
        if (!x.render) { t += beat; continue; }
        if (x.sample) g.sample(t);
        const c = draw();
        if (x.sample) g.sampleRender(c);
      }
      if (empty !== null) d.blank = Math.max(d.blank, t - empty);
      return d;
    },
    /** A move long enough for the valve, then let go. */
    move(ms = 4000) { return d.run(ms, true).run(500); },
  };
  d.arm();
  return d;
}

console.log("  what the test decides:");
const fixed = device({ cost: () => 45 }).run(20000);
ck("slow whatever the dots (the page's own work): moves stay as sharp as the screen", !!fixed.result && fixed.scale === 0.5, fixed.result);
ck("  ...and a slow move afterwards never makes them softer", fixed.move().scale === 0.5);
const dots = device({ cost: (d) => 15 + 15 * d }).run(20000);
ck("slow because of the dots: moves are drawn softer, and the reading that decided it is kept", dots.scale > 0.5 && dots.scale <= 1 && dots.g.lastEase.p50 > 60, { scale: dots.scale, r: dots.result });
const cheap = device({ cost: (d) => 5 + 11 * d }).run(20000);
ck("  ...only as much as the target asks, when softer than that is not needed", cheap.scale > 0.5 && cheap.scale < 1, { scale: cheap.scale, r: cheap.result });
const share = (gain) => { const r = device({ cost: () => 1 }); r.g.settle({ sharpMs: 100, softMs: 100 * (1 - gain), sharp: 0.5, soft: 1 }, "overview"); return r.scale; };
ck("the limit from both sides: just under a fifth faster is not clearly faster, just over is", share(CLEARLY_FASTER - 0.01) === 0.5 && share(CLEARLY_FASTER + 0.01) > 0.5);
// his Mac's Safari, walking, 2026-12-28: 37.3 ms sharp, 15.9 soft, and its walks stayed sharp until one ran at 50 ms
const told = (sharpMs, softMs) => { const r = device({ cost: () => 1 }); r.g.settle({ sharpMs, softMs, sharp: 0.5, soft: 1 }, "overview"); return r.scale; };
ck("clearly faster when softer: the next move is already softer, without waiting for a slow one", Math.abs(1440 / told(37.3, 15.9) - 1961) < 5, 1440 / told(37.3, 15.9));
ck("  ...the limit from both sides: a sharp picture just within the target stays sharp, just over is softened", told(21.9, 10) === 0.5 && told(22.1, 10) > 0.5);

console.log("\n  a fair one:");
const loading = device({ cost: (d, t) => 45 + 60 * Math.exp(-(t - SETTLE_MS) / 900) }).run(60000);
ck("still loading as it opens, and no faster soft: not taken for a gain", loading.scale === 0.5, loading.result);
// hiccups of every length, none of them about the dots: how many of these devices would be drawn softer for nothing
let fooled = 0, asked = 0;
for (let every = 100; every <= 900; every += 7) { asked++; const r = device({ cost: (d, t) => (Math.floor(t / every) % 2 ? 30 : 90) }).run(90000).result; if (r && r.softMs <= r.sharpMs * (1 - CLEARLY_FASTER)) fooled++; }
ck("hiccups that have nothing to do with the dots: at most 1 device in 50 is fooled", fooled <= asked / 50, { fooled, asked });
const jumpy = device({ cost: () => (chance() < 0.5 ? 60 : 300) }).run(90000);
ck("never steady: it stops trying, and the moves decide", jumpy.result === null && !jumpy.waiting && jumpy.move().scale > 0.5, { r: jumpy.result, scale: jumpy.scale });
const calms = device({ cost: (d, t) => (t < 90000 ? 500 : 45) }).run(90000).move();   // half a second a picture at first: no reading at all
ck("  ...steady later: asked again after a slow move, and sharp again where softer gained nothing", calms.scale > 0.5 && calms.run(20000).scale === 0.5 && calms.verdicts.at(-1) === "sharp", calms.verdicts);
const early = device({ cost: () => 45 }).run(SETTLE_MS - 50);
ck("nothing is drawn softer before the villa has settled", early.seen.size === 0);

const { STEADY, RESUME_MS } = await import("@/babylon/resolutionTrial");
/** Twin sharp runs `apart`, on a screen with no beat: does the first try stand? */
const twins = (apart) => { let runs = 0, last = 0; const said = []; const r = new ResolutionTrial({ now: 0, soft: 1, begin: () => 0.5, restore: () => {}, view: () => "overview", set: () => { runs++; }, done: (x) => said.push(x) });
  let t = SETTLE_MS; for (let n = 0; n < 60 && !said.length && t < SETTLE_MS + 4000; n++) { r.step(t, 1e9); t += runs === 4 ? 50 * (1 + apart) : 50; } return said.length === 1; };
ck("twin runs just under 30% apart are the same reading, just over are not", twins(STEADY - 0.01) && !twins(STEADY + 0.01));
const paused = (gap) => { let back = 0; const r = new ResolutionTrial({ now: 0, soft: 1, begin: () => 0.5, restore: () => { back++; }, view: () => "overview", set: () => {}, done: () => {} });
  r.step(SETTLE_MS, 1e9); r.step(SETTLE_MS + 50, 1e9); r.step(SETTLE_MS + 50 + gap, 1e9); return back; };
ck("a picture of just under 400ms is a slow one, just over is the page resuming", paused(RESUME_MS - 1) === 0 && paused(RESUME_MS + 1) === 1);
const patience = (still) => { let begun = 0; const r = new ResolutionTrial({ now: 0, soft: 1, begin: () => { begun++; return 0.5; }, restore: () => {}, view: () => "overview", set: () => {}, done: () => {} }); r.step(SETTLE_MS, still); return begun; };
ck("left alone for just under a second is not still, a second is", patience(STILL_MS - 1) === 0 && patience(STILL_MS) === 1);

console.log("\n  a person first:");
const touched = device({ cost: (d) => 15 + 15 * d }).run(SETTLE_MS + 300);
ck("(the test is under way)", touched.seen.size > 0 && touched.waiting);
touched.run(200, true);
ck("a finger on the villa ends it at once, at the sharpness it had", touched.scale === 0.5 && touched.waiting);
ck("  ...however often: it waits, and still answers once the villa is left alone", touched.run(60000, true).waiting && touched.run(STILL_MS + 15000).result !== undefined && touched.scale > 0.5, touched.result);
ck("a slow move before any answer does not make the moves softer", device({ cost: () => 76 }).move().scale === 0.5);
const busy = (cost) => { const d = device({ cost }); for (let n = 0; n < 60; n++) d.run(2500, true).run(1250); return d; };
const tablet = busy((d) => 15 + 15 * d);
ck("someone who never leaves a slow tablet still: helped all the same, by the moves", tablet.scale > 0.5 && tablet.verdicts.length === 0, tablet.verdicts);
const mac = busy(() => 45);
const restless = device({ cost: (d) => 15 + 15 * d }); for (let n = 0; n < 6; n++) restless.run(4000, true).run(900);
ck("  ...even with pauses too short for any test", restless.scale > 0.5 && restless.verdicts.length === 0, restless.verdicts);
ck("  ...and where that gained nothing, sharp again once the test can answer", mac.scale > 0.5 && mac.run(20000).scale === 0.5 && mac.verdicts.join() === "sharp", mac.verdicts);

console.log("\n  a device that keeps up:");
const fast = device({ cost: (d) => 2 + 2 * d }).run(20000);
ck("both wait for the screen: nothing is decided, nothing is softer", fast.scale === 0.5 && fast.verdicts.join() === "undecided", fast.result);
const later = device({ cost: (d, t) => (t < 20000 ? 5 : 15 + 15 * d) }).run(20000).move();
ck("  ...slow later, it is asked again, not guessed", later.waiting && later.scale === 0.5);
ck("  ...and answered then", later.run(20000).scale > 0.5, later.verdicts);
const picks = device({ cost: () => 5, stall: (t) => (picks_moving ? 60 : 0) }); var picks_moving = false;
picks.run(20000);
for (let n = 0; n < 6; n++) { picks_moving = true; picks.run(4000, true); picks_moving = false; picks.run(20000); }
ck("moves slow for another reason than the dots, the still picture keeping up: asked three times, then left alone, sharp", picks.verdicts.join() === "undecided,undecided,sharp" && picks.scale === 0.5, picks.verdicts);

const { SLOW_MOVES, UNSTEADY_MAX } = await import("@/babylon/resolutionGovernor");
const after = (n) => { const d = device({ cost: (x) => 15 + 15 * x }); for (let k = 0; k < n; k++) d.run(4000, true).run(700); return d.scale; };
ck("slow moves with no answer: one short of the limit changes nothing, the limit softens", after(SLOW_MOVES - 1) === 0.5 && after(SLOW_MOVES) > 0.5);
const askedAfter = (n) => { const r = device({ cost: () => 1 }); for (let k = 0; k < n; k++) r.g.settle(null, "overview"); for (let k = 0, t = 0; k < 30; k++, t += 60) { r.g.sample(t + 1); r.g.sampleRender(60); } r.g.flush(); return r.g.trialWanted; };
ck("tests that never steady: another is asked for under the limit, none at it", askedAfter(UNSTEADY_MAX - 1) && !askedAfter(UNSTEADY_MAX));

console.log("\n  each view its own:");
const walk = device({ cost: (d, t, v) => (v === "overview" ? 45 : 15 + 15 * d) }).run(20000);
ck("the overview gains nothing", walk.scale === 0.5 && walk.verdicts.join() === "sharp", walk.verdicts);
walk.look("first-person").move();
ck("  ...a slow walk after it is asked about, not refused", walk.waiting);
walk.run(20000).move();
ck("  ...and drawn softer, where it is faster", walk.scale > 0.5 && walk.verdicts.join() === "sharp,softer", walk.verdicts);
walk.look("overview").move();
ck("  ...while the overview stays sharp", walk.scale === 0.5);
ck("  ...and the walk is soft again on the way back", walk.look("first-person").move().scale > 0.5);

const gain = (v, dpr = 2) => device({ dpr, cost: (d, t, now) => (now === v ? 15 + 15 * d : 33) });
for (const dpr of [1.6, 3]) {
  const p = gain("first-person", dpr).run(20000).look("first-person").move().run(20000).move(), soft = p.scale;
  ck(`  ...a slow walk is asked about and answered at ${dpr} dots too, a phone's still picture sharp again before its move is judged`, soft === 1 && p.look("overview").move().scale < 0.7, { soft, verdicts: p.verdicts });
}
const late = gain("first-person").run(20000).look("first-person").move().run(20000).move();
ck("the overview keeps up, walking gains: only walking is softer", late.scale > 0.5 && late.look("overview").move().scale === 0.5, late.verdicts);
const over = device({ cost: (d, t, now) => (now === "overview" ? 15 + 15 * d : 60) }).run(20000);
ck("the overview gains: walking is not softened for it", over.scale > 0.5 && over.look("first-person").move().scale === 0.5, over.verdicts);
ck("  ...it gets a test of its own, and stays sharp when that finds nothing", over.run(20000).move().scale === 0.5 && over.verdicts.join() === "softer,sharp", over.verdicts);
const crossed = device({ cost: (d, t, now) => (now === "overview" ? 15 + 15 * d : 60) }).run(SETTLE_MS + 900);
crossed.look("first-person").run(60000);
ck("the view changed in the middle of a test: what it began is not told of the other view", crossed.verdicts.join() === "sharp" && crossed.scale === 0.5, crossed.verdicts);

console.log("\n  the villa is never left blank (changing the sharpness empties the canvas):");
const LONGEST = 60;   // a few beats
const stalled = device({ cost: (d) => 5 + 5 * d, stall: (t) => (t > SETTLE_MS + 280 && t < SETTLE_MS + 420 ? 500 : 0) }).run(30000);
ck("one long hiccup in the middle of a try", stalled.blank <= LONGEST, stalled.blank);
const half = device({ cost: (d, t) => (t < 5600 ? 15 + 15 * d : 20 + 100 * chance()) }).run(40000);
ck("a gain the second try does not confirm", half.blank <= LONGEST, half.blank);
let worst = 0; for (const dpr of [1.6, 2, 3]) for (let at = 2900; at < 9000; at += 130) worst = Math.max(worst, device({ dpr, cost: (d) => 10 + 9 * d, stall: (t) => (t >= at && t < at + 60 ? 450 : 0) }).run(16000).run(120, true).run(9000).blank);
ck("  ...wherever the hiccup falls, on three kinds of screen", worst <= LONGEST, worst);
const phone = device({ cost: (d) => 5 + 11 * d, dpr: 3 });
phone.run(20000);
ck("a phone's still picture is its screen's own dots again after the test", Math.abs(phone.shown - 1 / 3) < 1e-9, phone.shown);
console.log("\n  the next visit (owner, 2026-12-28: \"Remember it: moves start soft from the first one\"):");
const box = new Map(); globalThis.localStorage = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => void box.set(k, v), removeItem: (k) => void box.delete(k) };
const { keepSharpness, keptSharpness, SHARPNESS_KEY } = await import("@/babylon/sharpnessMemory");
const SAFARI = { sharpMs: 37.3, softMs: 15.9, sharp: 0.5, soft: 1 };
keepSharpness(2, "first-person", SAFARI, true);
const visit = (cost) => { const d = device({ cost }); d.g.recall(keptSharpness(2)); return d; };
const again = visit((x) => 8.8 + 7.1 * x);
ck("the first walk is already soft, before any test; the overview, never tested, is sharp",
  again.look("first-person").run(300, true).scale > 0.7 && again.run(500) && again.verdicts.length === 0 && again.look("overview").run(300, true).scale === 0.5, again.scale);
ck("  ...and the walk is tested all the same once let go, and stays soft", again.look("first-person").move().run(20000).verdicts.includes("softer") && again.run(300, true).scale > 0.7 && !again.g.recalled, again.verdicts);
const idle = visit(() => 12).look("first-person"); const kept = (r, d) => keepSharpness(2, "first-person", r, d.g.softened("first-person"));
const FAST = { sharpMs: 16.7, softMs: 16.7, sharp: 0.5, soft: 1 };
for (let n = 1; n <= 2; n++) { idle.g.settle(FAST, "first-person"); kept(FAST, idle); }
ck("a stop where both keep up tells nothing: the walk stays soft, the answer kept", idle.g.softened("first-person") && keptSharpness(2).has("first-person"));
idle.g.settle(FAST, "first-person"); kept(FAST, idle);
ck("  ...a third such place in the visit: no longer needed, sharp again and forgotten", !idle.g.softened("first-person") && !keptSharpness(2).size);
keepSharpness(2, "first-person", SAFARI, true); keepSharpness(2, "overview", SAFARI, true);
const lost = visit((x) => 9 + 7 * x).look("first-person"); for (let n = 0; n < 4; n++) lost.g.settle(null, "first-person");
ck("a test that never settles leaves the walks as the last visit found them", lost.g.softened("first-person") && lost.run(300, true).scale > 0.7, lost.scale);
const NONE = { ...SAFARI, sharpMs: 50, softMs: 48 }, no = visit(() => 50); no.g.settle(NONE, "first-person"); kept(NONE, no);
ck("softer no faster where it is slow: that view is forgotten, the other kept", [...keptSharpness(2).keys()].join() === "overview");
const dense = device({ cost: () => 30, dpr: 3 }).run(1000); dense.g.recall(new Map([["first-person", { ...SAFARI, sharp: 1 / 3 }]]));
ck("an answer made at other dots never changes how sharp the other view is", dense.look("overview").run(300, true).scale === 0.5, dense.scale);
keepSharpness(2, "first-person", SAFARI, true);
// the app hands the pictures over every 600 of them, in mid-walk too, and a cheap drawing call asks for a sharper picture then
const corner = (sharpMs) => { const d = visit(() => 12).look("first-person"); d.g.settle({ sharpMs, softMs: 12, sharp: 0.5, soft: 1 }, "first-person"); return [d.g.softened("first-person"), d.g.recalled]; };
ck("a stop where sharp is fast enough tells nothing though softer is faster still; just over, it is an answer", corner(21.9).join() === "true,true" && corner(22.1).join() === "true,false", [corner(21.9), corner(22.1)]);
const long = visit(() => 12).look("first-person"); long.run(300, true);
for (let k = 0, t = 0; k < 60; k++, t += 12) { long.g.sample(t + 1); long.g.sampleRender(4); } long.g.flush();
ck("a walk of many pictures stays soft to its end", long.scale > 0.7, long.scale);
ck("another screen's answer is not used", keptSharpness(3).size === 0 && keptSharpness(1.8).size === 0);
box.set(SHARPNESS_KEY, '{"dpr":2,"views":{"overview":{"sharpMs":"x"},"first-person":null}}');
ck("an unreadable one is nothing kept", keptSharpness(2).size === 0);
box.set(SHARPNESS_KEY, "{"); ck("  ...a broken one too", keptSharpness(2).size === 0);
const tall = device({ cost: () => 4, dpr: 3 }); tall.g.recall(new Map([["first-person", SAFARI]]));
tall.look("first-person").move().run(400);
ck("a sharp phone raised to its screen's own dots keeps the softness a test asked for", tall.scale > 0.7, tall.scale);

done("✅ moves are drawn softer only where that is clearly faster");
