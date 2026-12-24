import { useSyncExternalStore } from "react";
// The villa's system for the scan: entities, areas and devices from scan.tsx (globalThis.__ENTITIES, __AREAS, __DEVICES),
// reactive: window.__setEntity(id, state, attrs?) changes one entity as a state_changed event would. A service call
// never answers (nothing is sent anywhere); a light's on/off is applied at once so a toggle shows its result.
const listeners = new Set<() => void>();
const streams = new Set<(e: any) => void>();
const setEntity = (id: string, state: string, attributes?: Record<string, unknown>) => {
  const prev = value.entities[id] ?? { entity_id: id, attributes: {}, context: { id: "x", parent_id: null, user_id: null } };
  const next = { ...prev, state, attributes: { ...prev.attributes, ...(attributes ?? {}) }, last_changed: new Date().toISOString(), last_updated: new Date().toISOString() };
  value = { ...value, entities: { ...value.entities, [id]: next } };
  listeners.forEach((l) => l());
  streams.forEach((s) => s(next));
};
(globalThis as any).__setEntity = setEntity;
const callService = function (domain: string, service: string, data: any) {
  const ids = [].concat(data?.entity_id ?? (arguments as any)[3]?.entity_id ?? []);
  if (["turn_on", "turn_off"].includes(service)) ids.forEach((id: string) => setEntity(id, service === "turn_on" ? "on" : "off"));
  return Promise.resolve({});
};
const ws = { sendMessagePromise: async () => [], subscribeMessage: async () => () => {}, callService };
let value: any = { connected: true, connection: "connected",
  haConfig: { location_name: "Example Villa", time_zone: "Etc/UTC", unit_system: { temperature: "°C" }, ...((globalThis as any).__HA_CONFIG ?? {}) },
  entities: (globalThis as any).__ENTITIES ?? {}, ws, callService, serviceError: null,
  entityFloorNumbers: (globalThis as any).__FLOORS ?? {}, entityDeviceIds: (globalThis as any).__DEVICES ?? {}, deviceUnits: {}, deviceTwins: {},
  suppressedEntityIds: new Set(), hiddenInHaEntityIds: new Set(), entityAreas: {}, areas: {}, deviceNames: {},
  entityAreaNames: (globalThis as any).__AREAS ?? {}, connect: async () => {}, setUnavailableByDesign: () => {},
  subscribe: () => () => {},
  subscribeAll: (fn: (e: any) => void) => { streams.add(fn); return () => { streams.delete(fn); }; },
  getEntitiesSnapshot: () => value.entities };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export type HAConfig = any;
export function useHA(): any { return useSyncExternalStore(subscribe, () => value); }
export function useHAActions(): any { return value; }
export function useHASelect<T>(select: (s: any) => T): T { return useSyncExternalStore(subscribe, () => select(value)); }
export function useHAConfig(): any { return value.haConfig; }
export function HAStateProvider({ children }: any) { return children; }
