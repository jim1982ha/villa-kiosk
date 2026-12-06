// src/components/panels/ReadingsSection.tsx
// ⚠️ ONE LOOK FOR A DEVICE WINDOW'S LISTS (owner, 2026-12-06: "make sure this section is styled exactly the same as
// 'Also on this device' (fully reuse code, to comply with DRY)"): a section title, then rows of a label and its value,
// the first few, then "Show all" (common/TruncatedList). "Also on this device" (DeviceReadings) and a lock's
// "Unlocked today" (LockPanel) are each this one piece.

import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { FoldToggle } from "@/components/common/FoldedList";
import { withCount } from "@/utils/countBadge";
import { ShowAll, useTruncated } from "@/components/common/TruncatedList";

export interface ReadingsRow {
  key: string;
  label: string;
  value: string;
  /** Its value's status colour (.panel-reading-value.<tone>). */
  tone?: string;
  /** What a tap on it opens; without, the row is disabled. */
  onOpen?: () => void;
}

/** `resetOn`: what the list is about (the device): another one starts again at the first few. `empty`: the one row
 *  said when there is none; without it, no section at all. */
export default function ReadingsSection({ title, rows, noun, resetOn, empty, emptyTone, opened }: {
  title: string; rows: readonly ReadingsRow[]; noun: string; resetOn?: string; empty?: string;
  /** ⚠️ EVERY SECTION STARTS FOLDED (owner, 2026-12-06: "Unlocked today … collapsed by default", then "collapse by
   *  default the Also on this device … consistently everywhere"): its title with its count is the app's one "this opens
   *  more" (FoldToggle); it folds again for another device. `opened`: it is already the inside of an opener (the
   *  camera's "Also on this device" menu, its button the fold), so it shows its rows under a plain title. */
  opened?: boolean;
  /** "warn": `empty` says the app could not read the list (amber, as every error of the app's own). */
  emptyTone?: "warn";
}) {
  // ⚠️ OPENED, IT SHOWS ITS ROWS (owner, 2026-12-06: "remove the redundant Show all, 1 more unlock"): the fold is the
  // section's one "show more"; a folded section lists up to a page of ten before its own Show all
  const folded = !opened;
  const list = useTruncated([...rows], folded ? 10 : undefined, resetOn);
  const [open, setOpen] = useState(!folded);
  useEffect(() => { setOpen(!folded); }, [folded, resetOn]);
  if (rows.length === 0 && !empty) return null;
  if (!open) {
    return (
      <div className="panel-readings folded">
        <FoldToggle open={false} onToggle={() => setOpen(true)} className="section-title">{withCount(title, rows.length)}</FoldToggle>
      </div>
    );
  }
  return (
    <div className="panel-readings">
      {folded
        ? <FoldToggle open onToggle={() => setOpen(false)} className="section-title">{withCount(title, rows.length)}</FoldToggle>
        : <div className="section-title">{title}</div>}
      {/* a row that opens nothing is the same row, disabled (its words in the rows' size: a button's) */}
      {rows.length === 0 && (
        <button type="button" className="panel-reading-row" disabled>
          <span className={`panel-reading-label${emptyTone ? ` ${emptyTone}` : ""}`}>{empty}</span>
        </button>
      )}
      {list.visible.map((r) => (
        <button key={r.key} type="button" className="panel-reading-row" onClick={r.onOpen} disabled={!r.onOpen}>
          <span className="panel-reading-label" data-tip={r.label}>{r.label}</span>
          <span className={`panel-reading-value${r.tone ? ` ${r.tone}` : ""}`}>{r.value}</span>
          {r.onOpen && <ChevronRight size={16} aria-hidden />}
        </button>
      ))}
      <ShowAll list={list} noun={noun} />
    </div>
  );
}
