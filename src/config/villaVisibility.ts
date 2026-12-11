// src/config/villaVisibility.ts
// "Which devices is this" — the sets every Dashboard surface reads,
// decided ONCE (2.496.226): the entities a profile can see, and the room and family lists over what is on the map
// (config/onTheMap, the one answer the villa model builds). Before, the Dashboard derived the on-map set itself, the
// summary bar rebuilt the visible entities the villa model already had, and the Cockpit's attention hook wrote its own
// "may this profile see it".

import type { EntityMapping } from "@/types/scene.types";
import type { HassEntity } from "@/types/ha.types";
import type { DeviceAccess } from "@/auth/deviceAccess";
import { mappingForEntityId } from "./EntityMap";
import { CATEGORY_ORDER, effectiveCategory, subjectOf } from "./EntityCategories";
import { roomKey } from "./roomKey";
import type { Category } from "@/types/scene.types";

interface IdSet { has(id: string): boolean }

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
  /** What this profile may see of each device: the one answer (VillaModel.accessFor). */
  access: Pick<DeviceAccess, "sees">;
  entityMap: Record<string, EntityMapping>; entities: Record<string, HassEntity>;
  /** What is placed on the map, each by itself (config/onTheMap `placed`, VillaModel.placedIds): switched off in
   *  Settings, hidden in the villa's system or removed, a device is in none of the lists. */
  placed: ReadonlySet<string>;
  /** Folded by the owner into another device's badge (deviceGroups.groupMemberIds): no badge of its own
   *  (EntityVisuals), so no row of its own. */
  grouped: IdSet;
}

/** The villa's devices a profile's list may show, among them the `wanted` ones: the one rule under a category's list
 *  and a room's (below). */
function listMembers(ctx: ListSource, wanted: (id: string, mapping: EntityMapping) => boolean): string[] {
  // ⚠️ ON THE MAP HAS ONE ANSWER (architecture review, 2026-12-07, item 1; owner 2026-12-06: "I don't want any
  // exceptions"): this list kept filters of its own (switched off, hidden, removed) over the Settings rows alone, so a
  // 3D object named after a device with no row had a badge and a room chip count, and no line in its room's list nor
  // its family's. It walks what is placed (config/onTheMap) now: a thing is on all of them or on none.
  const out: string[] = [];
  for (const id of ctx.placed) {
    // ⚠️ EACH BADGE IS A ROW, NEVER ITS DEVICE'S (owner, 2026-12-06: "I don't want any exceptions: this rule shall be
    // the generic one for all devices"): what the owner placed is listed by itself, in a room's list and a family's
    // alike — two lamps on one wall switch are two rows. Only what has no badge of its own (the owner's group member)
    // is left to its device. One device, one window still: a row's window lists its device's readings.
    if (ctx.grouped.has(id)) continue;
    // drawn as the map draws it: its row, else what its name says (EntityMap.resolveMesh)
    const mapping = mappingForEntityId(id, ctx.entityMap);
    if (!mapping || !ctx.access.sees(id, mapping.type)) continue;
    if (wanted(id, mapping)) out.push(id);
  }
  return out;
}

/**
 * The devices a profile's CATEGORY list shows (a category icon held, or its line in "Map colours & keys"): every
 * device placed on the map in that category the profile may see — a diagnostic one too, when the owner placed it (a
 * UniFi AP's diagnostic "State" sensor someone bound to a 3D object stays; an orphan signal sensor nobody placed is on
 * no list). Lived inline in the Dashboard, held to SummaryGroupPanel's own rules by a comment (2.496.229).
 */
export function categoryMembers(category: Category, ctx: ListSource): string[] {
  return listMembers(ctx, (id, mapping) => effectiveCategory(subjectOf(id, mapping, ctx.entities[id])) === category);
}

/**
 * The families with at least one device a profile's list shows (categoryMembers, picked families included), in the
 * top bar's order — the family buttons it draws (owner, 2026-11-14: a family with nothing in it has no button). Null
 * until the villa has been read whole (EntityStoreState.villaRead): no button meanwhile.
 * ⚠️ EVERY FAMILY WHILE LOADING WAS A HALF STATE (owner, 2026-12-11: a friend's iPhone on 4G showed the empty Others
 * family, "the display shall be handled fully and consistently for all profiles").
 */
export function occupiedCategories(ctx: ListSource, loaded: boolean): ReadonlySet<Category> | null {
  if (!loaded) return null;
  return new Set(CATEGORY_ORDER.filter((c) => categoryMembers(c, ctx).length > 0));
}

/** The devices of one room a profile's list shows, as the Rooms window opens it: the ones placed on the map there,
 *  which is what the room's chip stands for. `roomOf`: where a device resolved (devicePlace.deviceRoom). */
export function roomMembers(room: string, ctx: ListSource & { roomOf: (id: string) => string }): string[] {
  const key = roomKey(room);
  // ⚠️ A ROOM HOLDS WHAT IS IN IT, EACH THING ON THE MAP BY ITSELF (owner, 2026-12-06: "consider the room for which an
  // entity has been defined … everywhere and consistently … no exceptions"): the room's list is its badges (listMembers),
  // each in the room it resolved to (devicePlace.resolveRooms, per entity) — a two-gang wall switch with a light in the
  // Gym Room and one outdoors lists the Gym Room's light there.
  return listMembers(ctx, (id) => roomKey(ctx.roomOf(id)) === key);
}
