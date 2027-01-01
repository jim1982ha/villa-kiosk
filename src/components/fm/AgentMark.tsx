// src/components/fm/AgentMark.tsx
// "by VESTA Agent" on a Facility record the agent created or last changed
// (docs/agent-integration/PLAN.md A8). One component, used by every list that
// shows records, so the mark reads the same everywhere — the add-on stamps the
// record (FmProvenance), this only shows it. The Facility workspace is never
// open to a guest, so neither is this.

import type { FmProvenance } from "@/fm/fmTypes";
import { agentOwned } from "@/fm/issueSource";
import { momentText } from "@/utils/dateText";
import Tip from "@/components/common/Tip";

export default function AgentMark({ record }: { record: FmProvenance }) {
  if (!agentOwned(record)) return null;
  return (
    <Tip text={record.updatedAt
      ? `Created or last modified by the VESTA Agent, ${momentText(record.updatedAt)}`
      : "Created or last modified by the VESTA Agent"}>
      <span className="fm-clause agent">
        By VESTA Agent
      </span>
    </Tip>
  );
}
