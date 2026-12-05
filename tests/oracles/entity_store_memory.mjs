// A page left open keeps only the villa's devices as they are now, not every past copy of them
// (src/ha/entityStore.ts), against the same fake Home Assistant as entity_store.mjs.
//
// ⚠️ 2026-12-05: each live update (several a second) kept the whole device list it replaced, which kept the one
// before it, and so on: a computer's page grew by 0.15 to 0.9 GB an hour until the tab was closed.
//
// Until 2.496.226 this logic lived inside the React provider, and its rules
// were pinned by regexes on SOURCE ORDER (push_batch, registry_refresh,
// registry_resolve). Now the store is a plain module, and these checks read
// what it sends and what it holds.
import { ck, done } from "../consistency/check.mjs";

const noop = () => {};
globalThis.window = { addEventListener: noop, removeEventListener: noop, location: { protocol: "http:", host: "localhost", origin: "http://localhost", pathname: "/" },
  innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1, matchMedia: () => ({ matches: false }) };
globalThis.document = { hidden: false, addEventListener: noop, removeEventListener: noop, querySelector: () => null };
globalThis.screen = { width: 1024, height: 768 };
Object.defineProperty(globalThis, "navigator", { value: { sendBeacon: () => true, onLine: true }, configurable: true });
globalThis.fetch = async () => ({ status: 200 });

// What the fake Home Assistant holds; tests change it between steps.
const ha = {
  states: [
    { entity_id: "light.a", state: "off", last_updated: "t1", attributes: {} },
    { entity_id: "light.b", state: "on", last_updated: "t1", attributes: {} },
  ],
  entityRows: [{ entity_id: "light.a", area_id: "kitchen" }, { entity_id: "light.b", area_id: "patio" }],
  areas: [{ area_id: "kitchen", name: "Kitchen" }, { area_id: "patio", name: "Patio" }],
  areasFail: false,
  config: { location_name: "Test", latitude: 0, longitude: 0, currency: "EUR" },
};
const sockets = [];
class FakeSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url) {
    this.url = url; this.readyState = 0; this.sent = []; this.subs = new Map();
    sockets.push(this);
    setTimeout(() => { this.readyState = 1; this.onopen?.({}); this.emit({ type: "auth_required" }); }, 0);
  }
  emit(msg) { this.onmessage?.({ data: JSON.stringify(msg), target: this }); }
  event(eventType, data) {
    for (const [id, t] of this.subs) if (t === eventType) this.emit({ id, type: "event", event: { event_type: eventType, data } });
  }
  send(raw) {
    const m = JSON.parse(raw); this.sent.push(m);
    const reply = (result, success = true) => setTimeout(() => this.emit({ id: m.id, type: "result", success, result, ...(success ? {} : { error: { message: "no" } }) }), 0);
    if (m.type === "auth") return setTimeout(() => this.emit({ type: "auth_ok" }), 0);
    if (m.type === "subscribe_events") { this.subs.set(m.id, m.event_type); return reply(null); }
    if (m.type === "get_states") return reply(ha.states);
    if (m.type === "get_config") return reply(ha.config);
    if (m.type === "config/entity_registry/list") return reply(ha.entityRows);
    if (m.type === "config/area_registry/list") return ha.areasFail ? reply(null, false) : reply(ha.areas);
    if (m.type === "config/device_registry/list" || m.type === "config/floor_registry/list") return reply([]);
    if (m.id !== undefined && m.type !== "pong") reply(null);
  }
  close(code = 1000) { this.serverClose(code); }
  serverClose(code) { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code, reason: "", wasClean: code === 1000 }); }
}
globalThis.WebSocket = FakeSocket;

const { EntityStore } = await import("@/ha/entityStore");
const { HAWebSocket } = await import("@/ha/HAWebSocket");
const until = async (pred, ms = 5000) => { const t0 = Date.now(); while (!pred() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10)); return pred(); };
const types = (s) => s.sent.map((m) => (m.type === "subscribe_events" ? `sub:${m.event_type}` : m.type));

import v8 from "node:v8";
import vm from "node:vm";
v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc");

const store = new EntityStore(new HAWebSocket(), { pushWindowMs: 1, registryDebounceMs: 60 });
store.attach();
await store.connect();
await until(() => store.getState().entities["light.a"]?.state === "off");

// one live update, then wait for the page to receive it
let n = 0;
const update = async () => {
  n++;
  sockets[0].event("state_changed", { entity_id: "light.a", new_state: { entity_id: "light.a", state: `s${n}`, last_updated: `t${n}`, attributes: {} } });
  await until(() => store.getState().entities["light.a"].state === `s${n}`);
};
await update();
const early = new WeakRef(store.getState().entities);
for (let i = 0; i < 50; i++) await update();
await new Promise((r) => setTimeout(r, 20));
gc(); gc();
ck("50 live updates later, the device list as it was then is no longer held", early.deref() === undefined);
ck("  ...and the list now is the latest", store.getState().entities["light.a"].state === `s${n}`, store.getState().entities["light.a"].state);

store.dispose();
done("✅ the entity store keeps the devices as they are now, not every past copy");
