// A notice that goes by itself knows its own time (architecture review, 2026-12-06; owner, 2026-10-29: the notices'
// time "consistently and centrally defined … once the timer expires the pill shall disappear"). Every notice says how
// it leaves (components/hud/Notice `leaves`) and the notices' one piece runs the clock: the room's strip, a problem, an
// announcement and "Saved" no longer start timers of their own.
//
// Driven under React itself (tests/consistency/fakedom.mjs, its elements given just enough to hold children) on a fake
// clock: a notice mounted, the clock moved on, and what the notice told its caller read.
import { mock } from "node:test";
import { ck, done } from "../consistency/check.mjs";
import { mountRoot } from "../consistency/fakedom.mjs";
// each notice on a root of its own; its elements hold their children, nothing more (no layout, no events)
const node = (nodeType, tag) => ({
  nodeType, tagName: tag, nodeName: tag, style: { setProperty() {} }, childNodes: [], ownerDocument: document,
  get firstChild() { return this.childNodes[0] ?? null; },
  setAttribute() {}, removeAttribute() {}, addEventListener() {}, removeEventListener() {},
  appendChild(c) { this.childNodes.push(c); return c; }, insertBefore(c) { this.childNodes.push(c); return c; },
  removeChild(c) { this.childNodes = this.childNodes.filter((x) => x !== c); return c; },
});
function root() {
  const r = mountRoot();
  document.createElement = (tag) => node(1, tag.toUpperCase());
  document.createElementNS = (_ns, tag) => node(1, tag.toUpperCase());
  document.createTextNode = (t) => ({ ...node(3, "#text"), nodeValue: t, data: t });
  return r;
}
const { React, act } = root();
const h = React.createElement;
const { NoticeView, noticeTime } = await import("@/components/hud/Notice");
const { ANNOUNCEMENT_NOTICE_MS, SHORT_NOTICE_MS } = await import("@/messages/announcements");

mock.timers.enable({ apis: ["setTimeout", "Date"] });
const later = (ms) => act(() => { mock.timers.tick(ms); });

/** Mount one notice that `leaves` as said; how many times it told its caller it went. */
async function mounted(leaves, more = {}) {
  const told = { gone: 0 };
  await root().render(h(NoticeView, { tone: "info", icon: null, leaves, onGone: () => told.gone++, ...more }, "words"));
  return told;
}

console.log("\n  a notice that passes goes after the notices' one time, telling its caller once");
{
  const told = await mounted("passes");
  await later(ANNOUNCEMENT_NOTICE_MS - 1);
  ck("still there a moment before its time", told.gone === 0, told);
  await later(1);
  ck("  ...gone at its time", told.gone === 1, told);
  await later(ANNOUNCEMENT_NOTICE_MS * 3);
  ck("  ...and told once", told.gone === 1, told);
}

console.log("\n  a short confirmation goes after the short time, defined once next to the notices' time");
{
  const told = await mounted("short");
  await later(SHORT_NOTICE_MS - 1);
  ck("still there a moment before its time", told.gone === 0, told);
  await later(1);
  ck("  ...gone at the short time", told.gone === 1, told);
  ck("  ...which is shorter than the notices' time (kept at 3.5s, the owner not yet asked otherwise)",
     noticeTime("short") === SHORT_NOTICE_MS && SHORT_NOTICE_MS < ANNOUNCEMENT_NOTICE_MS && noticeTime("passes") === ANNOUNCEMENT_NOTICE_MS);
}

console.log("\n  a notice that stays has no clock");
for (const leaves of ["lasts", "untilClosed", "tapped"]) {
  const told = await mounted(leaves, leaves === "tapped" ? { onTap: () => {} } : {});
  await later(ANNOUNCEMENT_NOTICE_MS * 10);
  ck(`"${leaves}": still there long after the notices' time`, told.gone === 0 && noticeTime(leaves) === null, told);
}

console.log("\n  a finger or the mouse on a notice holds its clock; it runs on with the time that was left");
{
  const { useNoticeClock } = await import("@/components/hud/Notice");
  const told = { gone: 0 };
  let hold;
  const Held = () => { hold = useNoticeClock("passes", () => told.gone++); return null; };
  await root().render(h(Held));
  await later(4_000);
  await act(() => hold(true));
  await later(ANNOUNCEMENT_NOTICE_MS * 3);
  ck("held: still there long after its time", told.gone === 0, told);
  await act(() => hold(false));
  await later(ANNOUNCEMENT_NOTICE_MS - 4_000 - 1);
  ck("  ...let go: still there a moment before the time it had left", told.gone === 0, told);
  await later(1);
  ck("  ...and gone when it has run", told.gone === 1, told);
}

done("✅ a notice that goes by itself goes after its own time, once; one that stays has no clock");
