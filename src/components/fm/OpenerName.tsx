// src/components/fm/OpenerName.tsx
// "Who opened it" in an Edit ticket form, once its header's pill was held and the superadmin code given (FaultForm): the
// box every name is typed in (WorkerName).

import { WHO_OPENED } from "@/fm/faultNotes";
import WorkerName from "./WorkerName";

export default function OpenerName({ typed, setTyped }: { typed: string; setTyped: (name: string) => void }) {
  return (
    <div className="named-field">
      <span>{WHO_OPENED}</span>
      <WorkerName value={typed} onChange={setTyped} autoFocus />
    </div>
  );
}
