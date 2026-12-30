// A TICKET'S DEVICE PILL IS ITS INBOX CARD'S DEVICE (architecture review round 16, 2026-11-03): Cockpit › Tickets looked a
// record's raw entity field up as one id, so a record naming several entities ("sensor.a,sensor.b", a rule watching
// three phases) was never found: its pill showed the stored name or the raw list, and a tap opened nothing, while the
// Inbox card of the same record named and opened its device. Driven by value: the record goes through the Inbox's own
// pipeline (attentionOf → groupAttention: its card's title and what its name opens) and through the Tickets
// tab's pill (attention.recordDevicePill), and the two must agree. TicketsTab.tsx draws that pill and nothing else.
import { ck, done } from "../consistency/check.mjs";
import { elements, parseTsx, propText } from "../consistency/jsx.mjs";
const { attentionOf, groupAttention, recordDevicePill } = await import("@/config/attention");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
const { devicesOf } = await import("../consistency/devices.mjs");

const ent = (id, name) => ({ entity_id: id, state: "on", attributes: { friendly_name: name }, last_changed: "2026-11-01T00:00:00Z" });
// placeholders: a meter box whose phase B sensor folds onto its relay (phase A is gone from the villa's system), and a
// lock renamed in the Kiosk (its stored name and the villa's system's name both differ from the one shown)
const entities = {
  "sensor.example_phase_b": ent("sensor.example_phase_b", "Meter Phase B Voltage"),
  "switch.example_meter": ent("switch.example_meter", "Meter relay"),
  "lock.example_door": ent("lock.example_door", "Lock 1"),
};
const entityMap = {
  "switch.example_meter": { entityId: "switch.example_meter", type: "switch", label: "Pool meter" },
  "lock.example_door": { entityId: "lock.example_door", type: "lock", label: "Front door" },
};
const folding = new Map([["sensor.example_phase_b", "switch.example_meter"]]);
const devices = devicesOf({ ids: Object.keys(entities), folding, entities });
const resolvedRooms = {};
const rec = (id, entityId, deviceLabel) => ({ id, title: "Voltage out of range", status: "open", openedAt: "2026-11-02T08:00:00Z",
  entityId, deviceLabel, photoIds: [], updates: [] });
const records = [
  rec("t1", "sensor.example_phase_a,sensor.example_phase_b", "Meter Phase A Voltage"),   // a list: the stored name its first
  rec("t2", "lock.example_door", "Lock 1"),                                                // renamed since it was stored
];

const items = attentionOf({ devices, entities, entityMap, resolvedRooms, fmData: { ...EMPTY_FM_DATA, tickets: records } }).attentionItems;
const groups = groupAttention(items);
const inbox = (id) => {
  const g = groups.find((x) => x.items.some((i) => i.ticketId === id));
  return g ? { label: g.title, opens: g.entityId } : null;
};
const tickets = (t) => recordDevicePill(t, { devices, entityMap, entities });

for (const [t, what, want] of [[records[0], "a record naming several entities", { label: "Pool meter", opens: "switch.example_meter" }],
  [records[1], "a renamed device", { label: "Front door", opens: "lock.example_door" }]]) {
  const a = inbox(t.id), b = tickets(t);
  ck(`${what}: the Inbox card names and opens its device (the fixture reaches it)`, JSON.stringify(a) === JSON.stringify(want), a);
  ck(`  ...the Tickets card's pill says the same name and opens the same device`,
     b.label === a?.label && b.opens === a?.opens, { tickets: b, inbox: a });
}

// a device the villa's system no longer has: its stored name (the one it had), and a tap opens what the Inbox opens
{
  const gone = rec("t3", "lock.example_gone", "Back gate");
  const p = tickets(gone);
  ck("a device the villa's system no longer has keeps its stored name, and opens the id the record names",
     p.label === "Back gate" && p.opens === "lock.example_gone", p);
  const none = tickets(rec("t4", undefined, "Kitchen tap"));
  ck("  ...a record with no device: its stored name, opening nothing", none.label === "Kitchen tap" && none.opens === undefined, none);
}

// a device hidden in the villa's system: ONE answer for every screen (architecture review item 7, 2026-11-14) — its
// record is a card of its own under "Other", opening nothing; the Tickets card names the device and opens nothing; the
// Recap names no device for it (it named the hidden one, and its faults link opened nothing)
{
  const { recordCardRoom } = await import("@/config/deviceGroups");
  const { buildReadiness } = await import("@/fm/readiness");
  const { attentionFor } = await import("@/config/attention");
  const shed = { ...ent("lock.example_shed", "Shed lock"), state: "locked" };
  const all = { ...entities, "lock.example_shed": shed };
  const hiddenDevices = devicesOf({ ids: Object.keys(entities), folding, entities: all, hidden: new Set(["lock.example_shed"]) });
  const t = rec("t5", "lock.example_shed", "Shed lock");
  const fmData = { ...EMPTY_FM_DATA, tickets: [t] };
  const view = attentionFor({ devices: hiddenDevices, attentionItems: attentionOf({ devices: hiddenDevices, entities: all, entityMap,
    resolvedRooms: { "lock.example_shed": "Garden" }, fmData }).attentionItems }, () => true);
  const g = view.attentionGroups.find((x) => x.items.some((i) => i.ticketId === "t5"));
  const card = hiddenDevices.recordCard(t), pill = recordDevicePill(t, { devices: hiddenDevices, entityMap, entities: all });
  const recap = buildReadiness(all, fmData, view, entityMap).checks.find((c) => c.id === "tickets");
  ck("a hidden device's record: its Open issues card in the device's room, opening nothing; the Tickets card the same card, room and pill",
     g?.key === card.key && g.entityId === undefined && g.room === "Garden" && recordCardRoom(card, undefined, { "lock.example_shed": "Garden" }) === "Garden"
       && pill.opens === undefined && pill.label === "Shed lock", { g, card, pill });
  ck("  ...and the Recap counts it as an open fault naming no device",
     recap?.label === "1 open fault" && recap.entityIds.length === 0 && recap.goes[0]?.to.ids.length === 0, recap);
}

// owner, 2026-12-18: "why does the room is `other` here, since the camera are in the outdoor room, right?" — a card about
// a gate relay hidden in the villa's system by its integration, with no area of its own, its device in a room. A card's
// room is the villa's system's answer, for every entity: its own area, else its device's; neither, "Other". From the
// registry's rows (registryResolve.entityPlaces) through the rooms (devicePlace.resolveRooms) to each card's room.
{
  const { entityPlaces } = await import("@/ha/registryResolve");
  const { resolveRooms } = await import("@/config/devicePlace");
  const rows = [
    { entity_id: "switch.example_gate_relay", area_id: null, device_id: "d_bell", hidden_by: "integration" },
    { entity_id: "lock.example_store", area_id: "a_store", device_id: "d_bell" },
    { entity_id: "switch.example_loose", area_id: null, device_id: null },
  ];
  const places = entityPlaces(rows, [{ id: "d_bell", area_id: "a_yard" }],
    [{ area_id: "a_yard", name: "Yard", floor_id: null }, { area_id: "a_store", name: "Store", floor_id: null }], []);
  const ids = rows.map((r) => r.entity_id);
  const rooms = resolveRooms(ids, places.areaNames, () => null);
  const all = Object.fromEntries(ids.map((id) => [id, ent(id, id)]));
  const devs = devicesOf({ ids, entities: all, hidden: new Set(["switch.example_gate_relay"]) });
  const fmData = { ...EMPTY_FM_DATA, tickets: ids.map((id, n) => rec(`r${n}`, id, id)) };
  const roomOf = (n) => groupAttention(attentionOf({ devices: devs, entities: all, entityMap: {}, resolvedRooms: rooms, fmData }).attentionItems)
    .find((g) => g.items.some((i) => i.ticketId === `r${n}`))?.room;
  ck("an entity with no area of its own, its device in a room, hidden in the villa's system: its card says the device's room",
     roomOf(0) === "Yard", { room: roomOf(0), rooms });
  ck("  ...one with an area of its own keeps it, whatever its device's", roomOf(1) === "Store", roomOf(1));
  ck("  ...one with neither: \"Other\"", roomOf(2) === "Other", roomOf(2));
}

// owner, 2026-12-31: "make sure the device name appear in the header and the description in the ticket card … consistent
// with how the Fault cards appears"
{
  const { ticketCard } = await import("@/config/cockpitCard");
  const t = { id: "n1", title: "Draws less than usual.", status: "in_progress", openedAt: "2026-12-30T10:00:00Z", source: "agent" };
  const named = ticketCard({ ...t, deviceLabel: "Old name" }, { device: "Pump" });
  ck("a ticket's card: its device its name, as an issue's, the ticket's own title under it",
     named.title === "Pump" && named.about === "Draws less than usual.", named);
  const bare = ticketCard(t);
  ck("  ...naming no device: its title its name, said once", bare.title === "Draws less than usual." && bare.about === undefined, bare);
  // its title is all it says: marked so its pill never cuts it to a word, on its card and in its alert's notice alike
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { h } = await import("../consistency/screen.mjs");
  const { CardName } = await import("@/components/fm/RecordCard");
  const name = (card) => renderToStaticMarkup(h(CardName, { card }));
  ck("  ...and kept whole beside its pill, a device's name not", name(bare) === '<span class="fm-name-whole">Draws less than usual.</span>' && name(named) === "Pump", [name(bare), name(named)]);
  const same = ticketCard({ ...t, title: "Pump" }, { device: "Pump" });
  ck("  ...titled as its device: said once", same.title === "Pump" && same.about === undefined, same);
}

// the Tickets tab draws that pill: its DeviceChip takes the name and the device from recordDevicePill, nothing else
{
  const tree = parseTsx("components/fm/TicketsTab.tsx");
  const chips = elements(tree, "DeviceChip");
  ck("TicketsTab's DeviceChip names and opens the pill's device",
     chips.length > 0 && chips.every((c) => propText(c, "entityId") === "pill.opens" && propText(c, "label") === "pill.label")
     && /const pill = recordDevicePill\(t,/.test(tree.text), chips.map((c) => [propText(c, "entityId"), propText(c, "label")]));
}

done("✅ a ticket's device pill names and opens its Inbox card's device");
