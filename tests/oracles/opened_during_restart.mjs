// A page opened while the villa's system restarts (its first try to connect fails) still follows every change once it
// is back (owner, 2026-12-31: the weather station read "Unavailable" for over an hour, until the page was reloaded).
import { ck, done } from "../consistency/check.mjs";

const noop = () => {};
globalThis.window = { addEventListener: noop, removeEventListener: noop, location: { protocol: "http:", host: "localhost", origin: "http://localhost", pathname: "/" },
  innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1, matchMedia: () => ({ matches: false }) };
globalThis.document = { hidden: false, addEventListener: noop, removeEventListener: noop, querySelector: () => null };
globalThis.screen = { width: 1024, height: 768 };
Object.defineProperty(globalThis, "navigator", { value: { sendBeacon: () => true, onLine: true }, configurable: true });
globalThis.fetch = async () => ({ status: 200 });

let up = false;
const sockets = [];
const station = (state, at) => ({ entity_id: "sensor.station", state, last_updated: at, attributes: {} });
class FakeSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor() {
    this.readyState = 0; this.subs = new Map(); this.ids = []; sockets.push(this);
    setTimeout(() => {
      if (!up) { this.close(1006); return; }
      this.readyState = 1; this.emit({ type: "auth_required" });
    }, 0);
  }
  emit(msg) { this.onmessage?.({ data: JSON.stringify(msg), target: this }); }
  send(raw) {
    const m = JSON.parse(raw);
    if (m.type === "auth") { setTimeout(() => this.emit({ type: "auth_ok" }), 0); return; }
    this.ids.push(m.id);
    if (m.type === "subscribe_events") this.subs.set(m.id, m.event_type);
    const result = m.type === "get_states" ? [station("unavailable", "t1")] : m.type === "get_config" ? {} : [];
    setTimeout(() => this.emit({ id: m.id, type: "result", success: true, result }), 0);
  }
  close(code = 1000) { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code, reason: "", wasClean: code === 1000 }); }
}
globalThis.WebSocket = FakeSocket;

const { EntityStore } = await import("@/ha/entityStore");
const { HAWebSocket } = await import("@/ha/HAWebSocket");
const until = async (pred, ms = 8000) => { const t0 = Date.now(); while (!pred() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10)); return pred(); };

const store = new EntityStore(new HAWebSocket(), { pushWindowMs: 20, registryDebounceMs: 20 });
store.attach();
await store.connect().catch(noop);
up = true;
const reading = () => store.getState().entities["sensor.station"]?.state;
ck("the page connects by itself once the villa's system is back, and reads the station as not back yet",
   await until(() => reading() === "unavailable"), reading());
const s = sockets.at(-1);
for (const [id, t] of s.subs) if (t === "state_changed")
  s.emit({ id, type: "event", event: { event_type: t, data: { entity_id: "sensor.station", new_state: station("31.4", "t2") } } });
ck("  ...and shows its reading the moment it reports", await until(() => reading() === "31.4", 1500), reading());
ck("  ...each change is asked for once", [...s.subs.values()].filter((t) => t === "state_changed").length === 1, [...s.subs.values()]);
ck("  ...every request numbered above the one before, or the villa's system refuses it", s.ids.every((id, i) => !i || id > s.ids[i - 1]), s.ids);
store.dispose();
done();
