// src/components/fm/useOpenerName.ts
// Who opened a ticket, in its Edit ticket form: shown, and corrected only after the superadmin code (owner, 2026-12-30:
// "it shall not be editable, unless user long press on it and enter the superadmin PIN code"). One code is one save:
// the add-on refuses a changed name without it (_fm_renames_opener), so this is the way in, not the lock.

import { useCallback, useState } from "react";
import { useSuperadmin } from "@/auth/SuperadminGate";
import { authorWords } from "@/auth/roles";
import { openingStep, recordLife, stepWho } from "@/fm/fmEngine";
import { NOT_GIVEN, WHO_OPENED } from "@/fm/faultNotes";
import type { FmTicket } from "@/fm/fmTypes";

/** A code is used within this of being entered, else asked again: under the add-on's ELEVATION_TTL_SECONDS (120s). */
export const CODE_KEPT_MS = 90_000;

export function openerShown(t: FmTicket): { name: string; shown: string } | null {
  const step = recordLife(t).ticket ? openingStep(t) : undefined;
  if (!step) return null;
  const name = stepWho(t, step), profile = authorWords(step);
  // no name: the profile that recorded it, which its card names
  return { name, shown: name || (profile ? `${NOT_GIVEN} (${profile})` : NOT_GIVEN) };
}

export interface OpenerField {
  shown: string;
  /** The name being typed; null while locked. */
  typed: string | null;
  setTyped: (name: string) => void;
  unlock: () => void;
  /** What the save carries: the new name and its code; undefined when it did not change; null when the code was asked
   *  again and not given (the form stays). */
  toSave: () => Promise<{ who: string; elevation: string } | undefined | null>;
}

/** Null for a new ticket, a fault, or a ticket whose opening was never recorded. */
export function useOpenerName(editing: FmTicket | undefined): OpenerField | null {
  const { authorize } = useSuperadmin();
  // as it was when the form opened, like its other fields
  const [opened] = useState(() => (editing ? openerShown(editing) : null));
  const [typed, setTyped] = useState<string | null>(null);
  const [code, setCode] = useState<{ token: string; at: number } | null>(null);
  const ask = useCallback(() => authorize({ title: `Change: ${WHO_OPENED}`, detail: opened?.shown, change: true }),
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
    shown: opened.shown, typed, setTyped, unlock,
    toSave: async () => {
      if (typed === null || typed.trim() === opened.name) return undefined;
      const token = code && Date.now() - code.at < CODE_KEPT_MS ? code.token : await ask();
      setCode(null);   // spent by this save, landed or not
      return token ? { who: typed.trim(), elevation: token } : null;
    },
  };
}
