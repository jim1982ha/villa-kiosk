// What is on screen over the map, and every move between them (pages/screen,
// 2.496.305), driven by value.
//
// The rules JOINING the windows, the device panel and the room/category lists
// lived in the Dashboard as callbacks and six loose states, checked only by
// matching the page's source; a hand-over closed its window before asking
// whether the device could open (2.496.274). Each move is an action now.
import { ck, done } from "../consistency/check.mjs";
const { START, screenReducer, backLabel } = await import("@/pages/screen");

const OWNER = { settings: true, facility: true, agent: true, updates: true, editDevices: true };
const GUEST = { settings: false, facility: false, agent: false, updates: false, editDevices: false };
// Settings but not the set-up (the facility manager): Advanced Settings is not theirs
const OPS = { ...OWNER, editDevices: false };
const P = (entityId) => ({ entityId });
const run = (doors, ...acts) => acts.reduce((s, a) => screenReducer(s, a, doors), START);
const label = (s) => backLabel(s, (id) => `dev:${id}`, (c) => `cat:${c}`);

console.log("  handing a device over from a window");
{
  const s = run(OWNER, { type: "openWindow", window: "cockpit", tab: "faults" }, { type: "handOver", from: "cockpit", panel: P("light.a") });
  ck("the device opens and the Cockpit closes; Back says 'Cockpit'", s.nav.panel.entityId === "light.a" && !s.windows.cockpit && label(s) === "Cockpit");
  const b = screenReducer(s, { type: "back" }, OWNER);
  ck("  ...Back reopens the Cockpit on the tab it left", b.windows.cockpit && b.cockpitTab === "faults" && b.nav.panel === null);
  const none = run(OWNER, { type: "openWindow", window: "cockpit" }, { type: "handOver", from: "cockpit", panel: null });
  ck("⚠️ a device this profile may not see: NOTHING changes — the window stays open (2.496.274)", none.windows.cockpit && none.nav.panel === null && none.nav.back.length === 0);
}

console.log("\n  Close returns to where the device came from (owner, 2026-10-20)");
{
  const s = run(OWNER, { type: "openWindow", window: "cockpit", tab: "faults" }, { type: "handOver", from: "cockpit", panel: P("fan.all") });
  const c = screenReducer(s, { type: "closePanel" }, OWNER);
  ck("a device the Cockpit handed over: Close closes the device and the Cockpit is back, on its tab",
     c.nav.panel === null && c.windows.cockpit && c.cockpitTab === "faults", c.windows);
  const deep = run(OWNER, { type: "openWindow", window: "cockpit" }, { type: "handOver", from: "cockpit", panel: P("switch.pump") },
    { type: "openReading", panel: P("sensor.pump_power") }, { type: "closePanel" });
  ck("  ...from a reading opened inside it too: every panel closes, the Cockpit is back", deep.nav.panel === null && deep.windows.cockpit);
  const room = { kind: "room", room: "Kitchen", entityIds: ["light.a"] };
  const l = run(OWNER, { type: "openList", list: room }, { type: "openFromList", panel: P("light.a") }, { type: "closePanel" });
  ck("  ...a device from a room's list: Close gives the list back", l.nav.panel === null && l.list && l.list.room === "Kitchen");
  const m = run(OWNER, { type: "openDevice", panel: P("light.a") }, { type: "closePanel" });
  ck("  ...a device opened from the map: Close opens nothing", m.nav.panel === null && !m.windows.cockpit && m.list === null);
  const e = run(OWNER, { type: "openWindow", window: "cockpit" }, { type: "handOver", from: "cockpit", panel: P("light.a") },
    { type: "editDevice" }, { type: "closeWindow", window: "configEditor" });
  ck("Advanced Settings opened from a device: closing it gives the device back, with its own Back",
     e.nav.panel && e.nav.panel.entityId === "light.a" && label(e) === "Cockpit" && !e.windows.configEditor, e.nav);
  const f = run(OWNER, { type: "openDevice", panel: P("light.a") }, { type: "reportFault" }, { type: "closeWindow", window: "cockpit" });
  ck("the Cockpit's fault form opened from a device: closing the Cockpit gives the device back", f.nav.panel && f.nav.panel.entityId === "light.a");
  const g = run(GUEST, { type: "openDevice", panel: P("light.a") }, { type: "reportFault" }, { type: "closeGuestReport" });
  ck("a guest's report from a device: closing it gives the device back", g.nav.panel && g.nav.panel.entityId === "light.a");
  const plain = run(OWNER, { type: "openWindow", window: "cockpit" }, { type: "closeWindow", window: "cockpit" });
  ck("a window opened on its own: closing it opens no device", plain.nav.panel === null);
  const stale = run(OWNER, { type: "openDevice", panel: P("light.a") }, { type: "reportFault" },
    { type: "handOver", from: "cockpit", panel: P("light.b") }, { type: "back" }, { type: "closeWindow", window: "cockpit" });
  ck("  ...a device the Cockpit handed over since: the old one is not brought back", stale.nav.panel === null, stale.nav);
  const map = run(OWNER, { type: "openDevice", panel: P("light.a") }, { type: "reportFault" },
    { type: "openDevice", panel: P("light.b") }, { type: "back" }, { type: "closeWindow", window: "cockpit" });
  ck("  ...nor after a device opened from the map", map.nav.panel === null, map.nav);
}

console.log("\n  the panel's own moves");
{
  const s = run(OWNER, { type: "openDevice", panel: P("switch.pump") }, { type: "openReading", panel: P("sensor.pump_power") });
  ck("a reading opened from its device: Back names the device and returns to it",
     s.nav.panel.entityId === "sensor.pump_power" && label(s) === "dev:switch.pump" && screenReducer(s, { type: "back" }, OWNER).nav.panel.entityId === "switch.pump");
  const sw = screenReducer(s, { type: "switchPanel", panel: P("sensor.other") }, OWNER);
  ck("  ...a sideways move (a camera's next) keeps the same Back", sw.nav.panel.entityId === "sensor.other" && label(sw) === "dev:switch.pump");
  ck("a fresh open from the map or bottom bar: no Back", label(run(OWNER, { type: "openDevice", panel: P("light.a") })) === null);
  ck("closing the panel clears it and its Back", run(OWNER, { type: "openDevice", panel: P("light.a") }, { type: "closePanel" }).nav.panel === null);
}

console.log("\n  room and category lists");
{
  const room = { kind: "room", room: "Kitchen", entityIds: ["light.a", "light.b"] };
  const s = run(OWNER, { type: "openList", list: room }, { type: "openFromList", panel: P("light.b") });
  ck("a device from a room's list: the list closes, the device opens, Back says the room", s.list === null && s.nav.panel.entityId === "light.b" && label(s) === "Kitchen");
  const b = screenReducer(s, { type: "back" }, OWNER);
  ck("  ...Back reopens that list", b.list && b.list.kind === "room" && b.list.room === "Kitchen" && b.nav.panel === null);
  const cat = run(OWNER, { type: "openList", list: { kind: "category", category: "light" } }, { type: "openFromList", panel: P("light.a") });
  ck("  ...a category's list the same way, named by its category", label(cat) === "cat:light" && screenReducer(cat, { type: "back" }, OWNER).list.category === "light");
  const stay = run(OWNER, { type: "openList", list: room }, { type: "openFromList", panel: null });
  ck("  ...a row this profile may not open: the list stays", stay.list && stay.nav.panel === null);
}

console.log("\n  report a fault, edit this device");
{
  const fm = run(OWNER, { type: "openDevice", panel: P("light.a") }, { type: "reportFault" });
  ck("a profile that manages faults: the Cockpit's Tickets, \"Open a ticket\" pointed at the device, the panel closed",
     fm.windows.cockpit && fm.cockpitTab === "tickets" && fm.landing?.target?.kind === "raise" && fm.landing.target.device === "light.a"
     && fm.nav.panel === null && fm.guestReportFor === null);
  const opened = screenReducer(fm, { type: "landed" }, OWNER);
  ck("  ...the form takes it once; reopening the Cockpit later does not resurrect it", opened.landing === null);
  ck("  ...closing the Cockpit forgets it too", screenReducer(fm, { type: "closeWindow", window: "cockpit" }, OWNER).landing === null);
  const g = run(GUEST, { type: "openDevice", panel: P("light.a") }, { type: "reportFault" });
  ck("a guest: the one-screen report for that device, no Cockpit", g.guestReportFor === "light.a" && !g.windows.cockpit && g.nav.panel === null);
  ck("  ...closed, it is gone", screenReducer(g, { type: "closeGuestReport" }, GUEST).guestReportFor === null);
  const e = run(OWNER, { type: "openDevice", panel: P("light.a") }, { type: "editDevice" });
  ck("edit this device: Advanced Settings on its row, the panel closed", e.windows.configEditor && e.editorFocus === "light.a" && e.nav.panel === null);
  ck("  ...closing it forgets the row; opened from Settings it has none", screenReducer(e, { type: "closeWindow", window: "configEditor" }, OWNER).editorFocus === null
     && run(OWNER, { type: "openWindow", window: "settings" }, { type: "openWindow", window: "configEditor" }).editorFocus === null);
  ck("  ...a profile without Settings: nothing happens (the panel stays)", run(GUEST, { type: "openDevice", panel: P("light.a") }, { type: "editDevice" }).nav.panel.entityId === "light.a");
  ck("  ...a profile with Settings that may not edit the set-up: no Advanced Settings, by edit or from Settings",
     run(OPS, { type: "openDevice", panel: P("light.a") }, { type: "editDevice" }).nav.panel.entityId === "light.a"
     && !run(OPS, { type: "openWindow", window: "settings" }, { type: "openWindow", window: "configEditor" }).windows.configEditor);
}

console.log("\n  the doors");
{
  ck("a window this profile may not open never opens", !run(GUEST, { type: "openWindow", window: "configEditor" }).windows.configEditor && !run(GUEST, { type: "openWindow", window: "settings" }).windows.settings);
  ck("the top bar opens the Cockpit on Messages", run(OWNER, { type: "cockpitTab", tab: "faults" }, { type: "openWindow", window: "cockpit", tab: "messages" }).cockpitTab === "messages");
}

console.log("\n  Settings' tabs (ticket 16 of \"One inbox\"): the profile button opens General; a tab asked for opens that one");
{
  const gear = run(OWNER, { type: "openWindow", window: "cockpit", tab: "messages" }, { type: "openWindow", window: "settings", settingsTab: "messages" });
  ck("Settings asked for on Messages opens there, over the Cockpit", gear.windows.settings && gear.windows.cockpit && gear.settingsTab === "messages", gear);
  const again = run(OWNER, { type: "openWindow", window: "settings", settingsTab: "messages" }, { type: "closeWindow", window: "settings" },
    { type: "openWindow", window: "settings" });
  ck("  ...the profile button opens it on General, wherever it was left", again.settingsTab === "general", again.settingsTab);
  ck("  ...a tab chosen in the strip is kept", run(OWNER, { type: "openWindow", window: "settings" }, { type: "settingsTab", tab: "messages" }).settingsTab === "messages");
}
console.log("\n  the top bar's Cockpit opens on Inbox › Issues (owner, 2026-11-14: it reopened on Reports)");
{
  const top = { type: "land", home: { tab: "messages", filter: "issues" } };
  const left = run(OWNER, top, { type: "cockpitTab", tab: "tickets" }, { type: "closeWindow", window: "cockpit" });
  const again = screenReducer(left, top, OWNER);
  ck("reopened from the top bar after leaving it on another tab: the Inbox, starting on Issues",
     again.windows.cockpit && again.cockpitTab === "messages" && again.landing?.filter === "issues");
  ck("  ...closing it forgets where the Inbox started", left.landing === null);
  const warn = run(OWNER, { type: "openDevice", panel: P("lock.a") },
    { type: "land", home: { tab: "messages", filter: "visits", target: { kind: "cards", keys: ["device:lock.a"] } } });
  ck("  ...a device window's warning lands where its card lives, that card marked, the device back on close",
     warn.windows.cockpit && warn.cockpitTab === "messages" && warn.landing?.filter === "visits" && !warn.nav.panel
     && screenReducer(warn, { type: "closeWindow", window: "cockpit" }, OWNER).nav.panel?.entityId === "lock.a");
  // owner, 2026-12-06: a device window draws its issue's card with its buttons
  const edit = run(OWNER, { type: "openDevice", panel: P("lock.a") }, { type: "land", home: { tab: "tickets", target: { kind: "edit", record: "t1" } } });
  const back = screenReducer(edit, { type: "closeWindow", window: "cockpit" }, OWNER);
  ck("  ...its card's Edit Ticket in a device window: the Tickets tab's form over it, the device back on close",
     edit.windows.cockpit && edit.cockpitTab === "tickets" && edit.landing?.target?.kind === "edit" && !edit.nav.panel
     && back.nav.panel?.entityId === "lock.a");
  // owner, 2026-12-14: a device's late task is a link line in its window, to the Schedule tab where its card is
  const late = run(OWNER, { type: "openDevice", panel: P("lock.a") }, { type: "land", home: { tab: "schedule" } });
  ck("  ...its late task's link: the Schedule tab over it, the device back on close, nothing left waiting there",
     late.windows.cockpit && late.cockpitTab === "schedule" && !late.nav.panel && late.landing === null
     && screenReducer(late, { type: "closeWindow", window: "cockpit" }, OWNER).nav.panel?.entityId === "lock.a");
  ck("  ...a Facility tab for a profile without Facility work: nothing",
     run(GUEST, { type: "land", home: { tab: "tickets", target: { kind: "ticket", id: "t1" } } }) === START);
}

// review of 2026-12-14: "A link takes you to its card once, then lets you go"
console.log("\n  a landing is taken once, then gone");
{
  const ticket = { tab: "tickets", target: { kind: "ticket", id: "t1" } };
  const landed = run(OWNER, { type: "land", home: ticket }, { type: "landed" });
  const away = screenReducer(landed, { type: "cockpitTab", tab: "messages" }, OWNER);
  const back = screenReducer(away, { type: "cockpitTab", tab: "tickets" }, OWNER);
  ck("land on a ticket, change tab, come back: the Tickets tab as left, nothing asked of it again",
     landed.landing === null && back.cockpitTab === "tickets" && back.landing === null && back.windows.cockpit);
  const leftEarly = run(OWNER, { type: "land", home: ticket }, { type: "cockpitTab", tab: "messages" });
  ck("  ...another tab chosen before it was taken: gone all the same", leftEarly.landing === null);
  const closed = run(OWNER, { type: "openDevice", panel: P("lock.a") }, { type: "land", home: ticket }, { type: "closeWindow", window: "cockpit" });
  ck("land, close: nothing left, the device back", closed.landing === null && !closed.windows.cockpit && closed.nav.panel?.entityId === "lock.a");
  const anew = run(OWNER, { type: "land", home: ticket }, { type: "openWindow", window: "cockpit" });
  ck("  ...opened anew: nothing left", anew.landing === null);
  const two = run(OWNER, { type: "land", home: ticket }, { type: "land", home: ticket });
  ck("  ...the same link twice: a new landing each time", two.landing?.asked === 2);
  const again = run(OWNER, { type: "land", home: ticket }, { type: "landed" }, { type: "land", home: ticket });
  ck("  ...land, taken, land again (the tab still showing): a new ask, never the first one's again", again.landing?.asked === 2);
}

// the owner's review page (2026-12-14): "tap Inbox → the Inbox, on the filter you last chose"
console.log("\n  the Inbox keeps the filter chosen while the Cockpit stays open");
{
  const open = run(OWNER, { type: "openWindow", window: "cockpit", tab: "messages" });
  ck("opened plainly: no filter kept, the Inbox follows what is unread", open.inboxFilter === null);
  const back = run(OWNER, { type: "openWindow", window: "cockpit", tab: "messages" }, { type: "inboxFilter", filter: "reports" },
    { type: "cockpitTab", tab: "tickets" }, { type: "cockpitTab", tab: "messages" });
  ck("Reports chosen, Tickets, then Inbox again: the Inbox on Reports", back.cockpitTab === "messages" && back.inboxFilter === "reports");
  const closed = screenReducer(back, { type: "closeWindow", window: "cockpit" }, OWNER);
  const reopened = screenReducer(closed, { type: "openWindow", window: "cockpit", tab: "messages" }, OWNER);
  ck("  ...forgotten when the Cockpit closes", closed.inboxFilter === null && reopened.inboxFilter === null);
  const landed = screenReducer(back, { type: "land", home: { tab: "messages", filter: "visits", target: { kind: "cards", keys: ["v"] } } }, OWNER);
  ck("  ...a new landing overrides it, and is the Inbox's filter after", landed.landing?.filter === "visits" && landed.inboxFilter === "visits");
  const reland = run(OWNER, { type: "openWindow", window: "cockpit", tab: "messages" }, { type: "inboxFilter", filter: "reports" },
    { type: "closeWindow", window: "cockpit" }, { type: "land", home: { tab: "tickets", target: { kind: "ticket", id: "t1" } } });
  ck("  ...a landing that opens the Cockpit again starts with none kept", reland.inboxFilter === null);
  ck("  ...a landing on another tab leaves it", screenReducer(back, { type: "land", home: { tab: "tickets", target: { kind: "ticket", id: "t1" } } }, OWNER).inboxFilter === "reports");
}

// owner, 2026-12-07: a Telegram "#288-P1" links to `?issue=288`: the Cockpit where that card lives, marked
console.log("\n  a link to one alert's card");
{
  const home = { tab: "messages", filter: "issues", target: { kind: "cards", keys: ["device:lock.b"] } };
  const g = run(GUEST, { type: "openDevice", panel: P("lock.a") }, { type: "land", home });
  ck("any profile that may open the Cockpit: the Inbox on its filter, its card asked for; the device open under it back on close",
     g.windows.cockpit && g.cockpitTab === "messages" && g.landing?.filter === "issues" && g.landing.target?.keys?.[0] === "device:lock.b"
     && !g.nav.panel && screenReducer(g, { type: "closeWindow", window: "cockpit" }, GUEST).nav.panel?.entityId === "lock.a");
  const none = run(GUEST, { type: "land", home: null });
  ck("  ...a case with no card for this profile: the Inbox on Issues, nothing marked",
     none.windows.cockpit && none.cockpitTab === "messages" && none.landing?.filter === "issues" && !none.landing.target);
}

done("✅ every move between windows, panels and lists, by value");
