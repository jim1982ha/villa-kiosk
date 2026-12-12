// A DEVICE'S AUTOMATION, SWITCHED FROM ITS WINDOW (owner, 2026-12-11: "add a toggle in the … Pump Power … modal …,
// right below the linked entity line: to activate or disable the respective automations"). Set in Advanced Settings
// (EntityMapping.automationId), it is a row of every device window's shared chrome, under the linked entity's row:
// its name, "(automation)", the same switch, on while the automation is enabled. The owner's only: the add-on refuses
// an automation's services to every other profile and never relays its state to one (ha-commands.json automations).
//
// Drawn through the window every opener shows (PanelRouter, as the Dashboard draws it), with the actions the
// Dashboard's own hook builds (useOpenPanelActions), over the pretend villa (tests/consistency/villa.mjs) with an
// automation added. Its switch is then thrown through those actions, and what the villa's system is sent is read.
// Invented ids.
import { ck, done } from "../consistency/check.mjs";
import { pretendVilla, withinVilla } from "../consistency/villa.mjs";
const React = (await import("react")).default;
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: PanelRouter } = await import("@/components/panels/PanelRouter");
const { PanelActionsProvider, NO_PANEL_ACTIONS } = await import("@/components/panels/PanelActionsContext");
const { useOpenPanelActions } = await import("@/components/panels/useOpenPanelActions");
const { openDevice } = await import("@/components/panels/openDevice");
const { deviceAccess } = await import("@/auth/deviceAccess");
const { onTheMap } = await import("@/config/onTheMap");
const { doorsFor } = await import("@/auth/doors");
const { START } = await import("@/pages/screen");
const { text, switchNamed } = await import("../consistency/screen.mjs");
const h = React.createElement;

// a device every profile may open (a guest sees lights), its linked switch and its automation
const DEVICE = "light.example_living_ceiling", LINK = "switch.example_living_ceiling_relay", AUTO = "automation.example_living_ceiling_schedule";
const ent = (id, state, name) => ({ entity_id: id, state, attributes: { friendly_name: name },
  last_changed: new Date().toISOString(), last_updated: new Date().toISOString(), context: { id: "x", parent_id: null, user_id: null } });

/** The device's window as `role` sees it, its automation `autoState` (undefined: not in the villa's system), and what a
 *  throw of its automation switch sends. */
async function deviceWindow(role, autoState, { automationId = AUTO, linked = true } = {}) {
  const world = await pretendVilla({ role });
  const { state } = world.ha;
  state.entities[LINK] = ent(LINK, "on", "Ceiling relay");
  if (autoState !== undefined) state.entities[AUTO] = ent(AUTO, autoState, "Ceiling schedule");
  const entityMap = world.config.config.entityMap;
  entityMap[DEVICE] = { ...entityMap[DEVICE], ...(linked ? { linkedEntityId: LINK } : {}), ...(automationId ? { automationId } : {}) };
  const sent = [];
  world.ha.actions.ws.callService = async (domain, service, data, target) => { sent.push({ domain, service, target }); return { ok: true }; };
  const entities = state.entities;
  const map = onTheMap({ sceneEntityIds: new Set(Object.keys(entityMap)), entityMap, inHa: (id) => id in entities,
    hidden: new Set(), dismissed: new Set() });
  const marks = { placed: map.placed, critical: new Set(), isHidden: () => false, faults: new Set(), partsOf: () => [] };
  let got = null;
  function Window() {
    const open = openDevice({ entityId: DEVICE }, deviceAccess({ role, entityMap, entities, map }), entities);
    got = useOpenPanelActions({ screen: START, open, go: () => {}, panelFor: () => null, readingsOf: () => [],
      doors: doorsFor(role, false), marks });
    // the header's badge is a picture baked on a canvas, which Node has not: drawn without it
    const value = got.actions ? { ...got.actions, badge: undefined } : NO_PANEL_ACTIONS;
    return h(PanelActionsProvider, { value }, h(PanelRouter, { active: open, onClose: () => {} }));
  }
  const err = console.error;
  console.error = () => {};   // react-dom/server's notes about the layout effects it cannot run
  let html;
  try { html = renderToStaticMarkup(await withinVilla(world, h(Window))); } finally { console.error = err; }
  const words = text(html);
  /** A tap on the automation's switch: what the villa's system is sent (its optimistic timer held back). */
  const tap = () => {
    const st = globalThis.setTimeout;
    globalThis.setTimeout = () => 0;
    try { got.actions?.automation?.toggle(); } finally { globalThis.setTimeout = st; }
    return sent.map((c) => `${c.domain}.${c.service} ${c.target?.entity_id ?? ""}`.trim());
  };
  return { html, words, automation: got.actions?.automation, tap };
}

const owner = await deviceWindow("owner", "on");
const OFF = "var(--switch-off)", ON = "var(--status-active)";
ck("the owner: the automation's row, named, right under the linked entity's row",
   owner.words.includes("|Ceiling relay |(linked entity)|Ceiling schedule |(automation)|"), owner.words);
{
  const auto = switchNamed(owner.html, "Ceiling schedule"), link = switchNamed(owner.html, "Ceiling relay");
  ck("  ...with the linked entity's switch, on (red) while the automation is enabled",
     auto?.checked === "true" && auto.label === "Ceiling schedule: on" && auto.fill === ON && !auto.disabled
     && link?.checked === "true" && link.fill === ON, { auto, link });
}
ck("  ...a tap on it turns the automation off", owner.tap().join() === `automation.turn_off ${AUTO}`);
{
  const off = await deviceWindow("owner", "off");
  const auto = switchNamed(off.html, "Ceiling schedule");
  ck("  ...and a disabled one (grey) on", auto?.checked === "false" && auto.label === "Ceiling schedule: off" && auto.fill === OFF
     && off.tap().join() === `automation.turn_on ${AUTO}`, auto);
}
{
  const gone = await deviceWindow("owner", undefined);
  // no name from the villa's system: the row says the one its id makes, and its switch is known by it
  const auto = switchNamed(gone.html, "Example Living Ceiling Schedule");
  ck("an automation the villa's system does not have: its switch says unavailable and cannot be thrown",
     auto?.disabled === true && /: unavailable$/.test(auto.label) && gone.tap().length === 0, auto);
}
// ⚠️ THE WINDOW'S LEFT COLUMN (chartFrame.WindowBands, architecture review 2026-12-12): a window whose rows lead their
// band with a switch, with no chart above, says so on its body, so every band of it starts after the switch's column
{
  const body = (html) => /class="modal-body([^"]*)"/.exec(html)?.[1].trim().split(/\s+/).filter(Boolean) ?? null;
  const none = await deviceWindow("owner", "on", { automationId: null, linked: false });
  ck("a window with a switch beside a band and no chart: its bands start after the switch's column; with none, at the edge",
     body(owner.html)?.join() === "band-lead,no-chart" && body(none.html)?.length === 0, { with: body(owner.html), without: body(none.html) });
}
for (const role of ["ops", "guest"]) {
  const w = await deviceWindow(role, "on");
  ck(`the ${role} profile: its linked entity's row, no automation row (the add-on refuses it the automation), nothing to throw`,
     w.words.includes("|Ceiling relay |(linked entity)|") && !w.words.includes("(automation)") && w.automation === undefined
     && w.tap().length === 0, w.words);
}
{
  const none = await deviceWindow("owner", "on", { automationId: null });
  ck("no automation set: no row", !none.words.includes("(automation)") && none.automation === undefined);
}

done("✅ a device's automation is switched from its window, under its linked entity, by the owner only");
