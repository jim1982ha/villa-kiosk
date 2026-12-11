// src/components/panels/BasePanel.tsx
// Shared modal wrapper for device panels: centered dialog (not a bottom
// sheet), backdrop-dismiss + Escape, header with icon/title/room (the raw
// entity_id used to show as a third header line — dropped for a slicker
// header; still available via Advanced Settings' Edit, and every title is
// human-readable now — see displayLabelFor). Edit and Close both live in the
// FOOTER, right-aligned — same "no header close icon, footer Close button
// instead" chrome every other modal in the app uses (Settings, Advanced
// Settings, Facility, Legend…), so this is the ONE shared place that
// convention comes from — title truncates with an ellipsis (see
// .modal-header .title h2 in styles.css) instead of fighting a footer button
// for room.
//
// ⚠️ TWO LOOKS, ONE FRAME (architecture review round 1, 2026-12-06): the camera built its own frame by hand (its dialog
// role, Escape and Back, its warning sign, Edit, Open Ticket, its notice, "Also on this device"), so every change made
// to "every device window" needed a second copy for it, and the issue line never reached it. The frame now draws its
// pieces in two looks: the card, and over a full-screen video (`video`: the camera hands its picture and its own
// controls, the frame places the issue line, the notice, Edit, the readings, the linked switch and sensor, Back and
// Close around them; Open Ticket is the card's alone).

import { devicePower } from "@/utils/devicePower";
import { playerSource } from "@/config/reading";
import { appLogo } from "@/config/appLogos";
import AppMark from "./AppMark";
import Window, { WindowHeader } from "@/components/common/Window";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject, type ReactNode } from "react";
import { ArrowLeft, ListTree, X } from "lucide-react";
import { linkedSwitchProps, usePanelActions, useStatusRule, type SwitchRow } from "./PanelActionsContext";
import SwitchFace, { switchIcon } from "./SwitchFace";
import Button from "@/components/common/Button";
import { useModalA11y } from "@/hooks/useModalA11y";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useRailLayout } from "@/utils/railLayout";
import { useHistorySource } from "@/hooks/useHistorySource";
import StateTimeline from "./StateTimeline";
import { readingOf, stateWords } from "@/config/reading";
import { historyStateColor } from "@/utils/stateColors";
import { linkedStateWords } from "./panelHeader";
import { switchTip } from "@/utils/switchWords";
import { TrendHue } from "./trendHue";
import { ChartFrameShare } from "./chartFrame";
import { badgeImage } from "@/babylon/badgeIcons";
import { DeviceIssues, EditButton, OpenTicketButton } from "./DeviceWindowPieces";
import DeviceReadings from "./DeviceReadings";
import MergedReadings, { mergedIds } from "./MergedReadings";
import { groupForPrimary } from "@/config/deviceGroups";
import { useConfig } from "@/config/ConfigContext";
import { categorySurface } from "@/config/EntityCategories";
import { useResolvedTheme } from "@/hooks/useResolvedTheme";
import BadgeColorModal from "./BadgeColorModal";
import LastDayTimeline from "./LastDayTimeline";
import LinkedSensorRow from "./LinkedSensorRow";
import { HistoryRangeShare } from "./historyRange";
import ModalFooter from "@/components/common/ModalFooter";
import BackButton from "@/components/common/BackButton";
import { useHA } from "@/ha/HAStateStore";
import { isOffline, missingFromHa } from "@/utils/deviceHealth";
import UnavailableNotice from "./UnavailableNotice";
import { deviceRoom } from "@/config/devicePlace";

interface Props {
  title: string;
  /** The device's own entity_id — its room (live-resolved, see ConfigContext's
   *  resolvedRooms) is looked up here rather than passed in, so every panel
   *  reads it the same way instead of each one re-deriving it. Omit for a
   *  panel that isn't about one specific device (e.g. a group/category view). */
  entityId?: string;
  icon?: ReactNode;
  /** Extra class on the modal card, for a panel that needs one of the app's
   *  OTHER standard widths (e.g. the group panel uses the Settings width). */
  className?: string;
  /** Small header-row action(s) — e.g. SummaryGroupPanel's "Turn all on/off"
   *  — right-aligned. Same idea as Settings' theme buttons sitting in ITS
   *  header instead of buried in the body: a panel's one or two most-used
   *  actions belong where they're always visible, not scrolled past. */
  headerActions?: ReactNode;
  /** The footer's leading action — Settings' "Advanced Settings" pattern
   *  (ModalFooter's `leading`): a way elsewhere that must stay visible
   *  however far the body scrolls. The Weather window's "History and trends". */
  footerLeading?: ReactNode;
  /** The history section: ONE slot, drawn by this chrome after the panel's
   *  own content and ABOVE "Also on this device", so every window orders them
   *  the same. Omitted → the shared on/off band (LastDayTimeline); a panel
   *  whose history the band cannot express passes its own chart HERE (a
   *  sensor's numbers, a palette legend; a merged device's are added by
   *  the frame: MergedReadings), never in its
   *  children — that is how the lock window came to show its readings above
   *  its chart while the sensor window showed them below (2.496.440). false
   *  only for a window with no single device (WindowPieces). The default is
   *  what guarantees a new panel type can't quietly ship without history. */
  history?: false | ReactNode;
  /** A panel's own section under the history and its linked rows, above "Also on this device" (a lock's unlocks). */
  belowHistory?: ReactNode;
  /** Over a full-screen video (the camera) instead of the card; a device the villa's system does not have keeps the
   *  card (no picture to frame). */
  video?: VideoLook;
  onClose: () => void;
  children: ReactNode;
}

/** What a window over a full-screen video hands the frame: its picture and its own controls. The frame draws the rest
 *  of every device window around them (VideoFrame). */
export interface VideoLook {
  /** The picture, filling the window (the camera's feed, its spinner, its "Try again"). */
  view: ReactNode;
  /** Under the names and the issue line (the camera's "Reset zoom"). */
  underNames?: ReactNode;
  /** The device's own buttons, a group of their own (the camera's moves, siren and sound). */
  deviceControls?: ReactNode;
  /** The window's own buttons, after the linked switch and before Back and Close (the camera's fit, full screen). */
  controls?: ReactNode;
  /** The bar above the buttons (the camera's day); the linked sensor's strip is drawn under it by the frame. */
  status: ReactNode;
  /** The top row, coming and going with the rest (the cameras' names). */
  names?: ReactNode;
  /** The window's own classes on the frame ("chrome-hidden") and what it listens to there. */
  className?: string;
  rootProps?: { onPointerMove?: (e: React.PointerEvent) => void; onPointerDown?: (e: React.PointerEvent) => void;
    onKeyDown?: () => void };
  /** The frame's element, for the window's own use (full screen, a swipe anywhere in it). */
  rootRef?: MutableRefObject<HTMLDivElement | null>;
  /** The frame holds the controls up (its readings or issue cards open, the mouse over its buttons), or lets go. */
  onHold?: (held: boolean) => void;
}

export default function BasePanel({ title, entityId, icon, className, headerActions, footerLeading, history, belowHistory, video, onClose, children }: Props) {
  const { may, badge, onSetBadgeColor, linked, automation, linkedSensor, motion, back } = usePanelActions();
  // the device window's pieces (its issue cards, Edit, Open Ticket, readings) are DeviceWindowPieces'
  const { resolvedRooms, config } = useConfig();
  const { entities } = useHA();
  const room = entityId ? deviceRoom(resolvedRooms, entityId) : "";
  // ⚠️ A MERGED DEVICE HAS ONE WINDOW, WHATEVER IT IS (owner, 2026-12-06: "one device (one card, one window with its
  // readings' graph together) per device the owner merged"): its own window, its merged readings drawn here, by the
  // frame, under its controls (MergedReadings), never twice under "Also on this device"
  const group = entityId ? groupForPrimary(config.deviceGroups, entityId) : undefined;
  const merged = group ? mergedIds(group) : [];
  // ⚠️ ONE NOTICE, DRAWN BY THE ONE FRAME (architecture review 2026-10-31 round 12 #1): three windows placed it by
  // hand, so a missing sensor said only "UNAVAILABLE" and a missing camera "Camera unavailable", without the "missing
  // since" and the advice the lock's window gave. Missing: the notice instead of the window's own content (it has
  // nothing to show or command). Lost contact: the notice, at the same place, above what the window still shows.
  const missing = !!entityId && missingFromHa(entities, entityId);
  // a merged device has lost contact when every one of its entities has: one lost reading shows its own pill
  const offline = !!entityId && !missing
    && (group ? merged.every((id) => isOffline(entities[id])) : isOffline(entities[entityId]));
  const [colorOpen, setColorOpen] = useState(false);
  const label = room ? `${title}, ${room}` : title;
  // Escape + focus trap + focus restore, from one place (see useModalA11y).
  // This replaced a local Escape-only listener: behind every one of these
  // panels sits the live villa canvas and HUD, so a Tab out of an open panel
  // used to walk straight into controls the user couldn't see behind the
  // scrim.
  // With somewhere to go back to, Escape and the phone's back gesture go back
  // (one step), as the Back button does; Close and a tap outside close.
  // The header badge is a PNG baked from the theme's tokens and the tint below
  // is composited in JS, so neither re-themes through the cascade — a panel
  // left open across a dusk theme flip would keep its old-theme colours.
  const theme = useResolvedTheme();
  if (video && !missing) return <VideoFrame label={label} entityId={entityId} offline={offline} look={video} onClose={onClose} />;

  // The exact map badge for this device (glyph + colour), shown in the header.
  // Clickable — when the profile may edit config — to recolour just this badge.
  const canRecolor = badge && may.edit;
  const badgeImg = badge && (
    <img
      className="panel-badge-img"
      src={badgeImage({ category: badge.category, iconKey: badge.iconKey, state: badge.state, color: badge.color, mark: badge.mark, linkPill: badge.linkPill })}
      key={theme}
      alt=""
      draggable={false}
    />
  );
  // The device's family colour (its badge's, or the one picked for it), for its trend only. ⚠️ ITS CONTROLS NO LONGER
  // WEAR IT (owner, 2026-11-22, colour code rule 3): the power button, a chosen mode, Play / Pause are filled in the
  // device's STATE now (--state, ControlFrame); a family colour is an identity, never a state.
  const deviceTint = badge && categorySurface(badge.category, "active", badge.color);
  // The family's colour for this device's value and trend (trendHue): its badge's hue — the category's, or the one
  // picked for this badge. Others has no family colour of its own: its trend keeps the usual colour.
  const trendHue = badge && (badge.category !== "others" || badge.color) ? deviceTint!.ink : null;

  // ⚠️ THE LOGO OF WHAT IT SHOWS, IN PLACE OF ITS BADGE (owner, 2026-12-11): a device that is on and shows an app the
  // Kiosk has a logo for (a TV on YouTube) wears that logo here, on a white tile; its badge comes back when it stops
  const shownSource = entityId && devicePower(entities[entityId], entityId).position === "on"
    ? playerSource(entities[entityId]) : undefined;
  const headerIcon = shownSource && appLogo(shownSource)
    ? <div className="panel-icon app-tile"><AppMark source={shownSource} size={30} /></div>
    : badge
    ? canRecolor
      ? (
        <button
          className="panel-badge-btn"
          onClick={() => setColorOpen(true)}
          data-tip="Change icon colour"
          aria-label="Change icon colour"
        >
          {badgeImg}
        </button>
      )
      : <div className="panel-icon">{badgeImg}</div>
    : icon && <div className="panel-icon">{icon}</div>;

  return (
    // `device`: a window about ONE device fits its content (owner, 2026-10-20: the one height of 2.496.447 "wrongly
    // applied to the Entity details ones … keep an adjusted height"); a list of devices keeps the one height. Escape /
    // Back goes back to the window it was opened from, when there is one.
    <Window kind={entityId ? "device" : "content"} label={label} onClose={onClose}
      onEscape={back ? back.go : undefined} className={`panel-modal${className ? ` ${className}` : ""}`}
      layer="panel-modal-backdrop" outside={colorOpen && badge && may.edit && (
        <BadgeColorModal
          current={badge.color}
          categoryColor={badge.categoryColor}
          onChange={onSetBadgeColor}
          onClose={() => setColorOpen(false)}
        />
      )}
>
      {/* the title takes the first focus, never the badge (WindowHeader `focus`) */}
      <WindowHeader focus title={title} icon={headerIcon} under={room}>
        {(headerActions || back) && (
          <>
            {headerActions}
            {back && <BackButton onClick={back.go} label={back.label} />}
          </>
        )}
      </WindowHeader>
      <div className="modal-body">
        <TrendHue.Provider value={trendHue}>
        <ChartFrameShare>
        {/* one range for the window's bands: the device's and its linked sensor's (HistoryRangeShare) */}
        <HistoryRangeShare device={entityId}
          follow={[linked?.entityId, automation?.entityId, linkedSensor?.entityId, motion?.entityId].filter((id): id is string => !!id)}>
        {/* ⚠️ WHAT IS WRONG, FIRST, WITH ITS BUTTONS (owner, 2026-12-06): the Inbox's card of this device's open issues
            (DeviceIssues), where the header's warning sign only led to it (owner, 2026-10-24) */}
        <DeviceIssues />
        {(missing || offline) && <UnavailableNotice entityId={entityId} />}
        {!missing && children}
        {/* The "last N hours" history section — rendered HERE, in the shared
            chrome, for the same reason the linked-entity switch above is:
            so every panel about a device gets it identically and a NEW panel
            type cannot ship without it.

            It used to be opt-in, added per panel, and that is exactly how
            climate and media ended up as the only two device panels with no
            history at all — reported from a screenshot of an AC panel. The
            range-picker work that touched this area twice could not have
            caught it either, because it audited the panels that already HAD
            a timeline; a panel with none is invisible to that check. Made
            structural rather than fixed twice. A panel's own chart comes in
            through the same slot (the `history` prop), so it sits at the
            same place. */}
        {/* Not for an entity Home Assistant does not have: it has no history to wait for (its notice says why). */}
        {history !== false && entityId && !missing && (group
          ? <MergedReadings group={group} own={history ?? <LastDayTimeline entityId={entityId} />} />
          : history ?? <LastDayTimeline entityId={entityId} />)}
        {/* A linked SENSOR has nothing to switch: its band, under the device's own, at its width and over its range
            (owner, 2026-10-21) — LinkedSensorRow */}
        {linkedSensor && <LinkedSensorRow entityId={linkedSensor.entityId} label={linkedSensor.label} role="linked entity" />}
        {/* The device's linked entity that can be SWITCHED (Advanced Settings), in every panel type: the same row, the
            same place, as a linked sensor and a camera's motion sensor (owner, 2026-11-14: it sat above the reading),
            its switch before its name, its band over the window's range. The same switch as the group window's rows. */}
        {linked && <SwitchedRow row={linked} role="linked entity" />}
        {/* The device's automation (Advanced Settings, owner 2026-12-11: "right below the linked entity line"): the same
            row and the same switch, on while the automation is enabled; the owner's only (useOpenPanelActions). */}
        {automation && <SwitchedRow row={automation} role="automation" />}
        {/* a camera's motion sensor: the same band, the same place (owner, 2026-10-21: "apply consistently the same
            layout for motion sensor linked to camera") — it was a dot and "Clear · motion sensor" at the top */}
        {motion && <LinkedSensorRow entityId={motion.entityId} label={motion.label} role="motion sensor" />}
        {/* The device's other readings — the same physical device, one place
            (2.496.260), always UNDER the history. A grouped lock kept only a
            read-only summary, and a pump plug's energy meter had no panel of
            its own to be found in. */}
        {!missing && belowHistory}
        <DeviceReadings except={merged} />
        </HistoryRangeShare>
        </ChartFrameShare>
        </TrendHue.Provider>
      </div>
      {/* The shared footer (ModalFooter): the left group is always there,
          empty or not, so Close sits right as in every dialog. */}
      <ModalFooter onClose={onClose} leading={
        <div className="btn-row">
          {footerLeading}
          <EditButton />
          {/* the issue card holds the ticket's buttons while it shows */}
          <OpenTicketButton />
        </div>
      } />
    </Window>
  );
}

/** A row of the card that switches an entity (the device's linked entity, its automation): its band under the window's
 *  history (LinkedSensorRow), its own switch before its name: a toggle, or a lock's padlock (SwitchFace), in its
 *  device's colours. The same switch as the group window's rows. */
function SwitchedRow({ row, role }: { row: SwitchRow; role: "linked entity" | "automation" }) {
  return (
    <LinkedSensorRow entityId={row.entityId} label={row.label} role={role}
      control={<SwitchFace entityId={row.entityId} isOn={row.isOn} {...linkedSwitchProps(row)} />} />
  );
}

/** The same switch over a full-screen video: a button lit while on, its words in its tip. */
function VideoSwitch({ row, style }: { row: SwitchRow; style?: CSSProperties }) {
  return (
    <Button on="photo" lit={row.isOn} icon={switchIcon(row.entityId, row.isOn)} className="camera-linked-btn"
      {...linkedSwitchProps(row)}
      tip={`${row.label}: ${linkedStateWords(row, row.entityId)}${row.known ? `, ${switchTip(row.entityId, row.isOn).toLowerCase()}` : ""}`}
      style={style} />
  );
}

/** The linked sensor's strip under the bar over a video (px): with the bar above it (the camera's 36 px), the
 *  controls' 56 px. */
const VIDEO_LINKED_STRIP_PX = 16;

/** ⚠️ THE FRAME OVER A FULL-SCREEN VIDEO (architecture review round 1, 2026-12-06): what CameraPanel drew by hand.
 *  The picture fills the window; the header (the window's `names` row, the issue line folded under it; no title: its
 *  name is the dialog's, for a screen reader, and the camera's picture shows it already)
 *  and the bottom row (the bar, every button under it) are laid over it, and come and go together with the window's
 *  own `className` ("chrome-hidden"). No Open Ticket over a video (owner, 2026-12-06: "Remove the Open Ticket
 *  button"): the issue line's cards keep the ticket's own buttons. Escape and Back, the focus kept in and the dialog's
 *  name are the frame's, as Window's are the card's. */
function VideoFrame({ label, entityId, offline, look, onClose }: {
  label: string; entityId?: string; offline: boolean; look: VideoLook; onClose: () => void;
}) {
  const { linked, automation, linkedSensor, back, readings } = usePanelActions();
  const { connected } = useHA();
  // Escape and Back (back one window when it was opened from another), the focus kept in: one call, as Window's
  const a11yRef = useModalA11y(back ? back.go : onClose);
  const { rootRef } = look;
  const rootEl = useRef<HTMLDivElement | null>(null);
  const setRoot = useCallback((el: HTMLDivElement | null) => {
    (a11yRef as MutableRefObject<HTMLDivElement | null>).current = el;
    rootEl.current = el;
    if (rootRef) rootRef.current = el;
  }, [a11yRef, rootRef]);
  // "Also on this device" opens over the picture beside its button (readingsMenuPlace); Escape and Back close it first
  const [readingsOpen, setReadingsOpen] = useState(false);
  const closeReadings = useCallback(() => setReadingsOpen(false), []);
  useBackToClose(closeReadings, readingsOpen);
  const readingsBtn = useRef<HTMLButtonElement | null>(null);
  const [menuPlace, setMenuPlace] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!readingsOpen) return;
    const place = () => {
      const root = rootEl.current?.getBoundingClientRect(), btn = readingsBtn.current?.getBoundingClientRect();
      // beside the buttons, it opens left of the leftmost (a phone held sideways may have two columns of them)
      const lefts = [...(rootEl.current?.querySelectorAll(".camera-controls button") ?? [])].map((b) => b.getBoundingClientRect().left);
      if (root && btn) setMenuPlace(readingsMenuPlace(root, btn, Math.min(btn.left, ...lefts)));
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [readingsOpen]);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [hovering, setHovering] = useState(false);
  // what the frame has open, or the mouse over its buttons, keeps the controls up (the window's own timer)
  const { onHold } = look;
  const held = readingsOpen || issuesOpen || hovering;
  useEffect(() => { onHold?.(held); }, [held, onHold]);
  // the side rail's order of a button (a phone held sideways): Close first, then Back, the linked switch last
  const rail = useRailLayout();
  const vOrder = (n: number): CSSProperties | undefined => (rail ? { order: n } : undefined);
  const hasReadings = !!readings && readings.length > 0;
  return (
    <div className={`camera-fullscreen${look.className ? ` ${look.className}` : ""}`} ref={setRoot}
      role="dialog" aria-modal="true" aria-label={label} {...look.rootProps}>
      {/* ⚠️ THE TOP IS THE NAMES ONLY (owner, 2026-12-06: "I asked you to only move the camera shortcut ones. The
          control buttons shall stay at the bottom"). ⚠️ NO TITLE (owner, 2026-12-06: "You can remove the title
          completely, as it appears in the camera overlay already"): the dialog's `label` still names it to a screen
          reader. The window's `names` row first, the issue line and its own extra (Reset zoom) under it. */}
      <div className="camera-header">
        {look.names}
        {/* what is wrong, one folded line, as in every device window */}
        <div className="camera-issues"><DeviceIssues onOpen={setIssuesOpen} /></div>
        {look.underNames}
      </div>
      {readingsOpen && hasReadings && (
        <>
          <div className="camera-picker-backdrop" onClick={closeReadings} />
          <div className="hud-menu camera-readings-menu" role="dialog" aria-label="Also on this device" style={menuPlace}>
            <DeviceReadings opened />
          </div>
        </>
      )}
      {look.view}
      {/* lost contact: the notice every device window shows, since when, over the picture (no spinner) */}
      {connected && offline && (
        <div className="camera-loading"><UnavailableNotice entityId={entityId} /></div>
      )}
      <div className="camera-bottom-row"
        // mouse only: a hover that holds the controls means nothing on touch, where it never clears
        onPointerEnter={(e) => { if (e.pointerType === "mouse") setHovering(true); }}
        onPointerLeave={(e) => { if (e.pointerType === "mouse") setHovering(false); }}>
        <div className={`camera-status-bar${linkedSensor ? " has-linked" : ""}`}>
          {look.status}
          {/* the linked sensor's day under the bar: the band the card draws (LinkedSensorRow), named on hover */}
          {linkedSensor && <VideoLinkedStrip entityId={linkedSensor.entityId} label={linkedSensor.label} vertical={rail} />}
        </div>
        {/* every button of the window, under the bar at the right: the device's own, then the window's; each group wraps
            whole onto the line above when the row cannot hold both */}
        <div className="camera-controls">
          <div className="camera-device-controls">{look.deviceControls}</div>
          <div className="camera-window-controls">
            {hasReadings && (
              <Button ref={readingsBtn} on="photo" lit={readingsOpen} icon={<ListTree aria-hidden="true" />}
                label="Also on this device" aria-expanded={readingsOpen} style={vOrder(3)}
                onClick={() => setReadingsOpen((o) => !o)} />
            )}
            <EditButton on="photo" style={vOrder(4)} />
            {/* the linked switch, the card's linked row over a video: lit while on */}
            {linked && <VideoSwitch row={linked} style={vOrder(5)} />}
            {/* the device's automation: the same button, after the linked switch */}
            {automation && <VideoSwitch row={automation} style={vOrder(5)} />}
            {look.controls}
            {back && <Button on="photo" icon={<ArrowLeft />} label={`Back to ${back.label}`} style={vOrder(1)} onClick={back.go} />}
            <Button on="photo" icon={<X />} label="Close" style={vOrder(1)} onClick={onClose} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Where "Also on this device" opens over a video, from the frame's and its button's boxes: above the button, its right
 *  edge at the button's, as tall as the room above allows; beside the buttons (left of `buttonsLeft`, the leftmost one's
 *  edge, from the button's top) when the room above is short (a phone held sideways: the buttons in columns at the
 *  right). Never closer than 12 px to the window's edges. */
function readingsMenuPlace(root: DOMRectReadOnly, btn: DOMRectReadOnly, buttonsLeft: number): CSSProperties {
  const EDGE = 12, GAP = 8, WANT = 200;
  const width = Math.min(320, root.width - 2 * EDGE);
  const roomAbove = btn.top - root.top - EDGE - GAP;
  const clampRight = (r: number) => Math.max(EDGE, Math.min(r, root.width - width - EDGE));
  if (roomAbove >= WANT) {
    return { width, right: clampRight(root.right - btn.right), bottom: root.bottom - btn.top + GAP, maxHeight: Math.min(roomAbove, 420) };
  }
  const top = Math.max(EDGE, btn.top - root.top);
  return { width, right: clampRight(root.right - buttonsLeft + GAP), top, maxHeight: Math.min(root.height - top - EDGE, 420) };
}

function VideoLinkedStrip({ entityId, label, vertical }: { entityId: string; label: string; vertical: boolean }) {
  const { entities } = useHA();
  const rule = useStatusRule();
  const { data, status } = useHistorySource({ s: { kind: "states", ids: [entityId], hours: 24 } });
  return (
    <div className="camera-linked-strip" data-tip={`${label} (linked entity)`}>
      <StateTimeline data={data?.s[entityId] ?? []} status={status} height={VIDEO_LINKED_STRIP_PX} vertical={vertical}
        hours={24} legend={false}
        colorFor={readingOf(entityId, entities[entityId], "binary_sensor", rule).stateColor ?? historyStateColor(entityId, rule)}
        labelFor={stateWords(entityId, entities[entityId]?.attributes.device_class as string | undefined)} />
    </div>
  );
}
