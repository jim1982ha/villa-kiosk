// src/components/panels/ACPanel.tsx
import { prettyState } from "@/utils/entityValue";
import { Snowflake, Minus, Plus } from "lucide-react";
import BasePanel from "./BasePanel";
import type { PanelProps } from "@/types/panel.types";
import { useHA } from "@/ha/HAStateStore";
import { HAServices } from "@/ha/HAServiceCalls";
import ControlFrame from "./ControlFrame";
import { useWindowState } from "./PanelActionsContext";
import DeviceChoice from "./DeviceChoice";
import { climateRange, climateStep, fmtTemp } from "@/utils/panelRules";
import { useLiveDraft } from "@/hooks/useLiveDraft";
import { usePendingAck } from "@/hooks/usePendingAck";

const MODE_LABELS: Record<string, string> = {
  cool: "Cool", heat: "Heat", fan_only: "Fan", auto: "Auto", off: "Off",
  dry: "Dry", heat_cool: "Heat/Cool",
};

export default function ACPanel({ entity, mapping, onClose }: PanelProps) {
  const { ws, haConfig } = useHA();
  // Home Assistant's own unit — the readings are in it (it said "°C" always).
  const unit = haConfig?.unit_system?.temperature;
  const a = entity?.attributes;
  const step = a?.target_temp_step ?? 0.5;
  const range = climateRange(a);
  // The target FOLLOWS the device (useLiveDraft); a step is clamped and
  // rounded to the step's precision (panelRules.climateStep).
  // Sent, the buttons wear the in-flight look every command button wears (usePendingAck) until the device answers.
  const { pending, markPending } = usePendingAck(a?.temperature);
  const target = useLiveDraft<number>(a?.temperature as number | undefined, 24, (v) => {
    const sent = HAServices.setTemperature(ws, mapping.entityId, v);
    markPending(sent);
    return sent;
  });
  // ⚠️ EVERY TAP COUNTS (owner, 2026-12-06): a press moves the target and the taps are sent as one, once they stop
  // (useLiveDraft.nudge); a refused one puts the device's set-point back.
  const next = (dir: 1 | -1) => climateStep(target.value, dir, step, range);
  const nudge = (dir: 1 | -1) => target.nudge(next(dir));

  // its mode in its words, in its pill (windowState "state")
  const state = useWindowState("state", entity, mapping);
  const hvacModes = (a?.hvac_modes ?? ["cool", "fan_only", "auto", "off"]) as string[];
  const fanModes = (a?.fan_modes ?? []) as string[];

  return (
    <BasePanel title={mapping.label} entityId={mapping.entityId} icon={<Snowflake size={22} />} onClose={onClose}>
      <ControlFrame entity={entity} mapping={mapping} state={state}>
      <div className="reading-large">
        <span className="value-unit">Current</span>
        <div className="value-large">{fmtTemp(a?.current_temperature, unit)}</div>
      </div>

      <div className="temp-stepper">
        {/* at the end of the device's range the button that would change nothing is off */}
        <button onClick={() => nudge(-1)} aria-label="Lower target temperature" aria-busy={pending || undefined}
          disabled={next(-1) === target.value}><Minus size={26} /></button>
        <div className="target">{fmtTemp(target.value, unit)}</div>
        <button onClick={() => nudge(1)} aria-label="Raise target temperature" aria-busy={pending || undefined}
          disabled={next(1) === target.value}><Plus size={26} /></button>
      </div>

        <div className="field">
          <label className="eyebrow">Mode</label>
          <DeviceChoice label="Mode" active={entity?.state ?? null}
            send={(m) => HAServices.setHvacMode(ws, mapping.entityId, m)}
            options={hvacModes.map((m) => ({ key: m, label: MODE_LABELS[m] ?? m }))} />
        </div>

      {fanModes.length > 0 && (
        <div className="field">
          <label className="eyebrow">Fan speed</label>
          <DeviceChoice label="Fan speed" active={typeof a?.fan_mode === "string" ? a.fan_mode : null}
            send={(f) => HAServices.setFanMode(ws, mapping.entityId, f)}
            options={fanModes.map((f) => ({ key: f, label: prettyState(f) }))} />
        </div>
      )}
      </ControlFrame>
    </BasePanel>
  );
}
