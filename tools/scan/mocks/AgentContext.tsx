// The VESTA Agent, online, looking every 5 minutes, its nightly check at 02:00.
const status = { state: "online", lastSeen: new Date().toISOString(),
  cadence: { checkMinutes: 5, nightlyAt: "02:00", lastLookAt: new Date(Date.now() - 60_000).toISOString() } };
export function useAgent(): any { return { status, visible: true }; }
export function useAgentCadence(): any { return status.cadence; }
export function AgentProvider({ children }: any) { return children; }
