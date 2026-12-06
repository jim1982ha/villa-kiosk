// src/components/hud/RoomStrip.tsx
// A CHOSEN ROOM'S CONTROLS, IN ONE STRIP (owner, 2026-12-06: "tap a room: its controls in one strip"): choosing a room
// (the Rooms picker, a room chip's tap, Search's Go, the Rooms ring, a room line of the villa pictures) shows,
// just under the top bar in the notices' column, the room's name and its Devices (the room's list, what holding its chip opens) and its Scenes (only when it has some
// this profile may run). pages/chosenRoom says when it shows and what it holds (its lights too); this draws it, and it goes after the notices' time.
//
// ⚠️ A NOTICE'S SHAPE, IN THE NOTICES' COLUMN, NEVER OVER THE MAP'S BADGES: drawn by the notices' one piece
// (NoticeView), and its slot (Dashboard's `.room-strip`) is one of the HUD pieces the map keeps its room chips clear of (mapCover).

import { useEffect } from "react";
import { List, MapPin, Sparkles } from "lucide-react";
import Button from "@/components/common/Button";
import type { RoomStripContents } from "@/pages/chosenRoom";
import { ANNOUNCEMENT_NOTICE_MS } from "@/messages/announcements";
import { NoticeView } from "./Notice";

export default function RoomStrip({ strip, onDevices, onScenes, onClose }: {
  /** What to show of the chosen room (pages/chosenRoom's stripContents). */
  strip: RoomStripContents;
  onDevices: (strip: RoomStripContents) => void;
  onScenes: (strip: RoomStripContents) => void;
  onClose: () => void;
}) {
  const { room, entityIds, hasScenes } = strip;
  // ⚠️ IT GOES BY ITSELF, AS EVERY NOTICE (owner, 2026-12-06: "the notification with the Devices button shall disappear
  // by itself, as per the notification timer"): the notices' one time (ANNOUNCEMENT_NOTICE_MS), again for another room
  useEffect(() => {
    const t = setTimeout(onClose, ANNOUNCEMENT_NOTICE_MS);
    return () => clearTimeout(t);
  }, [room, onClose]);
  return (
    // ⚠️ THE ROOM AND ITS WAY TO ITS DEVICES (owner, 2026-12-06: "don't mention what devices are on or off, just show
    // the Devices button"): its name, then Devices (and Scenes when it has some) on the same line
    <NoticeView tone="info" icon={<MapPin size={16} aria-hidden />} onDismiss={onClose} inline>
      <span className="room-strip-name"><strong>{room}</strong>
        {entityIds.length === 0 && <span className="vesta-notice-said"> · No devices on the map</span>}</span>
      {(entityIds.length > 0 || hasScenes) && (
        <span className="vesta-notice-actions">
          <span className="vesta-notice-action-group">
            {entityIds.length > 0 && (
              <Button className="vesta-notice-action" icon={<List size={16} />} onClick={() => onDevices(strip)}>Devices</Button>
            )}
            {hasScenes && (
              <Button className="vesta-notice-action" icon={<Sparkles size={16} />} onClick={() => onScenes(strip)}>Scenes</Button>
            )}
          </span>
        </span>
      )}
    </NoticeView>
  );
}
