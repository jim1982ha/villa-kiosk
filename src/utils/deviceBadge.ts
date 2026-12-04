// src/utils/deviceBadge.ts
// THE BADGE A DEVICE WEARS ON THE MAP, as a value: whose badge it is (a linked entity placed on its own wears its
// device's), its category, whether the map draws it, and what its picture is baked from (category, pictogram, face,
// corner mark, bottom-right pill, badge colour). The 3D villa (EntityVisuals) and the villa pictures (PictureView) ask
// it alike; each adds only its own frame and size to badgeImage. Pure: no Babylon, no React (the pictures' device never
// downloads the 3D engine). tests/oracles/device_badge.mjs drives it.
//
// ⚠️ THE PICTURES REBUILT THIS BY HAND (architecture review, 2026-12-04): the same chain, copied, the colour fallback
// included, and two copies drift apart.

import type { HassEntity } from "@/types/ha.types";
import type { Category, EntityType } from "@/types/scene.types";
import { effectiveCategory, subjectOf, type DeviceSurfaceState } from "@/config/EntityCategories";
import { iconKeyFor } from "@/babylon/badgeIconKeys";
import {
  badgeOwnerOf, deviceLook, drawsBadge, type BadgeMark, type LinkPill, type LookSource,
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
interface Own { type?: EntityType; entity?: HassEntity | undefined }

/**
 * Whose badge `entityId` wears: the device it is the LINKED entity of (deviceActivity.badgeOwnerOf: a pump's relay
 * placed on the map on its own draws the pump's pictogram, category and colour), else itself (owner, 2026-10-22: badge
 * proposal 2). The colour is the owner's, else the entity's own.
 */
export function badgeSubject(entityId: string, source: LookSource, own: Own = {}): BadgeSubject {
  const map = source.config.entityMap;
  const type = own.type ?? source.typeOf(entityId);
  const entity = "entity" in own ? own.entity : source.state(entityId);
  const color = map[entityId]?.badgeColor;
  const owner = badgeOwnerOf(entityId, map);
  if (owner === entityId) return { id: entityId, type, entity, color };
  return { id: owner, type: source.typeOf(owner), entity: source.state(owner), color: map[owner]?.badgeColor ?? color };
}

/** The badge's category (the map filter's, hiddenCategories'): its subject's. */
export function badgeCategory(entityId: string, source: LookSource, own: Own = {}): Category {
  const s = badgeSubject(entityId, source, own);
  return effectiveCategory(subjectOf(s.id, source.config.entityMap[s.id], s.entity, s.type));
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
  const category = effectiveCategory(subjectOf(subject.id, source.config.entityMap[subject.id], subject.entity, subject.type));
  const { face, mark, linkPill } = deviceLook(entityId, source);
  return {
    subject,
    bake: { category, iconKey: iconKeyFor(subject.type, subject.entity), state: face, mark, linkPill, color: subject.color },
  };
}

/** Does the map draw this badge at all? Not for a device hidden in the villa's system (deviceActivity.drawsBadge), nor
 *  for one whose category is hidden (the map filter, and a profile's denied categories folded into it). */
export function badgeShown(entityId: string, category: Category, source: LookSource, hidden: readonly Category[]): boolean {
  return !hidden.includes(category) && drawsBadge(entityId, source);
}
