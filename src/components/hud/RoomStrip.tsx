// src/components/hud/RoomStrip.tsx
// A CHOSEN ROOM'S CONTROLS, IN ONE STRIP (owner, 2026-12-06: "tap a room: its controls in one strip"): choosing a room
// (the Rooms picker, a room chip's tap, Search's Go, the Rooms ring, a room line of the villa pictures) shows,
// just under the top bar in the notices' column, "<Room> · N lights on" and what can be done there: Lights off (only
// while one is on), its Devices (the room's list, what holding its chip opens) and its Scenes (only when it has some
// this profile may run). pages/chosenRoom says when it shows and what it holds (its lights too); this draws it.
//
// ⚠️ A NOTICE'S SHAPE, IN THE NOTICES' COLUMN, NEVER OVER THE MAP'S BADGES: drawn by the notices' one piece
// (NoticeView), and its slot (Dashboard's `.room-strip`) is one of the HUD pieces the map keeps its room chips clear of (mapCover).

import { List, MapPin, Sparkles } from "lucide-react";
import Button from "@/components/common/Button";
import BulkToggle from "@/components/panels/BulkToggle";
import type { LookSource } from "@/utils/deviceActivity";
import { stripContents, type RoomStripContents } from "@/pages/chosenRoom";
import { useDeviceRows } from "@/components/panels/useDeviceRows";
import { countOf } from "@/utils/countOf";
import { NoticeView } from "./Notice";

/** "2 lights on", "No lights on"; null for a room with no light. */
export function lightsWords(lights: number, on: number): string | null {
  if (lights === 0) return null;
  return on === 0 ? "No lights on" : `${countOf(on, "light")} on`;
}

export default function RoomStrip({ strip, looks, canControl, onDevices, onScenes, onClose }: {
  /** What to show of the chosen room (pages/chosenRoom's stripContents). */
  strip: RoomStripContents;
  /** How every device looks (its lights' "Lights off"). */
  looks: LookSource;
  canControl: boolean;
  onDevices: (strip: RoomStripContents) => void;
  onScenes: (strip: RoomStripContents) => void;
  onClose: () => void;
}) {
  const { room, entityIds, lights, lightsOn: on, hasScenes } = strip;
  const said = lightsWords(lights.length, on);
  return (
    // ⚠️ ONE COMPACT LINE (owner, 2026-12-06: "it's pretty bad"): the room's name and its lights, then its buttons on
    // the same line while they fit, wrapping as a group under the name, left-aligned, never a lone button in the middle
    <NoticeView tone="info" icon={<MapPin size={16} aria-hidden />} onDismiss={onClose}>
      <span className="room-strip-name"><strong>{room}</strong>{said && <span className="vesta-notice-said"> · {said}</span>}</span>
      <span className="vesta-notice-actions">
        {/* the room's lights alone, through the lists' own "Turn all off": it asks first, as it does there */}
        {canControl && on > 0 && (
          <span className="vesta-notice-action"><BulkToggle devices={lights} looks={looks} words="Lights off" /></span>
        )}
        {/* ⚠️ THE ROOM'S TWO WAYS IN, ONE GROUP (UX review, 2026-12-06): beside Lights off on a phone, Scenes wrapped
            alone under Devices; the pair now wraps together (rules: controls that stop fitting wrap as a group) */}
        {(entityIds.length > 0 || hasScenes) && (
          <span className="vesta-notice-action-group">
            {entityIds.length > 0 && (
              <Button className="vesta-notice-action" icon={<List size={16} />} onClick={() => onDevices(strip)}>Devices</Button>
            )}
            {hasScenes && (
              <Button className="vesta-notice-action" icon={<Sparkles size={16} />} onClick={() => onScenes(strip)}>Scenes</Button>
            )}
          </span>
        )}
      </span>
    </NoticeView>
  );
}

/** The chosen room's strip, its contents read here, under the villa model's provider (useDeviceRows needs it): how
 *  every device looks, as the room's list reads it (its "Turn all off" too: Lights off). */
export function RoomStripFor({ room, devices, hasScenes, ...rest }: {
  room: string; devices: string[]; hasScenes: boolean;
} & Omit<Parameters<typeof RoomStrip>[0], "strip" | "looks">) {
  const { looks } = useDeviceRows();
  return <RoomStrip strip={stripContents(room, devices, looks, hasScenes)} looks={looks} {...rest} />;
}
