// src/components/fm/OpenerName.tsx
// "Who opened it": asked as a ticket is opened from scratch, and in an Edit ticket form once its header's pill was held
// and the superadmin code given (FaultForm). The box every name is typed in (WorkerName).

import { WHO_OPENED } from "@/fm/faultNotes";
import WorkerName from "./WorkerName";

export default function OpenerName({ typed, setTyped, optional = false }: {
  typed: string; setTyped: (name: string) => void;
  /** Asked as a ticket is opened: said optional, the focus not taken. */
  optional?: boolean;
}) {
  return (
    <div className="named-field">
      <span>{WHO_OPENED}{optional && " (Optional)"}</span>
      <WorkerName value={typed} onChange={setTyped} autoFocus={!optional} />
    </div>
  );
}
