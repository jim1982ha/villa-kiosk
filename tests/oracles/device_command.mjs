// One "are you sure?" for every device command (hooks/useDeviceCommand; architecture review, 2026-12-06).
//
// Unlocking a door could be asked four ways: the lock window's button (DeviceAction), a list's "Turn all on" over
// locks (CommandButton), a list row's padlock (EntityRowToggle) and a window's linked switch. The row and the linked
// switch asked through useAskFirst with their own drawing: the row felt an unlock as an ordinary tap and never showed
// it waiting; the linked switch felt nothing, never waited and answered in a `danger` button. Every path is now the
// one device command. ⚠️ AND EVERY QUESTION OF THE APP IS ONE DIALOG (owner, 2027-01-01: "I want a single code base for
// all of these confirmation, as it's the same feature"): a lock's, a list's, a siren's, a card's, a delete's alike.
//
// Driven under React itself (tests/consistency/fakedom.mjs): the real hooks each control path combines, with the ask
// each one builds from the villa's real rules (utils/devicePower), tapped, confirmed, and the lock then moving.
import { ck, done } from "../consistency/check.mjs";
import { mountRoot } from "../consistency/fakedom.mjs";

const felt = [];
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "node", vibrate: (p) => { felt.push(JSON.stringify(p)); return true; } }, configurable: true });
const { React, act, render } = mountRoot();
const h = React.createElement;
const { useDeviceCommand } = await import("@/hooks/useDeviceCommand");
const { useOptimisticToggle } = await import("@/hooks/useOptimisticToggle");
const { deviceSwitch, switchAsk } = await import("@/utils/devicePower");
const { bulkMessage, bulkWords } = await import("@/config/activeDevices");
const { NOT_SENT } = await import("@/ha/serviceOutcome");
const { default: AskDialog } = await import("@/components/common/AskDialog");

const ID = "lock.front", LABEL = "Front door";
const lockE = (state) => ({ entity_id: ID, state, attributes: {} });
/** The question each control path asks, as it builds it, for the door as it stands. */
const PATHS = {
  // LockPanel: switchAsk with the device's mapping, as the window builds it
  "the lock window's Unlock (DeviceAction)": { ask: () => switchAsk({ domain: "lock", service: "unlock" }, { label: LABEL }) },
  // BulkToggle: its own question over the devices it switches; over locks alone, turning on is an unlock
  "a list's Unlock over its locks (CommandButton)": {
    ask: () => ({ question: `${bulkWords([ID], true)}?`, message: bulkMessage([ID], true, () => LABEL, () => true), confirmLabel: "Unlock" }) },
  // useDeviceRows: deviceSwitch's answer; the switch is optimistic (useOptimisticToggle)
  "a list row's padlock (EntityRowToggle)": { optimistic: true, ask: (s) => deviceSwitch(lockE(s), ID, { label: LABEL }).ask },
  // useOpenPanelActions: the same answer
  "a window's linked switch": { optimistic: true, ask: (s) => deviceSwitch(lockE(s), ID, { label: LABEL }).ask },
};

const got = {};
let sent = 0;
function Path({ name, state, refuse }) {
  const p = PATHS[name];
  const on = state === "unlocked";
  const send = () => { sent++; return refuse ? Promise.resolve(NOT_SENT) : Promise.resolve({ ok: true }); };
  const toggle = useOptimisticToggle(p.optimistic ? ID : undefined, on, send);
  got[name] = useDeviceCommand({ ask: p.ask(state), watch: p.optimistic ? on : state,
    send: p.optimistic ? toggle.toggle : send });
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
ck("every question says under it what unlocking means (owner, 2027-01-01), the list's which locks too",
   device.every((s) => s.drawn?.props.message === "The door can be opened by any person until it is locked again.")
   && seen["a list's Unlock over its locks (CommandButton)"].drawn?.props.message === "Front door can be opened by any person until it is locked again.",
   all.map((s) => s.drawn?.props.message));
{
  const name = (id) => id.split(".")[1];
  const isLock = (id) => id.startsWith("lock.") || id === "switch.gate";       // a relay placed as a lock is a lock
  const said = [[["light.a", "light.b"], false], [["light.a", "fan.b", "light.c", "light.d", "light.e", "lock.f"], true],
    [["lock.a", "switch.gate"], true], [["lock.a"], false]].map(([ids, on]) => bulkMessage(ids, on, name, isLock));
  ck("  ...a list's Turn all on/off names its devices, three then how many more; every lock it unlocks is named",
     said.join(" | ") === "a and b. | a, b, c and 2 more. f can be opened by any person until it is locked again. | a and gate can be opened by any person until they are locked again. | a.", said);
}
ck("every unlock is felt the same, once, firm (haptics' success)", all.every((s) => s.sent === 1 && s.felt.join() === "[14,40,14]"), all.map((s) => s.felt));
ck("every path waits once sent, and stops waiting when the lock moves", all.every((s) => s.waiting === true && s.after === false),
   all.map((s) => [s.waiting, s.after]));
ck("every one is asked in the app's one dialog, the question its title, the green answer",
   all.every((s) => s.drawn?.type === AskDialog && s.drawn.props.title === s.question && s.drawn.props.confirmLabel === s.label && !s.drawn.props.danger));

// a question the device has since made wrong closes, and never comes back by itself
{
  const name = "the lock window's Unlock (DeviceAction)";
  await draw("locked");
  sent = 0;
  await act(() => got[name].request());
  const open = !!got[name].question;
  await draw("unlocking"); await draw("unlocked");
  const gone = got[name].question === null;
  await draw("locked");
  await act(() => got[name].confirm());
  ck("the door unlocked by someone else: the question closes, does not come back once it locks again, and sends nothing",
     open && gone && got[name].question === null && sent === 0, { open, gone, sent });
  await act(() => got[name].request());
  await act(() => got[name].cancel());
  ck("Cancel closes it and sends nothing", got[name].question === null && sent === 0, sent);
}

// Every other button that asks: pressed as drawn, its tree read where it is drawn (no markup needed)
{
  const { default: AskFirstButton } = await import("@/components/common/AskFirstButton");
  const { default: WorkButtons } = await import("@/components/fm/WorkButtons");
  const { default: RecordCard } = await import("@/components/fm/RecordCard");
  const { default: BinButton } = await import("@/components/common/BinButton");
  const { useConfirmDialog } = await import("@/hooks/useConfirmDialog");
  const { pressSiren } = await import("@/components/panels/CameraDeviceButtons");
  const { ticketActions } = await import("@/fm/deviceWork");
  const walk = (n, hit) => { if (!n || typeof n !== "object") return; if (Array.isArray(n)) { n.forEach((c) => walk(c, hit)); return; }
    hit(n); for (const v of Object.values(n.props ?? {})) if (v && typeof v === "object") walk(v, hit); };
  const all = (tree, is) => { const out = []; walk(tree, (n) => { if (is(n)) out.push(n); }); return out; };
  const named = (name) => (n) => n.type?.name === name;
  const runs = [];
  const did = (what) => () => { runs.push(what); };
  // the element whose own hook asks, found in what its card draws
  const asking = all(WorkButtons({ actions: ticketActions([{ id: "t", stage: "ticket" }]), cardKey: "t",
    work: { problemFor: () => null, press: (_k, a, o) => runs.push(`${a.kind} ${o?.confirmed}`) } }), named("AskingWorkButton"))[0];
  const binned = all(RecordCard({ title: "Filter", framed: false, bin: { label: "Remove Filter", run: did("bin"),
    ask: { question: "Remove Filter?", message: "Recorded completions are retained.", confirmLabel: "Remove", danger: true } } }), named("BinnedBar"))[0];
  const BUTTONS = {
    "a button that deletes (AskFirstButton)": { el: h(AskFirstButton, { ask: { question: "Delete All 3 tasks?", confirmLabel: "Delete All", danger: true }, onConfirm: did("all") }, "Delete All"),
      press: (t) => all(t, (n) => n.props?.onClick)[0].props.onClick(), does: "all", plain: true },
    "a ticket's No Action Needed": { el: asking, press: (t) => all(t, (n) => n.props?.onClick)[0].props.onClick(), does: "closeTicket true" },
    "a card's bin": { el: binned, press: (t) => all(t, (n) => n.type === BinButton)[0].props.onPress(), does: "bin", plain: true },
  };
  for (const [name, b] of Object.entries(BUTTONS)) {
    let tree;
    const Probe = () => { tree = b.el.type(b.el.props); return null; };
    await render(h(Probe)); runs.length = 0; felt.length = 0;
    const box = () => all(tree, (n) => n.type === AskDialog)[0];
    const quiet = !box();
    await act(() => b.press(tree));
    const asked = box(), before = runs.length + felt.length;
    await act(() => asked?.props.onCancel());
    const cancelled = !box() && runs.length === 0;
    await act(() => b.press(tree));
    await act(() => box()?.props.onConfirm());
    ck(`${name}: asks in the one dialog, does nothing before the yes, once after it`,
       quiet && !!asked && before === 0 && cancelled && runs.join() === b.does && felt.join() === "[14,40,14]" && !box()
       && !!asked.props.danger === !!b.plain, { asked: asked?.props, runs, felt });
  }
  // THE SIREN NEEDS A PERSON (CLAUDE.md): its real press, asked in the same dialog
  let siren; const calls = [];
  const Siren = () => { siren = useConfirmDialog(); return null; };
  const pressIt = () => pressSiren({ sounding: false, siren: "siren.cam", name: "Gate", ask: siren.ask, sent: () => {},
    callService: (d, s) => { calls.push(`${d}.${s}`); } });
  await render(h(Siren));
  await act(pressIt);
  const drawn = siren.dialog;
  await act(() => drawn.props.onCancel());
  const quiet = calls.length === 0;
  await act(pressIt);
  await act(() => siren.dialog.props.onConfirm());
  ck("the siren: the one dialog, silent after Cancel, sounded once by the yes",
     drawn.type === AskDialog && drawn.props.title === "Sound the siren?" && quiet && calls.join() === "siren.turn_on" && siren.dialog === null, calls);
}

// The popup is the card's own only to React: a tap beside it, or a press held on it, is never the card's
{
  const { default: DialogLayer } = await import("@/components/common/DialogLayer");
  const { useLongPress } = await import("@/hooks/useLongPress");
  const { HOLD_MS_DESTRUCTIVE } = await import("@/utils/tapThresholds");
  let tree, row, held = 0, closed = 0, stopped = 0;
  const Layer = () => { tree = DialogLayer({ className: "modal-backdrop", onClick: () => { closed++; }, children: null }); return null; };
  const Row = () => { row = useLongPress(() => { held++; }); return null; };
  document.querySelector = () => null;
  globalThis.location ??= { pathname: "/" };
  await render(h(React.Fragment, null, h(Layer), h(Row)));
  tree.props.onClick({ stopPropagation: () => { stopped++; } });
  ck("a tap beside the popup closes it, and goes no further (it opened the card that asked)", closed === 1 && stopped === 1, { closed, stopped });
  const on = (inside) => row.onPointerDown({ currentTarget: { contains: () => inside }, target: {}, clientX: 0, clientY: 0 });
  on(false); await new Promise((r) => setTimeout(r, HOLD_MS_DESTRUCTIVE + 50));
  const fromPopup = held;
  on(true); await new Promise((r) => setTimeout(r, HOLD_MS_DESTRUCTIVE + 50));
  ck("a press held on the popup never starts the card's erase; held on the card, it does", fromPopup === 0 && held === 1, { fromPopup, held });
}

// Tab in the popup over a window: Cancel, then the yes, round again; the window under it takes nothing
{
  const { useModalA11y } = await import("@/hooks/useModalA11y");
  const keys = [];
  window.addEventListener ??= () => {}; window.removeEventListener ??= () => {};
  globalThis.history ??= { state: null, pushState() {}, replaceState() {}, back() {}, go() {} };
  const { addEventListener, removeEventListener } = document;
  document.addEventListener = (type, fn) => { if (type === "keydown") keys.push(fn); };
  document.removeEventListener = (type, fn) => { if (keys.includes(fn)) keys.splice(keys.indexOf(fn), 1); };
  document.contains = () => true;
  globalThis.getComputedStyle ??= () => ({ visibility: "visible" });
  const button = (name) => ({ name, offsetParent: {}, tabIndex: 0, focus() { document.activeElement = this; } });
  const box = (...items) => ({ items, querySelector: () => null, querySelectorAll: () => items, contains: (x) => items.includes(x), setAttribute() {}, focus() {} });
  const under = box(button("Edit"), button("Close")), popup = box(button("Cancel"), button("Confirm"));
  const Dialog = ({ node }) => { useModalA11y(() => {}).current = node; return null; };
  await render(h(React.Fragment, null, h(Dialog, { key: "w", node: under })));
  await render(h(React.Fragment, null, h(Dialog, { key: "w", node: under }), h(Dialog, { key: "q", node: popup })));
  // the browser's own Tab, when nobody took the key: the next button
  const tab = () => { let taken = false; for (const fn of [...keys]) fn({ key: "Tab", shiftKey: false, preventDefault: () => { taken = true; }, stopPropagation() {} });
    if (!taken) popup.items[popup.items.indexOf(document.activeElement) + 1]?.focus(); return document.activeElement?.name; };
  const first = document.activeElement?.name, went = [tab(), tab()];
  ck("Tab in the popup goes from Cancel to the yes, then round", first === "Cancel" && went.join() === "Confirm,Cancel", { first, went });
  await render(h(React.Fragment, null, h(Dialog, { key: "w", node: under })));
  under.items[1].focus();
  tab();
  ck("  ...the popup gone, the window answers Tab again", document.activeElement?.name === "Edit", document.activeElement?.name);
  Object.assign(document, { addEventListener, removeEventListener, activeElement: null });
}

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

done("✅ one \"are you sure?\", for a device and for everything else");
