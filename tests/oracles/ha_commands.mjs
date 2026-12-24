// Everything the kiosk sends Home Assistant is in ONE table —
// rootfs/usr/share/vesta/ha-commands.json — which the proxy builds its
// non-owner allow-lists from (tests/proxy-rules.py checks that half).
//
// ⚠️ THE PROXY KEPT ITS OWN COPY, "IN SYNC" BY A COMMENT (round 10,
// 2.496.151). The app then sent energy/info (2.496.105), scene.turn_on and
// input_boolean.toggle, and every non-owner profile was refused all three
// while the app offered them — the Energy window silently lost its cost.
// This scans every literal command and service domain the app sends and
// fails on one the table does not list.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ck, done, tsFiles } from "../consistency/check.mjs";

const table = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/ha-commands.json", import.meta.url), "utf8"));
const types = new Set([...table.websocket, ...table.camera]);
// each domain a non-owner may call, with the only services its screens send (the proxy refuses any other)
const domains = new Set(Object.keys(table.serviceDomains));
// a light's scene choice: its domain is called by every profile, on such a select only (the proxy judges the entity)
// ...and the owner's own domains: a camera's moves and siren, who gets the messages, a device's automation
const ownerDomains = new Set([table.sceneSelect.domain, ...table.cameraControls.domains, ...table.villaLists.domains,
  ...table.automations.domains]);
// a camera's moves and siren are the owner's (ha-commands.json cameraControls): every profile that may press them is
// one the proxy exempts (administer), and the buttons ask that capability
{
  const roles = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/roles.json", import.meta.url), "utf8")).profiles;
  const holders = Object.entries(roles).filter(([, r]) => r.capabilities.includes(table.cameraControls.capability));
  ck("a camera's moves and siren: only a profile the proxy exempts may press them, and the buttons ask it",
     holders.length > 0 && holders.every(([, r]) => r.capabilities.includes("administer"))
     && /roleCan\(role, "controlCameras"\) \? cameraControlsOf\(/.test(readFileSync(new URL("../../src/components/panels/CameraDeviceButtons.tsx", import.meta.url), "utf8")),
     holders.map(([n]) => n));
}

// who gets the messages (ha-commands.json villaLists): written from the owner's Messages tab only, by a profile the proxy
// exempts
{
  const roles = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/roles.json", import.meta.url), "utf8")).profiles;
  const holders = Object.entries(roles).filter(([, r]) => r.capabilities.includes(table.villaLists.capability));
  ck("the villa's lists of who gets the messages: only a profile the proxy exempts may save them",
     holders.length > 0 && holders.every(([, r]) => r.capabilities.includes("administer")), holders.map(([n]) => n));
}

// a device's automation (ha-commands.json automations): switched from its window by a profile the proxy exempts only,
// and the app's own rule for its domain asks the same capability (domainRules: the window shows it to those alone)
{
  const roles = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/roles.json", import.meta.url), "utf8")).profiles;
  const holders = Object.entries(roles).filter(([, r]) => r.capabilities.includes(table.automations.capability));
  const { capabilityNeeded } = await import("@/utils/domainRules");
  ck("a device's automation: only a profile the proxy exempts may switch it, and the app asks that capability",
     holders.length > 0 && holders.every(([, r]) => r.capabilities.includes("administer"))
     && table.automations.domains.every((d) => capabilityNeeded(`${d}.x`) === table.automations.capability), holders.map(([n]) => n));
}

const SRC = new URL("../../src/", import.meta.url).pathname;
const walk = tsFiles;
const files = walk(SRC).map((f) => ({ f: f.slice(SRC.length), src: readFileSync(f, "utf8") }));

// Websocket commands: every sendMessage/readWhole/subscribeCommand literal, and every
// `type:` literal inside the socket module (auth, ping, subscribe…).
const sent = new Map();
for (const { f, src } of files) {
  for (const m of src.matchAll(/\b(?:sendMessage|readWhole|subscribeCommand)(?:<[^>()]*>)?\(\s*"([a-z_/]+)"/g)) sent.set(m[1], f);
  if (f === "ha/HAWebSocket.ts") for (const m of src.matchAll(/\btype: "([a-z_/]+)"/g)) sent.set(m[1], f);
}
console.log(`  websocket commands the app sends: ${[...sent.keys()].sort().join(", ")}`);
ck("found the socket's own commands (a scan that finds nothing proves nothing)", ["auth", "get_states", "energy/info", "camera/stream"].every((t) => sent.has(t)), [...sent.keys()]);
const unlisted = [...sent].filter(([t]) => !types.has(t)).map(([t, f]) => `${t} (${f})`);
ck("every one is in the table", unlisted.length === 0, unlisted);

// Events: every type the app subscribes to (a literal, or the registry list)
// must be in the table's `events` — the proxy refuses a non-owner any other.
const subscribed = new Map();
for (const { f, src } of files) {
  for (const m of src.matchAll(/\bsubscribeEvents\(\s*"([a-z_]+)"/g)) subscribed.set(m[1], f);
  for (const m of src.matchAll(/\bREGISTRY_EVENTS = \[([^\]]*)\]/g)) for (const e of m[1].matchAll(/"([a-z_]+)"/g)) subscribed.set(e[1], f);
}
console.log(`  events the app subscribes to: ${[...subscribed.keys()].sort().join(", ")}`);
ck("found the app's event subscriptions", subscribed.has("state_changed") && subscribed.has("entity_registry_updated"), [...subscribed.keys()]);
const unlistedEvents = [...subscribed].filter(([e]) => !table.events.includes(e)).map(([e, f]) => `${e} (${f})`);
ck("every event the app subscribes to is in the table", unlistedEvents.length === 0, unlistedEvents);

// Service calls: every literal domain; and the domains passed as a variable
// come from quickAction's toggle set, which must be in the table too.
const calls = new Map();
for (const { f, src } of files) {
  for (const m of src.matchAll(/\bcallService\(\s*"([a-z_]+)"\s*,\s*"([a-z_]+)"/g)) calls.set(`${m[1]}.${m[2]}`, f);
}
console.log(`  services the app calls by name: ${[...calls.keys()].sort().join(", ")}`);
ck("found the service calls (the power flips are devicePower's — held to this table by device_power.mjs)", calls.has("light.turn_on") && calls.has("scene.turn_on"), [...calls.keys()]);
const badCalls = [...calls].filter(([c]) => {
  const [d, s] = c.split(".");
  return d === "homeassistant" ? !table.homeassistantServices.includes(s)
    : domains.has(d) ? !table.serviceDomains[d].includes(s) : !ownerDomains.has(d);
}).map(([c, f]) => `${c} (${f})`);
ck("every service the app calls by name is in the table, under its domain (homeassistant.* by service)", badCalls.length === 0, badCalls);
// the services the app computes: the TV remote's keys (config/tvRemote), pause or play (HAServiceCalls)
{
  const { remoteKeys } = await import("@/config/tvRemote");
  const player = { entity_id: "media_player.tv", state: "playing",
    attributes: { supported_features: 4 | 8 | 1024 | 2048, volume_level: 0.4, is_volume_muted: false, source: "A", source_list: ["A", "B"] } };
  const mute = { entity_id: "switch.tv_mute", state: "off", attributes: {} };
  const own = remoteKeys("media_player.tv", { "media_player.tv": player }, ["media_player.tv"]);
  const linked = remoteKeys("media_player.tv", { "media_player.tv": { ...player, attributes: { supported_features: 0 } }, "switch.tv_mute": mute },
    ["media_player.tv", "switch.tv_mute"]);
  const keys = [own.volume?.up, own.volume?.down, own.mute?.set(true), own.apps?.open("B"), linked.mute?.set(true), linked.mute?.set(false)];
  // every wrapper of HAServiceCalls, called on a socket that only keeps what it is asked to send
  const { HAServices } = await import("@/ha/HAServiceCalls");
  const wrapped = [];
  const socket = { callService: (domain, service) => { wrapped.push({ domain, service }); return Promise.resolve(); } };
  for (const [name, send] of Object.entries(HAServices)) {
    if (name === "power") continue;                  // devicePower's flips: device_power.mjs
    for (const flag of [true, false]) send(socket, "lock.a", flag);
  }
  const ownersOnly = (c) => ownerDomains.has(c.domain) && (c.domain !== table.sceneSelect.domain || table.sceneSelect.services.includes(c.service));
  const outside = [...keys, ...wrapped].filter((c) => !c || (!ownersOnly(c) && !table.serviceDomains[c.domain]?.includes(c.service)))
    .map((c) => (c ? `${c.domain}.${c.service}` : "a key was not built"));
  ck("every service the app's wrappers and a TV's remote build (volume, mute, app, pause and play) is in the table, under its domain",
     keys.length === 6 && wrapped.some((c) => c.service === "media_pause") && wrapped.some((c) => c.service === "media_play")
     && wrapped.length > 20 && outside.length === 0, outside);
}
ck("the scene choice's domain is never a whole domain another profile may call or read (the proxy judges each select)",
   [...ownerDomains].every((d) => !domains.has(d) && !table.readDomains.includes(d)) && ownerDomains.has("select"), [...ownerDomains]);
const { SWITCHED_DOMAINS } = await import("@/utils/domainRules");
const badToggle = SWITCHED_DOMAINS.filter((d) => !domains.has(d));
ck("every domain a tap or a row switch sends to by variable (domainRules) is in the table", badToggle.length === 0, badToggle);

// ── and reads only the domains the proxy will relay to a non-owner ────────
// The proxy narrows get_states / events / history / logbook / the registry to
// `readDomains` for guest and ops (2.496.208). Every domain the app draws
// (ENTITY_DOMAINS) or reads by a fixed id / prefix scan must be in it, or a
// non-owner surface goes blank with nothing in the console to say why.
const { ENTITY_DOMAINS } = await import("@/types/ha.types");
const readable = new Set(table.readDomains);
const undrawn = ENTITY_DOMAINS.filter((d) => !readable.has(d));
ck("every drawn domain is readable by a non-owner", undrawn.length === 0, undrawn);
const scanned = new Map();
for (const { f, src } of files) {
  // isDomain(id, "x") is the prefix scan written once (entityDomain.ts) — read like startsWith("x.")
  for (const m of src.matchAll(/entities\["([a-z_]+)\.[a-z_]+"\]|entity_id === "([a-z_]+)\.[a-z_]+"|startsWith\("([a-z_]+)\."\)|\bisDomain\([^,()]+(?:\([^()]*\))?, "([a-z_]+)"\)/g)) scanned.set(m[1] ?? m[2] ?? m[3] ?? m[4], f);
}
// `update.*` is an owner-only scan (Cockpit's updates count sits behind seeUpdates), and so is `person.*`: a
// person's whereabouts never leave the add-on for a guest or ops session (readDomains' own note), and the presence
// window shows its People to the owner only (components/hud/PresenceTile — PresenceWindow).
// …and the scene choice's domain (sceneSelect: only a light's scene choice of it is read by another profile).
// …and who gets the messages: its lists and the notify entities they name (villaLists), on the owner's Messages tab.
const OWNER_ONLY = new Set(["update", "person", ...ownerDomains, ...table.villaLists.reads]);
const unread = [...scanned].filter(([d]) => !OWNER_ONLY.has(d) && !readable.has(d)).map(([d, f]) => `${d} (${f})`);
ck("  ...the people of the presence window are the owner's only",
   /const sees = profileView\(role\);[\s\S]*showPeople=\{sees\.people\}/.test(readFileSync(new URL("../../src/components/hud/PresenceTile.tsx", import.meta.url), "utf8")));
ck(`every domain read by a fixed id or prefix scan is readable (${[...scanned.keys()].sort().join(", ")})`, scanned.has("sun") && scanned.has("scene") && unread.length === 0, unread);

// A SIREN PLACED ON THE MAP (owner, 2026-12-04: one named in the model did not show at all): drawn as a switch for a
// profile that may sound one, and for every other profile neither drawn, listed, opened nor switched, as the add-on
// sends them none of its state.
{
  const P = await import("@/auth/permissions");
  const A = await import("@/auth/deviceAccess");
  const M = await import("@/config/EntityMap");
  const { DEFAULT_CONFIG } = await import("@/config/AppConfig");
  const roles = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/roles.json", import.meta.url), "utf8")).profiles;
  const id = "siren.example_gate";
  const drawn = (role) => M.resolveMeshToMapping(id, {}, {}, P.filterConfigForRole(DEFAULT_CONFIG, role).deniedTypes ?? []);
  const wrong = Object.entries(roles).filter(([role, r]) => {
    const may = r.capabilities.includes(table.cameraControls.capability);
    const access = A.deviceAccess({ role, entityMap: {}, entities: {} });
    return (drawn(role)?.type === "switch") !== may || !!access.panel(id, { control: true }) !== may || access.controls(id) !== may;
  }).map(([role]) => role);
  ck("a siren on the map is a switch for the profiles that may sound one, and nothing at all for the others", wrong.length === 0, wrong);
}

done("✅ the app sends Home Assistant only what the proxy was told about, and reads only what it relays");
