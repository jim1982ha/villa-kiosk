// src/components/hud/RoomLabel.tsx
// The room's name over the map as the villa arrives in it: a short notice, the notices' short time.
import { useEffect, useState } from "react";
import { SHORT_NOTICE_MS } from "@/messages/announcements";

export default function RoomLabel({ room }: { room: string | null }) {
  const [visible, setVisible] = useState(false);
  const [shown, setShown] = useState<string | null>(room);

  useEffect(() => {
    if (!room) {
      setVisible(false);
      return;
    }
    setShown(room);
    setVisible(true);
    const t = setTimeout(() => setVisible(false), SHORT_NOTICE_MS);
    return () => clearTimeout(t);
  }, [room]);

  if (!visible || !shown) return null;
  return <div className="room-label room-title">{shown}</div>;
}
