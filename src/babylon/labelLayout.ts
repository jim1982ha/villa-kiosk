// src/babylon/labelLayout.ts
// Pure 2-D geometry helpers for the on-screen label/chip layout. No Babylon,
// no scene, no state (chipTextMetricsOf measures with a canvas where there is one).
//
// This file also held relaxBoxes(), a force-relaxation solver that pushed
// overlapping room-cluster chips apart. It was removed in 2.120.0 along with
// its last caller: separating chips by DISPLACING them could fling one clear
// off the villa (see EntityVisuals.updateClusters), and chips now resolve an
// overlap by MERGING instead, which needs no solver.

import { guiTextWidth } from "./countPills";
import { VALUE_CHAR_ADVANCE } from "./badgeMetrics";

/**
 * Estimated on-screen width of a room-cluster chip, from its TEXT ALONE.
 *
 * ── THE COUNT IS NOT TEXT, AND CHARGING FOR IT TWICE WAS THE BUG (2.421.0) ──
 * The count once rendered inline in the chip's row, so callers passed
 * `"<name>  <count>"` in here and the estimate covered both. `ensureCluster`
 * later made it a fixed-size CORNER OVERLAY, sitting inside a right padding
 * reserved for it (`paddingRight = countSize + 12`) — at which point the count
 * stopped having a text width at all. Every caller went on concatenating it,
 * so each chip reserved roughly four phantom characters, ~33 px, and the merge
 * fired while two pills were still visibly clear.
 *
 * The scale of that against the dial it hid behind: 2.419.0 cut the merge's
 * gap from 6 CSS px to 2 precisely to stop chips merging early, while this was
 * quietly adding ~33 to every width — sixteen times the correction, the other
 * way. Checked against three chips in a v2.420.1 phone capture, label-only
 * lands within 4% of the width Babylon actually laid out (a 7-character name
 * 81.4 est / 80.4 drawn; a 14-character one 138.8 / 133.7); with the count
 * folded in it over-estimated by 25-30%.
 *
 * ── AND ITS NUMBERS COME FROM THE RENDERER'S OWN NOW (2.422.0) ─────────────
 * /dry-audit: this file carried a FOURTH per-character advance (8.2) beside
 * badgeMetrics' `cardValueCharPx: 7.2` / `pillValueCharPx: 6.2`, for the same
 * two font sizes at the same weight 600, plus a pad of 24 against a real inset
 * of 40 (card) / 50 (pill). Both wrong, in OPPOSITE directions — advance 14-32%
 * high, pad 40-52% low — so they cancelled near a 14-character room name and
 * diverged at both ends: ~10-13% under-reserved for a 7-character name,
 * ~4% over for a 25-character one.
 *
 * That is a merge delta signed by NAME LENGTH. Short-named rooms merged late,
 * long-named ones early, and no amount of tuning the 2 px gap could reach it.
 * The advance also tracked nothing: badgeMetrics derives its two from the
 * CLAMPED font, so at small label-size settings this drifted further still.
 * Third instance of the drift `summaryMetrics` was extracted to end.
 *
 * Still an ESTIMATE on purpose: the real width is resolved by Babylon GUI
 * during layout (adaptWidthToChildren), which is not readable before the frame
 * is drawn — this only has to be close enough to keep chips apart.
 */
export interface ChipTextMetrics {
  /** Per-character advance for the chip's font AND weight. badgeMetrics'
   *  `cardValueCharPx` / `pillValueCharPx` — the chip prints the same two font
   *  sizes at the same weight 600 as a badge's value text, so it is the same
   *  question and takes the same answer. */
  charPx: number;
  /** Left inset PLUS the whole right-hand reserve the count overlay sits in
   *  (`chipTextPadPx * 2 + countSize`) — not a bare text margin. This term is
   *  why the count must never ALSO be concatenated into the measured string. */
  padPx: number;
  /**
   * The text's REAL width at the chip's font, where a canvas can measure it
   * (badgeText.guiTextWidth) — the same answer Babylon GUI lays the chip out
   * with. The per-character estimate ran 4-7 px short of every drawn chip, and
   * an open chip reserved by it touched the chip beside it (owner,
   * 2026-11-14: no badge may hide another). Absent (Node, a replayed report):
   * the estimate.
   */
  textPx?: (text: string) => number;
}
/**
 * The room chip's text model for metrics `m` and summary sizes `sm` — the ONE
 * answer to "how wide will that chip be drawn", for the 3D villa
 * (EntityVisuals.chipTextMetrics, which says where each term comes from) and
 * the villa pictures, which draw the same chip in HTML: the advance of the
 * summary's own font, the left inset plus the count pill's reserve, and the
 * real width at weight 600 (guiTextWidth) where a canvas can measure it.
 */
export function chipTextMetricsOf(m: { chipTextPadPx: number }, sm: { font: number; countSize: number }): ChipTextMetrics {
  return {
    charPx: sm.font * VALUE_CHAR_ADVANCE,
    padPx: m.chipTextPadPx * 2 + sm.countSize,
    // Rounded UP: a reserve never short.
    textPx: (t) => {
      const w = guiTextWidth(t, sm.font, "600");
      return Number.isFinite(w) ? Math.ceil(w) + 1 : t.length * sm.font * VALUE_CHAR_ADVANCE;
    },
  };
}

export function chipWidthPx(text: string, m: ChipTextMetrics): number {
  return (m.textPx ? m.textPx(text) : text.length * m.charPx) + m.padPx;
}

/**
 * Shorten a room name until the chip that prints it fits `maxPx`.
 *
 * A chip's width follows its TEXT — `chipWidthPx` above is length times a
 * character advance — so a long room name produces a chip sized by the name
 * rather than by anything on screen.
 * On a laptop that is unremarkable; on a phone the same chip is around half
 * the width of the device, and one anchored near the villa's edge runs off it.
 *
 * The COUNT does not compete for the budget at all (2.421.0). It is a
 * fixed-size corner overlay drawn inside the right-hand padding `chipWidthPx`
 * already reserves, so it has no text width to spend and cannot be truncated
 * however tight the budget gets. It used to be inline, and this function used
 * to spend the budget on it first — see chipWidthPx for what that cost once
 * the two stopped agreeing.
 *
 * Pure and estimate-based, exactly like `chipWidthPx`, and it must be: the
 * caller measures the chip with the string this returns, so the width the
 * layout reserves and the width the renderer draws are the same string put
 * through the same function. Truncating at draw time instead would reserve one
 * width and paint another, which is this subsystem's oldest rule broken.
 */
const CHIP_ELLIPSIS = "…";
/** Below this a name is no longer recognisable, so the chip keeps it and
 *  overflows rather than printing a stub nobody can read. */
const CHIP_MIN_NAME_CHARS = 4;
export function fitChipLabel(
  name: string,
  /** The SAME metrics the caller will measure the returned string with — that
   *  identity is the rule this function exists to keep. */
  m: ChipTextMetrics,
  maxPx: number,
): string {
  // ⚠️ ONE ROOM PER CALL. A merged chip prints one line per room (2.496.801),
  // each truncated on its own. It used to print "Living Room +1", and until
  // 2.304.0 the caller pre-joined the "+1" into the name, so the cut from the
  // END ate it first and a merged chip read like a single room.
  if (!(maxPx > 0)) return name;
  const fits = (s: string) => chipWidthPx(s, m) <= maxPx;
  if (fits(name)) return name;
  for (let n = name.length - 1; n >= CHIP_MIN_NAME_CHARS; n--) {
    const cut = name.slice(0, n).trimEnd() + CHIP_ELLIPSIS;
    if (fits(cut)) return cut;
  }
  return name.slice(0, CHIP_MIN_NAME_CHARS).trimEnd() + CHIP_ELLIPSIS;
}
