// src/utils/deviceBadge.ts
// THE BADGE A DEVICE WEARS ON THE MAP, as a value: whose badge it is (a linked entity placed on its own wears its
// device's), its category, whether the map draws it, and what its picture is baked from (category, pictogram, face,
// corner mark, bottom-right pill, badge colour). The 3D villa (EntityVisuals) and the villa pictures (PictureView) ask
// it alike; each adds only its own frame and size to badgeImage. Pure: no Babylon, no React (the pictures' device never
// downloads the 3D engine). tests/oracles/device_badge.mjs drives it.
//
// ⚠️ THE PICTURES REBUILT THIS BY HAND (architecture review, 2026-12-04): the same chain, copied, the colour fallback
// included, and two copies drift apart. Whether the map DRAWS a badge is not decided here: it is auth/deviceAccess's one
// answer (mapShows), over the subject this file names (architecture review round 3, 2026-12-06).

import type { HassEntity } from "@/types/ha.types";
import type { Category, EntityType } from "@/types/scene.types";
import { effectiveCategory, subjectOf, type DeviceSurfaceState } from "@/config/EntityCategories";
import { iconKeyFor } from "@/babylon/badgeIconKeys";
import {
  badgeOwnerOf, deviceLook, type BadgeMark, type LinkPill, type LookSource,
} from "@/utils/deviceActivity";

/** Whose badge a device wears: its id, how it is drawn, its live state and its badge colour. */
export interface BadgeSubject {
  id: string;
  type: EntityType;
  entity: HassEntity | undefined;
  color: string | undefined;
}

/** How the badge's own entity is drawn and stands now; by default the look source's (the map passes its mesh's
 *  mapping and the state it is painting). */
export interface Own { type?: EntityType; entity?: HassEntity | undefined }

/** What whose-badge reads of a look source: states, drawn types and the entity map (auth/deviceAccess builds one from
 *  the villa's states alone). */
export interface SubjectSource {
  state: LookSource["state"];
  typeOf: LookSource["typeOf"];
  config: { entityMap: LookSource["config"]["entityMap"] };
}

/**
 * Whose badge `entityId` wears: the device it is the LINKED entity of (deviceActivity.badgeOwnerOf: a pump's relay
 * placed on the map on its own draws the pump's pictogram, category and colour), else itself (owner, 2026-10-22: badge
 * proposal 2). The colour is the owner's, else the entity's own.
 */
export function badgeSubject(
  entityId: string, source: SubjectSource, own: Own = {},
  /** Whose badge it is, when the caller already knows (deviceAccess indexes the links once). */
  owner = badgeOwnerOf(entityId, source.config.entityMap),
): BadgeSubject {
  const map = source.config.entityMap;
  const type = own.type ?? source.typeOf(entityId);
  const entity = "entity" in own ? own.entity : source.state(entityId);
  const color = map[entityId]?.badgeColor;
  if (owner === entityId) return { id: entityId, type, entity, color };
  return { id: owner, type: source.typeOf(owner), entity: source.state(owner), color: map[owner]?.badgeColor ?? color };
}

/** The badge's category (the map filter's, a profile's families): its subject's. */
export function subjectCategory(s: BadgeSubject, entityMap: SubjectSource["config"]["entityMap"]): Category {
  return effectiveCategory(subjectOf(s.id, entityMap[s.id], s.entity, s.type));
}

/** What badgeImage bakes for a badge; the caller adds its frame (ring, inset) and size. */
export interface BadgeBake {
  category: Category;
  iconKey: string;
  /** The face: what the device does (its own entity's, never the subject's). */
  state: DeviceSurfaceState;
  mark: BadgeMark | null;
  linkPill: LinkPill;
  color: string | undefined;
}

export interface DeviceBadge {
  subject: BadgeSubject;
  bake: BadgeBake;
}

/** The badge `entityId` wears now: its subject, and its picture's facts (the face, mark and pill are its own look,
 *  deviceActivity.deviceLook; the category, pictogram and colour its subject's). */
export function deviceBadge(entityId: string, source: LookSource, own: Own = {}): DeviceBadge {
  const subject = badgeSubject(entityId, source, own);
  const category = subjectCategory(subject, source.config.entityMap);
  const { face, mark, linkPill } = deviceLook(entityId, source);
  return {
    subject,
    bake: { category, iconKey: iconKeyFor(subject.type, subject.entity), state: face, mark, linkPill, color: subject.color },
  };
}
