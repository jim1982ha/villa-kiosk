// src/components/panels/MediaPanel.tsx
import { Tv } from "lucide-react";
import BasePanel from "./BasePanel";
import ControlFrame from "./ControlFrame";
import PlayPause from "./PlayPause";
import { useWindowState } from "./PanelActionsContext";
import { canPlayPause } from "@/config/windowState";
import type { PanelProps } from "@/types/panel.types";

export default function MediaPanel({ entity, mapping, onClose }: PanelProps) {
  const title = entity?.attributes.media_title as string | undefined;
  // ⚠️ THE BUTTON SAYS WHAT IT DOES (owner, 2026-12-06): it read "Play / Pause" whatever was happening, and was there
  // on a TV that is off. Drawn while the player is on (its switch, the window's one reading: windowState, as the fan's
  // controls). ⚠️ ONE PLAY / PAUSE (owner, 2026-12-12): a player that says what it shows has it as its Now on row's
  // pill (ControlFrame), in this row's place; this row only for one that does not.
  const state = useWindowState("power", entity, mapping);

  return (
    <BasePanel title={mapping.label} entityId={mapping.entityId} icon={<Tv size={22} />} onClose={onClose}>
      {/* POWER, not activity: a paused or idle TV is on (devicePower, in the frame). */}
      <ControlFrame entity={entity} mapping={mapping} state={state}>

          {title && <p className="body-text center mt">Now playing: {title}</p>}

          {state.power.on && !state.nowOn && canPlayPause(entity, mapping.entityId) && (
            <div className="row-buttons mt">
              <PlayPause entity={entity} entityId={mapping.entityId} />
            </div>
          )}
      </ControlFrame>
    </BasePanel>
  );
}
