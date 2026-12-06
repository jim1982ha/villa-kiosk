// src/components/panels/openDevice.ts
// THE OPEN DEVICE WINDOW AS THE DEVICE IS SET NOW — one resolver, read on every render by the window (PanelRouter),
// its header (panelHeader) and its actions (useOpenPanelActions). Pure: tests/oracles/panel_header.mjs drives it.
//
// The screen state (pages/screen) holds WHICH device is open; its settings are read here, from the live config, through
// the one panel gate (auth/deviceAccess: panel) and the one name rule (EntityMap.displayLabelFor). Null when the device
// was removed or this profile may no longer see it: the window closes.

import type { HassEntity } from "@/types/ha.types";
import type { ActivePanel, OpenDevice } from "@/types/panel.types";
import type { DeviceAccess } from "@/auth/deviceAccess";
import { displayLabelFor } from "@/config/EntityMap";

/** `access`: this profile's one answer (VillaModel.accessFor), never a second one built here without what is on the map
 *  (architecture review, 2026-12-07, item 1). */
export function openDevice(
  panel: ActivePanel | null, access: Pick<DeviceAccess, "panel">, entities: Record<string, HassEntity>,
): OpenDevice | null {
  if (!panel) return null;
  const entity = entities[panel.entityId];
  const mapping = access.panel(panel.entityId, { control: false });
  if (!mapping) return null;
  return { ...panel, mapping, label: displayLabelFor(panel.entityId, mapping.label, entity?.attributes.friendly_name) };
}
