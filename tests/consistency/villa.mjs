// tests/consistency/villa.mjs
// ONE PRETEND VILLA the checks can open the whole app in (architecture review round 2, 2026-12-06): the villa's system
// (states, its config, the registry's rooms, floors and devices), the app's config, who is signed in, the VESTA Agent's
// presence and the Facility record, each handed to its store's provider in place of its live connection (App's
// `world`). Nothing is fetched, sent or stored.
//
//   import { pretendVilla, pretendDevice, withinVilla } from "../consistency/villa.mjs";
//   pretendDevice();                                   // the browser pieces a first render reads (before importing src)
//   const world = await pretendVilla({ role: "guest" });   // owner | ops | guest | null (nobody signed in)
//   renderToString(h(App, { world }))
//   renderToStaticMarkup(await withinVilla(world, h(MessagesTab, props)))   // one piece of the villa view, in the villa
//
// Copied from the UI harness's "Villa Serenity" (.scratch/ui-harness/ux.tsx, gitignored), with placeholder ids: rooms
// Living, Kitchen, Entrance (1F); Master Bedroom, Bath, Study (2F); five lights on, three cameras, the gate lock and
// the front door, scenes per room; an overdue task, an open fault, a ticket in progress, a fault on Watch, closed
// faults, a sensor not answering. Every date is relative to now. The add-on's messages (architecture review round 3,
// 2026-12-06): a visit at the gate with two photos and its Unlock, VESTA's card of the gate's alert #212 with its photo,
// VESTA asking for an approval (Approve / Refuse), and a short conversation, VESTA's answer with a photo and Continue.

const H = 3600_000, D = 24 * H;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const ahead = (ms) => new Date(Date.now() + ms).toISOString();
const ent = (id, state, attributes = {}, changed = ago(2 * H)) => ({ entity_id: id, state, attributes,
  last_changed: changed, last_updated: changed, context: { id: "x", parent_id: null, user_id: null } });
const light = (id, name, on) => ent(id, on ? "on" : "off", { friendly_name: name, brightness: 200,
  supported_color_modes: ["brightness"], color_mode: on ? "brightness" : null });
const scene = (id, name, members) => ent(id, "2026-11-24T10:00:00Z", { friendly_name: name, entity_id: members });

const STATES = [
  light("light.example_living_ceiling", "Living ceiling", true), light("light.example_living_lamp", "Living lamp", true),
  ent("media_player.example_living_speaker", "playing", { friendly_name: "Living speaker", volume_level: 0.3, media_title: "Morning jazz", supported_features: 152461 }),
  ent("climate.example_living_ac", "cool", { friendly_name: "Living AC", hvac_modes: ["off", "cool", "dry", "fan_only"], current_temperature: 26, temperature: 24, min_temp: 16, max_temp: 30, target_temp_step: 1 }),
  light("light.example_kitchen_spot", "Kitchen spot", true), light("light.example_kitchen_counter", "Kitchen counter", false),
  ent("fan.example_kitchen_hood", "off", { friendly_name: "Kitchen hood", percentage: 0, percentage_step: 33, supported_features: 1 }),
  ent("lock.example_gate", "locked", { friendly_name: "Gate" }), ent("lock.example_front_door", "locked", { friendly_name: "Front door" }),
  light("light.example_entrance_porch", "Entrance porch", false),
  ent("camera.example_gate", "idle", { friendly_name: "Gate camera", supported_features: 0 }),
  ent("camera.example_parking", "idle", { friendly_name: "Parking camera", supported_features: 0 }),
  ent("camera.example_entrance", "idle", { friendly_name: "Entrance camera", supported_features: 0 }),
  ent("switch.example_pool_pump", "off", { friendly_name: "Pool pump" }, ago(30 * H)),
  ent("climate.example_master_ac", "off", { friendly_name: "Master Bedroom AC", hvac_modes: ["off", "cool", "dry"], current_temperature: 27, temperature: 25, min_temp: 16, max_temp: 30, target_temp_step: 1 }),
  light("light.example_master_ceiling", "Master Bedroom ceiling", false), light("light.example_master_reading", "Reading lamp", true),
  ent("cover.example_master_blind", "open", { friendly_name: "Master Bedroom blind", current_position: 100, supported_features: 15 }),
  light("light.example_bath_mirror", "Bath mirror", false),
  ent("binary_sensor.example_bath_leak", "off", { friendly_name: "Bath leak sensor", device_class: "moisture" }),
  light("light.example_study_desk", "Study desk", true),
  ent("sensor.example_study_temperature", "unavailable", { friendly_name: "Study temperature", unit_of_measurement: "°C", device_class: "temperature" }, ago(9 * H)),
  scene("scene.example_entrance_arrival", "Arrival", ["light.example_entrance_porch", "lock.example_front_door"]),
  scene("scene.example_living_evening", "Evening", ["light.example_living_ceiling", "light.example_living_lamp"]),
  scene("scene.example_master_good_night", "Good night", ["light.example_master_ceiling", "light.example_master_reading", "cover.example_master_blind"]),
  ent("sun.sun", "above_horizon", {}),
];
/** Each device's room, by the word after `example_` in its id. */
const ROOM = { living: "Living", kitchen: "Kitchen", entrance: "Entrance", gate: "Entrance", front: "Entrance",
  parking: "Entrance", pool: "Entrance", master: "Master Bedroom", bath: "Bath", study: "Study" };
const FLOOR = { Living: 1, Kitchen: 1, Entrance: 1, "Master Bedroom": 2, Bath: 2, Study: 2 };
const roomOf = (id) => ROOM[id.split(".")[1].replace(/^example_/, "").split("_")[0]] ?? "";
const domainOf = (id) => id.split(".")[0];

/** The Facility record: two schedules (one overdue), costs this month, five tickets in every stage. */
function facilityRecord() {
  const step = (at, status, extra = {}) => ({ at, status, by: "Facility Manager", role: "ops", photoIds: [], ...extra });
  const agentStep = (at, status, extra = {}) => ({ at, status, by: "VESTA Agent", photoIds: [], ...extra });
  const firstOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const inMonth = (days) => new Date(Math.max(firstOfMonth.getTime() + H, Date.now() - days * D)).toISOString();
  return {
    schedules: [
      { id: "s-ac-filters", title: "Clean AC filters", everyDays: 30, entityId: "climate.example_master_ac", room: "Master Bedroom", enabled: true, createdAt: ago(45 * D) },
      { id: "s-pool", title: "Pool water test", everyDays: 7, room: "Entrance", enabled: true, createdAt: ago(20 * D) },
    ],
    completions: [{ id: "c-pool", scheduleId: "s-pool", at: ago(2 * D), by: "Facility Manager", role: "ops", who: "Wayan", photoIds: [] }],
    costs: [
      { id: "k-gate", at: inMonth(2), amountIdr: 4_500_000, label: "New gate motor board", category: "major", entityId: "lock.example_gate", deviceLabel: "Gate", room: "Entrance", photoIds: [] },
      { id: "k-ac", at: inMonth(5), amountIdr: 850_000, label: "AC gas refill", category: "minor", entityId: "climate.example_living_ac", deviceLabel: "Living AC", room: "Living", photoIds: [] },
    ],
    tickets: [
      { id: "t-212", title: "Gate lock jams when closing", status: "in_progress", openedAt: ago(28 * H), entityId: "lock.example_gate", deviceLabel: "Gate",
        room: "Entrance", photoIds: [], alertNumber: 212, alertPriority: "P2", origin: "alert", source: "vesta_agent",
        updates: [agentStep(ago(28 * H), "open"), step(ago(26 * H), "in_progress", { note: "Technician booked for tomorrow" })] },
      { id: "t-213", title: "Pool pump not running", status: "open", openedAt: ago(5 * H), entityId: "switch.example_pool_pump", deviceLabel: "Pool pump",
        room: "Entrance", photoIds: [], alertNumber: 213, alertPriority: "P2", origin: "alert", source: "vesta_agent", check: "minutes",
        updates: [agentStep(ago(5 * H), "open")] },
      { id: "t-hood", title: "Kitchen hood not responding", status: "resolved", openedAt: ago(20 * H), resolvedAt: ago(3 * H), entityId: "fan.example_kitchen_hood",
        deviceLabel: "Kitchen hood", room: "Kitchen", photoIds: [], confirmsBy: ahead(9 * H),
        updates: [step(ago(20 * H), "open"), step(ago(3 * H), "resolved", { note: "Breaker reset" })] },
      { id: "t-205", title: "Bath leak sensor: water detected", status: "resolved", openedAt: ago(2 * D + 6 * H), resolvedAt: ago(2 * D + 3 * H),
        entityId: "binary_sensor.example_bath_leak", deviceLabel: "Bath leak sensor", room: "Bath", photoIds: [], alertNumber: 205, alertPriority: "P1",
        origin: "alert", source: "vesta_agent", updates: [agentStep(ago(2 * D + 6 * H), "open"), step(ago(2 * D + 3 * H), "resolved", { note: "Shower seal replaced" })] },
      { id: "t-livingac", title: "Living AC not cooling", status: "resolved", openedAt: ago(7 * D), resolvedAt: ago(5 * D), entityId: "climate.example_living_ac",
        deviceLabel: "Living AC", room: "Living", photoIds: [], costId: "k-ac",
        updates: [step(ago(7 * D), "open"), step(ago(5 * D), "resolved", { who: "Example AC service", note: "Gas refilled" })] },
    ],
    savedDocuments: [],
  };
}

const noop = () => {};
/** A connection that sends nothing anywhere: every command is taken, nothing is ever pushed. */
function quietActions(entities) {
  const callService = async () => ({ ok: true });
  return {
    getEntitiesSnapshot: () => entities,
    ws: { callService, sendMessagePromise: async () => [], subscribeMessage: async () => noop, subscribeEvents: async () => noop },
    subscribe: () => noop, subscribeAll: () => noop, callService, connect: async () => {}, setUnavailableByDesign: noop,
  };
}

/** A photo the add-on keeps, by its id (32 hex digits). */
const photoId = (c) => `${c.repeat(32)}.jpg`;
/** A read of one of the add-on's feeds holding everything it keeps (messages/feed FeedRead). */
const feedRead = (items, said = {}) => ({ items, last: Math.max(0, ...items.map((x) => x.seq)), first: 0, kept: null, said });

/** The add-on's messages, as its feeds answer (read by the app's own readers): the villa's, VESTA's, the conversation. */
async function messages() {
  const { parseAnnouncement, parseVestaMessage } = await import("@/messages/announcements");
  const { parseTurn } = await import("@/messages/conversation");
  const visit = { seq: 1, at: ago(10 * 60_000), key: "visit:example-gate", buttons: [[["🔓 Unlock", "/unlock"]]],
    message: "<b>🔔 Visitor at the gate</b>\nTo: Owner &amp; FM\n<blockquote>Someone is at the gate.</blockquote>",
    photos: [{ id: photoId("a"), label: "Gate camera", at: ago(10 * 60_000) }, { id: photoId("b"), label: "Parking camera", at: ago(9 * 60_000) }] };
  const alert = { seq: 1, at: ago(28 * H), key: "incident:212", title: "#212-P2", to: "Owner & FM", lead: "🔒 Gate lock jams",
    body: "The gate did not lock after closing.", status: ["Alert sent (to: FM)", "⚙️ Still open"],
    photos: [{ id: photoId("c"), label: "Gate camera", at: ago(28 * H) }],
    buttons: [{ label: "Done", kind: "d", id: "212" }, { label: "Need help", kind: "w", id: "212" }] };
  const approval = { seq: 2, at: ago(30 * 60_000), key: "thread:example-approval", title: "Turn the pool pump on for 2h?",
    body: "It has been off for 30h.", status: ["Waiting for approval"],
    buttons: [{ label: "Approve", kind: "a", id: "example-approval:y" }, { label: "Refuse", kind: "a", id: "example-approval:n" }] };
  const turns = [
    { seq: 1, key: "q1", from: "person", at: ago(5 * 60_000), text: "Is the pool pump running?" },
    { seq: 2, key: "a1", from: "vesta", at: ago(4 * 60_000), text: "No: it has been off for 30h. Here is the plant room.",
      photos: [photoId("d")], buttons: [{ label: "Continue", kind: "c", id: "example-more" }] },
  ];
  return {
    messages: { villa: feedRead([parseAnnouncement(visit)]), vesta: feedRead([parseVestaMessage(alert), parseVestaMessage(approval)]) },
    conversation: { read: feedRead(turns.map(parseTurn), { vesta: "online" }) },
  };
}

/** The pretend villa, as App's `world`: `role` is who is signed in (null: nobody yet, the profile picker). */
export async function pretendVilla({ role = "owner" } = {}) {
  const { DEFAULT_CONFIG } = await import("@/config/AppConfig");
  const entities = Object.fromEntries(STATES.map((e) => [e.entity_id, e]));
  const areas = Object.fromEntries(STATES.filter((e) => roomOf(e.entity_id)).map((e) => [e.entity_id, roomOf(e.entity_id)]));
  const state = {
    entities, suppressedEntityIds: new Set(), hiddenInHaEntityIds: new Set(), unavailableByDesign: new Set(),
    entityAreaNames: areas, entityFloorNumbers: Object.fromEntries(Object.entries(areas).map(([id, r]) => [id, FLOOR[r]])),
    // each entity its own device (the harness's lesson: a shared device id put one camera under another device's window)
    entityDeviceIds: Object.fromEntries(STATES.map((e) => [e.entity_id, "dev-" + e.entity_id.replace(".", "-")])), deviceUnits: {},
    connection: "connected", villaRead: true, haConfig: { location_name: "The Example House", time_zone: "UTC", unit_system: { temperature: "°C" } },
    lastError: null, serviceError: null,
  };
  const config = {
    ...DEFAULT_CONFIG, teleportPoints: [], siteTitle: "The Example House",
    entityMap: Object.fromEntries(STATES.filter((e) => !["sun", "scene"].includes(domainOf(e.entity_id))).map((e) => [e.entity_id,
      { entityId: e.entity_id, type: domainOf(e.entity_id), label: String(e.attributes.friendly_name) }])),
    fmContract: { monthlyCap: 5_000_000, warnAtPercent: 80 },
  };
  return {
    ha: { state, actions: quietActions(entities) },
    config: { config, resolvedRooms: areas },
    profile: { role },
    agent: { status: { state: "online", lastSeen: new Date().toISOString(),
      cadence: { checkMinutes: 5, nightlyAt: "02:00", lastLookAt: ago(60_000) } } },
    fm: { data: facilityRecord(), retention: null },
    ...(await messages()),
  };
}

/** `piece` drawn as a piece of the villa view: in the view's place, under every provider the app sets up over `world`
 *  (App `piece`), so it reads what it reads in the app, and a read outside a provider throws as it would there. */
export async function withinVilla(world, piece) {
  const { default: App } = await import("@/App");
  const React = (await import("react")).default;
  return React.createElement(App, { world, piece });
}

/** The browser pieces the app's first render reads, on Node: the page's address (`search`: `?view=pictures` is a device
 *  on the villa pictures), this tab's and this device's storage (empty), a history. Call before the app's code is
 *  imported; the first-run tips are marked seen, as on a device that opened VESTA UI before. */
export function pretendDevice({ search = "" } = {}) {
  const storage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  // it has opened the messages before and read none (nothing stored is a new device, where nothing kept counts as unread)
  globalThis.localStorage.setItem("villa-kiosk:messages-read", "[]");
  globalThis.location = { search, href: `http://localhost/${search}`, pathname: "/", origin: "http://localhost", hash: "" };
  // the page's own address read through `window` too (a photo's address: the add-on's, no Ingress prefix)
  globalThis.window = { location: globalThis.location };
  globalThis.history = { state: null, length: 1, replaceState: noop, pushState: noop, back: noop };
  localStorage.setItem("villa-kiosk:first-run-tips-seen", "1");
  localStorage.setItem("villa-kiosk:guest-tips-off", "1");
}
