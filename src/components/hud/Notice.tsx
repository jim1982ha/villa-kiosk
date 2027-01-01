// src/components/hud/Notice.tsx
// THE notice of the villa view — every message that appears over the villa: the connection lost, a sensor triggered,
// a tap that failed, a floor-plan sync problem, a new version ready. One shape, one place, one set of colours.
//
// ⚠️ FIVE NOTICES, FIVE LOOKS (owner, 2026-10-18: "make sure all the notification appears formatted the same way …
// it shall call the same piece of code"): the connection banner was an amber pill at 60 px, the update banner an
// accent pill hard-placed 48 px under it, the motion notice a grey-bordered panel pill at 64 px over both, a failed
// tap red text in a red ring, the floor-plan sync problem a square red box at the bottom. Each notice now says only
// WHAT it is (`tone`, its words, what a tap does); NoticeStack places them, one column under the top bar.
//
// The tone is a meaning of "Map colours & keys" (utils/stateColors STATUS_COLOR, the legend's own swatches), never a
// colour of the notice's own: contact lost = unavailable, a sensor triggered = active, a problem = the amber of "needs
// attention" (`alert`). `error` — the app's own failure (a save that did not happen, the model not refreshed) — is amber
// too: every problem is (owner, 2026-11-22, colour code rule 2: red means only "at rest"; until then it was the app's own
// red, 2026-11-15). `info` — news that is no device's
// state (a new version, a floor not modelled) — is the VESTA accent.
// An alert's notice wears its card's strip colour (a StripTone: the strips' one table, 07-facility.css .strip-*).
//
// ⚠️ EVERY NOTICE SAYS HOW IT LEAVES, AND THIS PIECE RUNS ITS CLOCK (owner, 2026-10-29: the notices' time
// "consistently and centrally defined … once the timer expires the pill shall disappear"; architecture review,
// 2026-12-06): the room's strip, a problem, an announcement and "Saved" each started a timer of their own, so a new
// notice could be born without one (the room's strip was, until its fix the same day). `leaves` is required: the
// build refuses a notice that does not say it. Its ✕ and its clock close through one path, telling the caller once.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import IconButton from "@/components/common/IconButton";
import { STATUS_COLOR } from "@/utils/stateColors";
import type { StripTone } from "@/components/fm/RecordCard";
import { ANNOUNCEMENT_NOTICE_MS, SHORT_NOTICE_MS } from "@/messages/announcements";

export type NoticeTone = "detected" | "unavailable" | "alert" | "error" | "info";

const TONE: Record<NoticeTone, string> = {
  detected: STATUS_COLOR.detected,
  unavailable: STATUS_COLOR.unavailable,
  alert: STATUS_COLOR.warn,
  error: STATUS_COLOR.warn,
  info: "var(--accent)",
};

/** The id of the one column every notice of the villa view is drawn into (NoticeStack). */
const NOTICE_STACK_ID = "vesta-notices";

/** How a notice leaves: every notice says it (the times are defined once, messages/announcements). */
export type NoticeLeaves =
  /** goes after the notices' one time (ANNOUNCEMENT_NOTICE_MS), or at its ✕ */
  | "passes"
  /** a short confirmation ("Motion detected · Kitchen", "Saved"): goes after SHORT_NOTICE_MS, or at its ✕ */
  | "short"
  /** stays until its ✕, or until its caller knows it is over (a save the server refused) */
  | "untilClosed"
  /** says a state while it lasts (the connection lost, "Nothing is on right now"): no ✕, no clock; its caller removes it */
  | "lasts"
  /** IS a button (a new version: tap to reload): no ✕ (a button in a button), no clock */
  | "tapped";

/** How long a notice that leaves by itself stays; null: it has no clock. Pure (tests/oracles/notice_clock.mjs). */
export function noticeTime(leaves: NoticeLeaves): number | null {
  return leaves === "passes" ? ANNOUNCEMENT_NOTICE_MS : leaves === "short" ? SHORT_NOTICE_MS : null;
}

/** A notice's clock: tells `gone` once its time (noticeTime) has run. Returns `hold`: while held (a finger or the mouse
 *  on the notice) the clock stops, and it runs on with the time that was left, so a notice never goes from under the
 *  hand reading or pressing it. Restarted by mounting anew (a caller keys a new notice). */
export function useNoticeClock(leaves: NoticeLeaves, gone: () => void): (held: boolean) => void {
  const ms = noticeTime(leaves);
  const tell = useRef(gone);
  tell.current = gone;
  const left = useRef(ms ?? 0);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (ms === null || held) return;
    const started = Date.now();
    const t = setTimeout(() => tell.current(), left.current);
    return () => {
      clearTimeout(t);
      left.current = Math.max(0, left.current - (Date.now() - started));
    };
  }, [ms, held]);
  return setHeld;
}

interface NoticeCommon {
  /** What it is; a card's strip tone for the notice of an alert (its card's head: AnnouncementNotice). */
  tone: NoticeTone | StripTone;
  icon: ReactNode;
  children: ReactNode;
  /** Told once when it goes: its ✕ or its time, whichever comes first (it also hides itself). */
  onGone?: () => void;
  /** "alert" interrupts a screen reader (a failure); "status" waits its turn. */
  role?: "status" | "alert";
  /** Hidden while the fullscreen camera is open: the villa's own news never covers the live picture. */
  belowCamera?: boolean;
  /** Its buttons on its first line (a room's strip): the ✕ takes its own place at that line's end, never over a button. */
  inline?: boolean;
}
/** `leaves` (required): how it goes; only a notice that IS a button has `onTap`, and it says so. */
type NoticeProps = NoticeCommon & (
  | { leaves: "tapped"; onTap: () => void }
  | { leaves: Exclude<NoticeLeaves, "tapped">; onTap?: never }
);

/** One notice, drawn — pure (a check draws it).
 *  ⚠️ EVERY NOTICE HAS ITS ✕ (owner, 2026-10-30: "I don't see the close X icon on the right of this notification …
 *  add consistently to all notification, so clicking on it will close it before the 10sec"): only a notice offering a
 *  button carried one. Every notice that passes by itself closes at its ✕; not the one that IS a button (a new version:
 *  tap to reload — a ✕ inside it would be a button in a button) nor a banner that `lasts` while its state does. */
export function NoticeView({ tone, icon, children, leaves, onTap, onGone, role = "status", belowCamera, inline }: NoticeProps) {
  const [closed, setClosed] = useState(false);
  const told = useRef(false);
  const close = () => {
    if (told.current) return;
    told.current = true;
    setClosed(true);
    onGone?.();
  };
  const hold = useNoticeClock(leaves, close);
  if (closed) return null;
  const closable = leaves !== "tapped" && leaves !== "lasts";
  const own = tone in TONE ? TONE[tone as NoticeTone] : null;
  const className = `vesta-notice${own ? "" : ` strip-${tone}`}${onTap ? " tappable" : ""}${belowCamera ? " below-camera" : ""}${closable ? " closable" : ""}${inline ? " inline" : ""}`;
  const style = { "--tone": own ?? "var(--strip)" } as React.CSSProperties;
  const inner = (
    <>
      {icon}
      <span className="vesta-notice-text">{children}</span>
      {closable && (
        <span className="vesta-notice-close">
          <IconButton small label="Dismiss" onClick={(e) => { e.stopPropagation(); close(); }}>
            <X size={16} />
          </IconButton>
        </span>
      )}
    </>
  );
  // a finger or the mouse on it holds its clock
  const held = { onPointerEnter: () => hold(true), onPointerLeave: () => hold(false) };
  return onTap
    ? <button type="button" className={className} style={style} data-tone={tone} onClick={onTap} aria-live="polite">{inner}</button>
    : <div className={className} style={style} data-tone={tone} role={role} aria-live={role === "alert" ? "assertive" : "polite"} {...held}>{inner}</div>;
}

/** A notice, in the villa view's one column — wherever the code raising it sits (the 3D canvas raises its own). */
export default function Notice(props: NoticeProps) {
  const stack = typeof document !== "undefined" ? document.getElementById(NOTICE_STACK_ID) : null;
  return stack ? createPortal(<NoticeView {...props} />, stack) : <NoticeView {...props} />;
}

/** The column every notice is drawn into, under the top bar: one place, stacked, never overlapping. `children`: the
 *  villa view's own notices; a notice raised elsewhere joins it (Notice). */
export function NoticeStack({ children }: { children?: ReactNode }) {
  return <div id={NOTICE_STACK_ID} className="notice-stack">{children}</div>;
}
