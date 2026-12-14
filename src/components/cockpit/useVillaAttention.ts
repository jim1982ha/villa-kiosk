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

import { useMemo } from "react";
import { useVillaModel } from "@/config/VillaModel";
import { useProfile } from "@/auth/ProfileContext";
import { doorsFor } from "@/auth/doors";
import { attentionFor, type VillaAttention } from "@/config/attention";
import { cockpitIssues, type CockpitIssues } from "@/config/cockpitIssues";
import { useFmData } from "@/fm/FmDataContext";
import { useAgent } from "@/agent/AgentContext";
import { useHA } from "@/ha/HAStateStore";
import { useConfig } from "@/config/ConfigContext";
import { useNow } from "@/hooks/useInterval";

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
  const { data } = useFmData();
  const { status } = useAgent();
  const { entities } = useHA();
  const { config, resolvedRooms } = useConfig();
  const now = useNow(60_000);
  const cadence = status?.cadence ?? null;
  // the Tickets door (auth/doors `facility`): a profile without the Tickets tab is shown no ticket
  const { role } = useProfile();
  const tickets = doorsFor(role, false).facility;
  return useMemo(() => cockpitIssues(view, { fmData: data, cadence, now: new Date(now), entities,
    entityMap: config.entityMap, resolvedRooms, tickets }), [view, data, cadence, now, entities, config.entityMap, resolvedRooms, tickets]);
}
