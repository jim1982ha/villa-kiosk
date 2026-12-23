// src/components/hud/ConnectionBanner.tsx
// A persistent, unmissable notice while the Home Assistant socket is down.
//
// The problem this fixes: the ONLY connection indicator was a small coloured
// dot in the top bar's brand chip, and that dot is deliberately display:none
// below 640px (it was colliding with the category row — a real layout fix,
// not something to undo). So on a phone, and on the wall tablet in portrait,
// a dropped connection was completely invisible. Every control still looked
// live, every tap still did nothing, and the only feedback was a service-call
// toast that may not even fire — a dead socket often fails silently rather
// than erroring. The user's reasonable conclusion is "this app is broken".
//
// Deliberately a BANNER, not a disabled state on every control:
//   * Disabling ~40 scattered controls would need every one of them to learn
//     about connection state, and would still leave the user without an
//     explanation for why everything went grey.
//   * A reconnect here is usually seconds (HAWebSocket retries on its own),
//     so hard-disabling would flicker the whole UI on a brief blip.
//   * One banner states the cause once, in words, and disappears by itself.
// The controls stay tappable on purpose: a queued tap that lands right as the
// socket returns is better than a control the user couldn't press at all.
//
// On FIRST load it waits longer (OPENING_GRACE_MS) and says the villa's system cannot be reached: a cold start
// connects behind the loading screen, and a "disconnected" banner over it would read as a failure when nothing has
// gone wrong yet.
// ⚠️ IT SAID NOTHING AT ALL BEFORE THE FIRST CONNECTION (owner, 2026-12-06): a VESTA UI opened while the villa's
// system was down showed a loading screen or an empty villa, forever, with no word of why.

import { useEffect, useRef, useState } from "react";
import { WifiOff } from "lucide-react";
import { useHASelect } from "@/ha/HAStateStore";
import { useVillaModel } from "@/config/VillaModel";
import { NoticeView } from "./Notice";

/** Grace period before saying anything. A socket that drops and recovers
 *  within a second or two (a phone waking, a brief AP roam) should not flash
 *  an alarming banner — this is the difference between an indicator that
 *  informs and one that cries wolf. */
const GRACE_MS = 2500;
/** How long an opening may take to reach the villa's system before the notice says it cannot. Counted once from the
 *  page's start, not restarted by each retry: the socket's retries flip its state every few seconds. */
const OPENING_GRACE_MS = 10_000;

export default function ConnectionBanner() {
  const connection = useHASelect((s) => s.connection);
  const { villaRead } = useVillaModel();
  // the page's opening wait over (OPENING_GRACE_MS), for the notice below
  const [late, setLate] = useState(false);
  // "opening": never reached since the page opened; "dropped": a connection that was established is gone.
  const [show, setShow] = useState<false | "opening" | "dropped">(false);
  const everConnected = useRef(false);

  useEffect(() => {
    if (connection === "connected") {
      everConnected.current = true;
      setShow(false);
      return;
    }
    if (!everConnected.current) return; // the opening's own wait, below
    const t = setTimeout(() => setShow("dropped"), GRACE_MS);
    return () => clearTimeout(t);
  }, [connection]);

  useEffect(() => {
    const t = setTimeout(() => { setLate(true); if (!everConnected.current) setShow("opening"); }, OPENING_GRACE_MS);
    return () => clearTimeout(t);
  }, []);

  // ⚠️ REACHED, NOT YET READ (owner, 2026-12-11: a friend's iPhone on 4G): the villa's devices are read again until
  // they come (entityStore.onConnected), and meanwhile the bars wait for them; this says why, past the opening's wait.
  if (!show && late && connection === "connected" && !villaRead) {
    return (
      <NoticeView tone="unavailable" icon={<WifiOff size={16} />} leaves="lasts">
        Reading the villa&rsquo;s devices, slow connection…
      </NoticeView>
    );
  }
  if (!show) return null;

  // Two phrasings, picked by width (same -full/-short idiom the settings labels use): the long one wrapped to FIVE
  // lines on a phone, turning a status pill into a slab covering a third of the villa. The short one says the only
  // thing that has to fit: it is reconnecting, so nothing will respond yet. Drawn as every notice is (Notice), in the
  // map's "contact lost" amber.
  if (show === "opening") {
    return (
      <NoticeView tone="unavailable" icon={<WifiOff size={16} />} leaves="lasts">
        Can&rsquo;t reach the villa&rsquo;s system, retrying…
      </NoticeView>
    );
  }
  return (
    <NoticeView tone="unavailable" icon={<WifiOff size={16} />} leaves="lasts">
      <span className="conn-banner-full">
        Disconnected, reconnecting…
        {" "}
        <span className="muted">Controls won&rsquo;t respond until this clears.</span>
      </span>
      <span className="conn-banner-short">Reconnecting to the villa…</span>
    </NoticeView>
  );
}
