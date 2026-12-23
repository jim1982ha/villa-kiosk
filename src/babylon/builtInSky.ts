// src/babylon/builtInSky.ts
// VESTA's built-in sky: three colours, the sky overhead, the horizon and the ground, and the curve between them. One
// definition for the two things that show it: the environment picture the devices' own objects are lit by
// (RenderEnhancements) and what a shiny surface of the villa reflects (surfaceShine.ts). Made in the app: no file, no
// download.

/** The colours as the screen shows them (sRGB, 0-255). */
export const BUILT_IN_SKY = {
  sky: [120, 158, 210],
  horizon: [178, 178, 182],
  ground: [120, 110, 98],
} as const;

/** How fast the horizon's colour gives way to the sky's (or the ground's) as a direction leaves the horizon. */
export const SKY_CURVE = 0.6;

/** The sky's colour in a direction, from how far it points up (1) or down (-1): sRGB, 0-255. */
export function skyAt(y: number): [number, number, number] {
  const to = y >= 0 ? BUILT_IN_SKY.sky : BUILT_IN_SKY.ground;
  const t = Math.pow(Math.abs(y), SKY_CURVE);
  const h = BUILT_IN_SKY.horizon;
  return [h[0] + (to[0] - h[0]) * t, h[1] + (to[1] - h[1]) * t, h[2] + (to[2] - h[2]) * t];
}

/** A colour of the sky as the shaders add light (linear, 0-1). */
export const skyLinear = (c: readonly [number, number, number]): [number, number, number] =>
  [Math.pow(c[0] / 255, 2.2), Math.pow(c[1] / 255, 2.2), Math.pow(c[2] / 255, 2.2)];
