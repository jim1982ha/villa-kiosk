// src/components/fm/ListEditor.tsx
// THE list with an editor: which record of a Cockpit list is open as its form (or whether a new one is being added),
// the form drawn in its card's place, and what happens when that record leaves the list. Tickets, Spend, Schedule and
// Today (a task's Log) all ask it; FmForm is the frame each form is drawn in.
//
// ⚠️ ONE NOTE OF THE OPEN FORM, NOT FOUR (architecture review round 13, 2026-11-01): each list kept its own, and only
// some forgot it when the record left the list. Editing a spend entry then changing the Month left no form and no
// Record spend; a task erased on another tablet while open left no form and no Add a task, until the tab was left. A
// record that leaves the list now closes its form and brings the list's add button back, in every list alike.
//
// ⚠️ WHAT IS TYPED IS NEVER DROPPED UNASKED (owner, 2027-01-01): Edit pressed on another ticket closed the form with what
// was typed in it, and only a card's stage form asked first. One form is open in a list at a time, whichever it is (a
// new record's, a record's, a card's stage form); whatever takes it away goes through `leave`: the window's one
// question (common/Window) while something is typed, nothing asked otherwise. The list's pages and folds ask the same
// through `inRow` (common/Paged, common/FoldedList), and follow the form's row when the list changes by itself.
//
// ⚠️ A STAGE FORM IS KEPT BY ITS RECORDS, AS AN EDIT (architecture review, 2027-01-02): it was kept by the card it was
// opened under, and drawn by that card, so a ticket closed or a device set on another device moved its card and took the
// form with what was typed in it, nothing asked. It is drawn once too now, and its card, wherever it is, holds its place.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useWindowLeave } from "@/components/common/Window";
import type { RowForm } from "@/components/common/Paged";

/** What the list has open: nothing, a new record's form (`about`: the device it is pointed at), the form of the record
 *  `id` in its card's place, or a form under the card of the records `of` (a stage form: WorkButtons), with what it is about. */
type ListEditorState<U> = { open: "none" } | { open: "add"; about?: string } | { open: "edit"; id: string }
  | { open: "under"; of: readonly string[]; what: U };

const NOTHING_OPEN = { open: "none" } as const;

/** Where the open form is drawn: in its card's place, or `under` its card, wherever the list puts that card. */
function FormSlot({ host, under }: { host: HTMLElement; under?: boolean }) {
  const put = useCallback((slot: HTMLElement | null) => { slot?.appendChild(host); }, [host]);
  return <div ref={put} {...(under ? { className: "fm-form-under" } : { style: { display: "contents" } })} />;
}

/** Where a form under a card is drawn while the list shows no card of its records (a fault taken on as a ticket elsewhere
 *  leaves the Inbox): above the list, so what is typed in it stays. */
function FormHome({ host }: { host: HTMLElement }) {
  const home = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!host.isConnected) home.current?.appendChild(host); });
  return <div ref={home} style={{ display: "contents" }} />;
}

/** The list's editor: `ids`, the records it lists now; `onClosed`, called whenever its form closes (saved, cancelled,
 *  left, or its record gone), so a form's typed fields never carry into the next one. A record edited that is no longer
 *  listed (the month changed, erased on another tablet) is nothing open: its form closed, the add button back. */
export function useListEditor<U = never>(ids: readonly string[], onClosed?: () => void) {
  const [state, setState] = useState<ListEditorState<U>>(NOTHING_OPEN);
  // what is open as of the last act, not the last draw: an act run by Discard finds the form it took away closed
  const now = useRef(state);
  const set = (next: ListEditorState<U>) => { now.current = next; setState(next); };
  const closedRef = useRef(onClosed);
  closedRef.current = onClosed;
  const close = () => { set(NOTHING_OPEN); closedRef.current?.(); };

  const ask = useWindowLeave();
  const leave = (act: () => void) => {
    if (now.current.open === "none") act(); else ask(() => { close(); act(); })();
  };

  const editing = state.open === "edit" && ids.includes(state.id) ? state.id : null;
  const gone = state.open === "edit" && editing === null;
  // the record left the list: forgotten for good (it does not reopen if it comes back), its fields cleared
  useEffect(() => { if (gone) close(); }, [gone]);

  // ⚠️ THE FORM IS DRAWN ONCE, ITS CARD'S PLACE ONLY HOLDS IT: a ticket closed elsewhere while its form is open moves to
  // another section, and a form drawn there anew would start empty
  const [host] = useState(() => {
    if (typeof document === "undefined") return null;
    const el = document.createElement("div");
    el.style.display = "contents";
    return el;
  });
  // a form about several records is under the card of the first the list shows: what is still to do comes before what is
  // closed in every list
  const under = state.open === "under" ? state : null;
  const underCardOf = under ? ids.find((id) => under.of.includes(id)) ?? null : null;
  const holds = (id: string) => editing === id || underCardOf === id;

  return {
    /** The record drawn as its form, in its card's place; null: none. */
    editing,
    /** A new record's form is open (drawn where the list draws it, above its records), and what it is about. */
    adding: state.open === "add",
    about: state.open === "add" ? state.about : undefined,
    /** What the form open under a card is about. */
    under: under?.what ?? null,
    /** The list's add button shows: no form open. */
    addButton: state.open === "none" || gone,
    /** Open a new record's form; `fill` puts its first values in. */
    add: (about?: string, fill?: () => void) => {
      if (now.current.open === "add" && now.current.about === about) return;
      leave(() => { set({ open: "add", about }); fill?.(); });
    },
    /** Open record `id`'s form in its card's place; `fill` puts the record's values in. */
    edit: (id: string, fill?: () => void) => {
      if (now.current.open === "edit" && now.current.id === id) return;
      leave(() => { set({ open: "edit", id }); fill?.(); });
    },
    /** Open a form under the card of the records `of`. */
    openUnder: (of: readonly string[], what: U) => leave(() => set({ open: "under", of, what })),
    /** Close the form (saved or cancelled): an answer, nothing asked. */
    close,
    /** `act`, which takes the open form away: asked first while something is typed in it, then the form closes and
     *  `act` runs. */
    leave,
    /** The open form as a list's pages and fold see it; `records`: those a row draws. */
    inRow: <T,>(records: (row: T) => readonly string[]): RowForm<T> => ({ holds: (row) => records(row).some(holds), leave }),
    /** The place of the form open under the card that draws `records`, right after it; nothing when it is another's. */
    placeUnder: (records: readonly string[]): ReactNode =>
      (underCardOf !== null && host && records.includes(underCardOf) ? <FormSlot host={host} under /> : null),
    /** The form open under a card, drawn once by the tab, above its lists: it appears under its card (`placeUnder`). */
    drawnUnder: (form: (what: U) => ReactNode): ReactNode =>
      (under && host ? <><FormHome host={host} />{createPortal(form(under.what), host)}</> : null),
    /** Record `id` as the list draws it: the place of its form (`drawn`) while it is edited, else its card. */
    inPlace: (id: string, card: ReactNode): ReactNode => (editing === id && host ? <FormSlot key={id} host={host} /> : card),
    /** The edited record's form, drawn once by the tab, beside its lists: it appears in its card's place. */
    drawn: (form: (id: string) => ReactNode): ReactNode => (editing !== null && host ? createPortal(form(editing), host, editing) : null),
  };
}

export type ListEditor<U = never> = ReturnType<typeof useListEditor<U>>;
