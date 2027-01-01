// Who opened a ticket: shown in its Edit ticket form, corrected only under the superadmin code, its change told in the
// ticket's Status (owner, 2026-12-30: "i want it to appear but it shall not be editable, unless user long press on it
// and enter the superadmin PIN code"; "rename `Who's handling it` to `Who opened it`", "move it below `Title` field").
// The lock itself is the add-on's: tests/store-doors.py. And, the same day: a Tickets card opens by its Edit button
// alone, its photos openable; a saved snapshot's card says that day's result, no card an empty strip.
import { ck, done } from "../consistency/check.mjs";
import { h, text } from "../consistency/screen.mjs";
import { mountRoot } from "../consistency/fakedom.mjs";
const { applyFmCommand } = await import("@/fm/fmCommands");
const { faultHistory, faultMove } = await import("@/fm/faultNotes");
const { faultOrigin } = await import("@/fm/faultOrigin");
const { mergeTicket } = await import("@/fm/fmApi");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");

const AT = "2026-12-01T08:00:00.000Z", LATER = "2026-12-02T08:00:00.000Z";
const opened = { id: "t1", title: "Pump", status: "in_progress", openedAt: AT, photoIds: ["p1"],
  updates: [{ at: AT, status: "in_progress", photoIds: [], by: "Owner", role: "owner", who: "First name", note: "Looking at it" }] };
const doc = (t) => ({ ...structuredClone(EMPTY_FM_DATA), tickets: [t] });
const correct = (t, opener, now = LATER, patch = {}) => applyFmCommand(doc(t), { type: "updateTicket", id: "t1", patch, opener }, { now, id: () => "x", by: "owner" }).tickets[0];
const lines = (t) => faultHistory(t).map((s) => s.note);

console.log("  a name corrected:");
{
  const t = correct(opened, "Second name");
  ck("the card and its origin say the new name; the step keeps the one first given",
     faultMove(t).who === "Second name" && faultOrigin(t, () => undefined) === "Opened by Second name in the Cockpit."
     && t.updates[0].who === "First name", t);
  ck("  ...its Status tells the change, who made it and when, after the step",
     faultHistory(t).map((s) => `${s.at} ${s.note}`).join("|") === `${AT} Looking at it|${LATER} Who opened it changed from First name to Second name (by Owner)`, faultHistory(t));
  const gone = correct(t, "", "2026-12-03T08:00:00.000Z");
  ck("  ...taken away: Not given, the card names the profile again",
     lines(gone).at(-1) === "Who opened it changed from Second name to Not given (by Owner)" && faultMove(gone).who === "Owner", lines(gone));
  ck("  ...the same name again, or a save without one: no line", correct(opened, " First name ").whoChanges === undefined
     && applyFmCommand(doc(opened), { type: "updateTicket", id: "t1", patch: { title: "Pump 2" } }, { now: LATER, id: () => "x", by: "owner" }).tickets[0].whoChanges === undefined);
  const noted = { ...opened, updates: [...opened.updates, { at: LATER, status: "in_progress", kind: "noted", note: "Reminder sent", photoIds: [] }] };
  const both = mergeTicket(opened, correct(opened, "Second name"), noted);
  ck("  ...another device's step meanwhile: both kept, the opening step once",
     both.whoChanges === undefined && both.item.whoChanges.length === 1 && both.item.updates.length === 2, both);
}

{
  // two devices opening the same fault: the second step opens nothing, so no name changes without the code
  const twice = { ...opened, updates: [...opened.updates, { at: LATER, status: "in_progress", photoIds: [], by: "Owner", who: "Other" }] };
  ck("  ...a second opening step on a ticket in progress: the name stays the first's", faultMove(twice).who === "First name", faultMove(twice));
  const again = { ...twice, updates: [opened.updates[0], { at: "2026-12-01T12:00:00.000Z", status: "resolved", photoIds: [] }, twice.updates[1]] };
  ck("  ...closed and opened again: the new opener's", faultMove(again).who === "Other", faultMove(again));
}

console.log("\n  a correction whose answer is lost (the real sync machine, a store with the add-on's rule):");
{
  const { SyncedDocument } = await import("@/utils/syncedDocument");
  const F = await import("@/fm/fmApi");
  const t2 = { ...structuredClone(opened), id: "t2" };
  let store = { ...structuredClone(EMPTY_FM_DATA), tickets: [structuredClone(opened), t2] }, rev = 1, lost = false;
  const names = (d) => JSON.stringify(d.tickets.map((t) => t.whoChanges ?? []));
  const save = (code) => async (next, r) => {
    if (Number(r) !== rev) return { ok: false, conflict: true };
    if (names(next) !== names(store) && !code) return { ok: false, conflict: false, refused: true, message: "code" };
    store = structuredClone(next); rev++;
    if (lost) throw new Error("answer lost");
    return { ok: true, rev: String(rev) };
  };
  const sync = new SyncedDocument({ fetch: async () => ({ doc: structuredClone(store), rev: String(rev), raw: {} }), save: save(false),
    diff: F.diffFmData, isEmpty: F.fmDiffIsEmpty, apply: F.applyToStore, rebase: (_b, f) => f, empty: EMPTY_FM_DATA }, null);
  let screen = (await sync.pull(() => EMPTY_FM_DATA, () => true)).fetched.doc;
  const k = (now) => ({ now, id: () => `x${now}`, by: "owner" });
  const before = screen, next = applyFmCommand(screen, { type: "updateTicket", id: "t1", patch: {}, opener: "Second name" }, k(LATER));
  lost = true; const first = await sync.push(next, save(true)); lost = false;
  screen = F.applyFmDiff(next, F.diffFmData(next, before));   // undone on the screen, as a coded write that did not answer
  screen = applyFmCommand(screen, { type: "closeTickets", ids: ["t2"] }, k("2026-12-02T09:00:00.000Z"));
  const second = await sync.push(screen);
  if (second.ok) screen = F.foldOthers(screen, second).doc;
  ck("the next save of another ticket lands, and the correction stays in the store and comes back on the screen",
     !first.ok && second.ok && store.tickets[1].status === "resolved" && store.tickets[0].whoChanges?.length === 1
     && screen.tickets[0].whoChanges?.length === 1 && screen.tickets[1].status === "resolved", [first, second.ok, second.reason, names(store), names(screen)]);
  ck("  ...and nothing is left to send", !sync.isAhead(screen) && !sync.hasUnsaved);
}

console.log("\n  on screen:");
const { pretendVilla, withinVilla } = await import("../consistency/villa.mjs");
const { renderToStaticMarkup } = await import("react-dom/server");
const world = await pretendVilla({ role: "owner" });
globalThis.window = globalThis.window ?? { location: { pathname: "/" } };
const markup = async (el) => renderToStaticMarkup(await withinVilla(world, el));
{
  const { default: FaultForm } = await import("@/components/fm/FaultForm");
  const { default: StageForm } = await import("@/components/fm/StageForm");
  const form = (editing) => markup(h(FaultForm, { editing, deviceOptions: [], onDone() {} }));
  // owner, 2026-12-30: "show it as a pill next to the date, in the header … the pill must be: opened by ###, on ###";
  // 2026-12-31: "Remove 'opened by' in the pill to make it shorter. Just use 'by'"
  // "inverse Title and Device field, in edit mode"; "keep the blue header to display the title Edit ticket"
  const { momentText } = await import("@/utils/dateText");
  const pill = `by First name, on ${momentText(AT)}`;
  const mine = await form(opened);
  const said = text(mine);
  ck("Edit ticket: its card's blue header holds the title and one pill, who opened it and when; then Title, then Device; no box for the name",
     said.startsWith(`|Edit ticket|${pill}|Title|Device (search, or type one not listed)|`) && /class="fm-record-strip strip-moving"/.test(mine)
     && !/value="First name"/.test(mine) && !said.includes("Who opened it"), said);
  // the shortest name's pill is the long kind, which its name's line makes room for (07-facility.css); a date's is not
  const { default: RecordCard } = await import("@/components/fm/RecordCard");
  const wraps = async (when) => /fm-record-when long/.test(await markup(h(RecordCard, { title: "Pump", when })));
  ck("  ...its pill is the long kind, however short the name; a plain date's is not",
     await wraps(`by X, on ${momentText(AT)}`) && !(await wraps(`Before ${momentText(AT)}`)), momentText(AT));
  // owner, 2026-12-31: "the right pill appears on the same line as the title … If the title is too long, truncate it with '...'"
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../../src/styles/07-facility.css", import.meta.url), "utf8");
  const named = /\n\.fm-record-strip:has\(> \.fm-record-when\.long\) > \.fm-record-name \{([^}]*)\}/.exec(css)?.[1] ?? "";
  ck("  ...on its device's line: the name gives way, cut on one line; no strip but one whose title is all it says lets the pill go under",
     /flex: 0 1 auto; min-width: 0;/.test(named) && /line-clamp: 1/.test(named)
     && css.split("\n").filter((l) => /fm-record-strip/.test(l) && /flex-wrap: wrap/.test(l) && /when\.long/.test(l)).every((l) => /fm-record-strip:has\(\.fm-name-whole\)/.test(l)), named);
  const { who: _w, ...nameless } = opened.updates[0];
  ck("  ...no name given: the profile that opened it", text(await form({ ...opened, updates: [nameless] })).includes(`|by Owner, on ${momentText(AT)}|`));
  const fault = text(await form({ ...opened, status: "open", updates: [{ ...nameless, status: "open" }] })), fresh = text(await form(undefined));
  ck("  ...a fault nobody took on: its date alone in the pill; a new ticket: its device first, as before",
     /^\|Edit fault\|\d\d\/\d\d\/\d{4} \d\d:\d\d\|Title\|/.test(fault) && /^\|Open a ticket\|Device/.test(fresh) && !/\|by /.test(fault + fresh), [fault, fresh]);
  // owner, 2026-12-31: "i don't see this field in the ticket (re)creation"; "make sure the header is also well formatted"
  const blank = await markup(h(FaultForm, { deviceOptions: [], onDone() {} }));
  ck("a new ticket: the same blue header, and who opened it asked, optional", /class="fm-record-strip strip-moving"/.test(blank)
     && text(blank).includes("|Title|Who opened it (optional)|Details"), text(blank));
  const made = (who) => applyFmCommand(doc(), { type: "addTicket", asTicket: true, who, ticket: { title: "Pump", photoIds: [] } }, { now: AT, id: () => "n", by: "owner" }).tickets.at(-1);
  ck("  ...the name given is its opener, none is the profile's", faultMove(made(" First name ")).who === "First name" && faultMove(made("")).who === "Owner", made("x"));
  const shut = { ...opened, status: "resolved", resolvedAt: LATER, updates: [...opened.updates, { at: LATER, status: "resolved", kind: "cleared", photoIds: [], by: "VESTA Agent" }] };
  const again = text(await markup(h(StageForm, { tickets: [shut], to: "in_progress", onClose() {} })));
  ck("a closed ticket put back in progress: Reopen, its opener not asked again", again.includes("Reopen") && !again.includes("Who opened it"), again);
  const red = await markup(h(FaultForm, { editing: opened, tone: "danger", deviceOptions: [], onDone() {} }));
  ck("  ...an edited one keeps its card's colour", /strip-danger/.test(red) && !/strip-moving/.test(red));
  const stage = async (to) => text(await markup(h(StageForm, { tickets: [opened], to, onClose() {} })));
  ck("opening a ticket asks \"Who opened it\", closing it \"Who did the work\"",
     (await stage("in_progress")).includes("|Who opened it (optional)|") && (await stage("resolved")).includes("|Who did the work (optional)|"));

  const { default: TicketsTab } = await import("@/components/fm/TicketsTab");
  world.fm.data.tickets.push({ ...opened, deviceLabel: "Pump" });
  const tab = await markup(h(TicketsTab, { onOpenEntity() {}, deviceOptions: [] }));
  // a ticket of an alert: VESTA's Status, then what only its record knows
  const gate = world.fm.data.tickets.find((t) => t.alertNumber === 212);
  gate.whoChanges = [{ of: gate.updates.find((u) => u.status === "in_progress")?.at ?? "", who: "Second name", was: "", at: LATER, by: "Owner", role: "owner" }];
  const alerts = text(await markup(h(TicketsTab, { onOpenEntity() {}, deviceOptions: [] })));
  ck("a corrected name is told in an alert's ticket too, after VESTA's own Status lines, once",
     /Alert sent[\s\S]*Who opened it changed from Not given to Second name \(by Owner\) · /.test(alerts) && alerts.split("Who opened it changed").length === 2, alerts);
  delete gate.whoChanges;
  ck("  ...its card's header has the same pill, once, and not again in its (?)", text(tab).split(pill).length === 2, text(tab));
  const { cardFace, ticketCard, beganSaid } = await import("@/config/cockpitCard");
  const began = "2026-01-02T03:04:00.000Z", older = { ...opened, openedAt: began };
  const face = cardFace(ticketCard(older)), same = ticketCard({ ...opened, openedAt: AT });
  ck("  ...its (?) says when the problem began when that is another moment, and nothing otherwise", face.when === pill && face.parts[0].who == null
     && beganSaid(ticketCard(older).lines[0]).join() === `The problem began on ${momentText(began)}.` && beganSaid(same.lines[0]).length === 0, face);
  const inbox = cardFace({ ...ticketCard(older), lines: [{ ...ticketCard(older).lines[0], origin: ["Made by a check."], move: faultMove(older) }] });
  ck("  ...on its Inbox card too, after what made it", inbox.origin?.join("|") === `Made by a check.|The problem began on ${momentText(began)}.`, inbox.origin);
  ck("a Tickets card is not one big button: no tap on it or its name opens it, its Edit does, next to Close; its photo has its own",
     !/fm-openable|data-opens-card/.test(tab) && /\|Close\|(\[icon\]\|)?Edit\|/.test(text(tab)) && /class="fm-thumb-open"/.test(tab), text(tab));
}
{
  const { SavedDocumentRows } = await import("@/components/fm/SavedDocumentsList");
  const { buildReadinessSnapshot, snapshotResult } = await import("@/fm/fmDocuments");
  const words = buildReadinessSnapshot({ overall: "warn", passed: 9, total: 11, checks: [] }, "Villa", "2026-12");
  const row = (kind, markdown) => markup(h(SavedDocumentRows, { kind, docs: [{ id: "d", kind, month: "2026-12", markdown, generatedAt: AT }], onOpen() {}, onRemove() {} }));
  ck("a saved snapshot's card says that day's result, quietly",
     text(await row("readiness", words)).includes("|Ready, with things worth fixing · 9 of 11 checks passing|")
     && /strip-neutral/.test(await row("readiness", words)), text(await row("readiness", words)));
  ck("  ...a document that says none has none", snapshotResult("# Recap\n**Total**, 3 entries.") === null
     && !/fm-record-state/.test(await row("recap", "# Recap")));
}

{
  // owner, 2026-12-31: the pill held to correct the name erased the ticket, the card under it being held to erase
  const { default: RecordCard } = await import("@/components/fm/RecordCard");
  const find = (el, is) => { if (Array.isArray(el)) { for (const x of el) { const f = find(x, is); if (f) return f; } return null; }
    if (!el || typeof el !== "object" || !el.props) return null;
    return is(el) ? el : find(Object.values(el.props).filter((v) => v && typeof v === "object"), is); };
  const pillOf = (extra) => { const strip = find(RecordCard({ title: "Pump", when: "Today", erase: { title: "Erase", detail: "", run: async () => {} }, ...extra }), (e) => e.type?.name === "CardStrip");
    const pill = find(strip.type(strip.props), (e) => e.type?.name === "WhenPill"); return pill.type(pill.props); };
  let kept = false; pillOf({}).props.onPointerDown?.({ stopPropagation: () => { kept = true; } });
  ck("a card's date pill, pressed, never starts its card's hold to erase", kept);
  let ran = 0, span; kept = false;
  const held = pillOf({ onHoldWhen: () => { ran++; } });
  const { act, React, render } = mountRoot();
  globalThis.window.HTMLIFrameElement = class {};   // the pretend villa's window is not the global one
  await render(React.createElement(() => { span = held.type(held.props); return null; }));
  await act(async () => { span.props.onPointerDown({ currentTarget: { contains: () => true }, clientX: 0, clientY: 0, stopPropagation: () => { kept = true; } }); await new Promise((r) => setTimeout(r, 750)); });
  ck("  ...a ticket's, held, does its own, who opened it, and never its card's either", kept && ran === 1, [kept, ran]);
}

console.log("\n  the code and the save (the form's own hook, under React):");
{
  const { React, act, render } = mountRoot();
  globalThis.window.HTMLIFrameElement = class {};   // the pretend villa's window is not the global one
  const { useOpenerName, CODE_KEPT_MS } = await import("@/components/fm/useOpenerName");
  const gate = await import("@/auth/SuperadminGate");
  const asked = []; let answer = "token-1", field;
  const Probe = () => { field = useOpenerName(opened); return null; };
  await render(React.createElement(gate.SuperadminContext.Provider, { value: { authorize: async (i) => { asked.push(i); return answer; } } }, React.createElement(Probe)));
  ck("locked at first, nothing to save", field.typed === null && await field.toSave() === undefined);
  answer = null; await act(() => field.unlock());
  ck("  ...the code not given: still locked", field.typed === null && asked.length === 1 && asked[0].change === true);
  answer = "token-1"; await act(() => field.unlock());
  ck("  ...given: a box holding the name", field.typed === "First name");
  ck("  ...saved unchanged: no code spent", await field.toSave() === undefined);
  await act(() => field.setTyped("Second name "));
  let save; await act(async () => { save = await field.toSave(); });
  ck("  ...changed: the name goes with that code, not asked again", save.who === "Second name" && save.elevation === "token-1" && asked.length === 2, save);
  answer = "token-2"; await act(async () => { save = await field.toSave(); });
  ck("  ...a second save (the first refused) asks for a new code", save.elevation === "token-2" && asked.length === 3, save);
  await act(() => field.unlock());
  await act(() => field.setTyped("Third name"));
  const real = Date.now; Date.now = () => real() + CODE_KEPT_MS + 1;
  answer = null; await act(async () => { save = await field.toSave(); });
  Date.now = real;
  ck("  ...a code entered too long ago is asked again, and not given: nothing is sent", save === null && asked.length === 5, [save, asked.length]);
  // owner, 2026-12-31: the pill held on the ticket's card asks for the code there, then opens the form at the name
  const Opened = () => { field = useOpenerName(opened, "token-card"); return null; };
  await render(React.createElement(gate.SuperadminContext.Provider, { value: { authorize: async (i) => { asked.push(i); return null; } } }, React.createElement(Opened)));
  const open = field.typed;
  await act(() => field.setTyped("Fourth name"));
  await act(async () => { save = await field.toSave(); });
  ck("  ...the code given on its card: the box is open at once, saved with that code, not asked again",
     open === "First name" && save?.elevation === "token-card" && asked.length === 5, [open, save, asked.length]);
}
done("✅ who opened a ticket is shown, corrected only with the superadmin code, and its change told");
