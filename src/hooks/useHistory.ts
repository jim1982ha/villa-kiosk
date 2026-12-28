// src/hooks/useHistory.ts
// "Fetch this history, and say where the request stands" — the one effect
// every panel's chart used to write out by hand: a `cancelled` guard, a
// `loading` flag, and a `.catch(() => {})` that turned a FAILED request into
// the same empty array as a sensor with no history. Seven copies, and the one
// in the Weather window drew the failure as "No rain, 0.0 mm".
//
// ⚠️ KEYED BY A STRING THAT SAYS WHAT IS BEING FETCHED — the ids and the range —
// never by an object. The bar's weather station was a NEW object on every state
// push anywhere in the villa, so a fetch keyed on it re-ran several times a
// second and cancelled itself: a 7-day chart never arrived (2.496.86).

import { useEffect, useRef, useState } from "react";
import type { HistoryStatus } from "@/utils/statisticsSeries";

export interface HistoryResult<T> {
  data: T;
  status: HistoryStatus;
  /** status === "loading" — the flag the charts' skeletons take. */
  loading: boolean;
}

/** The histories on screen that could not be read, each as its own "load again". */
const failedLoads = new Set<() => void>();
/** ⚠️ "TRY AGAIN" (LineChart.ChartEmpty; owner, 2026-12-28: a history that failed stayed so until another range was
 *  picked). Every failed one on screen is asked again: what fails one (the connection, the villa's system restarting)
 *  fails its neighbours, and no chart has to be handed its own way back. */
export function retryFailedHistories(): void {
  for (const again of [...failedLoads]) again();
}

/**
 * Run `load` whenever `key` changes; keep the last answer until the next one
 * lands (a failure clears it). `load` may give an answer early (its `early`):
 * shown at once, ready, until the whole one lands (a chart's line from the
 * figures, its outages from the detail after: historySource.loadHistory). `key === null` means "nothing to fetch": ready, with `initial`.
 * `load` is read from the latest render, so it may close over anything —
 * only `key` (and "Try again" after a failure) decides when it runs.
 */
export function useHistory<T>(key: string | null, load: (early: (first: T) => void) => Promise<T>, initial: T): HistoryResult<T> {
  const [data, setData] = useState<T>(initial);
  const [status, setStatus] = useState<HistoryStatus>(key === null ? "ready" : "loading");
  /** Counts the retries asked: a new one runs the load again. */
  const [attempt, setAttempt] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const initialRef = useRef(initial);
  useEffect(() => {
    if (key === null) { setData(initialRef.current); setStatus("ready"); return; }
    let cancelled = false;
    const again = () => setAttempt((n) => n + 1);
    setStatus("loading");
    loadRef.current((first) => { if (!cancelled) { setData(first); setStatus("ready"); } })
      .then((d) => { if (!cancelled) { setData(d); setStatus("ready"); } })
      // The previous answer was for another key (another range): showing it
      // under this one's heading would be a chart of the wrong week.
      .catch(() => { if (!cancelled) { setData(initialRef.current); setStatus("failed"); failedLoads.add(again); } });
    return () => { cancelled = true; failedLoads.delete(again); };
  }, [key, attempt]);
  return { data, status, loading: status === "loading" };
}
