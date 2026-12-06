// src/components/panels/GenericPanel.tsx
// Fallback for entity types without a dedicated panel (e.g. assist_satellite).

import { Info } from "lucide-react";
import BasePanel from "./BasePanel";
import LastDayTimeline from "./LastDayTimeline";
import StatusPill from "./StatusPill";
import { IdLine } from "./UnavailableNotice";
import { useStatusRule } from "./PanelActionsContext";
import type { PanelProps } from "@/types/panel.types";
import { isOffline } from "@/utils/deviceHealth";
import { controlPill } from "@/config/reading";

export default function GenericPanel({ entity, mapping, onClose }: PanelProps) {
  // ⚠️ IT READS LIKE THE OTHER WINDOWS (owner, 2026-12-06): its state was the villa system's raw word, big and in
  // lowercase, over an "Entity" field. Now the state pill every device window opens with, and the id line the
  // notices use, small, for whoever looks it up.
  const p = controlPill(mapping.entityId, entity, null, useStatusRule());
  return (
    <BasePanel title={mapping.label} entityId={mapping.entityId} icon={<Info size={22} />} onClose={onClose}
      history={<LastDayTimeline entityId={mapping.entityId} palette />}>
      {/* its state, unless contact is LOST (the frame's notice says so: BasePanel); "unknown" is a state, shown as one */}
      {!isOffline(entity) && <StatusPill tone={p.tone}>{p.text}</StatusPill>}
      {/* a device the villa's system does not have: the frame's notice already gives its id (UnavailableNotice) */}
      {entity && <IdLine entityId={mapping.entityId} />}
    </BasePanel>
  );
}
