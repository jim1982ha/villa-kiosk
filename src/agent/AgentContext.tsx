// src/agent/AgentContext.tsx
// The VESTA Agent as the Kiosk's screen sees it: its presence, kept fresh for a
// profile that may see it (viewAgent: owner, facility manager).
//
// ⚠️ A GUEST'S DEVICE ASKS NOTHING. The provider is mounted for every profile
// (it sits with FmDataProvider inside ProfileGate), but without viewAgent it
// never fetches — the server would refuse, and a refused request every minute
// from every guest phone is noise in the add-on's log for no answer.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useProfile } from "@/auth/ProfileContext";
import { roleCan } from "@/auth/permissions";
import { useStoreRefresh } from "@/hooks/useStoreRefresh";
import { fetchAgentStatus, type AgentCadence, type AgentStatus } from "./agentApi";
import { agentVisible } from "./agentView";
import RoomShare from "./RoomShare";

/** Presence cadence in the background. Minutes are the unit the offline window
 *  is set in (agent_offline_after_minutes), so a minute is the coarsest poll
 *  that still shows a change within the window — the three-minute store
 *  heartbeat would lag it by more than the default window's half. */
const AGENT_POLL_MS = 60 * 1000;

interface AgentContextValue {
  /** null until the first answer (and whenever the add-on cannot be reached). */
  status: AgentStatus | null;
  /** Show anything about the agent at all (profile may, and it is configured). */
  visible: boolean;
}

const AgentContext = createContext<AgentContextValue | null>(null);

/** The Agent's presence handed to the provider instead of asking the add-on: a check's pretend villa
 *  (tests/consistency/villa.mjs) opens the real app with it. */
export interface AgentWorld { status: AgentStatus | null }

/** ⚠️ `world` IS FOR A CHECK THAT OPENS THE WHOLE APP (architecture review round 2, 2026-12-06,
 *  tests/oracles/app_opens.mjs); the app itself never passes one and asks the add-on every minute. */
export function AgentProvider({ children, world }: { children: ReactNode; world?: AgentWorld }) {
  const { role } = useProfile();
  const allowed = roleCan(role, "viewAgent");
  const [status, setStatus] = useState<AgentStatus | null>(() => (allowed ? world?.status ?? null : null));

  const refresh = useCallback(() => {
    if (!allowed || world) return;
    // unreachable keeps the last status: a blip must not blank the presence
    // ⚠️ THE SAME ANSWER KEEPS THE SAME OBJECT: a fresh one each minute redrew every reader of the Agent's presence
    void fetchAgentStatus().then((s) => {
      if (s) setStatus((held) => (held && JSON.stringify(held) === JSON.stringify(s) ? held : s));
    });
  }, [allowed, world]);

  // Switching to a profile without viewAgent must drop what the last one saw (and a ready-made world's comes back).
  useEffect(() => {
    if (!allowed) setStatus(null);
    else if (world) setStatus(world.status);
  }, [allowed, world]);

  useStoreRefresh(refresh, AGENT_POLL_MS);

  const visible = allowed && agentVisible(status);
  const value = useMemo(() => ({ status, visible }), [status, visible]);
  return (
    <AgentContext.Provider value={value}>
      {/* any profile that may see the agent, configured or not: the cameras' pairing it shares needs no Agent */}
      {allowed && <RoomShare />}
      {children}
    </AgentContext.Provider>
  );
}

export function useAgent(): AgentContextValue {
  const ctx = useContext(AgentContext);
  if (!ctx) throw new Error("useAgent must be used within an AgentProvider");
  return ctx;
}

/** The Agent's own timing (its heartbeat's cadence), the one the (i)'s table words its rows with — for an icon's tip on a
 *  card (sourceIcons SourceTip), which also draws where no Agent is mounted (a check's drawing): null there, the
 *  table's words without numbers. */
export function useAgentCadence(): AgentCadence | null {
  return useContext(AgentContext)?.status?.cadence ?? null;
}
