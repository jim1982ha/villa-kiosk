// src/ha/entityStore.ts
// THE live picture of Home Assistant, as a plain module: every entity's
// state, where each one is (areas, floors, devices, hidden ones), the
// connection, and the imperative path the 3D map repaints from.
//
// It lived inside the React provider (HAStateStore.tsx) until 2.496.226,
// where its ordering rules — subscribe BEFORE reading the states, re-read the
// states and the registry once on every (re)connect, push only what changed
// on a reconnect, coalesce registry bursts — could only be pinned by regexes
// on source order. Here the fake socket drives them by value
// (tests/oracles/entity_store.mjs); HAStateStore is now a thin adapter that
// hands this store's state to React.

import { canWait, notePush } from "@/utils/pushCounts";
import { PushBatch } from "@/utils/pushBatch";
import { HAWebSocket, type ConnectionState } from "./HAWebSocket";
import { devLog } from "@/utils/devLog";
import { report as reportTelemetry } from "@/utils/telemetry";
import { hasBootMark } from "@/utils/bootTimeline";
import { placesAfterRefresh, entityRegistryFacts, deviceUnits, deviceTwins, sameFact } from "./registryResolve";
import { beginSpan } from "@/utils/perfSpans";
import type { HassEntity, HassServiceTarget } from "@/types/ha.types";
import { CommandRefused, type ServiceOutcome } from "./serviceOutcome";
import { UnavailableByDesign, lastReport, shownAsleep, type RecordedState } from "./unavailableByDesign";
import { recordedStates, villaKeptFrom } from "./HAHistoryAPI";
import { readBackFrom } from "./historySource";
import { setVillaTimeZone } from "@/utils/villaClock";

/** Subset of HA's `get_config` we use to auto-fill onboarding (location + name). */
/** What a batch of pushes changed: the entities it was laid over, and the ids it set (nothing is removed by a push). */
export interface PushedChange { from: Readonly<Record<string, HassEntity>>; ids: readonly string[] }
const PUSHED = new WeakMap<object, PushedChange>();
/** The push that made this entities object from the previous one, if a push did (a first read, or a reconnect's that
 *  added or removed a device, is none; a reconnect's that only changed some is one): a reader that kept the previous
 *  object looks again at these ids only (config/batteryIds). */
export function pushedChange(entities: object): PushedChange | undefined { return PUSHED.get(entities); }

export interface HAConfig {
  latitude: number;
  longitude: number;
  location_name: string;
  /** Home Assistant's units — every climate/temperature state is in these. */
  unit_system?: { temperature?: string };
  /** The currency set in Home Assistant (Settings → System → General) —
   *  every Facility money figure is written in it (fm/fmTypes.fmTerms). */
  currency?: string;
  /** The villa's time zone (Settings → System → General) — every time the Kiosk shows is written in it
   *  (utils/villaClock). */
  time_zone?: string;
}

/** What React renders from. Replaced whole on every change (never mutated),
 *  so a reference comparison says whether anything moved. */
export interface EntityStoreState {
  entities: Record<string, HassEntity>;
  /** entity_ids kept out of every auto-populated list (SummaryBar tiles,
   *  SummaryGroupPanel) the same way HA's own auto-generated dashboards do:
   *  either the user marked the entity "hidden" (Settings > Entities >
   *  Visible toggle), or HA itself filed it under entity_category
   *  "config"/"diagnostic" (still fully visible on the entity's own HA page —
   *  this only affects the kiosk's own auto-built lists). Empty until the
   *  one-shot registry fetch on connect resolves. */
  suppressedEntityIds: Set<string>;
  /** The subset of suppressedEntityIds suppressed SPECIFICALLY because a user
   *  hid it in HA (registry hidden_by != null) — not merely because HA itself
   *  filed it under entity_category config/diagnostic. Lets a UI surface that
   *  chooses to still show a suppressed-but-mapped entity (see
   *  Dashboard.tsx's category browse) mark THIS specific reason explicitly
   *  ("Hidden in HA") rather than presenting it as an ordinary device with no
   *  indication the user made a deliberate choice about it elsewhere. */
  hiddenInHaEntityIds: Set<string>;
  /** entity_id -> HA's own Area name (this entity's registry row, falling
   *  back to its device's) — LIVE: re-resolved on connect and again every
   *  time HA reports an entity/device/area registry change (see the
   *  `*_registry_updated` subscriptions below), so renaming or assigning a
   *  device's Area in Home Assistant reaches every kiosk session without a
   *  reload. Empty for any entity HA has no area assigned to. This is now
   *  the AUTHORITATIVE room source for a device (see config/devicePlace.ts's
   *  resolveEntityRoom) — geometric room-polygon detection is the fallback
   *  for whatever this doesn't cover, not the other way around. */
  entityAreaNames: Record<string, string>;
  /** entity_id -> HA's own Floor NUMBER (via the entity's resolved Area's
   *  floor_id — see HassAreaRegistryEntry/HassFloorRegistryEntry), live the
   *  same way entityAreaNames is. Absent for any entity whose Area has no
   *  Floor assigned (or that resolves to no Area at all) — see
   *  config/devicePlace for the floor-plan fallback this feeds into, same
   *  precedence as room resolution itself. */
  entityFloorNumbers: Record<string, number>;
  /** entity_id -> HA's own device_id (from the entity registry) — the
   *  authoritative "these entities belong to the same physical device"
   *  signal, used to suggest device groups (see config/deviceGroups.ts)
   *  without guessing from entity_id naming conventions. Empty until the
   *  registry fetch resolves; entities with no device behind them (helpers,
   *  templates) are simply absent as keys. */
  entityDeviceIds: Record<string, string>;
  /** device_id -> the whole device it is a part of (registryResolve.deviceUnits); a device of its own is absent.
   *  Empty until the device registry answers. */
  deviceUnits: Record<string, string>;
  /** device_id -> the device it is the same machine as, by a shared hardware address (registryResolve.deviceTwins); a
   *  device with its own address is absent. Empty until the device registry answers. */
  deviceTwins: Record<string, string>;
  connection: ConnectionState;
  /** The villa has been read whole once: every state, then the registries (or their refusal). Until then what the
   *  screen would count is half of it: read by the villa model alone (VillaModel.villaRead), which every count, list,
   *  missing device and offer to remove waits on.
   *  ⚠️ (owner, 2026-12-11: "the display shall be handled fully and consistently for all profiles"): a friend's
   *  iPhone on 4G showed one tile of seven, "?" for the presence and a family with nothing in it. */
  villaRead: boolean;
  /** The devices asleep by design the store applies (setUnavailableByDesign) — what a chart of their history reads
   *  (useHistorySource: asleep is no change), so nothing keeps its own copy of the list. */
  unavailableByDesign: ReadonlySet<string>;
  /** HA instance config (location, name, unit system, currency), fetched on
   *  connect. Null until then. */
  haConfig: HAConfig | null;
  lastError: string | null;
  /** Most recent failed service call (tap did nothing) and the devices it was for: said as a notice of the villa
   *  view (serviceOutcome.failedCommandLine). Wrapped in an object so the SAME error twice still re-triggers. */
  serviceError: { error: Error; entityIds: string[]; at: number } | null;
}

type EntityCallback = (entity: HassEntity) => void;

/** What a registry refresh sets (refreshRegistry). */
type RegistryKey = "suppressedEntityIds" | "hiddenInHaEntityIds" | "entityDeviceIds" | "deviceUnits"
  | "deviceTwins" | "entityAreaNames" | "entityFloorNumbers";

/** A state read again that says what the app already holds: kept as the same object (hydrate). `last_updated`, not
 *  `last_changed`: the villa's system bumps it on an attributes-only change too (brightness, a track). */
const sameState = (a: HassEntity, b: HassEntity) =>
  a.state === b.state && a.last_updated === b.last_updated && shownAsleep(a) === shownAsleep(b);

interface StateChangedEvent {
  event_type: string;
  data: { entity_id: string; new_state: HassEntity | null; old_state: HassEntity | null };
}

interface EntityStoreOptions {
  /** How long React may lag the socket, but for a report that can wait (pushCounts.canWait). Four drains a second is faster than
   *  anyone reads a panel; the badges do not wait at all (notify). */
  pushWindowMs?: number;
  /** How long to wait for a burst of registry-change events to finish before
   *  refetching. One device edit in HA touches the entity, device and area
   *  registries within milliseconds of each other, and an integration reload
   *  emits a long run of them; only the last event's answer matters. */
  registryDebounceMs?: number;
  /** The villa's recorded states of `ids` between two moments, per entity, oldest first — where a device that sleeps
   *  between reports finds its last one on a fresh load (ha/unavailableByDesign). Default: the history/period read a
   *  panel's chart already makes. */
  history?: (ids: readonly string[], from: number, to: number) => Promise<Record<string, RecordedState[]>>;
  /** Where the villa's system's detail begins at `now` — how far back that read looks (historySource.readBackFrom,
   *  the depth a chart of the same device reads to). Default: the villa's own (HAHistoryAPI.villaKeptFrom). */
  keptFrom?: (now: number) => Promise<number | undefined>;
}


/** How long after a failed registry read it is read again. */
const REGISTRY_RETRY_MS = 30_000;
const REGISTRY_EVENTS = ["entity_registry_updated", "device_registry_updated", "area_registry_updated", "floor_registry_updated"];

export class EntityStore {
  readonly ws: HAWebSocket;
  private state: EntityStoreState = {
    entities: {}, suppressedEntityIds: new Set(), hiddenInHaEntityIds: new Set(), unavailableByDesign: new Set(),
    entityAreaNames: {}, entityFloorNumbers: {}, entityDeviceIds: {}, deviceUnits: {}, deviceTwins: {},
    connection: "disconnected", villaRead: false, haConfig: null, lastError: null, serviceError: null,
  };
  private readonly listeners = new Set<() => void>();
  private readonly perEntity = new Map<string, Set<EntityCallback>>();
  private readonly allSubs = new Set<EntityCallback>();
  private readonly batch: PushBatch<HassEntity>;
  private readonly registryDebounceMs: number;
  /** The devices that sleep between reports: what the app is given of them (ha/unavailableByDesign). */
  private readonly byDesign = new UnavailableByDesign();
  private readonly history: NonNullable<EntityStoreOptions["history"]>;
  private readonly keptFrom: NonNullable<EntityStoreOptions["keptFrom"]>;
  /** The devices whose history this session already read (once each, per joining the list). */
  private readonly recalled = new Set<string>();
  private registryTimer: ReturnType<typeof setTimeout> | undefined;
  /** The connection's pass: a new connection or the store's end starts another, and a read-again loop of an earlier
   *  pass stops at its next turn (never a second whole read beside the new connection's own, never one on a closed
   *  store). */
  private pass = 0;
  /** Settles once connect()'s first try is over, signed in or not: what the
   *  on-connected pass waits for, so the states are read AFTER the
   *  subscriptions are asked for and no change can fall between them. */
  private subscribed: Promise<void> = Promise.resolve();
  private offVisibility: () => void = () => {};
  private listening = false;

  constructor(ws: HAWebSocket = new HAWebSocket(), opts: EntityStoreOptions = {}) {
    this.ws = ws;
    this.registryDebounceMs = opts.registryDebounceMs ?? 750;
    this.history = opts.history ?? recordedStates;
    this.keptFrom = opts.keptFrom ?? villaKeptFrom;
    // Live events reach React in ONE batch per window, a longer one for those that can wait — utils/pushBatch.
    this.batch = new PushBatch<HassEntity>(opts.pushWindowMs ?? 250, (drained) => {
      const next = { ...this.state.entities };
      for (const [id, e] of drained) next[id] = e;
      notePush(drained.keys(), performance.now());
      // ⚠️ ONE LINK BACK, NEVER A CHAIN (2026-12-05): each record names the list it was laid over, so the record of
      // THAT list would keep the one before it, and so on: every past copy of the villa's 1,500 devices, a computer's
      // page growing 0.15 to 0.9 GB an hour. A reader only ever compares with the list just before (batteryIds).
      PUSHED.delete(this.state.entities);
      PUSHED.set(next, { from: this.state.entities, ids: [...drained.keys()] });
      this.set({ entities: next });
    });
    // ⚠️ A HIDDEN PAGE DRAINS NOTHING: no one reads what React draws, and a screen off all night still redrew every
    // list four times a second. What arrives is kept (the newest per device) and drained once when the page shows.
    // The 3D map is not behind the batch (notify), nor is an imperative reader (snapshot lays the kept states over).
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      const onVisibility = () => { if (document.hidden) this.batch.hold(); else this.batch.release(); };
      onVisibility();
      document.addEventListener("visibilitychange", onVisibility);
      this.offVisibility = () => document.removeEventListener("visibilitychange", onVisibility);
    }
  }

  // ── what React reads ─────────────────────────────────────────────────────
  getState = (): EntityStoreState => this.state;
  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(patch: Partial<EntityStoreState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** ALWAYS-current entities: the pending batch laid over the last drained
   *  map, so an imperative reader between two drains is never behind the
   *  socket. */
  snapshot = (): Record<string, HassEntity> => this.batch.overlay(this.state.entities);

  // ── the imperative path into the 3D map (no React render) ────────────────
  subscribe = (entityId: string, cb: EntityCallback): (() => void) => {
    let set = this.perEntity.get(entityId);
    if (!set) { set = new Set(); this.perEntity.set(entityId, set); }
    set.add(cb);
    return () => { set!.delete(cb); };
  };
  subscribeAll = (cb: EntityCallback): (() => void) => {
    this.allSubs.add(cb);
    return () => { this.allSubs.delete(cb); };
  };
  private notify(entity: HassEntity): void {
    this.perEntity.get(entity.entity_id)?.forEach((cb) => cb(entity));
    this.allSubs.forEach((cb) => cb(entity));
  }

  callService = (
    domain: string, service: string, data?: Record<string, unknown>, target?: HassServiceTarget,
  ): Promise<ServiceOutcome> => this.ws.callService(domain, service, data ?? {}, target);

  // ── the devices asleep by design ──────────────────────────────────────────
  /** The villa's list (AppConfig.unavailableByDesign), given from inside the sign-in gate (UnavailableByDesignSync) —
   *  so, with no device listed before it, the history is never read without a session. Every device that joins or
   *  leaves it is shown again at once, and a joining one's last report read if needed. */
  setUnavailableByDesign = (ids: ReadonlySet<string>): void => {
    for (const id of ids) if (!this.byDesign.has(id)) this.recalled.delete(id);
    this.show(this.byDesign.setIds(ids, this.snapshot()));
    this.set({ unavailableByDesign: new Set(ids) });
    void this.recall();
  };

  private show(views: HassEntity[]): void {
    for (const v of views) {
      this.batch.push(v);
      this.notify(v);
    }
  }

  /** A listed device the villa's system calls "unavailable" with no report seen yet: its last one, from history. */
  private async recall(): Promise<void> {
    const ids = Object.keys(this.snapshot()).filter((id) => this.byDesign.needsRecall(id) && !this.recalled.has(id));
    if (ids.length === 0) return;
    ids.forEach((id) => this.recalled.add(id));
    const to = Date.now();
    try {
      // ⚠️ AS FAR BACK AS THE VILLA KEEPS, the depth its chart reads to: a fixed 10 days read "Unknown" on the pill of a
      // contact whose last report was 10.5 days old while its week's chart read "Closed" (to 2.496.498)
      const kept = await this.keptFrom(to).catch(() => undefined);
      const rows = await this.history(ids, readBackFrom(kept, to), to);
      this.show(ids.flatMap((id) => {
        const row = lastReport(rows[id] ?? []);
        const view = row ? this.byDesign.recall(id, row) : null;
        return view ? [view] : [];
      }));
    } catch (err) {
      devLog("[HA] history of the devices asleep by design failed (they read unknown until they report)", err);
    }
  }

  // ── the socket ───────────────────────────────────────────────────────────
  /** Listen to the socket. Returns the undo. Separate from the constructor so
   *  a React adapter can attach in an effect and detach in its cleanup. */
  attach(): () => void {
    this.ws.onStateChange = (connection) => {
      this.set({ connection });
      // ── EVERY (RE)CONNECT, ONE PASS (round 10, 2.496.160) ────────────────
      // States, config and registry, after the subscriptions are in place:
      // HAWebSocket sends them itself right after reporting "connected", at
      // every sign-in, and the pass's first step waits a turn for that.
      if (connection === "connected") void this.onConnected();
    };
    this.ws.onServiceError = (error, target) =>
      this.set({ serviceError: { error, entityIds: [target?.entity_id ?? []].flat(), at: Date.now() } });
    return () => {
      this.ws.onStateChange = () => {};
      this.ws.onServiceError = () => {};
    };
  }

  /** Close the socket and every timer — the provider's final teardown. */
  dispose(): void {
    this.pass++;
    this.batch.dispose();
    this.offVisibility();
    clearTimeout(this.registryTimer);
    this.ws.disconnect();
  }

  /** Open the token-less connection to HA through the add-on's proxy. */
  connect = async (): Promise<void> => {
    this.set({ lastError: null });
    let done: () => void = () => {};
    this.subscribed = new Promise<void>((r) => { done = r; });
    try {
      // ⚠️ LISTENED FOR BEFORE THE FIRST TRY (owner, 2026-12-31: a page opened while the villa's system restarted read
      // every state 90s later, then never another change: the weather station "Unavailable" for over an hour). The
      // first try failed, so what follows it was never asked, and the retry re-asks only what is listed here.
      const asked = this.listen();
      await this.ws.connect();
      await asked;
    } catch (err) {
      this.set({ lastError: (err as Error).message });
      throw err;
    } finally {
      done();
    }
  };

  /** The villa's changes this store follows, listed once: HAWebSocket asks for them at every sign-in. */
  private listen(): Promise<unknown> {
    if (this.listening) return Promise.resolve();
    this.listening = true;
    const states = this.ws.subscribeEvents("state_changed", (event) => {
      const ns = (event as StateChangedEvent).data?.new_state;
      if (!ns) return;
      const seen = this.byDesign.see(ns);   // a device asleep by design: as it last reported
      // React, once per window; a report that can wait does so a little, for company
      this.batch.push(seen, canWait(seen.entity_id, this.state.entities[seen.entity_id]?.state, seen.state));
      this.notify(seen);       // the 3D layer, now
    });
    // A rename, a new Area assignment, a device moved between areas —
    // every kiosk session follows the moment HA reports it. COALESCED:
    // each refresh is a full entity-registry fetch (1,582 rows on a real
    // villa) and HA emits these in bursts (field telemetry: ~25 refetches
    // in 33 minutes, twice within one second).
    const onRegistryChanged = () => {
      clearTimeout(this.registryTimer);
      this.registryTimer = setTimeout(() => { void this.refreshRegistry(); }, this.registryDebounceMs);
    };
    for (const eventType of REGISTRY_EVENTS) {
      this.ws.subscribeEvents(eventType, onRegistryChanged)
        .catch((err) => devLog(`[HA] subscribe ${eventType} failed`, err));
    }
    return states;
  }

  private async onConnected(): Promise<void> {
    const pass = ++this.pass;
    const current = () => pass === this.pass && this.state.connection === "connected";
    await this.subscribed;
    // ⚠️ A FAILED READ IS READ AGAIN (owner, 2026-12-11): it was dropped (`.catch(() => {})`), and the villa stayed
    // half known, a state at a time as each changed, until the socket happened to drop. Asked again while this socket
    // lasts, a little later each time; a new socket starts its own pass.
    for (let attempt = 0; ; attempt++) {
      try { await this.hydrate(); break; } catch (err) {
        devLog("[HA] get_states failed, reading again", err);
        if (!current()) return;
        await new Promise((r) => setTimeout(r, Math.min(2000 * 2 ** attempt, 30_000)));
        if (!current()) return;
      }
    }
    if (!current()) return;
    this.ws.sendMessage<HAConfig>("get_config")
      // the zone first, so the render the config causes already writes every time on the villa's clock
      .then((haConfig) => { setVillaTimeZone(haConfig?.time_zone); this.set({ haConfig }); })
      .catch((err) => devLog("[HA] get_config failed (onboarding auto-fill skipped)", err));
    await this.refreshRegistry();
    if (pass !== this.pass) return;
    if (!this.state.villaRead) this.set({ villaRead: true });
  }

  /**
   * Read every state and push to the 3D map only what CHANGED (2.202.0).
   *
   * Runs on the first connect and on every reconnect. On the first, every
   * entity is new; on a reconnect almost nothing moved — a kiosk whose socket
   * dropped every ~17 minutes overnight replayed 1,074 entities through a full
   * scene repaint each time. `last_updated`, not `last_changed`: HA bumps it
   * on an attributes-only change too (brightness, a track), which subscribers
   * do render.
   */
  private async hydrate(): Promise<void> {
    // Timed: this runs BEFORE login, while the profile picker is on screen,
    // and `states` is the whole HA install, not just the villa's devices.
    const t0 = performance.now();
    const all = await this.ws.getStates();
    const tFetched = performance.now();
    const end = beginSpan("hydrate");
    const prev = this.state.entities;
    const map: Record<string, HassEntity> = {};
    const changed: HassEntity[] = [];
    let added = false;
    let kept = 0;
    for (const raw of all) {
      const e = this.byDesign.see(raw);   // a device asleep by design: as it last reported
      const before = prev[e.entity_id];
      if (before) kept++; else added = true;
      // ⚠️ THE SAME OBJECT WHEN NOTHING MOVED: 1,500 new objects on every reconnect were 1,500 changes to every
      // reader comparing by reference, for a link that dropped and came back with nothing new
      if (before && sameState(before, e)) { map[e.entity_id] = before; continue; }
      map[e.entity_id] = e;
      changed.push(e);
    }
    const removed = kept < Object.keys(prev).length;
    // A full fetch supersedes anything still batched (it is at least as new).
    this.batch.dispose();
    if (changed.length > 0 || removed) {
      // Only changes to devices already held read like a push (pushedChange: "it removes none"); an added or removed
      // one has its readers look at everything, as on the first read.
      PUSHED.delete(prev);
      if (!added && !removed) PUSHED.set(map, { from: prev, ids: changed.map((e) => e.entity_id) });
      this.set({ entities: map });
    }
    end();
    void this.recall();
    for (const e of changed) this.notify(e);
    const pushed = changed.length;
    reportTelemetry("ha-connect", {
      phase: "hydrate", states: all.length, pushed,
      fetchMs: Math.round(tFetched - t0),
      applyMs: Math.round(performance.now() - tFetched),
      preLogin: !hasBootMark("scene"),
    });
  }

  /**
   * Registry-only data (get_states never reports hidden_by/entity_category/
   * area_id) — best effort: a profile without registry read access just sees
   * nothing filtered. The device/area/floor registries are separate steps, so
   * one that fails keeps what it had (placesAfterRefresh; one failed area
   * fetch used to blank every room name).
   */
  private async refreshRegistry(): Promise<void> {
    try {
      const tReg = performance.now();
      const rows = await this.ws.getEntityRegistry();
      reportTelemetry("ha-connect", {
        phase: "registry", rows: rows.length,
        ms: Math.round(performance.now() - tReg), preLogin: !hasBootMark("scene"),
      });
      const failed = () => null;
      const [devices, areas, floors] = await Promise.all([
        this.ws.getDeviceRegistry().catch(failed),
        this.ws.getAreaRegistry().catch(failed),
        this.ws.getFloorRegistry().catch(failed),
      ]);
      const end = beginSpan("registry");
      try {
        const facts = entityRegistryFacts(rows);
        const prev = { areaNames: this.state.entityAreaNames, floorNumbers: this.state.entityFloorNumbers };
        const places = placesAfterRefresh(prev, rows, { devices, areas, floors });
        // ⚠️ ONE CHANGE, AND ONLY OF WHAT MOVED (sameFact): each separate set() and each new-but-equal map rebuilt
        // every badge of the villa, two or three times per refresh
        const patch: Partial<EntityStoreState> = {};
        const take = <K extends RegistryKey>(key: K, value: EntityStoreState[K]) => {
          if (!sameFact(this.state[key], value)) patch[key] = value;
        };
        take("suppressedEntityIds", facts.suppressed);
        take("hiddenInHaEntityIds", facts.hiddenInHa);
        take("entityDeviceIds", facts.deviceIds);
        if (devices !== null) {
          take("deviceUnits", deviceUnits(devices));
          take("deviceTwins", deviceTwins(devices));
        }
        take("entityAreaNames", places.areaNames);
        take("entityFloorNumbers", places.floorNumbers);
        if (Object.keys(patch).length > 0) this.set(patch);
      } finally {
        end();
      }
    } catch (err) {
      devLog("[HA] entity_registry/list failed (hidden filter + area names skipped)", err);
      // read again later while connected (a slow link, a restart under way); a refusal stays a refusal
      const pass = this.pass;
      if (!(err instanceof CommandRefused) && this.state.connection === "connected") {
        clearTimeout(this.registryTimer);
        // not on a store that has ended, nor across a new connection (which reads its own)
        this.registryTimer = setTimeout(() => { if (pass === this.pass) void this.refreshRegistry(); }, REGISTRY_RETRY_MS);
      }
    }
  }
}
