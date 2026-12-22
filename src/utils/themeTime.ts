// src/utils/themeTime.ts
// Resolves the theme setting to a concrete data-theme value: light or dark, "auto" (System) following the OS
// (prefers-color-scheme).
//
// ⚠️ NO THIRD, DIMMER "NIGHT" PALETTE (owner, 2026-12-22: "i still see the additional darken effect between these 2
// settings: can you remove it"): System swapped dark for a further-dimmed, warmer palette once the sun was 10° under the
// horizon, so the same dark screen grew darker on System than on Dark. Dark is one look; an old saved "night" reads as it.

type EffectiveTheme = "light" | "dark";
type ThemeSetting = EffectiveTheme | "auto" | "night";

export function resolveEffectiveTheme(theme: ThemeSetting): EffectiveTheme {
  if (theme === "light" || theme === "dark") return theme;
  if (theme === "night") return "dark";
  const prefersDark = typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : false;
  return prefersDark ? "dark" : "light";
}
