// src/components/canvas/VillaLoading.tsx
// THE ONE "Loading the villa…" screen: while the 3D view's file downloads (Dashboard's Suspense), while the model loads
// (BabylonCanvas, with its % and the reconnecting line) and while the villa pictures load (PictureView).
// ⚠️ OUTSIDE THE LAZY CHUNKS (owner, 2026-12-06): the download showed a bare spinner, then the 3D view said "Loading
// the villa… N%": two screens for one wait, the first saying nothing to a screen reader. Importing this from Dashboard
// must not pull Babylon in, so it imports nothing of the 3D view.

/** The villa's loading screen. `progress` (0 to 1) adds its % while under way; `reconnecting` says the connection is
 *  unstable instead. */
export default function VillaLoading({ progress = 0, reconnecting = false }: { progress?: number; reconnecting?: boolean }) {
  return (
    <div className="center-overlay center-overlay-loading">
      {/* aria-hidden: the spinner conveys nothing the status text below doesn't already say, and an unlabelled
          decorative element is noise to a screen reader. */}
      <div className="spinner" aria-hidden="true" />
      {/* role=status + aria-live=polite: the villa can take several seconds to decode, and without this a screen-reader
          user got silence between sign-in and the map appearing, with no way to tell "still working" from "finished,
          but empty". aria-busy marks the region as in-flight. Progress is announced politely, so it never interrupts. */}
      <div className="muted" role="status" aria-live="polite" aria-busy="true">
        {reconnecting
          ? "Connection to the villa is unstable, reconnecting…"
          : `Loading the villa…${progress > 0 && progress < 1 ? ` ${Math.round(progress * 100)}%` : ""}`}
      </div>
    </div>
  );
}
