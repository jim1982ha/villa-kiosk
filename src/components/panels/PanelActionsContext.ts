// src/components/panels/PanelActionsContext.ts
// Header extras the shared BasePanel shows for whichever device panel is open —
// the HA entity_id it controls, and a shortcut to edit that entity in Advanced
// Settings. Provided by Dashboard (which knows the active entity + permissions)
// so BasePanel needn't be threaded through all ten panel components.

import { createContext, useContext } from "react";
import type { Category, EntityMapping } from "@/types/scene.types";
import type { DeviceSurfaceState } from "@/config/EntityCategories";
import type { BadgeMark, LinkPill } from "@/utils/deviceActivity";
import type { ReadingRow } from "@/config/readingRows";
import { rowStateWords, type SwitchRow, type WindowRow } from "./windowRows";
import { switchA11y } from "@/utils/switchWords";
import { PLAIN_STATUS, type StatusRule } from "@/utils/stateColors";
import { deviceWindowState, type WindowFace, type WindowState } from "@/config/windowState";
import { useVillaModel } from "@/config/VillaModel";
import type { HassEntity } from "@/types/ha.types";

export interface PanelActions {
  /** The HA entity_id the open panel controls (shown under the title). */
  entityId?: string;
  /** What this profile may do from the panel — a VALUE (auth/doors), never read from whether a callback exists:
   *  "absent" looks exactly like "may not" (doors.ts carries the history). */
  may: { edit: boolean; reportFault: boolean };
  /** Open Advanced Settings focused on this entity (shown with may.edit). */
  onEdit: () => void;
  /** Raise a maintenance fault against the open device — opens the Cockpit's
   *  Messages with "Open a ticket" pointed at this device.
   *
   *  The point is the moment of noticing. Someone walking the villa taps the
   *  badge of a lamp that will not come on; before this, acting on that meant
   *  closing the panel, opening Facility, finding Faults, and searching for
   *  the device they had just been looking at — four steps and a name they
   *  may not know. Shown with may.reportFault. */
  onReportFault: () => void;
  /** Everything BasePanel needs to render THIS device's exact map badge in its
   *  header (same glyph + colour as the 3D view) and make it a colour editor.
   *  Provided by Dashboard, which knows the live entity + config. */
  badge?: {
    category: Category;
    iconKey: string;
    /** Current per-entity override (#rrggbb), or undefined for category default. */
    color?: string;
    /** Representative category colour, for the picker's "default" chip. */
    categoryColor: string;
    /** Drives the header icon's FILL and GLYPH exactly like its map badge
     *  (config/EntityCategories.categorySurface + babylon/badgeIcons.ts bake
     *  the same image both places use): what this device DOES
     *  (deviceActivity.badgeFace), never a problem colour. */
    state: DeviceSurfaceState;
    /** Its corner mark — what is wrong (deviceActivity.badgeMarkOf). */
    mark: BadgeMark | null;
    /** Its bottom-right pill — its linked entity: its problem, else on or off (deviceActivity.linkPillOf). */
    linkPill: LinkPill;
    /** Its device's rule (DeviceLook.statusRule, stateColors.statusRule): every pill of this window, its notice and its
     *  rows apply it, as its badge and its 3D object do ("needs a look" and lost contact red for a critical device). */
    statusRule: StatusRule;
  };
  /** Persist a new badge colour for the open entity (null = category default). Without may.edit the badge is a
   *  plain, non-interactive icon. */
  onSetBadgeColor: (hex: string | null) => void;
  /** The rows under the window's history (windowRows, architecture review 2026-12-13: one list): its linked entity, as
   *  a band or a band with its switch, its automation's switch, a camera's motion sensor; in the order they are drawn.
   *  Toggling the linked entity's switch is what drives the badge's ring (deviceActivity.deviceLook). Undefined or
   *  empty: none. */
  rows?: WindowRow[];
  /** The open device's OTHER readings (deviceGroups.deviceReadings: its
   *  group's members and the registry siblings nobody placed — a pump plug's
   *  energy and current), listed under its controls; tapping one opens that
   *  reading's own panel (2.496.260). Empty or undefined: nothing listed. */
  readings?: ReadingRow[];
  onOpenReading?: (entityId: string) => void;
  /** Where this panel was opened FROM, when that was another window — a
   *  device's reading opened from the device, a device from a room list, the
   *  Cockpit, the VESTA Agent or Facility. Drawn as "Back" at the header's
   *  top right, and Escape / the phone's back gesture take it too; Close still
   *  closes everything (owner, 2026-10-04: "no way to come back to the main
   *  device"). Undefined: opened from the map, nothing to go back to. */
  back?: { label: string; go: () => void };
  /** This profile manages faults: the device and its linked entity (`ids`), whose Cockpit issues the window's issue line
   *  shows while Open issues lists any (DeviceIssues).
   *  Undefined: no button. */
  faults?: {
    ids: string[];
    /** Its issue card's name: the Cockpit on that very card (messagesModel.caseHome, by its key; screen "land"). */
    showCard: (key: string) => void;
    /** Its issue card's Edit Ticket and Open Ticket (DeviceIssues): the Tickets tab, that ticket's form or the form
     *  pointed at the device; closing the Cockpit gives the device back. */
    editTicket: (ticketId: string) => void; raiseTicket: (entityId: string) => void;
    /** Its ticket's card's device link (DeviceIssues): the Tickets tab, that ticket's card in view; the device back on close. */
    showTicket: (ticketId: string) => void;
    /** A late task's link line (DeviceIssues): the Cockpit's Schedule tab, where its card is; the device back on close. */
    openSchedule: () => void;
  };
}

/** No panel open, or a panel outside the provider: nothing allowed, nothing to call. */
export const NO_PANEL_ACTIONS: PanelActions = {
  may: { edit: false, reportFault: false }, onEdit: () => {}, onReportFault: () => {}, onSetBadgeColor: () => {},
};

const PanelActionsContext = createContext<PanelActions>(NO_PANEL_ACTIONS);
/**
 * A switch row's SEMANTICS (windowRows: the linked entity's, the automation's) — what it does, whether it can, and
 * what it says to assistive tech — spread onto whichever button draws it:
 * the card's toggle or the button over a video (BasePanel). They look different on purpose; they wrote these five
 * attributes out separately (round 11, 2.496.173), where one could drift
 * from the other — the "Unavailable" state reached both only because
 * 2.496.164 edited both. Its spoken state is the row's word (windowRows.rowStateWords): Unavailable only when
 * contact is lost, Unknown when the device answers without a value (architecture review P: it said Unavailable for
 * both, unlike the card window's line).
 */
export function linkedSwitchProps(row: SwitchRow) {
  const sw = row.switch;
  return {
    onClick: sw.known ? sw.toggle : undefined,
    disabled: !sw.known,
    "aria-busy": sw.pending || undefined,
    // a switch, or a lock's padlock button naming its bolt (utils/switchWords)
    ...switchA11y(row.entityId, row.label, sw.isOn, rowStateWords(sw, row.entityId)),
  };
}

export const PanelActionsProvider = PanelActionsContext.Provider;
export const usePanelActions = (): PanelActions => useContext(PanelActionsContext);

/** The open window's device's rule (badge.statusRule): what every pill of the window applies to its meaning. Every
 *  meaning as it is outside a window. */
export const useStatusRule = (): StatusRule => usePanelActions().badge?.statusRule ?? PLAIN_STATUS;


/** The open window's state (config/windowState.deviceWindowState), read with its device's rule: its switch, its pill,
 *  what it shows, its controls' fill. `position`: a cover's slider while it is dragged. */
export const useWindowState = (face: WindowFace, entity: HassEntity | undefined, mapping: EntityMapping, position?: number): WindowState =>
  deviceWindowState(face, entity, mapping, useStatusRule(), useVillaModel().devices.missing(mapping.entityId), position);
