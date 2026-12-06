// One "are you sure?" for every device command (hooks/useDeviceCommand; architecture review, 2026-12-06).
//
// Unlocking a door could be asked four ways: the lock window's button (DeviceAction), a list's "Turn all on" over
// locks (CommandButton), a list row's padlock (EntityRowToggle) and a window's linked switch. The row and the linked
// switch asked through useAskFirst with their own drawing: the row felt an unlock as an ordinary tap and never showed
// it waiting; the linked switch felt nothing, never waited and answered in a `danger` button. Every path is now the
// one device command, which draws its own question where the caller says.
//
// Driven under React itself (tests/consistency/fakedom.mjs): the real hooks each control path combines, with the ask
// each one builds from the villa's real rules (utils/devicePower), tapped, confirmed, and the lock then moving.
import { readFileSync } from "node:fs";
import { ck, done } from "../consistency/check.mjs";
import { mountRoot } from "../consistency/fakedom.mjs";

const felt = [];
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "node", vibrate: (p) => { felt.push(JSON.stringify(p)); return true; } }, configurable: true });
const { React, act, render } = mountRoot();
const h = React.createElement;
const { useDeviceCommand } = await import("@/hooks/useDeviceCommand");
const { useOptimisticToggle } = await import("@/hooks/useOptimisticToggle");
const { deviceSwitch, switchAsk } = await import("@/utils/devicePower");
const { bulkWords } = await import("@/config/activeDevices");
const { NOT_SENT } = await import("@/ha/serviceOutcome");
const { default: AskDialog } = await import("@/components/common/AskDialog");
const { default: InlineConfirm } = await import("@/components/common/InlineConfirm");

const ID = "lock.front", LABEL = "Front door";
const lockE = (state) => ({ entity_id: ID, state, attributes: {} });
/** The question each control path asks, as it builds it, for the door as it stands. */
const PATHS = {
  // LockPanel: switchAsk with the device's mapping, its question under the button above it
  "the lock window's Unlock (DeviceAction)": { where: "below", ask: () => switchAsk({ domain: "lock", service: "unlock" }, { label: LABEL }) },
  // BulkToggle: its own question over the devices it switches; over locks alone, turning on is an unlock
  "a list's Unlock over its locks (CommandButton)": { where: "dialog",
    ask: () => ({ question: `${bulkWords([ID], true)}?`, confirmLabel: "Unlock", firm: true }) },
  // useDeviceRows: deviceSwitch's answer; the switch is optimistic (useOptimisticToggle)
  "a list row's padlock (EntityRowToggle)": { where: "inline", optimistic: true, ask: (s) => deviceSwitch(lockE(s), ID, { label: LABEL }).ask },
  // useOpenPanelActions: the same answer, asked as a dialog
  "a window's linked switch": { where: "dialog", optimistic: true, ask: (s) => deviceSwitch(lockE(s), ID, { label: LABEL }).ask },
};

const got = {};
let sent = 0;
function Path({ name, state, refuse }) {
  const p = PATHS[name];
  const on = state === "unlocked";
  const send = () => { sent++; return refuse ? Promise.resolve(NOT_SENT) : Promise.resolve({ ok: true }); };
  const toggle = useOptimisticToggle(p.optimistic ? ID : undefined, on, send);
  got[name] = useDeviceCommand({ ask: p.ask(state), watch: p.optimistic ? on : state,
    send: p.optimistic ? toggle.toggle : send, where: p.where });
  return null;
}
const draw = (state, refuse = false) => render(h(React.Fragment, null,
  ...Object.keys(PATHS).map((name) => h(Path, { key: name, name, state, refuse }))));

const seen = {};
for (const name of Object.keys(PATHS)) {
  await draw("locked");
  felt.length = 0; sent = 0;
  await act(() => got[name].request());
  const asked = got[name].asking, drawn = got[name].question;
  const before = { sent, felt: felt.length };
  await act(() => got[name].confirm());
  const waiting = got[name].pending;
  seen[name] = { question: asked?.question, label: asked?.confirmLabel, before, sent, felt: [...felt], waiting, drawn };
}
await draw("unlocked");
for (const name of Object.keys(PATHS)) seen[name].after = got[name].pending;

const all = Object.values(seen);
const device = Object.entries(seen).filter(([n]) => !n.includes("CommandButton")).map(([, s]) => s);
ck("every path asks first: the first tap sends nothing and is not felt", all.every((s) => s.question && s.before.sent === 0 && s.before.felt === 0), seen);
ck("the window's button, the row's padlock and the linked switch ask the same words",
   device.every((s) => s.question === "Unlock Front door?" && s.label === "Confirm"), device.map((s) => s.question));
ck("the list's button asks its own question for what it switches", seen["a list's Unlock over its locks (CommandButton)"].question === "Unlock 1 lock?",
   seen["a list's Unlock over its locks (CommandButton)"].question);
ck("every unlock is felt the same, once, firm (haptics' success)", all.every((s) => s.sent === 1 && s.felt.join() === "[14,40,14]"), all.map((s) => s.felt));
ck("every path waits once sent, and stops waiting when the lock moves", all.every((s) => s.waiting === true && s.after === false),
   all.map((s) => [s.waiting, s.after]));
ck("each question is drawn where its caller said, with the same answer: never `danger`",
   Object.entries(seen).every(([n, s]) => s.drawn?.type === (PATHS[n].where === "dialog" ? AskDialog : InlineConfirm) && !s.drawn.props.danger));

// a refused command ends the waiting at once, through the optimistic switch as through a plain button
{
  await draw("locked", true);
  const name = "a list row's padlock (EntityRowToggle)";
  await act(() => got[name].request());
  await act(() => got[name].confirm());
  await act(() => new Promise((r) => setTimeout(r, 0)));
  ck("a refused unlock from a row stops waiting at once", got[name].pending === false);
}
// an ordinary command is an ordinary tap
{
  await draw("unlocked");
  felt.length = 0;
  await act(() => got["a list row's padlock (EntityRowToggle)"].request());
  ck("locking (no question) is sent at once and felt as a tap", felt.join() === "10" && got["a list row's padlock (EntityRowToggle)"].pending === true, felt);
}
const bulk = readFileSync(new URL("../../src/components/panels/BulkToggle.tsx", import.meta.url), "utf8");
ck("the list's button over locks alone asks firm when it unlocks (as driven above)", /ask=\{\{ question: `\$\{words\}\?`, confirmLabel, firm: locks && !anyOn \}\}/.test(bulk));

done("✅ one \"are you sure?\" for every device command");
