// src/hooks/useStateSince.ts
// "Since when?" for a line on screen: when each entity's CURRENT state began, read from its recorded history (the
// history source the charts use — historySource.stateSince), never from `last_changed`, which a restart rewrites
// (owner, 2026-10-20). Read again when one of their states really changes; meanwhile the last answer stands, with the
// live state over it (stateSinceNow).

import { useEffect, useMemo, useRef, useState } from "react";
import { useHA } from "@/ha/HAStateStore";
import { answerOnceRead, stateSinceAnswer, stateSinceRequests } from "@/ha/historySource";
import type { Since } from "@/config/presence";
import { useHistorySource } from "./useHistorySource";
import { Settling } from "@/utils/settling";

/** ⚠️ A FIGURE'S HISTORY AT MOST THIS OFTEN (owner, 2026-12-28: "check if there is any redundant checks"): a pump's power
 *  on a card had all the villa keeps of it read again at every reading, 19 times in seven minutes, 5.4 MB. Between two
 *  reads its new value is told by the live entity (stateSinceNow), as a change the recorder has not written yet is. */
export const FIGURE_READ_MS = 5 * 60_000;
const isFigure = (state: string): boolean => state.trim() !== "" && Number.isFinite(Number(state));
/** What asks for the histories again: `words`, every state that is no figure, at once; `figures`, each with the moment
 *  it was reported (the same value again, after another, is a new one), as often as FIGURE_READ_MS. */
export function sinceAsks(ids: readonly string[], entities: Record<string, { state: string; last_changed?: string } | undefined>) {
  const words: string[] = [], figures: string[] = [];
  for (const id of ids) {
    const e = entities[id], fig = !!e && isFigure(e.state);
    words.push(fig ? "figure" : e?.state ?? "");
    if (fig) figures.push(`${id}=${e.state}@${e.last_changed ?? ""}`);
  }
  return { words: words.join(","), figures: figures.join(",") };
}

/** For each of `ids`: when its current state began — "loading" until the history is read, null when it cannot say.
 *  A device the villa's system no longer has: when it left it (historySource.lastRecorded, the time its window and
 *  VESTA say), its "state" being its absence. */
export function useStateSince(ids: readonly string[]): (id: string) => Since {
  const { entities } = useHA();
  const key = ids.join(",");
  const goneKey = ids.filter((id) => !entities[id]).join(",");
  const requests = useMemo(() => (key ? stateSinceRequests(key.split(","), goneKey ? goneKey.split(",") : []) : null), [key, goneKey]);
  // a real change of state reads again; a restart rewriting the same state does not need to
  const { words, figures } = sinceAsks(ids, entities);
  const settling = useRef<Settling | null>(null);
  settling.current ??= new Settling(FIGURE_READ_MS);
  const { held, wait } = settling.current.follow(figures, Date.now());
  const [again, due] = useState(0);
  const waiting = wait > 0;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one timer a stretch: the wait only shortens within it; a timer that fired early (`again`) is set anew
  useEffect(() => { if (!waiting) return; const t = setTimeout(() => due((n) => n + 1), wait + 20); return () => clearTimeout(t); }, [waiting, held, again]);
  const { data, status } = useHistorySource(requests, `${words}#${held}`);
  return (id) => {
    const s = answerOnceRead(stateSinceAnswer(data, id, entities[id]), status, null);
    return s && s !== "loading" ? { at: s.at, before: s.before } : s;
  };
}
