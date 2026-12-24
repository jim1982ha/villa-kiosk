// src/babylon/NightSky.ts
// The moon and the stars, for the night half of the day/night cycle.
//
// Both are PROCEDURAL — drawn into canvas textures at runtime, no image asset
// shipped or fetched — because the add-on's target is an iPad on a villa wall
// that may have no internet at all (see CLAUDE.md's second hard rule). A star
// PNG would work on a developer's desk and simply be missing on the wall.
//
// The moon's POSITION and PHASE are computed from date + latitude/longitude in
// utils/sunCalc, never read from Home Assistant. HA's Moon integration exposes
// exactly one entity, `sensor.moon_phase`, and it is an enum — eight phase
// names, no elevation, no azimuth, no illumination (verified against a live
// install). It cannot place a moon in a sky, it is opt-in, and it must never be
// a prerequisite for anything here (skyMoment).
//
// WHERE the moon is drawn is not decided here: SkyDome places both bodies
// with one call (skyBodies.placeBodies) and hands this class the moon's
// placement to paint (paintMoon), and the night's fade for the stars
// (setNight).

import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import type { InSky } from "./skyBodies";
import { disposeGlow, drawInSky, makeGlow, type Glow } from "./skyDisc";
import type { MoonNow } from "./skyMoment";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";

const STAR_RADIUS = 470;
/** Moon disc size in world units at sky distance — about 1.7°, a little larger
 *  than the real 0.5° because a physically-sized moon is a barely visible dot
 *  on a phone and reads as a rendering artifact rather than as the moon. */
const MOON_SIZE = 11;
/** In the overview, seen from much further, the moon is drawn this much bigger. */
const OVERVIEW_MOON = 1.6;
/** The peak of the light round the moon in the overview, added to the sky. */
const MOON_GLOW = 0.25;
const MOON_TEX = 256;
// Two layers instead of per-star brightness: a large faint field plus a small
// bright one. Cheaper and more legible than modulating one field, and it is
// what actually makes a sky read as stars rather than as noise.
const STAR_DIM_COUNT = 1600;
const STAR_BRIGHT_COUNT = 220;

/** The face as seen from the north: the dark seas ([across, down, half width,
 *  half height], in moon radii) and the two bright young craters. A likeness
 *  at the size it is seen, not a map. */
const SEAS: readonly (readonly [number, number, number, number])[] = [
  [-0.28, -0.46, 0.34, 0.31],   // Imbrium
  [-0.66, -0.12, 0.26, 0.48],   // Procellarum
  [0.27, -0.42, 0.21, 0.2],     // Serenitatis
  [0.46, -0.12, 0.27, 0.23],    // Tranquillitatis
  [0.8, -0.28, 0.1, 0.14],      // Crisium
  [0.74, 0.12, 0.14, 0.22],     // Fecunditatis
  [0.53, 0.28, 0.12, 0.12],     // Nectaris
  [-0.22, 0.34, 0.26, 0.2],     // Nubium
  [-0.6, 0.42, 0.14, 0.14],     // Humorum
  [0, -0.82, 0.42, 0.06],       // Frigoris
];
const CRATERS: readonly (readonly [number, number, number])[] = [
  [-0.14, 0.68, 0.2],           // Tycho
  [-0.33, -0.16, 0.1],          // Copernicus
];

/** The bright ground between the seas. */
const MOON_GROUND = "#c9c6be";

/** Paint the moon's face, `R` pixels in radius, centred on the origin. Drawn
 *  here, not an image: the wall may have no internet. */
function paintFace(ctx: CanvasRenderingContext2D, R: number): void {
  const spot = (x: number, y: number, rx: number, ry: number, rgb: string, a: number, core: number) => {
    ctx.save();
    ctx.translate(x * R, y * R);
    ctx.scale(rx * R, ry * R);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, `rgba(${rgb},${a})`);
    g.addColorStop(core, `rgba(${rgb},${a * 0.85})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  };
  ctx.fillStyle = MOON_GROUND;
  ctx.fillRect(-R, -R, 2 * R, 2 * R);
  for (const [x, y, rx, ry] of SEAS) spot(x, y, rx * 1.4, ry * 1.4, "78,82,94", 0.72, 0.4);
  for (const [x, y, r] of CRATERS) spot(x, y, r, r, "250,248,240", 0.8, 0.25);
  // A ball, not a disc: a little darker toward its edge.
  const edge = ctx.createRadialGradient(0, 0, R * 0.55, 0, 0, R);
  edge.addColorStop(0, "rgba(40,42,52,0)");
  edge.addColorStop(1, "rgba(40,42,52,0.42)");
  ctx.fillStyle = edge;
  ctx.fillRect(-R, -R, 2 * R, 2 * R);
}

export class NightSky {
  private moon: Mesh;
  private moonMat: StandardMaterial;
  private moonTex: DynamicTexture;
  /** Whether the moon was last painted for the overview (its glow shows there
   *  only). */
  private overview = false;
  private moonGlow: Glow;
  private starLayers: { mesh: Mesh; mat: StandardMaterial; peak: number }[] = [];
  /** Last phase the texture was drawn for, so a per-minute update does not
   *  redraw an identical disc. The moon's lit fraction moves ~3% per hour, so
   *  a 1% band repaints a handful of times a night rather than 1440. */
  private drawnKey = "";

  constructor(scene: Scene) {
    // ── Stars ──────────────────────────────────────────────────────────────
    // GL POINTS, not a textured sphere — and that is the whole fix (2.228.0).
    //
    // The first attempt painted stars into a 2048x1024 texture on a sphere seen
    // from the inside. At a ~50 degree field of view you only ever see about
    // (50/360)*2048 = 284 texels stretched across ~2000 screen pixels, so every
    // dot was magnified ~7x into a soft white orb — reported as "weird white
    // orbs", which is exactly what it was. No sane texture size fixes that: the
    // sphere would need to be ~14000px wide.
    //
    // A point cloud sidesteps magnification entirely, because gl_PointSize is
    // in SCREEN pixels: a star is 1 or 2 px however near the dome is. That is
    // also how a star actually behaves — a point source with no angular size.
    //
    // Deliberately NOT the real sky for this latitude. "Simple but nice" was
    // the ask, and an invented field is honest decoration where one claimed to
    // be real would not be.
    this.starLayers.push(this.buildStarLayer(scene, "starsDim", STAR_DIM_COUNT, 2, 0.55, 0x2f6e2b1));
    this.starLayers.push(this.buildStarLayer(scene, "starsBright", STAR_BRIGHT_COUNT, 3.5, 1, 0x9e3779b));

    // ── Moon ───────────────────────────────────────────────────────────────
    this.moonTex = new DynamicTexture(
      "moonTex", { width: MOON_TEX, height: MOON_TEX }, scene, true);
    this.moonTex.hasAlpha = true;

    const moonMat = new StandardMaterial("moonMat", scene);
    moonMat.emissiveTexture = this.moonTex;
    moonMat.opacityTexture = this.moonTex;
    moonMat.disableLighting = true;
    moonMat.diffuseColor = Color3.Black();
    moonMat.specularColor = Color3.Black();
    moonMat.backFaceCulling = false;
    moonMat.alpha = 0;
    this.moonMat = moonMat;

    const moon = MeshBuilder.CreatePlane("moon", { size: MOON_SIZE }, scene);
    moon.material = moonMat;
    // BILLBOARDMODE_ALL keeps the disc facing the camera from any angle — which
    // also means Babylon owns the mesh's rotation and this cannot be spun to
    // orient the crescent. The parallactic tilt is therefore baked into the
    // TEXTURE instead (see drawMoon), which sidesteps the conflict entirely.
    moon.billboardMode = Mesh.BILLBOARDMODE_ALL;
    moon.infiniteDistance = true;      // at sky distance, like the stars (skyDisc.drawInSky)
    moon.isPickable = false;
    moon.applyFog = false;
    moon.checkCollisions = false;
    // Same reason the star layers set this: the bounding box sits at the moon's
    // position, not at the camera it actually follows, so frustum culling would
    // drop it once the camera moved far enough from the origin.
    moon.alwaysSelectAsActiveMesh = true;
    this.moon = moon;
    this.moonGlow = makeGlow(scene, "moonGlow", new Color3(0.55, 0.62, 0.75));

    this.setEnabled(false);
  }

  /** Fade the stars for the hour: 0 by day → 1 at full night, as the sky is
   *  coloured (Settings' preview included). */
  setNight(nightT: number): void {
    const night = Math.max(0, Math.min(1, nightT));
    for (const l of this.starLayers) {
      l.mat.alpha = night * l.peak;
      l.mesh.setEnabled(night > 0);
    }
  }

  /** Turn the stars with the rest of the sky (skyDisc.skyTurn). */
  turnStars(turn: Quaternion): void {
    for (const l of this.starLayers) (l.mesh.rotationQuaternion ??= Quaternion.Identity()).copyFrom(turn);
  }

  /**
   * Paint the moon where skyBodies.placeBodies put it (null: not drawn), lit
   * as `look` says; in the overview bigger, with its glow.
   */
  paintMoon(p: InSky | null, look: MoonNow, overview: boolean, turn: Quaternion): void {
    this.overview = overview;
    const alpha = p ? p.alpha : 0;
    if (p) { drawInSky(this.moon, p.dir, turn, overview ? OVERVIEW_MOON : 1); drawInSky(this.moonGlow.mesh, p.dir, turn); }
    this.moonMat.alpha = alpha;
    this.moonGlow.mat.alpha = overview ? alpha * MOON_GLOW : 0;
    this.moon.setEnabled(alpha > 0);
    this.moonGlow.mesh.setEnabled(overview && alpha > 0);
    if (!(alpha > 0)) return;

    // Redraw only when the disc would actually look different.
    const key = `${look.fraction.toFixed(2)}:${look.angle < 0 ? "w" : "n"}`
      + `:${look.parallacticAngle.toFixed(1)}`;
    if (key !== this.drawnKey) {
      this.drawnKey = key;
      this.drawMoon(look.fraction, look.angle < 0, look.parallacticAngle);
    }
  }

  /**
   * Draw the lit part of the disc.
   *
   * The terminator is an ELLIPSE, not a circle: the moon is a sphere lit from
   * the side, so the boundary is the projection of a great circle and its
   * half-width is `R·|1 − 2·lit|`. The common "overlap two circles" shortcut is
   * right only for crescents and visibly wrong for a gibbous moon.
   *
   * The lit half is drawn on the right and the whole canvas is mirrored for a
   * waning moon, then rotated by the parallactic angle — which matters a great
   * deal at this villa's latitude, where the moon sits near the zenith and the
   * crescent reads as a "smile" rather than the vertical C of higher latitudes.
   * Getting that wrong looks like a bug rather than like astronomy.
   */
  private drawMoon(fraction: number, waxing: boolean, parallacticAngle: number): void {
    const ctx = this.moonTex.getContext() as CanvasRenderingContext2D;
    const S = MOON_TEX;
    const c = S / 2;
    const R = S * 0.4;                  // margin so the halo below has room
    const lit = Math.max(0, Math.min(1, fraction));

    ctx.clearRect(0, 0, S, S);
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(parallacticAngle);
    if (!waxing) ctx.scale(-1, 1);      // mirror: lit limb faces the other way

    ctx.beginPath();
    // Lit limb: the right semicircle, top to bottom.
    ctx.arc(0, 0, R, -Math.PI / 2, Math.PI / 2, false);
    // Terminator.
    //
    // ⚠️ THE FLAG WAS INVERTED, AND THE MOON DREW ITS OWN COMPLEMENT AT EVERY
    // PHASE — a full moon as a black disc, a new moon as a bright full one.
    // Reported from the villa as "the moon is black when it should be full".
    //
    // Canvas measures angles from +x with y pointing DOWN, and the last
    // argument means ANTICLOCKWISE, which in those coordinates is DECREASING
    // angle. So π/2 → -π/2 anticlockwise passes through 0 — the RIGHT side,
    // where the lit limb already is — and SUBTRACTS from it. Sweeping the
    // other way passes through π, the left side, and ADDS. The old comment
    // had those two the wrong way round, which is how the flag came to match it.
    //   lit 1.00 → b = R,   add the left half  → full disc
    //   lit 0.50 → b = 0    → the ellipse degenerates to a line: half disc
    //   lit 0.25 → b = R/2, cut into the right → crescent
    //   lit 0.00 → b = R,   cut the whole limb → retraces it: nothing lit
    ctx.ellipse(0, 0, R * Math.abs(1 - 2 * lit), R, 0,
      Math.PI / 2, -Math.PI / 2, lit < 0.5);
    ctx.closePath();
    // A soft halo round the LIT shape, so it sits in the sky instead of being
    // pasted onto it, and the dark side stays dark.
    ctx.shadowColor = "rgba(214,226,255,0.55)";
    ctx.shadowBlur = S * 0.09;
    ctx.fillStyle = MOON_GROUND;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.clip();
    // The same face at every phase: only the lit part is mirrored, never the seas.
    if (!waxing) ctx.scale(-1, 1);
    paintFace(ctx, R);
    ctx.restore();

    this.moonTex.update();
  }

  /**
   * One layer of the field. Directions are sampled UNIFORMLY on the sphere —
   * picking a latitude at random instead would bunch every star at the poles,
   * which reads immediately as a rendering grid rather than as a sky.
   *
   * `peak` is the layer's brightness ceiling, reached at full night; `size` is
   * in screen pixels. Two layers (many faint + a few bright at 2px) is what
   * makes this legible as stars, and is simpler than modulating one field by
   * vertex colour.
   *
   * The seed is fixed, so the sky is the same every night as a real one is —
   * a field that reshuffled on every reload would read as flicker.
   */
  private buildStarLayer(
    scene: Scene, name: string, count: number, size: number, peak: number, seed: number,
  ): { mesh: Mesh; mat: StandardMaterial; peak: number } {
    let st = seed >>> 0;
    const rnd = () => {
      st = (st * 1664525 + 1013904223) >>> 0;
      return st / 0x100000000;
    };

    const positions = new Float32Array(count * 3);
    const indices: number[] = [];
    for (let i = 0; i < count; i++) {
      // Uniform on the sphere: z uniform in [-1,1], longitude uniform.
      const z = rnd() * 2 - 1;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const lon = rnd() * Math.PI * 2;
      positions[i * 3] = Math.cos(lon) * r * STAR_RADIUS;
      positions[i * 3 + 1] = z * STAR_RADIUS;
      positions[i * 3 + 2] = Math.sin(lon) * r * STAR_RADIUS;
      indices.push(i);
    }

    const mesh = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = positions as unknown as number[];
    vd.indices = indices;
    vd.applyToMesh(mesh);

    const mat = new StandardMaterial(`${name}Mat`, scene);
    // pointsCloud switches the fill mode to GL_POINTS; pointSize is in pixels.
    mat.pointsCloud = true;
    mat.pointSize = size;
    mat.disableLighting = true;
    mat.emissiveColor = new Color3(1, 1, 1);
    mat.diffuseColor = Color3.Black();
    mat.specularColor = Color3.Black();
    // Additive, so stars add light to the sky rather than punching holes in it,
    // and `alpha` scales that contribution for the dusk fade.
    mat.alphaMode = Constants.ALPHA_ADD;
    mat.alpha = 0;

    mesh.material = mat;
    mesh.infiniteDistance = true;   // pinned to the camera, like the sky dome
    mesh.isPickable = false;
    mesh.applyFog = false;
    mesh.checkCollisions = false;
    mesh.ignoreCameraMaxZ = true;
    // Its bounding box is centred on the origin, not the camera it actually
    // follows, so frustum culling would drop it whenever the camera walked away.
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.setEnabled(false);

    return { mesh, mat, peak };
  }

  setEnabled(on: boolean): void {
    this.moon.setEnabled(on && this.moonMat.alpha > 0);
    this.moonGlow.mesh.setEnabled(on && this.overview && this.moonMat.alpha > 0);
    for (const l of this.starLayers) l.mesh.setEnabled(on && l.mat.alpha > 0);
  }

  dispose(): void {
    this.moon.dispose();
    this.moonMat.dispose();
    this.moonTex.dispose();
    disposeGlow(this.moonGlow);
    for (const l of this.starLayers) { l.mesh.dispose(); l.mat.dispose(); }
  }
}
