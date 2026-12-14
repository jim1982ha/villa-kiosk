// src/components/panels/useOpenPanelActions.ts
// The open panel's header actions — Back, its other readings, edit, report a
// fault, the badge and its colour, and the rows under its history (windowRows:
// its linked entity, its automation, a camera's motion sensor; a switch asked
// first when it must be) — built in one place, next to the context BasePanel
// reads them from.
//
// ⚠️ OUT OF THE DASHBOARD PAGE (architecture review 11, 2026-10-09). They were
// assembled across ~90 lines of pages/Dashboard.tsx, the app's most-changed
// file (32 commits in a month): every new header button rewired the page.
// A new action now touches this file and BasePanel, nothing else.

import type { Doors } from "@/auth/doors";
import { useCallback } from "react";
import { useHA } from "@/ha/HAStateStore";
import { useConfig } from "@/config/ConfigContext";
import { useProfile } from "@/auth/ProfileContext";
import { maySwitch, roleCan } from "@/auth/permissions";
import { labelOf } from "@/config/EntityMap";
import { CATEGORY_LABELS } from "@/config/EntityCategories";
import { patchMapping } from "@/config/mappingEdits";
import { readingRows } from "@/config/readingRows";
import { deviceSwitch } from "@/utils/devicePower";
import { contactOf } from "@/utils/deviceHealth";
import { lookMarks, type DeviceMarks } from "@/utils/deviceActivity";
import { HAServices } from "@/ha/HAServiceCalls";
import { useOptimisticToggle } from "@/hooks/useOptimisticToggle";
import { useDeviceCommand, type DeviceCommand } from "@/hooks/useDeviceCommand";
import { backLabel, type Screen, type ScreenAction } from "@/pages/screen";
import { useAnnouncements } from "@/messages/AnnouncementsContext";
import { useVillaModel } from "@/config/VillaModel";
import type { ActivePanel, OpenDevice } from "@/types/panel.types";
import type { ReadingRow } from "@/config/readingRows";
import type { PanelActions } from "./PanelActionsContext";
import { panelHeader } from "./panelHeader";
import { windowRows } from "./windowRows";

interface OpenPanelInput {
  screen: Screen;
  /** The open device as it is set now (openDevice), null when none is open. */
  open: OpenDevice | null;
  go: (a: ScreenAction) => void;
  /** The panel an entity opens to, or null when this profile may not see it. */
  panelFor: (entityId: string) => ActivePanel | null;
  /** What else is on the open entity's device (config/VillaModel's identity). */
  readingsOf: (entityId: string) => readonly string[];
  /** What this profile may do (auth/doors), decided once by the Dashboard. */
  doors: Doors;
  /** The villa model's marks (VillaModel `marks`: critical, hidden, an amber Cockpit issue): the header's badge reads
   *  them as the map does, and through them the window's lost pill. */
  marks: DeviceMarks;
}

/** One switch row of the open window (its linked entity, its automation): its power (devicePower: on, off or unknown,
 *  and whether to ask first), its optimistic switch (the device may take seconds to confirm, useOptimisticToggle) and
 *  its device command (the question, feel and waiting, useDeviceCommand). No entity: nothing to switch. */
function useSwitchRow(entityId: string | undefined, requireConfirm: boolean | undefined) {
  const { config } = useConfig();
  const { entities, ws } = useHA();
  const label = entityId ? labelOf(entityId, config.entityMap, entities) : "";
  const power = entityId ? deviceSwitch(entities[entityId], entityId, { label, requireConfirm }) : null;
  const send = useCallback(
    () => (entityId ? HAServices.power(ws, entities[entityId], entityId) : undefined), [ws, entityId, entities]);
  const toggle = useOptimisticToggle(entityId, power?.position === "on", send);
  const ask = useDeviceCommand({ ask: power?.ask ?? null, watch: power?.position, send: toggle.toggle, where: "dialog" });
  return { label, power, toggle, ask };
}

/** The open panel's actions (null when no panel is open), and its switch rows' commands (the linked switch's, the
 *  automation's), whose questions (a dialog) the page draws. */
export function useOpenPanelActions({ screen, open: activePanel, go, panelFor, readingsOf, doors, marks }: OpenPanelInput): {
  actions: PanelActions | null;
  asks: DeviceCommand[];
} {
  const { config, update } = useConfig();
  const { entities } = useHA();
  const { role } = useProfile();
  const canControl = roleCan(role, "controlEntities");
  // where the device's case lives (messagesModel.caseHome), asked before its warning or a link moves there
  const { homeOf } = useAnnouncements();
  const { deviceOf } = useVillaModel().devices;

  /** A device's reading, opened from the device's panel: Back returns to it. */
  const openReading = useCallback(
    (entityId: string) => go({ type: "openReading", panel: panelFor(entityId) }), [panelFor, go]);
  const goBack = useCallback(() => go({ type: "back" }), [go]);
  const backText = backLabel(screen, (id) => labelOf(id, config.entityMap, entities), (c) => CATEGORY_LABELS[c]);

  // The open panel's LINKED entity (EntityMapping.linkedEntityId). Its switch
  // is optimistic: the switch otherwise can't move until the device itself
  // confirms, which for some integrations (an AP LED, say) takes seconds —
  // see useOptimisticToggle. Its power is devicePower's: a linked LOCK is "on"
  // when unlocked and is flipped with lock/unlock (it has no toggle); unknown
  // when HA lost it. deviceSwitch adds whether to ask first: a linked lock's
  // unlock, or a linked device the owner set to "ask before switching".
  // The panel row and the camera's rail both draw this switch; the question
  // is asked by the page, as a dialog, so neither can skip it and the
  // camera's narrow rail needs no room for an inline prompt.
  // ⚠️ A DEVICE COMMAND LIKE ANY OTHER (architecture review, 2026-12-06): it asked through useAskFirst with no feel,
  // no waiting and a `danger` answer of the page's own drawing; the question, feel and waiting are useDeviceCommand's.
  const linkedEntityId = activePanel?.mapping.linkedEntityId;
  const linkedRow = useSwitchRow(linkedEntityId, linkedEntityId ? config.entityMap[linkedEntityId]?.requireConfirm : undefined);
  const { power: linkedPower, toggle: linkedToggle, ask: linkedAsk } = linkedRow;

  // The open panel's AUTOMATION (EntityMapping.automationId, owner 2026-12-11): the same switch as the linked entity's
  // (useSwitchRow), for a profile that may switch it (permissions.maySwitch: an automation is the owner's,
  // domainRules). On = the automation is enabled. An automation is never a placed device, so no "ask before
  // switching" of its own: one tap, as the linked switch of a device not set to ask.
  const automationId = activePanel?.mapping.automationId;
  const mayAutomate = !!automationId && maySwitch(role, automationId);
  const automationRow = useSwitchRow(mayAutomate ? automationId : undefined, undefined);
  const { power: automationPower, toggle: automationToggle, ask: automationAsk } = automationRow;

  // the questions the page draws, one per switch row's command (a dialog the panels cannot skip)
  const asks = [linkedAsk, automationAsk];
  if (!activePanel) return { actions: null, asks };
  // The device's exact map badge — components/panels/panelHeader, from the open panel and live data; the linked
  // switch's state is the optimistic hook's.
  const linkedSwitch = linkedPower && linkedEntityId
    ? { isOn: linkedToggle.isOn, known: linkedPower.position !== "unknown", contact: contactOf(entities[linkedEntityId]?.state),
        toggle: linkedAsk.request, pending: linkedAsk.pending }
    : null;
  const header = panelHeader({ panel: activePanel, entities, config: { ...config, ...lookMarks(marks) }, linkedSwitch });
  // the rows under its history, one list (windowRows): the linked switch for a profile that may control it
  const rows = windowRows({ mapping: activePanel.mapping, entities, entityMap: config.entityMap,
    linkedSwitch: canControl ? linkedSwitch : null,
    automation: automationPower && automationId
      ? { entityId: automationId, switch: { isOn: automationToggle.isOn, known: automationPower.position !== "unknown",
          contact: contactOf(entities[automationId]?.state), toggle: automationAsk.request, pending: automationAsk.pending } }
      : null });
  // "Also on this device": its parts read with its device's rule, as its own pills (DeviceLook.statusRule)
  const readings: ReadingRow[] = readingRows(readingsOf(activePanel.entityId), entities, config.entityMap,
    header.badge.statusRule);
  return {
    asks,
    actions: {
      entityId: activePanel.entityId,
      readings,
      onOpenReading: openReading,
      back: backText ? { label: backText, go: goBack } : undefined,
      may: { edit: doors.editDevices, reportFault: doors.reportFault },
      // Owner-only: jump straight to this device's row in Advanced Settings.
      onEdit: () => go({ type: "editDevice" }),
      // Every profile can report; only some can MANAGE. A guest gets a
      // one-screen report form, an owner/facility manager lands on the Overview's
      // "Raise a fault" with the device filled in — same button, same intent.
      onReportFault: () => go({ type: "reportFault" }),
      badge: header.badge,
      onSetBadgeColor: (hex) => update(patchMapping(activePanel.entityId, { badgeColor: hex ?? undefined }, activePanel.mapping)),
      rows,
      faults: doors.facility ? {
        ids: header.issueIds, open: () => go({ type: "land", home: homeOf({ devices: header.issueIds, deviceOf }) }),
        editTicket: (id) => go({ type: "land", home: { tab: "tickets", target: { kind: "edit", record: id } } }),
        raiseTicket: (id) => go({ type: "land", home: { tab: "tickets", target: { kind: "raise", device: id } } }),
        showTicket: (id) => go({ type: "land", home: homeOf({ ticket: id }) }),
        openSchedule: () => go({ type: "land", home: { tab: "schedule" } }) } : undefined,
    },
  };
}
