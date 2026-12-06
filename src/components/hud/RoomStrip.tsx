// src/components/hud/RoomStrip.tsx
// A CHOSEN ROOM'S CONTROLS, IN ONE STRIP (owner, 2026-12-06: "tap a room: its controls in one strip"): choosing a room
// (the Rooms picker, a room chip's tap, Search's Go, the Rooms ring, a room line of the villa pictures) shows,
// just under the top bar in the notices' column, "<Room> · N lights on" and what can be done there: Lights off (only
// while one is on), its Devices (the room's list, what holding its chip opens) and its Scenes (only when it has some
// this profile may run). Dashboard says when it shows and closes; this draws it.
//
// ⚠️ A NOTICE'S SHAPE, IN THE NOTICES' COLUMN, NEVER OVER THE MAP'S BADGES: drawn by the notices' one piece
// (NoticeView), and its slot (Dashboard's `.room-strip`) is one of the HUD pieces the map keeps its room chips clear of (mapCover).

import { List, MapPin, Sparkles } from "lucide-react";
import Button from "@/components/common/Button";
import BulkToggle from "@/components/panels/BulkToggle";
import { useDeviceRows } from "@/components/panels/useDeviceRows";
import { useHA } from "@/ha/HAStateStore";
import { deviceLook } from "@/utils/deviceActivity";
import { useConfig } from "@/config/ConfigContext";
import { effectiveCategory, subjectOf } from "@/config/EntityCategories";
import { countOf } from "@/utils/countOf";
import { NoticeView } from "./Notice";

/** "2 lights on", "No lights on"; null for a room with no light. */
export function lightsWords(lights: number, on: number): string | null {
  if (lights === 0) return null;
  return on === 0 ? "No lights on" : `${countOf(on, "light")} on`;
}

export default function RoomStrip({ room, entityIds, hasScenes, canControl, onDevices, onScenes, onClose }: {
  room: string;
  /** The room's devices, as its list shows them (Dashboard's roomDevices). */
  entityIds: readonly string[];
  /** The room has scenes this profile may run. */
  hasScenes: boolean;
  canControl: boolean;
  onDevices: () => void;
  onScenes: () => void;
  onClose: () => void;
}) {
  const { entities } = useHA();
  // how every device looks, as the room's list reads it (its "Turn all on/off" too)
  const { looks } = useDeviceRows();
  const { config } = useConfig();
  // ⚠️ A LIGHT IS WHAT THE MAP DRAWS AS ONE (owner, 2026-12-06: a lamp on a wall switch was left out): the room's
  // devices whose category is light, as their badges are, not only the `light.*` entities
  const lights = entityIds.filter((id) => entities[id]
    && effectiveCategory(subjectOf(id, config.entityMap[id], entities[id], looks.typeOf(id))) === "light").map((id) => entities[id]);
  const on = lights.filter((e) => deviceLook(e.entity_id, looks).power === "on").length;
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
              <Button className="vesta-notice-action" icon={<List size={16} />} onClick={onDevices}>Devices</Button>
            )}
            {hasScenes && (
              <Button className="vesta-notice-action" icon={<Sparkles size={16} />} onClick={onScenes}>Scenes</Button>
            )}
          </span>
        )}
      </span>
    </NoticeView>
  );
}
