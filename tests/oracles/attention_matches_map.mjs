// A red badge on the map is always in "Needs attention" — and nothing else is
// listed as an alarm (2.496.245).
//
// config/attention (then cockpitData) built its alarm items from binary_sensors and their
// device_class only, blind to every other red the map paints: an UNLOCKED door,
// a sensor reporting a fault word (statusKeyFor). Red on the map,
// absent from the list the top-bar count opens. The items are now derived from
// the map's own rule (deviceLook: `alert` = its own red "!" mark, since 2026-10-22 — the face was red before); this drives a set
// of states through the MAP's adapter and through attentionOf and
// asserts red ⇔ listed, then that every count of attention reads that list.
import { readFileSync } from "node:fs";
import { ck, done } from "../consistency/check.mjs";
const { deviceLook, mapLookSource } = await import("@/utils/deviceActivity");
const { attentionOf, attentionFor } = await import("@/config/attention");
const { cockpitButtonFor } = await import("../consistency/cockpitButton.mjs");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
const { devicesOf } = await import("../consistency/devices.mjs");

const ent = (id, state, attributes = {}) => ({ entity_id: id, state, attributes });
const STATES = [
  ["lock.front", "unlocked"], ["lock.back", "locked"], ["lock.side", "locking"], ["lock.shed", "jammed"],
  ["binary_sensor.leak", "on", "moisture"], ["binary_sensor.dry", "off", "moisture"],
  ["binary_sensor.pir", "on", "motion"], ["binary_sensor.garden_pir", "on"],
  ["binary_sensor.ap", "off", "connectivity"], ["binary_sensor.ap_up", "on", "connectivity"],
  ["binary_sensor.bare", "on"],
  ["sensor.pump_status", "fault"], ["sensor.temp", "24"], ["sensor.weather", "sunny"],
  ["light.hall", "on"], ["switch.pump", "on"], ["camera.gate", "idle"], ["cover.blind", "open"],
  ["light.lost", "unavailable"], ["lock.lost", "unavailable"],
  ["sensor.linked_power", "50"],
];
const entities = Object.fromEntries(STATES.map(([id, s, dc]) => [id, ent(id, s, dc ? { device_class: dc } : {})]));
const entityMap = Object.fromEntries(STATES.map(([id]) => [id, { entityId: id, type: id.split(".")[0] }]));
entityMap["sensor.linked_power"].linkedEntityId = "switch.pump";
const selectableIds = STATES.map(([id]) => id);
const unavailableIds = ["light.lost", "lock.lost"];
const resolvedRooms = {};

const map = mapLookSource(new Map(Object.entries(entities)), new Map(Object.entries(entityMap)), () => ({ entityMap, isCritical: () => false, isHidden: () => false, hasFault: () => false, partsOf: () => [] }));
// red on the map: its own red "!" (deviceLook `alert`); in use (owner, 2026-10-26: a lock unlocked, a door open,
// someone seen) is the plain "active" dot, no alarm and never listed
const redOnMap = selectableIds.filter((id) => deviceLook(id, map).alert).sort();
const inUseDot = selectableIds.filter((id) => deviceLook(id, map).mark === "active").sort();
const villa = devicesOf({ ids: selectableIds, unavailable: unavailableIds });
const items = attentionOf({ devices: villa, entities, entityMap, resolvedRooms, fmData: EMPTY_FM_DATA }).attentionItems;
const listed = items.filter((i) => i.kind === "alarm").map((i) => i.entityId).sort();
// A DETECTION is red and no fault (owner, 2026-10-21: "don't create a fault in cockpit when Motion sensor are
// triggered"): the one red badge not listed — by its class, or with none by its id, as the motion toast reads it
// (architecture review, 2026-10-21: a "…_pir" with no class was a fault each time someone walked past).
const DETECTIONS = ["binary_sensor.garden_pir", "binary_sensor.pir"];

console.log(`  red on the map: ${redOnMap.join(", ")}`);
console.log(`  listed alarms : ${listed.join(", ")}`);
ck("red on the map ⇔ an alarm in Needs attention",
   redOnMap.join() === listed.join(), { redOnMap, listed });
ck("a motion sensor that sees someone, an unlocked door: the plain dot on the map and NOT in Needs attention",
   [...DETECTIONS, "lock.front"].every((id) => inUseDot.includes(id) && !redOnMap.includes(id) && !listed.includes(id)),
   { redOnMap, listed });
ck("in use (an unlocked lock, someone seen) wears the plain dot, the red \"!\" only what is wrong (a leak, a jammed lock)",
   inUseDot.join() === ["binary_sensor.garden_pir", "binary_sensor.pir", "lock.front"].join()
   && ["binary_sensor.leak", "lock.shed"].every((id) => deviceLook(id, map).mark === "alarm"), inUseDot);
ck("  ...including the cases the old rule missed: a jammed lock, a fault-word sensor",
   ["lock.shed", "sensor.pump_status"].every((id) => listed.includes(id)), listed);
// What the OLD rule (binary_sensor + its class's alarmState only) listed — to show the test discriminates.
const { binarySensorClassInfo } = await import("@/config/BinarySensorClasses");
const oldRule = selectableIds.filter((id) => {
  if (!id.startsWith("binary_sensor.")) return false;
  const info = binarySensorClassInfo(entities[id].attributes.device_class);
  return info.alarmState !== "none" && entities[id].state === info.alarmState;
}).sort();
ck("  ...(the old rule disagreed with the map on this set)", oldRule.join() !== redOnMap.join(), oldRule);
ck("a device merely on, active or linked is never an alarm",
   ["light.hall", "switch.pump", "camera.gate", "cover.blind", "lock.side", "sensor.linked_power"].every((id) => !listed.includes(id)));
ck("an unavailable device is listed ONCE, as unavailable — never also as an alarm",
   unavailableIds.every((id) => items.filter((i) => i.entityId === id).map((i) => i.kind).join() === "unavailable"));
ck("only selectable devices are listed (never a raw domain scan)",
   attentionOf({ devices: devicesOf({ ids: ["lock.back"] }), entities, entityMap, resolvedRooms, fmData: EMPTY_FM_DATA }).attentionItems.length === 0);
const word = (id) => items.find((i) => i.entityId === id)?.detail;
ck("the detail reads as the device says it: a leak \"Leak detected\", a lost link \"Disconnected\", a lock \"Jammed\"",
   word("binary_sensor.leak") === "Leak detected" && word("binary_sensor.ap") === "Disconnected" && word("lock.shed") === "Jammed", items.map((i) => [i.entityId, i.detail]));

console.log("\n  every count of attention reads this one list:");
const att = { devices: villa, attentionItems: items };
const all = attentionFor(att, () => true);
const button = (view) => cockpitButtonFor(view, { entities, entityMap, resolvedRooms });
const allButton = button(all);
ck("a profile that may open everything sees every item; the top bar's Cockpit button counts one per device, pulsing",
   all.attentionItems.length === items.length && allButton.level === "danger" && allButton.count === all.attentionGroups.length,
   [allButton, all.attentionGroups.length]);
const some = attentionFor(att, (id) => id !== "lock.shed");
ck("  ...a profile that may not open a device does not count it", some.attentionItems.length === items.length - 1 && !some.attentionItems.some((i) => i.entityId === "lock.shed"));
const shed = { devices: villa, attentionItems: items.filter((i) => i.entityId === "lock.shed") };
const shedButton = button(attentionFor(shed, () => true)), shedHidden = button(attentionFor(shed, (id) => id !== "lock.shed"));
ck("a jammed lock alone is 'danger' (red on the map, the Cockpit button pulsing, counted 1)",
   shedButton.level === "danger" && shedButton.count === 1, shedButton);
ck("  ...and to a profile that may not open it: no number, plain", shedHidden.count === 0 && shedHidden.level === "ok", shedHidden);
const src = (f) => readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8");
const hud = src("components/hud/HUD.tsx"), cockpit = (src("components/cockpit/CockpitModal.tsx") + src("components/cockpit/MessagesTab.tsx") + src("components/cockpit/IssueCard.tsx"));
ck("one Cockpit button, on the roomy bar and beside the phone's gear (owner 2026-12-06), and the Cockpit's list one card per row of the same view (listedIssues: one row per device, 2.496.246, and the villa's own alerts)",
   (hud.match(/\{cockpitButton\}/g) ?? []).length === 2
   && !/attentionItems/.test(hud)
   // the Cockpit's list: one card per row of that same view (config/cockpitIssues; its count by value: fault_confirm)
   && /const view = useVillaAttention\(\);/.test(src("components/cockpit/useVillaAttention.ts"))
   && /const \{ open, watched, closed(, ticketAlerts)?(, inProgress)? \} = issues;/.test(cockpit) && /const issues = useCockpitIssues\(\);[\s\S]*cardOf, issues \}/.test(src("messages/AnnouncementsContext.tsx")) && /title="Open issues" count=\{view\.openCount\}/.test(cockpit));

done("✅ a red badge is always in Needs attention");
