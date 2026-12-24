// A `frames` reading names what was busy in its window (owner, 2026-12-24: "which part of the page was busy during the
// longest stall. One reading then names the cause"): the longest marked call of the window, cleared when the window is
// taken, a call that throws timed all the same; and the browser's long animation frame said in short names, no host.
import { ck, done } from "../consistency/check.mjs";
const { busy, takeBusy, noteLongFrame, noteLongTask, longFrameCause } = await import("@/utils/busyMark");
const { beginSpan } = await import("@/utils/perfSpans");

// a clock the test moves: a marked call "takes" what it adds
let now = 1000;
const realNow = performance.now;
performance.now = () => now;
const takes = (ms, value) => () => { now += ms; return value; };

takeBusy();
ck("a window with no marked work says nothing", Object.values(takeBusy()).every((v) => v === undefined), takeBusy());

const got = busy("cards", takes(12, "the cards"));
busy("villaModel", takes(48.26));
busy("feedMerge", takes(5));
ck("a marked call hands back what it made", got === "the cards", got);
const first = takeBusy();
ck("the window's longest marked call is the one named, with its time", first.busyName === "villaModel" && first.busyMs === 48.3, first);
const after = takeBusy();
ck("taking the window clears it: the next reading names nothing of the last", after.busyName === undefined && after.busyMs === undefined, after);

busy("feedMerge", takes(3));
const small = takeBusy();
ck("  ...and a shorter call of the next window is named in it", small.busyName === "feedMerge" && small.busyMs === 3, small);

let thrown = null;
try { busy("ticketsApply", () => { now += 70; throw new Error("refused"); }); } catch (e) { thrown = e; }
const failed = takeBusy();
ck("a marked call that throws still throws", thrown?.message === "refused", thrown);
ck("  ...and is timed all the same", failed.busyName === "ticketsApply" && failed.busyMs === 70, failed);

const end = beginSpan("indexMeshes");
now += 90;
end();
busy("cards", takes(20));
const span = takeBusy();
ck("a span timed for the freeze records counts as marked work too", span.busyName === "indexMeshes" && span.busyMs === 90, span);

// the browser's own account
const frame = {
  startTime: 5000, duration: 124.04, styleAndLayoutStart: 5110,
  scripts: [
    { duration: 9, invokerType: "event-listener", invoker: "BUTTON.onclick", sourceFunctionName: "press", sourceURL: "https://localhost:8123/app/assets/index-a1b2.js" },
    { duration: 96.44, invokerType: "user-callback", invoker: "MessagePort.onmessage", sourceFunctionName: "performWorkUntilDeadline",
      sourceURL: "https://localhost:8123/app/assets/vendor-c3d4.js?v=7#x" },
  ],
};
noteLongFrame({ startTime: 4000, duration: 60, scripts: [] });
noteLongFrame(frame);
noteLongFrame({ startTime: 6000, duration: 80, scripts: [] });
const laf = takeBusy();
ck("the window's longest long animation frame is the one read", laf.lafMs === 124, laf);
ck("  ...by its longest script: who started it, on what, the function", laf.lafScriptMs === 96.4 && laf.lafBy === "user-callback"
  && laf.lafAt === "MessagePort.onmessage" && laf.lafFn === "performWorkUntilDeadline", laf);
ck("  ...and the file by its name alone, no host", laf.lafSrc === "vendor-c3d4.js" && !JSON.stringify(laf).includes("localhost"), laf);
ck("  ...with the end of the frame spent on layout", laf.lafLayoutMs === 14, laf);
ck("  ...and it is cleared with the window", takeBusy().lafMs === undefined);

const moduleFrame = longFrameCause({ startTime: 0, duration: 70, scripts: [{ duration: 66, invokerType: "module-script",
  invoker: "https://localhost:8123/app/assets/" + "n".repeat(90) + ".js" }] });
ck("a script named by its address is said by its file's name, cut to 60 characters",
  moduleFrame.lafAt === "n".repeat(60) && moduleFrame.lafFn === undefined, moduleFrame);
const { shortName, busySoFar } = await import("@/utils/busyMark");
ck("an address ending on no file says nothing: no host, no port, no last part of a path",
  shortName("https://localhost:8123") === undefined && shortName("https://localhost/api/hassio_ingress/TOKEN123") === undefined
  && shortName("https://localhost/app/") === undefined, [shortName("https://localhost:8123"), shortName("https://localhost/api/hassio_ingress/TOKEN123")]);
ck("  ...an address inside a name is cut out of it", shortName("IFRAME[src=https://localhost].onload") === "IFRAME[src=].onload", shortName("IFRAME[src=https://localhost].onload"));
ck("  ...an element's id never leaves", shortName("DIV#secret-badge.onclick") === "DIV");
ck("a name of 60 characters is kept whole, one of 61 is cut to 60", shortName("a".repeat(60)) === "a".repeat(60) && shortName("a".repeat(61)) === "a".repeat(60));
busy("peeked", () => { now += 12; });
ck("the longest marked work can be read and left in place (the freeze reading)", busySoFar().busyName === "peeked" && busySoFar().busyMs === 12 && takeBusy().busyName === "peeked", busySoFar());
const noScript = longFrameCause({ startTime: 0, duration: 55 });
ck("a long frame that ran no script says its length alone", noScript.lafMs === 55 && noScript.lafBy === undefined && noScript.lafScriptMs === undefined, noScript);

noteLongTask(60, "self");
noteLongTask(140, "same-origin-descendant");
const task = takeBusy();
ck("where only long tasks are reported, the longest one's attribution is carried", task.longBy === "same-origin-descendant" && task.lafMs === undefined, task);
ck("a reading keeps only what spoke (the rest is left out of what is sent)", !("lafMs" in JSON.parse(JSON.stringify(task))) && !("busyName" in JSON.parse(JSON.stringify(task))));

performance.now = realNow;
done("✅ a reading names the longest marked work and the browser's longest frame of its window");
