// src/hooks/useAskFirst.tsx
// The two-step tap: act at once, or ask first, in the app's one dialog (useConfirmDialog). One hook for every button
// with one question (a device's command, a delete, a sign-out), so none of them can forget to ask (2.496.259: a list row
// unlocked a door in one tap).
//
// ⚠️ A QUESTION THAT IS NO LONGER TRUE CLOSES: if the device changes while it is open (the lock locks itself, someone
// else unlocks it), the yes can never send an action other than the one the person read, and the question never comes
// back by itself when the device changes back.

import { useRef, useState, type ReactNode } from "react";
import type { Question } from "@/utils/question";
import { useConfirmDialog } from "./useConfirmDialog";

export interface AskFirst {
  /** The open question, or null. */
  asking: Question | null;
  /** The tap: acts now, or asks. */
  request: () => void;
  confirm: () => void;
  cancel: () => void;
  /** The question, drawn (null when nothing is asked): render it. */
  question: ReactNode;
}

/** `about`: what the question was asked about (a device's state); any change of it closes the question. */
export function useAskFirst(ask: Question | null, act: () => void, about?: unknown): AskFirst {
  const box = useConfirmDialog();
  const [askedAbout, setAskedAbout] = useState<unknown>();
  // the yes does what this button does now, not what it did when it was pressed
  const latest = useRef(act);
  latest.current = act;
  const stands = box.asking !== null && ask !== null && box.asking.question === ask.question && Object.is(askedAbout, about);
  if (box.asking && !stands) box.cancel();
  return {
    asking: stands ? ask : null,
    request: () => {
      if (!ask) { act(); return; }
      setAskedAbout(() => about);
      box.ask({ ...ask, run: () => latest.current() });
    },
    confirm: box.confirm,
    cancel: box.cancel,
    question: stands ? box.dialog : null,
  };
}
