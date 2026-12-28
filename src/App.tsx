import type { ReactNode } from "react";
import { ConfigProvider, type ConfigWorld } from "@/config/ConfigContext";
import DeviceConfigSync from "@/config/DeviceConfigSync";
import UnavailableByDesignSync from "@/ha/UnavailableByDesignSync";
import { FmDataProvider, type FmWorld } from "@/fm/FmDataContext";
import { AgentProvider, type AgentWorld } from "@/agent/AgentContext";
import { HAStateProvider, type HAWorld } from "@/ha/HAStateStore";
import { ProfileProvider, type ProfileWorld } from "@/auth/ProfileContext";
import ProfileGate from "@/components/auth/ProfileGate";
import { TipLayer } from "@/components/common/Tip";
import { SuperadminGate } from "@/auth/SuperadminGate";
import Dashboard from "@/pages/Dashboard";
import { ConversationProvider, type ConversationWorld } from "@/messages/ConversationContext";
import type { MessagesWorld } from "@/messages/AnnouncementsContext";
import { markBoot } from "@/utils/bootTimeline";

/** A whole villa already answered (the villa's system, the config, who is signed in, the Agent, the Facility record,
 *  the villa's messages and VESTA's cards, this profile's conversation), each handed to its store's provider instead of
 *  that store's live connection. ⚠️ For a check only (architecture review round 2, 2026-12-06; the inbox and the
 *  conversation: round 3): tests/oracles/app_opens.mjs opens the whole app over a pretend villa
 *  (tests/consistency/villa.mjs). The app itself is opened with none (main.tsx). */
export interface VillaWorld {
  ha: HAWorld; config: ConfigWorld; profile: ProfileWorld; agent: AgentWorld; fm: FmWorld;
  messages: MessagesWorld; conversation: ConversationWorld;
}

export default function App({ world, piece }: {
  world?: VillaWorld;
  /** ⚠️ A check's piece of the villa view, drawn in its place under every provider (pages/Dashboard `piece`). */
  piece?: ReactNode;
}) {
  // React reached the app. First-write-wins, so re-renders and StrictMode's
  // double-invoke are both harmless.
  markBoot("react");
  return (
    <ConfigProvider world={world?.config}>
      <ProfileProvider world={world?.profile}>
        <HAStateProvider world={world?.ha}>
          <main className="app-root">
            {/* The one hover tooltip of every screen, the gates included (common/Tip). */}
            <TipLayer />
            <ProfileGate>
              {/* Headless — reconciles the shared DEVICE configuration
                  (bindings, per-device metadata, rooms, groups) with the
                  add-on's /device-config store. Inside the gate: that
                  endpoint needs the session the gate establishes. */}
              <DeviceConfigSync />
              {/* Headless — the devices asleep by design, handed to the
                  entity store that applies them (ha/unavailableByDesign). */}
              <UnavailableByDesignSync />
              {/* The Config Editor is a modal over the Dashboard (see
                  ConfigEditorModal), not a route — leaving it never unmounts
                  the villa scene, so there's no GLB reload. */}
              {/* Facility Manager working set — inside the gate for the same
                  reason as DeviceConfigSync: /fm-data needs the session the
                  gate establishes. */}
              <FmDataProvider world={world?.fm}>
                {/* One screen, rendered directly. This was a react-router
                    <Routes> with a single "/" route and a catch-all redirect
                    back to it — a routing library for an app with nowhere to
                    route. Dropping it removed two advisories (GHSA-wrjc-x8rr-h8h6
                    open redirect, GHSA-337j-9hxr-rhxg constructor injection)
                    by removing the dependency rather than tracking its
                    versions. Neither was exploitable here (no useNavigate, no
                    <Link>, no SSR), but an unused dependency is pure
                    supply-chain surface. */}
                {/* Supplies the one-shot authorisation prompt that erasing a
                    record requires. Wraps the app rather than the Facility
                    panel so a second erasable surface elsewhere doesn't need
                    its own copy of the prompt. */}
                <SuperadminGate>
                  {/* The VESTA Agent's presence and messages — inside the
                      gate like the stores above, and asking nothing for a
                      profile without viewAgent (see AgentProvider). */}
                  <AgentProvider world={world?.agent}>
                    {/* This profile's conversation with VESTA: the robot, Messages' pinned thread and "Ask VESTA"
                        read it. ⚠️ Set up before the villa page, not in its return (architecture review round 2,
                        2026-12-06): it reads nothing of the page, only the profile. */}
                    <ConversationProvider world={world?.conversation}>
                      <Dashboard world={world?.messages} piece={piece} />
                    </ConversationProvider>
                  </AgentProvider>
                </SuperadminGate>
              </FmDataProvider>
            </ProfileGate>
          </main>
        </HAStateProvider>
      </ProfileProvider>
    </ConfigProvider>
  );
}
