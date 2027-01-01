// src/config/haScenes.ts
// Reads Home Assistant's OWN scene.* entities live — replaces the kiosk's
// former scenes.ts (a whole-villa state-snapshot system stored in the
// add-on's own /data, authored from Settings). That duplicated HA's own
// Scene Editor with a second, disconnected place to define "Movie Night".
//
// A scene entity's `attributes.entity_id` is HA's own list of every entity
// that scene touches — already delivered on the exact same get_states/
// state_changed stream this app already subscribes to. Cross-referencing
// those ids against ConfigContext's resolvedRooms is enough to know which
// room(s) a scene is "about", so this is a PURE derivation with no storage of
// its own: nothing here can drift from HA, because there is nothing to keep
// in sync — every read reflects whatever HA currently has, including a scene
// added, edited or deleted in HA's own editor a moment ago.

import { displayLabelFor } from "./EntityMap";
import { roomKey } from "@/config/roomKey";
import { deviceRoom } from "@/config/devicePlace";
import type { HassEntity } from "@/types/ha.types";
import { countOf } from "@/utils/countOf";
import { isDomain } from "@/utils/entityDomain";

export interface HaSceneInfo {
  entityId: string;
  name: string;
  /** Every entity this scene sets — HA's own attributes.entity_id. */
  memberEntityIds: string[];
  /** Resolved rooms (ConfigContext's resolvedRooms) at least one member
   *  entity belongs to, deduped and in first-seen order. Empty for a scene
   *  whose members have no room resolved yet, or that touches entities
   *  outside this villa's model entirely (e.g. a scene that only sets an
   *  input_boolean helper). */
  rooms: string[];
}

/** Derive every live, visible HA scene — see the module docstring for why
 *  this needs no storage/context of its own. `suppressedEntityIds` is the
 *  same hidden/diagnostic filter every other auto-populated list in this app
 *  already respects. */
export function deriveHaScenes(
  entities: Record<string, HassEntity>,
  suppressedEntityIds: ReadonlySet<string>,
  resolvedRooms: Record<string, string>,
): HaSceneInfo[] {
  const out: HaSceneInfo[] = [];
  for (const [entityId, e] of Object.entries(entities)) {
    if (!isDomain(entityId, "scene") || suppressedEntityIds.has(entityId)) continue;
    const raw = e.attributes.entity_id;
    const memberEntityIds = Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
    const rooms: string[] = [];
    const seen = new Set<string>();
    for (const id of memberEntityIds) {
      const room = deviceRoom(resolvedRooms, id);
      if (room && !seen.has(room)) { seen.add(room); rooms.push(room); }
    }
    out.push({
      entityId,
      // displayLabelFor, not `friendly_name || prettify` — the two are NOT the
      // same. Some integrations default friendly_name to the bare object_id
      // verbatim, and the raw `||` accepts that string as a name, so a scene HA
      // calls `movie_night` reached the kiosk as "movie_night" instead of
      // "Movie Night". `looksLikeRawSlug` is the guard that exists for exactly
      // that, and this site had reimplemented the fallback without it.
      //
      // No stored label to pass: a scene is read live from HA and never
      // authored here (see this file's header), so it has no entityMap entry.
      name: displayLabelFor(entityId, undefined, e.attributes.friendly_name),
      memberEntityIds,
      rooms,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The scenes this profile may run: THE one rule every list of scenes reads (the bar's Scene menu, Search, a room's
 *  "Scenes for this room"), applied once in Dashboard. A scene is runnable when it sets a device this profile's lists
 *  name (`listed`) and may switch (`mayControl`), and sets no siren.
 *  ⚠️ NEVER A SIREN (CLAUDE.md: the siren needs a person's own press made for that sounding): a scene that sets one is
 *  never offered; a siren is sounded from its camera's own button, which asks.
 *  ⚠️ ONE RULE, THREE LISTS (owner, 2026-12-06): it lived in Search alone, so the Scene menu and a room's list offered
 *  a Guest scenes Search did not, and one that only presses a helper (an automation's start) or sounds a siren. */
export function runnableScenes(scenes: readonly HaSceneInfo[], s: {
  listed: { has(id: string): boolean };
  mayControl: (entityId: string) => boolean;
}): HaSceneInfo[] {
  return scenes.filter((sc) =>
    !sc.memberEntityIds.some(isSiren)
    && sc.memberEntityIds.some((id) => s.listed.has(id) && s.mayControl(id)));
}

const isSiren = (id: string) => isDomain(id, "siren");

/** Scenes relevant to one room — any scene touching at least one entity
 *  mapped to it. Case/whitespace-insensitive, matching every other room-name
 *  comparison in this app. */
export function scenesForRoom(scenes: HaSceneInfo[], room: string): HaSceneInfo[] {
  const key = roomKey(room);
  return scenes.filter((s) => s.rooms.some((r) => roomKey(r) === key));
}


/** What running this scene will do, in the owner's terms.
 *
 *  ⚠️ DERIVED FROM THE SCENE'S OWN MEMBERS, never a fixed sentence. A scene
 *  that sets two lamps and one that sets the whole ground floor are different
 *  decisions, and a message that read the same for both would train people to
 *  confirm without reading — which is worse than not asking.
 *
 *  ⚠️ AND IT NAMES ROOMS, NOT ENTITIES. `memberEntityIds` are Home Assistant's
 *  ids; the rooms are what a person recognises, and `HaSceneInfo` has already
 *  resolved them. A scene whose members resolve to no room falls back to the
 *  count alone rather than inventing a place. */
export function sceneMessage(info: HaSceneInfo): string {
  const n = info.memberEntityIds.length;
  const devices = countOf(n, "device");
  const rooms = info.rooms;
  if (n === 0) return "This scene contains no settings. Running it has no effect.";
  if (rooms.length === 0) return `This scene sets ${devices} simultaneously. The action cannot be undone.`;
  if (rooms.length === 1) return `This scene sets ${devices} in ${rooms[0]}. The action cannot be undone.`;
  return `This scene sets ${devices} across ${rooms.length} rooms `
    + `(${rooms.join(", ")}). The action cannot be undone.`;
}
