// src/components/panels/PlayPause.tsx
// A player's Play / Pause: ONE button wherever a window offers it (MediaPanel's own row, or the Now on row's pill,
// owner 2026-12-12), sized by where it sits (03-panels .play-pause). ⚠️ IT SAYS WHAT IT DOES (owner, 2026-12-06):
// "Pause" while playing, "Play" otherwise, in the colour of where it leads (stateColors.leadsTo; owner, 2026-11-22).

import { Pause, Play } from "lucide-react";
import CommandButton from "./CommandButton";
import { leadsTo } from "@/utils/stateColors";
import { useStatusRule } from "./PanelActionsContext";
import { useHAActions } from "@/ha/HAStateStore";
import { HAServices } from "@/ha/HAServiceCalls";
import type { HassEntity } from "@/types/ha.types";

export default function PlayPause({ entity, entityId }: { entity: HassEntity | undefined; entityId: string }) {
  const { ws } = useHAActions();
  const rule = useStatusRule();
  const playing = entity?.state === "playing";
  return (
    <CommandButton look="action" className="play-pause" icon={playing ? <Pause size={18} /> : <Play size={18} />} watch={entity?.state}
      style={leadsTo(entityId, playing ? "paused" : "playing", rule)}
      send={() => HAServices.mediaPlayOrPause(ws, entityId, playing)}> {playing ? "Pause" : "Play"}</CommandButton>
  );
}
