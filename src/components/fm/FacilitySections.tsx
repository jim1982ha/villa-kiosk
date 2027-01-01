// src/components/fm/FacilitySections.tsx
// The Facility Manager workspace — six tabs inside the Cockpit, after its own
// view, for any profile holding the `manageFacility` capability (facility
// manager and owner; see auth/permissions.ts for why both). It was a window
// of its own behind a top-bar button until 2.496.273.
//
// Tab order is the operator's own order of business, not a feature list:
//   Today      what needs doing right now (the maintenance board + open faults)
//   Readiness  is the villa fit for the next guest
//   Faults     the work queue
//   Spend      this month against the owner's monthly cap
//   Schedule   what the Today board measures against — configured, then acted on
//   (the month's operations recap is the Spend tab's Monthly recap)
//
// Fixed height (every .settings-modal, 04-modals.css) on desktop/tablet: this modal switches
// between views with wildly different content — Spend can be two rows,
// Faults a dozen — and letting the dialog resize around every tab switch was
// jarring. See that class's own comment in styles.css.

import { useVillaAttention } from "@/components/cockpit/useVillaAttention";
import { useEffect, useMemo, useState } from "react";
import type { ModalTab } from "@/components/common/ModalTabs";
import {
  Wrench, Wallet, FileText, CalendarCog,
} from "lucide-react";
import { useHA } from "@/ha/HAStateStore";
import { useConfig } from "@/config/ConfigContext";
import { useProfile } from "@/auth/ProfileContext";
import { roleCan } from "@/auth/permissions";
import { useFmData } from "@/fm/FmDataContext";
import { buildReadiness, type CheckLink, type CheckTarget } from "@/fm/readiness";
import { fetchRecordSizes, type RecordSize } from "@/fm/recordSizes";
import type { Landing } from "@/pages/screen";
import type { DocumentInputs } from "@/fm/monthlyDocument";
import { useFmTerms } from "@/fm/useFmTerms";
import { resolveSiteTitle } from "@/config/AppConfig";
import SummaryGroupPanel from "@/components/panels/SummaryGroupPanel";
import { buildDeviceOptions } from "./DeviceSearchPicker";
import TodayTab from "./TodayTab";
import ReadinessTab from "./ReadinessTab";
import TicketsTab from "./TicketsTab";
import SpendTab from "./SpendTab";
import { useVillaModel } from "@/config/VillaModel";

export type FacilityTab = "tickets" | "schedule" | "readiness" | "spend";

/** The Facility tabs, shown in the Cockpit after its own view (2.496.273). Owner, 2026-10-14: Tickets right after
 *  the Overview; "Today" and "Schedule" are one tab (today's board, then the schedule it measures against). Readiness
 *  is the live readiness check (⚠️ "READINESS", NOT "RECAP": owner, 2026-12-06, option D2, the tab named for what it
 *  holds; the Spend tab's Monthly recap is the recap); the month's recap is the Spend tab's (owner, 2026-11-05: the recap and the spend
 *  statement, one document). */
export const FACILITY_TABS: ModalTab<FacilityTab>[] = [
  { id: "tickets", label: "Tickets", icon: Wrench },
  { id: "schedule", label: "Schedule", icon: CalendarCog },
  { id: "readiness", label: "Readiness", icon: FileText },
  { id: "spend", label: "Spend", icon: Wallet },
];

/**
 * One Facility tab's content, inside the Cockpit (2.496.273: the Facility
 * window was merged into the Cockpit — owner, 2026-10-04: "remove 1 menu from
 * the top bar … show the same information in a single one"). Mounted only
 * while a Facility tab is open; the maintenance record is watched live by the
 * Cockpit window itself, whichever tab shows (useFacilityLiveView, registered by the window).
 */
export default function FacilitySections({
  tab, onOpenEntity, landing, onLanded, onTab, onOpenFaults,
}: {
  tab: FacilityTab;
  /** Another Cockpit tab (a readiness check's "tickets"). */
  onTab: (tab: "tickets" | "messages" | "spend") => void;
  /** Inbox › Open issues on these devices' faults (a readiness check's "faults"). */
  onOpenFaults: (ids: string[]) => void;
  /** Jump to a device's panel — a failing check or a fault opens the actual
   *  device instead of leaving the operator to hunt for it. */
  onOpenEntity: (entityId: string) => void;
  /** Where this tab was asked to land (screen.landing: a ticket's card, a record's form, "Open a ticket" pointed at a
   *  device), taken once (`onLanded`), so coming back to the tab later does not spring it again. */
  landing: Landing | null;
  onLanded: () => void;
}) {
  const { entities, haConfig } = useHA();
  const { config, resolvedRooms } = useConfig();
  const { role } = useProfile();
  const { data, ready, retention } = useFmData();
  // the villa's devices, role-blind — the pickers offer every device to the people who record work
  const { devices } = useVillaModel();

  // The list a readiness check opens — its own devices (readiness.CheckTarget).
  const [checkList, setCheckList] = useState<CheckTarget | null>(null);
  // ONE profile view (useVillaAttention): the devices this profile is shown and its problems, Open issues' — so the
  // Readiness counts what Open issues lists for the same person, and readiness and the top bar agree
  const view = useVillaAttention();
  // how full each of VESTA's records is, read again each time the Readiness opens (null: not read, no check)
  const [records, setRecords] = useState<RecordSize[] | null>(null);
  useEffect(() => {
    if (tab !== "readiness") return;
    let live = true;
    void fetchRecordSizes().then((got) => { if (live) setRecords(got); });
    return () => { live = false; };
  }, [tab]);
  const readiness = useMemo(() => buildReadiness(entities, view, config.entityMap, records),
    [entities, view, config.entityMap, records]);
  // what every document is made from, once (monthlyDocument.DocumentInputs) — the tabs only draw
  const terms = useFmTerms();
  const { openWork } = view;
  const villaName = resolveSiteTitle(config, haConfig?.location_name);
  const inputs = useMemo((): DocumentInputs => ({ fm: data, terms, retention, readiness, villaName, openWork }),
    [data, terms, retention, readiness, villaName, openWork]);
  const deviceOptions = useMemo(
    () => buildDeviceOptions(devices, config.entityMap, entities, resolvedRooms),
    [devices, config.entityMap, entities, resolvedRooms],
  );
  const canControl = roleCan(role, "controlEntities");
  // a check's linked word: Open issues on its faults' devices (a whole-villa fault names none: Inbox as it opens), the
  // Tickets tab, or its devices' list (the devices not reporting)
  const go = (to: CheckLink["to"]) => (to.place === "tickets" ? onTab("tickets") : to.place === "devices" ? setCheckList(to.list)
    : to.ids.length ? onOpenFaults(to.ids) : onTab("messages"));

  return (
    <>
      {/* the record's save line and "Loading…" / "Can't reach…" are the Cockpit window's, over every tab */}
      {ready && tab === "schedule" && (
        // the board, each task's one card, and the folded "Maintenance schedule" (Add a task)
        <TodayTab onOpenTab={onTab} onOpenFaults={onOpenFaults} />
      )}
      {/* ⚠️ NO "VILLA OCCUPIED SINCE …" HERE (owner, 2026-11-05: removed from this tab) */}
      {ready && tab === "readiness" && (
        <ReadinessTab inputs={inputs} onOpenEntity={onOpenEntity} onOpenCheck={setCheckList} onGo={go} />
      )}
      {ready && tab === "tickets" && (
        <TicketsTab onOpenEntity={onOpenEntity} deviceOptions={deviceOptions}
          landing={landing} onLanded={onLanded} />
      )}
      {ready && tab === "spend" && <SpendTab onOpenEntity={onOpenEntity} deviceOptions={deviceOptions} inputs={inputs} />}

      {checkList && (
        // A health list keeps every device it names (hidden and diagnostic ones too) and offers no "turn all".
        <SummaryGroupPanel group={checkList.group} canControl={canControl}
          hideBulkToggle={checkList.health} filterSuppressed={!checkList.health}
          onClose={() => setCheckList(null)}
          onOpenEntity={(id) => { setCheckList(null); onOpenEntity(id); }} />
      )}
    </>
  );
}
