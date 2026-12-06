// src/components/hud/LegendModal.tsx
// "What do these colours mean?" — the category filter icons already double as
// a colour legend (a lit icon uses the same gradient as that category's map
// badges — see HUD.tsx), and each device panel's status pill explains its OWN
// state colour, but nothing ties the whole colour language together in one
// place. A first-time user has to tap around and learn it by trial. This is
// that reference, one tap away, not shown by default.

import Window, { WindowHeader } from "@/components/common/Window";
import { CATEGORY_ORDER, CATEGORY_LABELS, CATEGORY_ICONS, CATEGORY_WORDS, categorySurface, type DeviceSurfaceState } from "@/config/EntityCategories";
import { badgeImage } from "@/babylon/badgeIcons";
import type { BadgeMark, LinkPill } from "@/utils/deviceActivity";
import { useResolvedTheme } from "@/hooks/useResolvedTheme";
import { NOT_KEPT_COLOR, STATUS_COLOR } from "@/utils/stateColors";
import { useConfig } from "@/config/ConfigContext";
import { overviewKeyHelp } from "@/babylon/overviewKeys";
import { healthPill } from "@/babylon/healthPill";
import type { RoomHealth } from "@/babylon/summaryLook";
import ModalFooter from "@/components/common/ModalFooter";
import IconButton from "@/components/common/IconButton";
import { Lightbulb, List, Minus, Plus } from "lucide-react";
import OnOffToggle from "@/components/common/OnOffToggle";
import Button from "@/components/common/Button";
import type { Category } from "@/types/scene.types";

/** What the MAP badge says — drawn by the badge renderer itself (babylon/badgeIcons.badgeImage), so this legend
 *  cannot describe a badge the app no longer draws. A representative category ("light") stands in for "whichever
 *  category this device belongs to".
 *
 *  ⚠️ THE SQUARE SAYS WHAT THE DEVICE DOES, THE CORNER MARK WHAT IS WRONG (owner, 2026-10-22: badge proposal 2,
 *  "Corner dot"): the face is off or on, never a problem colour; one mark at most, top-right, in the order below
 *  (deviceActivity.MARK_ORDER). ONE CORNER PER DEVICE (owner, 2026-10-22): the top-right pill is the device itself,
 *  the bottom-right one the device linked to it — its own problem with the same marks, else filled on / hollow off.
 *  ⚠️ ONE AMBER, URGENCY BY A PULSE (owner, 2026-11-15): an alarm and a critical device silent had their own colour
 *  beside the fault's amber; every "needs attention" mark is amber now, and what must be acted on now pulses
 *  (deviceActivity.URGENT_MARKS), drawn here with the same pulse (`urgent`, 08-shared.css). */
const BADGE_ITEMS: { label: string; state: DeviceSurfaceState; mark?: BadgeMark; linkPill?: LinkPill; note: string; pulse?: boolean }[] = [
  { label: "Off", state: "off", note: "Plain square, icon in the device's colour, resting" },
  { label: "On", state: "active", note: "Tinted in the device's colour, on, or working" },
  { label: "Bottom-right pill", state: "off", linkPill: "on",
    note: "The device linked to it, filled when on, hollow when off, or its own problem with the same marks" },
  { label: "Top-right dot", state: "active", mark: "active", note: "In use, motion seen, a door open, a lock unlocked" },
  { label: "Amber \"!\"", state: "off", mark: "fault",
    note: "Something needs attention: an open fault, or an alarm (a leak, smoke, a low battery, a jammed lock, a critical door left unlocked)" },
  { label: "Amber \"?\"", state: "unavailable", mark: "critical", note: "A critical device has gone silent" },
  { label: "Pulsing", state: "active", mark: "alarm", pulse: true,
    note: "Act now: an alarm, or a critical device gone silent. An open fault does not pulse" },
  { label: "Grey \"?\"", state: "unavailable", mark: "lost", note: "No contact, the square is faded" },
  { label: "Grey \"z\"", state: "off", mark: "asleep", note: "Asleep by design, its last report is shown" },
  { label: "Blue \"…\"", state: "off", mark: "moving", note: "Moving, locking, opening, closing" },
];

/** A room chip: its number's colour is the room's health (summaryLook.roomHealth → colors.healthPill). */
const CHIP_COUNTS: { label: string; health: RoomHealth; note: string }[] = [
  { label: "Green number", health: "ok", note: "All right, every device is reporting and nothing needs attention" },
  { label: "Grey number", health: "unavailable", note: "No contact with a device in the room" },
  { label: "Amber number", health: "alert",
    note: "Something in the room needs attention: an alarm, a critical device gone silent or an open fault, shown before grey" },
];

/** The six status colours, as every pill, history bar, switch and 3D object paints them (utils/stateColors
 *  STATUS_COLOR, read here so the legend cannot describe another colour). ⚠️ ONE MEANING PER COLOUR (owner,
 *  2026-11-13; swapped 2026-11-15; the colour code's seven rules 2026-11-22): green is "the device is alive, and
 *  reporting the usual state", red "in use" and nothing else, amber "needs attention" (an error too), what is urgent
 *  pulsing. */
const STATUS_ITEMS: { label: string; swatch: string; note: string }[] = [
  { label: "Usual", swatch: STATUS_COLOR.usual, note: "Alive, in its usual state: off, closed, locked, no motion, no leak, disarmed" },
  { label: "On / active", swatch: STATUS_COLOR.active,
    note: "In use, nothing wrong: on, open, unlocked (a critical door too, its problem is its amber \"!\"), motion seen, occupied, playing, armed. A switch or padlock is filled red while in use, green at rest" },
  // ONE entry for the one meaning (owner, 2026-11-15): moving, and a cover part of the way open (panelRules.PARTIALLY_OPEN)
  { label: "In between", swatch: STATUS_COLOR.transitional,
    note: "Moving (opening, closing, locking, arming), a curtain, blind or shutter partly open, a ticket in progress" },
  { label: "Needs attention", swatch: STATUS_COLOR.warn,
    note: "A leak or smoke, a jammed lock, a fault, a critical device offline, the \"!\" of a critical door left unlocked, an action that failed. What is urgent pulses: act now" },
  { label: "Unavailable", swatch: STATUS_COLOR.unavailable, note: "No contact with the device, or with the villa's system" },
  { label: "No value", swatch: STATUS_COLOR.noValue, note: "The device answers with no value to give right now" },
  // the same empty track, said apart (stateColors.NOT_KEPT_COLOR)
  { label: "Not kept", swatch: NOT_KEPT_COLOR, note: "A history older than the villa's system keeps" },
];

/** What the simple top bar moved into this window (permissions.simpleTopBar; owner, 2026-12-06, option C2): each
 *  family shown or hidden on the map, the badges' size; the top bar's own handlers, so both bars do it one way. */
export interface MapSettings {
  hidden: readonly Category[];
  onToggle: (category: Category) => void;
  /** The badges' size now (1 = 100%), whether it may go down or up, and a step. */
  scale: number;
  canSmaller: boolean;
  canBigger: boolean;
  onStep: (bigger: boolean) => void;
}

export default function LegendModal({ onClose, listable, onListCategory, onShowTips, has3d = true, map }: {
  /** The simple top bar's (permissions.simpleTopBar): the window is "Map", opening on what the map shows and the
   *  badges' size. None: "Map colours & keys", as for every other profile. */
  map?: MapSettings;
  onClose: () => void;
  /** False on the villa pictures: the keys and the chip's line say what the pictures do (PictureView). */
  has3d?: boolean;
  /** Open the Quick tips card again (FirstRunTips), as on a first sign-in; the device's "seen" mark is left as it is. */
  onShowTips: () => void;
  /** The categories this profile may list. */
  listable: readonly Category[];
  /** A category's device list: what holding its icon in the top bar opens (UI scan, 2026-11-10: a list reached only
   *  by a hold gets something to press). */
  onListCategory: (category: Category) => void;
}) {
  const { config } = useConfig();
  // Focus trap + Escape + focus restore (see useModalA11y).
  // Every swatch below is a colour composited in JS from the theme's tokens,
  // not a CSS variable the cascade would re-evaluate — so this legend has to
  // re-render when the theme changes or it documents the wrong colours.
  const theme = useResolvedTheme();
  return (
    // Same shell as every other full modal (Settings, Config Editor, group
    // panels) — .settings-modal's 780px width, not the narrow device-panel
    // card. It already reuses .modal-header/-body/-footer below; sharing
    // the outer width too means this is a genuine "same modal, different
    // content" reuse instead of its own one-off sizing.
    <Window kind="content" label={map ? "Map" : "Map colours and keys"} onClose={onClose} className="settings-modal" frameKey={theme}>
      <WindowHeader title={map ? "Map" : "Map colours & keys"} />
      <div className="modal-body">
        {map && <MapShown map={map} families={listable} />}
        <div className="section-title">Device category (badge colour when on)</div>
        <p className="muted body-text" style={{ marginTop: 4 }}>
          A device's badge is plain at rest, its icon in its category
          colour, the whole square takes the colour once it is on. The list
          icon beside a category lists its devices.
        </p>
        <div className="legend-grid">
          {CATEGORY_ORDER.map((c) => (
            <div className="legend-row" key={c}>
              <span
                className="legend-swatch"
                style={{ background: categorySurface(c, "active").fill, border: `1.5px solid ${categorySurface(c, "active").ring}` }}
              />
              <span>{CATEGORY_LABELS[c]}</span>
              {listable.includes(c) && (
                <IconButton small label={`List the ${CATEGORY_LABELS[c]} devices`} onClick={() => onListCategory(c)}>
                  <List size={16} />
                </IconButton>
              )}
            </div>
          ))}
        </div>

        <div className="section-title">On the map (badge state)</div>
        <p className="muted body-text" style={{ marginTop: 4 }}>
          The square says what a device does. The top-right pill is the
          device itself: what is wrong with it, the most urgent first.
        </p>
        <div className="legend-grid">
          {BADGE_ITEMS.map((b) => (
            <div className="legend-row" key={b.label}>
              <img
                className={b.pulse ? "legend-badge urgent" : "legend-badge"}
                src={badgeImage({ category: "light", iconKey: "lightbulb", state: b.state, mark: b.mark, linkPill: b.linkPill, bakePx: 64 })}
                alt=""
                draggable={false}
              />
              <span>
                <strong>{b.label}</strong>
                <span className="fine-print legend-note">{b.note}</span>
              </span>
            </div>
          ))}
          <div className="legend-row">
            <span className="legend-badge" aria-hidden />
            <span className="fine-print legend-note">A device hidden in the villa's system has no badge.</span>
          </div>
        </div>

        {/* Drawn from the same owner as the chip's number: healthPill. */}
        <div className="section-title">Room chips (zoomed out)</div>
        <p className="muted body-text" style={{ marginTop: 4 }}>
          A room's name with its number of devices. The number's colour says
          whether the room is all right.
          Rooms too close together share one chip: it shows the busiest room,
          with a small "+3" on its bottom edge for the other rooms. Tap the +3
          to see every room, each with its own number, and the "−" to fold it
          again. The +3 takes the colour of anything wrong in the rooms it
          hides. {has3d ? "Tap a room's line to go to that room." : "Tap a room's line to show its controls."}
        </p>
        <div className="legend-grid">
          {CHIP_COUNTS.map((n) => (
            <div className="legend-row" key={n.label}>
              <span className="legend-swatch legend-swatch-round legend-count" style={{
                background: healthPill(n.health).fill, color: healthPill(n.health).ink,
              }}>3</span>
              <span>
                <strong>{n.label}</strong>
                <span className="fine-print legend-note">{n.note}</span>
              </span>
            </div>
          ))}
        </div>

        {/* The keyboard, as the current Natural Scroll setting makes it act
            (overviewKeys.overviewKeyHelp) — nowhere else says it.
            ⚠️ THE PICTURES HAVE THEIR OWN KEYS (owner, 2026-12-06): this told a pictures device how to fly and walk.
            Their buttons' keys are PictureView's PictureButton: an arrow moves, Enter taps, holding Enter holds. */}
        {has3d ? (<>
        <div className="section-title">Moving around with a keyboard</div>
        <p className="muted body-text" style={{ marginTop: 4 }}>
          Bird's-eye view, hold a key to keep moving{config.naturalScrolling ? " (Natural Scroll is on)" : " (Natural Scroll is off)"}:
        </p>
        <div className="legend-keys">
          {overviewKeyHelp(config.naturalScrolling).map((k) => (
            <div className="legend-row" key={k.keys}><kbd>{k.keys}</kbd><span>{k.does}</span></div>
          ))}
        </div>
        <p className="muted body-text">
          Walking: ↑ ↓ or W S walk, ← → or A D turn, Q / E step sideways, Shift + ↑ ↓ look up or down.
        </p>
        </>) : (<>
        <div className="section-title">Using a keyboard</div>
        <p className="muted body-text" style={{ marginTop: 4 }}>
          Arrow keys move between badges and room chips, Enter taps the one you are on, holding Enter holds it.
        </p>
        </>)}

        <div className="section-title">Status colours</div>
        <p className="muted body-text" style={{ marginTop: 4 }}>
          One colour for each meaning, on a device's status pill, its history bar and its On button.
          A striped period in a bar mixed several states, in their colours.
        </p>
        <div className="legend-grid">
          {STATUS_ITEMS.map((s) => (
            <div className="legend-row" key={s.label}>
              <span className="legend-swatch legend-swatch-round" style={{ background: s.swatch }} />
              <span>
                <strong>{s.label}</strong>
                <span className="fine-print legend-note">{s.note}</span>
              </span>
            </div>
          ))}
        </div>
      </div>
      <ModalFooter onClose={onClose} leading={
        // the footer's own button, as Settings' "Advanced Settings": it leaves this window for the tips card
        <Button icon={<Lightbulb size={18} aria-hidden />} onClick={onShowTips} label="Show the tips again"
          shortOnPhone>Show the tips again</Button>
      } />
    </Window>
  );
}

/** ⚠️ THE MAP'S SWITCHES, IN THE MAP WINDOW (owner, 2026-12-06, option C2: for the simple top bar, a family's button
 *  opens its list, so showing or hiding it on the map moved here): each family this profile may see, On or Off on the
 *  map, two to a line where they fit; then the badges' size, Smaller and Bigger around it. */
function MapShown({ map, families }: { map: MapSettings; families: readonly Category[] }) {
  return (
    <>
      <div className="section-title">Show on the map</div>
      <div className="map-switches">
        {families.map((c) => {
          const Icon = CATEGORY_ICONS[c];
          return (
            <OnOffToggle key={c} on={!map.hidden.includes(c)} onChange={() => map.onToggle(c)}
              ariaLabel={`${CATEGORY_LABELS[c]} badges on the map`} label={CATEGORY_WORDS[c]} icon={<Icon size={18} />}
              title={`Show the ${CATEGORY_LABELS[c]} badges on the map`} />
          );
        })}
      </div>
      <div className="section-title">Badge size</div>
      <div className="map-size">
        <Button icon={<Minus size={18} />} label="Smaller badges" onClick={() => map.onStep(false)} disabled={!map.canSmaller}> Smaller</Button>
        <span className="map-size-value">{Math.round(map.scale * 100)}%</span>
        <Button icon={<Plus size={18} />} label="Bigger badges" onClick={() => map.onStep(true)} disabled={!map.canBigger}> Bigger</Button>
      </div>
    </>
  );
}
