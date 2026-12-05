// src/components/panels/MediaPanel.tsx
import { Tv, Play } from "lucide-react";
import BasePanel from "./BasePanel";
import ControlFrame from "./ControlFrame";
import CommandButton from "./CommandButton";
import { leadsTo } from "@/utils/stateColors";
import { useStatusRule } from "./PanelActionsContext";
import type { PanelProps } from "@/types/panel.types";
import { useHAActions } from "@/ha/HAStateStore";
import { HAServices } from "@/ha/HAServiceCalls";

export default function MediaPanel({ entity, mapping, onClose }: PanelProps) {
  const { ws } = useHAActions();
  const title = entity?.attributes.media_title as string | undefined;
  const rule = useStatusRule();

  return (
    <BasePanel title={mapping.label} entityId={mapping.entityId} icon={<Tv size={22} />} onClose={onClose}>
      {/* POWER, not activity: a paused or idle TV is on (devicePower, in the frame). */}
      <ControlFrame entity={entity} mapping={mapping} power>

          {title && <p className="body-text center mt">Now playing: {title}</p>}

          <div className="row-buttons mt">
            {/* the colour of where it leads (stateColors.leadsTo; owner, 2026-11-22): paused when playing, else playing */}
            <CommandButton look="action" icon={<Play size={18} />} watch={entity?.state}
              style={{ flex: 1, ...leadsTo(mapping.entityId, entity?.state === "playing" ? "paused" : "playing", rule) }}
              send={() => HAServices.mediaPlayPause(ws, mapping.entityId)}> Play / Pause</CommandButton>
          </div>
      </ControlFrame>
    </BasePanel>
  );
}
