// src/hooks/useDeviceCommand.tsx
// ONE COMMAND SENT TO A DEVICE, from any button: asked first when it must be (useAskFirst: devicePower.switchAsk, or
// the caller's own question), the question drawn, the tap felt (haptics: firm when the question says so, an unlock),
// and the button waiting until the device says it moved (usePendingAck, ended at once by a refused command).
//
// ⚠️ IT WAS PUT TOGETHER BY HAND IN EACH BUTTON (architecture review 2026-12-06, item 1). The power button, the lock's
// two buttons, a group's "Turn all on/off" and the command buttons each combined these three parts their own way,
// and each forgot a different one: the group's button gave no feel, a command button could not ask. Every change to
// how a button behaves had to be repeated in each.
//
// ⚠️ IT DRAWS ITS OWN QUESTION, AND FEELS EVERY TAP (architecture review, 2026-12-06): a list row's switch and a
// window's linked switch asked through useAskFirst beside it, each with its own drawing and feel: the row felt an
// unlock as an ordinary tap and never waited, the linked switch felt nothing and answered in a `danger` button. A
// caller now says only WHERE the question goes; its words, its answer, the feel and the waiting are this hook's.

import type { ReactNode } from "react";
import AskDialog from "@/components/common/AskDialog";
import InlineConfirm from "@/components/common/InlineConfirm";
import { useAskFirst, type AskFirst } from "./useAskFirst";
import { usePendingAck } from "./usePendingAck";
import type { SwitchAsk } from "@/utils/devicePower";
import { successFeedback, tapFeedback } from "@/utils/haptics";

/** Where the question is drawn: in the button's place, flush with the window's edge ("inline"); there, under the
 *  button above it ("below"); or in the app's question dialog, the button staying put ("dialog"). */
export type AskWhere = "inline" | "below" | "dialog";

export interface DeviceCommand extends AskFirst {
  /** The question, drawn where the caller said (null when nothing is asked): render it. */
  question: ReactNode;
  /** Sent, and the device has not said it moved yet. */
  pending: boolean;
}

export function useDeviceCommand({ ask = null, watch, send, where, waitMs }: {
  /** Ask before sending (the device's answer, devicePower.switchAsk); null sends at once. Its `firm` (an unlock) is
   *  felt differently from an ordinary tap. */
  ask?: SwitchAsk | null;
  /** What the device reports that this command moves (its state, its position): any change ends the waiting. */
  watch: unknown;
  /** Send it, handing the command's outcome back: a refused one ends the waiting at once. */
  send: () => unknown;
  where: AskWhere;
  /** How long the button waits for the device at most (usePendingAck's own cap when not given). */
  waitMs?: number;
}): DeviceCommand {
  const { pending, markPending } = usePendingAck(watch, waitMs);
  const asked = useAskFirst(ask, () => {
    (ask?.firm ? successFeedback : tapFeedback)();
    markPending(send());
  });
  const a = asked.asking;
  // the same answer in both forms: the accent, never `danger` (red means only "in use", rules/RULES.md)
  const question = !a ? null
    : where === "dialog"
      ? <AskDialog title={a.question} confirmLabel={a.confirmLabel} onConfirm={() => { asked.confirm(); }}
          onCancel={asked.cancel} />
      : <InlineConfirm flush={where === "inline"} danger={false} question={a.question} confirmLabel={a.confirmLabel}
          onConfirm={asked.confirm} onCancel={asked.cancel} />;
  return { ...asked, question, pending };
}
