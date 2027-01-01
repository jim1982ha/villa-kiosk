// src/auth/SuperadminGate.tsx
// The one place the superadmin code is ever asked for.
//
// Anything in the app that can permanently destroy a record, or correct who opened a ticket, calls
// `authorize()` and receives either a single-use token or null. Callers never
// see the code, never cache the token, and cannot express "the user is a
// superadmin" — there is no such state to hold. That is the point: this is a
// per-action authorisation, not a mode you can forget you are in.
//
// The prompt is deliberately unannounced. There is no "superadmin" entry in
// any menu; you reach it by pressing and holding a record you already have
// permission to see. Someone who wasn't told it exists will not find it by
// browsing, and the small dot in the corner of an erasable row means nothing
// unless you already know what it is.
//
// None of that is the security boundary. The boundary is the server, which
// refuses the write without a token whatever the client claims (see
// _fm_write_guard in supervisor-proxy.py). This module is the way to obtain
// one honestly.
//
// ── WHY THE PROMPT IS ITS OWN COMPONENT ──────────────────────────────────────
// ⚠️ It is NOT stylistic, and inlining it silently disables the dialog contract.
// `useModalA11y` traps focus from a mount effect that returns early when its ref
// is empty, and registers the surface on useBackToClose's dismissal stack for as
// long as the CALLING component lives. SuperadminGate is a provider wrapping the
// whole app, so it is mounted from first paint with no prompt on screen: calling
// the hook there would install the focus trap before the ref existed (i.e.
// never) while holding the phone's Back button hostage the entire session. The
// hook has to be called by something whose lifetime IS the dialog's.
//
// ⚠️ This surface was the LAST `.modal-backdrop` in the app without that
// contract (/dry-audit, 2026-08-19), and it is the one where it mattered most.
// Behind the scrim sits the live Babylon canvas and the whole HUD, so Tab out of
// the keypad walked into villa controls the operator could not see — while an
// authorisation prompt for a permanent deletion was open. That is the exact
// failure useModalA11y was written for; a day earlier I had wrongly attributed
// it to the native dialogs AskDialog replaced, which cannot suffer it because
// they are browser-modal. Here it was real.

import { SUPERADMIN_PIN_LENGTH } from "./pinShape";
import {
  createContext, useCallback, useContext, useRef, useState, type ReactNode,
} from "react";
import { ShieldAlert } from "lucide-react";
import PinPad from "@/components/auth/PinPad";
import { useModalA11y } from "@/hooks/useModalA11y";
import { requestElevation } from "./elevation";
import type { PinOutcome } from "./pinOutcome";
import DialogLayer from "@/components/common/DialogLayer";
import ProblemLine from "@/components/common/ProblemLine";
import Button from "@/components/common/Button";

export interface ElevationIntent {
  /** What is about to be destroyed, in the operator's words: "Delete fault". */
  title: string;
  /** The specific record, so nobody erases the wrong row after a mis-tap. */
  detail?: string;
  /** How many records this one hold removes (a card's tickets and its messages): the code is asked once for all of
   *  them (owner, 2026-12-18: #333's card took its ticket, then its message was refused). Default 1. */
  writes?: number;
  /** The code allows a change, not a deletion: the prompt says so. */
  change?: boolean;
}

interface SuperadminContextValue {
  /** Ask for the code. Resolves with a token good for the intent's `writes`
   *  (one by default), or null if the operator backed out / the capability
   *  isn't configured. Never reuse the result for another hold. */
  authorize: (intent: ElevationIntent) => Promise<string | null>;
}

/** Exported for tests/oracles/who_opened.mjs alone. */
export const SuperadminContext = createContext<SuperadminContextValue | null>(null);

export function SuperadminGate({ children }: { children: ReactNode }) {
  const [intent, setIntent] = useState<ElevationIntent | null>(null);
  const [unconfigured, setUnconfigured] = useState(false);
  // The in-flight request's resolver and the token PinPad just earned. Refs,
  // not state: settling the promise must not depend on a re-render landing.
  const resolver = useRef<((token: string | null) => void) | null>(null);
  const token = useRef<string | null>(null);

  const settle = useCallback((value: string | null) => {
    const resolve = resolver.current;
    resolver.current = null;
    token.current = null;
    setIntent(null);
    setUnconfigured(false);
    resolve?.(value);
  }, []);

  const authorize = useCallback((next: ElevationIntent) => {
    // A second prompt while one is open would strand the first promise
    // forever; cancel it explicitly instead.
    settle(null);
    setIntent(next);
    return new Promise<string | null>((resolve) => { resolver.current = resolve; });
  }, [settle]);

  const submit = useCallback(async (pin: string): Promise<PinOutcome> => {
    const result = await requestElevation(pin, intent?.writes ?? 1);
    if (result.kind === "accepted") token.current = result.token ?? null;
    // No superadmin code configured: the prompt says so instead of the pad.
    if (result.kind === "closed") setUnconfigured(true);
    return result;
  }, [intent]);

  return (
    <SuperadminContext.Provider value={{ authorize }}>
      {children}
      {intent && (
        <SuperadminPrompt
          intent={intent}
          unconfigured={unconfigured}
          onSubmit={submit}
          onAccepted={() => settle(token.current)}
          onCancel={() => settle(null)}
        />
      )}
    </SuperadminContext.Provider>
  );
}

function SuperadminPrompt({
  intent, unconfigured, onSubmit, onAccepted, onCancel,
}: {
  intent: ElevationIntent;
  unconfigured: boolean;
  onSubmit: (pin: string) => Promise<PinOutcome>;
  onAccepted: () => void;
  onCancel: () => void;
}) {
  // On the CARD, not the backdrop — the trap cycles the focusables inside the
  // node it is given, and the backdrop's only job is to be clicked.
  //
  // Escape now arrives through this hook (capture phase, via the dismissal
  // stack) instead of PinPad's own window listener, which the hook's
  // stopPropagation forestalls. Same outcome — both cancel — but ONE handler
  // decides, so a nested dialog can never have Escape answered by the surface
  // underneath it.
  const dialogRef = useModalA11y(onCancel);
  return (
    // ⚠️ `superadmin-backdrop`: on a phone every .modal-backdrop turns into a full-screen sheet pinned top-left, right
    // for a .modal and wrong for this small card — it sat in the corner, its head under the status bar (owner, 2026-10-14)
    <DialogLayer className="modal-backdrop superadmin-backdrop" onClick={onCancel}>
      <div
        ref={dialogRef}
        className="superadmin-prompt"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={intent.title}
      >
        {unconfigured ? (
          <>
            <div className="superadmin-prompt-head">
              <ShieldAlert size={16} />
              <span>{intent.title}</span>
            </div>
            {intent.detail && <p className="superadmin-prompt-detail">{intent.detail}</p>}
            <ProblemLine className="superadmin-prompt-note">
              No superadmin code is defined for this installation; {intent.change ? "this cannot be changed" : "records cannot be deleted"}. The code is defined in the VESTA app&apos;s options, in the villa&apos;s system.
            </ProblemLine>
            <Button onClick={onCancel}>Close</Button>
          </>
        ) : (
          <PinPad
            // ⚠️ WHAT THE CODE WILL DO IS THE PAD'S OWN TITLE (owner, 2026-12-31: a ticket erased by a code given to correct a
            // name): "Authorisation required" was the large line for both, what differed in small words above the card
            roleLabel={intent.title}
            subtitle={`${intent.detail ? `${intent.detail.replace(/\.$/, "")}. ` : ""}${intent.change ? "" : "Permanent deletion, including any photos. "}Enter the ${SUPERADMIN_PIN_LENGTH}-digit superadmin code`}
            length={SUPERADMIN_PIN_LENGTH}
            backLabel="Cancel"
            helpText={`This code is held by the person accountable for the villa's records. It authorises this ${intent.change ? "change" : "deletion"} only.`}
            onSubmit={onSubmit}
            onAccepted={onAccepted}
            onBack={onCancel}
          />
        )}
      </div>
    </DialogLayer>
  );
}

export function useSuperadmin(): SuperadminContextValue {
  const ctx = useContext(SuperadminContext);
  if (!ctx) throw new Error("useSuperadmin must be used within a SuperadminGate");
  return ctx;
}
