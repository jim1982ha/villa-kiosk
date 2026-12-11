// src/components/panels/CoverPanel.tsx
import { Blinds, ChevronUp, ChevronDown, Square } from "lucide-react";
import { leadsTo } from "@/utils/stateColors";
import BasePanel from "./BasePanel";
import type { PanelProps } from "@/types/panel.types";
import { useHAActions } from "@/ha/HAStateStore";
import { HAServices } from "@/ha/HAServiceCalls";
import { useLiveDraft } from "@/hooks/useLiveDraft";
import ControlFrame from "./ControlFrame";
import { useStatusRule, useWindowState } from "./PanelActionsContext";
import CommandButton from "./CommandButton";

export default function CoverPanel({ entity, mapping, onClose }: PanelProps) {
  const { ws } = useHAActions();
  const rule = useStatusRule();
  const pos = entity?.attributes.current_position;
  const hasPosition = typeof pos === "number";
  // Follows the device until dragged (useLiveDraft): a state event mid-drag
  // would otherwise snap it back and the release would send a stale number.
  const position = useLiveDraft<number>(hasPosition ? pos as number : undefined, 0,
    (v) => HAServices.setCoverPosition(ws, mapping.entityId, v));
  // its pill follows the slider as it is dragged (windowState "cover")
  const state = useWindowState("cover", entity, mapping, hasPosition ? position.value : undefined);
  // what a command moves: the blind's state ("opening") or, on one that reports only it, its position
  const moves = `${entity?.state} ${pos}`;

  return (
    <BasePanel title={mapping.label} entityId={mapping.entityId} icon={<Blinds size={22} />} onClose={onClose}>
      {/* ab0ffb46 routed Cover through the shared notice in a comment only —
          the bespoke pill carried no detail. The notice, as every panel. */}
      <ControlFrame entity={entity} mapping={mapping} state={state}>

      <div className="row-buttons">
        {/* each in the colour of where it leads (stateColors.leadsTo; owner, 2026-11-22); Stop leads nowhere: plain */}
        <CommandButton look="action" icon={<ChevronUp size={20} />} style={{ flex: 1, ...leadsTo(mapping.entityId, "open", rule) }}
          watch={moves} send={() => HAServices.openCover(ws, mapping.entityId)}> Open</CommandButton>
        <CommandButton icon={<Square size={16} />} style={{ flex: 1 }} watch={moves}
          send={() => HAServices.stopCover(ws, mapping.entityId)}> Stop</CommandButton>
        <CommandButton look="action" icon={<ChevronDown size={20} />} style={{ flex: 1, ...leadsTo(mapping.entityId, "closed", rule) }}
          watch={moves} send={() => HAServices.closeCover(ws, mapping.entityId)}> Close</CommandButton>
      </div>

      {/* Position slider only when the device reports current_position. */}
      {hasPosition && (
        <div className="field">
          <label className="eyebrow">Position · {position.value}%</label>
          <input
            type="range" min={0} max={100} aria-label="Position" aria-valuetext={`${position.value}%`}
            {...position.rangeProps}
          />
        </div>
      )}
      </ControlFrame>

    </BasePanel>
  );
}
