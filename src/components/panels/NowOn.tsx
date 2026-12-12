// src/components/panels/NowOn.tsx
// What a device that is on shows (owner, 2026-12-11, option 3 of the mock-ups): its app's logo or a plain icon on a
// white tile, "Now on", the source's name, and in its pill: a player's Play / Pause (owner, 2026-12-12), any other
// device's activity in that state's tone. Drawn by ControlFrame under the power button, where a player's Play / Pause
// button was (owner, 2026-12-12), whenever windowState gives a `nowOn`; it follows the device as it changes app.

import AppMark from "./AppMark";
import StatusPill from "./StatusPill";
import PlayPause from "./PlayPause";
import type { NowOnRow } from "@/config/windowState";
import type { HassEntity } from "@/types/ha.types";

export default function NowOn({ row, entity, entityId }: { row: NowOnRow; entity: HassEntity | undefined; entityId: string }) {
  // `mt`: apart from the power button above it, as the Play / Pause row it replaced (owner's screenshot, 2026-12-12)
  return (
    <div className="now-on mt">
      <div className="app-tile now-on-mark"><AppMark source={row.source} size={36} decorative /></div>
      <div className="now-on-text">
        <span className="now-on-label">Now on</span>
        <span className="now-on-name">{row.source}</span>
      </div>
      {row.player
        ? <PlayPause entity={entity} entityId={entityId} />
        : <StatusPill inline tone={row.activity.tone}>{row.activity.text}</StatusPill>}
    </div>
  );
}
