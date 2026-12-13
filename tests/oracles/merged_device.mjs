// A MERGED DEVICE HAS ONE WINDOW, WHATEVER IT IS (owner, 2026-12-06: "one device (one card, one window with its
// readings' graph together) per device the owner merged"; architecture review 2026-12-07, item 3). A device merged
// around a reading opened a window of its own with no "Also on this device" (its battery and signal gone); one merged
// around a plug opened the plug's window with its power as a line, its graph one tap away.
//
// Drawn through the window every opener shows (PanelRouter, as the Dashboard draws it for openDevice), over the pretend
// villa (tests/consistency/villa.mjs) with two merged devices added, its "Also on this device" rows built as the villa
// model builds them (deviceFolding → lookFacts → deviceReadings → readingRows). Invented ids.
import { ck, done } from "../consistency/check.mjs";
import { pretendVilla, withinVilla } from "../consistency/villa.mjs";
const React = (await import("react")).default;
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: PanelRouter } = await import("@/components/panels/PanelRouter");
const { PanelActionsProvider, NO_PANEL_ACTIONS } = await import("@/components/panels/PanelActionsContext");
const { openDevice } = await import("@/components/panels/openDevice");
const { deviceFolding, lookFacts, villaDevices, deviceReadings } = await import("@/config/deviceGroups");
const { readingRows } = await import("@/config/readingRows");
const { PLAIN_STATUS } = await import("@/utils/stateColors");
const { text } = await import("../consistency/screen.mjs");
const h = React.createElement;

const ent = (id, state, name, attrs = {}) => ({ entity_id: id, state, attributes: { friendly_name: name, ...attrs },
  last_changed: new Date().toISOString(), last_updated: new Date().toISOString(), context: { id: "x", parent_id: null, user_id: null } });
const TEMP = "sensor.example_cellar_temperature", HUM = "sensor.example_cellar_humidity";
const BATTERY = "sensor.example_cellar_battery", SIGNAL = "sensor.example_cellar_signal";
const PUMP = "switch.example_pool_pump", POWER = "sensor.example_pool_pump_power", ENERGY = "sensor.example_pool_pump_energy";
const added = [
  ent(TEMP, "21.5", "Cellar temperature", { unit_of_measurement: "°C", device_class: "temperature" }),
  ent(HUM, "64", "Cellar humidity", { unit_of_measurement: "%", device_class: "humidity" }),
  ent(BATTERY, "88", "Cellar battery", { unit_of_measurement: "%", device_class: "battery" }),
  ent(SIGNAL, "-70", "Cellar signal", { unit_of_measurement: "dBm", device_class: "signal_strength" }),
  ent(POWER, "120", "Pool pump power", { unit_of_measurement: "W", device_class: "power" }),
  ent(ENERGY, "3.2", "Pool pump energy", { unit_of_measurement: "kWh", device_class: "energy" }),
];
const groups = [{ id: "g-cellar", primaryEntityId: TEMP, memberEntityIds: [HUM] },
  { id: "g-pump", primaryEntityId: PUMP, memberEntityIds: [POWER] }];

const world = await pretendVilla({ role: "owner" });
const { state } = world.ha;
for (const e of added) state.entities[e.entity_id] = e;
const sameDevice = { [TEMP]: "dev-cellar", [HUM]: "dev-cellar", [BATTERY]: "dev-cellar", [SIGNAL]: "dev-cellar",
  [PUMP]: "dev-pump", [POWER]: "dev-pump", [ENERGY]: "dev-pump" };
Object.assign(state.entityDeviceIds, sameDevice);
const config = world.config.config;
for (const id of [TEMP, HUM, POWER]) config.entityMap[id] = { entityId: id, type: "sensor", label: state.entities[id].attributes.friendly_name };
config.deviceGroups = groups;

// the villa model's answers (VillaModel): which device an entity opens, and that device's other readings
const entities = state.entities, entityMap = config.entityMap;
const { onTheMap } = await import("@/config/onTheMap");
const { deviceAccess } = await import("@/auth/deviceAccess");
const map = onTheMap({ sceneEntityIds: new Set(Object.keys(entityMap)), entityMap, inHa: (id) => id in entities,
  hidden: new Set(), dismissed: new Set() });
const folding = deviceFolding(map.placed, groups, state.entityDeviceIds, {});
const input = { entityMap, deviceGroups: groups, dismissed: new Set(), hidden: new Set(), suppressed: new Set(),
  batteries: new Set([BATTERY]), map, entities, entityDeviceIds: state.entityDeviceIds, deviceUnits: {}, folding };
const facts = lookFacts(input, folding);
const devices = villaDevices({ villaRead: true, ...input, facts });

/** The window a tap on `id` opens (Dashboard.devicePanel: its device), as the owner sees it. */
function windowOf(id) {
  const err = console.error;
  console.error = () => {};   // react-dom/server's notes about the layout effects it cannot run
  try { return drawWindow(id); } finally { console.error = err; }
}
function drawWindow(id) {
  const open = openDevice({ entityId: devices.deviceOf(id) }, deviceAccess({ role: "owner", entityMap, entities, map }), entities);
  const readings = readingRows(deviceReadings(open.entityId, folding, facts.partsOf, entities), entities, entityMap, PLAIN_STATUS);
  const html = renderToStaticMarkup(withinVillaSync(h(PanelActionsProvider, { value: { ...NO_PANEL_ACTIONS, readings } },
    h(PanelRouter, { active: open, onClose: () => {} }))));
  return { html, words: text(html) };
}
const app = await withinVilla(world, null);
const withinVillaSync = (piece) => React.cloneElement(app, { piece });

/** The words of "Also on this device" and after (the list is the window's last section). */
const also = (w) => w.slice(w.indexOf("Also on this device"));

const before = (w, a, b) => w.includes(a) && w.indexOf(a) < w.indexOf(b);
const count = (w, re) => (w.match(re) ?? []).length;

console.log("  a merged temperature + humidity sensor, its battery and signal on the same device:");
{
  const fromTemp = windowOf(TEMP), fromHum = windowOf(HUM), w = fromTemp.words;
  ck("its badge and its humidity open the same window", fromTemp.html === fromHum.html);
  ck("  ...both values", w.includes("|21.5°C|") && w.includes("|64%|Cellar humidity|"), w);
  ck("  ...and both readings on one graph (one range, both named on it)", count(w, /last 24 hours/gi) === 1
     && before(w, "Last 24 hours", "Cellar temperature|┄| Cellar humidity"), w);
  const parts = deviceReadings(TEMP, folding, facts.partsOf, entities);
  ck("  ...its battery and signal under Also on this device, the humidity not a second time",
     parts.join() === [BATTERY, HUM, SIGNAL].join() && also(w).startsWith("Also on this device (2)"), { parts, also: also(w) });
}

console.log("  a merged plug (its switch and its power meter), its energy meter on the same device:");
{
  const fromPump = windowOf(PUMP), fromPower = windowOf(POWER), w = fromPump.words;
  ck("its badge and its power reading open the same window", fromPump.html === fromPower.html);
  ck("  ...its switch first", before(w, "Turn on", "Pool pump power"), w);
  ck("  ...its power reading", w.includes("|120|W|Pool pump power|"), w);
  const power = w.indexOf("|120|W|Pool pump power|");
  ck("  ...the switch's day, then the power with its own graph under it", count(w, /last 24 hours/gi) === 2
     && w.indexOf("Last 24 hours") < power && w.indexOf("Last 24 hours", power) > power, w);
  ck("  ...its energy under Also on this device, the power not a second time",
     also(w).startsWith("Also on this device (1)"), also(w));
}

done("✅ a merged device opens one window: its controls, its readings' graph together, the rest under Also on this device");
