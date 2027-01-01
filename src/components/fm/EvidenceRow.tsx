// src/components/fm/EvidenceRow.tsx
// Photo evidence capture + thumbnails, shared by every place that records work
// (a maintenance completion, a resolved fault).
//
// ⚠️ NO `capture` ON THE FILE INPUT (owner, 2026-12-23: "Photo" also offers the gallery): with it a phone opened its
// camera at once and a photo already taken could not be attached. Without it the phone offers both.
//
// Photos are downscaled client-side before upload (see fmApi.downscaleToJpeg):
// a raw phone photo would blow past the Supervisor's ingress body cap, and the
// villa's uplink is the slowest part of the round trip.

import { useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { evidenceUrl } from "@/fm/fmApi";
import PhotoLightbox from "./PhotoLightbox";
import { useEvidenceUpload } from "./useEvidenceUpload";
import ProblemLine from "@/components/common/ProblemLine";
import Button from "@/components/common/Button";

export default function EvidenceRow({
  photoIds, onChange, disabled,
}: {
  photoIds: string[];
  /** Omit on a read-only strip. Three call sites each declared their own
   *  do-nothing handler just to satisfy this prop, which is the component
   *  making every caller carry a workaround for its own signature. */
  onChange?: (next: string[]) => void;
  disabled?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const { busy, error, add } = useEvidenceUpload((ids) => onChange?.([...photoIds, ...ids]));
  // Which photo the full-size viewer is showing, or null when closed. Lives
  // here rather than in each caller so EVERY surface that shows evidence —
  // the capture form, a saved fault, a spend entry — gets a working viewer
  // from the one component that already draws the thumbnails.
  const [viewing, setViewing] = useState<number | null>(null);

  const pick = async (files: FileList | null) => {
    await add(files);
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <div className={`fm-evidence${disabled ? " readonly" : ""}`}>
      <div className="fm-evidence-strip">
        {photoIds.map((id, i) => (
          <span key={id} className="fm-thumb">
            {/* A button, not a bare <img>: opening evidence is a real action
                and needs to be reachable by keyboard and announced as such. */}
            <button
              type="button"
              className="fm-thumb-open"
              onClick={() => setViewing(i)}
              aria-label={`View Photo ${i + 1} of ${photoIds.length}`}
            >
              <img src={evidenceUrl(id)} alt="" loading="lazy" />
            </button>
            {!disabled && (
              <Button on="photo" small icon={<X size={16} />} className="fm-thumb-x" label="Remove Photo"
                onClick={() => onChange?.(photoIds.filter((p) => p !== id))} />
            )}
          </span>
        ))}
        {!disabled && (
          <button
            className="fm-thumb fm-thumb-add"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
            aria-label="Add Photo Evidence"
          >
            <Camera size={18} />
            <span>{busy ? "Uploading…" : "Photo"}</span>
          </button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => void pick(e.target.files)}
      />
      <ProblemLine>{error}</ProblemLine>
      {viewing !== null && (
        <PhotoLightbox
          photos={photoIds.map((id) => ({ src: evidenceUrl(id) }))}
          index={viewing}
          onIndexChange={setViewing}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}
