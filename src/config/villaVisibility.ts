// src/config/villaVisibility.ts
// "Which devices is this" — the sets every Dashboard surface reads,
// decided ONCE (2.496.226). The villa model (VillaModel.tsx) is their only
// caller; before, the Dashboard derived the on-map set itself, the summary
// bar rebuilt the visible entities the villa model already had, and the
// Cockpit's attention hook wrote its own "may this profile see it".

import type { EntityMapping } from "@/types/scene.types";
import type { HassEntity } from "@/types/ha.types";
import type { Role } from "@/auth/roles";
import { deviceAccess } from "@/auth/deviceAccess";
import { CATEGORY_ORDER, effectiveCategory, subjectOf } from "./EntityCategories";
import { roomKey } from "./roomKey";
import type { Category } from "@/types/scene.types";

interface IdSet { has(id: string): boolean }

/**
 * The entities that are ON THE MAP: every entity a 3D object stands for,
 * plus every mapping's linked entity (it has map presence
 * through the device it belongs to) — dismissed ones left out.
 *
 * Dismissed entities (AppConfig.dismissedEntityIds) are removed HERE rather
 * than at each list: this set is what every "is it on the map / does it
 * exist" surface reads (the unavailable-devices list, the room lists,
 * Facility readiness), so filtering once is what makes "Remove" mean the same
 * thing in all of them.
 */
export function effectiveMapped(
  sceneEntityIds: Iterable<string>, entityMap: Record<string, EntityMapping>, dismissed: IdSet,
): Set<string> {
  const out = new Set<string>();
  for (const id of sceneEntityIds) if (!dismissed.has(id)) out.add(id);
  for (const m of Object.values(entityMap)) {
    if (m.linkedEntityId && !dismissed.has(m.linkedEntityId)) out.add(m.linkedEntityId);
  }
  return out;
}

/** The entities a profile can see at all: hidden-in-HA and configuration/
 *  diagnostic ones left out, as HA's own auto-built dashboards do. The same
 *  object back when nothing is suppressed. */
export function visibleEntitiesOf(
  entities: Record<string, HassEntity>, suppressed: { has(id: string): boolean; size: number },
): Record<string, HassEntity> {
  if (suppressed.size === 0) return entities;
  const out: Record<string, HassEntity> = {};
  for (const [id, e] of Object.entries(entities)) if (!suppressed.has(id)) out[id] = e;
  return out;
}

/** What a list of the villa's devices is drawn from (the Dashboard's, as it is now). */
export interface ListSource {
  entityMap: Record<string, EntityMapping>; entities: Record<string, HassEntity>;
  dismissed: IdSet; suppressed: IdSet; mapped: IdSet;
  /** Hidden in the villa's system (VillaDevices.isHidden): never listed, placed on the map or not. */
  isHidden?: (id: string) => boolean;
  /** Folded by the owner into another device's badge (deviceGroups.groupMemberIds): no badge of its own
   *  (EntityVisuals), so no row of its own. */
  grouped: IdSet;
}

/** The villa's devices a profile's list may show, among them the `wanted` ones: the one rule under a category's list
 *  and a room's (below). */
function listMembers(role: Role | null, ctx: ListSource, wanted: (id: string, mapping: EntityMapping) => boolean): string[] {
  if (role === null) return [];
  // what this profile may see of each device: the one answer (auth/deviceAccess)
  const access = deviceAccess({ role, entityMap: ctx.entityMap, entities: ctx.entities });
  return Object.entries(ctx.entityMap)
    .filter(([id, mapping]) => {
      // ⚠️ THE VILLA'S DEVICES, AS THE COUNTS AND THE COCKPIT HAVE THEM (architecture review A, 2026-10-22): this list
      // had filters of its own — a device switched off in Advanced Settings, one hidden in the villa's system but
      // placed on the map, and each member of a device group were listed here and nowhere else.
      if (mapping.disabled) return false;
      if (ctx.isHidden?.(id)) return false;
      // ⚠️ EACH BADGE IS A ROW, NEVER ITS DEVICE'S (owner, 2026-12-06: "I don't want any exceptions: this rule shall be
      // the generic one for all devices"): what the owner placed is listed by itself, in a room's list and a family's
      // alike — two lamps on one wall switch are two rows. Only what has no badge of its own (the owner's group member)
      // is left to its device. One device, one window still: a row's window lists its device's readings.
      if (ctx.grouped.has(id)) return false;
      if (ctx.dismissed.has(id)) return false;
      if (!access.sees(id, mapping.type)) return false;
      return wanted(id, mapping);
    })
    .map(([id]) => id);
}

/**
 * The devices a profile's CATEGORY list shows (a category icon held, or its line in "Map colours & keys"): every
 * mapped device of that category the profile may see, dismissed ones out, and a hidden or
 * diagnostic one only while it is ON THE MAP (a UniFi AP's diagnostic
 * "State" sensor someone bound to a mesh stays; an orphan RSSI sensor does
 * not). Lived inline in the Dashboard, held to SummaryGroupPanel's own rules
 * by a comment (2.496.229).
 */
export function categoryMembers(role: Role | null, category: Category, ctx: ListSource): string[] {
  return listMembers(role, ctx, (id, mapping) =>
    effectiveCategory(subjectOf(id, mapping, ctx.entities[id])) === category
    && (!ctx.suppressed.has(id) || ctx.mapped.has(id)));
}

/**
 * The families with at least one device a profile's list shows (categoryMembers, picked families included), in the
 * top bar's order — the family buttons it draws (owner, 2026-11-14: a family with nothing in it has no button). Null
 * until the villa's states have arrived: nothing is hidden while loading, so the bar never flashes empty.
 */
export function occupiedCategories(role: Role | null, ctx: ListSource, loaded: boolean): ReadonlySet<Category> | null {
  if (!loaded) return null;
  return new Set(CATEGORY_ORDER.filter((c) => categoryMembers(role, c, ctx).length > 0));
}

/** The devices of one room a profile's list shows, as the Rooms window opens it: the ones on the map there, which is
 *  what the room's chip stands for. `roomOf`: where a device resolved (devicePlace.deviceRoom). */
export function roomMembers(
  role: Role | null, room: string, ctx: ListSource & { roomOf: (id: string) => string },
): string[] {
  const key = roomKey(room);
  // ⚠️ A ROOM HOLDS WHAT IS IN IT, EACH THING ON THE MAP BY ITSELF (owner, 2026-12-06: "consider the room for which an
  // entity has been defined … everywhere and consistently … no exceptions"): the room's list is its badges (listMembers),
  // each in the room it resolved to (devicePlace.resolveRooms, per entity) — a two-gang wall switch with a light in the
  // Gym Room and one outdoors lists the Gym Room's light there.
  return listMembers(role, ctx, (id) => ctx.mapped.has(id) && roomKey(ctx.roomOf(id)) === key);
}
