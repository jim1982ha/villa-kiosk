// src/components/panels/BadgeColorModal.tsx
// Small picker for a single device's map-badge background colour. Opened by
// tapping the badge in a device panel's header (see BasePanel). Offers a set of
// preset swatches + a native colour input for anything else, and a "category
// default" reset. Commits on choice (one config write / re-index per pick — the
// same cost as a label edit), so there's no live-drag re-index storm.

import { OtherColour, Swatch } from "@/components/common/Swatch";
import Window, { WindowHeader } from "@/components/common/Window";
import { RotateCcw } from "lucide-react";
import ModalFooter from "@/components/common/ModalFooter";
import Button from "@/components/common/Button";

// A spread of distinct, pleasant badge colours. Identity swatches (not a data
// scale), so no ramp/validator needed — just visibly different from each other.
const SWATCHES = [
  { hex: "#E5573E", name: "Red" }, { hex: "#F0A93A", name: "Orange" }, { hex: "#F4C543", name: "Yellow" },
  { hex: "#4CAF6A", name: "Green" }, { hex: "#2E9C6E", name: "Dark green" }, { hex: "#2E8FD6", name: "Light blue" },
  { hex: "#4C6EF5", name: "Blue" }, { hex: "#7048E8", name: "Violet" }, { hex: "#9450C9", name: "Purple" },
  { hex: "#E64980", name: "Pink" }, { hex: "#E6A0C4", name: "Light pink" }, { hex: "#8794A5", name: "Grey" },
];

interface Props {
  /** Current override colour (#rrggbb), or undefined when on the category default. */
  current?: string;
  /** A representative swatch for the "category default" chip. */
  categoryColor: string;
  /** Apply a colour live (null = reset to category default). Does NOT close —
   *  the header badge + map badge update immediately (cheap repaint), so the
   *  custom picker previews as you drag without the modal dismissing itself. */
  onChange: (hex: string | null) => void;
  onClose: () => void;
}

export default function BadgeColorModal({ current, categoryColor, onChange, onClose }: Props) {
  // Escape + Back + focus trap + focus restore, from ONE hook. This used to
  // be useBackToClose plus a hand-rolled keydown listener, which is how the
  // app reached 13 separate Escape handlers — and it still had no focus trap
  // and no focus restore, so a keyboard user could Tab out of the picker and
  // landed at the top of the document on close.
  // Swatches are a decision → apply and dismiss. The custom picker and "default"
  // reset apply live but leave the modal open for further tweaking.
  const pickAndClose = (hex: string | null) => { onChange(hex); onClose(); };

  return (
    // Same panel-modal-backdrop/panel-modal treatment as the device panel
    // underneath it (BasePanel) — without these, mobile fell through to the
    // BASE .modal-backdrop/.modal rules, meant for long full-screen sheets
    // (Settings/Config Editor): top-anchored, edge-to-edge, square corners.
    // This is a short picker, same category as the device panel itself, so it
    // should get the same small centered rounded card on phones.
    <Window kind="question" label="Icon colour" onClose={onClose} className="panel-modal"
      layer="panel-modal-backdrop" zIndex="var(--z-panel-modal)">
      <WindowHeader title="Icon colour" />

      <div className="modal-body">
        <div className="swatches" role="group" aria-label="Icon colour">
          {SWATCHES.map(({ hex, name }) => (
            <Swatch key={hex} colour={hex} name={name} on={current?.toLowerCase() === hex.toLowerCase()}
              onPick={() => pickAndClose(hex)} />
          ))}
          <OtherColour colour={current && !SWATCHES.some((s) => s.hex.toLowerCase() === current.toLowerCase()) ? current : undefined}
            value={current ?? categoryColor} onPick={onChange} />
        </div>

        <div className="row" style={{ gap: 12, marginTop: 16, alignItems: "center" }}>
          <Button icon={<RotateCcw size={16} />} onClick={() => pickAndClose(null)} style={{ marginLeft: "auto" }}>
            Category default</Button>
        </div>
      </div>

      <ModalFooter onClose={onClose} />
    </Window>
  );
}
