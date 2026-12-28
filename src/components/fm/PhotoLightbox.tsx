// src/components/fm/PhotoLightbox.tsx
// Full-size viewer for photos: a record's evidence (EvidenceRow), an announcement's camera photos (AnnouncementContent
// PhotoRow: a visit's every camera, "One visit, one story", owner 2026-11-06). ONE viewer for every photo the app shows.
//
// Evidence only does its job if someone can actually LOOK at it. Until now a
// photo attached to a fault or a spend entry existed as a 44px thumbnail in
// the form that created it and nowhere else — the record said "3 photo(s)"
// and there was no way to see them, which makes the photo a claim rather than
// evidence.
//
// Deliberately minimal: no zoom, no gestures, no library. Arrow keys and two
// on-screen chevrons, Escape or a backdrop tap to leave. The photos are
// already downscaled on upload (fmApi.downscaleToJpeg), so "full size" here
// is a phone-sized JPEG, not something that needs a pan-and-zoom surface.

import { useCallback } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useModalA11y } from "@/hooks/useModalA11y";
import { usePageZoom } from "@/hooks/usePageZoom";
import { useArrowStep } from "@/hooks/useArrowStep";
import Button from "@/components/common/Button";

/** One photo the viewer shows: where it is served, and its words under it (an announcement's camera and time). */
export interface ViewedPhoto { src: string; label?: string }

export default function PhotoLightbox({
  photos, index, onIndexChange, onClose,
}: {
  photos: readonly ViewedPhoto[];
  index: number;
  onIndexChange: (next: number) => void;
  onClose: () => void;
}) {
  // Escape + Back + focus trap + focus restore. The ARROW keys are useArrowStep's
  // below: they are this surface's navigation, not a dismissal, and the modal
  // hook has no opinion about them.
  usePageZoom();   // a photo opened over the villa may be enlarged, as one opened from a window
  const dialogRef = useModalA11y(onClose);
  const count = photos.length;
  // Wraps, so holding the arrow key never dead-ends on a set of two or three.
  const step = useCallback((delta: number) => {
    if (count > 0) onIndexChange((index + delta + count) % count);
  }, [count, index, onIndexChange]);

  useArrowStep(step);

  if (count === 0) return null;
  const photo = photos[Math.min(index, count - 1)];

  // in the page's body, above everything: a photo opened from a notice (a transformed, passing box) or from a modal
  const view = (
    <div ref={dialogRef} className="fm-lightbox" onClick={onClose} role="dialog" aria-modal="true"
      aria-label={`Photo ${index + 1} of ${count}`}>
      <Button on="photo" icon={<X size={20} />} className="fm-lightbox-close" label="Close photo" onClick={onClose} />
      {count > 1 && (
        <Button on="photo" icon={<ChevronLeft size={26} />} className="fm-lightbox-nav prev" label="Previous photo"
          onClick={(e) => { e.stopPropagation(); step(-1); }} />
      )}
      {/* Stops the backdrop's close handler: tapping the photo itself should
          not dismiss the thing you are trying to look at. */}
      <img src={photo.src} alt={photo.label || `Photo ${index + 1}`}
        onClick={(e) => e.stopPropagation()} />
      {photo.label && <div className="fm-lightbox-label">{photo.label}</div>}
      {count > 1 && (
        <Button on="photo" icon={<ChevronRight size={26} />} className="fm-lightbox-nav next" label="Next photo"
          onClick={(e) => { e.stopPropagation(); step(1); }} />
      )}
      {count > 1 && <div className="fm-lightbox-count">{index + 1} / {count}</div>}
    </div>
  );
  return typeof document !== "undefined" ? createPortal(view, document.body) : view;
}
