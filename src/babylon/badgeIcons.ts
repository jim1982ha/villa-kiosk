// src/babylon/badgeIcons.ts
// Renders the in-scene state badge: a rounded squircle whose fill/glyph/ring
// come from config/EntityCategories.categorySurface — neutral by default,
// coloured only when the device is active or alerting (see VESTA-DESIGN.md
// §0). Composited once per (category, iconKey, state, theme) and cached as a
// data URL, same draw-once-cache approach the old emoji glyphs used.

import type { Category } from "@/types/scene.types";
import { categorySurface, markSurface, badgeGround, FADED_ALPHA, type DeviceSurfaceState } from "@/config/EntityCategories";
import { pillOf, type BadgeMark, type LinkPill } from "@/utils/deviceActivity";
import { chipProportions } from "@/config/chipProportions";
import { ICON_NODES, type IconPrimitive } from "./badgeIconNodes";
import { appOfKey } from "./badgeIconKeys";
import { logoFace } from "@/config/appLogos";


// The bake's default size, used only when a caller has no idea what size the
// badge will be drawn at. Every real caller passes one — see BAKE_LADDER.
const CANVAS_PX = 128;

/**
 * The sizes a badge may be baked at, and the reason this exists at all.
 *
 * This image is composited onto a canvas here and then DRAWN by Babylon GUI
 * with `ctx.drawImage(img, …, w, h)` into the fullscreen texture's own 2D
 * canvas. Until 2.301.0 it was always baked at 128px and drawn at whatever the
 * badge's on-screen size was — routinely 30-48 render px, i.e. a 2.7x to 4.3x
 * DOWNSCALE on every single badge, every frame the layout rebuilds.
 *
 * Chrome absorbs that: Skia mip-filters `drawImage` once the ratio passes ~2.
 * WebKit does not — it takes a single bilinear tap, which at a 4x reduction
 * samples roughly one source pixel in sixteen and drops the rest. On a 1.5-unit
 * lucide stroke that is the difference between a clean line and a staircase,
 * which is exactly the "glyphs look pixelated in Safari, fine in Chrome"
 * report. Nothing else in the badge showed it, because GUI TEXT is drawn with
 * fillText at the texture's own resolution and never resampled at all — which
 * is also what rules out the resolution valve as the cause.
 *
 * So the fix is to stop resampling: bake at (about) the size the badge is
 * drawn. A ladder rather than the exact pixel count for two reasons — the
 * cache is keyed by size, and the badge's drawn size moves with the label-size
 * stepper and the zoomed-out icon cap, so an exact key would thrash. The rungs
 * are close enough that the residual ratio never exceeds ~1.25x, well inside
 * what a single bilinear tap handles cleanly.
 *
 * Baking smaller is also strictly less work: a 48px canvas is a seventh of
 * 128px's pixels, and this runs once per (category, glyph, state, theme, size).
 */
const BAKE_LADDER = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 256] as const;

export function bakeSizeFor(pxHint: number): number {
  if (!(pxHint > 0)) return CANVAS_PX;
  const want = Math.ceil(pxHint);
  for (const rung of BAKE_LADDER) if (rung >= want) return rung;
  return BAKE_LADDER[BAKE_LADDER.length - 1];
}
const ICON_VIEWBOX = 24; // lucide's own viewBox is 0-24
/**
 * Pictogram size as a fraction of the squircle — read from the SHARED chip
 * token, not held here.
 *
 * `--chip-glyph / --chip-size` already answered this question for the bottom
 * bar's `.summary-tile-icon`, and config/chipProportions was written to expose
 * it to this side. It exposed `glyph` from the start and nothing ever consumed
 * it: the baked badge kept a literal 0.56 while the DOM chip drew 24/46 =
 * 0.52, so the same object rendered at two different ratios depending on which
 * renderer drew it. One token now, and raising it raises both together.
 *
 * Resolved per bake rather than at module load, like the rest of
 * chipProportions: a theme switch re-reads the same custom properties and the
 * cache key includes the theme, so every affected image is re-baked anyway.
 */
function iconFraction(): number {
  return chipProportions().glyph;
}
// Stroke in lucide VIEWBOX units — i.e. PROPORTIONAL to the icon, exactly like
// the real lucide components the top bar renders. 1.5 matches the app-wide
// icon standard (EntityCategories' CATEGORY_ICONS, the top bar, chips — see
// VESTA-DESIGN.md §1.3): one stroke weight everywhere, never a filled glyph.
const ICON_STROKE_VIEWBOX = 1.5;
/**
 * The glyph weight the CARD badge style asks for, in the same viewBox units.
 *
 * lucide's own default is 2.0 and this app draws 1.5, which reads as intended
 * on the classic badge — a filled squircle where the glyph is the only ink on
 * a saturated ground. The card style puts the same glyph on a pale chip inside
 * a bordered card, and at that contrast a 1.5 stroke thins out to almost
 * nothing on hardware; reported from a tablet as "the lines are too thin".
 *
 * Past lucide's default rather than at it, because the competing ink here is
 * the card's own border and the chip's edge, not the badge's fill. One
 * constant, so the weight can be tuned in a single place after it is judged on
 * a real screen — which is the whole reason the classic style is deliberately
 * left at ICON_STROKE_VIEWBOX for now: two styles at two weights makes the
 * delta measurable side by side.
 */
const ICON_STROKE_VIEWBOX_BOLD = 2.5;
/** Squircle corner radius as a fraction of the badge's size — exported so
 *  EntityVisuals' outline Rectangle can match this canvas's rounding exactly.
 *  Approximates a 12px corner at the classic badge's typical ~40-44px
 *  on-screen size; a fraction (not a fixed px) so it still looks right when
 *  the label-size stepper scales the badge up or down. */
// The corner fraction, the inset and the dash are badgeLook's (one owner).
import { BADGE_CORNER_FRACTION } from "./badgeLook";
// The CLASSIC style's ring, as a fraction of the badge (a card-style badge's
// ring is badgeLook.badgeRing, passed in as `ringOfSize`). RING_FRACTION lands on the
// guidelines' 1.5px state ring at the 44px on-screen badge size
// (44 × 0.035 ≈ 1.5); HAIRLINE_FRACTION lands on its 1px idle hairline.
// Fractions, not fixed px, so both stay proportional when the label-size
// stepper or the bird's-eye zoom scales the badge.
const RING_FRACTION = 0.035;
const HAIRLINE_FRACTION = 0.023;

// The two pills' geometry is badgeLook's (pure, for the oracles and badgeControls): pillGeometry, PILL_MARGIN.
export { PICTURE_SCALE } from "./badgeLook";
import { PICTURE_SCALE, badgeBakeBox, pillGeometry } from "./badgeLook";


function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * OPTICAL CENTRING — how far to move a glyph so it LOOKS centred.
 *
 * ⚠️ A GLYPH CENTRED BY ITS BOX CAN LOOK OFF-CENTRE (owner, 2026-09-26: "the
 * vertical alignment is still not right", the lock in its red ring). Measured
 * on the owner's screenshot, the lock's ink BOX was centred in its ring to half
 * a pixel — and its ink MASS sat 1.8 px lower: a thin shackle over a heavy
 * body. The fan beside it: mass and box within 0.3 px, and it read as centred.
 * The eye judges the mass. So a glyph is placed with the point OPTICAL_CORRECTION
 * of the way from its ink box's centre to its ink mass's centre on the chip's
 * centre — half: the box alone reads low, the mass alone over-corrects (the
 * shackle then crowds the top). Measured from the ink, not the viewBox, so a
 * drawing whose box is itself off-centre in lucide's 24-unit frame (droplets)
 * is centred too.
 *
 * Pure over an alpha raster (its centre is the chip's), so tests/oracles drive
 * it without a canvas. Returns the nudge in raster pixels.
 */
export const OPTICAL_CORRECTION = 0.5;
export function inkNudge(alpha: ArrayLike<number>, size: number, correction = OPTICAL_CORRECTION): { dx: number; dy: number } {
  let x0 = size, x1 = -1, y0 = size, y1 = -1, sum = 0, sx = 0, sy = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = alpha[y * size + x];
      if (a <= 0) continue;
      sum += a; sx += a * x; sy += a * y;
      if (a > 127) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (sum === 0 || x1 < 0) return { dx: 0, dy: 0 };
  const c = (size - 1) / 2;
  const at = (box: number, mass: number) => box + correction * (mass - box);
  return { dx: c - at((x0 + x1) / 2, sx / sum), dy: c - at((y0 + y1) / 2, sy / sum) };
}

const NUDGE_RASTER = 96;
const nudgeCache = new Map<string, { dx: number; dy: number }>();
/** An icon's optical nudge in VIEWBOX units, measured once from its own ink. */
function opticalNudge(iconKey: string): { dx: number; dy: number } {
  const cached = nudgeCache.get(iconKey);
  if (cached) return cached;
  let out = { dx: 0, dy: 0 };
  const c = typeof document !== "undefined" ? document.createElement("canvas") : null;
  const ctx = c?.getContext("2d");
  if (c && ctx) {
    c.width = c.height = NUDGE_RASTER;
    const k = NUDGE_RASTER / ICON_VIEWBOX;
    drawIcon(ctx, ICON_NODES[iconKey] ?? ICON_NODES.gauge, k, 0, "#000");
    const data = ctx.getImageData(0, 0, NUDGE_RASTER, NUDGE_RASTER).data;
    const alpha = new Uint8ClampedArray(NUDGE_RASTER * NUDGE_RASTER);
    for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
    const px = inkNudge(alpha, NUDGE_RASTER);
    out = { dx: px.dx / k, dy: px.dy / k };
  }
  nudgeCache.set(iconKey, out);
  return out;
}

function drawIcon(
  ctx: CanvasRenderingContext2D, primitives: readonly IconPrimitive[], scale: number, offset: number, strokeStyle: string,
  bold = false,
  /**
   * Cancels the INSET's effect on stroke weight — pass canvas size ÷ squircle
   * size, which is 1 whenever there is no inset.
   *
   * ⚠️ Without it a stroke stated in viewBox units renders at a weight that
   * depends on how much transparent margin the caller asked for, because
   * `scale` is derived from the squircle and the squircle is what the inset
   * shrinks. A lone Card badge insets its chip by 10% a side and a summary
   * card's cell does not, so THE SAME STYLE drew its glyphs at two weights 20%
   * apart — reported as the bold weight working on grouped badges and not on
   * single ones. One style, one weight: that is the whole job of this factor.
   */
  strokeScale = 1,
  /** The optical-centring nudge, in viewBox units (opticalNudge). */
  nudge: { dx: number; dy: number } = { dx: 0, dy: 0 },
): void {
  ctx.save();
  ctx.translate(offset + nudge.dx * scale, offset + nudge.dy * scale);
  ctx.scale(scale, scale);
  ctx.strokeStyle = strokeStyle;
  // ctx is already scaled by `scale`, so a viewBox-unit width renders
  // proportionally to the icon — see ICON_STROKE_VIEWBOX. That is also why the
  // bold weight is a viewBox constant and not a pixel one: it has to survive
  // the label-size stepper and the zoom cap without being re-derived.
  ctx.lineWidth = (bold ? ICON_STROKE_VIEWBOX_BOLD : ICON_STROKE_VIEWBOX) * strokeScale;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const [tag, attrs] of primitives) {
    ctx.beginPath();
    if (tag === "path") {
      ctx.stroke(new Path2D(attrs.d));
      continue;
    }
    if (tag === "rect") {
      const x = Number(attrs.x), y = Number(attrs.y), w = Number(attrs.width), h = Number(attrs.height);
      const rx = attrs.rx ? Number(attrs.rx) : 0;
      if (rx > 0) roundRectPath(ctx, x, y, w, h, rx);
      else ctx.rect(x, y, w, h);
    } else if (tag === "circle") {
      ctx.arc(Number(attrs.cx), Number(attrs.cy), Number(attrs.r), 0, Math.PI * 2);
    } else if (tag === "line") {
      ctx.moveTo(Number(attrs.x1), Number(attrs.y1));
      ctx.lineTo(Number(attrs.x2), Number(attrs.y2));
    }
    ctx.stroke();
  }
  ctx.restore();
}

// Baked badge images, keyed by everything that changes their pixels. Each
// value is a base64 PNG data URL of a 128px canvas, so this is real memory,
// and it is MODULE-level — it outlives the scene, so a model reload or a
// sign-out/sign-in remount inherits it rather than starting clean.
//
// Two things make it grow rather than plateau, and both arrived with the
// neutral-by-default redesign: `state` went from a 2-value flag to 4, and
// `theme` entered the key. The theme one is the leak that matters — an
// "auto" kiosk crosses into the night theme at dusk and re-bakes the entire
// set, while every light-theme entry it can never hit again stays resident
// for the life of the tab. On a wall tablet that is never reloaded, that
// repeats every single day.
//
// evictOldest() keeps it to a working set. The cap is generous — a villa's
// live badges are a few hundred entries at most, so ordinary operation never
// evicts; it only trims the dead generations a theme flip leaves behind.
// Map preserves insertion order, so the first key is the least recently
// ADDED, which for a bake-once-per-appearance cache is the right victim.
const CACHE_MAX = 600;
const cache = new Map<string, string>();

function evictOldest(): void {
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next();
    if (oldest.done) return;
    cache.delete(oldest.value);
  }
}

// Baking an INSET (a transparent margin on every side) into the image is a
// deterministic way to pad the glyph — used by the "card" badge style, whose
// squircle sits on a neutral card and needs even breathing room the Babylon
// GUI adaptWidthToChildren + control padding wouldn't give reliably. The
// classic badge passes inset 0 (the squircle fills its own control). 0.10 →
// a ~3.4 px margin at the card's 34 px render. Kept SMALL on purpose: this
// margin is the card's TOP/BOTTOM padding, and a tighter one puts the card's
// outer edge closer to the icon (a shorter, less chunky badge). The
// horizontal breathing room is restored separately via the badge's own left
// padding + the value's right padding, so left/right stay roomy.

/**
 * WHAT A BADGE PICTURE IS, BY NAME (round 9, 2.496.146). It was ten positional
 * arguments — (category, icon, state, colour, inset, ringState, suppressRing,
 * bakePx, bold, ringOfSize) — that four call sites each assembled their own
 * way, with `undefined` placeholders to reach the later ones and a boolean
 * and a fraction both deciding the ring.
 */
interface BakeSpec {
  category: Category;
  iconKey: string;
  /** The face's state (deviceActivity.badgeFace). */
  state: DeviceSurfaceState;
  /** The corner mark — what is wrong (deviceActivity.badgeMarkOf); none when absent. */
  mark?: BadgeMark | null;
  /** The bottom-right pill — the linked entity (deviceActivity.linkPillOf); none when absent. */
  linkPill?: LinkPill;
  /** A per-entity badge colour (#rrggbb) for the category's hue. */
  color?: string;
  /** A transparent margin, as a fraction of the picture (BADGE_INSET_CARD). */
  inset?: number;
  /** The ring: baked at the classic style's fractions ("baked", the default),
   *  none — the caller strokes it ("none") — or baked at this fraction of the
   *  squircle (a card-style chip: badgeLook.badgeRing ÷ its size). */
  ring?: "baked" | "none" | number;
  /** The size it is DRAWN at, in render px (badgeLook.badgeBakePx); 0: unknown. */
  bakePx?: number;
  /** The card style's heavier glyph (ICON_STROKE_VIEWBOX_BOLD). */
  bold?: boolean;
  /** The glyph's box as a fraction of the control (badgeLayout.glyphScaleFor); 1 when omitted. */
  glyphScale?: number;
}

/** The badge picture a BakeSpec describes, as a data URL (cached). */
export function badgeImage(s: BakeSpec): string {
  return badgeImageDataUrl(
    s.category, s.iconKey, s.state, s.color, s.inset ?? 0, s.mark ?? null, s.linkPill ?? null,
    s.ring === "none", s.bakePx ?? 0, s.bold ?? false, typeof s.ring === "number" ? s.ring : undefined, s.glyphScale ?? 1);
}

/** Render (and cache) the composited squircle badge for a category + glyph +
 *  live state — the single source of the app's badge icon squares (top bar,
 *  bottom bar and both badge styles all resolve to this same look, via
 *  categorySurface). `colorOverride` (a #rrggbb) is a per-entity badge colour
 *  (EntityMapping.badgeColor) substituting for the category's hue while
 *  "active". `inset` bakes a transparent margin so the squircle can sit
 *  padded inside a larger control (see BADGE_INSET_CARD). Cache key includes
 *  the current theme — fill/glyph/ring are resolved CSS custom properties
 *  (see categorySurface), so a light/dark/night switch must re-bake. */
function badgeImageDataUrl(
  category: Category, iconKey: string, state: DeviceSurfaceState, colorOverride: string | undefined, inset: number,
  /** The corner mark (BakeSpec.mark). */
  mark: BadgeMark | null,
  /** The bottom-right pill (BakeSpec.linkPill). */
  linkPill: LinkPill,
  /**
   * Bake NO ring at all — the caller is drawing it itself.
   *
   * The "card" badge style does: its Babylon Rectangle already strokes the
   * badge's edge, and this image sits INSET inside that rectangle. With a ring
   * baked here as well the badge carried two concentric outlines in the same
   * colour, a few pixels apart, with identical fill on both sides of the gap —
   * a nested-square artefact rather than the chip-inside-a-card it was meant to
   * be, and most obvious exactly where the badge is quietest (a resting badge,
   * where both outlines are the same faint hairline).
   *
   */
  suppressRing = false,
  /**
   * How large this image will actually be DRAWN, in the same render pixels
   * Babylon GUI sizes controls in. Selects the bake size off BAKE_LADDER so the
   * GUI's drawImage barely resamples — see that constant for why resampling was
   * the whole bug. Omit only if the drawn size is genuinely unknown.
   */
  pxHint = 0,
  /**
   * Draw the glyph at the heavier weight — see ICON_STROKE_VIEWBOX_BOLD.
   *
   * Passed by the CARD badge style only. It is an argument rather than a read
   * of `config.badgeStyle` because this module knows nothing about config and
   * must not start to: it is a pure canvas baker, and its cache key is the
   * complete description of the picture it returns.
   */
  boldGlyph = false,
  /**
   * The ring's weight as a fraction of the squircle — a CARD-style badge's
   * (badgeLook.badgeRing ÷ its size), so a group's chip rings like the lone
   * card beside it. Omitted: the classic style's own fractions.
   */
  ringOfSize?: number,
  /** The glyph's box as a fraction of the control (BakeSpec.glyphScale). */
  glyphScale = 1,
): string {
  const theme = typeof document !== "undefined" ? document.documentElement.getAttribute("data-theme") ?? "" : "";
  // The two pills are part of the key: two badges alike in every other
  // respect but marked differently are different pictures, and a cache that
  // conflated them would serve whichever was baked first.
  // Size is part of the key: the same badge baked for a 48px control and a
  // 128px one are different pictures, and serving the small one to the large
  // control is the blur this whole mechanism exists to remove.
  // the picture is drawn PICTURE_SCALE larger than its control (its pills' margin): baked at that size
  const px = bakeSizeFor(pxHint * PICTURE_SCALE);
  // Weight is part of the key for the same reason size is: the two weights are
  // two different pictures, and a cache that conflated them would serve
  // whichever style happened to bake first to both of them.
  const cacheKey = `${category}:${iconKey}:${state}:${mark ?? ""}:${linkPill ?? ""}:${colorOverride ?? ""}:${inset}:${suppressRing}:${theme}:${px}:${boldGlyph}:${ringOfSize ?? ""}:${glyphScale}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const canvas = document.createElement("canvas");
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext("2d");
  let url = "";
  if (ctx) {
    const surface = categorySurface(category, state, colorOverride);
    // an app's logo (badgeIconKeys.appOfKey): in its own colours on its own face, in every theme, as the brand draws
    // it; the ring and the pills are the badge's as for any glyph
    const app = appOfKey(iconKey);
    // a logo fills the face it brings (appLogos.logoFace): its own tile's colour, or white for a plain logo
    const logo = app ? logoFace(app) : undefined;
    // the pills' margin (PILL_MARGIN) outside, then the caller's own inset inside it (badgeLook.badgeBakeBox)
    const { m, size, glyphBox: inner } = badgeBakeBox(px, inset, glyphScale);
    const corner = size * BADGE_CORNER_FRACTION;

    // A face with no trustworthy state is drawn faded (categorySurface's `faded`); the pills drawn after it
    // are not — they are what the badge has to say.
    ctx.save();
    if (surface.faded) ctx.globalAlpha = FADED_ALPHA;
    roundRectPath(ctx, m, m, size, size, corner);
    ctx.fillStyle = logo ? logo.face : surface.fill;
    ctx.fill();

    // The ring, straight from the guidelines' badge table: 1px --hairline when
    // idle (and unavailable), 1.5px in the state colour when active. Every state has one — which is also what keeps a
    // resting badge legible against both a bright white ceiling and dark night
    // grass, so there is no separate hardcoded edge any more.
    if (surface.ring && !suppressRing) {
      // Floors are ONE pixel, not two, and that changed with the bake size in
      // 2.301.0. The canvas used to be a fixed 128px that the GUI then shrank,
      // so a floor of 2 there was ~0.7px once drawn and never actually bound —
      // 128 × 0.035 is 4.5. Now the canvas IS the drawn size, so a floor of 2
      // would bind on every badge below 57px and thicken every ring in the app
      // by up to 68%. At 1 the rendered result is identical to what shipped
      // before: 48 × 0.035 = 1.68px either way.
      const ringPx = ringOfSize !== undefined
        ? Math.max(1, size * ringOfSize)
        : surface.ringHairline
          ? Math.max(1, size * HAIRLINE_FRACTION)
          : Math.max(1, size * RING_FRACTION);
      ctx.save();
      roundRectPath(ctx, m + ringPx / 2, m + ringPx / 2, size - ringPx, size - ringPx, Math.max(0, corner - ringPx / 2));
      ctx.lineWidth = ringPx;
      ctx.strokeStyle = surface.ring;
      ctx.stroke();
      ctx.restore();
    }

    // ⚠️ THE GLYPH IS A FRACTION OF THE CONTROL (`inner`), NEVER OF THE INSET SQUIRCLE (owner, 2026-11-04: "the
    // entity glyph inside the entity icon shall be sized exactly the same" with or without the value beside it): a
    // lone Card badge's chip is baked inset 10% a side, a group card's cell is not, and the glyph followed the
    // squircle, so the same device's glyph was drawn 20% smaller on its own card than in a group of the same size.
    // The squircle keeps its inset (the card still shows around the chip); only the glyph no longer shrinks with it.
    // Uninset callers (inner === size) are unchanged.
    const iconScale = (inner / ICON_VIEWBOX) * iconFraction();
    const iconPx = ICON_VIEWBOX * iconScale;
    const offset = (px - iconPx) / 2;       // centred in the canvas = in the squircle
    // one stroke weight for every caller, inset or not, a group's cell included: in proportion to the glyph's box
    // (`px · glyphScale / inner`), never to the square — see drawIcon's strokeScale
    if (logo) {
      // its marks across its share of the whole squircle, kept inside its corners (owner, 2026-12-12: "consistently
      // taking the whole space in their placeholder"); filled, never stroked, each part in its colour, in order
      const side = size * logo.share;
      ctx.save();
      roundRectPath(ctx, m, m, size, size, corner);
      ctx.clip();
      ctx.translate(m + (size - side) / 2, m + (size - side) / 2);
      ctx.scale(side / ICON_VIEWBOX, side / ICON_VIEWBOX);
      for (const part of logo.marks) {
        ctx.fillStyle = part.hex;
        ctx.fill(new Path2D(part.d));
      }
      ctx.restore();
    } else {
      drawIcon(ctx, ICON_NODES[iconKey] ?? ICON_NODES.gauge, iconScale, offset, surface.glyph,
        boldGlyph, inner > 0 ? (px * glyphScale) / inner : 1, opticalNudge(iconKey));
    }
    ctx.restore();

    const pills = pillGeometry(m, size);
    // both corners' plain dot in the badge's colour: in use (top) as a linked entity on (bottom) — it was "" for the top,
    // so an "active" mark came out white (owner, 2026-10-26)
    const hue = categorySurface(category, "active", colorOverride).glyph;
    if (mark) drawPill(ctx, pills, pills.top, pillOf(mark), hue);
    if (linkPill) drawPill(ctx, pills, pills.bottom, linkPill, hue);

    url = canvas.toDataURL("image/png");
  }
  cache.set(cacheKey, url);
  evictOldest();
  return url;
}

/**
 * A badge's corner mark ALONE, as the badge bakes it (drawPill, at pillGeometry's size), for a DOM chip that draws its
 * own face: the summary bar's tiles (owner, 2026-11-21: a problem is the map badges' amber "!" mark, never the tile's
 * colour). `size` and `out` are fractions of the chip's side: the picture's side, and how far it stands outside the
 * chip's top and right edges, so the mark sits where it sits on a badge at any chip size. Cached per theme.
 */
export function markImage(mark: Exclude<BadgeMark, "active">, bakePx = 96): { src: string; size: number; out: number } {
  const unit = pillGeometry(0, 1);
  const size = 2 * (unit.r + unit.ring);
  const out = unit.r + unit.ring - unit.top.cy;
  const theme = typeof document !== "undefined" ? document.documentElement.getAttribute("data-theme") ?? "" : "";
  const cacheKey = `mark:${mark}:${theme}:${bakePx}`;
  let src = cache.get(cacheKey);
  if (src === undefined) {
    const g = pillGeometry(0, bakePx);
    const side = Math.ceil(2 * (g.r + g.ring));
    const canvas = document.createElement("canvas");
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext("2d");
    if (ctx) drawPill(ctx, g, { cx: side / 2, cy: side / 2 }, mark, "");
    src = ctx ? canvas.toDataURL("image/png") : "";
    cache.set(cacheKey, src);
    evictOldest();
  }
  return { src, size, out };
}

/**
 * One pill: ringed in the badge's ground, then a mark (its colour, its symbol in its ink — EntityCategories.markSurface),
 * or "on" (filled in the badge's colour `hue`) or "off" (hollow: a ring of `hue` round the ground).
 */
function drawPill(
  ctx: CanvasRenderingContext2D, g: ReturnType<typeof pillGeometry>, at: { cx: number; cy: number },
  pill: Exclude<LinkPill, null>, hue: string,
): void {
  const { cx, cy } = at;
  ctx.beginPath();
  ctx.arc(cx, cy, g.r + g.ring, 0, Math.PI * 2);
  ctx.fillStyle = badgeGround();
  ctx.fill();
  if (pill === "off") {
    const w = Math.max(1, g.hollowRing);
    ctx.beginPath();
    ctx.arc(cx, cy, g.r - w / 2, 0, Math.PI * 2);
    ctx.lineWidth = w;
    ctx.strokeStyle = hue;
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  ctx.arc(cx, cy, g.r, 0, Math.PI * 2);
  // "on": filled in the badge's colour, no symbol — a linked entity on, and in use (deviceActivity.pillOf)
  ctx.fillStyle = pill === "on" ? hue : markSurface(pill).fill;
  ctx.fill();
  if (pill === "on") return;
  const { symbol, ink } = markSurface(pill);
  ctx.fillStyle = ink;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.font = `700 ${Math.round(g.symbolPx)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const t = ctx.measureText(symbol);
  const ascent = t.actualBoundingBoxAscent || g.symbolPx * 0.7;
  const descent = t.actualBoundingBoxDescent || 0;
  // centred by its INK, not its em box: "!" "?" "z" and "…" have very different boxes
  ctx.fillText(symbol, cx, cy + (ascent - descent) / 2);
}
