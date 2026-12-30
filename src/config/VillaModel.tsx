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

import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useHA } from "@/ha/HAStateStore";
import { pushedChange } from "@/ha/entityStore";
import { batteryTracker } from "./batteryIds";
import { useStateSince } from "@/hooks/useStateSince";
import { setMapped } from "@/utils/pushCounts";
import { useConfig } from "./ConfigContext";
import { useFmData } from "@/fm/FmDataContext";
import { useCriticalDevices } from "@/ha/criticalDevices";
import { villaDevices, deviceFolding, deviceOf, devicePartsOf, deviceReadings, lookFacts, recordDeviceOf, type VillaDevices } from "./deviceGroups";
import { roomLabel } from "./devicePlace";
import { marksOf, type DeviceMarks } from "@/utils/deviceActivity";
import { visibleEntitiesOf } from "./villaVisibility";
import { onTheMap, sameOnTheMap, type OnTheMap } from "./onTheMap";
import { deviceAccess, type DeviceAccess } from "@/auth/deviceAccess";
import type { Role } from "@/auth/roles";
import type { HassEntity } from "@/types/ha.types";
import { useAgent } from "@/agent/AgentContext";
import { alarmsOnce, attentionOf, deviceIssues, recordRoom, faultsFor, groupAttention, sinceEntities, type DeviceIssues, type VillaProblems } from "./attention";
import { deviceRows, type DeviceRow } from "./deviceRecord";
import { dismissedEntitySet, inventoryGaps } from "./dismissedEntities";
import { beginSpan } from "@/utils/perfSpans";

/** The villa's problems, role-blind; a profile's view (grouped, with its
 *  health line) is attention.attentionFor — see useVillaAttention. */
export type { VillaProblems };

/** The sets the villa model is built on — from useVillaSets, which the villa
 *  page (pages/Dashboard) calls before the view it provides the model to. */
interface VillaSets {
  /** Is it on the map: the one answer (config/onTheMap); its two sets below, by name. */
  onTheMap: OnTheMap;
  /** ON THE MAP (config/onTheMap, the one answer): every thing placed, and the entities they are linked to. */
  mappedEntityIds: ReadonlySet<string>;
  /** PLACED (config/onTheMap): each thing the owner put on the map, by itself — its badge, its line in its room's and
   *  its family's lists, the camera lists, a device of its own in the fold. */
  placedIds: ReadonlySet<string>;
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
  const { entities, suppressedEntityIds, hiddenInHaEntityIds } = useHA();
  const { config } = useConfig();
  const dismissedIds = useMemo(
    () => dismissedEntitySet(config.dismissedEntityIds, entities, sceneEntityIds),
    [config.dismissedEntityIds, entities, sceneEntityIds]);
  // the one answer, kept the same object while what it holds is (a state push rarely adds or removes an entity): the
  // fold and the map's marks are built on it
  const lastMap = useRef<OnTheMap | null>(null);
  const map = useMemo(() => lastMap.current = sameOnTheMap(lastMap.current, onTheMap({
    sceneEntityIds, entityMap: config.entityMap, inHa: (id) => id in entities, hidden: hiddenInHaEntityIds, dismissed: dismissedIds,
  })), [sceneEntityIds, config.entityMap, entities, hiddenInHaEntityIds, dismissedIds]);
  const visibleEntities = useMemo(
    () => visibleEntitiesOf(entities, suppressedEntityIds), [entities, suppressedEntityIds]);
  return useMemo(() => ({ onTheMap: map, mappedEntityIds: map.mapped, placedIds: map.placed, dismissedIds, visibleEntities, sceneEntityIds }),
    [map, dismissedIds, visibleEntities, sceneEntityIds]);
}

export interface VillaModel extends VillaSets {
  /** THE moment the villa has been read whole (the store's EntityStoreState.villaRead), asked here and nowhere else:
   *  until then nothing is counted, listed as missing or offered for removal, and every surface built on this model
   *  (the devices' health and `missing`, the attention, Advanced Settings' gaps, the bars, the presence, the families)
   *  waits for it and then appears at once.
   *  ⚠️ TWO ANSWERS TO "HAS VESTA FINISHED READING THE VILLA?" (architecture review, owner 2026-12-14: "do the
   *  recommended ones"): the bars and the families waited for the whole read (owner, 2026-12-11), while the missing
   *  devices and Advanced Settings took "any state in" for read, so on a slow link "Remove 12" and "The villa's system
   *  does not have this device" showed for devices whose state had simply not come yet. */
  villaRead: boolean;
  /** Which device each entity is (useDeviceIdentity): the fold, built on what is placed. */
  identity: DeviceIdentity;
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
  const { onTheMap: map, placedIds, visibleEntities, sceneEntityIds, dismissedIds } = sets;
  const { entities, entityDeviceIds, deviceUnits, connected, villaRead, hiddenInHaEntityIds: hidden, suppressedEntityIds: suppressed } = useHA();
  const { config, resolvedRooms } = useConfig();
  const { data: fmData } = useFmData();
  const critical = useCriticalDevices();
  const cadence = useAgent().status?.cadence ?? null;
  const { entityMap, deviceGroups } = config;

  // Which entity stands for which device — a function of CONFIG, the registry and what is placed, so it is computed
  // when those change, not on every state push.
  const identity = useIdentityOf(map);
  const { folding, batteries } = identity;
  // the derivations below, timed as one (utils/perfSpans): they run in the render, so a freeze they cause is a render's
  const endSpan = beginSpan("villaModel");
  // the villa's look facts (critical, hidden), built ONCE: the devices below answer from them and the map's marks hold
  // them (deviceGroups.lookFacts). They change only with the registry, the critical list and the config, never per
  // state push (the map repaints on them)
  const facts = useMemo(() => lookFacts({ critical, hidden, suppressed, batteries, entityDeviceIds, deviceUnits, entityMap, deviceGroups, map }, folding),
    [critical, hidden, suppressed, batteries, entityDeviceIds, deviceUnits, entityMap, deviceGroups, map, folding]);
  const devices = useMemo(
    () => villaDevices({ entityMap, deviceGroups, dismissed: dismissedIds, hidden, suppressed, batteries, map, entities, villaRead,
      entityDeviceIds, folding, critical, deviceUnits, facts }),
    [entityMap, deviceGroups, dismissedIds, hidden, suppressed, batteries, map, entities, villaRead, entityDeviceIds, folding, critical, deviceUnits, facts],
  );
  const visibleDevices = useMemo(
    () => villaDevices({ entityMap, deviceGroups, dismissed: dismissedIds, hidden, suppressed, batteries, map, entities: visibleEntities,
      villaRead, entityDeviceIds, folding, critical, deviceUnits, facts }),
    [entityMap, deviceGroups, dismissedIds, hidden, suppressed, batteries, map, visibleEntities, villaRead, entityDeviceIds, folding, critical, deviceUnits, facts],
  );
  useEffect(() => { setMapped(Object.keys(entityMap)); }, [entityMap]);
  // since when a device on a card reads as it does: its history, never its last_changed (useStateSince)
  // the red devices, listed once for this reading, for the two below (attention.alarmsOnce: never kept past it)
  const alarms = alarmsOnce(devices, entities, entityMap);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sinceIds = useMemo(() => sinceEntities({ fmData, devices, entities, entityMap, alarms }), [fmData, devices, entities, entityMap]);
  const sinceOf = useStateSince(sinceIds);
  const attention = useMemo((): VillaProblems => {
    // NOT grouped here: grouping is per profile (attentionFor), and a
    // role-blind grouping had no reader (until 2.496.268 it ran anyway).
    return { devices, ...attentionOf({ devices, entities, entityMap, resolvedRooms, fmData, sinceOf, cadence, alarms }) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devices, entities, entityMap, resolvedRooms, fmData, sinceOf, cadence]);

  // what is wrong with each device, from the cards themselves (role-blind: the map's badges; a profile's window reads its
  // own cards, DeviceIssues)
  const issues = useMemo(() => deviceIssues(groupAttention(attention.attentionItems)), [attention]);

  // Advanced Settings' device list and what it must say is missing — the same dismissal as every set above, on the same
  // moment (villaRead); and only while connected: "Remove N" is offered from what the villa's system says now
  const settings = useMemo(() => {
    const rows = deviceRows(entityMap, dismissedIds);
    const gaps = inventoryGaps({
      rowIds: rows.map((r) => r.id), sceneEntityIds, inHa: (id) => !!entities[id], meshBindings: config.meshBindings,
      haReady: connected && villaRead,
    });
    return { rows, ...gaps };
  }, [entityMap, config.meshBindings, dismissedIds, sceneEntityIds, entities, connected, villaRead]);

  const filter = config.hiddenCategories;
  const onlyOn = config.onlyOn;
  const model = useMemo((): VillaModel => {
    // one answer per profile, built once per model (deviceAccess indexes the links)
    const marks = marksOf(facts, placedIds, issues.amber);
    const access = new Map<Role | null, DeviceAccess>();
    const accessFor = (role: Role | null) => {
      let a = access.get(role);
      if (!a) access.set(role, a = deviceAccess({ role, entityMap, entities, map, filter, onlyOn, marks }));
      return a;
    };
    return {
      ...sets, villaRead, identity, devices, visibleDevices, attention, settings, issues, accessFor,
      marks,
      marksFor: (role) => {
        const sees = accessFor(role);
        return marksOf(facts, placedIds, faultsFor(attention, (id) => sees.has(id)));
      },
    };
  }, [sets, villaRead, map, placedIds, identity, devices, visibleDevices, attention, settings, entityMap, entities, issues, facts, filter, onlyOn]);
  endSpan();
  return model;
}

/** "Which device is this entity, and what else does it read?" (useDeviceIdentity). */
export interface DeviceIdentity {
  folding: ReadonlyMap<string, string>;
  batteries: ReadonlySet<string>;
  /** What a tap on anything of `id`'s device opens. */
  deviceOf: (id: string) => string;
  /** The device a fault's or ticket's entity field names — the card it sits on in every screen. */
  deviceOfRecord: (id: string) => string;
  /** What else is on the open entity's device, listed under its panel: its parts (devicePartsOf) that are readings. */
  readingsOf: (id: string) => string[];
}

/**
 * "Which device is this entity, and what else does it read?" — for every
 * opener (the map, Cockpit, the Agent, Facility, the lists) and for Settings
 * (2.496.260): the villa model's (VillaModel `identity`).
 * ⚠️ A FIELD OF THE VILLA MODEL NOW (architecture review, 2026-12-07, item 1): the fold stands what is placed by
 * itself (config/onTheMap), and only the villa model knows what the map draws; a hook of its own folded by the
 * Settings rows alone, so a 3D object named after a device with no row was a part of another device there.
 */
export function useDeviceIdentity(): DeviceIdentity {
  return useVillaModel().identity;
}

/** The identity over what is placed (the villa model's, above). The fold is a function of config, the registry and
 *  what is placed, so it is rebuilt when those change, never on a state push. */
function useIdentityOf(map: OnTheMap): DeviceIdentity {
  const { entities, entityDeviceIds, deviceUnits, suppressedEntityIds, hiddenInHaEntityIds } = useHA();
  const { config } = useConfig();
  const { entityMap, deviceGroups } = config;
  const folding = useMemo(() => deviceFolding(map.placed, deviceGroups, entityDeviceIds, deviceUnits),
    [map, deviceGroups, entityDeviceIds, deviceUnits]);
  const batteries = useBatteryIds(entities);
  // each device's parts: the ones its health asks (lookFacts builds the same, from the same inputs)
  const partsOf = useMemo(() => devicePartsOf({ hidden: hiddenInHaEntityIds, suppressed: suppressedEntityIds, batteries,
    entityDeviceIds, entityMap, deviceGroups, map }, folding),
  [hiddenInHaEntityIds, suppressedEntityIds, batteries, entityDeviceIds, entityMap, deviceGroups, map, folding]);
  return useMemo(() => ({
    folding,
    batteries,
    deviceOf: (id: string) => deviceOf(folding, id),
    deviceOfRecord: recordDeviceOf(folding, (id: string) => id in entities),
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

export function useVillaModel(): VillaModel {
  const m = useContext(Ctx);
  if (!m) throw new Error("useVillaModel must be used within a VillaModelProvider (the villa page, pages/Dashboard)");
  return m;
}
