// src/components/panels/DeviceReadings.tsx
// "Also on this device" — the same list under every device panel (BasePanel's
// frame and the camera's own), from the panel actions (Dashboard supplies the
// rows: config/deviceGroups.deviceReadings).
//
// THE FIRST FEW, THEN THE REST (2.496.271): listing every reading of a busy
// plug (power, energy, current, voltage, power factor, apparent power…) would
// push the device's own controls off a phone's screen. The rows arrive in
// order of usefulness (the device's main entity, then power, energy,
// temperature), so the first three are the ones worth a glance; the rest pages
// by ten with a way back, as every such list (ReadingsSection, common/TruncatedList).

import { usePanelActions } from "./PanelActionsContext";
import ReadingsSection from "./ReadingsSection";

/** `opened`: drawn inside the camera's "Also on this device" menu, whose button is its fold. `except`: readings the
 *  window already shows (a merged device's, MergedReadings), never listed twice. */
export default function DeviceReadings({ opened, except = [] }: { opened?: boolean; except?: readonly string[] } = {}) {
  const { readings, onOpenReading } = usePanelActions();
  const list = (readings ?? []).filter((r) => !except.includes(r.id));
  return (
    // ⚠️ ANOTHER DEVICE STARTS AT THE FIRST FEW: its own "Show all" survived a switch to the next camera or reading
    <ReadingsSection title="Also on this device" noun="reading" opened={opened} resetOn={list.map((r) => r.id).join()}
      rows={list.map((r) => ({ key: r.id, label: r.label, value: r.text, tone: r.tone,
        onOpen: onOpenReading ? () => onOpenReading(r.id) : undefined }))} />
  );
}
