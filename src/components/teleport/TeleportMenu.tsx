// src/components/teleport/TeleportMenu.tsx
// Room grid for instant navigation: tap a card to go there, plus add/remove.
//
// The long-press/right-click "re-anchor this room to where I'm standing"
// gesture that used to live here is GONE, along with the per-room saved
// overview pose it wrote. Framing a room is now derived from the floor plan
// itself (roomShot.ts fits the room's real polygon),
// so a hand-saved viewpoint was not just redundant but actively worse: it
// froze one person's one-time eyeballed zoom in config, and a shot that
// wasn't tight enough also left that room's badges grouped on arrival.
// Deleting it removed the hold-vs-scroll touch arbitration this grid needed
// purely to host the gesture.

import { X, MapPin, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useModalA11y } from "@/hooks/useModalA11y";
import { useConfig } from "@/config/ConfigContext";
import { useProfile } from "@/auth/ProfileContext";
import { roleCan } from "@/auth/permissions";
import AskDialog from "@/components/common/AskDialog";
import { addRoom, removeRoom as roomRemoved } from "@/config/mappingEdits";
import type { TeleportPoint, Vec3 } from "@/types/scene.types";
import type { SceneManager } from "@/babylon/SceneManager";
import Button, { buttonClass } from "@/components/common/Button";
import { roomsInOrder } from "@/components/hud/roomDial";

interface Props {
  manager: SceneManager | null;
  currentFloor: number;
  onClose: () => void;
  /** Go to the room: the view frames it and its strip shows its controls (Dashboard's chooseRoom).
   *  ⚠️ NO LIST BUTTON ON A ROOM ANY MORE (owner, 2026-12-06): its corner list icon was a second way to the room's
   *  list; the room's strip has it ("Devices"), whatever way the room was chosen. */
  onTeleport: (point: TeleportPoint) => void;
}

/** A room card's corner button (the small button over a photo, common/Button's drawing; a span, as a card is a button
 *  and a button holds no other): a press on it is not a press on the card. */
function CornerButton({ label, onPress, children }: {
  label: string; onPress: () => void; children: ReactNode;
}) {
  return (
    <span role="button" tabIndex={-1} className={buttonClass({ on: "photo", small: true, wordless: true, })}
      onClick={(e) => { e.stopPropagation(); onPress(); }} data-tip={label} aria-label={label}>
      {children}
    </span>
  );
}

export default function TeleportMenu({ manager, currentFloor, onClose, onTeleport }: Props) {
  const { config, update } = useConfig();
  // A to Z, as the ring lists them (roomDial.roomsInOrder)
  const points = roomsInOrder(config.teleportPoints);
  /** Which in-app dialog is open, if any — see AskDialog for why these are not
   *  `prompt`/`confirm`/`alert`. `null` means none. */
  const [ask, setAsk] = useState<{ kind: "add" } | { kind: "remove"; name: string } | null>(null);
  // ⚠️ THE ROOMS ARE THE OWNER'S TO ADD AND REMOVE (owner, 2026-11-10: "only for the owner"): the list is shared by
  // every screen, and only a profile that may change the shared setup sends it (config/DeviceConfigSync's own gate).
  // Anyone else's "Add room here" stayed on that one device and was replaced at the next sync with no word, so the two
  // buttons are not drawn for them.
  const mayEdit = roleCan(useProfile().role, "editConfig");
  // a dialog as every other: Escape and Back close it, the keyboard stays inside it (it answered Back alone)
  const dialog = useModalA11y(onClose);

  /**
   * "Where am I standing" — captured from whichever camera is ACTUALLY
   * active, for a NEW room only. The Rooms menu can be opened from either
   * mode, but the first-person camera goes dormant (input detached, position
   * frozen) while browsing in overview, so reading it there returns a stale
   * pose from wherever it was last left rather than what's on screen.
   *
   * In overview there is no first-person look direction to derive a standing
   * position from, so one is synthesized from the orbit target (the same
   * fallback SceneManager uses for its own calibrated rooms) purely so a
   * later first-person teleport to this room lands somewhere sane. Nothing
   * about the current ZOOM/angle is stored — that is re-derived per room from
   * its floor-plan footprint every time it's visited.
   */
  // ⚠️ THE SCENE IS PASSED, NEVER ASSUMED (owner, 2026-11-24): a device showing the villa pictures has no scene at
  // all, and `manager!` here held only by its caller's guard. No Babylon import either (the 3D engine is not
  // downloaded there): the look direction is the camera's own target, less its position.
  const captureCurrentPose = (m: SceneManager): { position: Vec3; target: Vec3 } => {
    if (m.getViewMode() === "overview") {
      const pose = m.overview.getPose();
      const position = { x: round(pose.target.x), y: round(config.eyeHeight), z: round(pose.target.z) };
      return { position, target: { x: position.x, y: position.y, z: position.z + 1.5 } };
    }
    const cam = m.camera.camera;
    const pos = cam.position;
    const aim = cam.getTarget();
    const len = Math.hypot(aim.x - pos.x, aim.y - pos.y, aim.z - pos.z) || 1;
    const dir = { x: (aim.x - pos.x) / len, y: (aim.y - pos.y) / len, z: (aim.z - pos.z) / len };
    return {
      position: { x: round(pos.x), y: round(pos.y), z: round(pos.z) },
      target: { x: round(pos.x + dir.x), y: round(pos.y + dir.y), z: round(pos.z + dir.z) },
    };
  };

  // ⚠️ THIS IS WHERE `roomKey` WAS MISSING, AND IT IS THE ONE PLACE THAT
  // CREATES THE DATA (/dry-audit, 2026-08-18). Forty-three sites across the app
  // compare room names through `roomKey` — case- and whitespace-insensitively —
  // and this file compared them raw, so typing "Kitchen" while "kitchen "
  // already existed produced TWO teleport points for ONE room. Every consumer
  // then collapsed them back to a single room, leaving two rows in this grid
  // pointing at different poses and no way to tell which was which.
  //
  // Worse than a local glitch: `teleportPoints` is a SHARED config key, so the
  // duplicate syncs to every client in the villa. A rule honoured at every
  // reader and absent at the writer is the exact shape this audit exists to
  // find.
  /** Returns a rejection string for AskDialog, or nothing on success. */
  const addRoomHere = (name: string): string | void => {
    if (!manager) return "The scene is not ready yet.";
    // config/mappingEdits.addRoom: the name kept as typed, a clash (whatever its case) refused — and the list built
    // from the config as it is when the edit runs, never the one this menu captured.
    // Rejected INLINE rather than through a second dialog: the native flow was
    // prompt → alert → prompt, which threw away what was typed and asked twice.
    const { position, target } = captureCurrentPose(manager);
    const room = addRoom({ name, floor: currentFloor, position, target });
    const clash = room.clash(config);
    if (clash) return clash;
    update(room.edit);
    setAsk(null);
  };

  const removeRoom = (name: string) => {
    // By KEY, whatever case it was typed in (config/mappingEdits.removeRoom), against the latest config.
    update(roomRemoved(name));
  };

  return (
    <>
    {ask?.kind === "add" && (
      <AskDialog
        title="Add room"
        input={{ label: "Name this room or viewpoint", placeholder: "e.g. Kitchen" }}
        confirmLabel="Add"
        onConfirm={addRoomHere}
        onCancel={() => setAsk(null)}
      />
    )}
    {ask?.kind === "remove" && (
      <AskDialog
        title="Remove room"
        message={`Remove "${ask.name}"? This only deletes the saved viewpoint, not the room itself.`}
        confirmLabel="Remove"
        danger
        onConfirm={() => { removeRoom(ask.name); setAsk(null); }}
        onCancel={() => setAsk(null)}
      />
    )}
    // ⚠️ A CLICK BESIDE THE ROOMS CLOSES THEM (owner, 2026-12-06: "the same way other modals close when clicking
    // outside the window"): this window fills the screen, so "outside" is anywhere that is not a room or a button
    <div className="teleport-grid" ref={dialog} role="dialog" aria-modal="true" aria-label="Rooms"
      onClick={(e) => {
        if (ask) return;
        const t = e.target as Element;
        if (!t.closest("button, [role=button], a, input, select, textarea, label")) onClose();
      }}>
      <Button on="map" icon={<X size={22} />} label="Close rooms menu" onClick={onClose}
        style={{
          position: "absolute",
          top: "calc(16px + env(safe-area-inset-top, 0px))",
          right: "calc(20px + env(safe-area-inset-right, 0px))",
        }} />
      <h2>Rooms</h2>
      <div className="tp-cards">
        {points.map((p) => (
          <button
            key={p.name}
            className="tp-card"
            style={p.thumbnail ? { backgroundImage: `url(${p.thumbnail})` } : undefined}
            onClick={() => onTeleport(p)}
            data-tip={`Go to ${p.name}`}
          >
            <div className="scrim" />
            {p.floor !== currentFloor && <span className="floor-tag">F{p.floor}</span>}
            <span className="tp-card-tools">
              {mayEdit && (
                <CornerButton label={`Remove room ${p.name}`} onPress={() => setAsk({ kind: "remove", name: p.name })}>
                  <Trash2 size={16} />
                </CornerButton>
              )}
            </span>
            <span>{p.name}</span>
          </button>
        ))}

        {mayEdit && (
        <button className="tp-card tp-add" onClick={() => setAsk({ kind: "add" })} data-tip="Add current viewpoint as a room">
          <Plus size={26} />
          <span>Add room here</span>
        </button>
        )}
      </div>
      <p className="muted center mt body-text">
        <MapPin size={16} /> Tap a room to go there and show its controls.
      </p>
    </div>
    </>
  );
}

const round = (n: number) => Math.round(n * 100) / 100;
