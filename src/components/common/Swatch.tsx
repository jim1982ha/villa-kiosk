// src/components/common/Swatch.tsx
// THE colour a person picks, one round button (.swatch, 03-panels.css), and the last of a row: any other colour, from
// the device's own picker. A light's colours (panels/LightChoices) and a badge's (panels/BadgeColorModal).
//
// ⚠️ ONE LOOK (owner, 2026-12-23; the rules: "controls that do the same job look the same and are one definition"): a
// light's were circles with names and a pressed state, a badge's squares read aloud as "#E5573E" with none.

import { Palette } from "lucide-react";

export function Swatch({ colour, name, on, onPick }: { colour: string; name: string; on: boolean; onPick: () => void }) {
  return (
    <button type="button" className={`swatch${on ? " on" : ""}`} style={{ background: colour }}
      data-tip={name} aria-label={name} aria-pressed={on} onClick={onPick} />
  );
}

/** Any other colour. ⚠️ THE INPUT COVERS THE SWATCH, invisible: iOS opens a colour input only from a tap on the input. */
export function OtherColour({ colour, value, onPick }: {
  /** What it is painted with (the colour now), if any. */
  colour?: string;
  /** Where the device's picker starts, #rrggbb. */
  value: string;
  onPick: (hex: string) => void;
}) {
  return (
    <label className="swatch swatch-custom" style={{ background: colour }} data-tip="Another colour">
      <Palette size={16} aria-hidden />
      <input type="color" aria-label="Another colour" value={value} onChange={(e) => onPick(e.target.value)} />
    </label>
  );
}
