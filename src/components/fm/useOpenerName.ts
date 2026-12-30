// src/components/fm/useOpenerName.ts
// Who opened a ticket, in its Edit ticket form: shown, and corrected only after the superadmin code (owner, 2026-12-30:
// "it shall not be editable, unless user long press on it and enter the superadmin PIN code"). One code is one save:
// the add-on refuses a changed name without it (_fm_renames_opener), so this is the way in, not the lock.

import { useCallback, useState } from "react";
import { useSuperadmin } from "@/auth/SuperadminGate";
import { WHO_OPENED, openedBy, openedPill } from "@/fm/faultNotes";
import type { FmTicket } from "@/fm/fmTypes";

/** A code is used within this of being entered, else asked again: under the add-on's ELEVATION_TTL_SECONDS (120s). */
export const CODE_KEPT_MS = 90_000;

export interface OpenerField {
  /** Its header's pill, as its card's (faultNotes.openedPill). */
  pill: string;
  /** The name being typed; null while locked. */
  typed: string | null;
  setTyped: (name: string) => void;
  unlock: () => void;
  /** What the save carries: the new name and its code; undefined when it did not change; null when the code was asked
   *  again and not given (the form stays). */
  toSave: () => Promise<{ who: string; elevation: string } | undefined | null>;
}

/** What the superadmin code is asked for, on a ticket's card and in its form alike. */
export const openerIntent = (pill: string | undefined) => ({ title: `Change: ${WHO_OPENED}`, detail: pill, change: true });

/** `unlocked`: the code's token, given on the card its form opens from (TicketsTab): the box is open at once.
 *  Null for a new ticket, a fault, or a ticket whose opening was never recorded. */
export function useOpenerName(editing: FmTicket | undefined, unlocked?: string): OpenerField | null {
  const { authorize } = useSuperadmin();
  // as it was when the form opened, like its other fields
  const [opened] = useState(() => {
    const by = editing ? openedBy(editing) : null;
    return by && { name: by.name, pill: openedPill(by) };
  });
  const [typed, setTyped] = useState<string | null>(unlocked ? opened?.name ?? "" : null);
  const [code, setCode] = useState<{ token: string; at: number } | null>(
    () => (unlocked ? { token: unlocked, at: Date.now() } : null));
  const ask = useCallback(() => authorize(openerIntent(opened?.pill)),
    [authorize, opened]);
  const unlock = useCallback(() => {
    void ask().then((token) => {
      if (!token) return;
      setCode({ token, at: Date.now() });
      setTyped(opened?.name ?? "");
    });
  }, [ask, opened]);
  if (!opened) return null;
  return {
    pill: opened.pill, typed, setTyped, unlock,
    toSave: async () => {
      if (typed === null || typed.trim() === opened.name) return undefined;
      const token = code && Date.now() - code.at < CODE_KEPT_MS ? code.token : await ask();
      setCode(null);   // spent by this save, landed or not
      return token ? { who: typed.trim(), elevation: token } : null;
    },
  };
}
