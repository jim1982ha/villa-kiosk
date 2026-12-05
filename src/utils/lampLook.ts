// src/utils/lampLook.ts
// How a light's lamps glow: on or off, their colour, and how bright (brightness × the light's own override). The 3D
// villa's bulbs and pools (EntityVisuals → BulbSet) and the villa pictures' lamp pools (pictureOverlays/lamps) both
// read it here.
//
// ⚠️ ONE READING FOR THE 3D VILLA AND THE PICTURES (architecture review 2026-12-06, item 3). It was private to
// EntityVisuals, so the pictures drew every lamp that was on at full strength in warm white: a lamp dimmed to 10% or
// set to blue glowed there as if at 100% and white. Fans already shared theirs (fanSpin.fanTurnSpeed).

import type { HassEntity } from "@/types/ha.types";
import { hsToRgb, kelvinToRgb, type RGB } from "./colorUtils";

/** A lamp with no colour of its own: warm white (0-1). */
export const WARM_GLOW_RGB: Readonly<RGB> = { r: 1.0, g: 0.89, b: 0.63 };

export interface LampLook {
  on: boolean;
  /** 0-1 each. */
  rgb: RGB;
  /** The brightness fraction with the per-light override (Advanced Settings, -100%..+100%) applied on top of the
   *  villa system's own dimmer level: 0..2. */
  frac: number;
}

/** Clamp a per-light intensity override (stored as -1..1): a stale or hand-edited value outside that range must not
 *  blow the lamp out or invert it. */
const clampRatio = (ratio: number | undefined): number => Math.max(-1, Math.min(1, ratio ?? 0));

/** The colour a light asks for: hs, then colour temperature, then warm white. */
function lampRgb(a: HassEntity["attributes"]): RGB {
  if (Array.isArray(a.hs_color)) return hsToRgb(a.hs_color[0], a.hs_color[1]);
  if (typeof a.color_temp_kelvin === "number") return kelvinToRgb(a.color_temp_kelvin);
  return { ...WARM_GLOW_RGB };
}

/** One light as its lamps show it. `intensityRatio` is its mapping's `lightIntensityRatio`. */
export function lampLook(state: Pick<HassEntity, "state" | "attributes">, intensityRatio?: number): LampLook {
  const brightness = typeof state.attributes.brightness === "number" ? state.attributes.brightness / 255 : 1;
  return { on: state.state === "on", rgb: lampRgb(state.attributes), frac: brightness * (1 + clampRatio(intensityRatio)) };
}
