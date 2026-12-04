// src/components/messages/TalkButton.tsx
// Hold to talk to VESTA (ticket 23 of "One inbox"), ONE button for both places it is pressed (architecture review R,
// 2026-10-29): the top bar's, left of the robot (a TAP opens the conversation, as it always has), and the one in the
// conversation's own box. What a press does is the page's one session (messages/talk); this hands it the pointer and
// draws it. ⚠️ THE ORB (owner, 2026-10-29: "an orb while VESTA listens, as Cornelius does … from an already open
// conversation, not the whole orb again"): a hold from the top bar puts the big orb over the screen until the finger
// lifts, then the conversation shows; a hold in the conversation lights this button's own small orb. ⚠️ THE MICROPHONE
// ONLY WHERE THE PAGE CAN RECORD (spec story 49): an http page, or a browser with no microphone, keeps the speech
// bubble on the top bar (tap only) and no button in the conversation, so nothing on screen is dead.

import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Ban, MessageCircle, Mic } from "lucide-react";
import { useConversation } from "@/messages/ConversationContext";
import type { TalkPlace } from "@/messages/talk";
import Button from "@/components/common/Button";
import VoiceOrb from "./VoiceOrb";

/** What the button says (its title, for a reader too) in each phase of its own press. */
const SAYS = {
  listening: "VESTA is listening: let go to send",
  sending: "Sending your question to VESTA",
} as const;

export default function TalkButton({ place, onOpen, onTap, className, idle, caption, children }: {
  place: TalkPlace;
  /** Shows the conversation (after a hold, and for a tap of the top bar's button). */
  onOpen: () => void;
  /** A tap, the finger lifted before the hold: the top bar opens the conversation; the conversation's box says how. */
  onTap: () => void;
  /** Where it sits (the top bar's own place class), never how it looks: its place draws it (the top bar's plate, a
   *  window's button in the conversation, a row of the phone's menu). */
  className?: string;
  /** What the button says while nothing is pressed. */
  idle: string;
  /** The word under its icon (the top bar's captions for the Guest profile, as every other top-bar button). */
  caption?: string;
  /** Drawn beside the icon (the conversation's button names itself). */
  children?: ReactNode;
}) {
  // the phone's menu row (owner, 2026-10-29: "when i long press on the Ask VESTA line on my mobile phone, the orb is not
  // displayed"): the same button, drawn as the menu's other rows (their glyph, their size)
  const menu = place === "menu";
  const { talker, talk, ready } = useConversation();
  // a question sending is the page's (both buttons say so: neither takes a press then); listening, the held button's
  const phase = talk.phase === "sending" || talk.place === place ? talk.phase : "idle";
  // ⚠️ THE BUTTON SAYS WHAT IS NOT WORKING, BEFORE THE PRESS (owner, 2026-12-04: "a graceful 🚫 icon over it with
  // description in the tooltip … and update it when the service becomes available again"): the VESTA Agent says what
  // stops a question now (the speech-to-text or the voice not running, the AI not answering), and the button wears the
  // mark and says each one. It still opens the conversation: what does work (typing, an answer in words) stays usable.
  // ⚠️ ONLY WHAT STOPS TALKING (askReadiness, architecture review 2026-12-05): the villa's voice down leaves talking
  // working (the answer comes as text), so no mark for it; what does stop it, a hold no longer records: the conversation
  // opens instead, where the reasons are written (a tablet shows no tip)
  const stopped = ready.talk.length > 0;
  const label = phase === "idle" ? (stopped ? `${idle}. ${ready.talk.join(" ")}` : idle) : SAYS[phase];
  // ⚠️ THE BIG ORB IS THE HELD BUTTON'S, not every button of its place (2026-10-31): the top bar draws "bar" twice (the
  // roomy screen's, hidden on a phone, and the phone's beside its gear), and both drew the orb over the screen.
  const [pressed, setPressed] = useState(false);
  return (
    <>
      <Button
        on={place === "bar" ? "map" : menu ? "menu" : undefined} role={menu ? "menuitem" : undefined}
        className={`${className ? `${className} ` : ""}talk-btn${phase !== "idle" ? ` talk-${phase}` : ""}${stopped ? " talk-blocked" : ""}`}
        tip={label} label={label} caption={caption}
        // the icon in Button's own slot, so a caption comes under it as under every other top-bar icon
        icon={(
          <span className={menu ? "hud-menu-glyph" : "talk-btn-glyph"}>
            {talker && <Mic size={menu ? 18 : place === "bar" ? 24 : 16} aria-hidden />}
            {!talker && <MessageCircle size={menu ? 18 : 24} aria-hidden />}
            {stopped && <Ban className="talk-btn-ban" size={menu ? 10 : place === "bar" ? 13 : 9} aria-hidden />}
          </span>
        )}
        onPointerDown={(e) => {
          // a finger that slides off while talking still sends on release
          if (talker && !stopped && e.button === 0 && talker.down(place, onOpen)) {
            setPressed(true);
            e.currentTarget.setPointerCapture?.(e.pointerId);
          }
        }}
        onPointerUp={() => { setPressed(false); talker?.up(); }}
        onPointerCancel={() => { setPressed(false); talker?.interrupted(); }}
        onContextMenu={(e) => { if (talker) e.preventDefault(); }}
        // the session says whether this click is a tap (never after a hold, nor a press refused while sending)
        onClick={() => {
          if (stopped) { if (place !== "thread") onOpen(); return; }
          if (!talker || talker.clicked()) onTap();
        }}
      >
        {place === "thread" && phase === "listening" && <VoiceOrb size="small" />}
        {children}
      </Button>
      {place !== "thread" && phase === "listening" && pressed && <ListeningOverScreen />}
    </>
  );
}

/** The big orb over the whole screen, above every window, while a hold from the top bar or the phone's menu listens. */
function ListeningOverScreen() {
  return createPortal(
    <div className="talk-orb-overlay" role="status" aria-live="assertive">
      <VoiceOrb size="full" />
      <p className="talk-orb-says">VESTA is listening</p>
      <p className="talk-orb-hint">Let go to send</p>
    </div>, document.body);
}
