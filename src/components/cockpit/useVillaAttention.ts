// src/components/cockpit/useVillaAttention.ts
// THE "needs attention" set a profile is shown — shared by Cockpit's own Needs
// Attention section and every entry point that opens it (HUD's top-bar alert
// icon + its count badge, the phone overflow menu's "Cockpit (N)" row), so the
// number on the button and the number inside the modal it opens can never
// disagree ("the menu says 4 but the modal says 5").
//
// Computed ONCE by the villa model (config/VillaModel, 2.496.161); what this
// adds is the PROFILE: only devices this role may open, over the devices its
// lists cover (VillaModel.accessFor: `has`) — the villa model is role-blind, and
// a guest's badge counted devices their list would not show (2.496.191).

import { useMemo, useRef } from "react";
import { useVillaModel } from "@/config/VillaModel";
import { useProfile } from "@/auth/ProfileContext";
import { doorsFor } from "@/auth/doors";
import { attentionFor, type VillaAttention } from "@/config/attention";
import { cardSettings, cardsKept, cardsMemory, type CardsMemory, type CockpitIssues } from "@/config/cockpitIssues";
import { useCriticalDevices } from "@/ha/criticalDevices";
import { useFmData } from "@/fm/FmDataContext";
import { useAgent } from "@/agent/AgentContext";
import { useHA } from "@/ha/HAStateStore";
import { useConfig } from "@/config/ConfigContext";
import { useNow } from "@/hooks/useInterval";
import { villaTimeZone } from "@/utils/villaClock";

export type { VillaAttention };

/** What needs attention, as THIS profile may see it — the villa model's
 *  attention through its accessFor(role). */
export function useVillaAttention(): VillaAttention {
  const { attention, accessFor } = useVillaModel();
  const { role } = useProfile();
  return useMemo(() => {
    const sees = accessFor(role);
    return attentionFor(attention, (id) => sees.has(id));
  }, [attention, accessFor, role]);
}

/** Every card of the Cockpit's Messages › Open issues for THIS profile (config/cockpitIssues): the open issues and the Watched
 *  list, from the same view the top bar counts. Read again every minute: a watched card past its moment goes, a
 *  "closes at about" turns to "at the next check", even when nothing else changes. */
export function useCockpitIssues(): CockpitIssues {
  const view = useVillaAttention();
  const model = useVillaModel();
  const { data } = useFmData();
  const { status } = useAgent();
  const { entities, entityDeviceIds, deviceUnits, hiddenInHaEntityIds, suppressedEntityIds } = useHA();
  const { config, resolvedRooms } = useConfig();
  const critical = useCriticalDevices();
  const now = useNow(60_000);
  const cadence = status?.cadence ?? null;
  // the Tickets door (auth/doors `facility`): a profile without the Tickets tab is shown no ticket
  const { role } = useProfile();
  const tickets = doorsFor(role, false).facility;
  // the cards made last, kept while nothing they say changed: a device report makes none again unless it is a card's
  // own device (cockpitIssues.cardsKept); what the villa's devices and this profile's rights stand on, states aside
  const memory = useRef<CardsMemory | null>(null);
  memory.current ??= cardsMemory();
  const standing = [...cardSettings(config), role, model.onTheMap, model.sceneEntityIds, model.villaRead, model.identity.folding, model.identity.batteries,
    entityDeviceIds, deviceUnits, hiddenInHaEntityIds, suppressedEntityIds, critical,
    // ...and the villa's time zone (utils/villaClock: set once the villa's configuration is read): every moment a card
    // says ("closes at about 14:49", "Done on 25/10/2026 14:10") is written in it
    villaTimeZone()];
  return cardsKept(memory.current, view, { fmData: data, cadence, now: new Date(now), entities,
    entityMap: config.entityMap, resolvedRooms, tickets }, standing);
}
