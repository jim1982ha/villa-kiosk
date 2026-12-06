// src/ha/HAStateStore.tsx
// Hands the live Home Assistant picture (ha/entityStore.ts) to React. The
// store itself — the socket, the batching, the reconnect ordering, the
// imperative path the 3D canvas repaints from without a React render (the
// Key 3Dash pattern) — is a plain module; this is only its adapter, and the
// context shape every screen reads through useHA() is unchanged.
//
// ⚠️ TWO CONTEXTS: useHA() is rebuilt on every change of the store (a push of
// live states every 250 ms at most), so every reader renders again. A reader
// that only SENDS or subscribes (a panel's ws, a scene's callService, the 3D
// canvas's subscribeAll) takes useHAActions(): the store's handles, one object
// for the provider's life, so a push never renders it. A reader of ONE piece of
// the state (the villa's name, one device) takes useHASelect() and renders only
// when that piece changes.

import {
  createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore,
  type ReactNode,
} from "react";
import type { HAWebSocket } from "./HAWebSocket";
import { EntityStore, type EntityStoreState, type HAConfig } from "./entityStore";
import type { HassEntity, HassServiceTarget } from "@/types/ha.types";
import type { ServiceOutcome } from "./serviceOutcome";

export type { HAConfig };

type EntityCallback = (entity: HassEntity) => void;

/** The store's imperative handles: the same functions and socket for the provider's whole life (useHAActions). */
export interface HAActions {
  /**
   * Imperative, ALWAYS-current read of `entities` — for the rare caller that
   * needs the latest snapshot at some later moment rather than reacting to
   * every change. `entities` itself is fine for normal rendering, but a
   * one-shot effect with an empty (or otherwise stable) dependency array
   * closes over whatever `entities` WAS at the render that effect was created
   * from — typically `{}`, since the initial HA hydrate is an async
   * round-trip that hasn't resolved yet at mount. That's exactly the bug this
   * fixed: BabylonCanvas's "paint the villa with whatever's already known"
   * step ran once, using a permanently-empty entities snapshot, so every
   * badge/mesh sat at its default visual until HA happened to send THAT
   * specific entity's next live state_changed event — invisible for a
   * frequently-updating entity, but leaving a slow-to-report one (a BLE
   * weather station reporting every 10–20 min, say) showing stale/default
   * state — including its icon — for a long time after the villa loaded.
   */
  getEntitiesSnapshot: () => Record<string, HassEntity>;
  ws: HAWebSocket;
  /** Imperative subscribe used by Babylon EntityVisuals; returns unsubscribe. */
  subscribe: (entityId: string, cb: EntityCallback) => () => void;
  /** Subscribe to *every* state change (used to drive the scene + alerts). */
  subscribeAll: (cb: (entity: HassEntity) => void) => () => void;
  /** Resolves with what the command came to, never rejects (serviceOutcome.ts). */
  callService: (domain: string, service: string, data?: Record<string, unknown>, target?: HassServiceTarget) => Promise<ServiceOutcome>;
  /** Open the token-less connection to HA through the add-on's Supervisor proxy. */
  connect: () => Promise<void>;
  /** The devices asleep by design (AppConfig.unavailableByDesign): given once, by UnavailableByDesignSync. */
  setUnavailableByDesign: (ids: ReadonlySet<string>) => void;
}

/** Everything the store's state carries (EntityStoreState — its fields are
 *  documented there, once: this interface restated all of them until
 *  2.496.263), plus the store's imperative handles. */
interface HAStateContextType extends EntityStoreState, HAActions {
  connected: boolean;
}

const HAStateContext = createContext<HAStateContextType | null>(null);
const HAActionsContext = createContext<HAActions | null>(null);
/** What useHASelect reads: the live store, or a ready-made world's fixed state. */
type StateSource = Pick<EntityStore, "onChange" | "getState">;
const HAStoreContext = createContext<StateSource | null>(null);

/** A villa's system that has already answered, handed whole to the provider instead of its live connection: a check's
 *  pretend villa (tests/consistency/villa.mjs) opens the real app over it, no socket, nothing sent anywhere. */
export interface HAWorld { state: EntityStoreState; actions: HAActions }

/** ⚠️ A READY-MADE WORLD OR THE LIVE ONE (architecture review round 2, 2026-12-06): `world` is for a check that opens
 *  the whole app (tests/oracles/app_opens.mjs); the app itself never passes one. */
export function HAStateProvider({ children, world }: { children: ReactNode; world?: HAWorld }) {
  return world ? <ReadyHA world={world}>{children}</ReadyHA> : <LiveHA>{children}</LiveHA>;
}

function LiveHA({ children }: { children: ReactNode }) {
  const storeRef = useRef<EntityStore>();
  if (!storeRef.current) storeRef.current = new EntityStore();
  const store = storeRef.current;
  const state = useSyncExternalStore(store.onChange, store.getState, store.getState);

  useEffect(() => store.attach(), [store]);
  // Fully tear the socket down if this provider ever unmounts (it lives at the
  // app root, so normally only on a real teardown) — the socket, its timers
  // and the listeners its constructor registered, none of which React can
  // reclaim on its own.
  useEffect(() => () => store.dispose(), [store]);

  const actions = useMemo<HAActions>(
    () => ({
      getEntitiesSnapshot: store.snapshot,
      ws: store.ws,
      subscribe: store.subscribe,
      subscribeAll: store.subscribeAll,
      callService: store.callService,
      connect: store.connect,
      setUnavailableByDesign: store.setUnavailableByDesign,
    }),
    [store],
  );
  return <HAContexts source={store} state={state} actions={actions}>{children}</HAContexts>;
}

function ReadyHA({ world, children }: { world: HAWorld; children: ReactNode }) {
  const { state, actions } = world;
  const source = useMemo<StateSource>(() => ({ onChange: () => () => {}, getState: () => state }), [state]);
  return <HAContexts source={source} state={state} actions={actions}>{children}</HAContexts>;
}

function HAContexts({ source, state, actions, children }: {
  source: StateSource; state: EntityStoreState; actions: HAActions; children: ReactNode;
}) {
  const value = useMemo<HAStateContextType>(
    () => ({ ...state, ...actions, connected: state.connection === "connected" }),
    [state, actions],
  );

  return (
    <HAStoreContext.Provider value={source}>
      <HAActionsContext.Provider value={actions}>
        <HAStateContext.Provider value={value}>{children}</HAStateContext.Provider>
      </HAActionsContext.Provider>
    </HAStoreContext.Provider>
  );
}

export function useHA(): HAStateContextType {
  const ctx = useContext(HAStateContext);
  if (!ctx) throw new Error("useHA must be used within HAStateProvider");
  return ctx;
}

/** The store's handles alone (HAActions): a reader that only sends or subscribes never renders again on a push. */
export function useHAActions(): HAActions {
  const ctx = useContext(HAActionsContext);
  if (!ctx) throw new Error("useHAActions must be used within HAStateProvider");
  return ctx;
}

/** One piece of the store's state, read where it is needed: the reader renders again only when `select` gives
 *  something else (by reference), never at every push. `select` must hand back what the state holds, not build it. */
export function useHASelect<T>(select: (state: EntityStoreState) => T): T {
  const store = useContext(HAStoreContext);
  if (!store) throw new Error("useHASelect must be used within HAStateProvider");
  const read = () => select(store.getState());
  return useSyncExternalStore(store.onChange, read, read);
}

/** The villa system's own config (its name, location, units): null until it answers. */
export function useHAConfig(): HAConfig | null {
  return useHASelect((s) => s.haConfig);
}
