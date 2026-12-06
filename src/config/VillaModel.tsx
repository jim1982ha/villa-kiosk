// src/config/VillaModel.tsx
// THE villa's live device model, computed once for everything the Dashboard
// shows: which entities the model and its links put on the map, the villa's
// own devices (config/deviceGroups.villaDevices) over every entity and over
// the ones a profile can see, and what needs attention.
//
// ⚠️ IT WAS REBUILT WHEREVER IT WAS READ (round 10, 2.496.161). The same
// seven-argument villaDevices call, with its seven-entry dependency
// list, sat in useVillaAttention, FacilityModal and SummaryBar;
// useVillaAttention itself ran twice (the HUD's alert badge and the Cockpit
// the HUD opens); and `mappedEntityIds` was threaded by hand Dashboard → HUD →
// Cockpit / SummaryBar / Facility → SummaryGroupPanel. One provider now; each
// reader asks it (useVillaModel).

import { createContext, useContext, useMemo, useRef, type ReactNode } from "react";
import { useHA } from "@/ha/HAStateStore";
import { pushedChange } from "@/ha/entityStore";
import { batteryTracker } from "./batteryIds";
import { useStateSince } from "@/hooks/useStateSince";
import { useConfig } from "./ConfigContext";
import { useFmData } from "@/fm/FmDataContext";
import { useCriticalDevices } from "@/ha/criticalDevices";
import { villaDevices, deviceFolding, deviceOf, devicePartsOf, deviceReadings, lookFacts, recordDeviceOf, type VillaDevices } from "./deviceGroups";
import { roomLabel } from "./devicePlace";
import { marksOf, type DeviceMarks } from "@/utils/deviceActivity";
import { effectiveMapped, visibleEntitiesOf } from "./villaVisibility";
import { deviceAccess, type DeviceAccess } from "@/auth/deviceAccess";
import type { Role } from "@/auth/roles";
import type { HassEntity } from "@/types/ha.types";
import { useAgent } from "@/agent/AgentContext";
import { attentionOf, deviceIssues, recordRoom, faultsFor, groupAttention, sinceEntities, type DeviceIssues, type VillaProblems } from "./attention";
import { deviceRows, type DeviceRow } from "./deviceRecord";
import { dismissedEntitySet, inventoryGaps } from "./dismissedEntities";
import { beginSpan } from "@/utils/perfSpans";

/** The villa's problems, role-blind; a profile's view (grouped, with its
 *  health line) is attention.attentionFor — see useVillaAttention. */
export type { VillaProblems };

/** The sets the villa model is built on — from useVillaSets, which the villa
 *  page (pages/Dashboard) calls before the view it provides the model to. */
interface VillaSets {
  /** Entities the 3D model carries, plus every mapping's linked and motion
   *  entity — dismissed ones excluded (villaVisibility.effectiveMapped). */
  mappedEntityIds: Set<string>;
  /** Entities the owner removed and HA no longer knows (dismissedEntitySet). */
  dismissedIds: Set<string>;
  /** The entities the loaded model's 3D objects resolve to, as they are —
   *  dismissed ones INCLUDED (Advanced Settings offers to re-point an object
   *  whose entity Home Assistant no longer has). */
  sceneEntityIds: Set<string>;
  /** Every entity a profile can see at all (hidden and diagnostic ones out). */
  visibleEntities: Record<string, HassEntity>;
}

export function useVillaSets(sceneEntityIds: Set<string>): VillaSets {
  const { entities, suppressedEntityIds } = useHA();
  const { config } = useConfig();
  const dismissedIds = useMemo(
    () => dismissedEntitySet(config.dismissedEntityIds, entities, sceneEntityIds),
    [config.dismissedEntityIds, entities, sceneEntityIds]);
  const mappedEntityIds = useMemo(
    () => effectiveMapped(sceneEntityIds, config.entityMap, dismissedIds), [sceneEntityIds, config.entityMap, dismissedIds]);
  const visibleEntities = useMemo(
    () => visibleEntitiesOf(entities, suppressedEntityIds), [entities, suppressedEntityIds]);
  return useMemo(() => ({ mappedEntityIds, dismissedIds, visibleEntities, sceneEntityIds }),
    [mappedEntityIds, dismissedIds, visibleEntities, sceneEntityIds]);
}

export interface VillaModel extends VillaSets {
  /** The villa's own devices, over every entity HA reports. */
  devices: VillaDevices;
  /** The same, over the entities a profile can SEE (hidden and diagnostic
   *  ones left out) — what the bottom bar counts. */
  visibleDevices: VillaDevices;
  /** What needs attention, role-blind: unavailable devices, open faults,
   *  overdue schedules, active alarms. Shown only through a profile's view
   *  (useVillaAttention → attention.attentionFor), never counted directly. */
  attention: VillaProblems;
  /** What this profile may do with each device (auth/deviceAccess): see it (listed, counted: `has`), see it on the map
   *  now, switch it, watch it, open it. THE one answer every tile, list, badge, tap, Search and camera list asks.
   *  ⚠️ It replaced `visibleTo`, one of seven answers (architecture review round 3, 2026-12-06). */
  accessFor: (role: Role | null) => DeviceAccess;
  /** Advanced Settings' devices: one row per stored device, and what is missing (dismissedEntities.inventoryGaps). */
  settings: { rows: DeviceRow[]; stale: string[]; orphans: string[] };
  /** What is wrong with each device, from the Overview's own cards (attention.deviceIssues): the ONE answer the map's
   *  badges, the room chips, the open window and the lists read (review L, owner 2026-10-25). */
  issues: DeviceIssues;
  /** Each device's marks, critical, hidden and an amber Cockpit issue (a fault or late maintenance, issues.amber): THE
   *  value every drawing of a device is handed (the map, the room lists, the open window, the room chooser). */
  marks: DeviceMarks;
  /** The marks as one profile sees the villa: its amber issues are the cards ITS Cockpit lists (attentionFor), the
   *  same cards as a device window's issue line (DeviceIssues). Every window takes these — a device's own window,
   *  a device list, the room chooser — so a guest's badge never shows a problem its window, and its Cockpit, do not
   *  (architecture review N, card 5). The map is drawn the same for everyone (`marks`). */
  marksFor: (role: Role | null) => DeviceMarks;
}

const Ctx = createContext<VillaModel | null>(null);

/** The villa model, built ONCE by the villa page (pages/Dashboard, useVillaModelValue) and handed to every reader below
 *  it, the villa view that opens panels and feeds the map included (review L: it folded the faults a second time, from
 *  the records, while the lists read the cards). ⚠️ Set up BEFORE the view, never in the view's own return
 *  (architecture review round 2, 2026-12-06: 2.496.963 read it above the provider and crashed on opening). */
export function VillaModelProvider({ value, children }: { value: VillaModel; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useVillaModelValue(sets: VillaSets): VillaModel {
  const { mappedEntityIds, visibleEntities, sceneEntityIds, dismissedIds } = sets;
  const { entities, entityDeviceIds, deviceUnits, connected, hiddenInHaEntityIds: hidden, suppressedEntityIds: suppressed } = useHA();
  const { config, resolvedRooms } = useConfig();
  const { data: fmData } = useFmData();
  const critical = useCriticalDevices();
  const cadence = useAgent().status?.cadence ?? null;
  const { entityMap, deviceGroups } = config;

  // Which entity stands for which device — a function of CONFIG and the
  // registry, so it is computed when those change, not on every state push.
  const { folding, batteries } = useDeviceIdentity();
  // the derivations below, timed as one (utils/perfSpans): they run in the render, so a freeze they cause is a render's
  const endSpan = beginSpan("villaModel");
  // the villa's look facts (critical, hidden), built ONCE: the devices below answer from them and the map's marks hold
  // them (deviceGroups.lookFacts). They change only with the registry, the critical list and the config, never per
  // state push (the map repaints on them)
  const facts = useMemo(() => lookFacts({ critical, hidden, suppressed, batteries, entityDeviceIds, deviceUnits, entityMap, deviceGroups }, folding),
    [critical, hidden, suppressed, batteries, entityDeviceIds, deviceUnits, entityMap, deviceGroups, folding]);
  const devices = useMemo(
    () => villaDevices({ entityMap, deviceGroups, dismissed: dismissedIds, hidden, suppressed, batteries, mappedEntityIds, entities,
      entityDeviceIds, folding, critical, deviceUnits, facts }),
    [entityMap, deviceGroups, dismissedIds, hidden, suppressed, batteries, mappedEntityIds, entities, entityDeviceIds, folding, critical, deviceUnits, facts],
  );
  const visibleDevices = useMemo(
    () => villaDevices({ entityMap, deviceGroups, dismissed: dismissedIds, hidden, suppressed, batteries, mappedEntityIds, entities: visibleEntities,
      entityDeviceIds, folding, critical, deviceUnits, facts }),
    [entityMap, deviceGroups, dismissedIds, hidden, suppressed, batteries, mappedEntityIds, visibleEntities, entityDeviceIds, folding, critical, deviceUnits, facts],
  );
  // since when a device on a card reads as it does: its history, never its last_changed (useStateSince)
  const sinceIds = useMemo(() => sinceEntities({ fmData, devices, entities, entityMap }), [fmData, devices, entities, entityMap]);
  const sinceOf = useStateSince(sinceIds);
  const attention = useMemo((): VillaProblems => {
    // NOT grouped here: grouping is per profile (attentionFor), and a
    // role-blind grouping had no reader (until 2.496.268 it ran anyway).
    return { devices, ...attentionOf({ devices, entities, entityMap, resolvedRooms, fmData, sinceOf, cadence }) };
  }, [devices, entities, entityMap, resolvedRooms, fmData, sinceOf, cadence]);

  // what is wrong with each device, from the cards themselves (role-blind: the map's badges; a profile's window reads its
  // own cards, DeviceIssues)
  const issues = useMemo(() => deviceIssues(groupAttention(attention.attentionItems)), [attention]);

  // Advanced Settings' device list and what it must say is missing — the same dismissal as every set above.
  const settings = useMemo(() => {
    const rows = deviceRows(entityMap, dismissedIds);
    const gaps = inventoryGaps({
      rowIds: rows.map((r) => r.id), sceneEntityIds, inHa: (id) => !!entities[id], meshBindings: config.meshBindings,
      haReady: connected && Object.keys(entities).length > 0,
    });
    return { rows, ...gaps };
  }, [entityMap, config.meshBindings, dismissedIds, sceneEntityIds, entities, connected]);

  const filter = config.hiddenCategories;
  const model = useMemo((): VillaModel => {
    // one answer per profile, built once per model (deviceAccess indexes the links)
    const access = new Map<Role | null, DeviceAccess>();
    const accessFor = (role: Role | null) => {
      let a = access.get(role);
      if (!a) access.set(role, a = deviceAccess({ role, entityMap, entities, mapped: mappedEntityIds, filter, isHidden: devices.isHidden }));
      return a;
    };
    return {
      ...sets, devices, visibleDevices, attention, settings, issues, accessFor,
      marks: marksOf(facts, issues.amber),
      marksFor: (role) => {
        const sees = accessFor(role);
        return marksOf(facts, faultsFor(attention, (id) => sees.has(id)));
      },
    };
  }, [sets, mappedEntityIds, devices, visibleDevices, attention, settings, entityMap, entities, issues, facts, filter]);
  endSpan();
  return model;
}

/**
 * "Which device is this entity, and what else does it read?" — for every
 * opener (the map, Cockpit, the Agent, Facility, the lists) and for Settings
 * (2.496.260). The fold is a function of config and the registry only, so it
 * is rebuilt when those change, never on a state push. ⚠️ It was a hook rather
 * than a field of the villa model because the Dashboard, which opens panels,
 * provided that model; the villa page now provides it before the view
 * (architecture review round 2, 2026-12-06), so it could become a field.
 */
export function useDeviceIdentity() {
  const { entities, entityDeviceIds, deviceUnits, suppressedEntityIds, hiddenInHaEntityIds } = useHA();
  const { config } = useConfig();
  const { entityMap, deviceGroups } = config;
  const folding = useMemo(() => deviceFolding(entityMap, deviceGroups, entityDeviceIds, deviceUnits),
    [entityMap, deviceGroups, entityDeviceIds, deviceUnits]);
  const batteries = useBatteryIds(entities);
  // each device's parts: the ones its health asks (lookFacts builds the same, from the same inputs)
  const partsOf = useMemo(() => devicePartsOf({ hidden: hiddenInHaEntityIds, suppressed: suppressedEntityIds, batteries,
    entityDeviceIds, entityMap, deviceGroups }, folding),
  [hiddenInHaEntityIds, suppressedEntityIds, batteries, entityDeviceIds, entityMap, deviceGroups, folding]);
  return useMemo(() => ({
    folding,
    batteries,
    /** What a tap on anything of `id`'s device opens. */
    deviceOf: (id: string) => deviceOf(folding, id),
    /** The device a fault's or ticket's entity field names — the card it sits on in every screen. */
    deviceOfRecord: recordDeviceOf(folding, (id: string) => id in entities),
    /** What else is on the open entity's device, listed under its panel: its parts (devicePartsOf) that are readings. */
    readingsOf: (id: string) => deviceReadings(id, folding, partsOf, entities),
  }), [folding, batteries, entities, partsOf]);
}

/** The entities that are batteries (device_class "battery"), as one set that changes only when that list does — never
 *  per state push, so the parts built on it (devicePartsOf) and the map's marks stay the same objects. Only the entities
 *  that changed are looked at again (batteryIds.ts). */
function useBatteryIds(entities: Record<string, HassEntity>): ReadonlySet<string> {
  const tracker = useRef<ReturnType<typeof batteryTracker> | null>(null);
  tracker.current ??= batteryTracker();
  return tracker.current(entities, pushedChange(entities));
}


/** The room a stored record shows now (attention.recordRoom). Every screen storing a ticket's room asks this. */
export function useRecordRoom(): (r: { entityId?: string; room?: string }) => string {
  const { entities } = useHA();
  const { resolvedRooms } = useConfig();
  const { deviceOfRecord } = useDeviceIdentity();
  return useMemo(() => (r: { entityId?: string; room?: string }) => recordRoom(r, { entities, resolvedRooms, deviceOf: deviceOfRecord }),
    [entities, resolvedRooms, deviceOfRecord]);
}

/** A card's room pill: useRecordRoom, "Other" with none, so every card has its room line (owner, 2026-10-15). */
export function useCardRoom(): (r: { entityId?: string; room?: string }) => string {
  const roomOf = useRecordRoom();
  return useMemo(() => (r: { entityId?: string; room?: string }) => roomLabel(roomOf(r)), [roomOf]);
}

/** The villa model, or null outside its provider (a window drawn on its own: a check). */
export function useVillaModelOrNull(): VillaModel | null {
  return useContext(Ctx);
}

export function useVillaModel(): VillaModel {
  const m = useContext(Ctx);
  if (!m) throw new Error("useVillaModel must be used within a VillaModelProvider (the villa page, pages/Dashboard)");
  return m;
}
