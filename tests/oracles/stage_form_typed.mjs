// WHAT IS TYPED IN A CARD'S STAGE FORM IS NOT LOST TO ANOTHER BUTTON OF THE CARD (owner, 2026-12-23: Open Ticket's and
// Close's form opens under its card now, beside the card's other buttons). Edit Ticket opened its form in the card's
// place, and a Done closed the record and took the card away, with what was typed in the form under it and no
// question; the window asks "Discard what you typed?" before any other way of losing it (common/Window). Keep: the
// form and what was typed stay, nothing else happens. Discard: the form goes, then the button does what it does.
//
// Driven under React (tests/consistency/fakedom.mjs): the cards' real presses (WorkButtons useCardWork) over the real
// Facility record's provider and the pretend villa's record (tests/consistency/villa.mjs), in a window's real guard
// (common/Window useFormGuard), the form's frame's real hook (useTypedForm, as FmForm spreads it) typed into.
import { ck, done } from "../consistency/check.mjs";
import { mountRoot } from "../consistency/fakedom.mjs";
import { pretendVilla } from "../consistency/villa.mjs";

const { React, act, render } = mountRoot();
// the browser pieces the record's provider asks for (utils/telemetry), as tests/oracles/fm_unsent_kept.mjs gives them
Object.assign(globalThis, { addEventListener() {}, removeEventListener() {}, screen: { width: 1024, height: 768 } });
globalThis.window.location = { pathname: "/", href: "http://kiosk/", origin: "http://kiosk" };
document.querySelector = () => null;
const writes = [];
globalThis.fetch = async (url, init) => { if (init?.method && init.method !== "GET" && String(url).includes("fm-data")) writes.push(String(url)); return { ok: true, status: 204, json: async () => ({}), text: async () => "" }; };
const h = React.createElement;
const { TypedForms, useFormGuard, useTypedForm } = await import("@/components/common/Window");
const { useCardWork } = await import("@/components/fm/WorkButtons");
const { useListEditor } = await import("@/components/fm/ListEditor");
const { FmDataProvider } = await import("@/fm/FmDataContext");
const { ConfigProvider } = await import("@/config/ConfigContext");
const { ProfileProvider } = await import("@/auth/ProfileContext");
const { HAStateProvider } = await import("@/ha/HAStateStore");
const { WORK_ACTIONS } = await import("@/fm/deviceWork");
const world = await pretendVilla({ role: "owner" });

let win, work, form;
const action = (kind, ids) => ({ kind, ids, ...WORK_ACTIONS[kind] });
/** The stage form's frame: drawn while the card's form is open (WorkButtons StageDrawn), typed into by `form.onChange`. */
const Form = () => { form = useTypedForm(); return null; };
const Cards = () => { work = useCardWork(useListEditor([])); return work.staging ? h(Form, { key: work.staging.to }) : null; };
const Win = () => { win = useFormGuard(); return h(TypedForms.Provider, { value: win.forms }, h(Cards)); };
await render(h(ConfigProvider, { world: world.config }, h(ProfileProvider, { world: world.profile },
  h(HAStateProvider, { world: world.ha }, h(FmDataProvider, { world: world.fm }, h(Win))))));

const opened = [];
const onOpen = (go) => opened.push(go.to);
const press = (card, a) => act(() => work.press(card, a, { onOpen }));

// a ticket's card: its Close form open and typed in, then Edit Ticket
const ticket = "t-212";
await press(ticket, action("ticketDone", [ticket]));
await act(() => form.onChange());
await press(ticket, action("editTicket", [ticket]));
ck("Edit Ticket while the Close form holds something typed: the window asks first", win.asking && opened.length === 0,
  { asking: win.asking, opened });
await act(() => win.keep());
ck("  ...Keep: the Close form and what was typed stay, no edit form opens", !!work.staging && opened.length === 0 && !win.asking,
  { staging: work.staging?.to, opened });
await press(ticket, action("editTicket", [ticket]));
await act(() => win.discard());
ck("  ...Discard: the Close form goes, then the edit form opens", !work.staging && opened.join() === "editTicket",
  { staging: work.staging?.to, opened });

// a fault's card: Open Ticket's form open and typed in, then Done
const fault = "t-213";
opened.length = 0;
await press(fault, action("openTicket", [fault]));
await act(() => form.onChange());
writes.length = 0;
await press(fault, action("done", [fault]));
ck("Done while Open Ticket's form holds something typed: the window asks first, nothing is written",
  win.asking && writes.length === 0, { asking: win.asking, writes });
await act(() => win.keep());
ck("  ...Keep: the form and what was typed stay", !!work.staging && writes.length === 0, { staging: work.staging?.to, writes });

// another card's Edit Ticket (or Open Ticket on a card with no record) opens the Tickets tab, taking the form away
await act(() => win.keep());
await press(ticket, action("editTicket", [ticket]));
ck("Edit Ticket on another card while a form holds something typed: the window asks first", win.asking && !opened.includes("editTicket"),
  { asking: win.asking, opened });
await act(() => win.keep());
ck("  ...Keep: the form and what was typed stay", !!work.staging && opened.length === 0, { staging: work.staging?.to, opened });

// nothing typed: another button acts at once, the form closing with it
opened.length = 0;
await act(() => work.endStaging());
await press(ticket, action("ticketDone", [ticket]));
await press(ticket, action("editTicket", [ticket]));
ck("nothing typed: Edit Ticket opens its form at once, and the Close form goes", !win.asking && opened.join() === "editTicket" && !work.staging,
  { asking: win.asking, opened, staging: work.staging?.to });
done("✅ a card's other buttons ask before what is typed in its form under it is lost");
