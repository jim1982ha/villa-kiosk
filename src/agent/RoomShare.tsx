// src/agent/RoomShare.tsx
// Headless. Shares the rooms THIS device resolved for the villa's devices with
// the add-on, where the agent's villa model uses them for any device Home
// Assistant has no area for.
//
// ⚠️ ONE OWNER OF THE RULE. "Which room is this device in" is resolveEntityRoom
// (config/devicePlace.ts): Home Assistant's area, else which drawn room the
// device's 3D anchor sits in. The second half exists only in a browser with
// the scene loaded — the add-on has no 3D model to ask — so the add-on does not
// re-derive it; it is told the answer the Kiosk already shows.
//
// Mounted for a profile that may see the agent (AgentProvider), the agent configured or not: each camera's motion
// sensor shared here is what the add-on takes a red mark's picture by (agentView.cameraMotions, owner 2026-12-13),
// a camera feature that needs no Agent.
// Written when the answer CHANGES, not on a timer and not on every page load:
// what this device last sent is remembered in its own storage, so a reload,
// or the tablet waking, sends nothing unless a room moved (a registry change
// or a re-calibration). Without storage (a private window) it falls back to
// once per page load.

import { useEffect, useMemo } from "react";
import { useConfig } from "@/config/ConfigContext";
import { useHA } from "@/ha/HAStateStore";
import { readString, writeString } from "@/utils/storedJson";
import { shareKioskRooms } from "./agentApi";
import { cameraMotions, deviceViews, roomsToShare } from "./agentView";

/** Let a burst of recalculations settle (a model load re-resolves every room). */
const SETTLE_MS = 5000;
const LAST_SENT_KEY = "villa:agent:rooms-sent";
let sentThisLoad: string | null = null;

export default function RoomShare() {
  const { resolvedRooms, config } = useConfig();
  const { entities } = useHA();
  // each device's name and category as the Kiosk shows them (agentView.deviceViews) — a STRING, so a state push that
  // changes no name or category changes nothing here (and never restarts the settle timer below)
  const viewsKey = JSON.stringify(deviceViews(config.entityMap, entities));
  const views = useMemo(() => JSON.parse(viewsKey) as ReturnType<typeof deviceViews>, [viewsKey]);
  // each camera's motion sensor (agentView.cameraMotions), a string for the same reason
  const motionKey = JSON.stringify(cameraMotions(config.entityMap, entities));
  const motion = useMemo(() => JSON.parse(motionKey) as Record<string, string>, [motionKey]);

  useEffect(() => {
    const share = roomsToShare(resolvedRooms, readString(LAST_SENT_KEY) ?? sentThisLoad, views, motion);
    if (!share) return;
    const t = setTimeout(() => {
      void shareKioskRooms(share.rooms, share.names, share.categories, share.cameraMotion).then((ok) => {
        if (!ok) return;
        sentThisLoad = share.key;
        writeString(LAST_SENT_KEY, share.key);
      });
    }, SETTLE_MS);
    return () => clearTimeout(t);
  }, [resolvedRooms, views, motion]);

  return null;
}
