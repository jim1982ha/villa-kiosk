// src/config/ConfigContext.tsx
// App-wide config state, persisted to localStorage on every change.

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import { type AppConfig, loadConfig, saveConfig } from "./AppConfig";
import { applyConfigChange } from "./configSlice";
import type { ConfigEdit } from "./mappingEdits";
import { applyRemoteChange, type RemoteChange } from "./deviceConfig";
import { resolveEffectiveTheme } from "@/utils/themeTime";
import { beginSpan } from "@/utils/perfSpans";
import { NOT_STORED_LINE } from "@/utils/storeSave";

interface ConfigContextType {
  config: AppConfig;
  /** Apply a patch — or an EDIT (config/mappingEdits.ts), which is computed
   *  from the config React holds at the moment it applies, so two edits in
   *  the same moment both land. An edit that changes nothing re-renders
   *  nothing. */
  update: (patch: Partial<AppConfig> | ConfigEdit) => void;
  /** The same write, made by a dialog's own control (its store's write: config/dialogSettings, never `update`): told
   *  to every open dialog's draft with the config before and after it, what that dialog's Save keeps and Cancel takes
   *  back (configSlice recordEdit). A write through `update` (the 3D model's devices found on load, the sync, the model
   *  upload's rooms) never is. */
  editByDialog: (patch: Partial<AppConfig> | ConfigEdit) => void;
  /** Hear every dialog write (before, after); returns the unsubscribe. */
  onDialogEdit: (listener: (prev: AppConfig, next: AppConfig) => void) => () => void;
  /** A change ANOTHER tablet made, arriving through the shared store (DeviceConfigSync, on a pull and after a push):
   *  told first to every open dialog's draft (hooks/useDraftedSlice), so what Cancel goes back to moves with it, then
   *  applied item by item to the config as it is when the write lands (deviceConfig applyRemoteChange), so an edit
   *  made while the push was out survives. ONE value for both: what the others changed, never a copy of the store. */
  mergeRemote: (change: RemoteChange) => void;
  /** Hear every such change; returns the unsubscribe. */
  onRemoteChange: (listener: (change: RemoteChange) => void) => () => void;
  /** Why the device setup's last save did not reach the store (utils/storeSave saveProblemLine), or null: said where
   *  every save that did not happen is (components/hud/ProblemNotices). Set by DeviceConfigSync. */
  saveProblem: string | null;
  setSaveProblem: (line: string | null) => void;
  /** This device could not store its own settings (utils/storeSave NOT_STORED_LINE), or null: said in the same place,
   *  once while it lasts. */
  storeProblem: string | null;
  setStoreProblem: (line: string | null) => void;
  /** entity_id -> room name, live-computed (HA's own Area assignment, falling
   *  back to GLB geometric detection — see Dashboard.tsx's resolution effect
   *  and config/devicePlace.ts's resolveEntityRoom) rather than stored/edited
   *  config. Deliberately NOT part of AppConfig/persisted: every client
   *  independently computes the same answer from the same HA instance + the
   *  same GLB, so there is nothing to save or sync. Empty until the scene
   *  has loaded and HA's registry data has resolved at least once. */
  resolvedRooms: Record<string, string>;
  /** Pushed by Dashboard.tsx whenever HA's registry data or the scene's
   *  plan-to-world calibration changes. Not for general use — every OTHER
   *  consumer should just read resolvedRooms. */
  setResolvedRooms: (rooms: Record<string, string>) => void;
}

const ConfigContext = createContext<ConfigContextType | null>(null);

/** A villa's config handed whole to the provider instead of this device's stored copy: a check's pretend villa
 *  (tests/consistency/villa.mjs) opens the real app over it. Edits apply as in the app; nothing is stored. */
export interface ConfigWorld { config: AppConfig; resolvedRooms?: Record<string, string> }

/** ⚠️ `world` IS FOR A CHECK THAT OPENS THE WHOLE APP (architecture review round 2, 2026-12-06,
 *  tests/oracles/app_opens.mjs); the app itself never passes one and reads this device's stored config. */
export function ConfigProvider({ children, world }: { children: ReactNode; world?: ConfigWorld }) {
  const [config, setConfig] = useState<AppConfig>(() => world?.config ?? loadConfig());
  const [resolvedRooms, setResolvedRooms] = useState<Record<string, string>>(() => world?.resolvedRooms ?? {});
  const stores = !world;
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const [storeProblem, setStoreProblem] = useState<string | null>(null);
  const storing = useRef({ opening: true, said: false });

  const update = useCallback((change: Partial<AppConfig> | ConfigEdit) => {
    // EVERY patch is completed (defaults, bounds — cheap), so no reader ever
    // sees a missing or out-of-range setting. The MAP MIGRATIONS run only when
    // the patch carries one of the two maps they clean — the seam
    // DeviceConfigSync's pull arrives through: update() fires on every
    // keystroke in Advanced Settings, and they walk the whole entityMap.
    // (configSlice applyConfigChange)
    setConfig((prev) => applyConfigChange(prev, change) ?? prev);
  }, []);

  // ⚠️ A DIALOG'S OWN WRITES ARE TOLD APART FROM EVERY OTHER WRITE (2.496.499): the drafts recorded nothing and compared
  // the config with a copy taken on open, so the devices a newly loaded 3D model adds (written through `update` while
  // Advanced Settings was open) lit Save, and Cancel deleted them on every tablet. Told inside the write, with the
  // config it lands on, so two writes in the same moment are each recorded against the right one.
  const dialogListeners = useRef(new Set<(prev: AppConfig, next: AppConfig) => void>());
  const onDialogEdit = useCallback((listener: (prev: AppConfig, next: AppConfig) => void) => {
    dialogListeners.current.add(listener);
    return () => { dialogListeners.current.delete(listener); };
  }, []);
  const editByDialog = useCallback((change: Partial<AppConfig> | ConfigEdit) => {
    setConfig((prev) => {
      const next = applyConfigChange(prev, change);
      if (!next) return prev;
      for (const listener of dialogListeners.current) listener(prev, next);
      return next;
    });
  }, []);

  const remoteListeners = useRef(new Set<(change: RemoteChange) => void>());
  const onRemoteChange = useCallback((listener: (change: RemoteChange) => void) => {
    remoteListeners.current.add(listener);
    return () => { remoteListeners.current.delete(listener); };
  }, []);
  // The drafts hear it BEFORE the write is queued: both land in the same render, so Save never lights for a moment.
  // The config side is an EDIT, computed from the config React holds when it lands: one queued a moment before stays.
  const mergeRemote = useCallback((change: RemoteChange) => {
    for (const listener of remoteListeners.current) listener(change);
    update((prev) => applyRemoteChange(prev, change));
  }, [update]);

  // ⚠️ NO "replace" NOR "reset" (architecture review B, 2026-10-22): nothing called them, and a reset wired later on the
  // owner's device would have emptied its copy of the shared device setup — DeviceConfigSync would push every device
  // as deleted to every tablet.

  // Persist to localStorage in an effect, AFTER React commits + the browser
  // paints — not inside the state updater above. JSON.stringify + a
  // synchronous localStorage.setItem of the full config (entityMap,
  // meshBindings, teleportPoints, sh3dRooms — all of which grow with a
  // villa's device count) used to run INSIDE setConfig's updater, blocking
  // React's commit on every single edit: clicking a device's "Show" checkbox
  // in Advanced Settings visibly lagged before the checkbox itself flipped.
  // Saving here instead means the checkbox paints first; persistence follows
  // a moment later, imperceptibly.
  useEffect(() => {
    // Instrumented: this is a full JSON.stringify plus a SYNCHRONOUS
    // localStorage write of a document that grows with the villa (entityMap,
    // meshBindings, sh3dRooms), and it runs on every config change. Moving it
    // out of the state updater made it stop blocking React's commit, but it
    // still blocks the main thread when it runs — so it belongs in the set of
    // candidates a freeze record can name. See perfSpans.
    if (!stores) return;   // a ready-made world (a check's) is never stored on the device
    const end = beginSpan("saveConfig");
    const stored = saveConfig(config);
    end();
    // ⚠️ SAID, ONCE WHILE IT LASTS (owner, 2026-11-10: a save that did not happen says so; it was a line in the
    // console). Not for the copy written as the page opens (nothing was changed yet: a private window would open on a
    // warning), and not again at every change after its ✕: the next one that is stored clears it.
    const { opening, said } = storing.current;
    storing.current = { opening: false, said: !stored && (said || !opening) };
    if (stored) setStoreProblem(null);
    else if (!opening && !said) setStoreProblem(NOT_STORED_LINE);
  }, [config, stores]);

  // Reflect the chosen theme onto the document root so the CSS variable
  // blocks (:root[data-theme="dark"/"night"]) take effect. "auto" resolves
  // HERE, not via a CSS media query alone — picking "night" over "dark" needs
  // the real sun position (utils/themeTime.ts), which CSS has no way to
  // express. Re-resolves every few minutes so a kiosk left running overnight
  // crosses into night without anyone touching Settings, and reacts to the
  // OS light/dark switch live — mirrors Dashboard.tsx's own hourly sun.sun
  // fallback for the same "state changes with the clock, not with a render"
  // reason.
  useEffect(() => {
    const apply = () => {
      document.documentElement.setAttribute(
        "data-theme",
        resolveEffectiveTheme(config.theme, config.latitude, config.longitude),
      );
    };
    apply();
    if (config.theme !== "auto") return;
    const id = window.setInterval(apply, 5 * 60 * 1000);
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    media?.addEventListener("change", apply);
    return () => {
      window.clearInterval(id);
      media?.removeEventListener("change", apply);
    };
  }, [config.theme, config.latitude, config.longitude]);

  const value = useMemo(
    () => ({
      config, update, editByDialog, onDialogEdit, mergeRemote, onRemoteChange, saveProblem, setSaveProblem,
      storeProblem, setStoreProblem, resolvedRooms, setResolvedRooms,
    }),
    [config, update, editByDialog, onDialogEdit, mergeRemote, onRemoteChange, saveProblem, storeProblem, resolvedRooms],
  );
  return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>;
}

export function useConfig(): ConfigContextType {
  const ctx = useContext(ConfigContext);
  if (!ctx) throw new Error("useConfig must be used within ConfigProvider");
  return ctx;
}
