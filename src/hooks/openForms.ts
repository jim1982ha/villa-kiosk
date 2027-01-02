// src/hooks/openForms.ts
// THE way out that another part of the page takes a person by: a notice's Open, the update notice's tap, a link to an
// alert's card. Every window's forms holding something typed are known here (common/Window registers its own), so what
// stands outside the windows asks the same question the window itself asks before its form is lost.
//
// ⚠️ ONLY THE WINDOW'S OWN WAYS OUT ASKED (architecture review, 2027-01-02): a tap outside, Escape, a tab or a filter
// asked "Discard Changes?" first, but a notice's Open over the Cockpit moved it to another card with what was typed in a
// form there, and the update notice's tap said nothing at all over one.
//
// Pure, no React: tests/oracles/typed_form.mjs drives it through the real windows.

/** An open window's forms holding something typed, each with what closes it, and the window's question. */
interface WindowForms {
  held: Map<object, () => void>;
  /** Ask the window's one question; Discard runs `leave`. */
  ask: (leave: () => void) => void;
}

const OPEN = new Set<WindowForms>();

/** A window's forms, while it is open. Returns the way to forget them. */
export function registerForms(w: WindowForms): () => void {
  OPEN.add(w);
  return () => { OPEN.delete(w); };
}

/** Does a form of any open window hold something typed? */
export const anyFormTyped = (): boolean => [...OPEN].some((w) => w.held.size > 0);

/** `act`, which takes the person away from the open windows: at once when no form holds anything typed; else each window
 *  holding one asks first, its forms close at Discard, then `act` runs. Keep: nothing happens. */
export function leaveOpenForms(act: () => void): void {
  const w = [...OPEN].find((x) => x.held.size > 0);
  if (!w) { act(); return; }
  w.ask(() => {
    const forms = [...w.held.values()];
    w.held.clear();      // closed now, not once they are off the screen: asked once
    for (const close of forms) close();
    leaveOpenForms(act);
  });
}
