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

import Window, { WindowHeader } from "@/components/common/Window";
import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject, type ReactNode } from "react";
import { ChevronLeft, ListTree, X } from "lucide-react";
import { linkedSwitchProps, usePanelActions, useStatusRule } from "./PanelActionsContext";
import { cameraBarRows, isSwitchRow, rowStateWords, type SwitchRow, type WindowRow } from "./windowRows";
import SwitchFace, { switchIcon } from "./SwitchFace";
import Button from "@/components/common/Button";
import { useModalA11y } from "@/hooks/useModalA11y";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useRailLayout } from "@/utils/railLayout";
import { useHistorySource } from "@/hooks/useHistorySource";
import StateTimeline from "./StateTimeline";
import { entityBand } from "@/config/reading";
import { switchTip } from "@/utils/switchWords";
import { TrendHue } from "./trendHue";
import { WindowBands } from "./chartFrame";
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
import { useVillaModel } from "@/config/VillaModel";
import UnavailableNotice from "./UnavailableNotice";
import { deviceRoom } from "@/config/devicePlace";
import { useCameraChrome } from "./cameraChrome";
// the strip under the camera's bar: its height is one part of the bar's one sum (cameraDayBar)
import { LINKED_STRIP_PX } from "./cameraDayBar";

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
  /** The frame's element, for the window's own use (full screen, a swipe anywhere in it). */
  rootRef?: MutableRefObject<HTMLDivElement | null>;
  /** What the cross does instead of closing the window, while the window shows something over its picture (the
   *  camera's snapshot: back to live, owner 2026-12-22). Escape and Back keep their own way. */
  closeTo?: { label: string; go: () => void };
}

export default function BasePanel({ title, entityId, icon, className, headerActions, footerLeading, history, belowHistory, video, onClose, children }: Props) {
  const { may, badge, onSetBadgeColor, rows = [], back } = usePanelActions();
  // the device window's pieces (its issue cards, Edit, Open Ticket, readings) are DeviceWindowPieces'
  const { resolvedRooms, config } = useConfig();
  const { devices } = useVillaModel();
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
  const missing = !!entityId && devices.missing(entityId);   // never before the villa has been read whole
  // a merged device has lost contact when every one of its entities has: one lost reading shows its own pill
  // (VillaDevices.lostContact: a state not in yet before the villa is read whole is not lost yet)
  const offline = !!entityId && !missing
    && (group ? merged.every((id) => devices.lostContact(id)) : devices.lostContact(entityId));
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

  // A device showing an app the Kiosk has a logo for (a TV on YouTube) wears that logo in its badge, here as on the map
  // (badgeIconKeys.iconKeyFor, owner 2026-12-12): the same picture
  const headerIcon = badge
    ? canRecolor
      ? (
        <button
          className="panel-badge-btn"
          onClick={() => setColorOpen(true)}
          data-tip="Change Icon Colour"
          aria-label="Change Icon Colour"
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
      {/* the body knows whether a row leads its band with a switch: every band of the window starts after that column */}
      <WindowBands className="modal-body" switches={rows.some(isSwitchRow)}>
        <TrendHue.Provider value={trendHue}>
        {/* one range for the window's bands: the device's and its rows' (HistoryRangeShare) */}
        <HistoryRangeShare device={entityId} follow={rows.map((r) => r.entityId)}>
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
        {/* ⚠️ ITS ROWS, ONE LIST (windowRows, architecture review 2026-12-13): under the device's own band, at its width
            and over its range (owner, 2026-10-21), the same row for each, its switch left of its band when it has one
            (owner, 2026-11-14: it sat above the reading) — the linked entity, the automation right below it (owner,
            2026-12-11), a camera's motion sensor (owner, 2026-10-21: it was a dot at the top) */}
        {rows.map((r) => <RowBand key={`${r.role} ${r.entityId}`} row={r} />)}
        {/* The device's other readings — the same physical device, one place
            (2.496.260), always UNDER the history. A grouped lock kept only a
            read-only summary, and a pump plug's energy meter had no panel of
            its own to be found in. */}
        {!missing && belowHistory}
        <DeviceReadings except={merged} />
        </HistoryRangeShare>
        </TrendHue.Provider>
      </WindowBands>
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

/** A row of the card (windowRows): its band under the window's history (LinkedSensorRow); one that switches its entity
 *  (the linked entity, the automation) has its own switch left of its band: a toggle, or a lock's padlock (SwitchFace),
 *  in its device's colours. The same switch as the group window's rows. */
function RowBand({ row }: { row: WindowRow }) {
  return (
    <LinkedSensorRow entityId={row.entityId} label={row.label} role={row.role}
      control={isSwitchRow(row) ? <SwitchFace entityId={row.entityId} isOn={row.switch.isOn}
        unsure={row.switch.known ? undefined : row.switch.contact} {...linkedSwitchProps(row)} /> : undefined} />
  );
}

/** The same switch over a full-screen video: a button lit while on, its words in its tip. */
function VideoSwitch({ row, style }: { row: SwitchRow; style?: CSSProperties }) {
  return (
    <Button on="photo" lit={row.switch.isOn} icon={switchIcon(row.entityId, row.switch.isOn)} className="camera-linked-btn"
      {...linkedSwitchProps(row)}
      tip={`${row.label}: ${rowStateWords(row.switch, row.entityId)}${row.switch.known ? `, ${switchTip(row.entityId, row.switch.isOn).toLowerCase()}` : ""}`}
      style={style} />
  );
}

/** ⚠️ THE FRAME OVER A FULL-SCREEN VIDEO (architecture review round 1, 2026-12-06): what CameraPanel drew by hand.
 *  The picture fills the window; the header (the window's `names` row, the issue line folded under it; no title: its
 *  name is the dialog's, for a screen reader, and the camera's picture shows it already)
 *  and the bottom row (the bar, every button under it) are laid over it, and come and go together ("chrome-hidden", by
 *  cameraChrome's rule). No Open Ticket over a video (owner, 2026-12-06: "Remove the Open Ticket
 *  button"): the issue line's cards keep the ticket's own buttons. Escape and Back, the focus kept in and the dialog's
 *  name are the frame's, as Window's are the card's. */
function VideoFrame({ label, entityId, offline, look, onClose }: {
  label: string; entityId?: string; offline: boolean; look: VideoLook; onClose: () => void;
}) {
  const { rows = [], back, readings } = usePanelActions();
  // its rows over a video (windowRows): the switches as buttons, the bands but the motion as strips under the bar
  const strips = cameraBarRows(rows).strips;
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
  // ⚠️ THE CONTROLS SHOW AND HIDE BY ONE RULE (cameraChrome, architecture review 2026-12-13): what the frame has open,
  // or the mouse over its buttons, holds them up; every press, move and key in the window reaches the rule from here
  const chrome = useCameraChrome(readingsOpen || issuesOpen || hovering);
  // the side rail's order of a button (a phone held sideways): Close first, then Back, the linked switch last
  const rail = useRailLayout();
  const vOrder = (n: number): CSSProperties | undefined => (rail ? { order: n } : undefined);
  const hasReadings = !!readings && readings.length > 0;
  return (
    <div className={`camera-fullscreen${chrome.shown ? "" : " chrome-hidden"}`} ref={setRoot}
      role="dialog" aria-modal="true" aria-label={label} {...chrome.rootProps}>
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
          <div className="hud-menu camera-readings-menu" role="dialog" aria-label="Additional Readings" style={menuPlace}>
            <DeviceReadings opened />
          </div>
        </>
      )}
      {look.view}
      {/* lost contact: the notice every device window shows, since when, over the picture (no spinner) */}
      {connected && offline && (
        // the issue line comes and goes with the controls: hidden, it says nothing, and the notice says it all
        <div className="camera-loading"><UnavailableNotice entityId={entityId} issueLineShown={chrome.shown} /></div>
      )}
      <div className="camera-bottom-row"
        // mouse only: a hover that holds the controls means nothing on touch, where it never clears
        onPointerEnter={(e) => { if (e.pointerType === "mouse") setHovering(true); }}
        onPointerLeave={(e) => { if (e.pointerType === "mouse") setHovering(false); }}>
        <div className={`camera-status-bar${strips.length ? " has-linked" : ""}`}>
          {look.status}
          {/* the linked sensor's day under the bar: the band the card draws (LinkedSensorRow), named on hover */}
          {strips.map((r) => <VideoLinkedStrip key={r.entityId} row={r} />)}
        </div>
        {/* every button of the window, under the bar at the right: the device's own, then the window's; each group wraps
            whole onto the line above when the row cannot hold both */}
        <div className="camera-controls">
          <div className="camera-device-controls">{look.deviceControls}</div>
          <div className="camera-window-controls">
            {hasReadings && (
              <Button ref={readingsBtn} on="photo" lit={readingsOpen} icon={<ListTree aria-hidden="true" />}
                label="Additional Readings" aria-expanded={readingsOpen} style={vOrder(3)}
                onClick={() => setReadingsOpen((o) => !o)} />
            )}
            <EditButton on="photo" style={vOrder(4)} />
            {/* the card's switch rows over a video, in their order (the linked switch, then the automation): lit while on */}
            {rows.filter(isSwitchRow).map((r) => <VideoSwitch key={`${r.role} ${r.entityId}`} row={r} style={vOrder(5)} />)}
            {look.controls}
            {back && <Button on="photo" icon={<ChevronLeft />} label={`Back to ${back.label}`} style={vOrder(1)} onClick={back.go} />}
            <Button on="photo" icon={<X />} label={look.closeTo?.label ?? "Close"} style={vOrder(1)} onClick={look.closeTo?.go ?? onClose} />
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

/** A band row's strip under the camera's bar: the band the card draws, thin, named with its role on hover. */
function VideoLinkedStrip({ row: { entityId, label, role } }: { row: WindowRow }) {
  const { entities } = useHA();
  // its colours and words, as every band's (config/reading.entityBand)
  const band = entityBand(entityId, entities[entityId], useStatusRule());
  const { data, status } = useHistorySource({ s: { kind: "states", ids: [entityId], hours: 24 } });
  return (
    <div className="camera-linked-strip" data-tip={`${label} (${role})`}>
      <StateTimeline data={data?.s[entityId] ?? []} status={status} height={LINKED_STRIP_PX}
        hours={24} legend={false} colorFor={band.colorFor} labelFor={band.labelFor} />
    </div>
  );
}
