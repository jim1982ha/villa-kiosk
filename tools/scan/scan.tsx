// The runtime scan's page (README.md): the REAL Dashboard over an invented villa and about 400 devices, its stores
// built by the server at the size asked (vite.config.ts /__scale, gen.mjs). Placeholders only.
//   Rooms: Living, Kitchen, Entrance (1F); Master Bedroom, Bath, Study (2F). 5 lights on, 3 cameras, the Gate lock and
//   the Front door, scenes per room, and 370 generated devices spread over the rooms.
//   Problems: an overdue task (Clean AC filters, Master Bedroom AC); an open fault (#213 Pool pump); a ticket in
//   progress (#212 Gate lock jams when closing); a fault on Watch (Kitchen hood); closed faults (#205 Bath leak sensor,
//   Living AC); a sensor not answering (Study temperature). Rings and a visit at the gate are in feeds.json.
// Query: ?x=0|1|3 (the stores' size)  ?role=owner|ops|guest  ?theme=light|dark  ?dn=day|night
// Everything is dated from now, so the page reads the same any day.
const q = new URLSearchParams(location.search);
const H = 3600_000, D = 24 * H;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
const ent = (id: string, state: string, attributes: Record<string, unknown> = {}, changed = ago(2 * H)) => ({ entity_id: id, state, attributes,
  last_changed: changed, last_updated: changed, context: { id: "x", parent_id: null, user_id: null } });
const light = (id: string, name: string, on: boolean) => ent(id, on ? "on" : "off", { friendly_name: name, brightness: 200,
  supported_color_modes: ["brightness"], color_mode: on ? "brightness" : null });
const E = [
  light("light.living_ceiling", "Living ceiling", true), light("light.living_lamp", "Living lamp", true),
  ent("media_player.living_speaker", "playing", { friendly_name: "Living speaker", volume_level: 0.3, media_title: "Morning jazz", supported_features: 152461 }),
  ent("climate.living_ac", "cool", { friendly_name: "Living AC", hvac_modes: ["off", "cool", "dry", "fan_only"], current_temperature: 26, temperature: 24, min_temp: 16, max_temp: 30, target_temp_step: 1 }),
  light("light.kitchen_spot", "Kitchen spot", true), light("light.kitchen_counter", "Kitchen counter", false),
  ent("fan.kitchen_hood", "off", { friendly_name: "Kitchen hood", percentage: 0, percentage_step: 33, supported_features: 1 }),
  ent("lock.gate", "locked", { friendly_name: "Gate" }), ent("lock.front_door", "locked", { friendly_name: "Front door" }),
  light("light.entrance_porch", "Entrance porch", false),
  ent("camera.gate", "idle", { friendly_name: "Gate camera", supported_features: 0 }),
  ent("camera.parking", "idle", { friendly_name: "Parking camera", supported_features: 0 }),
  ent("camera.entrance", "idle", { friendly_name: "Entrance camera", supported_features: 0 }),
  ent("switch.pool_pump", "off", { friendly_name: "Pool pump" }, ago(30 * H)),
  ent("climate.master_bedroom_ac", "off", { friendly_name: "Master Bedroom AC", hvac_modes: ["off", "cool", "dry"], current_temperature: 27, temperature: 25, min_temp: 16, max_temp: 30, target_temp_step: 1 }),
  light("light.master_bedroom_ceiling", "Master Bedroom ceiling", false), light("light.master_bedroom_reading", "Reading lamp", true),
  ent("cover.master_bedroom_blind", "open", { friendly_name: "Master Bedroom blind", current_position: 100, supported_features: 15 }),
  light("light.bath_mirror", "Bath mirror", false),
  ent("binary_sensor.bath_leak", "off", { friendly_name: "Bath leak sensor", device_class: "moisture" }),
  light("light.study_desk", "Study desk", true),
  ent("sensor.study_temperature", "unavailable", { friendly_name: "Study temperature", unit_of_measurement: "°C", device_class: "temperature" }, ago(9 * H)),
  ent("scene.entrance_arrival", "2026-11-24T10:00:00Z", { friendly_name: "Arrival", entity_id: ["light.entrance_porch", "lock.front_door"] }),
  ent("scene.entrance_away", "2026-11-24T10:00:00Z", { friendly_name: "Away", entity_id: ["light.entrance_porch", "lock.gate", "lock.front_door"] }),
  ent("scene.living_evening", "2026-11-24T10:00:00Z", { friendly_name: "Evening", entity_id: ["light.living_ceiling", "light.living_lamp"] }),
  ent("scene.master_bedroom_good_night", "2026-11-24T10:00:00Z", { friendly_name: "Good night", entity_id: ["light.master_bedroom_ceiling", "light.master_bedroom_reading", "cover.master_bedroom_blind"] }),
  ent("sun.sun", "above_horizon", {}),
];
// 370 more devices (about 400 in all), spread over the rooms; 120 of them on the map
const ROOMS6 = ["Living", "Kitchen", "Entrance", "Master Bedroom", "Bath", "Study"];
const GEN_ROOM: Record<string, string> = {};
{ const doms = ["sensor", "sensor", "binary_sensor", "light", "switch", "sensor", "climate", "cover"];
  for (let i = 0; i < 370; i++) { const d = doms[i % doms.length], id = `${d}.room${i % 20}_thing${i}`; GEN_ROOM[id] = ROOMS6[i % 6];
    E.push(d === "sensor" ? ent(id, String(20 + (i % 9)), { friendly_name: `Thing ${i}`, unit_of_measurement: i % 2 ? "W" : "°C", device_class: i % 2 ? "power" : "temperature", state_class: "measurement" })
      : d === "light" ? light(id, `Thing ${i}`, false) : d === "climate" ? ent(id, "off", { friendly_name: `Thing ${i}`, hvac_modes: ["off", "cool"], current_temperature: 26, temperature: 24, min_temp: 16, max_temp: 30 })
      : d === "cover" ? ent(id, "closed", { friendly_name: `Thing ${i}`, current_position: 0, supported_features: 15 }) : ent(id, "off", { friendly_name: `Thing ${i}`, ...(d === "binary_sensor" ? { device_class: "motion" } : {}) })); } }
// three devices no record names and the map does not show: what "a device no card names reports" pushes (scan.py)
for (const id of ["sensor.scan_power", "sensor.scan_temp", "sensor.scan_power2"]) E.push(ent(id, "20", { friendly_name: id.split(".")[1], state_class: "measurement" }));
const ROOM: Record<string, string> = {
  living: "Living", kitchen: "Kitchen", entrance: "Entrance", gate: "Entrance", front: "Entrance", parking: "Entrance",
  pool: "Entrance", master: "Master Bedroom", bath: "Bath", study: "Study",
};
const roomOf = (id: string) => GEN_ROOM[id] ?? ROOM[id.split(".")[1].split("_")[0]] ?? "";
const FLOOR: Record<string, number> = { Living: 1, Kitchen: 1, Entrance: 1, "Master Bedroom": 2, Bath: 2, Study: 2 };
const areas = Object.fromEntries(E.filter((e) => roomOf(e.entity_id)).map((e) => [e.entity_id, roomOf(e.entity_id)]));
(globalThis as any).__ENTITIES = Object.fromEntries(E.map((e) => [e.entity_id, e]));
(globalThis as any).__AREAS = areas;
(globalThis as any).__ROOMS = areas;
(globalThis as any).__FLOORS = Object.fromEntries(Object.entries(areas).map(([id, r]) => [id, FLOOR[r]]));
(globalThis as any).__DEVICES = Object.fromEntries(E.map((e) => [e.entity_id, "dev-" + e.entity_id.replace(".", "-")]));
const { DEFAULT_CONFIG } = await import("@/config/AppConfig");
(globalThis as any).__CONFIG = {
  siteTitle: "Example Villa",
  entityMap: Object.fromEntries(E.filter((e, i) => i < 150 && !["sun", "scene"].includes(e.entity_id.split(".")[0])).map((e) => [e.entity_id,
    { entityId: e.entity_id, type: e.entity_id.split(".")[0], label: String(e.attributes.friendly_name) }])),
  render: { ...DEFAULT_CONFIG.render, dayNightPreview: q.get("dn") ?? "day" },
  fmContract: { monthlyCap: 5_000_000, warnAtPercent: 80 },
};

// The Facility record, seeded into the server's /fm-data at each load (the real FmDataProvider reads it)
const step = (at: string, status: string, extra: Record<string, unknown> = {}) => ({ at, status, by: "Facility Manager", role: "ops", photoIds: [], ...extra });
const agentStep = (at: string, status: string, extra: Record<string, unknown> = {}) => ({ at, status, by: "VESTA Agent", photoIds: [], ...extra });
const month = new Date(); const firstOfMonth = new Date(month.getFullYear(), month.getMonth(), 1);
const inMonth = (days: number) => new Date(Math.max(firstOfMonth.getTime() + H, Date.now() - days * D)).toISOString();
const lastMonth = new Date(month.getFullYear(), month.getMonth() - 1, 1);
const lastMonthId = `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, "0")}`;
const lastMonthName = lastMonth.toLocaleString("en", { month: "long", year: "numeric" });
const FM = {
  schedules: [
    { id: "s-ac-filters", title: "Clean AC filters", everyDays: 30, entityId: "climate.master_bedroom_ac", room: "Master Bedroom", enabled: true, createdAt: ago(45 * D) },
    { id: "s-pool", title: "Pool water test", everyDays: 7, room: "Entrance", enabled: true, createdAt: ago(20 * D) },
  ],
  completions: [
    { id: "c-pool", scheduleId: "s-pool", at: ago(2 * D), by: "Facility Manager", role: "ops", photoIds: [] },
  ],
  costs: [
    { id: "k-gate", at: inMonth(2), amountIdr: 4_500_000, label: "New gate motor board", category: "major", entityId: "lock.gate", deviceLabel: "Gate", room: "Entrance", photoIds: [] },
    { id: "k-pool", at: inMonth(3), amountIdr: 320_000, label: "Pool chemicals", category: "minor", room: "Entrance", photoIds: [] },
    { id: "k-ac", at: inMonth(5), amountIdr: 850_000, label: "AC gas refill", category: "minor", entityId: "climate.living_ac", deviceLabel: "Living AC", room: "Living", photoIds: [] },
  ],
  tickets: [
    { id: "t-212", title: "Gate lock jams when closing", status: "in_progress", openedAt: ago(28 * H), entityId: "lock.gate", deviceLabel: "Gate",
      room: "Entrance", photoIds: [], alertNumber: 212, alertPriority: "P2", origin: "alert", source: "vesta_agent",
      updates: [agentStep(ago(28 * H), "open", { kind: undefined }), step(ago(26 * H), "in_progress", { note: "Technician booked for tomorrow" })] },
    { id: "t-213", title: "Pool pump not running", status: "open", openedAt: ago(5 * H), entityId: "switch.pool_pump", deviceLabel: "Pool pump",
      room: "Entrance", photoIds: [], alertNumber: 213, alertPriority: "P2", origin: "alert", source: "vesta_agent", check: "minutes",
      raisedBy: { automation: "automation.pool_pump_watch", name: "Pool pump watch" },
      updates: [agentStep(ago(5 * H), "open")] },
    { id: "t-hood", title: "Kitchen hood not responding", status: "resolved", openedAt: ago(20 * H), resolvedAt: ago(3 * H), entityId: "fan.kitchen_hood",
      deviceLabel: "Kitchen hood", room: "Kitchen", photoIds: [], confirmsBy: ahead(9 * H),
      updates: [step(ago(20 * H), "open"), step(ago(3 * H), "resolved", { note: "Breaker reset" })] },
    { id: "t-205", title: "Bath leak sensor: water detected", status: "resolved", openedAt: ago(2 * D + 6 * H), resolvedAt: ago(2 * D + 3 * H),
      entityId: "binary_sensor.bath_leak", deviceLabel: "Bath leak sensor", room: "Bath", photoIds: [], alertNumber: 205, alertPriority: "P1",
      origin: "alert", source: "vesta_agent", updates: [agentStep(ago(2 * D + 6 * H), "open"), step(ago(2 * D + 3 * H), "resolved", { note: "Shower seal replaced" })] },
    { id: "t-livingac", title: "Living AC not cooling", status: "resolved", openedAt: ago(7 * D), resolvedAt: ago(5 * D), entityId: "climate.living_ac",
      deviceLabel: "Living AC", room: "Living", photoIds: [], costId: "k-ac",
      updates: [step(ago(7 * D), "open"), step(ago(5 * D), "resolved", { who: "AC service", note: "Gas refilled" })] },
  ],
  savedDocuments: [
    { id: "d-recap", kind: "recap", month: lastMonthId, generatedAt: ago(4 * D),
      markdown: `# Monthly recap: ${lastMonthName}\n\n## Spend\n\n| | Amount |\n|---|---:|\n| Minor | 2,140,000 |\n| Major | 0 |\n| Total | 2,140,000 |\n\n## Maintenance\n\n- Clean AC filters: done once\n- Pool water test: done 4 times\n\n## Faults\n\n- 3 raised, 3 resolved; average time to resolve 19 h\n` },
  ],
};
(window as any).__scale = await (await fetch(`/__scale?x=${q.get("x") ?? 1}`, { method: "POST", body: JSON.stringify(FM) })).json();

if (!q.get("tips")) { localStorage.setItem("villa-kiosk:first-run-tips-seen", "1"); localStorage.setItem("villa-kiosk:guest-tips-off", "1"); }
else { localStorage.removeItem("villa-kiosk:first-run-tips-seen"); localStorage.removeItem("villa-kiosk:guest-tips-off"); sessionStorage.removeItem("villa-kiosk:guest-tips-shown"); }
const { createRoot } = await import("react-dom/client");
await import("@/styles.css");
document.documentElement.setAttribute("data-theme", q.get("theme") ?? "light");
const { default: Dashboard } = await import("@/pages/Dashboard");
const { FmDataProvider } = await import("@/fm/FmDataContext");
const { SuperadminGate } = await import("@/auth/SuperadminGate");
const { TipLayer } = await import("@/components/common/Tip");
// the conversation with VESTA is set up by App, around the villa page (architecture review round 2, 2026-12-06)
const { ConversationProvider } = await import("@/messages/ConversationContext");
const { useConfig } = await import("@/config/ConfigContext");
function Grab() { (globalThis as any).__cfg = useConfig(); return null; }
createRoot(document.getElementById("root")!).render(
  <div className="app-root"><Grab /><TipLayer /><FmDataProvider><SuperadminGate><ConversationProvider><Dashboard /></ConversationProvider></SuperadminGate></FmDataProvider></div>);
