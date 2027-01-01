// src/components/panels/UnavailableNotice.tsx
// Shared "HA has lost contact with this device" block for every simple on/off
// panel (Light/Fan/Switch/Media — Lock has its own richer copy given the
// security stakes). Replaces the panel's normal toggle/controls entirely: a
// device HA has no contact with can't be reliably commanded, and showing the
// toggle as a definite (usually "Off") state misrepresents what's actually
// known — see utils/deviceHealth.isUnavailable's docstring for the LockPanel
// case ("UNLOCKED" shown for a lock HA had actually lost contact with) that
// prompted this pattern.

import { AlertTriangle } from "lucide-react";
import { useHA } from "@/ha/HAStateStore";
import { missingAdvice, NOT_IN_HA } from "@/utils/deviceHealth";
import { useVillaModel } from "@/config/VillaModel";
import { STATUS_PILL_CLASS } from "@/utils/stateColors";
import { useStatusRule } from "./PanelActionsContext";
import { useLastSeen } from "@/hooks/useLastSeen";
import { statusMoment } from "@/utils/dateText";
import StatusPill from "./StatusPill";
import { useIssueLineSays } from "./DeviceWindowPieces";

interface Props {
  /** The panel's entity: when Home Assistant does not have it at all, the notice says so and what to do. */
  entityId?: string;
  /** Whether the window's issue line is in view with it (false over a full-screen video while its controls, the issue
   *  line among them, are hidden): only a line in view may say the lost contact in its place. */
  issueLineShown?: boolean;
}

export default function UnavailableNotice({ entityId, issueLineShown = true }: Props) {
  const { entities } = useHA();
  const { mappedEntityIds, devices } = useVillaModel();
  // lost contact, its device's rule applied: red for a device on the critical list, as the Cockpit and its badge paint it
  const tone = STATUS_PILL_CLASS[useStatusRule()("unavailable")];
  const missing = !!entityId && devices.missing(entityId);   // never before the villa has been read whole
  // whether the villa's system had it before: read only for a Missing device, one read per window (useLastSeen)
  const seen = useLastSeen(missing ? entityId! : null);
  // ⚠️ SAID ONCE (owner, 2026-12-14: "so we never see double reports or faults or cards, for a single case"): the
  // window's issue line, right above, says "Unavailable" or "Missing" already (its card of this device's lost contact,
  // a tap opening it), so no pill says it again: only what the pill adds is kept, as plain lines (the advice and the
  // id; why there are no controls). A profile with no issue line, a device with no such card, a folded line that does
  // not show the word, or a line out of view (`issueLineShown`) keeps the pill.
  const told = useIssueLineSays("unavailable", entityId, missing ? NOT_IN_HA : "Unavailable") && issueLineShown;
  // ⚠️ NOT THE SAME AS LOST CONTACT (owner, 2026-10-14): a 3D object named after an entity Home Assistant no longer
  // has showed "UNAVAILABLE" and "Not enough history yet" — as if it might come back. It will not until the model
  // or a re-mapping changes, so it says that, in the words every surface uses (NOT_IN_HA).
  // ⚠️ THE ID IS FOR WHOEVER FIXES IT (owner, 2026-10-31): the sentence speaks of "this device"; the id the villa's
  // system knows it by sits under it, small, said for what it is: what a technician searches for there or in Edit.
  if (missing) {
    return (
      // each a line of the window's body, no box round them: the first and the last line of a window keep the
      // window's own distance to its header and footer (04-modals.css .modal-body)
      <>
        {!told && <StatusPill tone={tone} icon={AlertTriangle}>{NOT_IN_HA}</StatusPill>}
        {seen !== "loading" && (
          <p className="muted body-text center">
            {missingAdvice(mappedEntityIds.has(entityId!), seen)}
          </p>
        )}
        <IdLine entityId={entityId!} />
      </>
    );
  }
  // The pill alone carries the message. The paragraph that used to sit under
  // it just restated the word above it and tripled the height of an otherwise
  // tiny panel.
  // ⚠️ WHY THERE ARE NO CONTROLS IS BEHIND ITS (i), AND THE PILL SAYS SINCE WHEN (owner, 2026-11-10: "Do all of
  // them", the UI scan's hover-only texts): the explanation was a hover text, which a finger never reads. The moment
  // is the one the villa's system gives for this state (its last change): after that system restarts, its restart.
  const since = entityId ? entities[entityId]?.last_changed : undefined;
  if (told) return <p className="muted body-text center">{NO_CONTROLS}</p>;
  return (
    <StatusPill tone={tone} icon={AlertTriangle} info={{
      label: "Controls Not Available",
      text: `This device is not responding. ${NO_CONTROLS}`,
    }}>
      UNAVAILABLE{since ? ` SINCE ${statusMoment(since, Date.now())}` : ""}
    </StatusPill>
  );
}

/** Why a device that lost contact has no controls: the pill's (i), or its plain line under the issue line that says
 *  the lost contact already. */
const NO_CONTROLS = "Its actual state is unknown. Controls are not available until it reports again.";

/** The id the villa's system knows a device by, small, under a window's words: what whoever fixes it searches for
 *  there or in Edit. One line for this notice and the plain window (GenericPanel). */
export function IdLine({ entityId }: { entityId: string }) {
  return (
    <p className="fine-print under center">
      Identifier in the villa's system: <code>{entityId}</code>
    </p>
  );
}
