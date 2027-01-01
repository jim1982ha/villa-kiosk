// src/hooks/useDialogSetting.ts
// A dialog's control and its setting: `useDialogSetting(key, id?)` gives its value, set and flush, each by the row's
// kind (config/dialogSettings, the one table), in the DIALOG's one store (config/pendingEdits, owned by
// hooks/useDraftedSlice). Save keeps it, Cancel undoes it, Back hands it on, and nothing of it leaves this device before
// Save, whichever control made it.
//
// The dialog puts its store around its controls (PendingFields); a control outside one is a mistake, said at once.
// ⚠️ NOT WHERE A HOOK SITS IN THE TREE (architecture review, 2026-12-05): a control's write counted as the dialog's only
// inside a wrapper (ConfigContext's DialogEdits) that turned the config's plain update into the dialog's, so whether a
// hook called a line above it (the model upload) wrote as the dialog depended on where it sat. A dialog's control now
// asks for its setting by name; the config's update is never the dialog's.

import { createContext, createElement, useContext, useMemo, useSyncExternalStore, type ChangeEvent, type KeyboardEvent,
  type ReactNode } from "react";
import type { PendingEdits } from "@/config/pendingEdits";
import { dialogSetting, type DialogSetting, type DialogSettingKey } from "@/config/dialogSettings";

const PendingContext = createContext<PendingEdits | null>(null);

/** Around a dialog's controls: their settings are this dialog draft's (DraftedSlice.pending). */
export function PendingFields({ pending, children }: { pending: PendingEdits; children: ReactNode }) {
  return createElement(PendingContext.Provider, { value: pending }, children);
}

function useStore(): PendingEdits {
  const pending = useContext(PendingContext);
  if (!pending) throw new Error("a dialog's setting must be used inside PendingFields");
  return pending;
}

/** The dialog's store itself, for a section holding several settings of one row (Who gets the messages: one held
 *  change per list), re-rendered on each change. */
export function usePendingStore(): PendingEdits {
  const pending = useStore();
  const version = () => pending.version;
  useSyncExternalStore(pending.subscribe, version, version);
  return pending;
}

/** `key`'s setting (`id`: which device, title or list), re-rendered when what waits for it changes, never for another
 *  setting's (a label typed re-renders its own card only). */
export function useDialogSetting<K extends DialogSettingKey, T = unknown>(key: K, id?: string): DialogSetting<K, T> {
  const pending = useStore();
  const read = () => dialogSetting(pending, key, id).value;
  // the same read on a server render (the oracles draw a dialog's fields to a string)
  const value = useSyncExternalStore(pending.subscribe, read, read);
  // a new setting object only when what waits for it changes: a card's props stay the same otherwise
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => dialogSetting<K, T>(pending, key, id), [pending, key, id, value]);
}

/** A NUMBER TYPED IN ONE OF THE DIALOG'S FIELDS, what its `<input>` takes: the text as typed while it waits (else
 *  `stored`), written after the pause, at once on leaving the field or Enter. `write`: what the text writes, null while
 *  it is no accepted number; the field then goes back to the stored one and says so, naming itself (`name`) and what
 *  it takes (`needs`: "a number", "a whole number from 0 to 3650").
 *  ⚠️ ONE DEFINITION (owner, 2026-11-10): the coordinates, the days records are kept and a full-screen announcement's
 *  seconds each wrote these four lines out, and each went back to the old value with no word. */
export function typedNumber<W>(
  field: { value: unknown; set: (shown: string, write: W | null, unwritable?: string) => void; flush: () => void },
  stored: string, write: (text: string) => W | null, name: string, needs: string,
) {
  return {
    value: (field.value as string | undefined) ?? stored,
    onChange: (e: ChangeEvent<HTMLInputElement>) =>
      field.set(e.target.value, write(e.target.value), `Invalid value for "${name}": ${needs} is required. The previous value was kept.`),
    onBlur: field.flush,
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") field.flush(); },
  };
}
