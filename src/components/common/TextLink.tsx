// src/components/common/TextLink.tsx
// THE words that open where a case's card lives, in the line that says them (.fm-text-link, 07-facility.css): Open
// issues' "2 maintenance tasks late" and a ticket's link line, the "in the Tickets tab" of its empty line, a device
// window's ticket and late task lines, a readiness check's "faults" and "tickets".
//
// ⚠️ IT WAS WRITTEN BY HAND IN FOUR PLACES (architecture review, 2026-12-14, item 6; the rules: "controls that do the same
// job look the same and are one definition"). `onGo`: where it lands, the caller's move (screen "land", from
// messagesModel.caseHome, or a tab); absent (a profile without that place), its words alone.

import type { ReactNode } from "react";

export default function TextLink({ onGo, children }: { onGo?: () => void; children: ReactNode }) {
  return onGo ? <button type="button" className="fm-text-link" onClick={onGo}>{children}</button> : <>{children}</>;
}
