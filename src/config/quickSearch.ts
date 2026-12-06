// src/config/quickSearch.ts
// What the Search window lists, typed or not (owner-approved review P3-03, 2026-11-21): the rooms to fly to, the
// devices this profile may switch, the scenes it may run. Pure: tests/oracles/quick_search.mjs drives it by value.
//
// ⚠️ NEVER A SIREN (CLAUDE.md: the siren needs a person's own press made for that sounding): no siren is listed, nor a
// scene that sets one (runnableScenes); a siren is sounded from its camera's own button, which asks.
// ⚠️ THE SCENES IT IS HANDED ARE ALREADY THIS PROFILE'S (haScenes.runnableScenes, applied once in Dashboard for every
// list of scenes): it only matches them against the words.

import { deviceSearchTexts, matchesQuery, type SearchSource } from "./deviceRecord";
import type { HaSceneInfo } from "./haScenes";
import type { TeleportPoint } from "@/types/scene.types";
import { isDomain } from "@/utils/entityDomain";

/** How many devices a search lists at most: a word that matches half the villa says to type another. */
export const SEARCH_DEVICE_LIMIT = 30;

export interface QuickSearchSource {
  /** The devices this profile's lists cover (VillaModel.accessFor: `has`). */
  devices: readonly string[];
  /** Whether this profile may switch it (auth/deviceAccess: `controls`). */
  mayControl: (entityId: string) => boolean;
  /** What a device is found by (useDeviceSearch). */
  src: SearchSource;
  /** The rooms with a viewpoint (the Rooms window's). */
  rooms: readonly TeleportPoint[];
  /** The scenes this profile may run (haScenes.runnableScenes). */
  scenes: readonly HaSceneInfo[];
}

export interface QuickSearchResult {
  rooms: TeleportPoint[];
  devices: string[];
  scenes: HaSceneInfo[];
}

const isSiren = (id: string) => isDomain(id, "siren");

/** What a search lists. ⚠️ AN EMPTY BOX SUGGESTS (owner, 2026-12-06: it was blank until typing): every scene this
 *  profile may run and every room, no device; typing narrows them. */
export function quickSearch(query: string, s: QuickSearchSource): QuickSearchResult {
  if (!query.trim()) return { rooms: [...s.rooms], devices: [], scenes: [...s.scenes] };
  const switchable = (id: string) => !isSiren(id) && s.mayControl(id);
  const rooms = s.rooms.filter((r) => matchesQuery(query, r.name));
  const devices = s.devices
    .filter((id) => switchable(id) && matchesQuery(query, ...deviceSearchTexts(id, s.src)))
    .slice(0, SEARCH_DEVICE_LIMIT);
  const scenes = s.scenes.filter((sc) => matchesQuery(query, sc.name, ...sc.rooms));
  return { rooms, devices, scenes };
}
