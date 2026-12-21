// src/components/panels/NowOn.tsx
// What a device that is on shows (owner, 2026-12-11, option 3 of the mock-ups): its source's logo on its tile (AppMark),
// "Now on", the source's name, and in its pill: a player's Play / Pause (owner, 2026-12-12), any other device's activity
// in that state's tone. Drawn by ControlFrame under the power button, where a player's Play / Pause button was (owner,
// 2026-12-12), whenever windowState gives a `nowOn`; it follows the device as it changes app.

import AppMark from "./AppMark";
import { useRemoteKeys } from "./RemoteWindow";
import { hasRemote } from "@/config/tvRemote";
import StatusPill from "./StatusPill";
import PlayPause from "./PlayPause";
import type { NowOnRow } from "@/config/windowState";
import type { HassEntity } from "@/types/ha.types";

export default function NowOn({ row, entity, entityId, title, onRemote }: {
  row: NowOnRow; entity: HassEntity | undefined; entityId: string;
  /** The device's window title. */
  title: string;
  /** Opens the device's remote (ControlFrame holds it), drawn only when the device offers a key. */
  onRemote: () => void;
}) {
  const remote = hasRemote(useRemoteKeys(entityId));
  // ⚠️ ITS LOGO OPENS ITS REMOTE (owner, 2026-12-21), when the device offers any key (config/tvRemote)
  const mark = <AppMark source={row.source} size={56} className="now-on-mark" decorative />;
  // `mt`: apart from the power button above it, as the Play / Pause row it replaced (owner's screenshot, 2026-12-12)
  return (
    <div className="now-on mt">
      {remote
        ? <button type="button" className="now-on-remote" aria-label={`Open the remote of ${title}`} data-tip="Remote"
            onClick={onRemote}>{mark}</button>
        : mark}
      <div className="now-on-text">
        <span className="now-on-label">Now on</span>
        <span className="now-on-name">{row.source}</span>
      </div>
      {row.player
        ? <PlayPause entity={entity} entityId={entityId} />
        : row.activity && <StatusPill inline tone={row.activity.tone}>{row.activity.text}</StatusPill>}
    </div>
  );
}
