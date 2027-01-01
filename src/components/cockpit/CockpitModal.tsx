// src/components/cockpit/CockpitModal.tsx
// The villa's whole-house status report — a graceful, non-technical "how is
// everything" glance, reachable from the same alert icon that used to open a
// bare Unavailable-devices list directly (see HUD.tsx/FacilityModal.tsx —
// repointed, not a new button). That list isn't gone: Needs Attention below
// already lists every unavailable device individually (nothing is capped),
// so there is no separate drill-down any more — one that only ever showed
// the exact same rows already on screen was pure ceremony.
//
// Every section here is read-only reporting on its own face; a device opens its own window (onOpenEntity).

import type { Landing, LandingAsk } from "@/pages/screen";
import type { MessagesFilter } from "@/messages/messagesModel";
import Window, { useWindowLeave, WindowHeader } from "@/components/common/Window";
import { useEffect, useMemo, type ReactNode } from "react";
import { Inbox, RefreshCw } from "lucide-react";
import { useHA } from "@/ha/HAStateStore";
import { useConfig } from "@/config/ConfigContext";
import type { Doors } from "@/auth/doors";
import { updatesWaiting } from "@/config/updatesWaiting";
import { formatCountBadge } from "@/utils/countBadge";
import ModalFooter from "@/components/common/ModalFooter";
import ModalTabs, { tabPanel, type ModalTab } from "@/components/common/ModalTabs";
import FacilitySections, { FACILITY_TABS, type FacilityTab } from "@/components/fm/FacilitySections";
import { useFacilityLiveView, useFmData } from "@/fm/FmDataContext";
import { fmRecordLine, heldLine } from "@/fm/fmSave";
import { useVillaModel } from "@/config/VillaModel";
import MessagesTab from "./MessagesTab";
import { useAnnouncements } from "@/messages/AnnouncementsContext";
import InfoTip from "@/components/common/InfoTip";
import InterfaceTheme from "@/components/common/InterfaceTheme";
import { countOf } from "@/utils/countOf";

interface CockpitModalProps {
  onClose: () => void;
  onOpenEntity: (entityId: string) => void;
  /** What this profile may see and do (auth/doors): the updates count only with `doors.updates`. */
  doors: Doors;
  /** The open tab: the Cockpit's own view, or one of the Facility tabs (with
   *  `doors.facility`). Held by the caller, so "Edit ticket" lands on
   *  Tickets and Back from a device returns to the tab it left. */
  tab: CockpitTab;
  onTab: (tab: CockpitTab) => void;
  /** Where the Cockpit was asked to land (screen.landing: a link's card, a ticket, the form pointed at a device), taken
   *  once by the tab it names (`onLanded`). */
  landing: Landing | null;
  onLanded: () => void;
  /** A move to another place of the Cockpit (screen "land"): an Inbox card's Open Ticket or Edit Ticket, a link to a
   *  ticket, a readiness check's "faults". */
  onLand: (home: LandingAsk | null) => void;
  /** The Inbox's filter as last put while the Cockpit is open (screen.inboxFilter), and a new one chosen there. */
  inboxFilter: MessagesFilter | null;
  onInboxFilter: (filter: MessagesFilter) => void;
  /** A guest's "Report a problem" (Messages). */
  onReportProblem: () => void;
}

/** Messages, then the Facility tabs (2.496.273: the Facility window merged in — one top-bar button, one window, the
 *  same workflows). Messages replaced the Overview (ticket 17 of "One inbox", owner 2026-10-28): its open issues are
 *  Messages › Open issues. */
export type CockpitTab = "messages" | FacilityTab;
// ⚠️ "INBOX" (owner, 2026-10-29: "rename the Messages tab to something more consistent"): one word beside Tickets,
// Schedule, Readiness, Spend — its issues, notifications and reports, VESTA's conversation having its own window
const MESSAGES_TAB: ModalTab<CockpitTab> = { id: "messages", label: "Inbox", icon: Inbox };

export default function CockpitModal({
  onClose, onOpenEntity, doors, tab, onTab, landing, onLanded, onLand, inboxFilter, onInboxFilter, onReportProblem,
}: CockpitModalProps) {
  // A profile without the Facility door sees the Cockpit's view alone, no strip.
  const tabs: ModalTab<CockpitTab>[] = doors.facility ? [MESSAGES_TAB, ...FACILITY_TABS] : [MESSAGES_TAB];
  const shownTab: CockpitTab = doors.facility ? tab : "messages";
  // The maintenance record is watched live WHILE THIS WINDOW IS OPEN, whichever tab shows (useFacilityLiveView: every
  // STORE_ACTIVE_MS instead of the heartbeat). ⚠️ ONE REGISTRATION, THE WINDOW'S (architecture review, 2026-10-19):
  // it was the Facility tabs' alone, so the Overview's "Open issues" — the list the (i) promised was "read again every
  // 15 seconds while it is open" — was read every three minutes until someone opened Tickets.
  useFacilityLiveView();
  // ⚠️ OPENING THE COCKPIT CLEARS THE UNREAD MARK (owner, 2026-10-31), whichever tab it opens on: everything kept now is
  // read on this tablet (messagesModel.readAtOpening). Once, at the opening: what comes while it is open lights the mark
  // again. Inbox picked its filter from what was unread in its first draw, before this runs (effects run after it).
  const { opened, homeOf, issues } = useAnnouncements();
  useEffect(() => opened(), []);
  // ⚠️ THE RECORD'S STATE IS SAID OVER EVERY TAB, THE OVERVIEW'S TOO (architecture review H, 2026-10-23): unread, its
  // faults are missing from "Open issues" as much as from Tickets. A save's problem ("This fault was just changed on
  // another device") is said where every save that did not happen is (hud/ProblemNotices), over this window.
  const { ready, unreachable, heldFor } = useFmData();
  const { deviceOf } = useVillaModel().devices;
  const held = heldLine(heldFor);
  const recordLine = fmRecordLine({ ready, unreachable });
  // the landing is the shown tab's alone (a Facility tab's for a profile with them)
  const landed = landing?.tab === shownTab ? landing : null;
  // the moves a card or a link makes inside the Cockpit, each where its case lives (messagesModel.caseHome)
  const raiseTicket = (device: string) => onLand({ tab: "tickets", target: { kind: "raise", device } });
  const editTicket = (record: string) => onLand({ tab: "tickets", target: { kind: "edit", record } });
  const openFaults = (devices: string[]) => onLand(homeOf({ devices, deviceOf }));

  return (
    <Window kind="content" label="Cockpit" onClose={onClose} className="settings-modal cockpit-modal">
      <WindowHeader title="Cockpit">
        {/* Updates Home Assistant has waiting (firmware, add-ons — this one included): in the header, a window's
            header button (common/Button, as a device window's), for the profiles holding `doors.updates` (owner,
            2026-10-14). It only SAYS so: a press opens the list of them, the (i)'s card (common/InfoTip); it used to
            be a line at the bottom of the Overview, then a hover text a finger never read. */}
        {/* the updates waiting, at the right as Advanced Settings' header buttons are (the gear to Settings › Messages
            was removed: owner, 2026-10-29) */}
        {/* the interface's theme, as in Settings' header (owner, 2026-12-05), applied at once; not on a phone, where the
            first card starts higher without it (owner, 2026-12-28): Settings has it there (05-layout.css) */}
        <span className="cockpit-theme"><InterfaceTheme /></span>
        <UpdatesWaiting doors={doors} />
      </WindowHeader>
      {tabs.length > 1 && <ModalTabs tabs={tabs} active={shownTab} onSelect={onTab} label="Cockpit sections" panelId="cockpit-panel"
        counts={{ tickets: issues.inProgress }} />}

      <div className="modal-body" {...(tabs.length > 1 ? tabPanel("cockpit-panel", tabs.find((t) => t.id === shownTab)?.label) : {})}>
        {recordLine && <p className="muted body-text">{recordLine}</p>}
        {held && <p className="muted body-text">{held}</p>}
        {shownTab !== "messages" ? (
          <AskFirst>{(leave) => (
            <FacilitySections tab={shownTab} onOpenEntity={(id) => leave(() => onOpenEntity(id))()} landing={landed} onLanded={onLanded}
              onTab={(t) => leave(() => onTab(t))()} onOpenFaults={(devices) => leave(() => openFaults(devices))()} />
          )}</AskFirst>
        ) : (
          // its other ways to a tab ask by themselves (a card's stage form: WorkButtons)
          <AskFirst>{(leave) => (
            <MessagesTab onOpenEntity={(id) => leave(() => onOpenEntity(id))()} doors={doors} onRaiseTicket={raiseTicket}
              onEditTicket={editTicket} onReportProblem={onReportProblem} onOpenTab={onTab}
              landing={landed} onLanded={onLanded} lastFilter={inboxFilter} onFilter={onInboxFilter} />
          )}</AskFirst>
        )}
      </div>

      <ModalFooter onClose={onClose} />
    </Window>
  );
}

/** What takes a tab away from inside it (a device's name, a figure of Schedule's first line) asks first while something
 *  is typed in the tab, as the tab strip does (owner, 2027-01-01). Inside the window, whose question it is. */
function AskFirst({ children }: { children: (leave: (act: () => void) => () => void) => ReactNode }) {
  return children(useWindowLeave());
}

/** The updates the villa's system has waiting (firmware, add-ons, this one included): its header button, nothing when
 *  none or for a profile without `doors.updates`. ⚠️ ITS OWN COMPONENT: it reads every entity (useHA), so each push
 *  from the villa's system re-draws this button alone, never the whole Cockpit. */
function UpdatesWaiting({ doors }: { doors: Doors }) {
  // Home Assistant's own `update` domain counts them, per device and per add-on...
  const { entities, hiddenInHaEntityIds } = useHA();
  const { config } = useConfig();
  // ...and WHICH (owner, 2026-10-20), in the card a tap or a mouse opens (config/updatesWaiting).
  const updates = useMemo(() => (doors.updates ? updatesWaiting(entities, hiddenInHaEntityIds, config.entityMap) : []),
    [entities, hiddenInHaEntityIds, config.entityMap, doors.updates]);
  if (updates.length === 0) return null;
  return (
    <InfoTip label={`${countOf(updates.length, "update")} available`} trigger={<RefreshCw size={18} />}
      asButton={{ count: formatCountBadge(updates.length) }}>
      <strong className="info-pop-title">Updates available for</strong>
      {updates.map((n) => <div key={n}>{n}</div>)}
    </InfoTip>
  );
}
