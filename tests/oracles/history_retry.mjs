// "Try again" on a history that could not be read (owner, 2026-12-28: the window said "History could not be loaded." and
// stayed so until another range was picked). Driven under React itself: two charts whose reads fail, then succeed.
import { ck, done } from "../consistency/check.mjs";
import { mountRoot } from "../consistency/fakedom.mjs";
const { React, act, render } = mountRoot();
const { h, draw, text } = await import("../consistency/screen.mjs");
const { useHistory, retryFailedHistories } = await import("@/hooks/useHistory");
const { ChartEmpty } = await import("@/components/panels/LineChart");

let up = false;
const reads = { a: 0, b: 0, fine: 0, a2: 0 }, seen = {};
function Chart({ id, works }) {
  seen[id] = useHistory(id, async () => { reads[id]++; if (!up && !works) throw new Error("no answer"); return `line of ${id}`; }, null);
  return null;
}
const page = (...charts) => React.createElement(React.Fragment, null, ...charts);
const chart = (id, works) => React.createElement(Chart, { key: id, id, works });

await render(page(chart("a"), chart("b"), chart("fine", true)));
ck("two histories that fail say so", seen.a.status === "failed" && seen.b.status === "failed" && seen.fine.status === "ready", seen);
await act(async () => { retryFailedHistories(); });
ck("Try again while it still fails: asked once more each, still failed", reads.a === 2 && reads.b === 2 && seen.a.status === "failed", reads);
up = true;
await act(async () => { retryFailedHistories(); });
ck("Try again once it answers: every failed chart on screen is drawn, the one that worked is not read again",
   seen.a.data === "line of a" && seen.b.data === "line of b" && reads.a === 3 && reads.fine === 1, { reads, seen });
await act(async () => { retryFailedHistories(); });
ck("nothing failed any more: nothing is read", reads.a === 3 && reads.b === 3, reads);
up = false;
await render(page(chart("a2")));
await render(page());
const before = reads.a2;
await act(async () => { retryFailedHistories(); });
ck("a chart that closed is never read again", reads.a2 === before, reads);

const said = (status, bar) => text(draw(h(ChartEmpty, { status, bar })));
ck("a chart and a thin bar that failed both offer it", /History could not be loaded\..*Try again/.test(said("failed")) && /Try again/.test(said("failed", true)), said("failed"));
ck("  ...no readings yet, or still loading, do not", !/Try again/.test(said("ready")) && !/Try again/.test(said("loading")), said("ready"));
done("✅ a history that could not be read is read again by Try again");
