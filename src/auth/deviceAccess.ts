// src/auth/deviceAccess.ts
// ONE ANSWER TO "MAY THIS PROFILE SEE / USE THIS DEVICE?" — what a profile may do with a device: see it (listed and
// counted), see it on the map now (the family filter included), switch it, watch it (a camera), open its window. Every
// tile, list, badge (the 3D map and the pictures), tap, glow, Search and camera list asks it. Pure: no React, no
// Babylon; the villa model hands it out per profile (VillaModel.accessFor), the 3D map asks `admits` with the
// allowance its role-filtered config holds (permissions.filterConfigForRole), so both read one rule.
//
// ⚠️ SEVEN ANSWERS, EACH SURFACE ITS OWN (architecture review round 3, 2026-12-06): the map hid a profile's denied
// families and judged a badge by its badge's owner; the pictures asked panelMapping (the entity's own mapping) and then
// the badge's family; the bottom bar's tiles asked the family alone (a guest's tile could count a device its window
// refused, the mistake ae42cc3ab fixed for the Cameras tile); Search asked mayControlDevice, the camera list
// mayWatchCamera, the lists listedDevices + isMappingAllowed. Each took other inputs, so they could disagree.
//
// THE SUBJECT: a device is judged as its BADGE stands for it — the device it is the linked entity of
// (deviceActivity.badgeOwnerOf: a camera's detection switch placed on its own wears the camera's badge), drawn as that
// device is drawn, in that device's family — and by its own drawn type and domain as well. Why the badge: it is what a
// person sees and taps, the one place a device's family is already shown; judging the list by another subject let a
// guest open, from a list, the switch whose badge (a camera's) the map refused it. Where no badge exists (a device not
// on the map) the badge rule falls back to the device itself: its stored mapping, else its domain's type.

import type { Category, EntityMapping, EntityType } from "@/types/scene.types";
import type { HassEntity } from "@/types/ha.types";
import type { Role } from "./roles";
import { allowanceOf, hasCapability, isCategoryAllowed, isTypeAllowed, type Allowance } from "./permissions";
import { deviceTypeOf, isDeniedDomain, mappingForEntityId } from "@/config/EntityMap";
import { badgeSubject, subjectCategory, type Own, type SubjectSource } from "@/utils/deviceBadge";
import { lookMarks, onOrInTrouble, type DeviceMarks, type LookSource } from "@/utils/deviceActivity";
import type { OnTheMap } from "@/config/onTheMap";

interface IdSet { has(id: string): boolean }

/** A device as the rule judges it: whose badge it wears (`owner`, itself when it is no linked entity), how that
 *  device is drawn (`type`), how this one is (`ownType`), and the badge's family. */
export interface AccessSubject {
  owner: string;
  type: EntityType;
  ownType: EntityType;
  category: Category;
}

/** `id` as the rule judges it (the header's subject), from a look source (the map's, the pictures') or deviceAccess's
 *  own. `owner`: whose badge, when the caller indexed the links already. */
export function accessSubject(id: string, source: SubjectSource, own: Own = {}, owner?: string): AccessSubject {
  const s = owner === undefined ? badgeSubject(id, source, own) : badgeSubject(id, source, own, owner);
  return { owner: s.id, type: s.type, ownType: own.type ?? source.typeOf(id), category: subjectCategory(s, source.config.entityMap) };
}

/** THE RULE: may a device be shown under this allowance (a profile's, the map filter folded in or not). Neither its
 *  own drawn type nor its badge's is denied, nor its domain or its badge's (a siren, for a profile that may not sound
 *  one), and its badge's family is not hidden. */
export function admits(allowed: Allowance, id: string, s: AccessSubject): boolean {
  const denied = allowed.deniedTypes;
  if (denied.includes(s.ownType) || denied.includes(s.type)) return false;
  if (isDeniedDomain(id, denied) || isDeniedDomain(s.owner, denied)) return false;
  return !allowed.hiddenCategories.includes(s.category);
}

/** What the map shows now: the profile's allowance with the family filter folded in, and "Only on". */
export interface MapFilter extends Allowance {
  /** ⚠️ ONLY ON (owner, 2026-12-06: "an 'Only On' icon that will allow to only display entities on the MAP view that
   *  are ON … to quickly see only the devices/entities that are currently ON at home"): only the badges of devices on
   *  now, or whose linked entity is (the badge lit or its dot filled, what "N lights on" counts), and those in trouble:
   *  an alarm, a critical device silent (owner, 2026-12-30), an open fault's "!" and lost contact's "?" (owner, 2026-12-31). One answer: deviceActivity.onOrInTrouble. AppConfig.onlyOn,
   *  this device's. */
  onlyOn?: boolean;
}

/** Does the map (3D or pictures) draw this device's badge now: the rule, placed on the map (`placed`: config/onTheMap,
 *  switched on and not hidden in the villa's system among it), and, while Only on is pressed, on or in trouble. Its room
 *  chip counts it by the same answer.
 *  ⚠️ IT ASKED "NOT HIDDEN" ALONE (deviceActivity.drawsBadge, architecture review 2026-12-07 item 1): a row switched
 *  off in Settings kept its badge on the villa pictures, whose places were taken before. */
export function mapShows(id: string, s: AccessSubject, allowed: MapFilter, source: LookSource, placed: IdSet): boolean {
  return placed.has(id) && admits(allowed, id, s) && (!allowed.onlyOn || onOrInTrouble(id, source));
}

/** Only on pressed and not one of the map's devices this profile sees is on or in trouble (`mapped`: the devices placed on the
 *  map, VillaModel.placedIds; none yet while the map loads, which says nothing): the map shows no badge, and a notice
 *  says why (owner, 2026-12-06: "Nothing is on right now"). A family hidden in the bar is left out of the question: a
 *  light on with Lights hidden is still something on, and the bar shows Lights hidden. `source`: each device as its
 *  badge is drawn (its entity map: without it a switch placed as a light was asked as a switch). */
export function nothingOnShown(
  onlyOn: boolean, mapped: Iterable<string>, access: Pick<DeviceAccess, "sees">, source: LookSource,
): boolean {
  if (!onlyOn) return false;
  let any = false;
  for (const id of mapped) {
    any = true;
    if (access.sees(id) && onOrInTrouble(id, source)) return false;
  }
  return any;
}

/** What one profile may do with each device. `drawnType`: how the asking surface draws it (a mesh's resolved mapping,
 *  a window's mapping); by default its stored type, else its domain's. */
export interface DeviceAccess {
  readonly role: Role | null;
  /** Its family, as its badge has it (the subject's). */
  category(id: string): Category;
  /** May SEE it at all — the role table over its subject (families, types, guarded domains), before the map filter. */
  sees(id: string, drawnType?: EntityType): boolean;
  /** LISTED AND COUNTED (a tile, a list, Search, the Cockpit): it sees it, and its lists cover it — a profile without
   *  `listUnmappedDevices` (a guest) lists only what is on the map (config/onTheMap `mapped`). `has` makes the answer
   *  an id set. */
  has(id: string): boolean;
  /** Drawn ON THE MAP NOW (3D or pictures): placed on the map (config/onTheMap), it sees it, its family is not filtered
   *  off, and it is on or in trouble while Only on is pressed. The 3D map asks the same rule (mapShows). */
  onMap(id: string, drawnType?: EntityType): boolean;
  /** May SWITCH it: sees it, and controls devices at all. */
  controls(id: string): boolean;
  /** May WATCH it as a camera: sees it, and is not denied cameras (a picture placed as one is watched as a camera). */
  watches(id: string): boolean;
  /** The mapping whose window opens for it, or null. `control`: opened from the map, an action (a tap may switch it),
   *  so it needs controlEntities too; from a tile or a list, to look. */
  panel(id: string, opts: { control: boolean }): EntityMapping | null;
  /** May it see this family at all (its filter button, the tips that name it). */
  family(category: Category): boolean;
}

export interface AccessInput {
  role: Role | null;
  entityMap: Record<string, EntityMapping>;
  entities: Readonly<Record<string, HassEntity | undefined>>;
  /** What is on the map: the one answer (config/onTheMap, VillaModel.onTheMap). */
  map: OnTheMap;
  /** The map filter now (AppConfig.hiddenCategories). */
  filter?: readonly Category[];
  /** Only on, pressed (AppConfig.onlyOn): the map shows only what is on or in trouble. */
  onlyOn?: boolean;
  /** The map's marks (VillaModel `marks`), from which it knows a badge in trouble: the ones the badges are drawn with. */
  marks: DeviceMarks;
}

export function deviceAccess(input: AccessInput): DeviceAccess {
  const { role, entityMap, entities, map, filter = [], onlyOn = false, marks } = input;
  // whose badge each linked entity wears, indexed once (badgeOwnerOf reads the whole map per call): the first device
  // naming it, the order badgeOwnerOf reads
  const owners = new Map<string, string>();
  for (const [id, m] of Object.entries(entityMap)) {
    const link = m.linkedEntityId;
    if (link && link !== id && !owners.has(link)) owners.set(link, id);
  }
  const source: SubjectSource = {
    state: (id) => entities[id], typeOf: (id) => deviceTypeOf(id, null, entityMap[id]), config: { entityMap },
  };
  const cache = new Map<string, AccessSubject>();
  const subject = (id: string, drawnType?: EntityType): AccessSubject => {
    const own = drawnType ? { type: drawnType } : {};
    if (drawnType) return accessSubject(id, source, own, owners.get(id) ?? id);
    let s = cache.get(id);
    if (!s) cache.set(id, s = accessSubject(id, source, own, owners.get(id) ?? id));
    return s;
  };
  const roleAllowed = role ? allowanceOf(role) : null;
  const mapAllowed: MapFilter | null = role ? { ...allowanceOf(role, filter), onlyOn } : null;
  const listsAll = !!role && hasCapability(role, "listUnmappedDevices");
  const controlsAny = !!role && hasCapability(role, "controlEntities");
  const sees = (id: string, drawnType?: EntityType) => !!roleAllowed && admits(roleAllowed, id, subject(id, drawnType));
  return {
    role,
    category: (id) => subject(id).category,
    sees,
    has: (id) => sees(id) && (listsAll || map.mapped.has(id)),
    onMap: (id, drawnType) => !!mapAllowed
      && mapShows(id, subject(id, drawnType), mapAllowed, {
        state: (e) => entities[e],
        // drawn as the asking surface draws it, as its badge is
        typeOf: (e) => deviceTypeOf(e, e === id && drawnType ? { type: drawnType } : null, entityMap[e]),
        config: { entityMap, ...lookMarks(marks) },
      }, map.placed),
    controls: (id) => controlsAny && sees(id),
    watches: (id) => !!role && isTypeAllowed(role, "camera") && sees(id),
    panel: (id, { control }) => {
      const mapping = mappingForEntityId(id, entityMap);
      if (!mapping || !role || (control && !controlsAny)) return null;
      return sees(id, mapping.type) ? mapping : null;
    },
    family: (c) => !!role && isCategoryAllowed(role, c),
  };
}
