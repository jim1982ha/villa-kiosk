// src/components/hud/FirstRunTips.tsx
// One-time orientation card for a kiosk's first-ever login (see
// utils/viewPrefs.ts's hasSeenFirstRunTips for the per-device "seen" gate).
// Addresses two related gaps at once rather than as separate, competing
// overlays: the HUD's icon-only chrome has no text labels to learn from, and
// several controls' long-press actions had no discovery path beyond a hover
// tooltip (useless on a touchscreen kiosk). A non-blocking card, not a guided
// tour — dismiss by tapping the backdrop or "Got it", never shown again on
// this device either way (a guest apart: below).

// ⚠️ THE TASKS FIRST, NOT THE GESTURES (owner, 2026-12-06: a guest's first minute teaches the tasks): switching a
// light, going to a room, finding anything, the doors. Every profile is taught them; the others keep the hold and the
// colours below them. A guest is shown them at each sign-in until "Don't show again" (utils/viewPrefs); every other
// profile once per device, as before.
// ⚠️ THE HOLD NAMES ITS BUTTONS, NO DOT (owner, 2026-12-14): "A button with a small dot also does something extra" was
// taught while only the home icon wore a dot, until a default view was saved; the line names the buttons with a hold
// this screen draws, from their one definition (config/holdActions), as does the Rooms line.

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import Window, { WindowHeader } from "@/components/common/Window";
import { Hand, Info, LayoutGrid, Lightbulb, Lock, Search, ToggleRight } from "lucide-react";
import { guestTipsOff, guestTipsShownThisSignIn, hasSeenFirstRunTips, markFirstRunTipsSeen, turnGuestTipsOff } from "@/utils/viewPrefs";
import ModalFooter from "@/components/common/ModalFooter";
import { useProfile } from "@/auth/ProfileContext";
import { useConfig } from "@/config/ConfigContext";
import { useSummaryTiles } from "./SummaryBar";
import { useVillaModel } from "@/config/VillaModel";
import type { Role } from "@/auth/roles";
import { roleCan } from "@/auth/permissions";
import { MAP_KEYS_TAB } from "./MapKeys";
import { useConversation } from "@/messages/ConversationContext";
import { FLOOR, ROOMS, holdNames, joinedOr, tapAndHold, type HoldPlaces } from "@/config/holdActions";

/** Whether the Quick tips are up, and its setter (the map legend's "Show the tips again" sets it too). They come up at
 *  a sign-in: a guest's each one until "Don't show again", any other profile's first on this device. */
export function useFirstRunTips(): [boolean, Dispatch<SetStateAction<boolean>>] {
  const { role } = useProfile();
  const [shown, setShown] = useState(false);
  const was = useRef<Role | null>(null);
  useEffect(() => {
    const before = was.current;
    was.current = role;
    if (role === before) return;
    if (role !== "guest") {
      guestTipsShownThisSignIn(false);
      if (role && !hasSeenFirstRunTips()) setShown(true);
      return;
    }
    if (guestTipsOff() || guestTipsShownThisSignIn()) return;
    guestTipsShownThisSignIn(true);
    setShown(true);
  }, [role]);
  return [shown, setShown];
}

export default function FirstRunTips({ onClose, places }: {
  onClose: () => void;
  /** Where the villa view draws its buttons with a hold (Ask VESTA's is read here, from the conversation). */
  places: Omit<HoldPlaces, "askTalks">;
}) {
  const { role } = useProfile();
  const guest = role === "guest";
  // the buttons with a hold on this screen, as the Quick tips call them (Ask VESTA's only where it talks: HUD askIdle)
  const { thread, talker } = useConversation();
  const holds = holdNames({ ...places, askTalks: thread.shown && !!talker });
  const [off, setOff] = useState(false);
  const dismiss = () => {
    if (!guest) markFirstRunTipsSeen();
    else if (off) turnGuestTipsOff();
    onClose();
  };
  // the lock tile as the bottom bar draws it: its own word ("Locks", or "Door Lock" for one), only where it is drawn
  const { config } = useConfig();
  const lockTile = useSummaryTiles().deviceTiles.find((t) => t.kind === "locks");
  const locks = config.showSummaryBar === false ? undefined : lockTile;
  // the lights family as this profile's one answer has it (auth/deviceAccess: family)
  const lights = useVillaModel().accessFor(role).family("light");
  const one = locks?.entityIds.length === 1;
  const doors = locks?.canControl ? (one ? "lock or unlock the door" : "lock or unlock the doors")
    : one ? "view the door's lock status" : "view the doors' lock status";
  // ── THE WHOLE DIALOG CONTRACT, NOT HALF OF IT (2.433.0) ──────────────────
  // This called `useBackToClose` directly and had no focus trap, no Escape and
  // no focus restore — it did one quarter of what every other surface sharing
  // the `.modal-backdrop` shell does. `useModalA11y` registers back-to-close
  // ITSELF (see its line 58: "registered here rather than per surface, because
  // 'this is a dialog' is the whole of what qualifies something"), so the old
  // call was the exact duplicate that hook exists to absorb.
  //
  // The gap mattered most here of anywhere. useModalA11y's own header names the
  // failure: behind every dialog sits the full-screen Babylon canvas and the
  // whole HUD, so a Tab out of an open dialog "walked into the live villa
  // controls underneath, still visually covered by the scrim — the user could
  // then click a light they couldn't see". This card is shown on a kiosk's
  // FIRST-EVER login, to someone who has never seen the app, and it is the one
  // surface whose entire job is teaching the controls it was letting them
  // blunder into.
  //
  // Found by /dry-audit's negative space: `grep -L useModalA11y` over everything
  // rendering the modal shell. RoomChoiceSheet's header documents the same
  // journey one step further along — it composed BasePanel to stop hand-rolling
  // this. Composing the panel shell here too is the tidier end state; the hook
  // is the part that was a defect.
  return (
    // panel-modal-backdrop/panel-modal: this is short content, so on mobile it
    // gets the same small centered rounded card as the device panel — without
    // these it fell through to the base full-screen top-anchored sheet meant
    // for long forms (Settings), which is why it rendered up at the top with a
    // big empty area below instead of centered like every other popup.
    // ⚠️ AS TALL AS ITS TIPS (UX review, 2026-12-06: a phone's card was mostly empty under four short tips): a few
    // lines read and acknowledged, a question box's own size (Window kind "question"), never a window of content's
    <Window kind="question" label="Quick Reference" onClose={dismiss} className="panel-modal"
      layer="panel-modal-backdrop first-run-backdrop">
      <WindowHeader title="Quick Reference" />
      <div className="modal-body">
        <ul className="first-run-tip-list">
          {lights && (
            <li>
              <Lightbulb size={18} />
              <span>Tap a light to switch it on or off.</span>
            </li>
          )}
          {/* ⚠️ Rooms is its grid icon alone now (owner, 2026-12-06: "Remove the 'Rooms' text from the Rooms icon") */}
          <li>
            <LayoutGrid size={18} />
            <span>Tap <strong>Rooms</strong> (grid icon) {ROOMS.tap}. On a floor, {tapAndHold(FLOOR)}. Hold <strong>Rooms</strong> {ROOMS.hold}.</span>
          </li>
          <li>
            <Search size={18} />
            <span>Tap <strong>Search</strong> to find a device, room or scene. On a phone, it is located in the menu.</span>
          </li>
          <li>
            <ToggleRight size={18} />
            <span>Tap <strong>Only On</strong> in the top bar to display devices that are on or require attention.</span>
          </li>
          {locks && (
            <li>
              <Lock size={18} />
              <span>Tap <strong>{locks.label}</strong> in the bottom bar to {doors}.</span>
            </li>
          )}
          {!guest && (<>
            <li>
              <Hand size={18} />
              <span>Press and hold {joinedOr(holds).map((it, i) => typeof it === "string" ? it
                : it.proper ? <strong key={i}>{it.words}</strong> : it.words)} for additional actions.</span>
            </li>
            <li>
              <Info size={18} />
              {/* ⚠️ THE (?) LEFT THE TOP BAR (owner, 2026-12-06): what the colours mean is the settings' Map keys tab,
                  in Advanced Settings for a profile that opens it (MapKeys) */}
              <span>The map's colours are described in <strong>Settings</strong>{roleCan(role, "editConfig")
                ? <>, <strong>Advanced Settings</strong></> : null}, <strong>{MAP_KEYS_TAB}</strong>.</span>
            </li>
          </>)}
        </ul>
      </div>
      <ModalFooter onClose={dismiss} closeLabel="Close" leading={guest ? (
        <label className="first-run-off">
          <input type="checkbox" checked={off} onChange={(e) => setOff(e.target.checked)} />
          <span>Do Not Show Again</span>
        </label>
      ) : undefined} />
    </Window>
  );
}
