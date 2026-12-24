// THE READINGS ARE WIRED (owner, 2026-12-24: "Each reading VESTA keeps also carries how many tickets and Inbox cards it
// holds, and which part of the page was busy during the longest stall"). utils/heldCounts and utils/busyMark are checked
// by themselves (held_counts, busy_mark); here the real App is opened over the pretend villa (as app_opens does) and the
// page itself must have said its counts and marked its work: without the lines in the ticket store, the Inbox's
// provider and the cards, a reading would carry nothing and no other check would notice.
import { register } from "node:module";
import { ck, done } from "../consistency/check.mjs";
// (the 3D view's file never arrives in Node: see app_opens)
register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === "@/components/canvas/BabylonCanvas") {
      return { url: "data:text/javascript," + encodeURIComponent("const never = new Promise(() => {}); export default function BabylonCanvas() { throw never; }"), shortCircuit: true };
    }
    return next(specifier, context);
  }`));
import { pretendDevice, pretendVilla } from "../consistency/villa.mjs";
pretendDevice({ search: "?view=3d" });
const React = (await import("react")).default;
const { renderToString } = await import("react-dom/server");
const { default: App } = await import("@/App");
const { default: ErrorBoundary } = await import("@/components/ErrorBoundary");
const { heldCounts } = await import("@/utils/heldCounts");
const { takeBusy, busySoFar } = await import("@/utils/busyMark");

const world = await pretendVilla({ role: "owner" });
ck("before the app is drawn, no count is said and nothing is marked", Object.keys(heldCounts()).length === 0 && busySoFar().busyName === undefined, heldCounts());
const err = console.error; console.error = () => {};
let html = "";
try { html = renderToString(React.createElement(ErrorBoundary, null, React.createElement(App, { world }))); } finally { console.error = err; }
ck("the app opened", html.includes("app-root"));

const held = heldCounts();
ck("the ticket store said how many tickets the page holds: the pretend villa's", held.tickets === world.fm.data.tickets.length && held.tickets > 0, [held, world.fm.data.tickets.length]);
ck("the Inbox said how many of VESTA's messages and of the villa's announcements it holds",
  held.messages === world.messages.vesta.items.length && held.announcements === world.messages.villa.items.length && held.messages > 0 && held.announcements > 0, held);
const marked = takeBusy();
ck("drawing the page marked its work: a reading names the longest piece", ["cards", "feedMerge", "inboxPlaces", "villaModel"].includes(marked.busyName) && marked.busyMs >= 0, marked);
done("✅ a reading carries the page's counts and names its marked work");
