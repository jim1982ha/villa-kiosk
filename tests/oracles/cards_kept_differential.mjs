// THE CARDS KEPT ARE THE CARDS MADE ANEW, AT EVERY READING (config/cockpitIssues.cardsKept against cockpitIssues with
// no memory; review of 2026-12-24: two kept cards were found stale by this test: a ticket's title worded with a
// duration froze, and a device added by a live report left the cards as they were). Random sequences of everything
// that can change what a card says, through the app's own villa model pieces (villaDevices, deviceAccess, attentionOf,
// attentionFor) memoised as React memoises them: device reports alone, in batches, behind a batch never drawn, a
// reconnect's read, devices added and removed, tickets edited, the record read again (fmApi.keepSameRecords), the
// clock moving by seconds, minutes and days, the Agent's timing, the profile, the settings, the registry, the
// critical list, the map's devices and their order, the villa's time zone, messages arriving, rewritten and erased,
// and titles that say a duration. After EVERY step the kept answer is compared with the one made anew from copies of
// the records (so nothing a record's own cache holds can hide a stale answer), and every seventh step the Inbox's
// placing with it. Seeded: the same steps at every run. Nothing here is a real villa's (placeholders).
import { isDeepStrictEqual } from "node:util";
import { ck, done } from "../consistency/check.mjs";
const { villaDevices, deviceFolding, lookFacts } = await import("@/config/deviceGroups");
const { onTheMap, sameOnTheMap } = await import("@/config/onTheMap");
const { dismissedEntitySet } = await import("@/config/dismissedEntities");
const { batteryTracker } = await import("@/config/batteryIds");
const { deviceAccess } = await import("@/auth/deviceAccess");
const { NO_MARKS } = await import("@/utils/deviceActivity");
const { attentionOf, attentionFor, alarmsOnce, sinceEntities } = await import("@/config/attention");
const { cockpitIssues, cardsKept, cardsMemory, cardSettings } = await import("@/config/cockpitIssues");
const { DEFAULT_CONFIG } = await import("@/config/AppConfig");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
const { keepSameRecords } = await import("@/fm/fmApi");
const { messagePlaces } = await import("@/messages/messagesModel");
const { sameSet } = await import("@/utils/sameData");
const { setVillaTimeZone, villaTimeZone } = await import("@/utils/villaClock");

const realNow = Date.now;
/** One run of `STEPS` random steps from `SEED`: how many readings differed, and what was done. */
function run(SEED, STEPS) {
let seed = SEED;
// (the generator's high bits: its low ones repeat every few draws, and a step would always pick the same of four)
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 9) % n; };
const pick = (l) => l[rnd(l.length)];
const chance = (n) => rnd(n) === 0;
const said = [];

// two clocks, as the page has: the real one (Date.now), and the minute's (hooks/useNow), set at its tick
let NOW = new Date(2026, 11, 24, 20, 0).getTime(), MINUTE = NOW;
const at = (min) => new Date(NOW + min * 60_000).toISOString();

// ── the villa ────────────────────────────────────────────────────────────────
const DOMAINS = ["light", "switch", "sensor", "binary_sensor", "lock", "siren", "camera", "cover", "climate"];
const STATES = { light: ["on", "off", "unavailable", "unknown"], switch: ["on", "off", "unavailable"], sensor: ["12", "3", "ok", "triggered", "unavailable", "unknown", "97"],
  binary_sensor: ["on", "off", "unavailable"], lock: ["locked", "unlocked", "jammed", "unavailable", "locking"], siren: ["on", "off", "unavailable"],
  camera: ["idle", "recording", "unavailable"], cover: ["open", "closed", "unavailable"], climate: ["cool", "off", "unavailable"] };
const CLASSES = { sensor: [undefined, "battery", "temperature", "problem"], binary_sensor: [undefined, "smoke", "moisture", "door", "problem", "battery", "gas", "safety", "tamper"] };
const N = 60;
const ids = [];
let entities = {};
const mkEntity = (id, i) => {
  const d = id.split(".")[0];
  const dc = CLASSES[d] ? pick(CLASSES[d]) : undefined;
  return { entity_id: id, state: pick(STATES[d]), attributes: { friendly_name: `Thing ${i}`, ...(dc ? { device_class: dc } : {}) },
    last_changed: at(-rnd(3000)), last_updated: at(-rnd(300)), context: { id: "" } };
};
for (let i = 0; i < N; i++) { const id = `${DOMAINS[i % DOMAINS.length]}.room${i % 6}_thing${i}`; ids.push(id); entities[id] = mkEntity(id, i); }
// ids the records may name that the villa's system does not have (yet)
const GHOSTS = ["switch.room1_ghost_a", "sensor.room2_ghost_b", "lock.room3_ghost_c", "light.room4_ghost_d"];
let extra = 0;

// every setting the app has, at its default (config/AppConfig), so a step can change each of them
let config = { ...DEFAULT_CONFIG, entityMap: {}, deviceGroups: [], dismissedEntityIds: [], hiddenCategories: [], onlyOn: false, tabletLanguage: "en" };
const SETTINGS = Object.keys(config);
// (the lists the villa model reads have steps of their own: here each is only read again, saying the same)
const OWN_STEP = ["entityMap", "deviceGroups", "dismissedEntityIds", "hiddenCategories"];
let settingTurn = SEED * 9;   // each run starts its round elsewhere
const settingsChanged = new Set();
for (let i = 0; i < N; i += 2) config.entityMap[ids[i]] = { entityId: ids[i], type: ["light", "switch", "sensor", "binary_sensor", "lock", "switch", "camera", "cover", "climate"][i % DOMAINS.length], label: `Label ${i}` };
let resolvedRooms = Object.fromEntries(ids.filter((_, i) => i % 3).map((id, i) => [id, `Room ${i % 5}`]));
let sceneEntityIds = new Set(ids.filter((_, i) => i % 5 === 0));
let hidden = new Set([ids[7]]), suppressed = new Set([ids[9]]);
let entityDeviceIds = Object.fromEntries(ids.map((id, i) => [id, `dev${Math.floor(i / 3) % 25}`]).filter((_, i) => i % 4 !== 3));
let deviceUnits = {};
let critical = new Set([ids[4], ids[13], ids[22]]);
let villaRead = true;
let role = "owner";
let cadence = { checkMinutes: 5, nightlyAt: "02:00" };
let sinceAt = {};
let sinceOf = (id) => sinceAt[id] ?? null;
let pushed;

let tn = 0;
const someEntity = () => (chance(8) ? pick(GHOSTS) : chance(10) ? `${pick(ids)},${pick(GHOSTS)}` : chance(12) ? `${pick(GHOSTS)},${pick(ids)}` : pick(ids));
const ticket = () => {
  const i = tn++;
  const age = 30 + rnd(6000);
  const kind = rnd(10);
  const person = chance(4);
  const updates = [{ at: at(-age), status: "open", photoIds: [], by: person ? "Owner" : "VESTA Agent", note: `Problem ${i} began` }];
  if (kind >= 7) updates.push({ at: at(-age + 10), status: "in_progress", photoIds: [], by: "Owner", who: "Owner", role: "owner" });
  if (kind < 4 || kind === 9) updates.push({ at: at(-age + 15), status: "resolved", photoIds: [], by: chance(3) ? "VESTA Agent" : "Owner",
    ...(chance(3) ? { kind: "cleared" } : {}), ...(chance(5) ? { lasting: true } : {}), ...(chance(2) ? { who: "Wayan" } : {}), note: "done" });
  const last = updates[updates.length - 1];
  return { id: `t${i}`, title: `Problem ${i}`, openedAt: at(-age), ...(chance(12) ? {} : { entityId: someEntity() }), photoIds: [],
    ...(person ? {} : { source: "vesta_agent", origin: pick(["alert", "night", "chat"]), check: pick(["minutes", "nightly"]), alertNumber: 1000 + i, alertPriority: pick(["P1", "P2", "P3"]) }),
    ...(chance(3) ? { room: `Room ${rnd(6)}` } : {}),
    // a title that says a duration, worded at every reading (fmEngine.faultName): days old, minutes old, seconds old, not yet
    ...(chance(3) ? { titlePattern: `Thing ${i} offline for {since}`, since: pick([at(-age), at(-rnd(90)), new Date(NOW - rnd(100) * 1000).toISOString(), at(rnd(3)), "never"]) } : {}),
    status: last.status,
    ...(last.status === "resolved" ? { resolvedAt: last.at, ...(chance(2) ? { confirmsBy: at(rnd(240) - 120) } : {}), ...(chance(8) ? { notWatched: true } : {}) } : {}),
    ...(last.status !== "resolved" && chance(5) ? { closesAt: at(rnd(40) - 20) } : {}),
    ...(last.status !== "resolved" && chance(9) ? { expected: "Expected while empty" } : {}),
    ...(last.status !== "resolved" && chance(9) ? { monitoredUntil: at(rnd(60)) } : {}),
    updates };
};
let fmData = { ...EMPTY_FM_DATA, tickets: Array.from({ length: 80 }, ticket) };
let messages = [];
let mseq = 1;
const message = () => { const t = pick(fmData.tickets); return { seq: mseq++, at: at(-rnd(500)), title: `#${t?.alertNumber ?? 1}-P2 problem`, to: "Owner", text: `words ${mseq}`,
  status: pick(["Closed", "", "Alert sent"]), photos: [], key: chance(5) ? null : `incident:${t?.alertNumber ?? 1}`, buttons: [], feed: "vesta", story: [], record: t?.id }; };
// the villa's own alerts (no feed): each a card of its own, its pill and its moments written in the villa's zone
const STAGES = ["new", "existing", "watch", "closed"];
let vseq = 1;
const villaAlert = () => { const n = vseq++; const named = chance(2), id = pick(ids);
  return { seq: 5000 + n, at: at(-rnd(900)), title: `Motion ${n}`, to: "Owner", text: `line ${n}`, status: pick(["Seen", "Done on the phone", ""]), photos: [], key: `visit:v${n}`, buttons: [],
    ...(named ? { device: `Thing of ${n}`, entityId: id } : {}), ...(chance(2) ? { record: `r${n}` } : {}),
    card: { title: `Motion ${n}`, stage: pick(STAGES), status: pick(["Seen", "Open"]), since: at(-rnd(2000)), until: chance(2) ? at(rnd(3000) - 600) : "", lines: [`first ${n}`, `second ${n}`], room: chance(3) ? `Room ${rnd(5)}` : "" } }; };
for (let i = 0; i < 40; i++) messages.push(chance(4) ? villaAlert() : message());

// ── React's memo, for the villa model's pieces ───────────────────────────────
const memos = new Map();
const memo = (name, make, deps) => {
  const had = memos.get(name);
  if (had && had.deps.length === deps.length && had.deps.every((d, i) => Object.is(d, deps[i]))) return had.value;
  const value = make();
  memos.set(name, { deps, value });
  return value;
};
const tracker = batteryTracker();
let lastMap = null;

function model() {
  const { entityMap, deviceGroups } = config;
  const dismissed = memo("dismissed", () => dismissedEntitySet(config.dismissedEntityIds, entities, sceneEntityIds), [config.dismissedEntityIds, entities, sceneEntityIds]);
  const map = memo("map", () => lastMap = sameOnTheMap(lastMap, onTheMap({ sceneEntityIds, entityMap, inHa: (id) => id in entities, hidden, dismissed })),
    [sceneEntityIds, entityMap, entities, hidden, dismissed]);
  const folding = memo("folding", () => deviceFolding(map.placed, deviceGroups, entityDeviceIds, deviceUnits), [map, deviceGroups, entityDeviceIds, deviceUnits]);
  const batteries = tracker(entities, pushed);
  const facts = memo("facts", () => lookFacts({ critical, hidden, suppressed, batteries, entityDeviceIds, deviceUnits, entityMap, deviceGroups, map }, folding),
    [critical, hidden, suppressed, batteries, entityDeviceIds, deviceUnits, entityMap, deviceGroups, map, folding]);
  const devices = memo("devices", () => villaDevices({ entityMap, deviceGroups, dismissed, hidden, suppressed, batteries, map, entities, villaRead,
    entityDeviceIds, folding, critical, deviceUnits, facts }),
  [entityMap, deviceGroups, dismissed, hidden, suppressed, batteries, map, entities, villaRead, entityDeviceIds, folding, critical, deviceUnits, facts]);
  // ⚠️ THE RED DEVICES ARE LISTED ONCE PER READING, for "since when" and for the problems (attention.alarmsOnce, as
  // config/VillaModel hands them): each of the two, whenever it is made, is the one made with nothing handed
  const alarms = alarmsOnce(devices, entities, entityMap);
  memo("since", () => { const ids = sinceEntities({ fmData, devices, entities, entityMap, alarms });
    parts.made++; if (!isDeepStrictEqual(ids, sinceEntities({ fmData: structuredClone(fmData), devices, entities, entityMap }))) parts.differ.push(`since, step ${history.length}`);
    return ids; }, [fmData, devices, entities, entityMap]);
  const attention = memo("attention", () => { const made = attentionOf({ devices, entities, entityMap, resolvedRooms, fmData, sinceOf, cadence, now: undefined, alarms });
    parts.made++; if (!isDeepStrictEqual(made, attentionOf({ devices, entities, entityMap, resolvedRooms, fmData, sinceOf, cadence }))) parts.differ.push(`problems, step ${history.length}: ${history.slice(-3).join(" | ")}`);
    return { devices, ...made }; },
    [devices, entities, entityMap, resolvedRooms, fmData, sinceOf, cadence]);
  const filter = config.hiddenCategories, onlyOn = config.onlyOn;
  const accessFor = memo("access", () => { const m = new Map(); return (r) => { let a = m.get(r); if (!a) m.set(r, a = deviceAccess({ role: r, entityMap, entities, map, filter, onlyOn, marks: NO_MARKS })); return a; }; },
    [map, devices, attention, entityMap, entities, facts, filter, onlyOn, villaRead]);
  const view = memo("view", () => { const sees = accessFor(role); return attentionFor(attention, (id) => sees.has(id)); }, [attention, accessFor, role]);
  return { view, map, folding, batteries };
}

const parts = { made: 0, differ: [] };
const memory = cardsMemory();
let mismatches = 0, inbox = 0, fast = 0, slow = 0;
const history = [];
let lastIssues = null;
function check(label) {
  history.push(label);
  // what reads the clock itself (attentionOf with no `now`, a title's duration) reads the pretend one
  Date.now = () => NOW;
  try {
    const { view, map, folding, batteries } = model();
    const tickets = role !== "guest";
    const opts = { fmData, cadence, now: new Date(MINUTE), entities, entityMap: config.entityMap, resolvedRooms, tickets };
    // as the page hands it (cockpit/useVillaAttention useCockpitIssues)
    const standing = [...cardSettings(config), role, map, sceneEntityIds, villaRead, folding, batteries, entityDeviceIds, deviceUnits, hidden, suppressed, critical, villaTimeZone()];
    const kept = cardsKept(memory, view, opts, standing, pushed);
    if (kept === lastIssues) fast++; else slow++;
    lastIssues = kept;
    // made anew, from copies of the records: no card kept, and nothing a record's own cache holds
    const anew = cockpitIssues(view, { ...opts, fmData: structuredClone(fmData) });
    if (!isDeepStrictEqual(kept, anew)) {
      mismatches++;
      if (mismatches <= 3) {
        const where = ["open", "watched", "closed", "tickets", "ticketAlerts", "inProgress"].filter((k) => !isDeepStrictEqual(kept[k], anew[k]));
        said.push(`seed ${SEED} step ${history.length} after: ${history.slice(-4).join(" | ")}  in ${where}`);
        for (const k of where) if (Array.isArray(kept[k])) {
          const n = Math.max(kept[k].length, anew[k].length);
          for (let i = 0; i < n; i++) if (!isDeepStrictEqual(kept[k][i], anew[k][i])) {
            const a = JSON.stringify(kept[k][i]) ?? "", b = JSON.stringify(anew[k][i]) ?? "";
            let j = 0; while (j < a.length && a[j] === b[j]) j++;
            said.push(`   ${k}[${i}] kept: …${a.slice(Math.max(0, j - 60), j + 60)}`, `   ${k}[${i}] anew: …${b.slice(Math.max(0, j - 60), j + 60)}`);
            break;
          }
        }
      }
    }
    // the Inbox built on them: the same lists as from the cards made anew
    if (history.length % 7 === 0) {
      const villa = messages.filter((m) => m.feed === undefined), copies = structuredClone(messages);
      const a = messagePlaces({ ...kept, announcements: messages, villa, read: [] });
      const b = messagePlaces({ ...anew, announcements: copies, villa: copies.filter((m) => m.feed === undefined), read: [] });
      const strip = (p, ms) => ({ issues: p.issues, visits: p.visits, waitingVisits: p.waitingVisits, start: p.start, unread: p.unread, unreadReports: p.unreadReports,
        unreadVisits: p.unreadVisits, of: ms.map((m) => p.of(m)) });
      if (!isDeepStrictEqual(strip(a, messages), strip(b, copies))) { inbox++; if (inbox <= 2) said.push(`INBOX seed ${SEED} step ${history.length} after: ${history.slice(-4).join(" | ")}`); }
    }
  } finally { Date.now = realNow; }
}

// ── the changes ──────────────────────────────────────────────────────────────
const push = (patches) => { const from = entities; entities = { ...entities }; for (const [id, e] of Object.entries(patches)) entities[id] = e; pushed = { from, ids: Object.keys(patches) }; };
const changed = (id) => {
  const e = entities[id], d = id.split(".")[0];
  const k = rnd(10);
  if (k < 6) return { ...e, state: pick(STATES[d]), last_changed: at(0), last_updated: at(0) };
  if (k === 6) return { ...e, attributes: { ...e.attributes, friendly_name: `Renamed ${rnd(50)}` }, last_updated: at(0) };
  if (k === 7 && CLASSES[d]) { const dc = pick(CLASSES[d]); const { device_class: _x, ...rest } = e.attributes; return { ...e, attributes: { ...rest, ...(dc ? { device_class: dc } : {}) } }; }
  if (k === 8) return { ...e, attributes: { ...e.attributes, battery_level: rnd(100) }, last_updated: at(0) };
  return { ...e, last_updated: at(0) };
};
const editTicket = (f) => { if (!fmData.tickets.length) return; const t = pick(fmData.tickets); fmData = { ...fmData, tickets: fmData.tickets.map((x) => (x === t ? f(t) : x)) }; };
const newConfig = (patch) => { config = { ...config, ...patch }; };

const STEPS_OF = [
  [30, "push one", () => { const id = pick(ids); push({ [id]: changed(id) }); }],
  [12, "push batch", () => { const p = {}; for (let i = 0; i < 1 + rnd(5); i++) { const id = pick(ids); p[id] = changed(id); } push(p); }],
  [4, "two batches drawn at once", () => { const a = pick(ids); push({ [a]: changed(a) }); const b = pick(ids); push({ [b]: changed(b) }); }],
  [3, "reconnect read (no batch told)", () => { entities = { ...entities }; for (let i = 0; i < rnd(4); i++) { const id = pick(ids); entities[id] = changed(id); } pushed = undefined; }],
  [4, "entity added by a push", () => { const id = chance(2) ? pick(GHOSTS) : `${pick(DOMAINS)}.room${rnd(6)}_new${extra++}`; if (id in entities) return; if (!ids.includes(id)) ids.push(id); push({ [id]: mkEntity(id, 900 + extra) }); }],
  [2, "entity added by a read", () => { const id = chance(2) ? pick(GHOSTS) : `${pick(DOMAINS)}.room${rnd(6)}_new${extra++}`; if (id in entities) return; if (!ids.includes(id)) ids.push(id); entities = { ...entities, [id]: mkEntity(id, 900 + extra) }; pushed = undefined; }],
  [2, "entity removed by a read", () => { const id = pick(ids); if (!(id in entities)) return; const { [id]: _x, ...rest } = entities; entities = rest; ids.splice(ids.indexOf(id), 1); if (!GHOSTS.includes(id)) GHOSTS.push(id); pushed = undefined; }],
  [5, "ticket: a step added", () => editTicket((t) => ({ ...t, updates: [...(t.updates ?? []), { at: at(0), status: t.status, photoIds: [], by: "VESTA Agent", kind: "noted", note: `note ${rnd(99)}` }] }))],
  [3, "ticket: closed", () => editTicket((t) => (t.status === "resolved" ? t : { ...t, status: "resolved", resolvedAt: at(0), ...(chance(2) ? { confirmsBy: at(rnd(30)) } : {}),
    updates: [...(t.updates ?? []), { at: at(0), status: "resolved", photoIds: [], by: chance(2) ? "VESTA Agent" : "Owner", ...(chance(3) ? { kind: "cleared" } : {}), ...(chance(4) ? { lasting: true } : {}) }] }))],
  [2, "ticket: reopened", () => editTicket((t) => { if (t.status !== "resolved") return t; const { resolvedAt: _a, confirmsBy: _b, notWatched: _c, ...rest } = t; return { ...rest, status: "open", updates: [...(t.updates ?? []), { at: at(0), status: "open", kind: "reopened", photoIds: [], by: "Owner" }] }; })],
  [2, "ticket: taken", () => editTicket((t) => (t.status !== "open" ? t : { ...t, status: "in_progress", updates: [...(t.updates ?? []), { at: at(0), status: "in_progress", photoIds: [], by: "Owner", who: "Owner", role: "owner" }] }))],
  [2, "ticket: retitled", () => editTicket((t) => ({ ...t, title: `Retitled ${rnd(99)}` }))],
  [2, "ticket: another device", () => editTicket((t) => ({ ...t, entityId: someEntity() }))],
  [2, "ticket: closesAt / expected / monitoredUntil", () => editTicket((t) => { if (t.status === "resolved") return { ...t, confirmsBy: at(rnd(60) - 30) }; const { closesAt: _a, expected: _b, monitoredUntil: _c, ...rest } = t;
    return { ...rest, ...(chance(2) ? { closesAt: at(rnd(30) - 10) } : {}), ...(chance(4) ? { expected: "Held" } : {}), ...(chance(4) ? { monitoredUntil: at(rnd(30)) } : {}) }; })],
  [2, "ticket: new", () => { fmData = { ...fmData, tickets: [...fmData.tickets, ticket()] }; }],
  [1, "ticket: erased", () => { if (fmData.tickets.length < 20) return; const t = pick(fmData.tickets); fmData = { ...fmData, tickets: fmData.tickets.filter((x) => x !== t) }; }],
  [3, "record read again whole (new objects, kept where the same)", () => { const fresh = JSON.parse(JSON.stringify(fmData)); if (chance(2) && fresh.tickets.length) { const t = pick(fresh.tickets); t.title = `Server ${rnd(99)}`; } fmData = keepSameRecords(fmData, fresh); }],
  [1, "record read again whole (all new objects)", () => { fmData = JSON.parse(JSON.stringify(fmData)); }],
  [1, "record: same tickets, another list", () => { fmData = { ...fmData, tickets: [...fmData.tickets] }; }],
  [1, "record: order of tickets shuffled", () => { fmData = { ...fmData, tickets: [...fmData.tickets].reverse() }; }],
  [6, "seconds on (no tick of the minute's clock)", () => { NOW += (1 + rnd(50)) * 1000; }],
  [5, "the minute's tick", () => { NOW += rnd(20) * 1000; MINUTE = NOW; }],
  [2, "minutes on", () => { NOW += (1 + rnd(50)) * 60_000; MINUTE = NOW; }],
  [1, "hours or days on", () => { NOW += (1 + rnd(80)) * 3600_000; MINUTE = NOW; }],
  [2, "cadence read again, the same", () => { cadence = cadence ? { ...cadence } : null; }],
  [1, "cadence other", () => { cadence = chance(4) ? null : { checkMinutes: pick([5, 7, 10]), nightlyAt: pick(["02:00", "03:30"]), ...(chance(2) ? { lastLookAt: at(-rnd(5)) } : {}) }; }],
  [2, "role", () => { role = pick(["owner", "ops", "guest"]); }],
  [2, "config: a label", () => { const id = pick(ids); newConfig({ entityMap: { ...config.entityMap, [id]: { entityId: id, type: config.entityMap[id]?.type ?? "switch", ...config.entityMap[id], label: `Lab ${rnd(99)}` } } }); }],
  [1, "config: disabled / linked / category", () => { const id = pick(Object.keys(config.entityMap)); const m = config.entityMap[id]; const k = rnd(3);
    newConfig({ entityMap: { ...config.entityMap, [id]: k === 0 ? { ...m, disabled: !m.disabled } : k === 1 ? { ...m, linkedEntityId: pick(ids) } : { ...m, category: pick(["lights", "security", "climate", "others"]), categoryPicked: true } } }); }],
  [1, "config: same content, new object", () => { config = { ...config }; }],
  // EVERY setting in turn (the cards stand on three of them: cockpitIssues.cardSettings): another value, or for a list
  // or a record another object, with another entry when it is one of plain values
  [8, "config: every setting, each in its turn", () => { const k = SETTINGS[settingTurn++ % SETTINGS.length]; const v = config[k]; settingsChanged.add(k);
    newConfig({ [k]: typeof v === "boolean" ? !v : typeof v === "number" ? v + 1 : typeof v === "string" ? `${v}x`
      : Array.isArray(v) ? (v.length && v.every((x) => typeof x === "string") && !OWN_STEP.includes(k) && chance(2) ? v.slice(1) : structuredClone(v))
      : v && typeof v === "object" ? structuredClone(v) : v === null ? null : "set" }); }],
  [1, "config: map filter / only on", () => { newConfig(chance(2) ? { onlyOn: !config.onlyOn } : { hiddenCategories: chance(2) ? [] : ["lights"] }); }],
  [1, "config: a group", () => { newConfig({ deviceGroups: chance(3) ? [] : [...config.deviceGroups, { id: `g${rnd(999)}`, name: "G", primaryEntityId: pick(ids), memberEntityIds: [pick(ids), pick(ids)] }] }); }],
  [1, "config: dismissed", () => { newConfig({ dismissedEntityIds: chance(2) ? [] : [pick(GHOSTS), pick(ids)] }); }],
  [2, "rooms", () => { const id = pick(ids); resolvedRooms = chance(4) ? { ...resolvedRooms } : { ...resolvedRooms, [id]: `Room ${rnd(7)}` }; }],
  [1, "registry: hidden", () => { hidden = new Set(chance(3) ? [] : [pick(ids), pick(ids)]); }],
  [1, "registry: suppressed", () => { suppressed = new Set(chance(3) ? [] : [pick(ids), pick(ids)]); }],
  [1, "registry: device ids", () => { const id = pick(ids); entityDeviceIds = { ...entityDeviceIds, [id]: `dev${rnd(25)}` }; }],
  [1, "registry: units", () => { deviceUnits = chance(3) ? {} : { ...deviceUnits, [`dev${rnd(25)}`]: `dev${rnd(25)}` }; }],
  [1, "critical list", () => { critical = new Set([pick(ids), pick(ids), pick(ids)]); }],
  [1, "the map's devices", () => { sceneEntityIds = sameSet(sceneEntityIds, new Set(ids.filter(() => chance(4)))); }],
  [1, "the map's devices reported again, the same", () => { sceneEntityIds = sameSet(sceneEntityIds, new Set(sceneEntityIds)); }],
  [1, "the map's devices in another order", () => { sceneEntityIds = sameSet(sceneEntityIds, new Set([...sceneEntityIds].reverse())); }],
  [1, "the villa's time zone", () => { setVillaTimeZone(pick(ZONES)); }],
  [1, "villa read", () => { villaRead = !villaRead; }],
  [2, "since read", () => { const id = pick(ids); sinceAt = { ...sinceAt, [id]: pick(["loading", null, { at: NOW - rnd(9e6), before: chance(3) }]) }; sinceOf = (x) => sinceAt[x] ?? null; }],
  [2, "message", () => { messages = [...messages, chance(4) ? villaAlert() : message()]; }],
  [2, "message rewritten", () => { if (!messages.length) return; const m = pick(messages); messages = messages.map((x) => (x === m ? { ...m, text: `rewritten ${rnd(99)}`, ...(m.card ? { card: { ...m.card, stage: pick(STAGES), until: chance(2) ? at(rnd(900)) : "" } } : { status: pick(["Closed", "", "Alert sent"]) }) } : x)); }],
  [1, "message erased", () => { if (messages.length < 10) return; const m = pick(messages); messages = messages.filter((x) => x !== m); }],
  [1, "messages read again (new objects)", () => { messages = structuredClone(messages); }],
  [3, "nothing (a draw)", () => {}],
];
const bag = STEPS_OF.flatMap(([w, name, f]) => Array(w).fill([name, f]));
check("first");
const counts = {};
for (let s = 0; s < STEPS; s++) {
  const [name, f] = pick(bag);
  f();
  counts[name] = (counts[name] ?? 0) + 1;
  check(name);
}
return { parts, mismatches, inbox, fast, slow, said, taken: Object.keys(counts), kinds: STEPS_OF.map(([, name]) => name), settings: SETTINGS, settingsChanged };
}

// ── AN ALARM IS ON THE PAGE'S LIST AT THE REPORT THAT RAISES IT, AND OFF IT AT THE REPORT THAT ENDS IT ──────────────
// (the villa model's problems, the red devices listed once per reading as config/VillaModel lists them: smoke, a leak,
// a jammed lock, a critical door unlocked, a sensor's fault word, a critical device lost). Each reading is one report.
{
  const e = (id, state, attributes = {}) => ({ entity_id: id, state, attributes: { friendly_name: id, ...attributes }, last_changed: "2026-12-24T10:00:00Z", last_updated: "2026-12-24T10:00:00Z", context: { id: "" } });
  const CASES = [
    ["smoke", "binary_sensor.room1_smoke", "binary_sensor", { device_class: "smoke" }, "off", "on", "alarm"],
    ["a leak", "binary_sensor.room2_leak", "binary_sensor", { device_class: "moisture" }, "off", "on", "alarm"],
    ["a jammed lock", "lock.room3_door", "lock", {}, "locked", "jammed", "alarm"],
    ["a critical door unlocked", "lock.room4_gate", "lock", {}, "locked", "unlocked", "alarm"],
    ["a sensor's fault word", "binary_sensor.room5_pump_problem", "binary_sensor", { device_class: "problem" }, "off", "on", "alarm"],
    ["a critical device lost", "switch.room6_pump", "switch", {}, "on", "unavailable", "unavailable"],
  ];
  const entityMap = Object.fromEntries(CASES.map(([, id, type]) => [id, { entityId: id, type, label: id }]));
  const scene = new Set(CASES.map(([, id]) => id)), none = new Set();
  const critical = new Set(["lock.room4_gate", "switch.room6_pump"]);
  let entities = Object.fromEntries(CASES.map(([, id, , attrs, calm]) => [id, e(id, calm, attrs)]));
  // one reading of the villa: its problems as the page makes them, and with nothing handed
  const reading = () => {
    const map = onTheMap({ sceneEntityIds: scene, entityMap, inHa: (id) => id in entities, hidden: none, dismissed: none });
    const devices = villaDevices({ entityMap, deviceGroups: [], dismissed: none, hidden: none, suppressed: none, batteries: none, map, entities, villaRead: true,
      entityDeviceIds: {}, critical, deviceUnits: {} });
    const given = { devices, entities, entityMap, resolvedRooms: {}, fmData: EMPTY_FM_DATA, cadence: null };
    const alarms = alarmsOnce(devices, entities, entityMap);
    const since = sinceEntities({ fmData: EMPTY_FM_DATA, devices, entities, entityMap, alarms });
    return { page: attentionOf({ ...given, alarms }).attentionItems, anew: attentionOf(given).attentionItems, since,
      sinceAnew: sinceEntities({ fmData: EMPTY_FM_DATA, devices, entities, entityMap }) };
  };
  const has = (items, id, kind) => items.some((i) => i.entityId === id && i.kind === kind);
  ck("alarms: a calm villa lists no problem", reading().page.length === 0 && reading().anew.length === 0, reading().page.map((i) => i.id));
  for (const [name, id, , attrs, calm, wrong, kind] of CASES) {
    entities = { ...entities, [id]: e(id, wrong, attrs) };
    const up = reading();
    ck(`alarms: ${name} is on the page's list at the report that raises it (and its "since when" is asked)`,
      has(up.anew, id, kind) && has(up.page, id, kind) && isDeepStrictEqual(up.page, up.anew) && up.since.includes(id) && isDeepStrictEqual(up.since, up.sinceAnew),
      { anew: up.anew.map((i) => `${i.kind} ${i.entityId}`), page: up.page.map((i) => `${i.kind} ${i.entityId}`), since: up.since });
    entities = { ...entities, [id]: e(id, calm, attrs) };
    const down = reading();
    ck(`alarms:   ...and off it at the report that ends it`, !has(down.page, id, kind) && down.page.length === 0 && isDeepStrictEqual(down.page, down.anew) && !down.since.includes(id),
      down.page.map((i) => `${i.kind} ${i.entityId}`));
  }
}

const ZONES = ["Asia/Makassar", "Europe/Paris", "America/New_York", "UTC"];
const RUNS = [[1, 550], [103, 550], [122, 550], [7, 550]];
const cpu0 = process.cpuUsage();
let steps = 0, readings = 0, kinds = [];
const taken = new Set();
const settingsSeen = new Set(); let settings = [];
for (const [SEED, STEPS] of RUNS) {
  setVillaTimeZone("Asia/Makassar");
  let r;
  try { r = run(SEED, STEPS); } finally { Date.now = realNow; }
  steps += STEPS; readings += r.fast + r.slow;
  for (const line of r.said) console.log(line);
  ck(`seed ${SEED}, ${STEPS} steps: the kept cards are the cards made anew at every reading (the same answer object kept at ${r.fast} of them)`,
    r.mismatches === 0 && r.fast > STEPS / 10, { differ: r.mismatches });
  ck("  ...and the Inbox placed on them is the one placed on the cards made anew", r.inbox === 0, { differ: r.inbox });
  ck(`  ...and the page's problems and its "since when" list, the red devices listed once for both, are the ones made with nothing handed (${r.parts.made} makings)`,
    r.parts.differ.length === 0 && r.parts.made > STEPS, r.parts.differ.slice(0, 3));
  r.taken.forEach((k) => taken.add(k)); kinds = r.kinds;
  r.settingsChanged.forEach((k) => settingsSeen.add(k)); settings = r.settings;
}
ck(`every setting was changed (${settings.length}): the cards stand on cardSettings' alone`, settings.length > 20 && settings.every((k) => settingsSeen.has(k)), settings.filter((k) => !settingsSeen.has(k)));
ck(`every kind of step was taken (${kinds.length})`, kinds.every((k) => taken.has(k)), kinds.filter((k) => !taken.has(k)));
const cpu = process.cpuUsage(cpu0), s = (cpu.user + cpu.system) / 1e6;
// a limit we chose, loose, on the processor time this test itself used: by the clock on the wall it failed at 86 s with
// five other tests running beside it, and passed alone (2026-12-31)
ck(`${steps} steps, ${readings} readings compared, in under 60 s of processor time (measured ${s.toFixed(1)} s)`, s < 60, s);
done("✅ cards kept, differential: the kept answer is the one made anew, at every reading of every sequence");
