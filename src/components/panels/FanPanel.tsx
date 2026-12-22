// src/components/panels/FanPanel.tsx
import { prettyState } from "@/utils/entityValue";
import { Fan } from "lucide-react";
import BasePanel from "./BasePanel";
import ControlFrame from "./ControlFrame";
import DeviceChoice from "./DeviceChoice";
import type { PanelProps } from "@/types/panel.types";
import { useHAActions } from "@/ha/HAStateStore";
import { HAServices } from "@/ha/HAServiceCalls";
import { useWindowState } from "./PanelActionsContext";
import { fanLevels, nearestLevel } from "@/utils/panelRules";

// Named labels for the common discrete-speed-count cases (matches how HA's
// own more-info dialog reads a fan with a small, fixed number of steps —
// see percentage_step). Anything else falls back to a plain "{pct}%" label.

export default function FanPanel({ entity, mapping, onClose }: PanelProps) {
  const { ws } = useHAActions();
  // its controls show a speed while it is on (its switch, the window's one reading: windowState)
  const state = useWindowState("power", entity, mapping);
  const on = state.power.on;
  const presets = (entity?.attributes.preset_modes ?? []) as string[];
  const currentPreset = entity?.attributes.preset_mode;

  // Continuous speed, exposed as discrete steps (same idea as HA's own fan
  // more-info card) rather than a free-drag slider — a separate control from
  // preset_modes above; a fan entity can report either, neither or both.
  const pct = entity?.attributes.percentage;
  // percentage_step can arrive as a number OR a numeric string depending on the
  // integration (Tuya/template fans often stringify it); coerce so a 5-speed
  // fan reporting "20" doesn't fail the type check and collapse to the preset
  // list (which is what made a 5-speed fan show only 3 buttons).
  const levels = fanLevels(entity?.attributes.percentage_step);
  const closestLevel = nearestLevel(levels, pct);

  return (
    <BasePanel title={mapping.label} entityId={mapping.entityId} icon={<Fan size={22} />} onClose={onClose}>
      <ControlFrame entity={entity} mapping={mapping} state={state}>
      {levels.length > 0 && (
        <div className="field">
          <label className="eyebrow">Speed</label>
          <DeviceChoice label="Speed" active={on && closestLevel ? String(closestLevel.value) : null}
            send={(v) => HAServices.setFanPercentage(ws, mapping.entityId, Number(v))}
            options={levels.map((l) => ({ key: String(l.value), label: l.label }))} />
        </div>
      )}

      {presets.length > 0 && (
        <div className="field">
          <label className="eyebrow">Preset</label>
          <DeviceChoice label="Preset" active={currentPreset ?? null}
            send={(p) => HAServices.setFanPreset(ws, mapping.entityId, p)}
            options={presets.map((p) => ({ key: p, label: prettyState(p) }))} />
        </div>
      )}
      </ControlFrame>

    </BasePanel>
  );
}
