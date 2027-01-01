// src/hooks/useConfirmDialog.tsx
// ⚠️ THE ONE "ARE YOU SURE?" OF THE APP (owner, 2027-01-01: "I want a single code base for all of these confirmation, as
// it's the same feature"): the scenes' small dialog (common/AskDialog), the same two answers, the same feel, for a
// scene, a siren, a lock, a list's "Turn all off", a ticket, a delete, a sign-out. A device window and a list's row
// asked in the button's place (InlineConfirm), a card in its bar (CardAsk): both gone.
// Nothing else may ask: a button that always asks the same question is useAskFirst (built on this one; drawn for you by
// common/AskFirstButton, hooks/useDeviceCommand), one of several questions (which scene, which room) calls `ask` here.
// What is not a yes or no stays its own: a name to type (AskDialog `input`), what was typed in a form and would be lost
// (common/Window, the same dialog), the superadmin's PIN (auth/SuperadminGate).

import { useState, type ReactNode } from "react";

import AskDialog from "@/components/common/AskDialog";
import type { Question } from "@/utils/question";
import { successFeedback } from "@/utils/haptics";

/** A question, and what its yes does. */
export type Asked = Question & { run: () => void };

export interface ConfirmDialog {
  /** Ask this question. Nothing is done until the person confirms. */
  ask: (q: Asked) => void;
  /** The question being asked, or null. */
  asking: Asked | null;
  confirm: () => void;
  cancel: () => void;
  /** Render this somewhere in the surface's tree. `null` when nothing is asked. */
  dialog: ReactNode;
}

export function useConfirmDialog(): ConfirmDialog {
  const [asking, setAsking] = useState<Asked | null>(null);
  const cancel = () => setAsking(null);
  const confirm = () => {
    if (!asking) return;
    // the feel is the yes's, never the first tap's: it says something was done
    successFeedback();
    setAsking(null);
    asking.run();
  };
  return {
    ask: setAsking, asking, confirm, cancel,
    dialog: asking && (
      <AskDialog title={asking.question} message={asking.message} confirmLabel={asking.confirmLabel} danger={asking.danger}
        onConfirm={confirm} onCancel={cancel} />
    ),
  };
}
