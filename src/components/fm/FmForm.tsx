// src/components/fm/FmForm.tsx
// THE frame of every Cockpit form (a ticket's, a spend entry's, a task's, a log's, the spend settings).
//
// ⚠️ A FORM OPENS WHERE IT WAS ASKED FOR, AND IN VIEW (owner, 2026-11-01: tapping a ticket opened its form at the top
// of the tab, the card left as it was below, "without focus to shift it"). An edit takes the place of the card it
// edits (each list draws its form in the card's place); every form, new or edit, brings itself into view as it
// opens, here, once, so no form can open off screen. Its heading at the top: a tall form scrolled only "nearest"
// showed its buttons and hid what it was.
//
// A form in a window: once something is typed in it, the window asks before a touch outside loses it (common/Window).

//
// ⚠️ ONE WAY IN AND OUT BY KEYBOARD (owner, 2026-12-23, "'Open a ticket' opens under its card"): the stage form was a
// window, which took the focus and gave it back; in place it would have left the focus on the card's button, behind
// the form. Every form here takes the focus as it opens (its frame: no phone keyboard pops up) and gives it back to
// the button that opened it when it closes. A form that says its Cancel (`onCancel`) is closed by Escape and Back
// before its window is, asking first once something is typed in it.
//
// `under`: opened under the card it is about (a card's stage form): that card is brought into view with it, its strip
// at the top, so both are seen.

import { useEffect, useRef, type ReactNode } from "react";
import { FormStrip, type StripTone } from "./RecordCard";
import { useTypedForm, useWindowLeave } from "@/components/common/Window";
import { useBackToClose } from "@/hooks/useBackToClose";
import { scrollBehaviour } from "@/hooks/useInView";

export default function FmForm({ title, when, tone = "moving", onHoldWhen, children, under = false, onCancel, onDiscard = onCancel }: {
  /** ⚠️ ITS HEADING IS A CARD'S STRIP, DRAWN HERE FOR EVERY FORM (owner, 2026-12-31: "it shall use the same code
   *  consistently, so it's always formatted consistently"): RecordCard's own strip, blue unless its card is another colour. */
  title: ReactNode;
  /** The strip's pill (a ticket's: who opened it and when), and what holding it does. */
  when?: string;
  onHoldWhen?: () => void;
  /** Its colour: the card's whose place it takes. */
  tone?: StripTone;
  children: ReactNode;
  /** Drawn under the card it is about, which comes into view with it. */
  under?: boolean;
  /** Its Cancel: Escape and Back take it too (asking first while something is typed). */
  onCancel?: () => void;
} & ({ onCancel: () => void; onDiscard?: undefined } | {
  /** A form with no such Cancel: closes it when another part of the page takes the person away (leaveOpenWindows). */
  onDiscard: () => void; onCancel?: undefined;
})) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    // ...its place is its card's neighbour, wherever the list drew that card (ListEditor FormSlot)
    const shown = (under && node.closest(".fm-form-under")?.previousElementSibling) || node;
    shown.scrollIntoView?.({ block: "start", behavior: scrollBehaviour() });
    // a box that took the focus as it opened keeps it (who opened a ticket, its code given on the card)
    if (!node.contains(document.activeElement)) node.focus({ preventScroll: true });
    // closed: the focus back on what opened it, unless the person has already put it somewhere else
    return () => {
      const at = document.activeElement;
      if (opener?.isConnected && (!at || at === document.body)) opener.focus({ preventScroll: true });
    };
    // once, as it opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const leave = useWindowLeave();
  useBackToClose(leave(onCancel ?? (() => {})), !!onCancel);
  return <div ref={ref} tabIndex={-1} className="fm-form" {...useTypedForm(onDiscard)}>
    <FormStrip title={title} when={when} tone={tone} onHold={onHoldWhen} />
    {children}
  </div>;
}
