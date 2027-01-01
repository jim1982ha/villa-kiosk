// The Home Assistant socket's lifecycle (src/ha/HAWebSocket.ts, 608 lines,
// untested until round 10, 2.496.160): the handshake, a subscription, and
// what a reconnect restores — driven against a fake socket playing Home
// Assistant, with the browser globals it touches stubbed.
import { ck, done } from "../consistency/check.mjs";

// ── the browser, as little of it as the socket touches ──────────────────────
const noop = () => {};
globalThis.window = { addEventListener: noop, removeEventListener: noop, location: { protocol: "http:", host: "localhost", origin: "http://localhost", pathname: "/" },
  innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1, matchMedia: () => ({ matches: false }) };
globalThis.document = { hidden: false, addEventListener: noop, removeEventListener: noop, querySelector: () => null };
globalThis.screen = { width: 1024, height: 768 };
Object.defineProperty(globalThis, "navigator", { value: { sendBeacon: () => true, onLine: true }, configurable: true });
globalThis.fetch = async () => ({ status: 200 });

/** A socket that plays Home Assistant: asks for auth, accepts it, answers
 *  requests and records every frame the client sends. */
const sockets = [];
class FakeSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url) {
    this.url = url; this.readyState = FakeSocket.CONNECTING; this.sent = [];
    sockets.push(this);
    // globalThis.stall: a socket opened while the phone held the page in the background, never answered
    if (!globalThis.stall) setTimeout(() => { this.readyState = FakeSocket.OPEN; this.onopen?.({}); this.emit({ type: "auth_required" }); }, 0);
  }
  emit(msg) { this.onmessage?.({ data: JSON.stringify(msg), target: this }); }
  send(raw) {
    const m = JSON.parse(raw); this.sent.push(m);
    if (m.type === "auth") setTimeout(() => this.emit({ type: "auth_ok" }), 0);
    // A command to the "refused" domain is turned down, as Home Assistant
    // (or the add-on's allow-list) turns down one it will not run.
    else if (m.type === "call_service" && m.domain === "refused") setTimeout(() => this.emit({ id: m.id, type: "result", success: false, error: { code: "unauthorized", message: "refused" } }), 0);
    else if (m.type === "subscribe_events" && globalThis.refuseSubscribe) setTimeout(() => this.emit({ id: m.id, type: "result", success: false, error: { code: "not_ready", message: "starting" } }), 0);
    else if (m.id !== undefined && m.type !== "pong") setTimeout(() => this.emit({ id: m.id, type: "result", success: true, result: m.type === "get_states" ? [] : null }), 0);
  }
  close(code = 1000) { this.serverClose(code); }
  serverClose(code) { if (this.readyState === FakeSocket.CLOSED) return; this.readyState = FakeSocket.CLOSED; this.onclose?.({ code, reason: "", wasClean: code === 1000 }); }
}
globalThis.WebSocket = FakeSocket;

const { HAWebSocket } = await import("@/ha/HAWebSocket");
const { onSessionLost } = await import("@/auth/sessionLost");

const until = async (pred, ms = 5000) => { const t0 = Date.now(); while (!pred() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 20)); return pred(); };

const ws = new HAWebSocket();
const states = [];
ws.onStateChange = (s) => states.push(s);
await ws.connect();
ck("the handshake: connecting → authenticating → connected, answering auth on the socket that asked",
   states.join(",").endsWith("connecting,authenticating,connected") && sockets[0].sent[0].type === "auth", states);
// ── a command reports what it came to (2.496.226) ─────────────────────────
// callService used to resolve `void` either way, so a button could only undo
// itself by timeout; it now RESOLVES an outcome and still never rejects.
{
  const reported = [];
  ws.onServiceError = (e) => reported.push(e.message);
  const good = await ws.callService("light", "turn_on", {}, { entity_id: "light.x" });
  ck("a command Home Assistant ran resolves { ok: true }", good.ok === true, good);
  let rejected = false;
  const bad = await ws.callService("refused", "do", {}).catch(() => { rejected = true; });
  ck("a refused one RESOLVES { ok: false } with the reason — it never rejects",
     !rejected && bad?.ok === false && bad.error.message === "refused", bad);
  ck("  ...and the notice still hears it, once", reported.length === 1 && reported[0] === "refused", reported);
  ws.onServiceError = () => {};
}
const { onFailure, NOT_SENT, CommandRefused, failedCommandLine, allSent } = await import("@/ha/serviceOutcome");
{
  // what a person reads when a press did nothing (UI scan, 2026-11-10): the device by its name, never the socket's words
  const heard = [];
  ws.onServiceError = (e, target) => heard.push(failedCommandLine(e, [target?.entity_id ?? []].flat().map((id) => (id === "light.x" ? "Kitchen light" : id))));
  await ws.callService("refused", "do", {}, { entity_id: "light.x" });
  ck("a command the add-on refused to this profile is said in the add-on's own sentence",
     heard[0] === "refused", heard);
  ws.onServiceError = () => {};
  const lost = new Error("No answer from the server");
  ck("a command that failed names its device in plain words",
     failedCommandLine(lost, ["Kitchen light"]) === "Kitchen light did not respond. Retry the command.");
  ck("  ...several devices are the first and a count, none is the villa's system",
     failedCommandLine(lost, ["Kitchen light", "Hall fan", "Gate"]) === "Kitchen light and 2 others did not respond. Retry the command."
     && failedCommandLine(lost, ["Kitchen light", "Hall fan"]) === "Kitchen light and 1 other did not respond. Retry the command."
     && failedCommandLine(lost, []) === "The villa's system did not respond. Retry the command.");
  ck("  ...and a refusal is never \"did not respond\"",
     failedCommandLine(new CommandRefused("This profile may not send this command."), ["Gate"]) === "This profile may not send this command.");
  const one = await allSent([Promise.resolve({ ok: true }), Promise.resolve({ ok: false, error: lost })]);
  const all = await allSent([Promise.resolve({ ok: true }), Promise.resolve({ ok: true })]);
  ck("a group switched in several commands failed when any of them did", one.ok === false && all.ok === true);
}
{
  const calls = [];
  const probe = (label, sent) => onFailure(sent, () => calls.push(label));
  probe("nothing returned", undefined);
  probe("ok", Promise.resolve({ ok: true }));
  probe("failed", Promise.resolve({ ok: false, error: new Error("x") }));
  probe("not sent", Promise.resolve(NOT_SENT));
  probe("rejected", Promise.reject(new Error("y")));
  await new Promise((r) => setTimeout(r, 0));
  ck("a control undoes itself for a failed, unsent or rejected command — not for ok, not for nothing returned",
     calls.sort().join() === "failed,not sent,rejected", calls);
}
const { HAServices } = await import("@/ha/HAServiceCalls");
{
  // Every wrapper hands the outcome back — power included, which used to
  // swallow it with `void`.
  const fakeWs = { callService: async () => ({ ok: true }) };
  const r = HAServices.power(fakeWs, { entity_id: "light.x", state: "on", attributes: {} }, "light.x");
  ck("HAServices.power returns the command's outcome", (await r)?.ok === true);
  const unknown = await HAServices.power(fakeWs, { entity_id: "light.x", state: "unavailable", attributes: {} }, "light.x");
  ck("  ...and NOT_SENT when the switch's position is unknown", unknown === NOT_SENT);
}

{
  // ⚠️ PIN THE CALLERS: the hooks revert on failure only if the controls pass
  // the outcome on. A test of the hooks stays green while a control drops it.
  const { readFileSync } = await import("node:fs");
  const src = (f) => readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8");
  // every device button sends through useDeviceCommand, which hands the outcome on
  ck("the power button and the lock pass the command's outcome to their pending look",
     /markPending\(send\(\)\)/.test(src("hooks/useDeviceCommand.tsx"))
     && /send: onClick/.test(src("components/panels/PowerToggle.tsx"))
     && (src("components/panels/LockPanel.tsx").match(/send: \(\) => HAServices\./g) ?? []).length === 2
     && !/markPending/.test(src("components/panels/LockPanel.tsx") + src("components/panels/PowerToggle.tsx")));
  ck("the list row's switch hands its send's outcome back",
     /useCallback\(\(\) => onToggle\(\)/.test(src("components/panels/EntityRowToggle.tsx")));
}

let heard = 0;
const asked = (socket) => socket.sent.filter((m) => m.type === "subscribe_events" && m.event_type === "state_changed");
await ws.subscribeEvents("state_changed", () => { heard++; });
ck("a subscription goes out on the live socket", asked(sockets[0]).length === 1);

sockets[0].serverClose(1006);                               // the link drops
ck("a dropped link reads as disconnected", states.at(-1) === "disconnected");
const back = await until(() => states.at(-1) === "connected" && sockets.length === 2);
ck("it reconnects by itself (on its backoff) with a NEW socket", back, { states, sockets: sockets.length });
sockets[1].emit({ id: asked(sockets[1])[0]?.id, type: "event", event: {} });
ck("  ...and re-issues the subscription on the new socket, whose events reach the page", asked(sockets[1]).length === 1 && heard === 1, heard);

// owner, 2026-11-13: after the villa's system restarted, every device stayed as it was until the page was reloaded
{
  globalThis.refuseSubscribe = true;
  const before = sockets.length;
  sockets.at(-1).serverClose(1006);
  const tries = () => asked(sockets[before]).length;
  const reopened = await until(() => sockets.length > before + 1);       // refused twice: closed, a new one opened
  globalThis.refuseSubscribe = false;
  const healed = await until(() => states.at(-1) === "connected" && asked(sockets.at(-1)).length > 0);
  ck("a re-subscription the villa's system refuses is sent again once, then the socket is closed and opened afresh",
     reopened && tries() === 2 && sockets[before].readyState === FakeSocket.CLOSED && healed, { tries: tries(), sockets: sockets.length });
  const n = sockets.length, realNow = Date.now;
  Date.now = () => realNow() + 6 * 60_000;           // six minutes with no event
  ws["sendPing"]();
  Date.now = realNow;
  const fresh = await until(() => sockets.length === n + 1 && states.at(-1) === "connected");
  ck("  ...a subscribed socket that carries no event for five minutes is taken for dead and opened afresh",
     sockets[n - 1].readyState === FakeSocket.CLOSED && fresh, { sockets: sockets.length });
}

let lost = null;
const off = onSessionLost((src) => { lost = src; });
sockets.at(-1).serverClose(4401);                               // the proxy ends the session
ck("the proxy's 4401 'session ended' is reported to the profile's owner", lost === "socket 4401", lost);
off();
ws.disconnect();

// ⚠️ BACK ON THE PAGE, BACK ON THE VILLA AT ONCE (owner, 2026-12-05): an attempt hung since the page was in the
// background is dropped for a fresh one when the page comes back, and the hung one's late close changes nothing
{
  const w = new HAWebSocket();
  const seen = [];
  w.onStateChange = (s) => seen.push(s);
  globalThis.stall = true;
  w.connect().catch(() => {});
  const before = sockets.length;
  await new Promise((r) => setTimeout(r, 2100));
  globalThis.stall = false;
  const t0 = Date.now();
  w["checkHealth"]();                                   // what the page's coming back calls (deviceWake.onWake)
  const up = await until(() => seen.at(-1) === "connected", 1000);
  ck("a hung attempt is replaced at once when the page comes back", up && Date.now() - t0 < 500 && sockets.length === before + 1,
     { seen, ms: Date.now() - t0 });
  sockets[before - 1].serverClose(1006);                // the hung socket finally closes
  ck("  ...and the hung socket's late close leaves the fresh one connected", seen.at(-1) === "connected", seen);
  w.disconnect();
}
done("✅ the socket's lifecycle, checked");
