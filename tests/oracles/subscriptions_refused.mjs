// The villa's system signs the page in but refuses to send its changes (still starting): the page asks again further
// and further apart, never in a loop, and follows every change once taken (2026-12-31). VK_SOCKET: another copy of the
// client to check.
import { mock } from "node:test";
import { ck, done } from "../consistency/check.mjs";

const noop = () => {};
globalThis.window = { addEventListener: noop, removeEventListener: noop, location: { protocol: "http:", host: "localhost", origin: "http://localhost", pathname: "/" },
  innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1, matchMedia: () => ({ matches: false }) };
globalThis.document = { hidden: false, addEventListener: noop, removeEventListener: noop, querySelector: () => null };
globalThis.screen = { width: 1024, height: 768 };
Object.defineProperty(globalThis, "navigator", { value: { sendBeacon: () => true, onLine: true }, configurable: true });
globalThis.fetch = async () => ({ status: 200 });

const TAKEN = { state_changed: false, area_registry_updated: true };   // one always taken: it alone must not end the wait
const sockets = [];
class FakeSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor() {
    this.readyState = 0; this.ids = []; this.subs = new Map(); this.at = Date.now(); sockets.push(this);
    if (sockets.length > 100) { ck("refused, the page asks again with pauses, never in a loop", false, `${sockets.length} connections`); done(); process.exit(1); }
    setTimeout(() => { this.readyState = 1; this.emit({ type: "auth_required" }); }, 0);
  }
  emit(msg) { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(msg), target: this }); }
  send(raw) {
    const m = JSON.parse(raw);
    if (m.type === "auth") { setTimeout(() => this.emit({ type: "auth_ok" }), 0); return; }
    // as the villa's system does: an id not above the last one is refused, whatever it asks
    const rises = m.id > (this.ids.at(-1) ?? 0);
    this.ids.push(m.id);
    const success = rises && (m.type !== "subscribe_events" || TAKEN[m.event_type]);
    if (success && m.type === "subscribe_events") this.subs.set(m.event_type, m.id);
    setTimeout(() => this.emit({ id: m.id, type: "result", success, ...(success ? { result: null } : { error: { code: "not_ready", message: "starting" } }) }), 0);
  }
  close(code = 1000) { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code, reason: "", wasClean: code === 1000 }); }
}
globalThis.WebSocket = FakeSocket;

const { HAWebSocket } = await import(process.env.VK_SOCKET ?? "@/ha/HAWebSocket");
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
/** Time passes, 50 ms at a time, each promise settled between. */
const pass = async (ms) => { for (let t = 0; t < ms; t += 50) { mock.timers.tick(50); await Promise.resolve(); } };

const ws = new HAWebSocket();
let changes = 0;
void ws.subscribeEvents("area_registry_updated", noop);
void ws.subscribeEvents("state_changed", () => { changes++; });
void ws.connect();
await pass(130_000);

const waits = sockets.slice(1).map((s, i) => Math.floor((s.at - sockets[i].at) / 1000));
ck("refused, the page asks again further and further apart, up to every 30s", waits.join() === "0,1,2,4,8,16,30,30,30", waits.slice(0, 20));
ck("  ...each time under a new, higher id",
   sockets.every((s) => s.ids.length >= 3 && s.ids.every((id, i) => !i || id > s.ids[i - 1])), sockets.slice(0, 3).map((s) => s.ids));

TAKEN.state_changed = true;
await pass(31_000);
const live = sockets.at(-1);
live.emit({ id: live.subs.get("state_changed"), type: "event", event: {} });
ck("once taken, its changes reach the page", live.readyState === 1 && changes === 1, changes);
const before = sockets.length;
live.close(1006);
await pass(100);
ck("  ...and the next disconnect reconnects at once", sockets.length === before + 1, sockets.length - before);
const again = sockets.at(-1);
await pass(100);
again.emit({ id: again.subs.get("state_changed"), type: "event", event: {} });
ck("  ...its changes following", changes === 2, changes);
ws.disconnect();
mock.timers.reset();
done("✅ refused subscriptions are asked again with patience");
