// src/components/panels/PowerToggle.tsx
// The big Turn on / Turn off button shared by the light, fan, switch, A/C and media panels.
// One component so the markup, the styling and the Power icon live in a single place.
//
// ⚠️ AN ACTION, AS THE LOCK'S (owner, 2026-11-13: "there is no pill showing the current state for the Fan as it
// appear for other device"): it said the state ("On") in the state's colour while a lock and a blind said theirs in a
// pill and named their action on the button. The window's pill says the state now (ControlFrame, every window), and
// this button says what a tap does, as "Unlock door…", in the colour of where it leads (stateColors.leadsTo: "Turn off"
// the resting green, "Turn on" the in-use red; owner, 2026-11-22: "the colour of Locked state … for all other similar
// button").

import type { ReactNode } from "react";
import { Power } from "lucide-react";
import type { SwitchAsk } from "@/utils/devicePower";
import { useDeviceCommand } from "@/hooks/useDeviceCommand";
import DeviceAction from "./DeviceAction";

/** The longest a power button waits for its device to say it moved: a TV starting up took 70 s to answer
 *  (2026-12-21, its uptime sensor against its state). */
export const POWER_WAIT_MS = 90_000;


interface Props {
  on: boolean;
  /** The colour of where a tap leads (stateColors.leadsTo: off when on, on when off). */
  leads: Record<string, string>;
  onClick: () => unknown;
  /** devicePower.deviceSwitch's `ask` — the device's own answer to "ask
   *  before throwing it": always for an unlock, and whenever the owner set
   *  "ask before switching" (EntityMapping.requireConfirm, an explicit opt-in
   *  for a door release or gate motor modelled as a plain switch). First tap
   *  shows the inline confirm instead of acting. quickAction.isQuickToggle
   *  reads the same answer, so a tap on such a device's map badge opens this
   *  panel rather than acting. */
  ask?: SwitchAsk | null;
  /** The smaller button that sits in a row beside the device's other choices (PowerSection). */
  compact?: boolean;
}

/**
 * The power button's section of a device window. With nothing `beside` it, the big button alone, as it always was;
 * with something beside it (a light's colours and effects, LightChoices), ONE row: a compact On button and those
 * choices next to it (owner, 2026-10-19: the On button took the window's top, and the strip's colours were nowhere).
 */
export function PowerSection({ beside, ...props }: Omit<Props, "compact"> & { beside?: ReactNode }) {
  if (!beside) return <PowerToggle {...props} />;
  return (
    <div className="power-row">
      <PowerToggle {...props} compact />
      {beside}
    </div>
  );
}

export default function PowerToggle({ on, leads, onClick, ask = null, compact = false }: Props) {
  // its command as every device button's (useDeviceCommand): asked first when it must be, felt, waiting until the
  // device says it moved
  // ⚠️ "TURNING ON…" UNTIL IT IS (owner, 2026-12-21: a TV answered 70 s after its Turn on, and the button had gone back
  // to "Turn on" after 4 s, so the tap looked lost): the button says what it is doing until the device says it moved,
  // for up to POWER_WAIT_MS. A device that answers at once ends it at once; a refused command ends it at once too.
  const command = useDeviceCommand({ ask, watch: on, send: onClick, where: "inline", waitMs: POWER_WAIT_MS });
  const label = command.pending ? (on ? "Turning off…" : "Turning on…") : (on ? "Turn off" : "Turn on");
  return <DeviceAction command={command} leads={leads} compact={compact}
    icon={<Power size={compact ? 20 : 24} />} label={label} />;
}
