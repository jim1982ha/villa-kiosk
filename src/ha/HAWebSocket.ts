// src/ha/HAWebSocket.ts
// Robust HA WebSocket client: auth, message-id tracking, event subscriptions,
// exponential-backoff reconnect with re-subscription. (3Dash-informed patterns.)

import { onWake } from "@/utils/deviceWake";
import type {
  EnergyInfo, EnergyPrefs, HassAreaRegistryEntry, HassDeviceRegistryEntry, HassEntity, HassEntityRegistryEntry,
  HassFloorRegistryEntry, HassServiceTarget, StatisticPeriod,
} from "@/types/ha.types";
import { ingressWsUrl } from "./ingress";
import { RESTART_SETTLE_MS } from "./restartSettle";
import { captureError } from "@/utils/diagnostics";
import { report as reportTelemetry } from "@/utils/telemetry";
import { reportSessionLost } from "@/auth/sessionLost";
import { CommandRefused, type ServiceOutcome } from "./serviceOutcome";

type Resolver = (result: unknown) => void;
type Rejecter = (err: Error) => void;
type EventCallback = (event: unknown) => void;
export type ConnectionState = "disconnected" | "connecting" | "authenticating" | "connected";

interface PendingSubscription {
  eventType: string;
  callback: EventCallback;
  /** Taken by the villa's system on the socket in use. */
  accepted: boolean;
}

/** How long a subscribed socket may carry no event before it is taken for dead (sendPing): the agreement's settle
 *  after a restart of the villa's system, the one the VESTA Agent waits before calling a device missing. */
export const QUIET_LIMIT_MS = RESTART_SETTLE_MS;

/** How long a socket woken with the page has to answer a ping before it is taken as dead (a live one answers in well
 *  under a second, even through the villa's remote access). */
const WAKE_PONG_MS = 2000;
/** An attempt to connect still under way after this long when the page comes back is dropped for a fresh one (it
 *  started while the phone held the page in the background, with no network). */
const STALE_ATTEMPT_MS = 2000;
/** An attempt to connect that has not signed in after this long is given up (its socket too). */
const CONNECT_TIMEOUT_MS = 10000;
/** How long a command waits for its answer. */
const ANSWER_MS = 10000;
/** How long a WHOLE READ (every state, the entity and device registries) waits for its answer: megabytes over a phone's
 *  mobile data. ⚠️ IT WAITED 10s (owner, 2026-12-11: a friend's iPhone on 4G showed one tile of seven, "?" for the
 *  presence and a sixth family): the states came slower, the read was given up, its answer thrown away on arrival, and
 *  nothing asked again until the socket dropped. */
const WHOLE_READ_MS = 90_000;

export class HAWebSocket {
  private ws: WebSocket | null = null;
  private messageId = 1;
  private url = "";
  private pending = new Map<number, { resolve: Resolver; reject: Rejecter; timer?: ReturnType<typeof setTimeout> }>();
  /** By the id each was last asked under, the one its events come back on (resubscribe gives a new one). */
  private subscriptions = new Map<number, PendingSubscription>();
  // One-shot command subscriptions (camera/webrtc/offer). Kept apart from
  // `subscriptions` on purpose: those are re-issued after a reconnect, and a
  // WebRTC session cannot be — it dies with the socket that negotiated it.
  private sessions = new Map<number, EventCallback>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private manuallyClosed = false;
  private state: ConnectionState = "disconnected";
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the current socket finished authenticating — the denominator for the
   *  disconnect record's `upMs`. 0 while down. */
  private connectedAt = 0;
  /** Set by the pong watchdog just before it closes a socket it believes is
   *  dead, so the disconnect record can tell "the peer hung up" apart from "we
   *  hung up on the peer". Cleared once reported. */
  private pongTimedOut = false;
  /** Why WE closed a socket that still looked open, besides the pong watchdog: its subscriptions not taken back
   *  ("unsubscribed") or no event for QUIET_LIMIT_MS ("quiet"). Read by the disconnect record, cleared with it. */
  private closedBy: "unsubscribed" | "quiet" | null = null;
  /** When the last event of a subscription arrived (or the socket authenticated): the quiet watchdog's clock. */
  private lastEventAt = 0;
  /** Guards against reporting the same auth_invalid streak to telemetry on
   *  every ~30s retry forever — see the auth_invalid handler. Reset on the
   *  next successful auth so a LATER, separate occurrence still reports. */
  private authInvalidReported = false;
  /** Whole reads under way (WHOLE_READ_MS) and until when the last one may take: a pong queued behind megabytes of
   *  answer is late, not lost, so the pong watchdog waits that long too. */
  private wholeReads = 0;
  private wholeReadUntil = 0;

  onStateChange: (state: ConnectionState) => void = () => {};
  /** Every failed service call is reported here (panels fire-and-forget), with the devices it was for. */
  onServiceError: (err: Error, target?: HassServiceTarget) => void = () => {};

  // Stored so disconnect() can remove them — anonymous inline handlers would
  // leak (and keep this whole client, its socket and timers, reachable) if
  // the provider that owns this ever unmounts.
  /** The wake subscription (utils/deviceWake) while armed, else null — so
   *  arming twice is a no-op rather than a second registration that only one
   *  removal clears. */
  private wakeUnsubscribe: (() => void) | null = null;
  /** When the attempt under way started (openSocket). */
  private attemptAt = 0;

  /**
   * Arm the wake/online health checks.
   *
   * A phone that slept or roamed Wi-Fi kills the TCP socket without firing
   * onclose for minutes — the app still says "connected" but every tap goes
   * into a black hole. Waking the tab / regaining network is the moment to
   * health-check and, if needed, reconnect NOW instead of on backoff delay.
   *
   * ⚠️ CALLED FROM connect(), NOT ONLY FROM THE CONSTRUCTOR. disconnect()
   * removes these listeners, and connect() used not to put them back — so a
   * disconnect/connect cycle on one instance (the provider's unmount effect at
   * HAStateStore's `() => ws.disconnect()`, which React StrictMode runs on
   * every mount in dev) permanently dropped the wake path for the rest of the
   * page's life and left the client on backoff-only recovery. On a tablet
   * bolted to a wall, that is the exact scenario the listeners exist for.
   */
  private armWakeListeners() {
    if (this.wakeUnsubscribe) return;
    this.wakeUnsubscribe = onWake(() => this.checkHealth());
  }

  private disarmWakeListeners() {
    this.wakeUnsubscribe?.();
    this.wakeUnsubscribe = null;
  }

  constructor() {
    this.armWakeListeners();
  }

  /** Ping a live-looking connection (dead sockets fail fast via the pong
   *  timeout) or, when down, skip the backoff delay and reconnect now.
   *
   *  ⚠️ BACK ON THE PAGE, BACK ON THE VILLA AT ONCE (owner, 2026-12-05: "when I leave the VESTA UI page for more than
   *  a few seconds and reselect it … the connection is taking ages to come back"). A phone keeps a page in the
   *  background with its network cut: the socket dies unseen, retries fail and their wait grows to 30 s. Coming back
   *  then waited for the 5 s pong, or for an attempt hung since the background (10 s), then the grown wait. Now a
   *  woken connected socket gets WAKE_PONG_MS to answer, and an attempt older than STALE_ATTEMPT_MS is dropped for a
   *  fresh one, with the wait reset. */
  private checkHealth() {
    if (this.manuallyClosed || !this.url) return;
    if (this.state === "connected") {
      this.sendPing(WAKE_PONG_MS);
    } else if (["connecting", "authenticating"].includes(this.state)) {
      if (Date.now() - this.attemptAt < STALE_ATTEMPT_MS) return;
      const stale = this.ws;
      this.ws = null;            // its close is a stale socket's (onclose): it changes nothing
      try { stale?.close(); } catch { /* already gone */ }
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.reconnectAttempts = 0;
      this.openSocket().catch(() => this.scheduleReconnect());
    } else {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.reconnectAttempts = 0;
      this.openSocket().catch(() => this.scheduleReconnect());
    }
  }

  private setState(s: ConnectionState) {
    if (this.state !== s) {
      this.state = s;
      this.onStateChange(s);
    }
  }

  connect(): Promise<void> {
    // Always route through the same-origin Supervisor proxy, which adds the
    // SUPERVISOR_TOKEN server-side — so we authenticate token-less (the in-band
    // auth message below sends an empty token the proxy rewrites). Ignore
    // duplicate connects while already up/connecting (e.g. React StrictMode
    // double-invoke) to avoid racing sockets.
    const url = ingressWsUrl();
    if (
      (this.state === "connected" || this.state === "connecting" || this.state === "authenticating") &&
      this.url === url
    ) {
      return Promise.resolve();
    }
    if (this.ws) {
      this.manuallyClosed = true;
      this.ws.close();
      this.ws = null;
    }
    this.url = url;
    this.manuallyClosed = false;
    this.armWakeListeners();   // symmetric with disconnect(), which removes them
    return this.openSocket();
  }

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.setState("connecting");
      this.attemptAt = Date.now();
      let settled = false;
      // Guarantee the connect() promise always settles, so callers never hang
      // if HA is unreachable or the socket closes before authentication.
      // ⚠️ A TIMED-OUT ATTEMPT GIVES UP ITS SOCKET (architecture review, 2026-12-05): 2.496.923 kept it as the page's
      // socket, "connecting", and the retry that followed saw an attempt under way and opened nothing: "Reconnecting to
      // the villa…" until the browser closed it, or the next return to the page
      const timeout = setTimeout(() => {
        if (mine !== null && mine === this.ws) this.dropSocket();
        finish(() => reject(new Error("Connection timed out, check the server address and that the device is reachable.")));
      }, CONNECT_TIMEOUT_MS);
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        action();
      };

      let mine: WebSocket | null = null;   // this attempt's socket: a handler of a socket given up changes nothing
      try {
        this.ws = mine = new WebSocket(this.url);
      } catch (err) {
        finish(() => reject(err as Error));
        this.scheduleReconnect();
        return;
      }

      this.ws.onmessage = (ev) => {
        // Send replies on the SAME socket that received the message (not this.ws,
        // which may have been replaced by a concurrent reconnect → "still in
        // CONNECTING state" errors).
        const socket = ev.target as WebSocket;
        // a socket given up for a fresh one (checkHealth) never speaks for the page again
        if (mine !== this.ws) {
          try { socket.close(); } catch { /* already gone */ }
          return;
        }
        // JSON.parse returns `any` (the deserialization boundary); a non-JSON
        // frame should never reach us from HA, so ignore it rather than letting
        // the exception kill this onmessage handler.
        let msg: ReturnType<typeof JSON.parse>;
        try {
          msg = JSON.parse(ev.data as string);
        } catch {
          return;
        }
        switch (msg.type) {
          case "auth_required":
            this.setState("authenticating");
            if (socket.readyState === WebSocket.OPEN) {
              // Empty token on purpose: the Supervisor proxy rewrites the auth
              // message's access_token to the real SUPERVISOR_TOKEN server-side.
              socket.send(JSON.stringify({ type: "auth", access_token: "" }));
            }
            break;
          case "auth_ok":
            this.setState("connected");
            this.authInvalidReported = false;
            this.connectedAt = Date.now();
            this.lastEventAt = this.connectedAt;
            this.resubscribeAll(socket);
            this.settleBackoff();   // nothing to subscribe: signed in is enough
            this.startHeartbeat();
            finish(() => resolve());
            break;
          case "auth_invalid":
            // Should not happen on a healthy system — the proxy injects a
            // valid Supervisor token server-side — but treating it as a
            // PERMANENT failure (this used to set manuallyClosed = true) was
            // itself the bug behind a real field report: a kiosk PWA left
            // running for days eventually showed a stuck "Not connected to
            // Home Assistant" that never recovered without someone manually
            // reloading it — impossible for an unattended wall-mounted
            // tablet. A Supervisor/HA-core restart (nightly backup, an
            // add-on update, a network blip mid-restart) can plausibly cause
            // exactly one transient auth hiccup, and the old code treated
            // that indistinguishably from "this will never work", silently
            // disabling every future reconnect attempt for the rest of the
            // session.
            //
            // Falling through to the same closure handling as any other
            // disconnect (below) means this now self-heals like every other
            // transient failure already does in this client — the capped
            // exponential backoff (scheduleReconnect) keeps retrying at a
            // cheap, bounded cadence (never faster than 30s) instead of
            // ever giving up, so it costs nothing extra in CPU or memory to
            // leave running 24/7, and a genuinely misconfigured add-on just
            // keeps failing visibly (the connection dot, and any attempted
            // service call) rather than doing so silently forever.
            //
            // Still worth knowing about if it DOES happen, so report it once
            // per streak (not on every ~30s retry — that would just spam the
            // add-on's telemetry endpoint for no extra signal) via the same
            // capture path field crashes already use.
            if (!this.authInvalidReported) {
              this.authInvalidReported = true;
              captureError("HA_AUTH_INVALID", new Error(msg.message ?? "auth_invalid"), "HAWebSocket");
            }
            finish(() => reject(new Error(msg.message ?? "The add-on's sign-in was refused.")));
            this.ws?.close();
            break;
          case "result":
            this.handleResult(msg);
            break;
          case "event":
            this.lastEventAt = Date.now();
            (this.subscriptions.get(msg.id)?.callback ?? this.sessions.get(msg.id))?.(msg.event);
            break;
          case "pong":
            if (this.pongTimer) {
              clearTimeout(this.pongTimer);
              this.pongTimer = null;
            }
            break;
        }
      };

      this.ws.onclose = (ev) => {
        // a socket given up for a fresh one (checkHealth): the fresh one owns the state and the reconnect
        if (mine !== this.ws && (this.ws !== null || this.state === "disconnected")) {
          finish(() => reject(new Error("Replaced by a fresh connection.")));
          return;
        }
        // ── Why the CLOSE EVENT is reported (2.202.0) ─────────────────────
        // This handler used to take no argument at all, so the close code and
        // reason — the only facts that say WHY a socket died — were dropped on
        // the floor. A field telemetry dump then showed a kiosk left running
        // overnight re-hydrating every ~16-18 minutes, i.e. the socket was
        // dropping and reconnecting on a loose cycle all night, and the log
        // had no way to distinguish the candidates: HA Core restarting, the
        // add-on's proxy bridge closing, an idle timeout on the Cloudflare
        // hop, or our own 5s pong watchdog firing on a slow reply. Each has a
        // different fix and the data could not choose between them.
        //
        // `upMs` matters as much as the code: a socket that dies at a
        // consistent age is being timed out by something, while a random
        // spread is a flaky link. `byPong` separates "the peer closed it"
        // from "we closed it ourselves because a ping went unanswered", which
        // otherwise both arrive here looking identical.
        // Gated on the same flag the reconnect is: a socket WE closed on
        // purpose (provider teardown) is not a disconnect anyone needs to
        // explain, and logging it would dilute the exact signal this record
        // exists to isolate.
        if (!this.manuallyClosed) reportTelemetry("ha-connect", {
          phase: "disconnect",
          code: ev.code,
          reason: String(ev.reason ?? "").slice(0, 120),
          wasClean: ev.wasClean,
          upMs: this.connectedAt ? Date.now() - this.connectedAt : 0,
          byPong: this.pongTimedOut,
          ...(this.closedBy ? { by: this.closedBy } : {}),
          attempts: this.reconnectAttempts,
        });
        // The proxy ends a socket whose session it no longer honours with
        // 4401 (2.496.24). Reconnecting cannot fix that; the profile's owner
        // (auth/sessionLost → ProfileContext) confirms it and signs out.
        if (ev.code === 4401) reportSessionLost("socket 4401");
        this.connectedAt = 0;
        this.pongTimedOut = false;
        this.closedBy = null;
        this.stopHeartbeat();
        this.setState("disconnected");
        this.rejectAllPending(new Error("Connection closed"));
        // If we never authenticated, settle the connect() promise as a failure.
        finish(() => reject(new Error("Could not reach the server at this address.")));
        if (!this.manuallyClosed) this.scheduleReconnect();
      };

      this.ws.onerror = () => {
        // onclose will follow; nothing extra needed.
      };
    });
  }

  private handleResult(msg: { id: number; success: boolean; result?: unknown; error?: { code?: string; message: string } }) {
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.success) p.resolve(msg.result);
    // the add-on's own refusal (a profile that may not send this) keeps its sentence: serviceOutcome.CommandRefused
    else if (msg.error?.code === "unauthorized") p.reject(new CommandRefused(msg.error.message));
    else p.reject(new Error(msg.error?.message ?? "Service call failed"));
  }

  private rejectAllPending(err: Error) {
    this.pending.forEach((p) => {
      clearTimeout(p.timer);
      p.reject(err);
    });
    this.pending.clear();
  }

  /** Give up the page's socket NOW and reconnect: what its close would do, without waiting for it. ⚠️ A DEAD SOCKET'S
   *  CLOSE WAITS ON THE BROWSER (architecture review, 2026-12-05): close() on a connection the network dropped waits
   *  for the other end's answer, so the page stayed "connected", no banner, every tap into a closing socket, until it
   *  gave up. The socket is detached first: its own close, whenever it comes, changes nothing (onclose). */
  private dropSocket() {
    const dead = this.ws;
    if (!dead) return;
    reportTelemetry("ha-connect", {
      phase: "disconnect", code: 0, reason: "given up", wasClean: false,
      upMs: this.connectedAt ? Date.now() - this.connectedAt : 0, byPong: this.pongTimedOut,
      ...(this.closedBy ? { by: this.closedBy } : {}), attempts: this.reconnectAttempts,
    });
    this.ws = null;
    try { dead.close(); } catch { /* already gone */ }
    this.connectedAt = 0;
    this.pongTimedOut = false;
    this.closedBy = null;
    this.stopHeartbeat();
    this.setState("disconnected");
    this.rejectAllPending(new Error("Connection closed"));
    if (!this.manuallyClosed) this.scheduleReconnect();
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.manuallyClosed) return;
    // the first retry at once (a woken page wants the villa now), then 1, 2, 4 … at most 30 s
    const delay = this.reconnectAttempts === 0 ? 0 : Math.min(1000 * 2 ** (this.reconnectAttempts - 1), 30000);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      // a fresh attempt already up or under way (a wake started it): no second socket
      if (this.state === "connected" || (this.ws && ["connecting", "authenticating"].includes(this.state))) return;
      this.openSocket().catch(() => this.scheduleReconnect());
    }, delay);
  }

  private nextId(): number {
    return this.messageId++;
  }

  // ---- Heartbeat: detect dead sockets the browser won't report -----------
  // HA answers {type:"ping"} with {type:"pong"}. A socket that swallows the
  // ping without answering within 5s is dead (slept phone, Wi-Fi roam): force
  // close so onclose fires and the normal reconnect path takes over. Without
  // this the app can sit "connected" for minutes while every tap does nothing.
  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => this.sendPing(), 25000);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private sendPing(answerMs = 5000) {
    if (this.state !== "connected" || !this.ws || this.pongTimer) return;
    // ⚠️ A SOCKET THAT ANSWERS PINGS BUT CARRIES NO EVENT IS DEAD TOO (owner, 2026-11-13: see resubscribe): a villa's
    // states change every minute, so a subscribed socket with no event for QUIET_LIMIT_MS is closed; the reconnect
    // reads every state again (entityStore.hydrate: only what changed is pushed) and subscribes afresh
    if (this.subscriptions.size > 0 && Date.now() - this.lastEventAt > QUIET_LIMIT_MS && this.wholeReads === 0) {
      this.closedBy = "quiet";
      this.dropSocket();
      return;
    }
    // the events and the pong arrive after the answer of a whole read still coming in (WHOLE_READ_MS)
    if (this.wholeReads > 0) answerMs = Math.max(answerMs, this.wholeReadUntil - Date.now());
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      this.pongTimedOut = true; // read by the disconnect record
      this.dropSocket(); // dead socket: given up now, not when the browser finishes closing it
    }, answerMs);
    try {
      this.ws.send(JSON.stringify({ id: this.nextId(), type: "ping" }));
    } catch {
      this.ws?.close();
    }
  }

  /** Send a command and resolve with its result. */
  sendMessage<T = unknown>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
    return this.ask<T>(type, payload, ANSWER_MS);
  }

  /** A whole read (every state, a registry): sendMessage, given the time megabytes take on mobile data (WHOLE_READ_MS). */
  private readWhole<T>(type: string): Promise<T> {
    this.wholeReads++;
    this.wholeReadUntil = Math.max(this.wholeReadUntil, Date.now() + WHOLE_READ_MS);
    return this.ask<T>(type, {}, WHOLE_READ_MS).finally(() => {
      if (--this.wholeReads === 0) this.wholeReadUntil = 0;
    });
  }

  private ask<T>(type: string, payload: Record<string, unknown>, waitMs: number): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.state !== "connected" || !this.ws) {
        reject(new Error("Not connected"));
        return;
      }
      const id = this.nextId();
      // A reply that never comes (socket died mid-flight) must not hang the
      // caller forever — settle with a clear error after `waitMs`.
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error("No answer from the server"));
          this.sendPing(); // probe the socket — a dead one reconnects in ≤5s
        }
      }, waitMs);
      this.pending.set(id, { resolve: resolve as Resolver, reject, timer });
      this.ws.send(JSON.stringify({ id, type, ...payload }));
    });
  }

  /** Send a command that answers with a STREAM of events rather than one
   *  result (HA's `camera/webrtc/offer` is the case). Resolves once HA accepts
   *  it, with a function that ends the subscription. Never re-issued after a
   *  reconnect — see `sessions`. Events delivered before the promise resolves
   *  still reach `callback`: it is registered before the frame is sent. */
  subscribeCommand(
    type: string, payload: Record<string, unknown>, callback: EventCallback,
  ): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (this.state !== "connected" || !this.ws) {
        reject(new Error("Not connected"));
        return;
      }
      const id = this.nextId();
      const socket = this.ws;
      this.sessions.set(id, callback);
      const end = () => {
        if (!this.sessions.delete(id)) return;
        // Best effort: if the socket is gone, so is the subscription.
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({
            id: this.nextId(), type: "unsubscribe_events", subscription: id,
          }));
        }
      };
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          this.sessions.delete(id);
          reject(new Error("No answer from the server"));
        }
      }, 10000);
      this.pending.set(id, {
        resolve: () => resolve(end),
        reject: (err) => { this.sessions.delete(id); reject(err); },
        timer,
      });
      socket.send(JSON.stringify({ id, type, ...payload }));
    });
  }

  /** Subscribe to an event type: resolves once the villa's system took it (at once when not connected: it is asked at
   *  the next sign-in). */
  async subscribeEvents(eventType: string, callback: EventCallback): Promise<void> {
    const id = this.nextId();
    const sub: PendingSubscription = { eventType, callback, accepted: false };
    this.subscriptions.set(id, sub);
    // We must send subscribe with the SAME id that events come back on.
    return new Promise((resolve, reject) => {
      if (!this.ws || this.state !== "connected") {
        resolve();
        return;
      }
      this.pending.set(id, {
        resolve: () => { this.accept(sub); resolve(); },
        reject,
      });
      this.ws.send(JSON.stringify({ id, type: "subscribe_events", event_type: eventType }));
    });
  }

  private accept(sub: PendingSubscription) {
    sub.accepted = true;
    this.settleBackoff();
  }

  /** The next disconnect reconnects at once again, only when the villa's system has taken EVERY subscription. ⚠️ NOT AT
   *  SIGN-IN (2026-12-31): a system that signs the page in and refuses its subscriptions had it reconnect in a loop with
   *  no pause; one kept refused among others taken would too. */
  private settleBackoff() {
    if ([...this.subscriptions.values()].every((s) => s.accepted)) this.reconnectAttempts = 0;
  }

  /** Re-issue every active subscription after a reconnect, each under a new id.
   *
   *  Takes the socket that authenticated rather than reading `this.ws`, for
   *  the same reason every other reply in onmessage does: a concurrent
   *  reconnect may already have replaced `this.ws` with a NEWER socket that is
   *  still CONNECTING, and `send()` on that throws. This one call site was
   *  missed when that rule was introduced, and the consequences were larger
   *  than a failed subscribe: the throw escaped mid-`forEach`, so the
   *  remaining subscriptions were never re-registered AND the rest of the
   *  auth_ok branch — startHeartbeat() and the connect promise's resolve() —
   *  never ran either. A phone reported it in the field as
   *  "Failed to execute 'send' on 'WebSocket': Still in CONNECTING state";
   *  the visible symptom is entities that stop updating after a reconnect
   *  until the app is reloaded.
   *
   *  Each send is also isolated, so one failure can't cost the others their
   *  subscription. Anything not sent here is not lost: it stays in
   *  `subscriptions` and is re-issued on the next auth_ok. */
  private resubscribeAll(socket: WebSocket) {
    if (socket.readyState !== WebSocket.OPEN) return;
    // all marked first: one taken must not find another still marked from the last socket
    const subs = [...this.subscriptions];
    for (const [, sub] of subs) sub.accepted = false;
    for (const [id, sub] of subs) this.resubscribe(socket, id, sub, 1);
  }

  /** ⚠️ ITS ANSWER IS READ NOW (owner, 2026-11-13: after the villa's system restarted, a weather station back at
   *  14:48 still read "Unavailable since 14:47" at 14:53, every device frozen until the page was reloaded). The
   *  re-subscription after a reconnect was sent and never checked: refused or lost during a long restart, the socket
   *  looked connected with no change ever reaching it. Refused or unanswered, it is sent again once; then the socket
   *  is closed, and the reconnect reads every state and subscribes afresh. */
  private resubscribe(socket: WebSocket, oldId: number, sub: PendingSubscription, triesLeft: number) {
    // a new id every time: the villa's system refuses one not above the last it saw on this socket
    const id = this.nextId();
    this.subscriptions.delete(oldId);
    this.subscriptions.set(id, sub);
    const failed = () => {
      if (socket !== this.ws || socket.readyState !== WebSocket.OPEN) return;
      if (triesLeft > 0) { this.resubscribe(socket, id, sub, triesLeft - 1); return; }
      this.closedBy = "unsubscribed";
      socket.close();
    };
    const timer = setTimeout(() => { if (this.pending.delete(id)) failed(); }, 10000);
    this.pending.set(id, { resolve: () => this.accept(sub), reject: failed, timer });
    try {
      socket.send(JSON.stringify({ id, type: "subscribe_events", event_type: sub.eventType }));
    } catch { /* next auth_ok re-issues it */ }
  }

  async getStates(): Promise<HassEntity[]> {
    return this.readWhole<HassEntity[]>("get_states");
  }

  /** Entity registry rows (hidden_by, area_id, etc.) — NOT included in
   *  get_states, which only reports live state/attributes. */
  async getEntityRegistry(): Promise<HassEntityRegistryEntry[]> {
    return this.readWhole<HassEntityRegistryEntry[]>("config/entity_registry/list");
  }

  /** Device registry rows — only their id + area_id, to resolve the area an
   *  entity INHERITS when its own registry row has no area_id of its own
   *  (see HAStateStore's entityAreaNames). */
  async getDeviceRegistry(): Promise<HassDeviceRegistryEntry[]> {
    return this.readWhole<HassDeviceRegistryEntry[]>("config/device_registry/list");
  }

  /** Area registry rows — id → human-readable name, this installation's own
   *  live data (never shipped/assumed by this app). */
  async getAreaRegistry(): Promise<HassAreaRegistryEntry[]> {
    return this.sendMessage<HassAreaRegistryEntry[]>("config/area_registry/list");
  }

  /** Floor registry rows — HA's own Floors feature, an Area's optional
   *  parent grouping. See HassFloorRegistryEntry for why `level` alone
   *  isn't trusted. */
  async getFloorRegistry(): Promise<HassFloorRegistryEntry[]> {
    return this.sendMessage<HassFloorRegistryEntry[]>("config/floor_registry/list");
  }

  /** The Energy Dashboard's own configuration — which statistic IDs it
   *  considers "the grid" / per-device consumption. Config only, not values;
   *  see getStatisticsDuringPeriod for the actual numbers. Resolves to an
   *  object with (at least) `energy_sources`/`device_consumption` on a
   *  configured install; a fresh install with no Energy Dashboard set up at
   *  all returns them as empty arrays, not an error. */
  async getEnergyPrefs(): Promise<EnergyPrefs> {
    return this.sendMessage<EnergyPrefs>("energy/get_prefs");
  }

  /** Where HA keeps each energy source's computed COST — the same cost the
   *  Energy dashboard shows (from its tariff, however it is configured). */
  async getEnergyInfo(): Promise<EnergyInfo> {
    return this.sendMessage<EnergyInfo>("energy/info");
  }

  /** Pre-aggregated statistics for one or more statistic IDs — `change` is
   *  the consumption WITHIN each returned bucket (HA computes this; no
   *  client-side sum-of-cumulative-readings math needed). Keyed by
   *  statistic_id in the response; a statistic with no data in range is
   *  simply absent from the result, not an empty array. */
  async getStatisticsDuringPeriod(
    statisticIds: string[],
    startTime: string,
    period: "5minute" | "hour" | "day" | "week" | "month" = "day",
    endTime?: string,
    /** "change" for a total (energy, rain); mean/min/max for a measurement
     *  (temperature, wind) — the Weather window's long ranges, which would be
     *  tens of thousands of raw readings from a station reporting every 16 s. */
    types: ReadonlyArray<"change" | "mean" | "min" | "max"> = ["change"],
  ): Promise<Record<string, StatisticPeriod[]>> {
    return this.sendMessage<Record<string, StatisticPeriod[]>>("recorder/statistics_during_period", {
      start_time: startTime,
      ...(endTime ? { end_time: endTime } : {}),
      statistic_ids: statisticIds,
      period,
      types,
    });
  }

  async callService(
    domain: string,
    service: string,
    data: Record<string, unknown> = {},
    target?: HassServiceTarget,
  ): Promise<ServiceOutcome> {
    try {
      await this.sendMessage("call_service", {
        domain,
        service,
        service_data: data,
        ...(target ? { target } : {}),
      });
      return { ok: true };
    } catch (err) {
      // Most buttons fire service calls without awaiting them; a rejection
      // nobody catches is exactly the "I tap and nothing happens" bug. So this
      // never rejects: failures go to one listener (the villa view's notice), AND the
      // outcome resolves so the control that sent it can undo itself at once
      // (see serviceOutcome.ts).
      const error = err instanceof Error ? err : new Error(String(err));
      this.onServiceError(error, target);
      return { ok: false, error };
    }
  }

  disconnect() {
    this.stopHeartbeat();
    this.manuallyClosed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
    this.rejectAllPending(new Error("Disconnected"));
    this.disarmWakeListeners();
    this.setState("disconnected");
  }
}
