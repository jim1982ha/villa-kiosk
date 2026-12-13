// src/components/panels/windowRows.ts
// THE ROWS UNDER A DEVICE WINDOW'S HISTORY, ONE LIST (architecture review, 2026-12-13: "a device window's rows under its
// history: one list"). The device's linked entity and its automation were four optional fields of four shapes (linked,
// linkedSensor, motion, automation), each drawn by name in both frames, the shared range and the page's questions, so
// adding the automation's row touched 14 files (2adc1c1a9) and four commits re-edited the same places to make the rows
// match. This decides once which rows a window has, in what order, and what each is: a band, or a band with its switch
// (its position, its words and its command). Every reader iterates the list (BasePanel's card and video frames,
// HistoryRangeShare, CameraPanel's bar). Pure: tests/oracles/automation_switch.mjs opens windows through it.

import type { EntityMapping } from "@/types/scene.types";
import type { HassEntity } from "@/types/ha.types";
import { labelOf } from "@/config/EntityMap";
import { cameraMotionId } from "@/config/BinarySensorClasses";
import { domainOf } from "@/utils/entityDomain";

/** What a row is to the device, said after its name (owner, 2026-10-21): "Door sensor (linked entity)", "Staircase
 *  motion (motion sensor)", "Pump schedule (automation)". */
export type RowRole = "linked entity" | "motion sensor" | "automation";

/** A row's switch: its position (`isOn`, as just pressed, optimistic), whether its position is known at all (`known`:
 *  not for a lock in motion or a lost entity, devicePower: it cannot be thrown then), where it stands with its device
 *  (deviceHealth.contactOf: the row's word is rowStateWords, "Unavailable" only when LOST), its command
 *  (`toggle`, asked first when it must be: useDeviceCommand) and `pending`: sent, the device not yet moved. */
export interface SwitchState {
  isOn: boolean;
  known: boolean;
  contact: "lost" | "no-value" | "ok";
  toggle: () => void;
  pending: boolean;
}

/** One row: the entity's band under the window's history (LinkedSensorRow), its name and role above it; with a switch
 *  when the window may throw it (left of its band on the card, a button over a video). */
export interface WindowRow {
  entityId: string;
  /** Its name, as every surface says it (labelOf). */
  label: string;
  role: RowRole;
  switch?: SwitchState;
}
export type SwitchRow = WindowRow & { switch: SwitchState };

/** The word a switch row says of its entity (under its name, in its switch's spoken state and its tip over a video):
 *  "Unavailable" only when contact is LOST, "Unknown" when the device answers but this entity has no value (or its
 *  position is not known), else On / Off. ⚠️ UNKNOWN IS NOT LOST CONTACT (owner, 2026-10-18): the row read
 *  "Unavailable" for both. A lock says its bolt, Unlocked / Locked (SwitchFace: a padlock, never On / Off). */
export function rowStateWords(sw: Pick<SwitchState, "isOn" | "known" | "contact">, entityId: string): string {
  if (sw.contact === "lost") return "Unavailable";
  if (sw.contact === "no-value" || !sw.known) return "Unknown";
  if (domainOf(entityId) === "lock") return sw.isOn ? "Unlocked" : "Locked";
  return sw.isOn ? "On" : "Off";
}
export const isSwitchRow = (r: WindowRow): r is SwitchRow => r.switch !== undefined;

/** The open window's rows, in the order they are drawn:
 *  1. its linked entity (EntityMapping.linkedEntityId): ⚠️ A SENSOR IS NOT A SWITCH (owner, 2026-10-21: a lock's door
 *     sensor was drawn as a toggle that could not move it), so a binary_sensor is a band only, whatever the profile; any
 *     other is a band with its switch, for a profile that may control it (owner, 2026-11-14: under the history);
 *  2. its automation (owner, 2026-12-11: "right below the linked entity line"), for a profile that may switch it;
 *  3. a camera's motion sensor (its linked entity when that detects presence, BinarySensorClasses.cameraMotionId,
 *     owner 2026-10-22: the "Motion sensor" field merged into "Linked entity"): a band, never a second band beside it,
 *     read-only and shown whatever the profile (owner, 2026-10-21: "apply consistently the same layout for motion
 *     sensor linked to camera"). Over a video the camera's bar carries it (cameraBarRows). */
export function windowRows({ mapping, entities, entityMap, linkedSwitch, automation }: {
  mapping: Pick<EntityMapping, "type" | "linkedEntityId">;
  entities: Record<string, HassEntity>;
  entityMap: Record<string, EntityMapping>;
  /** The linked entity's switch, when this profile may control it; null: none to draw. */
  linkedSwitch: SwitchState | null;
  /** The automation and its switch, when one is set and this profile may switch it. */
  automation: { entityId: string; switch: SwitchState } | null;
}): WindowRow[] {
  const linkedId = mapping.linkedEntityId;
  const name = (id: string) => labelOf(id, entityMap, entities);
  const motionId = cameraMotionId({ type: mapping.type, linkedEntityId: linkedId },
    (id) => entities[id]?.attributes.device_class as string | undefined);
  const rows: WindowRow[] = [];
  if (linkedId && linkedId !== motionId) {
    if (domainOf(linkedId) === "binary_sensor") rows.push({ entityId: linkedId, label: name(linkedId), role: "linked entity" });
    else if (linkedSwitch) rows.push({ entityId: linkedId, label: name(linkedId), role: "linked entity", switch: linkedSwitch });
  }
  if (automation) rows.push({ entityId: automation.entityId, label: name(automation.entityId), role: "automation", switch: automation.switch });
  if (motionId) rows.push({ entityId: motionId, label: name(motionId), role: "motion sensor" });
  return rows;
}

/** Over a video (the camera's frame): the motion sensor its bar layers in (CameraBar), and the bands drawn under that
 *  bar as a thin strip each (the linked sensor's). The switch rows are buttons there. */
export function cameraBarRows(rows: readonly WindowRow[]): { motion?: WindowRow; strips: WindowRow[] } {
  return {
    motion: rows.find((r) => r.role === "motion sensor"),
    strips: rows.filter((r) => !isSwitchRow(r) && r.role !== "motion sensor"),
  };
}
