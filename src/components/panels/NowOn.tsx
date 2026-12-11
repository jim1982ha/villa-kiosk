// src/components/panels/NowOn.tsx
// What a device that is on shows (owner, 2026-12-11, option 3 of the mock-ups): its app's logo or a plain icon on a
// white tile, "Now on", the source's name, and what it is doing with it (Playing, Paused) in that state's tone. Drawn
// by ControlFrame in place of the pill whenever the pill says a source (reading.controlPill's `showing`); it follows
// the device as it changes app.

import AppMark from "./AppMark";
import StatusPill from "./StatusPill";

export default function NowOn({ source, activity, activityTone }: { source: string; activity: string; activityTone: string }) {
  return (
    <div className="now-on">
      <div className="app-tile now-on-mark"><AppMark source={source} size={36} decorative /></div>
      <div className="now-on-text">
        <span className="now-on-label">Now on</span>
        <span className="now-on-name">{source}</span>
      </div>
      <StatusPill inline tone={activityTone}>{activity}</StatusPill>
    </div>
  );
}
