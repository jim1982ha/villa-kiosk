// src/components/hud/HUD.tsx
// Top bar layout (three zones):
//   • Left   — villa brand (home icon + name + connection dot) + clock; on a
//              phone this is hidden entirely (connection status moves into
//              the right-side overflow menu instead — see hud-overflow) so
//              the category row keeps its width
//   • Center — category filter, then a label-size stepper (+/-)
//   • Right  — the Cockpit (the robot when a VESTA Agent is configured) +
//              Facility alerts, then Settings and, last, the round signed-in
//              badge — grouped together since they're all "who's signed in /
//              what needs attention" info, not map controls
// A left control column floats below the brand: the vertical floor toggle
// (1F / 2F) — a tap switches floor; the labelled Rooms button under it opens
// the rooms picker, and a LONG-PRESS on it the rooms ring (floors, then rooms) —
// then, as its OWN section right below, not merged into that stack, the
// first-person/bird's-eye view toggle (previously a lone bottom-left corner
// button; moved here so the bottom bar stays free for the summary
// tiles/joystick and nothing floats unlabelled in a corner). (Device state
// labels are always shown; "Highlight clickable objects" moved to Settings.)
// Bottom bar: bottom-right shows the first-person movement joystick only.

import PresenceTile from "./PresenceTile";
import TalkButton from "@/components/messages/TalkButton";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useOutsideClose } from "@/hooks/useOutsideClose";
import { useNow } from "@/hooks/useInterval";
import { clockTime } from "@/utils/dateText";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  // MapIcon, not Map: the bare name shadows the global Map constructor,
  // which this file also uses.
  Settings, Map as MapIcon, PersonStanding,
  Minus, Plus, CircleHelp, TriangleAlert, Bot, Wrench, LayoutGrid, Power, Search } from "lucide-react";
import { useHA } from "@/ha/HAStateStore";
import { useConfig } from "@/config/ConfigContext";
import InfoTip from "@/components/common/InfoTip";
import { MaintenanceModeExplained } from "@/components/settings/MaintenanceMode";
import { useProfile } from "@/auth/ProfileContext";
import { useVillaModel } from "@/config/VillaModel";
import { ROLE_LABELS, ROLE_INITIALS } from "@/auth/roles";
import { resolveSiteTitle } from "@/config/AppConfig";
import { VestaAppIcon } from "@/components/VestaMark";
import { CATEGORY_ORDER, CATEGORY_LABELS, CATEGORY_ICONS, CATEGORY_WORDS } from "@/config/EntityCategories";
import { categoryChipStyle } from "@/components/common/categoryChip";
import { useResolvedTheme } from "@/hooks/useResolvedTheme";
import { ENTITY_ICON_SCALE_MIN, ENTITY_ICON_SCALE_MAX, clampIconScale } from "@/config/AppConfig";
import type { Category, TeleportPoint } from "@/types/scene.types";
import VirtualJoystick from "./VirtualJoystick";
import ViewControls from "./ViewControls";
import { useLongPress, HOLD_MS_HUD } from "@/hooks/useLongPress";
import { useHomeAnchor } from "./useHomeAnchor";
import { barMicShown, menuAskShown, useBarRoom } from "./barRoom";
import RadialRoomMenu from "./RadialRoomMenu";
import {
  openRoomRing, ringChipKey, ringFloorItems, ringFloors, ringKey, ringOver, ringRelease, ringRoomItems, roomsOnFloor,
  type RadialItem, type RingAct, type RingAt, type RoomRing,
} from "./roomDial";
import LegendModal from "./LegendModal";
import type { Doors } from "@/auth/doors";
import { useVillaAttention } from "@/components/cockpit/useVillaAttention";
import type { VillaHealthLevel } from "@/config/attention";
import { formatCountBadge } from "@/utils/countBadge";
import { useConversation } from "@/messages/ConversationContext";
import { useAnnouncements } from "@/messages/AnnouncementsContext";
import { countOf } from "@/utils/countOf";
import Button from "@/components/common/Button";
import { simpleTopBar } from "@/auth/permissions";

// Label-size stepper (next to the category filter): each click moves
// entityIconScale by this much, clamped to the shared
// [ENTITY_ICON_SCALE_MIN, ENTITY_ICON_SCALE_MAX] bounds. The floor is NOT
// zero any more — see ENTITY_ICON_SCALE_MIN for why scale-to-zero was
// removed.
const LABEL_SCALE_STEP = 0.25;

interface Props {
  currentFloor: number;
  floorsAvailable: number[];
  /** A floor's button, or the rooms ring lifted on a floor: switch to that floor AND frame its whole bird's-eye
   *  view (saved default), not just toggle visibility. */
  onShowFloor: (floor: number) => void;
  onOpenTeleport: () => void;
  /** The rooms ring lifted on a room: what choosing it in the Rooms picker does (switches floor, frames it, shows
   *  its strip), bypassing the full Rooms list. */
  onNavigateRoom: (point: TeleportPoint) => void;
  /** Which windows this profile may open (auth/doors) — Settings, Facility,
   *  the agent. Every button below that leads to one is drawn by it, never by
   *  whether its callback was passed. */
  doors: Doors;
  onOpenSettings: () => void;
  /** Open the Quick tips card again (the map legend's "Show the tips again"). */
  onShowTips: () => void;
  /** Open Search (devices, rooms, scenes: hud/SearchWindow). */
  onOpenSearch: () => void;
  onMove: (x: number, y: number) => void;
  viewMode: "first-person" | "overview";
  onToggleViewMode: () => void;
  /** Whether THIS device has a saved default overview framing — drives the
   *  brand icon's "not set yet" dot (see .hud-brand / useHomeAnchor), never
   *  a lit/active highlight (that would look like a stray toggle on the
   *  villa name rather than the app icon it still is). */
  hasOverviewDefault: boolean;
  /** Tap the brand icon: jump to this device's saved default view, switching
   *  into overview first if needed. Returns false when nothing is saved. */
  onApplyOverviewDefault: () => boolean;
  /** Long-press / right-click the brand icon: (re)define the default as the
   *  overview camera's current angle/tilt/zoom/pan. Returns false when not
   *  currently in overview (nothing to capture). */
  onSaveOverviewDefault: () => boolean;
  /** Open the Cockpit — mounted by the Dashboard beside the other windows
   *  (pages/surfaces); with `doors.agent` its button is the robot. */
  onOpenCockpit: () => void;
  /** "Ask VESTA" (its top-bar button and the phone's menu row, while VESTA runs): VESTA's conversation window. */
  onAskVesta: () => void;
  /** Long-press (or hold Enter/Space) a category filter icon — list every
   *  device in that category, the same group-modal every SummaryBar tile
   *  already opens. A plain tap keeps toggling that category's visibility. */
  onOpenCategory: (category: Category) => void;
  /** The families with at least one device (villaVisibility.occupiedCategories): only these have a button, in order,
   *  no gaps (owner, 2026-11-14). Null or absent while the villa loads: every family, so the bar never flashes empty. */
  families?: ReadonlySet<Category> | null;
  /** Asks the Dashboard to open the villa's presence window (why it counts as empty or occupied). */
  onOpenPresence: () => void;
  /** False on a device shown the villa pictures (deviceVerdict): no floor to switch (both are on screen), no
   *  first-person view and no joystick. Absent: the 3D villa. */
  has3d?: boolean;
}

function useClock(): string {
  return clockTime(useNow(20_000));
}

/** A HUD dropdown's open state: closed by an outside tap, Escape and Back (it
 *  goes on the one list of what is open — see overlayOpen), and by the
 *  action chosen in it. The phone's overflow menu and the desktop's account
 *  menu are both this. */
function useHudMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useOutsideClose([ref], open, () => setOpen(false));
  return { open, setOpen, ref };
}

export default function HUD({
  currentFloor, floorsAvailable, onShowFloor, onOpenTeleport, onNavigateRoom,
  doors, onOpenSettings, onMove,
  viewMode, onToggleViewMode,
  hasOverviewDefault, onApplyOverviewDefault, onSaveOverviewDefault,
  onOpenCockpit, onAskVesta, onOpenCategory, onOpenPresence, onShowTips, onOpenSearch, families, has3d = true,
}: Props) {
  const { connection, haConfig } = useHA();
  const { config, update } = useConfig();
  const { role, beginSwitch } = useProfile();
  // ⚠️ THE SIMPLE TOP BAR, A GUEST'S (permissions.simpleTopBar: roles.json `topBar`, never the profile's name):
  //  - A WORD UNDER EACH ICON (owner, 2026-11-21, review P3-01): a walk-up guest cannot learn icon-only chrome by
  //    hovering. The bar grows for it (--hud-bar-h, 01-base.css), and what sits under the bar (the floor buttons, the
  //    notices) follows that one height.
  //  - A FAMILY'S BUTTON OPENS ITS LIST (owner, 2026-12-06, option C2), as the bottom bar's tile does; showing or hiding
  //    it on the map and the badges' size are in the Help window, named Map (LegendModal `map`), and the bar has no
  //    Smaller and Bigger.
  // Other profiles keep the icon-only bar, a tap hiding a family, Smaller and Bigger, and the Help window.
  const simple = simpleTopBar(role);
  const captions = simple;
  const caption = (word: string) => (captions ? word : undefined);
  useEffect(() => {
    if (!captions) return;
    document.documentElement.classList.add("hud-captioned");
    return () => document.documentElement.classList.remove("hud-captioned");
  }, [captions]);
  const clock = useClock();
  const title = resolveSiteTitle(config, haConfig?.location_name);
  const { flash: homeFlash, buttonProps: homeButtonProps } =
    useHomeAnchor(onApplyOverviewDefault, onSaveOverviewDefault);

  // THE SAME "needs attention" count Cockpit's own Needs Attention section
  // shows — unavailable devices + open faults + overdue schedules + active
  // alarms, via the one shared computation (see useVillaAttention's own
  // docstring). This button/menu badge used to show unavailableIds.length
  // alone, computed separately here from before Needs Attention was
  // unified — reported as "the button says 4, the modal says 5 things need
  // attention" once the two definitions had quietly drifted apart.
  const { attentionGroups, health } = useVillaAttention();

  // (Facility's own button and count are gone, 2.496.273: its tabs live in the
  // Cockpit, and the Cockpit's count already includes faults and overdue work.)
  // ⚠️ THE ROBOT ONLY WHILE VESTA RUNS (ticket 21 of "One inbox", owner 2026-10-28: "the robot, microphone and VESTA's
  // thread hidden while VESTA is not running, so that nothing on screen is dead"): without its heartbeat the Cockpit's
  // button is the ⚠ again. ⚠️ ONE READING OF "VESTA RUNS" (architecture review 2026-10-29 #5): the robot read the
  // agent's status (every minute, owner and facility manager) and the VESTA button the conversation's (every read, every
  // profile), so for up to a minute one showed VESTA and the other did not. Both read the conversation's now: the one
  // every profile makes. `doors.agent` still says whether this profile is shown the Agent at all.
  const { thread, talker } = useConversation();
  const robot = doors.agent && thread.shown;
  const agentTitle = "VESTA Agent, online";
  // The agent's presence as the dot on its robot — the top bar's and the
  // phone menu's are this one element (.status-dot, 2.496.247): shown only while it runs.
  const agentDot = <span className={`status-dot ${robot ? "on" : "warn"}`} aria-hidden="true" />;
  // What this tablet has not seen in Messages (ticket 18 of "One inbox"): a light mark on the robot, the phone's gear
  // and the menu's Cockpit row, apart from the amber count of open issues; the robot then opens on it (MessagesTab).
  // ⚠️ ITS COUNT IS THE OPEN ISSUES HEADING'S (architecture review, 2026-11-12): the villa's own visit cards among
  // them, so a visit while VESTA is away is counted here too (messagesModel.listedIssues)
  const { unread, openIssues } = useAnnouncements();
  const unreadSaid = unread > 0 ? `, ${countOf(unread, "unread message")}` : "";
  const unreadMark = unread > 0 && <span className="unread-mark" aria-hidden="true" />;
  // ⚠️ ONE COCKPIT BUTTON, ON THE PHONE'S BAR TOO (owner, 2026-12-06): a phone showed the open-issues count only inside
  // the gear's menu ("Cockpit (9)"), so its first screen never said a problem was open. The same element sits in the
  // roomy screen's right-hand group and beside the phone's gear; the menu's Cockpit row is gone with it.
  // ⚠️ A GUEST READS "Report" (owner, 2026-12-06): what a guest does there is report a problem (MessagesTab).
  const cockpitSaid = captions ? "Report a problem, villa status at a glance" : "Open Cockpit, villa status at a glance";
  const cockpitButton = (
    <Button on="map" icon={robot ? <Bot size={24} /> : <TriangleAlert size={24} />}
      className={`${robot ? "agent-btn" : ""}${HEALTH_CLASS[health.level]}`.trim() || undefined}
      onClick={onOpenCockpit}
      tip={(attentionGroups.length > 0 ? health.summary : captions ? cockpitSaid : "Cockpit, villa status at a glance")
        + (robot ? ` · ${agentTitle}` : "") + unreadSaid}
      label={`${cockpitSaid}${robot ? ` (${agentTitle})` : ""}${unreadSaid}`}
      count={openIssues > 0 ? formatCountBadge(openIssues) : null}
      caption={caption("Report")}
    >
      {robot && agentDot}
      {unreadMark}
    </Button>
  );

  // ⚠️ THE MODEL DECIDES HOW MANY STOREYS THERE ARE, NOT THIS LINE. This used
  // to be `[1, 2].filter((f) => floorsAvailable.includes(f))` — an intersection
  // with a literal, so a villa whose GLB detects a third storey got a floor 3
  // it could reach (FloorManager.getFloorsDetected feeds floorsAvailable, and
  // Dashboard.onFloorChange will switch to it) and no button to reach it with.
  // Sorted because the detection order is the mesh index's, not the reader's.
  const availFloors = useMemo(
    () => [...floorsAvailable].sort((a, b) => a - b), [floorsAvailable]);
  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

  // ── THE ROOMS RING: HOLD ROOMS (owner, 2026-12-06) ─────────────────────────
  // ⚠️ "it doesn't make sense to long press on either 1F or 2F left button to see the individual room carousel. Make
  // it appear now when user long press on the Room button itself, presenting first 1F / 2F sub-menu, then the rooms"
  // (owner, 2026-12-06). A TAP on Rooms opens the rooms picker as before; a HOLD opens the ring beside it: the floors,
  // and sliding onto a floor shows its rooms. Lifted on a floor it does what that floor's button does, on a room what
  // choosing it in the picker does (onNavigateRoom: framed, its strip shown); anywhere else it closes. Lifted on Rooms
  // itself, never slid, it stays for a tap. What each gesture does is roomDial's (ringRelease, ringOver, ringKey).
  // The button holds the pointer from its press, so the slide onto a chip stays its own on a touch screen (the chips
  // are under the finger, not pressed). The hold is useLongPress's: its timing and the finger's drift tolerance.
  const roomsBtn = useRef<HTMLButtonElement>(null);
  /** The open ring: where it sits, the floor whose rooms show, the chip under the finger, the chip the keys are on. */
  const [ring, setRing] = useState<{ at: RoomRing; open: number | null; under: string | null; focus: string | null } | null>(null);
  useBackToClose(() => setRing(null), ring !== null);
  /** The press on Rooms now: a finger (or mouse), or a key held down. */
  const press = useRef<"pointer" | "key" | null>(null);
  const openRing = () => {
    const floors = ringFloors(has3d, availFloors, config.teleportPoints);
    const b = roomsBtn.current?.getBoundingClientRect();
    if (!b) return;
    if (floors.length === 0) { onOpenTeleport(); return; }   // no room yet: the picker says how to add one
    // a key starts on the first floor, its rooms showing (the arrows' way in); a finger on the floors alone
    setRing({ at: openRoomRing(floors, config.teleportPoints, b, viewport()), open: press.current === "key" ? floors[0] : null,
      under: null, focus: null });
  };
  // not nativeButton: Enter held opens the ring too, its keydown kept from clicking (onRoomsKeyDown)
  const roomsHold = useLongPress(openRing, { holdMs: HOLD_MS_HUD });

  const ringFloorChips = ring ? ringFloorItems(ring.at, ring.open) : [];
  const ringRooms = ring && ring.open != null
    ? ringRoomItems(config.teleportPoints, ring.open, ring.at, viewport()) : { items: [], listAt: null };
  const lit = (it: RadialItem) => (ring && it.key === ring.under ? { ...it, active: true } : it);
  const ringChips = [...ringFloorChips, ...ringRooms.items];
  /** The chip at a point of the screen (the button holds the pointer, so the point says where the finger is). */
  const chipAt = (x: number, y: number) => {
    const key = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-ring-key]")?.dataset.ringKey;
    return ringChips.find((c) => c.key === key) ?? null;
  };

  const ringAct = (a: RingAct) => {
    if (a.do === "stay") return;
    if (a.do === "show") { setRing((r) => r && { ...r, open: a.floor, under: null }); return; }
    setRing(null);
    if (a.do === "floor") onShowFloor(a.floor);
    if (a.do === "room") {
      // Exact match is correct HERE and deliberately not `roomKey` (/dry-audit,
      // 2026-08-18): the chip's label IS the stored name — `label: p.name`
      // where these items are built — so this is an identity lookup on one
      // object, not a comparison of two independently-sourced room names.
      // TeleportMenu, which creates the data from typed input, does use roomKey.
      const point = config.teleportPoints.find((p) => p.name === a.name && (p.floor ?? 1) === a.floor);
      if (point) onNavigateRoom(point);
    }
  };

  const onRoomsPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    roomsHold.consumeClick();                // a hold whose click never came is not this press's
    press.current = "pointer";
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* a pointer this page never saw go down */ }
    roomsHold.onPointerDown(e);
  };
  const onRoomsPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!ring) { roomsHold.onPointerMove(e); return; }
    if (press.current !== "pointer") return;
    const it = chipAt(e.clientX, e.clientY);
    const open = ringOver(it, ring.open), under = it?.key ?? null;
    if (open !== ring.open || under !== ring.under) setRing({ ...ring, open, under });
  };
  const onRoomsPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    roomsHold.onPointerUp();
    const pressed = press.current === "pointer";
    press.current = null;
    if (!ring || !pressed) return;           // a tap: its click opens the picker
    const b = e.currentTarget.getBoundingClientRect();
    const onButton = e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
    ringAct(ringRelease({ item: chipAt(e.clientX, e.clientY), opening: true, onButton, open: ring.open, keyed: false }));
  };
  const onRoomsKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();                      // the press is timed here: no click of the browser's own on Enter
    if (e.repeat) return;
    roomsHold.consumeClick();
    press.current = "key";
    roomsHold.onKeyDown(e);
  };
  const onRoomsKeyUp = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();                      // ...nor on Space's release
    roomsHold.onKeyUp();
    press.current = null;
    if (!roomsHold.consumeClick()) onOpenTeleport();   // let go before the hold: a tap
  };
  const onRoomsClick = () => {
    if (roomsHold.consumeClick()) return;    // the hold's own click
    onOpenTeleport();
  };
  const onRingKey = (key: string, atKey: string | null) => {
    if (!ring) return false;
    const chip = ringChips.find((c) => c.key === atKey);
    const at: RingAt | null = !chip ? null
      : chip.kind === "floor" ? { kind: "floor", floor: chip.floor } : { kind: "room", floor: chip.floor, name: chip.label };
    const next = ringKey(key, at, ring.at.floors, (f) => roomsOnFloor(config.teleportPoints, f).map((p) => p.name));
    if (next === null) return false;
    if (next === "close") setRing(null);
    else setRing({ ...ring, open: next.open, under: null, focus: ringChipKey(next.at) });
    return true;
  };

  // Only the categories this profile may see get a filter button (its one answer, auth/deviceAccess: family); the
  // scene enforces the same set (see filterConfigForRole), so the HUD never offers a toggle that could reveal a
  // denied category.
  const access = useVillaModel().accessFor(role);
  // The category buttons' colours are composited from the theme's tokens
  // (common/categoryChip): re-render when the theme changes.
  useResolvedTheme();
  const visibleCategories = (role
    ? CATEGORY_ORDER.filter(access.family)
    : CATEGORY_ORDER).filter((c) => !families || families.has(c));

  // The category pill still scrolls horizontally when its (variable) button
  // count exceeds the width its grid track got — it just no longer announces
  // it with an edge fade. See .hud-group-scroll for why that affordance was
  // removed rather than restyled, and do not reintroduce the measurement:
  // nothing reads it now.

  // On narrow screens the right-side controls (view mode, Settings, switch
  // profile) collapse into ONE overflow button with a dropdown — CSS decides
  // which of the two renderings is visible (same breakpoint as the rest of
  // the compact bar), this state only drives the dropdown. Closes on outside
  // tap and Escape, and after any action is chosen.
  const { open: menuOpen, setOpen: setMenuOpen, ref: menuRef } = useHudMenu();
  // The desktop's account menu under the role badge (owner, 2026-10-12): the
  // same dropdown, the same closing rules, the same two rows (accountRows).
  const account = useHudMenu();
  // The phone's "Ask VESTA" beside its gear, when the bar has room for it (owner, 2026-10-31): the room is the bar's
  // own measurement (barRoom), never a device rule.
  const barRef = useRef<HTMLDivElement | null>(null);
  const barMic = barMicShown(thread.shown, useBarRoom(barRef));
  // ...and the menu's row only where that button is not (owner, 2026-10-31): one decision for both
  const menuAsk = menuAskShown(thread.shown, barMic);
  const [legendOpen, setLegendOpen] = useState(false);

  // The view toggle + default-view anchor (and their tap-vs-hold gesture) live
  // in <ViewControls>, rendered either here or inside the SummaryBar.

  useEffect(() => { document.title = title; }, [title]);

  const connClass =
    connection === "connected" ? "online" : connection === "connecting" ? "connecting" : "offline";

  /** Settings, then "Logout (<role>)": the rows the phone's menu ends with and
   *  the desktop's account menu holds — written once (owner, 2026-10-12). The
   *  logout row wears the role's round badge with the connection dot, and goes
   *  to the profile screen (beginSwitch: the villa stays loaded under the PIN
   *  pad). `close`: the menu it sits in.
   *  ⚠️ NO "Rooms" ROW (owner, 2026-12-06): the Rooms window's way in is its labelled button in the left column, under
   *  1F/2F, on every screen; a menu row beside it was a second way to the same window. */
  const settingsRow = (close: () => void) => (
    <>
      {doors.settings && (
        <button
          role="menuitem"
          className="hud-menu-item"
          onClick={() => { close(); onOpenSettings(); }}
        >
          <Settings size={18} />
          <span>Settings</span>
        </button>
      )}
    </>
  );
  // `settings`: false where the menu shows Settings itself, first (the phone's gear menu: owner, 2026-11-21)
  const accountRows = (close: () => void, settings = true) => (
    <>
      {settings && settingsRow(close)}
      {role && (
        <button
          role="menuitem"
          className="hud-menu-item"
          onClick={() => { close(); beginSwitch(); }}
          data-tip={`Signed in as ${ROLE_LABELS[role]} · Connection: ${connection}`}
          aria-label={`Signed in as ${ROLE_LABELS[role]}, connection ${connection}, log out`}
        >
          {/* a power sign, as every row's icon (owner, 2026-11-21: it wore the role's badge; the top bar's keeps it) */}
          <Power size={18} aria-hidden="true" />
          <span>Logout ({ROLE_LABELS[role]})</span>
        </button>
      )}
    </>
  );

  const toggleCategory = (cat: Category) =>
    update({
      hiddenCategories: config.hiddenCategories.includes(cat)
        ? config.hiddenCategories.filter((c) => c !== cat)
        : [...config.hiddenCategories, cat],
    });

  // Tap a category icon = toggle its visibility (unchanged); HOLD it = list
  // every device in that category. Same tap-vs-hold convention as the Rooms
  // button's ring and the camera panel's next-arrow picker — a single
  // shared timer is enough since only one category can be held at a time.
  // One shared hook, not a fourth hand-rolled timer: only one category can be
  // held at a time, so the callback reads whichever button armed it. This also
  // gains the movement threshold the hand-rolled version never had — the
  // category row is a horizontal scroller on a phone, and a hold that fired
  // mid-flick opened a device list nobody asked for.
  const heldCat = useRef<Category | null>(null);
  // consumeClick apart (as useHomeAnchor): spread onto the <button>, it was an attribute React warned about
  const { consumeClick: catConsume, ...catHold } = useLongPress(() => {
    if (heldCat.current) onOpenCategory(heldCat.current);
  }, { holdMs: HOLD_MS_HUD, nativeButton: true });
  const onCatPointerDown = (cat: Category) => (e: React.PointerEvent) => {
    heldCat.current = cat;
    catHold.onPointerDown(e);
  };
  const onCatKeyDown = (cat: Category) => (e: React.KeyboardEvent) => {
    heldCat.current = cat;
    catHold.onKeyDown(e);
  };
  const onCatClick = (cat: Category) => () => {
    if (catConsume()) return;
    if (simple) onOpenCategory(cat);
    else toggleCategory(cat);
  };

  // Clamped on READ too, so a value persisted before the floor existed (a
  // stored 0) shows the stepper in a valid state instead of a stuck "-".
  const labelScale = clampIconScale(config.entityIconScale);
  const stepLabelScale = (delta: number) => {
    const next = clampIconScale(Math.round((labelScale + delta) * 4) / 4);
    update({ entityIconScale: next });
  };


  return (
    <>
      {/* The Rooms ring — chips over a dismiss backdrop, open while Rooms is held and after (see RadialRoomMenu). */}
      <RadialRoomMenu
        floors={ringFloorChips.map(lit)}
        rooms={ringRooms.items.map(lit)}
        open={!!ring}
        listAt={ringRooms.listAt}
        focusKey={ring?.focus ?? null}
        onPick={(it, keyed) => ring && ringAct(ringRelease({ item: it, opening: false, onButton: false, open: ring.open, keyed }))}
        onOver={(it) => setRing((r) => r && { ...r, open: ringOver(it, r.open) })}
        onBackdrop={() => setRing(null)}
        onKey={onRingKey}
      />

      <div className="hud-topbar" ref={barRef}>
        {/* Shrinks progressively on a narrow screen (clock, then the villa
            name, then the connection dot, drop out — see .hud-brand's media
            queries) but is never fully hidden: even on a phone the home icon
            stays put. The dot has a duplicate in the overflow menu below
            (its header) for reachability once it drops here. */}
        <div className="hud-brand">
          {/* Tap: jump to this device's saved default overview view (see
              useHomeAnchor) — replaces the old floor-stack "anchor" button,
              which only ever showed up in overview mode; this one is always
              reachable. A small dot appears ONLY while no default is saved
              yet (an invitation to long-press and set one) — deliberately
              never an .active/lit background once one IS set, which would
              read as a stray toggle sitting on the app icon rather than the
              brand mark it still is the rest of the time. */}
          {/* ⚠️ ON THE PICTURES THE ICON IS THE PLAIN MARK (owner, 2026-12-06): a default view is a 3D camera, and a tap
              there said "No default view saved yet, long-press…", a hold "Switch to overview…". Same box, no action. */}
          {has3d ? (<>
            <button
              type="button"
              className={`hud-home-btn${hasOverviewDefault ? "" : " has-hold-action"}`}
              {...homeButtonProps}
              data-tip="Tap for this device's default view · long-press / right-click to set it to the current view"
              aria-label="Go to this device's default overview view"
              aria-describedby="home-btn-hint"
            >
              {/* Sized to very nearly fill .hud-home-btn (--hud-pill-h): the
                  mark is its own squircle, so its height IS the app icon's
                  perceived height — a smaller glyph in a correctly-sized box
                  looks exactly like the undersized icon this was reported as.
                  A couple of px shy of the box so the focus ring and the
                  has-hold-action dot still have somewhere to land. */}
              {/* size={null}: the rail width (--hud-rail-w) sizes it in CSS,
                  so the tile and the floor block under it are one number. */}
              <VestaAppIcon />
            </button>
            <span id="home-btn-hint" className="sr-only">Hold Space (or right-click) to save the current view as the default</span>
          </>) : (
            <span className="hud-home-btn hud-home-mark"><VestaAppIcon /></span>
          )}
          {/* The text clips here, not on .hud-brand: the app icon beside it
              carries the left rail's shadow, which a clipping parent would
              cut off (see .hud-brand-text). */}
          <span className="hud-brand-text">
            <span className="hud-title">{title}</span>
            <span
              className={`conn-dot ${connClass}`}
              data-tip={`Connection: ${connection}`}
              role="img"
              aria-label={`Connection: ${connection}`}
            >
              <span className="dot" />
            </span>
            {/* Time sits right next to the villa name + connection dot. */}
            <span className="hud-clock">{clock}</span>
          </span>
        </div>
        {homeFlash && (
          <div className="overview-hint hud-home-hint">
            {homeFlash === "applied"
              ? "Jumped to this device's default view."
              : homeFlash === "saved"
                ? "Default view updated for this device, it'll open here every reload."
                : homeFlash === "unavailable"
                  ? "Switch to overview (bird's-eye) view first to set a default."
                  : "No default view saved yet, long-press (or right-click) to set one."}
          </div>
        )}

        {/* Category filter: which device categories show their state tag on
            the map. Lit = category shown. Icon + tooltip only, no text. */}
        <div className="hud-center">
          <div
            className="hud-group hud-group-scroll"
            role="toolbar"
            aria-label="Device category filters"
          >
            {visibleCategories.map((cat) => {
              const hidden = config.hiddenCategories.includes(cat);
              const Icon = CATEGORY_ICONS[cat];
              return (
                <Button
                  key={cat} on="map" icon={<Icon size={24} />}
                  // No .has-hold-action here (unlike the Rooms button/camera
                  // next-arrow, which keep their dot) — these already have a
                  // full row of same-shaped neighbours, and the constant
                  // "you can hold this" hint read as visual clutter rather
                  // than a useful affordance, at the user's request.
                  // Coloured as the Cockpit colours its category tiles
                  // (common/categoryChip): shown = the category's own tint,
                  // hidden = the neutral surface, dimmed. Not `.active`, whose
                  // accent fill would paint every category the same green.
                  className={`hud-cat-btn${hidden && !simple ? " is-hidden" : ""}`}
                  style={categoryChipStyle(cat, simple || !hidden)}
                  {...catHold}
                  onPointerDown={onCatPointerDown(cat)}
                  // Space-only, and that now comes from the hook's nativeButton
                  // flag rather than from a rule restated per element.
                  onKeyDown={onCatKeyDown(cat)}
                  onContextMenu={(e) => e.preventDefault()}
                  onClick={onCatClick(cat)}
                  tip={simple ? `The ${CATEGORY_LABELS[cat]} devices, as a list`
                    : `${hidden ? "Show" : "Hide"} ${CATEGORY_LABELS[cat]} devices on the map, hold to list them`}
                  label={simple ? `${CATEGORY_WORDS[cat]} list` : `${CATEGORY_LABELS[cat]} devices on the map`}
                  caption={caption(CATEGORY_WORDS[cat])}
                  aria-pressed={simple ? undefined : !hidden}
                />
              );
            })}
            {/* The colour-legend (?) lives INSIDE the category row — it explains
                exactly these colours, so it belongs with them — fenced off by a
                separator. Roomy screens only: on a phone it stays in the
                overflow menu (see .hud-cat-help's media query), which is where
                the whole right-hand cluster collapses to. */}
            <span className="hud-cat-sep hud-cat-help" aria-hidden="true" />
            <Button on="map" icon={<CircleHelp size={24} />} className="hud-cat-help"
              onClick={() => setLegendOpen(true)}
              tip={simple ? "The map: what it shows, the badges' size, what the colours mean" : "What do these colours mean, and the keyboard keys"}
              label={simple ? "Map" : "Map colours and keyboard keys"}
              caption={caption(simple ? "Map" : "Help")} />
          </div>

          {/* Label size: steps the in-scene badge scale by 0.25 per click,
              down to 0 (hidden). Replaces the old Settings slider. Hidden on
              a phone (.hud-labelsize-btn, same breakpoint as .hud-cat-help) —
              a scrollable category row plus this pill was more than a narrow
              screen can show without scrolling to reach it; the SAME control
              lives in the overflow dropdown (.hud-right) instead, always
              reachable with no scroll. The WRAPPER itself (not just its two
              buttons) is hidden at that breakpoint too — .hud-labelsize-group
              exists so that rule has something to target, since a `display:
              none`'d pair of children still leaves an empty pill rendering
              its own chip chrome (padding/border/background), which read as
              a stray blank rounded box sitting between the category row and
              the overflow button. */}
          {!simple && <div className="hud-group hud-labelsize-group" role="toolbar" aria-label="Label size">
            <Button on="map" icon={<Minus size={24} />} className="hud-labelsize-btn" label="Decrease label size"
              caption={caption("Smaller")}
              onClick={() => stepLabelScale(-LABEL_SCALE_STEP)} disabled={labelScale <= ENTITY_ICON_SCALE_MIN} />
            <Button on="map" icon={<Plus size={24} />} className="hud-labelsize-btn" label="Increase label size"
              caption={caption("Bigger")}
              onClick={() => stepLabelScale(LABEL_SCALE_STEP)} disabled={labelScale >= ENTITY_ICON_SCALE_MAX} />
          </div>}
        </div>

        {/* Unavailable/Facility alerts, then the profile chip and Settings —
            roomy screens only; a phone collapses all of this into the
            overflow menu below instead (see .hud-right-inline's mobile
            display:none and the matching menu items further down). Alerts sit
            right before the profile chip since both answer "what needs my
            attention right now", same reasoning that used to keep them beside
            the category filter — just relocated so that row stays purely
            about map categories. The first-person/bird's-eye toggle lives in
            the left column now (see hud-left-col). ONE shared pill (the same
            .hud-group chrome the category row and label-size stepper use),
            not four separately-bordered buttons — .hud-group's own icon-btn
            reset also guarantees every button here is the same 38px height,
            so the alert button (which briefly had its OWN 48px glass button
            plus a genuinely-applied has-alert border once it left the old
            category row) can't read as bigger/higher than its neighbours. */}
        <div className="hud-right">
          {/* ⚠️ THE VILLA'S MAINTENANCE MODE, SEEN WHILE IT IS ON (owner, 2026-10-29: "so nobody forgets it"): only
              urgent alerts are sent meanwhile. Beside the robot, and on a phone too (outside the inline group a
              phone hides), for the profiles shown VESTA. */}
          {doors.agent && config.maintenanceMode && (
            <span className="maintenance-mark" role="status">
              <Wrench size={16} aria-hidden="true" /><span className="maintenance-mark-word">Maintenance</span>
              {/* its (i): a tap opens it on every phone and tablet, the switch's own words */}
              <InfoTip label="Maintenance mode is on: what it does"><MaintenanceModeExplained /></InfoTip>
            </span>
          )}
          <div className="hud-right-inline hud-group">
            {/* Search, first of this group on a roomy screen (owner-approved review P3-03, 2026-11-21); a row of the
                gear's menu on a phone, below */}
            <Button on="map" icon={<Search size={24} />} label="Search devices, rooms and scenes" onClick={onOpenSearch}
              caption={caption("Search")} />
            {/* ONE button for the Cockpit and the agent (2.496.242): with an
                agent configured the Cockpit's icon IS the robot — its count
                (top right) stays the Cockpit's, the agent's presence dot sits
                bottom right. Without one, the ⚠ as before. */}
            {/* VESTA's conversation, its own button beside the robot (owner, 2026-10-29), every profile, while VESTA runs:
                tap to open it, hold to talk where the page can record (ticket 23 of "One inbox") */}
            {thread.shown && (
              <TalkButton place="bar" onOpen={onAskVesta} onTap={onAskVesta}
                idle={talker ? "Ask VESTA: tap to open, hold to talk" : "Ask VESTA"} caption={caption("Voice")} />
            )}
            {cockpitButton}
            {/* (The colour-legend button moved into the category row — it
                explains those very colours. See .hud-cat-help.) */}
            {/* (The first-person / bird's-eye switch moved to the left
                column, under 1F/2F — see .hud-left-col below.) */}
            {/* Who is signed in, as ONE round badge, last on the right
                (2.496.242): the role's letter(s). It opens the account menu —
                Settings, then Logout — the same rows as the phone's menu
                (owner, 2026-10-12: Settings no longer has its own icon here). */}
            {role && (
              <div className="hud-account" ref={account.ref}>
                <Button on="map" lit={account.open} className="hud-role-badge"
                  onClick={() => account.setOpen((o) => !o)}
                  label={`Signed in as ${ROLE_LABELS[role]}, settings and logout`} tip={`Signed in as ${ROLE_LABELS[role]}, settings and logout`}
                  aria-haspopup="menu" aria-expanded={account.open} caption={caption("Account")}
                  icon={<span aria-hidden="true" className={`role-glyph${ROLE_INITIALS[role].length > 1 ? " two" : ""}`}>{ROLE_INITIALS[role]}</span>} />
                {account.open && (
                  <div className="hud-menu" role="menu" aria-label="Settings and profile">
                    {accountRows(() => account.setOpen(false))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Overflow menu (phones only — see .hud-overflow's default
              display:none/mobile display:block): Settings/profile/view-toggle
              collapse into this single button + dropdown, its own one-button
              .hud-group pill (same chrome/sizing as every other HUD section)
              sitting in the RIGHT grid track so it's pinned to the true edge
              of the bar. Previously nested inside the centered category
              group instead, which put "settings" wherever the category row's
              content happened to end rather than at the edge. */}
          <div className="hud-group hud-overflow" ref={menuRef}>
            {/* "Ask VESTA" left of the gear (owner, 2026-10-31), the top bar's own talk button (tap: the conversation;
                held: VESTA listens), only while VESTA runs and the bar has room; the menu's row shows only without it */}
            {barMic && (
              <TalkButton place="bar" onOpen={onAskVesta} onTap={onAskVesta} className="hud-bar-mic"
                idle={talker ? "Ask VESTA: tap to open, hold to talk" : "Ask VESTA"} caption={caption("Voice")} />
            )}
            {/* the Cockpit with its amber count, the roomy screen's own button (cockpitButton); Search went into the
                menu to make it room at 360px (owner, 2026-12-06) */}
            {cockpitButton}
            {/* A gear: this button is where Settings lives on a phone (on a roomy screen it is in the role badge's
                menu, with the same rows: accountRows). What is unread is marked on the Cockpit beside it now. */}
            <Button on="map" lit={menuOpen} className="hud-gear" onClick={() => setMenuOpen((o) => !o)}
              tip="Menu" label="Menu" aria-haspopup="menu" aria-expanded={menuOpen}
              icon={<Settings size={24} />} caption={caption("Menu")} />
            {menuOpen && (
              <div className="hud-menu" role="menu" aria-label="Settings and profile">
                {/* Settings first on the phone's menu (owner, 2026-11-21: "move the Settings line right above Cockpit");
                    the roomy screen's account menu keeps Settings, Rooms, Logout */}
                {settingsRow(() => setMenuOpen(false))}
                {/* Search, the roomy screen's top-bar magnifier: on a phone its place on the bar went to the Cockpit
                    (owner, 2026-12-06) */}
                <button role="menuitem" className="hud-menu-item" onClick={() => { setMenuOpen(false); onOpenSearch(); }}>
                  <Search size={18} />
                  <span>Search</span>
                </button>
                {/* VESTA's thread straight away (spec story 31; ticket 21 of "One inbox"), every profile, while VESTA runs */}
                {/* ...and held, VESTA listens (ticket 23; owner 2026-10-29: the phone's one way to it): the top bar's own button */}
                {/* ...and only where the top bar has no microphone beside the gear (owner, 2026-10-31) */}
                {menuAsk && (
                  <TalkButton place="menu"
                    onOpen={() => { setMenuOpen(false); onAskVesta(); }} onTap={() => { setMenuOpen(false); onAskVesta(); }}
                    idle={talker ? "Ask VESTA: tap to open, hold to talk" : "Ask VESTA"}>
                    <span>Ask VESTA</span>
                  </TalkButton>
                )}
                {/* Same control as the (hidden-on-mobile) inline Minus/Plus
                    — one row, not two menu items, since it's a single
                    stepper rather than two independent actions. Doesn't
                    close the menu on click (unlike every other item here):
                    stepping size is inherently a repeated action, and
                    re-opening the dropdown after every click would be far
                    more annoying than leaving it open. */}
                {/* the simple top bar (a guest's): the Map window, which holds the badges' size (owner, 2026-12-06, C2) */}
                {simple ? (
                  <button role="menuitem" className="hud-menu-item" onClick={() => { setMenuOpen(false); setLegendOpen(true); }}>
                    <CircleHelp size={18} aria-hidden="true" />
                    <span>Map</span>
                  </button>
                ) : <div className="hud-menu-item hud-menu-stepper" role="none">
                  {/* "(?) Label size": the title is the way to the map-colours
                      legend on a phone (owner, 2.496.246) — it replaced the
                      menu's own "Map colours" row. Only the title opens it;
                      the −/+ beside it still only step the size. */}
                  <button
                    type="button"
                    role="menuitem"
                    className="hud-menu-help"
                    onClick={() => { setMenuOpen(false); setLegendOpen(true); }}
                    aria-label="Label size, what the map colours mean"
                  >
                    {/* the (?) where every other row has its icon, so the words line up (owner, 2026-10-14) */}
                    <CircleHelp size={18} aria-hidden="true" />
                    <span>Label size</span>
                  </button>
                  <div className="row" style={{ gap: 6 }}>
                    <Button on="map" icon={<Minus size={16} />} label="Decrease label size"
                      onClick={() => stepLabelScale(-LABEL_SCALE_STEP)} disabled={labelScale <= ENTITY_ICON_SCALE_MIN} />
                    <Button on="map" icon={<Plus size={16} />} label="Increase label size"
                      onClick={() => stepLabelScale(LABEL_SCALE_STEP)} disabled={labelScale >= ENTITY_ICON_SCALE_MAX} />
                  </div>
                </div>}
                {/* Same view switch as the inline row's, immediately before
                    Settings so the pairing matches the desktop layout. */}
                {has3d && <button
                  role="menuitem"
                  className="hud-menu-item"
                  onClick={() => { setMenuOpen(false); onToggleViewMode(); }}
                >
                  {viewMode === "overview" ? <PersonStanding size={18} /> : <MapIcon size={18} />}
                  <span>{viewMode === "overview" ? "First-person view" : "Bird's-eye view"}</span>
                </button>}
                {/* Settings, then Logout — the rows the desktop's account
                    menu holds too (accountRows). */}
                {accountRows(() => setMenuOpen(false), false)}
              </div>
            )}
          </div>
        </div>
      </div>

      {legendOpen && (
        <LegendModal onClose={() => setLegendOpen(false)} listable={visibleCategories} has3d={has3d}
          map={simple ? { hidden: config.hiddenCategories, onToggle: toggleCategory, scale: labelScale,
            canSmaller: labelScale > ENTITY_ICON_SCALE_MIN, canBigger: labelScale < ENTITY_ICON_SCALE_MAX,
            onStep: (bigger) => stepLabelScale(bigger ? LABEL_SCALE_STEP : -LABEL_SCALE_STEP) } : undefined}
          onListCategory={(category) => { setLegendOpen(false); onOpenCategory(category); }}
          onShowTips={() => { setLegendOpen(false); onShowTips(); }} />
      )}


      {/* Left column: the floor toggle (1F / 2F: a tap switches to that
          floor and frames its whole bird's-eye view; the rooms are the
          labelled Rooms button's below, its tap and its hold). (The default-view "anchor" that used to live
          here as a 4th button has moved onto the brand icon in the top bar —
          see .hud-brand above — so it's reachable from both view modes, not
          just overview.) Right below, as its OWN dedicated section (not
          merged into this stack — it's a different kind of control, "how am
          I looking" rather than "where"), the first-person/bird's-eye view
          TOGGLE: it used to be a lone standalone button in the bottom-left
          corner, with nothing else there to explain it and nothing to stop
          the (separately, absolutely positioned) SummaryBar's tile row from
          visually extending over it on a narrow phone. Neither the bottom
          bar (kept free for the tiles + joystick) nor the top bar (already
          tight on a phone) had room for a clearly-labelled home. */}
      <div className="hud-left-col">
        {/* ⚠️ FLOORS AND ROOMS, ONE SECTION (owner, 2026-12-06: "show 1F, 2F and room icons in the same vertical
            section, on the left menu"): Rooms closes the floors' pill, under a hairline, instead of a box of its own */}
        <div className="hud-stack">
        {has3d && <>
          {availFloors.map((f) => (
            <Button key={f} on="map" lit={currentFloor === f} className="hud-floor-btn"
              tip={`Show floor ${f}`} label={`Show floor ${f}`} aria-pressed={currentFloor === f}
              onClick={() => onShowFloor(f)}>
              {f}F
            </Button>
          ))}
        </>}
        {/* ⚠️ ROOMS, LABELLED, ON EVERY SCREEN (owner, 2026-12-06): the rooms picker was a row of the account menu and
            a hold on 1F/2F. A word under its icon, as the presence tile below; the pictures have it too. Its hold is
            the rooms ring (owner, 2026-12-06: "Make it appear now when user long press on the Room button itself"). */}
          <Button ref={roomsBtn} on="map" icon={<LayoutGrid size={18} aria-hidden />} caption="Rooms"
            className="hud-rooms-btn has-hold-action" label="Rooms" tip="Choose a room, hold for floors and rooms"
            aria-describedby="rooms-btn-hint" style={{ touchAction: "none" }}
            onPointerDown={onRoomsPointerDown} onPointerMove={onRoomsPointerMove} onPointerUp={onRoomsPointerUp}
            onPointerCancel={() => { roomsHold.onPointerCancel(); press.current = null; }}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={onRoomsKeyDown} onKeyUp={onRoomsKeyUp} onClick={onRoomsClick} />
          <span id="rooms-btn-hint" className="sr-only">Hold (or hold Enter) for the floors, then their rooms</span>
          {/* ⚠️ ROOMS RIGHT UNDER 2F (owner, 2026-12-06: "right below the 2F button, and not below the Visualisation
              mode button"): the first-person / bird's-eye switch closes the section, after a hairline, drawn like 1F/2F
              (owner, 2.496.248); roomy screens only, on a phone it stays in the overflow menu (.hud-view-btn) */}
          {has3d && <>
            <span className="hud-stack-sep hud-view-btn" aria-hidden="true" />
            <ViewControls className="hud-view-btn" viewMode={viewMode} onToggleViewMode={onToggleViewMode} />
          </>}
        </div>
        {/* Is the villa seen as empty or occupied — its own section, on every screen (owner, 2026-10-18) */}
        <PresenceTile onOpen={onOpenPresence} />
      </div>

      <div className="bottom-bar">
        {/* Bottom-right: the first-person movement joystick — the ONLY thing
            left in this bar now that the view-mode toggle moved to the left
            column (see hud-left-col). */}
        {has3d && viewMode === "first-person" && <VirtualJoystick onMove={onMove} />}
      </div>
    </>
  );
}

/** The top bar's Cockpit button, as the villa's health says it: red for danger, amber for a warning, plain when all is
 *  fine (attention.villaHealthFrom gives the level; the class is this screen's). ⚠️ THE LEVEL WAS WORKED OUT AND NEVER
 *  SHOWN (architecture review, 2026-10-19 evening): the button turned red for ANY open problem — one late pool task, one
 *  ordinary sensor offline — while 2.496.410 promised red only for an alarm or a critical device offline. */
export const HEALTH_CLASS: Record<VillaHealthLevel, string> = { danger: " has-alert", warn: " has-warn", ok: "" };
