// Three lamps on one wall switch (owner, 2026-11-25: Patio2F Bottom lit on the map, the Lights tile "All Off"). The
// villa's system files the switch's three relays as one device, so the villa's device list folds the three placed lamps
// into one device standing under the lamp placed first; the Lights tile and the Facility's "Lights off before arrival"
// read only that lamp. They now count each part of the villa's devices (VillaDevices.hasPart).
//
// Driven by value, built as the villa model builds it (deviceFolding → lookFacts → villaDevices), then the summary
// bar's tiles (deriveTiles) and the readiness report (buildReadiness). Invented ids.
import { ck, done } from "../consistency/check.mjs";
const { deviceFolding, villaDevices, lookFacts } = await import("@/config/deviceGroups");
const { onTheMap } = await import("@/config/onTheMap");
/** What is on the map, the one answer (config/onTheMap): `scene` drawn by 3D objects, the rows the villa's system has. */
const mapOf = (scene, entityMap, entities, hidden = new Set(), dismissed = new Set()) => onTheMap({ sceneEntityIds: new Set(scene),
  entityMap, inHa: (id) => !entities || id in entities, hidden, dismissed });
const { deriveTiles } = await import("@/config/summaryTiles");
const { buildReadiness } = await import("@/fm/readiness");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");

const ent = (id, state) => ({ entity_id: id, state, attributes: { friendly_name: id },
  last_changed: "2026-11-25T08:00:00.000Z", last_updated: "2026-11-25T08:00:00.000Z" });
const TOP = "light.example_switch_top", CENTER = "light.example_switch_center", BOTTOM = "light.example_switch_bottom";
const GONE = "light.example_switch_spare";   // a fourth relay's lamp the owner dismissed
const placed = [TOP, CENTER, BOTTOM, GONE];
const entityMap = Object.fromEntries(placed.map((id) => [id, { entityId: id, type: "light", label: id }]));
const registry = Object.fromEntries(placed.map((id) => [id, "wall-switch"]));   // one device in the villa's system

function villa(states) {
  const entities = Object.fromEntries(states.map((e) => [e.entity_id, e]));
  const at = mapOf(placed, entityMap, entities, new Set(), new Set([GONE]));
  const folding = deviceFolding(at.placed, [], registry, {});
  const input = { entityMap, deviceGroups: [], dismissed: new Set([GONE]), hidden: new Set(), suppressed: new Set(),
    batteries: new Set(), map: at, entities, entityDeviceIds: registry, deviceUnits: {}, folding };
  const devices = villaDevices({ villaRead: true, ...input, facts: lookFacts(input, folding) });
  return { entities, devices };
}
const lightsTile = (entities, allowed) =>
  deriveTiles(entities, entityMap, {}, { has: () => true, controls: () => true }, null, allowed).find((t) => t.kind === "lights")?.value;

const { entities, devices } = villa([ent(TOP, "off"), ent(CENTER, "off"), ent(BOTTOM, "on"), ent(GONE, "on")]);
ck("the three lamps are one device of the villa, standing under the lamp placed first",
   devices.ids.length === 1 && devices.deviceOf(BOTTOM) === TOP, { ids: devices.ids });
ck("  ...(the device alone read the first lamp, off: the tile said \"All Off\")", lightsTile(entities, devices) === "Off",
   lightsTile(entities, devices));
ck("the Lights tile counts each lamp: the bottom one is on", lightsTile(entities, { has: devices.hasPart }) === "1 On",
   lightsTile(entities, { has: devices.hasPart }));
ck("  ...and not the lamp the owner dismissed", !devices.hasPart(GONE));
const ready = buildReadiness(entities, { devices, attentionItems: [], openWork: { faults: [], tickets: [] } }, entityMap);
const lights = ready.checks.find((c) => c.id === "lights");
ck("\"Lights Off Before Arrival\" names the lamp still on", lights?.detail === "1 still on." && lights.entityIds.join() === BOTTOM,
   lights);

// owner, 2026-12-07 ("A light is what you placed as a light"): a wall switch placed as a light, on, lit its badge and
// the Lights family button while the Lights tile said "All Off" and did not list it. The tiles, their lists and the
// readiness report read the kind each device is PLACED as, as the family buttons do.
console.log("\n  a device is the kind the owner placed it as, on the tiles, their lists and the readiness report:");
{
  const { categoryMembers } = await import("@/config/villaVisibility");
  const RELAY = "switch.example_wall_relay", CEILING = "light.example_ceiling", OTHER = "light.example_fountain";
  const GATE = "switch.example_gate_relay", AC = "switch.example_ac_relay";
  const map = {
    [RELAY]: { entityId: RELAY, type: "light", label: "Wall lamp" },
    [CEILING]: { entityId: CEILING, type: "light", label: "Ceiling" },
    [OTHER]: { entityId: OTHER, type: "fan", label: "A light placed as a fan" },
    [GATE]: { entityId: GATE, type: "lock", label: "Gate" },
    [AC]: { entityId: AC, type: "climate", label: "AC relay" },
  };
  const ids = Object.keys(map);
  const states = (relay) => Object.fromEntries([ent(RELAY, relay), ent(CEILING, "off"), ent(OTHER, "on"), ent(GATE, "on"), ent(AC, "on")]
    .map((e) => [e.entity_id, e]));
  const own = { ids, hasPart: (id) => ids.includes(id), deviceOf: (id) => id, has: (id) => ids.includes(id),
    unavailable: [], partlyLost: [], isCritical: () => false, cardOfRecord: (id) => id };
  const tiles = (entities) => deriveTiles(entities, map, {}, { has: () => true, controls: () => true }, null, own);
  const tile = (entities, kind) => tiles(entities).find((t) => t.kind === kind);
  const on = states("on"), off = states("off");
  const sorted = (xs) => [...(xs ?? [])].sort().join();
  ck("a switch placed as a light is in the Lights tile's list: \"1 On\" while on, \"All Off\" while off",
     sorted(tile(on, "lights")?.entityIds) === sorted([RELAY, CEILING]) && tile(on, "lights").value === "1 On"
     && tile(off, "lights").value === "All Off",
     [tile(on, "lights"), tile(off, "lights")?.value]);
  const { deviceAccess: accessOf } = await import("@/auth/deviceAccess");
  const placedMap = onTheMap({ sceneEntityIds: new Set(ids), entityMap: map, inHa: (id) => id in on, hidden: new Set(), dismissed: new Set() });
  const fam = categoryMembers("light", { access: accessOf({ role: "owner", entityMap: map, entities: on, map: placedMap }),
    entityMap: map, entities: on, placed: placedMap.placed, grouped: new Set() });
  ck("  ...the same set as the Lights family button", sorted(fam) === sorted(tile(on, "lights")?.entityIds), fam);
  ck("  ...a light placed as something else is in neither, though it is on", !tile(on, "lights").entityIds.includes(OTHER) && !fam.includes(OTHER));
  ck("a switch placed as a lock is the Locks tile's, a switch placed as an A/C the AC tile's",
     tile(on, "locks")?.entityIds.join() === GATE && tile(on, "climate")?.entityIds.join() === AC,
     [tile(on, "locks")?.entityIds, tile(on, "climate")?.entityIds]);
  const ready = buildReadiness(on, { devices: own, attentionItems: [], openWork: { faults: [], tickets: [] } }, map);
  const check = (id) => ready.checks.find((c) => c.id === id);
  ck("the readiness report agrees: the placed light still on, the placed lock its door, the placed A/C its unit",
     check("lights")?.detail === "1 still on." && check("lights").entityIds.join() === RELAY
     && sorted(check("lights").opens?.group.entityIds) === sorted([RELAY, CEILING]) && check("locks")?.opens?.group.entityIds.join() === GATE
     && check("climate")?.opens?.group.entityIds.join() === AC, ready.checks.map((c) => [c.id, c.detail]));
}

// a switch placed as a lock reads as a lock everywhere (coordinator follow-up, 2026-12-07: it read "1 Unknown" on the
// Locks tile and "not reporting" in readiness while its badge drew it open): "on" unlocked, "off" locked
console.log("\n  a switch placed as a lock: its badge, its window, the Locks tile, readiness and Only on agree:");
{
  const { deviceAccess } = await import("@/auth/deviceAccess");
  const { deviceLook, storeLookSource, lookMarks, NO_MARKS } = await import("@/utils/deviceActivity");
  const { lockButtons } = await import("@/config/reading");
  const { deviceWindowState } = await import("@/config/windowState");
  const { statusRule } = await import("@/utils/stateColors");
  const { HAServices } = await import("@/ha/HAServiceCalls");
  const GATE = "switch.example_gate_relay";
  const map = { [GATE]: { entityId: GATE, type: "lock", label: "Gate" } };
  const own = { ids: [GATE], hasPart: (id) => id === GATE, deviceOf: (id) => id, has: (id) => id === GATE,
    unavailable: [], partlyLost: [], isCritical: () => false, cardOfRecord: (id) => id };
  const seen = (state) => {
    const entities = { [GATE]: ent(GATE, state) };
    const win = deviceWindowState("lock", entities[GATE], map[GATE], statusRule({}));
    const look = deviceLook(GATE, storeLookSource(entities, { entityMap: map, ...lookMarks(NO_MARKS) }));
    const tile = deriveTiles(entities, map, {}, { has: () => true, controls: () => true }, null, own).find((t) => t.kind === "locks");
    const ready = buildReadiness(entities, { devices: own, attentionItems: [], openWork: { faults: [], tickets: [] } }, map).checks.find((c) => c.id === "locks");
    const gateMap = onTheMap({ sceneEntityIds: new Set([GATE]), entityMap: map, inHa: (id) => id in entities, hidden: new Set(), dismissed: new Set() });
    const onlyOn = deviceAccess({ role: "owner", entityMap: map, entities, map: gateMap, marks: NO_MARKS, onlyOn: true }).onMap(GATE);
    return { badge: look.face, pill: win.pill.text, buttons: lockButtons(win.bolt).join(),
      tile: tile?.value, ready: ready?.state, onlyOn };
  };
  const on = seen("on"), off = seen("off");
  ck("on: drawn open, \"Unlocked\" with a Lock button, the tile \"Unlocked\", readiness warns, shown with Only on",
     on.badge === "active" && on.pill === "Unlocked" && on.buttons === "lock" && on.tile === "Unlocked" && on.ready === "warn"
     && on.onlyOn, on);
  ck("off: quiet, \"Locked\" with an Unlock button, the tile \"Locked\", readiness passes, hidden by Only on",
     off.badge !== "active" && off.pill === "Locked" && off.buttons === "unlock" && off.tile === "Locked" && off.ready === "pass"
     && !off.onlyOn, off);
  const sent = [];
  const ws = { callService: (d, s, data, target) => { sent.push(`${d}.${s} ${target.entity_id}`); return Promise.resolve({}); } };
  await HAServices.lockDoor(ws, GATE); await HAServices.unlockDoor(ws, GATE); await HAServices.lockDoor(ws, "lock.example_door");
  ck("  ...its window's buttons turn the switch off to lock and on to unlock; a lock still locks",
     sent.join() === `switch.turn_off ${GATE},switch.turn_on ${GATE},lock.lock lock.example_door`, sent);
}

done("✅ a wall switch's lamps are counted one by one, and each device as the kind it is placed as, on the tiles and in the readiness report");
