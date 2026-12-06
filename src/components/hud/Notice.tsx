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
// too: every problem is (owner, 2026-11-22, colour code rule 2: red means only "in use"; until then it was the app's own
// red, 2026-11-15). `info` — news that is no device's
// state (a new version, a floor not modelled) — is the VESTA accent.
// An alert's notice wears its card's strip colour (a StripTone: the strips' one table, 07-facility.css .strip-*).

import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import IconButton from "@/components/common/IconButton";
import { STATUS_COLOR } from "@/utils/stateColors";
import type { StripTone } from "@/components/fm/RecordCard";

export type NoticeTone = "active" | "unavailable" | "alert" | "error" | "info";

const TONE: Record<NoticeTone, string> = {
  active: STATUS_COLOR.active,
  unavailable: STATUS_COLOR.unavailable,
  alert: STATUS_COLOR.warn,
  error: STATUS_COLOR.warn,
  info: "var(--accent)",
};

/** The id of the one column every notice of the villa view is drawn into (NoticeStack). */
const NOTICE_STACK_ID = "vesta-notices";

interface NoticeProps {
  /** What it is; a card's strip tone for the notice of an alert (its card's head: AnnouncementNotice). */
  tone: NoticeTone | StripTone;
  icon: ReactNode;
  children: ReactNode;
  /** The whole notice is the button (a new version: tap to reload). */
  onTap?: () => void;
  /** Told when its ✕ is pressed (the notice also hides itself). */
  onDismiss?: () => void;
  /** No ✕: a banner that says a state while it lasts (the connection lost), gone by itself once it is over. */
  stays?: boolean;
  /** "alert" interrupts a screen reader (a failure); "status" waits its turn. */
  role?: "status" | "alert";
  /** Hidden while the fullscreen camera is open: the villa's own news never covers the live picture. */
  belowCamera?: boolean;
  /** Its buttons on its first line (a room's strip): the ✕ takes its own place at that line's end, never over a button. */
  inline?: boolean;
}

/** One notice, drawn — pure (a check draws it).
 *  ⚠️ EVERY NOTICE HAS ITS ✕ (owner, 2026-10-30: "I don't see the close X icon on the right of this notification …
 *  add consistently to all notification, so clicking on it will close it before the 10sec"): only a notice offering a
 *  button carried one. Every notice that passes by itself closes at its ✕; not the one that IS a button (a new version:
 *  tap to reload — a ✕ inside it would be a button in a button) nor a banner that `stays` while its state lasts. */
export function NoticeView({ tone, icon, children, onTap, onDismiss, role = "status", belowCamera, stays, inline }: NoticeProps) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  const closable = !onTap && !stays;
  const own = tone in TONE ? TONE[tone as NoticeTone] : null;
  const className = `vesta-notice${own ? "" : ` strip-${tone}`}${onTap ? " tappable" : ""}${belowCamera ? " below-camera" : ""}${closable ? " closable" : ""}${inline ? " inline" : ""}`;
  const style = { "--tone": own ?? "var(--strip)" } as React.CSSProperties;
  const inner = (
    <>
      {icon}
      <span className="vesta-notice-text">{children}</span>
      {closable && (
        <span className="vesta-notice-close">
          <IconButton small label="Dismiss" onClick={(e) => { e.stopPropagation(); setClosed(true); onDismiss?.(); }}>
            <X size={16} />
          </IconButton>
        </span>
      )}
    </>
  );
  return onTap
    ? <button type="button" className={className} style={style} data-tone={tone} onClick={onTap} aria-live="polite">{inner}</button>
    : <div className={className} style={style} data-tone={tone} role={role} aria-live={role === "alert" ? "assertive" : "polite"}>{inner}</div>;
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
