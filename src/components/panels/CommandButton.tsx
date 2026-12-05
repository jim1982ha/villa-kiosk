// src/components/panels/CommandButton.tsx
// A button that sends a device ONE command (Play / Pause, a blind's Open, a camera's "Turn left"): it says the press
// landed, as the power button does, until the device moves (usePendingAck; the look is the one `button[aria-busy]`
// rule, 03-panels.css).
//
// ⚠️ ONLY THE POWER BUTTON AND THE LOCK SAID IT (UI scan, 2026-11-10): every other command button stayed as it was
// from the press to the device's answer, which on a slow device reads as "did that even register?" and invites a
// second press. A choice among several (a mode, a speed) is DeviceChoice. Its command is every device button's
// (useDeviceCommand), so it can ask first too (a list's "Turn all on/off"); a window's large action is DeviceAction.

import Button, { type ButtonProps } from "@/components/common/Button";
import { useDeviceCommand } from "@/hooks/useDeviceCommand";
import InlineConfirm from "@/components/common/InlineConfirm";
import type { SwitchAsk } from "@/utils/devicePower";

export default function CommandButton({ watch, send, ask = null, firm = false, ...button }: {
  /** What the device reports that this command moves (its state, its position): any change ends the waiting. */
  watch: unknown;
  /** Send it, handing the command's outcome back: a refused one ends the waiting at once. */
  send: () => unknown;
  /** Ask before sending (useDeviceCommand); its question takes the button's place. */
  ask?: SwitchAsk | null;
  /** A consequential command (an unlock): felt differently. */
  firm?: boolean;
} & Omit<ButtonProps, "type" | "onClick" | "busy">) {
  const command = useDeviceCommand({ ask, watch, send, firm });
  if (command.asking) {
    return <InlineConfirm question={command.asking.question} confirmLabel={command.asking.confirmLabel}
      onConfirm={command.confirm} onCancel={command.cancel} />;
  }
  return <Button busy={command.pending} onClick={command.request} {...button} />;
}
