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
import { linkedStateWords } from "./panelHeader";
import { switchA11y } from "@/utils/switchWords";
import { PLAIN_STATUS, type StatusRule } from "@/utils/stateColors";
import { deviceWindowState, type WindowFace, type WindowState } from "@/config/windowState";
import type { HassEntity } from "@/types/ha.types";

/** A row of the window's shared chrome that switches an entity: the device's linked entity, or its automation. */
export interface SwitchRow {
  /** The entity it switches: its band under the window's history (LinkedSensorRow). */
  entityId: string;
  /** Resolved display name of that entity, for the switch's label. */
  label: string;
  /** Live state (optimistic): the switch's position, and for the linked entity the header ring. */
  isOn: boolean;
  /** False when HA cannot say (unavailable, a lock in motion): the switch
   *  cannot be thrown (utils/devicePower). */
  known: boolean;
  /** Where it stands with its device (deviceHealth.contactOf): the row's word
   *  is panelHeader.linkedStateWords — "Unavailable" only when LOST. */
  contact: "lost" | "no-value" | "ok";
  toggle: () => void;
  /** Its command sent, the device not yet moved (useDeviceCommand): the waiting look. */
  pending: boolean;
}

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
  /** The open device's LINKED entity (EntityMapping.linkedEntityId), when one
   *  is configured and the profile may control it. Renders as an on/off switch
   *  in the shared panel chrome, so EVERY device type gets it for free the
   *  moment that field is set — no per-panel wiring, no type checks. Toggling
   *  it is what drives the badge's ring (see deviceActivity.deviceLook),
   *  which is why the two live and die together. Undefined = no linked entity
   *  configured, or read-only profile: the switch is then not rendered. */
  linked?: SwitchRow;
  /** The open device's AUTOMATION (EntityMapping.automationId, owner 2026-12-11: a pump's schedule), when one is set
   *  and this profile may switch it (permissions.maySwitch: the owner's). The same row as `linked`, right under it,
   *  with the same switch: on = the automation is enabled. Undefined: none set, or a profile that may not. */
  automation?: SwitchRow;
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
  /** The open camera's MOTION sensor (its linked entity when that detects presence —
   *  BinarySensorClasses.cameraMotionId, panelHeader), when one
   *  is linked — a camera's only. Read-only: it
   *  reports what HA already knows (and drives the map's detection beam), not
   *  something this panel can flip, so there is no toggle — just the current
   *  reading, so a camera's own panel can finally show that a motion sensor
   *  is wired up to it at all instead of that being invisible outside
   *  Advanced Settings. Undefined = no motion sensor linked to this
   *  camera, or the open panel isn't a camera. */
  motion?: {
    entityId: string;
    /** Resolved display name of the motion sensor entity. */
    label: string;
  };
  /** The open device's linked entity when it is a SENSOR (a binary_sensor): nothing to switch, so no toggle — its
   *  band under the device's own (LinkedSensorRow, owner 2026-10-21: a lock's door sensor drawn as a switch).
   *  Read-only, so shown whatever the profile, as `motion`. `linked` is then undefined. */
  linkedSensor?: { entityId: string; label: string };
  /** This profile manages faults: the device and its linked entity (`ids`), whose Cockpit issues the window's issue line
   *  shows while Open issues lists any (DeviceIssues), and opens Messages on that issue (screen "openFaults").
   *  Undefined: no button. */
  faults?: {
    ids: string[]; open: () => void;
    /** Its issue card's Edit Ticket and Open Ticket (DeviceIssues): the Tickets tab, that ticket's form or the form
     *  pointed at the device; closing the Cockpit gives the device back. */
    editTicket: (ticketId: string) => void; raiseTicket: (entityId: string) => void;
  };
}

/** No panel open, or a panel outside the provider: nothing allowed, nothing to call. */
export const NO_PANEL_ACTIONS: PanelActions = {
  may: { edit: false, reportFault: false }, onEdit: () => {}, onReportFault: () => {}, onSetBadgeColor: () => {},
};

const PanelActionsContext = createContext<PanelActions>(NO_PANEL_ACTIONS);
/**
 * The linked entity's switch SEMANTICS — what it does, whether it can, and
 * what it says to assistive tech — spread onto whichever button draws it:
 * the panel chrome's toggle (BasePanel) or the camera's rail icon
 * (CameraPanel). They look different on purpose; they wrote these five
 * attributes out separately (round 11, 2.496.173), where one could drift
 * from the other — the "Unavailable" state reached both only because
 * 2.496.164 edited both. Its spoken state is the row's word (panelHeader.linkedStateWords): Unavailable only when
 * contact is lost, Unknown when the device answers without a value (architecture review P: it said Unavailable for
 * both, unlike the card window's line).
 */
export function linkedSwitchProps(linked: SwitchRow) {
  return {
    onClick: linked.known ? linked.toggle : undefined,
    disabled: !linked.known,
    "aria-busy": linked.pending || undefined,
    // a switch, or a lock's padlock button naming its bolt (utils/switchWords)
    ...switchA11y(linked.entityId, linked.label, linked.isOn, linkedStateWords(linked, linked.entityId)),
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
  deviceWindowState(face, entity, mapping, useStatusRule(), position);
