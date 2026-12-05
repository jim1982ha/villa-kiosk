// src/hooks/useDeviceCommand.ts
// ONE COMMAND SENT TO A DEVICE, from any button: asked first when it must be (useAskFirst: devicePower.switchAsk, or
// the caller's own question), the tap felt (haptics), and the button waiting until the device says it moved
// (usePendingAck, ended at once by a refused command).
//
// ⚠️ IT WAS PUT TOGETHER BY HAND IN EACH BUTTON (architecture review 2026-12-06, item 1). The power button, the lock's
// two buttons, a group's "Turn all on/off" and the command buttons each combined these three parts their own way,
// and each forgot a different one: the group's button gave no feel, a command button could not ask. Every change to
// how a button behaves had to be repeated in each.

import { useAskFirst, type AskFirst } from "./useAskFirst";
import { usePendingAck } from "./usePendingAck";
import type { SwitchAsk } from "@/utils/devicePower";
import { successFeedback, tapFeedback } from "@/utils/haptics";

export interface DeviceCommand extends AskFirst {
  /** Sent, and the device has not said it moved yet. */
  pending: boolean;
}

export function useDeviceCommand({ ask = null, watch, send, firm = false }: {
  /** Ask before sending (the device's answer, devicePower.switchAsk); null sends at once. */
  ask?: SwitchAsk | null;
  /** What the device reports that this command moves (its state, its position): any change ends the waiting. */
  watch: unknown;
  /** Send it, handing the command's outcome back: a refused one ends the waiting at once. */
  send: () => unknown;
  /** A consequential command (an unlock): it feels different from an ordinary tap. */
  firm?: boolean;
}): DeviceCommand {
  const { pending, markPending } = usePendingAck(watch);
  const asked = useAskFirst(ask, () => {
    (firm ? successFeedback : tapFeedback)();
    markPending(send());
  });
  return { ...asked, pending };
}
