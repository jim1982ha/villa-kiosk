// src/components/hud/SearchWindow.tsx
// Search and quick control (owner-approved review P3-03, 2026-11-21): one box finds the rooms to fly to, the devices
// this profile may switch and the scenes it may run. What is listed is config/quickSearch's; every piece is the one
// the app already has: a device is the summary lists' own row (useDeviceRows: its switch, its unlock and "ask before
// switching" questions), a room's Go is the Rooms window's fly-to, a scene asks the scenes' own question.
// ⚠️ BEFORE ANYTHING IS TYPED IT SUGGESTS (owner, 2026-12-06: it was blank until typing): this profile's scenes, the
// Scene menu's own list, and the rooms (quickSearch); typing narrows them and adds the devices.

import { useMemo, useState } from "react";
import { MapPin, Search, Sparkles } from "lucide-react";
import Window, { WindowHeader } from "@/components/common/Window";
import ModalFooter from "@/components/common/ModalFooter";
import SearchPicker from "@/components/common/SearchPicker";
import EmptyLine from "@/components/common/EmptyLine";
import Button from "@/components/common/Button";
import { Pager, usePaged } from "@/components/common/Paged";
import { useConfig } from "@/config/ConfigContext";
import { useHA } from "@/ha/HAStateStore";
import { useProfile } from "@/auth/ProfileContext";
import { ROLE_LABELS } from "@/auth/roles";
import { useVillaModel } from "@/config/VillaModel";
import { useDeviceSearch } from "@/hooks/useDeviceSearch";
import { useSceneConfirm } from "@/hooks/useSceneConfirm";
import { useDeviceRows } from "@/components/panels/useDeviceRows";
import { quickSearch } from "@/config/quickSearch";
import type { HaSceneInfo } from "@/config/haScenes";
import type { TeleportPoint } from "@/types/scene.types";

export default function SearchWindow({ scenes, onClose, onGoToRoom, onOpenEntity }: {
  scenes: HaSceneInfo[];
  onClose: () => void;
  /** Fly to a room (the Rooms window's own). */
  onGoToRoom: (point: TeleportPoint) => void;
  /** Open a device's own window. */
  onOpenEntity: (entityId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const { config } = useConfig();
  const { entities } = useHA();
  const { role } = useProfile();
  const { visibleEntities, accessFor } = useVillaModel();
  const src = useDeviceSearch();
  const { renderRow } = useDeviceRows();
  const scene = useSceneConfirm();

  // what this profile may list and switch: the one answer (auth/deviceAccess), as the tiles and the map ask it
  const access = useMemo(() => accessFor(role), [accessFor, role]);
  const listed = useMemo(() => Object.keys(visibleEntities).filter(access.has).sort(), [visibleEntities, access]);
  const found = quickSearch(query, {
    devices: listed,
    mayControl: access.controls,
    src, rooms: config.teleportPoints, scenes,
  });
  const nothing = query.trim() && !found.rooms.length && !found.devices.length && !found.scenes.length;
  // ⚠️ LONG LISTS ARE PAGES OF TEN (rules: Design), each section its own pages (common/Paged)
  const rooms = usePaged(found.rooms, undefined, { of: query });
  const devices = usePaged(found.devices, undefined, { of: query });
  const sceneList = usePaged(found.scenes, undefined, { of: query });

  // ⚠️ ONE HEADING FOR EVERY SECTION (UX review, 2026-12-06: Scenes was a spaced-capitals eyebrow tight under the box,
  // Rooms a plain bold heading): the typed results' summary-section heading, its spacing between sections
  const scenesShown = found.scenes.length > 0 && (
    <div className="summary-section">
      <div className="summary-section-heading"><span>Scenes</span></div>
      <div className="summary-room-scenes-row">
        {sceneList.page.map((s) => (
          <Button icon={<Sparkles size={16} />} key={s.entityId} onClick={() => scene.ask(s)}>{s.name}</Button>
        ))}
      </div>
      <Pager paged={sceneList} />
    </div>
  );

  return (
    <Window kind="content" label="Search" onClose={onClose} className="settings-modal search-window">
      <WindowHeader title="Search" icon={<Search size={22} />} />
      <div className="modal-body">
        {/* ⚠️ A SENTENCE, NOT AN EYEBROW (owner, 2026-12-06): under the title it was drawn in capitals */}
        {role && <p className="muted body-text">Items the {ROLE_LABELS[role]} profile may control</p>}
        <SearchPicker text={{ value: query, onChange: setQuery }} rows={() => []} onPick={() => {}} startOpen
          placeholder="Search devices, rooms and scenes" clear={!!query && { label: "Clear Search", run: () => setQuery("") }} />
        {nothing && <EmptyLine>No Matching Records for “{query.trim()}”</EmptyLine>}
        {/* an empty box: the scenes first, then the rooms */}
        {!query.trim() && scenesShown}
        {found.rooms.length > 0 && (
          <div className="summary-section">
            <div className="summary-section-heading"><span>Rooms</span></div>
            <div className="summary-entity-grid">
              {/* ⚠️ THE WHOLE ROW GOES THERE, as a device's row opens it and "Which room?" does (owner, 2026-12-23): only a
                  small "Go" at its end took the tap */}
              {rooms.page.map((r) => (
                <button key={r.name} type="button" className="room-choice-row" data-tip={`Go to ${r.name}`}
                  onClick={() => { onClose(); onGoToRoom(r); }}>
                  <MapPin size={16} className="room-choice-icon" aria-hidden />
                  <span className="room-choice-name">{r.name}</span>
                </button>
              ))}
            </div>
            <Pager paged={rooms} />
          </div>
        )}
        {found.devices.length > 0 && (
          <div className="summary-section">
            <div className="summary-section-heading"><span>Devices</span></div>
            <div className="summary-entity-grid">
              {devices.page.map((id) => entities[id] && renderRow(entities[id], {
                canControl: true, onOpen: (entityId) => { onClose(); onOpenEntity(entityId); } }))}
            </div>
            <Pager paged={devices} />
          </div>
        )}
        {query.trim() && scenesShown}
      </div>
      <ModalFooter onClose={onClose} />
      {scene.dialog}
    </Window>
  );
}
