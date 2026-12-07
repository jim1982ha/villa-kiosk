// src/hooks/useIssueLink.ts
// The alert a link asks for (utils/issueLink): read from the address VESTA UI opened at, and from every link the
// installed app is handed while it is already open (the browser's launch queue: manifest `launch_handler`
// focus-existing, Chromium only), then dropped from the address. Handed on once a profile is signed in: a link
// opened before the sign-in opens its card after it.

import { useEffect, useState } from "react";
import { issueAsked, withoutIssueAsked } from "@/utils/issueLink";

/** The launch queue Chromium gives an installed app (not in TypeScript's DOM types yet). */
interface LaunchQueue { setConsumer(consumer: (params: { targetURL?: string }) => void): void }

/** One ask: the alert's number, and when it was asked (a second link to the same alert is a new ask). */
export interface IssueAsk { number: number; asked: number }

/** Each alert a link asks for, handed to `onAsk` once `ready` (a profile signed in). */
export function useIssueLink(ready: boolean, onAsk: (ask: IssueAsk) => void): void {
  const [opening] = useState(() => (typeof location === "undefined" ? "" : location.href));
  const [pending, setPending] = useState<IssueAsk | null>(() => {
    const n = issueAsked(opening);
    return n === null ? null : { number: n, asked: Date.now() };
  });
  useEffect(() => {
    // the address no longer asks: a reload, or Back to it, opens VESTA UI plainly
    const clean = withoutIssueAsked(location.href);
    if (clean !== location.href) history.replaceState(history.state, "", clean);
    const queue = (window as unknown as { launchQueue?: LaunchQueue }).launchQueue;
    let first = true;
    queue?.setConsumer(({ targetURL }) => {
      // the opening's own launch comes here too: it was read from the address already
      const again = first && targetURL === opening;
      first = false;
      const n = targetURL && !again ? issueAsked(targetURL) : null;
      if (n !== null) setPending({ number: n, asked: Date.now() });
    });
  }, [opening]);
  useEffect(() => {
    if (!ready || !pending) return;
    onAsk(pending);
    setPending(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per ask
  }, [ready, pending]);
}
