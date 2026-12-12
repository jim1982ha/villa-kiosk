// src/components/panels/AppMark.tsx
// What a device shows, as a mark: the logo of its source (config/appLogos: every source has one). Drawn on a white
// tile (.app-tile, 03-panels.css) so a black logo reads in the dark theme too.

import { appLogo } from "@/config/appLogos";

/** `decorative`: its name is said beside it (the "Now on" row), so a screen reader hears it once. */
export default function AppMark({ source, size, decorative = false }: { source: string; size: number; decorative?: boolean }) {
  const logo = appLogo(source);
  if (logo) {
    return (
      <svg className="app-mark" width={size} height={size} viewBox="0 0 24 24" {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": `${logo.title} logo` })}>
        {logo.parts.map((part, i) => <path key={i} d={part.d} fill={part.hex} />)}
      </svg>
    );
  }
  return null;
}
