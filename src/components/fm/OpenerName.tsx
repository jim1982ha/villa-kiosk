// src/components/fm/OpenerName.tsx
// "Who opened it" under an Edit ticket form's Title: plain text a tap does nothing to; held, the superadmin code, then
// the box every name is typed in (WorkerName). The hold is every erasable row's (useLongPress), and like theirs it is
// not announced on screen.

import { useLongPress } from "@/hooks/useLongPress";
import { WHO_OPENED } from "@/fm/faultNotes";
import WorkerName from "./WorkerName";
import type { OpenerField } from "./useOpenerName";

export default function OpenerName({ shown, typed, setTyped, unlock }: OpenerField) {
  const { consumeClick: _click, ...hold } = useLongPress(unlock);
  return (
    <div className="named-field">
      <span>{WHO_OPENED}</span>
      {typed === null
        ? <div className="fm-locked-value fm-erasable" role="group" aria-label={`${WHO_OPENED}: ${shown}`} tabIndex={0} {...hold}
            onKeyDown={(e) => { if (e.key === " ") e.preventDefault(); hold.onKeyDown(e); }}>{shown}</div>
        : <WorkerName value={typed} onChange={setTyped} autoFocus />}
    </div>
  );
}
