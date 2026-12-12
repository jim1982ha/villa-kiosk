// src/components/panels/AppMark.tsx
// What a device shows, as a mark: the logo of its source (config/appLogos: every source has one), filling its face as
// every logo does (appLogos.logoFace; owner, 2026-12-12: "consistently taking the whole space in their placeholder").

import { appLogo, logoFace } from "@/config/appLogos";

/** `size`: the face's side (px). `decorative`: its name is said beside it (the "Now on" row), so a screen reader hears it
 *  once. `className`: the place's own (its size, its corners). */
export default function AppMark({ source, size, className, decorative = false }: {
  source: string; size: number; className: string; decorative?: boolean;
}) {
  const logo = appLogo(source);
  if (!logo) return null;
  const { face, marks, share } = logoFace(logo);
  const side = Math.round(size * share);
  return (
    <div className={`app-tile ${className}`} style={{ background: face }}>
      <svg className="app-mark" width={side} height={side} viewBox="0 0 24 24" {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": `${logo.title} logo` })}>
        {marks.map((part, i) => <path key={i} d={part.d} fill={part.hex} />)}
      </svg>
    </div>
  );
}
