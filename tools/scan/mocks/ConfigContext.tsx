import { useSyncExternalStore } from "react";
import { DEFAULT_CONFIG } from "@/config/AppConfig";
// The settings for the scan (globalThis.__CONFIG, __ROOMS from scan.tsx). It holds edits: update() applies a patch and every
// reader re-renders, so a change made in a window (a switch, Smaller/Bigger) shows its result on screen.
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const update = (edit: any) => {
  const patch = typeof edit === "function" ? edit(value.config) : edit;
  value = { ...value, config: { ...value.config, ...patch } };
  emit();
};
const setResolvedRooms = (r: any) => {
  const next = typeof r === "function" ? r(value.resolvedRooms) : r;
  if (JSON.stringify(next) === JSON.stringify(value.resolvedRooms)) return;
  value = { ...value, resolvedRooms: next }; emit();
};
let value: any = { config: { ...DEFAULT_CONFIG, teleportPoints: [], ...((globalThis as any).__CONFIG ?? {}) }, update, editByDialog: update,
  onDialogEdit: () => () => {}, mergeRemote: () => {}, onRemoteChange: () => () => {},
  resolvedRooms: (globalThis as any).__ROOMS ?? {}, setResolvedRooms, reset: () => {},
  saveProblem: null, setSaveProblem: () => {}, storeProblem: null, setStoreProblem: () => {} };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function useConfig(): any { return useSyncExternalStore(subscribe, () => value); }
export function ConfigProvider({ children }: any) { return children; }
export function DialogEdits({ children }: any) { return children; }
