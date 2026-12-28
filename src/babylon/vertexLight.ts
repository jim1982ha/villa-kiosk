// src/babylon/vertexLight.ts
// The two lights of a vertex-lit piece (furniture, plants), by day and by night, from the ONE copy the model file
// carries: a corner's colour is its day light, its fourth number how bright it is at night (a luminance, times the
// piece's tint: meshRoles.vertexLitNightTint).
//
// ⚠️ ONE COPY, AS THE FILE HAS IT (owner, 2026-12-28: "optimise the memory"): the page made both lights at the load, each
// as 4 numbers of 4 bytes a corner, and kept the two for its whole life, for a swap that happens twice a day: 29 MB of a
// villa of 966,000 lit corners, and twice the file's size again on the graphics card. The file's own numbers are 2
// bytes; they are kept so, and the light shown is made from them when it changes.
//
// PURE: no Babylon import. tests/oracles/vertex_light.mjs.

export type LightNumbers = Uint16Array | Float32Array;

/** What one of these numbers is at full light. */
const full = (raw: LightNumbers): number => (raw instanceof Uint16Array ? 65535 : 1);

/** The light of `raw` (4 numbers a corner) by day, or by night in `tint`: a new array of the same kind, opaque. */
export function lightOf(raw: LightNumbers, night: boolean, tint: readonly [number, number, number]): LightNumbers {
  const out = raw.slice() as LightNumbers, one = full(raw), whole = raw instanceof Uint16Array;
  for (let i = 0; i + 3 < out.length; i += 4) {
    if (night) {
      const a = raw[i + 3];
      for (let c = 0; c < 3; c++) out[i + c] = whole ? Math.round(tint[c] * a) : tint[c] * a;
    }
    out[i + 3] = one;
  }
  return out;
}

/** The page's one copy of a piece's light, from its numbers as decimals (`floats`, as the unpacker hands them back): in
 *  2 bytes each, the file's own, where its light is within 0 to 1 by day and, times `tint`, by night; else as decimals.
 *  ⚠️ THE LIGHT, NOT THE TINT: the villa's night tint is 1.113 in red, and no corner lit at night comes near full light. */
export function lightNumbers(floats: ArrayLike<number>, tint: readonly [number, number, number]): LightNumbers {
  const least = Math.min(...tint), most = Math.max(1, ...tint);
  let whole = least >= 0;
  for (let i = 0; whole && i < floats.length; i++) whole = floats[i] >= 0 && floats[i] * (i % 4 === 3 ? most : 1) <= 1;
  if (!whole) return Float32Array.from(floats);
  const out = new Uint16Array(floats.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(floats[i] * 65535);
  return out;
}
