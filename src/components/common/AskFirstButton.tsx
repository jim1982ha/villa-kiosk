// src/components/common/AskFirstButton.tsx
// A button whose press cannot be taken back: it asks first (hooks/useAskFirst), and does it on the yes.
//
// ⚠️ WRITTEN OUT THREE TIMES, AND FORGOTTEN A FOURTH (owner, 2026-11-10: "a bin that deletes at one press asks first"):
// "Log Out All" and the Today tab's "Delete all" each kept their own "am I asking" state around the same two buttons,
// and the telemetry's "Clear" erased every event the server keeps at one press.

import type { ReactNode } from "react";
import { useAskFirst } from "@/hooks/useAskFirst";
import type { Question } from "@/utils/question";
import Button, { type ButtonProps } from "./Button";

export default function AskFirstButton({ ask, onConfirm, children, ...button }: {
  ask: Question;
  onConfirm: () => unknown;
  children: ReactNode;
} & Omit<ButtonProps, "onClick" | "type" | "children">) {
  const { request, question } = useAskFirst(ask, () => { void onConfirm(); });
  return <><Button {...button} onClick={request}>{children}</Button>{question}</>;
}
