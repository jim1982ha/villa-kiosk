// src/pages/screen.ts
// WHAT IS ON SCREEN over the map, and every move between them — one module
// (2.496.305). Pure: tests/oracles/screen.mjs drives it by value.
//
// The windows (pages/surfaces) and the open device panel with its Back steps
// (pages/panelNav) each had an owner, but the rules JOINING them lived in the
// Dashboard as callbacks and six loose states — the open room or category
// list, the Cockpit's tab, the fault to prefill, the guest's report, the
// Advanced Settings focus. A hand-over closed a window before asking whether
// the device could open (2.496.274), and nineteen tests could only check that
// layer by matching the page's source text. Every move is an action here now;
// the page sends actions and mounts what this says is open.

import type { ActivePanel } from "@/types/panel.types";
import type { Category } from "@/types/scene.types";
import type { CockpitTab } from "@/components/cockpit/CockpitModal";
import type { SettingsTab } from "@/components/settings/SettingsModal";
import type { CaseHome, MessagesFilter } from "@/messages/messagesModel";
import type { Doors } from "@/auth/doors";
import { NO_PANEL, panelNavReducer, reopenOf, type ListRef, type PanelNav } from "./panelNav";
import { NO_SURFACES, SURFACE_LABEL, mayOpen, surfacesReducer, type Surface, type Surfaces } from "./surfaces";

export interface Screen {
  /** The open device panel and where its Back goes (panelNav). */
  nav: PanelNav;
  /** The windows open over the map (surfaces). */
  windows: Surfaces;
  /** A room's or a category's device list, when one is open. */
  list: ListRef | null;
  /** The Cockpit's tab — kept while it is closed, so Back from a device it
   *  handed over returns to the tab it left. */
  cockpitTab: CockpitTab;
  /** Settings' tab: General from the profile button, Messages from the Cockpit's gear (ticket 16 of "One inbox"). */
  settingsTab: SettingsTab;
  /** Where the Cockpit was asked to land (Landing): taken once by the tab it names, then gone; null otherwise. */
  landing: Landing | null;
  /** How many landings were asked: each new one's `asked`, never going back, so a second link to the same card, with
   *  the Inbox or the Tickets tab already showing, is a new ask brought into view again. */
  landings: number;
  /** The Inbox's filter as last put (chosen by hand, or by a landing's filter), so coming back to the Inbox from
   *  another tab shows it on that filter (owner's review page, 2026-12-14: "tap Inbox → the Inbox, on the filter you
   *  last chose"); null: none yet, the Inbox's own choice, following what is unread. Forgotten when the Cockpit closes
   *  or opens anew. */
  inboxFilter: MessagesFilter | null;
  /** A guest's problem report: the device it is about, "" for none (the
   *  Messages' "Report a problem"); null when no report is open. */
  guestReportFor: string | null;
  /** The device whose own settings open in Advanced Settings' place (a device window's Edit); null for Advanced
   *  Settings itself. */
  editorFocus: string | null;
  /** The device panel a window was opened FROM (its wrench: Advanced Settings, the Cockpit's fault form, the guest's
   *  report), with its own Back: closing that window opens it again. null when the window was opened otherwise. */
  panelReturn: { to: Surface | "guestReport"; nav: PanelNav } | null;
}

/** What a landing brings into view: the Inbox's cards (by their keys, marked), a ticket's card in the Tickets tab
 *  (marked, its page, its folded Closed opened), the Tickets tab's "Open a ticket" pointed at a device, or a record's
 *  form. */
export type LandingTarget = CaseHome["target"] | { kind: "raise"; device: string } | { kind: "edit"; record: string };

/** Where a move asks the Cockpit to land: its tab, the Inbox's filter, the card or form to bring up. */
export interface LandingAsk { tab: CockpitTab; filter?: MessagesFilter; target?: LandingTarget }

/**
 * ⚠️ A LINK TAKES YOU TO ITS CARD ONCE, THEN LETS YOU GO (review of 2026-12-14): where to land was six fields with two
 * clearing rules, three taken by their tab, three kept until the Cockpit closed. Going to another tab and back replayed
 * the kept ones: after a link to a ticket's alert every tap on the Inbox sent the owner back to Tickets, a warning's
 * card was marked again and "Alert #N is no longer open" said again at each return. One landing now: set by "land",
 * taken ONCE by the tab it names ("landed"), and gone when the Cockpit closes or opens anew, or another tab is chosen.
 * `asked` tells one landing from the next.
 */
export interface Landing extends LandingAsk { asked: number }

export const START: Screen = {
  nav: NO_PANEL, windows: NO_SURFACES, list: null,
  cockpitTab: "messages", settingsTab: "general", landing: null, landings: 0, inboxFilter: null, guestReportFor: null,
  editorFocus: null, panelReturn: null,
};

/** Where a case nobody lists for this profile lands: the Inbox on Issues. */
const INBOX: LandingAsk = { tab: "messages", filter: "issues" };

export type ScreenAction =
  /** Open a window (the Cockpit on `tab`, when given; Settings on `settingsTab`, General when not). */
  | { type: "openWindow"; window: Surface; tab?: CockpitTab; settingsTab?: SettingsTab }
  | { type: "settingsTab"; tab: SettingsTab }
  | { type: "closeWindow"; window: Surface }
  | { type: "cockpitTab"; tab: CockpitTab }
  /** A device from the map or the bottom bar: a fresh open, no Back. */
  | { type: "openDevice"; panel: ActivePanel | null }
  /** A window hands a device over: the device opens and the window closes —
   *  ONLY if there is a panel to open (the profile may not see it). */
  | { type: "handOver"; from: Surface; panel: ActivePanel | null }
  /** A reading of the open device: Back returns to the device. */
  | { type: "openReading"; panel: ActivePanel | null }
  /** A sideways move (a camera's next/previous): the same Back. */
  | { type: "switchPanel"; panel: ActivePanel | null }
  | { type: "closePanel" }
  | { type: "openList"; list: ListRef }
  | { type: "closeList" }
  /** A device from the open list: the list closes, Back reopens it — only if
   *  there is a panel to open. */
  | { type: "openFromList"; panel: ActivePanel | null }
  /** One step back: a panel, a window or a list. */
  | { type: "back" }
  /** The open device's own settings (owner, 2026-12-06: settings/DeviceSettingsWindow, through Advanced Settings'
   *  door; closing them gives the device back). */
  | { type: "editDevice" }
  /** The open device's fault: the Tickets tab's "Open a ticket" with the device
   *  filled in for a profile that manages faults, the guest's one-screen report for
   *  any other. */
  | { type: "reportFault" }
  /** ⚠️ THE ONE MOVE TO A PLACE IN THE COCKPIT: a notice's Open, a link (`?issue=`, a ticket's), a device window's
   *  warning, card buttons and links, a readiness check's word, the top bar's Cockpit button. The Cockpit on `home`'s
   *  tab, landing there once (Landing); the device open under it comes back on close. `home` is where the case lives
   *  (messagesModel.caseHome, asked before moving); null, no card of it for this profile: the Inbox on Issues. A
   *  Facility tab for a profile without Facility work, or a profile that may not open the Cockpit: nothing. */
  | { type: "land"; home: LandingAsk | null }
  /** The tab the landing names has taken it. */
  | { type: "landed" }
  /** The Inbox's filter, chosen there by hand. */
  | { type: "inboxFilter"; filter: MessagesFilter }
  /** A guest's "Report a problem" from Messages: the report, on no device. */
  | { type: "reportProblem" }
  | { type: "closeGuestReport" };

/** The screen after `a`, for a profile with these `doors`. */
export function screenReducer(s: Screen, a: ScreenAction, doors: Doors): Screen {
  const win = (windows: Surfaces, w: Surface, open: boolean) =>
    surfacesReducer(windows, open ? { type: "open", surface: w, doors } : { type: "close", surface: w });
  const panel = (act: Parameters<typeof panelNavReducer>[1]) => panelNavReducer(s.nav, act);
  // closing a window a device panel opened gives that panel back, with its own Back (Screen.panelReturn)
  const returned = (w: Surface | "guestReport"): Partial<Screen> =>
    s.panelReturn?.to === w ? { nav: s.panelReturn.nav, panelReturn: null } : {};
  // ⚠️ A DEVICE WINDOW'S ISSUE CARD HAS ITS BUTTONS (owner, 2026-12-06): its Open / Edit Ticket opens the Cockpit over
  // it, the device back on close, as its warning and its links do: every landing ("land")
  const cockpitOverPanel = (): Partial<Screen> => (s.nav.panel
    ? { nav: NO_PANEL, windows: win(s.windows, "cockpit", true), panelReturn: { to: "cockpit", nav: s.nav } } : {});
  switch (a.type) {
    case "openWindow": {
      if (!mayOpen(a.window, doors)) return s;
      return { ...s, windows: win(s.windows, a.window, true), cockpitTab: a.tab ?? s.cockpitTab,
        settingsTab: a.window === "settings" ? a.settingsTab ?? "general" : s.settingsTab,
        landing: a.window === "cockpit" ? null : s.landing,
        inboxFilter: a.window === "cockpit" ? null : s.inboxFilter,
        editorFocus: a.window === "configEditor" ? null : s.editorFocus };
    }
    case "closeWindow":
      return { ...s, windows: win(s.windows, a.window, false), ...returned(a.window),
        landing: a.window === "cockpit" ? null : s.landing,
        inboxFilter: a.window === "cockpit" ? null : s.inboxFilter,
        editorFocus: a.window === "configEditor" ? null : s.editorFocus };
    // another tab chosen: what was asked is left behind
    case "cockpitTab": return { ...s, cockpitTab: a.tab, landing: null };
    case "settingsTab": return { ...s, settingsTab: a.tab };
    case "openDevice": return { ...s, nav: panel({ type: "open", panel: a.panel }), panelReturn: a.panel ? null : s.panelReturn };
    case "handOver":
      // ⚠️ THE ORDER IS THE RULE: nothing changes unless a panel opens.
      if (!a.panel) return s;
      return { ...s, windows: win(s.windows, a.from, false), panelReturn: null,
        nav: panel({ type: "openFrom", panel: a.panel, from: { kind: "surface", surface: a.from } }) };
    case "openReading": return { ...s, nav: panel({ type: "drill", panel: a.panel }) };
    case "switchPanel": return { ...s, nav: panel({ type: "switch", panel: a.panel }) };
    case "closePanel": {
      // ⚠️ CLOSE RETURNS TO WHERE THE DEVICE CAME FROM (owner, 2026-10-20: a device opened from the Cockpit closed the
      // Cockpit with it): its first step — a window or a list — opens again, every panel since closes
      const origin = s.nav.back[0];
      const next = { ...s, nav: panel({ type: "close" }), panelReturn: null };
      if (origin?.kind === "surface") return { ...next, windows: win(next.windows, origin.surface, true) };
      if (origin?.kind === "list") return { ...next, list: origin.list };
      return next;
    }
    case "openList": return { ...s, list: a.list };
    case "closeList": return s.list ? { ...s, list: null } : s;
    case "openFromList":
      if (!a.panel || !s.list) return s;
      return { ...s, list: null, nav: panel({ type: "openFrom", panel: a.panel, from: { kind: "list", list: s.list } }) };
    case "back": {
      const step = reopenOf(s.nav);
      const next = { ...s, nav: panel({ type: "back" }) };
      if (step?.kind === "surface") return { ...next, windows: win(next.windows, step.surface, true) };
      if (step?.kind === "list") return { ...next, list: step.list };
      return next;
    }
    case "editDevice": {
      const id = s.nav.panel?.entityId;
      if (!id || !mayOpen("configEditor", doors)) return s;
      return { ...s, nav: NO_PANEL, editorFocus: id, windows: win(s.windows, "configEditor", true),
        panelReturn: { to: "configEditor", nav: s.nav } };
    }
    case "reportFault": {
      const id = s.nav.panel?.entityId;
      if (!id) return s;
      // ⚠️ OPENING A TICKET IS THE TICKETS TAB'S (owner, 2026-11-02; beside the open issues from 2026-10-14): its form opens
      // there, pointed at the device
      if (doors.facility) return screenReducer(s, { type: "land", home: { tab: "tickets", target: { kind: "raise", device: id } } }, doors);
      return { ...s, nav: NO_PANEL, guestReportFor: id, panelReturn: { to: "guestReport", nav: s.nav } };
    }
    case "land": {
      const home = a.home ?? INBOX;
      if (!mayOpen("cockpit", doors) || (home.tab !== "messages" && !doors.facility)) return s;
      // nothing to take (a tab alone: a late task's Schedule): no landing left waiting
      const landings = s.landings + 1;
      const landing = home.filter || home.target ? { ...home, asked: landings } : null;
      // a landing's filter is the Inbox's from now on, as one chosen by hand; a Cockpit opened by it starts with none other
      const inboxFilter = home.tab === "messages" && home.filter ? home.filter : s.windows.cockpit ? s.inboxFilter : null;
      return { ...s, landing, landings, inboxFilter, cockpitTab: home.tab, windows: win(s.windows, "cockpit", true), ...cockpitOverPanel() };
    }
    case "landed": return s.landing === null ? s : { ...s, landing: null };
    case "inboxFilter": return s.inboxFilter === a.filter ? s : { ...s, inboxFilter: a.filter };
    case "reportProblem": return { ...s, guestReportFor: "" };
    case "closeGuestReport": return s.guestReportFor === null ? s : { ...s, guestReportFor: null, ...returned("guestReport") };
  }
}

/** What the open panel's Back button says — the window, list or device it
 *  returns to — or null when there is no step back (Close is offered). */
export function backLabel(
  s: Screen, deviceLabel: (entityId: string) => string, categoryLabel: (c: Category) => string,
): string | null {
  const step = s.nav.back[s.nav.back.length - 1];
  if (!step) return null;
  if (step.kind === "surface") return SURFACE_LABEL[step.surface];
  if (step.kind === "panel") return deviceLabel(step.panel.entityId);
  return step.list.kind === "room" ? step.list.room : categoryLabel(step.list.category);
}
