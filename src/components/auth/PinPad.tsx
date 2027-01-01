// src/components/auth/PinPad.tsx
// Numeric passcode keypad. Pure input component: it collects digits and reports
// the complete code upward — WHO verifies it (server or env) is the caller's
// concern via the PinVerifier abstraction.
//
// Two callers with different rules share it rather than forking: the profile
// gate (4 digits, unlocks a session) and the superadmin elevation prompt (6
// digits, authorises one destructive write). Everything that differs between
// them — length, wording, the escape hatch offered after repeated failures —
// is a prop, so the keypad behaviour, lockout countdown and keyboard handling
// stay identical in both.

import { PIN_LENGTH } from "@/auth/pinShape";
import type { PinOutcome } from "@/auth/pinOutcome";
import { useCallback, useEffect, useRef, useState } from "react";
import { useInterval } from "@/hooks/useInterval";
import { fmtDuration } from "@/components/panels/chartUtils";
import { ChevronLeft, Delete } from "lucide-react";
import ProblemLine from "@/components/common/ProblemLine";
import SignInAgain from "./SignInAgain";
import Button from "@/components/common/Button";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

interface Props {
  /** Display name of the profile being unlocked. */
  roleLabel: string;
  /** What the attempt came to (auth/pinOutcome) — never throws. */
  onSubmit: (pin: string) => Promise<PinOutcome>;
  onAccepted: () => void;
  onBack: () => void;
  /** Digits to collect before submitting. Default 4. */
  length?: number;
  /** Text of the back button. Default "Profiles". */
  backLabel?: string;
  /** Line under the title, replacing the default "Enter the N-digit passcode". */
  subtitle?: string;
  /** Shown after two wrong attempts, in place of the default guidance. */
  helpText?: string;
}

export default function PinPad({
  roleLabel, onSubmit, onAccepted, onBack,
  length = PIN_LENGTH, backLabel = "Profiles", subtitle, helpText,
}: Props) {
  const PIN_LENGTH = length;
  const [digits, setDigits] = useState("");
  // ⚠️ THE DIGITS ARE READ FROM HERE, NOT FROM A STATE UPDATER: StrictMode runs an updater twice, and the submit made
  // inside one sent the code twice in development (two tries toward the lockout). Every setDigits sets this first.
  const digitsRef = useRef("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // the remote access sign-in expired: said with its button, not as "couldn't reach" (auth/remoteSignIn)
  const [signIn, setSignIn] = useState(false);
  const [lockedFor, setLockedFor] = useState(0);
  // Wrong-code streak (server-side lockout has its own separate counter —
  // this is purely local, to decide when to show extra guidance). A wrong
  // code used to be a dead end: "Incorrect code — try again" with no path
  // forward besides the small "Profiles" link, which is easy to miss on a
  // kiosk someone's never used before.
  const [failCount, setFailCount] = useState(0);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  // Lockout countdown (rate-limited by the verifier). Interval is cleaned up
  // on unmount and whenever the count reaches zero.
  useInterval(() => setLockedFor((s) => (s > 1 ? s - 1 : 0)), lockedFor > 0 ? 1000 : null);

  const submit = useCallback(async (pin: string) => {
    setBusy(true);
    setError(null);
    setSignIn(false);
    const result = await onSubmit(pin);
    if (!mounted.current) return;
    setBusy(false);
    if (result.kind === "accepted") {
      onAccepted();
      return;
    }
    digitsRef.current = "";
    setDigits("");
    if (result.kind === "locked") {
      setLockedFor(result.retryAfter);
    } else if (result.kind === "wrong") {
      setError("Incorrect passcode. Retry.");
      setFailCount((c) => c + 1);
    } else if (result.kind === "signIn") {
      setSignIn(true);
    } else if (result.kind === "closed") {
      // The server's own reason — e.g. "set a passcode in the add-on's
      // options" — is the one actionable message.
      setError(result.text);
    } else {
      setError("The passcode service is not responding. Check the connection and retry.");
    }
  }, [onSubmit, onAccepted]);

  const press = useCallback((d: string) => {
    if (busy || lockedFor > 0) return;
    setError(null);
    // a full code is already on its way: a key pressed before `busy` lands adds nothing and sends nothing
    if (digitsRef.current.length >= PIN_LENGTH) return;
    const next = digitsRef.current + d;
    digitsRef.current = next;
    setDigits(next);
    if (next.length === PIN_LENGTH) void submit(next);
  }, [busy, lockedFor, submit, PIN_LENGTH]);

  const erase = useCallback(() => {
    if (busy) return;
    setError(null);
    digitsRef.current = digitsRef.current.slice(0, -1);
    setDigits(digitsRef.current);
  }, [busy]);

  // Physical keyboard support for desktop browsers.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") erase();
      else if (e.key === "Escape") onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press, erase, onBack]);

  const locked = lockedFor > 0;

  return (
    <div className="pinpad" role="group" aria-label={`Passcode for ${roleLabel}`}>
      <Button icon={<ChevronLeft size={18} aria-hidden />} className="pinpad-back" onClick={onBack}
        label={`Back, ${backLabel}`}> {backLabel}</Button>
      <h2 className="pinpad-title">{roleLabel}</h2>
      <p className="pinpad-sub">{subtitle ?? `Enter the ${PIN_LENGTH}-digit passcode`}</p>

      <div className="pinpad-dots" role="img" aria-label={`${digits.length} of ${PIN_LENGTH} digits entered`}>
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <span key={i} className={`pinpad-dot${i < digits.length ? " filled" : ""}`} />
        ))}
      </div>

      <div className="pinpad-status" role="status">
        {locked ? (
          <ProblemLine>{`Too many attempts. Locked for ${fmtDuration(lockedFor * 1000)}`}</ProblemLine>
        ) : signIn ? (
          <SignInAgain />
        ) : error ? (
          <ProblemLine>{error}</ProblemLine>
        ) : busy ? (
          <span className="muted">Verifying…</span>
        ) : (
          " "
        )}
      </div>

      {/* After a couple of wrong tries, offer a way forward beyond "try
          again" — someone who genuinely doesn't have this code (a guest who
          mistyped what they were given, or was never told one) has nowhere
          else to go otherwise. */}
      {!locked && failCount >= 2 && (
        <p className="pinpad-help muted body-text">
          {helpText ?? "To obtain the passcode, contact the VESTA administrator of this villa."}
        </p>
      )}

      <div className="pinpad-keys">
        {KEYS.map((k) => (
          <button key={k} className="pinpad-key" onClick={() => press(k)} disabled={busy || locked}>
            {k}
          </button>
        ))}
        <span className="pinpad-key spacer" aria-hidden="true" />
        <button className="pinpad-key" onClick={() => press("0")} disabled={busy || locked}>
          0
        </button>
        <button className="pinpad-key" onClick={erase} disabled={busy || digits.length === 0} aria-label="Delete Last Digit">
          <Delete size={22} />
        </button>
      </div>
    </div>
  );
}
