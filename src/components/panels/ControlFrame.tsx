// src/components/panels/ControlFrame.tsx
// The part every device panel that COMMANDS something shares: whether the
// device can be commanded, how an offline one looks, and the power button.
//
// ⚠️ THE OFFLINE LOOK HAD DRIFTED (fixed 2.496.231). Seven panels each worked
// out "is it unavailable" and "is it on"; four drew the same notice-or-power-
// button line; and an offline device looked three ways — the A/C showed the
// notice AND greyed-out controls, the blind greyed its buttons, the rest hid
// their controls. Now: the notice, and no controls, everywhere. Each panel
// keeps only its own controls (brightness, fan speed, set-point…), passed as
// children; they render only while the device can be commanded.

import type { CSSProperties, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { PowerSection } from "./PowerToggle";
import StatusPill from "./StatusPill";
import { useHAActions } from "@/ha/HAStateStore";
import { HAServices } from "@/ha/HAServiceCalls";
import { isOffline } from "@/utils/deviceHealth";
import type { WindowState } from "@/config/windowState";
import NowOn from "./NowOn";
import RemoteWindow from "./RemoteWindow";
import { useEffect, useState } from "react";
import type { HassEntity } from "@/types/ha.types";
import type { EntityMapping } from "@/types/scene.types";

interface Props {
  entity: HassEntity | undefined;
  mapping: EntityMapping;
  /** The window's state (config/windowState, its panel's useWindowState): its pill above its controls, in one style
   *  in every window (owner, 2026-11-13), or its Now on row under its power button (owner, 2026-12-12); its power button, for a switch ("power"
   *  face: its flip, and its ask); its controls' fill. */
  state: WindowState;
  /** The pill's icon, when the panel has one (a lock's padlock, open or closed by its bolt). */
  pillIcon?: LucideIcon;
  /** Beside the power button, in one row with a compact button (PowerToggle.PowerSection) — a light's colours and
   *  effects. Like the children, only while the device can be commanded. */
  beside?: ReactNode;
  children?: ReactNode;
}

export default function ControlFrame({ entity, mapping, state, pillIcon, beside, children }: Props) {
  const { ws } = useHAActions();
  // ⚠️ THE REMOTE IS HELD HERE, NOT IN THE NOW ON ROW (review, 2026-12-21): a TV changing app reports no source for a
  // moment, the row goes, and the remote went with it under the finger. It stays open while the device is on; the
  // header's tile keeps the app it showed last.
  const [remoteOf, setRemoteOf] = useState<string | null>(null);
  // closed, not hidden, when the device goes off or out of reach: it does not come back by itself at the next start
  const live = !isOffline(entity) && state.power.on;
  useEffect(() => { if (!live) setRemoteOf(null); }, [live]);
  // ⚠️ LOST CONTACT, NOT "UNKNOWN" (owner, 2026-10-18; architecture review 2026-10-19): a device whose state is
  // "unknown" is answering — it can be commanded (a toggle needs no value), so its controls stay, without the notice;
  // its power button then sits "off" until the device says (devicePower: no position). Only "unavailable" or a
  // missing entity is lost (deviceHealth.isOffline): no controls, and the window's frame says so (BasePanel's notice).
  if (isOffline(entity)) return null;
  const { pill, nowOn, power } = state;
  const remoteSource = nowOn?.source ?? remoteOf;
  // what is chosen now (a mode, a speed, a light's colour) is filled in its pill's colour from here (`--state`,
  // windowState `fill`), so it cannot say another state than the pill above it; a button that acts wears where it
  // leads (leadsTo)
  const fill = { display: "contents", ...state.fill } as CSSProperties;
  return (
    <div className="device-controls" style={fill}>
      {/* the state, said once and the same way in every window; a critical device's "needs a look" in red */}
      {/* a device that is on and says what it shows: its "Now on" row instead (owner, 2026-12-11), under its power
          button, where a player's Play / Pause was (owner, 2026-12-12), every such device alike */}
      {!nowOn && <StatusPill tone={pill.tone} icon={pillIcon}>{pill.text}</StatusPill>}
      {state.face === "power" && (
        <PowerSection
          on={power.on}
          leads={power.leads}
          onClick={() => HAServices.power(ws, entity, mapping.entityId)}
          ask={power.ask}
          beside={beside}
        />
      )}
      {nowOn && <NowOn row={nowOn} entity={entity} entityId={mapping.entityId} title={mapping.label ?? mapping.entityId}
        onRemote={() => setRemoteOf(nowOn.source)} />}
      {remoteOf !== null && remoteSource && (
        <RemoteWindow title={mapping.label ?? mapping.entityId} entityId={mapping.entityId} source={remoteSource}
          onClose={() => setRemoteOf(null)} />
      )}
      {children}
    </div>
  );
}
