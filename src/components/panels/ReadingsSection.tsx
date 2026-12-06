// src/components/panels/ReadingsSection.tsx
// ⚠️ ONE LOOK FOR A DEVICE WINDOW'S LISTS (owner, 2026-12-06: "make sure this section is styled exactly the same as
// 'Also on this device' (fully reuse code, to comply with DRY)"): a section title, then rows of a label and its value,
// the first few, then "Show all" (common/TruncatedList). "Also on this device" (DeviceReadings) and a lock's
// "Unlocked today" (LockPanel) are each this one piece.

import { ChevronRight } from "lucide-react";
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
export default function ReadingsSection({ title, rows, noun, resetOn, empty, emptyTone }: {
  title: string; rows: readonly ReadingsRow[]; noun: string; resetOn?: string; empty?: string;
  /** "warn": `empty` says the app could not read the list (amber, as every error of the app's own). */
  emptyTone?: "warn";
}) {
  const list = useTruncated([...rows], undefined, resetOn);
  if (rows.length === 0 && !empty) return null;
  return (
    <div className="panel-readings">
      <div className="section-title">{title}</div>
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
