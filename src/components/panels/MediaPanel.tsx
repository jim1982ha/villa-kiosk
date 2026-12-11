// src/components/panels/MediaPanel.tsx
import { Tv, Play, Pause } from "lucide-react";
import BasePanel from "./BasePanel";
import ControlFrame from "./ControlFrame";
import CommandButton from "./CommandButton";
import { leadsTo } from "@/utils/stateColors";
import { useStatusRule, useWindowState } from "./PanelActionsContext";
import type { PanelProps } from "@/types/panel.types";
import { useHAActions } from "@/ha/HAStateStore";
import { HAServices } from "@/ha/HAServiceCalls";

export default function MediaPanel({ entity, mapping, onClose }: PanelProps) {
  const { ws } = useHAActions();
  const title = entity?.attributes.media_title as string | undefined;
  const rule = useStatusRule();
  // ⚠️ THE BUTTON SAYS WHAT IT DOES (owner, 2026-12-06): it read "Play / Pause" whatever was happening, and was there
  // on a TV that is off. Drawn while the player is on (its switch, the window's one reading: windowState, as the fan's
  // controls), named by where it leads.
  const state = useWindowState("power", entity, mapping);
  const on = state.power.on;
  const playing = entity?.state === "playing";

  return (
    <BasePanel title={mapping.label} entityId={mapping.entityId} icon={<Tv size={22} />} onClose={onClose}>
      {/* POWER, not activity: a paused or idle TV is on (devicePower, in the frame). */}
      <ControlFrame entity={entity} mapping={mapping} state={state}>

          {title && <p className="body-text center mt">Now playing: {title}</p>}

          {on && (
            <div className="row-buttons mt">
              {/* the colour of where it leads (stateColors.leadsTo; owner, 2026-11-22): paused when playing, else playing */}
              <CommandButton look="action" icon={playing ? <Pause size={18} /> : <Play size={18} />} watch={entity?.state}
                style={{ flex: 1, ...leadsTo(mapping.entityId, playing ? "paused" : "playing", rule) }}
                send={() => HAServices.mediaPlayPause(ws, mapping.entityId)}> {playing ? "Pause" : "Play"}</CommandButton>
            </div>
          )}
      </ControlFrame>
    </BasePanel>
  );
}
