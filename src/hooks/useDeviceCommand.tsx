// src/hooks/useDeviceCommand.tsx
// ONE COMMAND SENT TO A DEVICE, from any button: asked first when it must be (useAskFirst: devicePower.switchAsk, or
// the caller's own question), the tap felt (haptics),
// and the button waiting until the device says it moved (usePendingAck, ended at once by a refused command).
//
// ⚠️ IT WAS PUT TOGETHER BY HAND IN EACH BUTTON (architecture review 2026-12-06, item 1). The power button, the lock's
// two buttons, a group's "Turn all on/off" and the command buttons each combined these three parts their own way,
// and each forgot a different one: the group's button gave no feel, a command button could not ask. Every change to
// how a button behaves had to be repeated in each.
//
// ⚠️ IT ASKS AS EVERYTHING ASKS (owner, 2027-01-01): in the app's one dialog (useAskFirst), its button staying put. A
// window asked in its button's place and a list under its row, each caller saying where; no caller says anything now.

import { useAskFirst, type AskFirst } from "./useAskFirst";
import { usePendingAck } from "./usePendingAck";
import type { Question } from "@/utils/question";
import { tapFeedback } from "@/utils/haptics";

export interface DeviceCommand extends AskFirst {
  /** Sent, and the device has not said it moved yet. */
  pending: boolean;
}

export function useDeviceCommand({ ask = null, watch, send, waitMs }: {
  /** Ask before sending (the device's answer, devicePower.switchAsk); null sends at once. */
  ask?: Question | null;
  /** What the device reports that this command moves (its state, its position): any change ends the waiting, and closes
   *  a question asked before it. */
  watch: unknown;
  /** Send it, handing the command's outcome back: a refused one ends the waiting at once. */
  send: () => unknown;
  /** How long the button waits for the device at most (usePendingAck's own cap when not given). */
  waitMs?: number;
}): DeviceCommand {
  const { pending, markPending } = usePendingAck(watch, waitMs);
  const asked = useAskFirst(ask, () => {
    // a yes is felt by the question itself (useConfirmDialog)
    if (!ask) tapFeedback();
    markPending(send());
  }, watch);
  return { ...asked, pending };
}
