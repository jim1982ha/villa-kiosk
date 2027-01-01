// src/components/hud/AppNotice.tsx
// A passing notice of the villa view — "Motion detected · Kitchen", "Floor 3 isn't modelled yet" — gone after the
// short time (Notice "short"). Drawn as every notice is (Notice): its tone says what it is, from the map's own colours.

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Activity, Info } from "lucide-react";
import { useHASelect } from "@/ha/HAStateStore";
import { failedCommandLine } from "@/ha/serviceOutcome";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { NoticeView, type NoticeTone } from "./Notice";

/** What to say, and what it is: a sensor triggered ("detected"), plain news ("info"), or something that did NOT happen
 *  ("alert": a number that was none, a delete that failed, a command a device did not take), drawn with every such
 *  line (ProblemNotices). */
export interface AppNoticeMessage { text: string; tone: Extract<NoticeTone, "detected" | "info" | "alert"> }

/** Raise a notice from anywhere under the villa view — a window's Save or Cancel says what it did (owner,
 *  2026-10-20). ⚠️ THROWS OUTSIDE THE VILLA PAGE (architecture review round 3, 2026-12-06): it said nothing there, so
 *  a window drawn where no notice is shown lost its "Saved" silently. */
export const AppNoticeContext = createContext<((message: AppNoticeMessage) => void) | null>(null);
export function useAppNotice(): (message: AppNoticeMessage) => void {
  const raise = useContext(AppNoticeContext);
  if (!raise) throw new Error("useAppNotice must be used within the villa page's notices (pages/Dashboard)");
  return raise;
}

/** The villa view's raised notices: the passing one (the latest replaces the one before), and what did not happen,
 *  each line once. ⚠️ NEWS NEVER REPLACES A PROBLEM: "Saved" follows a number that was not taken within the same
 *  second, and would be the only thing read. */
export function useRaisedNotices() {
  const [passing, setPassing] = useState<AppNoticeMessage | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const raise = useCallback((m: AppNoticeMessage) => {
    if (m.tone === "alert") setProblems((said) => (said.includes(m.text) ? said : [...said, m.text]));
    else setPassing(m);
  }, []);
  const expire = useCallback(() => setPassing(null), []);
  const drop = useCallback((line: string) => setProblems((said) => said.filter((l) => l !== line)), []);
  // a passing notice taken back by whoever raised it, while it is still the one passing (what it said is now said by
  // another notice: Dashboard's motion under an alert's)
  const withdraw = useCallback((m: AppNoticeMessage) => setPassing((p) => (p === m ? null : p)), []);
  return { passing, problems, raise, expire, drop, withdraw };
}

/** A command that failed, raised as what did not happen, naming its device (serviceOutcome.failedCommandLine).
 *  ⚠️ IT HAD A NOTICE OF ITS OWN (UI scan, 2026-11-10): the socket's words ("Not connected") for four seconds, naming
 *  no device. Every control fires its command without waiting for it, so this is the one place a failed press is
 *  said, wherever it was made. */
export function useFailedCommandNotice(raise: (message: AppNoticeMessage) => void) {
  const serviceError = useHASelect((s) => s.serviceError);
  const label = useEntityLabel();
  useEffect(() => {
    if (serviceError) raise({ text: failedCommandLine(serviceError.error, serviceError.entityIds.map(label)), tone: "alert" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per failure, not per change of a name
  }, [serviceError]);
}

/** Each message raised, its own number: a new one (the same words again included) is a new notice, its own time. */
const numbers = new WeakMap<AppNoticeMessage, number>();
let raisedCount = 0;
const numberOf = (m: AppNoticeMessage): number => {
  if (!numbers.has(m)) numbers.set(m, ++raisedCount);
  return numbers.get(m)!;
};

export default function AppNotice({ message, onExpire }: { message: AppNoticeMessage | null; onExpire: () => void }) {
  if (!message || message.tone === "alert") return null;
  // a sensor's notice belongs to the villa map: never over the fullscreen camera's live picture
  return (
    <NoticeView key={numberOf(message)} tone={message.tone} icon={message.tone === "detected" ? <Activity size={16} /> : <Info size={16} />}
      leaves="short" onGone={onExpire} belowCamera={message.tone === "detected"}>
      {message.text}
    </NoticeView>
  );
}
