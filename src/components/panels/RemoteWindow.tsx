// src/components/panels/RemoteWindow.tsx
// A player's remote (owner, 2026-12-21: a tap on the Now on row's logo "will open a new modal with a virtual remote";
// he picked design 5, the apps first, "but add the volume rocker on the right (same as artifact #6), and make sure the
// App bar is slidable on touch screens, + there is left/right button for non-touch screens"). Over the device's
// window; its Close (and Escape, Back, a tap outside) goes back to it. What it draws is what the device offers
// (config/tvRemote): a key it does not offer is not drawn.

import { scrollBehaviour } from "@/hooks/useInView";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, House, Minus, Plus, Undo2, Volume2, VolumeX } from "lucide-react";
import Window, { WindowHeader } from "@/components/common/Window";
import ModalFooter from "@/components/common/ModalFooter";
import Button from "@/components/common/Button";
import AppMark from "./AppMark";
import { useHA } from "@/ha/HAStateStore";
import { useConfig } from "@/config/ConfigContext";
import { deviceRoom } from "@/config/devicePlace";
import { isCurrentApp, linkedEntityIds, remoteKeys, type NavKey, type RemoteCall, type RemoteKeys } from "@/config/tvRemote";
import { tapFeedback } from "@/utils/haptics";

/** The remote keys of `entityId`'s device (config/tvRemote), as the villa shows them now. */
export function useRemoteKeys(entityId: string): RemoteKeys {
  const { entities, entityDeviceIds, deviceUnits, deviceTwins } = useHA();
  const linked = useMemo(() => linkedEntityIds(entityId, entityDeviceIds, deviceUnits, deviceTwins),
    [entityId, entityDeviceIds, deviceUnits, deviceTwins]);
  return remoteKeys(entityId, entities, linked);
}

export default function RemoteWindow({ title, entityId, source, onClose }: {
  title: string;
  entityId: string;
  /** What it shows now (its Now on row's, the last one while it reports none), on the header's tile. */
  source: string;
  onClose: () => void;
}) {
  const keys = useRemoteKeys(entityId);
  const { ws } = useHA();
  const { resolvedRooms } = useConfig();
  const room = deviceRoom(resolvedRooms, entityId);
  const send = (call: RemoteCall | undefined) => {
    if (!call) return;
    tapFeedback();
    void ws.callService(call.domain, call.service, call.data, { entity_id: call.target });
  };
  const { nav, volume, mute, apps } = keys;
  const pad = nav.up || nav.down || nav.left || nav.right || nav.ok;
  const arrow = (k: NavKey, icon: ReactNode, label: string) => nav[k] &&
    <button type="button" className={`dpad-arrow ${k}`} aria-label={label} onClick={() => send(nav[k])}>{icon}</button>;
  return (
    <Window kind="device" label={`${title} Remote`} onClose={onClose} className="panel-modal remote-window"
      layer="panel-modal-backdrop" zIndex="var(--z-panel-modal)">
      <WindowHeader focus title={title} icon={<AppMark source={source} size={52} className="remote-mark" decorative />}
        under={room ? `${room} · Remote` : "Remote"} />
      <div className="modal-body remote-body">
        {apps && <AppStrip options={apps.options} current={apps.current} onOpen={(name) => send(apps.open(name))} />}
        {(pad || volume) && (
          <div className="remote-pad-row">
            {pad && (
              <div className="dpad">
                {arrow("up", <ChevronUp size={30} />, "Up")}
                {arrow("right", <ChevronRight size={30} />, "Right")}
                {arrow("down", <ChevronDown size={30} />, "Down")}
                {arrow("left", <ChevronLeft size={30} />, "Left")}
                {nav.ok && <button type="button" className="dpad-ok" onClick={() => send(nav.ok)}>OK</button>}
              </div>
            )}
            {volume && (
              <div className="rocker" role="group" aria-label="Volume">
                <button type="button" className="rocker-btn" aria-label="Volume Up" disabled={!volume.up} onClick={() => send(volume.up)}><Plus size={24} /></button>
                <span className="rocker-level">{volume.level !== undefined && <b>{volume.level}</b>}<span>Volume</span></span>
                <button type="button" className="rocker-btn" aria-label="Volume Down" disabled={!volume.down} onClick={() => send(volume.down)}><Minus size={24} /></button>
              </div>
            )}
          </div>
        )}
        {(nav.back || nav.home || mute) && (
          <div className="remote-keys">
            {nav.back && <Button icon={<Undo2 size={20} />} onClick={() => send(nav.back)}>Back</Button>}
            {nav.home && <Button icon={<House size={20} />} onClick={() => send(nav.home)}>Home</Button>}
            {mute && <Button icon={mute.on ? <Volume2 size={20} /> : <VolumeX size={20} />} lit={mute.on}
              onClick={() => send(mute.set(!mute.on))}>{mute.on ? "Unmute" : "Mute"}</Button>}
          </div>
        )}
      </div>
      <ModalFooter onClose={onClose} />
    </Window>
  );
}

/** The apps, one row: slid by a finger on a touch screen; on a screen with a mouse, its arrows at both ends slide it a
 *  page at a time, the one with nothing more on its side dimmed; none when every app fits (owner, 2026-12-21). The app shown now is ringed. */
function AppStrip({ options, current, onOpen }: { options: string[]; current: string | undefined; onOpen: (name: string) => void }) {
  const strip = useRef<HTMLDivElement | null>(null);
  const [ends, setEnds] = useState({ start: true, end: true });
  // ⚠️ ONCE PER LIST, NOT PER PUSH (review, 2026-12-21): the keys are read again at every state the villa sends, each
  // time a new list; keyed by its words, the row is not pulled back to the app shown while a finger slides it
  const listKey = options.join("\u0000");
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const read = () => setEnds({ start: el.scrollLeft <= 1, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 });
    read();
    el.addEventListener("scroll", read, { passive: true });
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => { el.removeEventListener("scroll", read); seen.disconnect(); };
  }, [listKey]);
  // the one shown now in view, on open only
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>(".app-pick.on")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, []);
  const slide = (dir: 1 | -1) => strip.current?.scrollBy({ left: dir * strip.current.clientWidth * 0.8, behavior: scrollBehaviour() });
  return (
    <div className="field remote-apps">
      <span className="eyebrow">Applications</span>
      <div className="app-strip-frame">
        {!(ends.start && ends.end) && <Button className="app-strip-arrow" label="Previous Applications" icon={<ChevronLeft size={20} />}
          disabled={ends.start} onClick={() => slide(-1)} />}
        <div className="app-strip" ref={strip}>
          {options.map((name) => {
            const on = isCurrentApp(name, current, options);
            return (
              <button type="button" key={name} className={`app-pick${on ? " on" : ""}`} aria-pressed={on} onClick={() => onOpen(name)}>
                <AppMark source={name} size={52} className="app-pick-mark" decorative />
                <span>{name}</span>
              </button>
            );
          })}
        </div>
        {!(ends.start && ends.end) && <Button className="app-strip-arrow" label="Next Applications" icon={<ChevronRight size={20} />}
          disabled={ends.end} onClick={() => slide(1)} />}
      </div>
    </div>
  );
}
