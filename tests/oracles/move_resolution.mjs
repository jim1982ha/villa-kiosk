// What a move was drawn at (owner, 2026-12-28: "the render appears with lower resolution as before"): the record said full
// resolution for every move, because it was read once the picture was still and sharp again.
import { ck, done } from "../consistency/check.mjs";
const { ResolutionGovernor, startingScale } = await import("@/babylon/resolutionGovernor");
const DPR = 2;
let scale = startingScale(DPR);
const g = new ResolutionGovernor({ get: () => scale, set: (v) => { scale = v; }, dpr: () => DPR, moving: () => {}, view: () => "overview" });
const burst = (ms, n = 30) => { let t = 1000; for (let i = 0; i <= n; i++) { g.sample(t); g.sampleRender(ms); t += ms; } return g.flush(); };

burst(30);
ck("a device that keeps up draws its moves at the screen's own dots, and nothing is said of a step down", g.motionScale === 0.5 && g.lastEase === null, { scale, ease: g.lastEase });
g.settle(null, "overview");   // no steady answer from the fair test: the moves decide (resolution_trial.mjs has the test itself)
burst(76);
const soft = scale;
ck("a slow burst draws the moves softer, and keeps the time that decided it", soft > 0.9 && g.motionScale === soft && Math.round(g.lastEase.p50) === 76, { soft, ease: g.lastEase });
g.sharpen();
ck("still: the picture is sharp again, and the move's own scale is still the soft one", scale === 0.5 && g.motionScale === soft, { scale, move: g.motionScale });
g.unsharpen();
ck("moving again: both are the soft one", scale === soft && g.motionScale === soft, { scale, move: g.motionScale });
done("✅ the record says what a move was drawn at, not the still picture after it");
