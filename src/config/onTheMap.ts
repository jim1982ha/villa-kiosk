// src/config/onTheMap.ts
// IS IT ON THE MAP: THE one answer. The villa model builds it once (VillaModel.useVillaSets) and every reader takes it
// as a required input: the fold (deviceGroups.deviceFolding, suggestDeviceGroups), a device's parts (devicePartsOf),
// the badge on the 3D map and the pictures (auth/deviceAccess.mapShows), a profile's access (deviceAccess.has), the
// room and family lists (villaVisibility), the camera lists (panelRules.camerasToWatch) and the villa's devices.
//
// ⚠️ FIVE LINES, EACH SURFACE ITS EXCEPTION (architecture review, 2026-12-07, item 1; owner 2026-12-06: "I don't want
// any exceptions: this rule shall be the generic one for all devices"): the villa model's set took the 3D objects,
// the fold a Settings row switched on and shown, the badge "not hidden", the camera lists a row switched on, the lists
// their own filters. So a placed camera hidden in the villa's system had no badge yet stayed in the Cameras tile, and
// a 3D object named after a device with no row had a badge but no line in its room's list nor its family's.
//
// THE RULE. A thing is PLACED when the owner put it on the map — a 3D object of the model stands for it (bound to it,
// or by its name alone: EntityMap.resolveMesh) or a villa picture's badge does, or it has a row in Advanced Settings
// and the villa's system has it (a row it does not have and no object draws is debris: Settings' "Remove N") — and it
// is switched on there and not hidden in the villa's system. ⚠️ Owner, 2026-12-07: "neither" — a placed camera hidden
// in the villa's system is neither on the map nor in the camera lists, like every hidden device. Each placed thing is
// on every surface by itself: its badge, its line in its room's and its family's lists, the camera lists, a device of
// its own in the fold. The entity a placed thing is linked to (EntityMapping.linkedEntityId) is on the map THROUGH it,
// by the same tests: MAPPED (a guest may see it, the "not on the map" lists do not name it). Dismissed ids are out.

import type { EntityMapping } from "@/types/scene.types";

interface IdSet { has(id: string): boolean }

export interface OnTheMap {
  /** Each thing the owner placed, by itself (the rule above), in PLACED_ORDER: the Settings rows' own order, then the
   *  model's objects with no row. */
  placed: ReadonlySet<string>;
  /** The placed things and the entities they are linked to. */
  mapped: ReadonlySet<string>;
}

export interface MapInput {
  /** What the map draws: the 3D model's objects (SceneManager.mappedEntityIds) or the villa pictures' badges, as they
   *  resolve; none while neither is drawn. */
  sceneEntityIds: ReadonlySet<string>;
  entityMap: Record<string, EntityMapping>;
  /** The villa's system has this entity (its states, as the store holds them). */
  inHa: (id: string) => boolean;
  /** Hidden in the villa's system, by anyone (the store's hiddenInHaEntityIds). */
  hidden: IdSet;
  /** Removed by the owner while the villa's system no longer has it (dismissedEntities.dismissedEntitySet). */
  dismissed: IdSet;
}

export function onTheMap(i: MapInput): OnTheMap {
  const shown = (id: string) => !i.entityMap[id]?.disabled && !i.hidden.has(id) && !i.dismissed.has(id);
  const placed = new Set<string>();
  for (const id of Object.keys(i.entityMap)) if ((i.sceneEntityIds.has(id) || i.inHa(id)) && shown(id)) placed.add(id);
  for (const id of i.sceneEntityIds) if (shown(id)) placed.add(id);
  const mapped = new Set(placed);
  for (const id of placed) {
    const link = i.entityMap[id]?.linkedEntityId;
    if (link && shown(link)) mapped.add(link);
  }
  return { placed, mapped };
}

/** The same answer as `before` when nothing in it changed: `before` itself, so what is built on it (the fold, the map's
 *  marks) is not rebuilt on a state push that added or removed nothing. */
export function sameOnTheMap(before: OnTheMap | null, now: OnTheMap): OnTheMap {
  const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
    if (a.size !== b.size) return false;
    const x = [...a], y = [...b];
    return x.every((id, n) => id === y[n]);
  };
  return before && same(before.placed, now.placed) && same(before.mapped, now.mapped) ? before : now;
}
