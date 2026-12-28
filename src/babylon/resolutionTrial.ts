// src/babylon/resolutionTrial.ts
// THE FAIR TEST: does drawing softer make THIS device faster? (owner, 2026-12-28: "Once the villa has loaded and is still,
// VESTA would draw a few pictures at each sharpness, compare them, and lower it only if that is clearly faster.")
//
// ⚠️ IT WAS DECIDED FROM ONE READING, TAKEN AS THE VILLA OPENED: his Mac's Safari drew a picture in 77 ms then, the page
// perhaps still loading, so every move of the session was drawn at 1539 dots of 2880, and nothing ever compared the two.
//
// Four short runs, sharp, soft, soft, sharp: what is still loading slows the first ones most, and this order gives both
// their share of it. What is timed is the GAP between two pictures, never the drawing call: the graphics card works beside
// the page, and only the gap says what a person sees. A run's first picture (the canvas has just been resized) and its
// longest gap are left out. A finger on the villa, a hidden page or runs that disagree with their twin throw the try away;
// the next one waits for the villa to be still again. ⚠️ A GAIN IS FOUND TWICE: hiccups that happen to fall on the sharp
// runs look like one, and what it decides holds for the session, so the second try runs the other way round; "no gain" changes nothing, and once is enough. After TRIES of them nothing is known: the governor's
// valve decides from the moves meanwhile, and asks again after a slow one.
//
// PURE: no Babylon import. tests/oracles/resolution_trial.mjs plays devices through it.

export interface TrialResult {
  /** A picture's time at the sharpness moves start with, and at the softest one (ms). */
  sharpMs: number; softMs: number;
  /** The two scalings compared. */
  sharp: number; soft: number;
}

/** Drawing softer must shorten a picture's time by this share to be worth its softness. */
export const CLEARLY_FASTER = 0.2;
export const clearlyFaster = (r: TrialResult): boolean => r.softMs <= r.sharpMs * (1 - CLEARLY_FASTER);

/** Since the villa showed, and since the last touch, before a try. */
export const SETTLE_MS = 3000;
export const STILL_MS = 1000;
/** Between a try thrown away and the next. */
export const RETRY_MS = 5000;
const TRIES = 4;
const RUNS = [true, false, false, true] as const;   // sharp?
/** Gaps kept in a run, its longest then left out. */
const KEPT = 5;
/** Twin runs further apart than this say the device was busy with something else. */
export const STEADY = 0.3;
/** A gap longer than this is the page resuming, not a picture. */
export const RESUME_MS = 400;

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const agree = (a: number, b: number): boolean => Math.abs(a - b) <= STEADY * Math.min(a, b);

export interface TrialOptions {
  now: number;
  /** A try begins: the still picture's own sharpness put aside; the sharpest scaling moves may be drawn at. */
  begin(): number;
  /** The softest scaling ever used. */
  soft: number;
  set(level: number): void;
  /** A try is over, or thrown away: the scaling as it was, AND A PICTURE DRAWN. ⚠️ Changing the scaling empties the canvas,
   *  and a still villa draws nothing by itself: it stayed blank until the next try (review, 2026-12-28). */
  restore(): void;
  /** The view shown: a try, and the one that confirms it, are one view's. */
  view(): string;
  done(result: TrialResult | null, view: string): void;
}

export class ResolutionTrial {
  private waitUntil: number;
  private tries = 0;
  private running = false;
  private run = 0;
  private drawn = 0;
  private last = 0;
  private gaps: number[] = [];
  private means: number[] = [];
  private sharp = 0;
  private view = "";
  /** A gain found once, waiting for the next try to find it too. */
  private first: TrialResult | null = null;

  private readonly opts: TrialOptions;

  constructor(opts: TrialOptions) { this.opts = opts; this.waitUntil = opts.now + SETTLE_MS; }

  /** One tick of the render loop: true when this picture is the trial's (draw it, and nothing else this tick).
   *  `stillMs`: how long since the villa was last touched. */
  step(now: number, stillMs: number): boolean {
    if (!this.running) {
      if (now < this.waitUntil || stillMs < STILL_MS) return false;
      this.running = true; this.run = 0; this.drawn = 0; this.means = []; this.gaps = [];
      const view = this.opts.view();
      if (view !== this.view) { this.view = view; this.first = null; }
      this.sharp = this.opts.begin();
    } else {
      const gap = now - this.last;
      if (stillMs < STILL_MS || this.opts.view() !== this.view) { this.stop(now, false); return false; }
      if (gap > RESUME_MS) { this.stop(now, true); return false; }
      if (this.drawn > 1) this.gaps.push(gap);
      if (this.gaps.length === KEPT) {
        this.gaps.sort((a, b) => a - b);
        this.means.push(mean(this.gaps.slice(0, -1)));
        this.gaps = []; this.drawn = 0; this.run += 1;
        if (this.run === RUNS.length) { this.finish(now); return false; }
      }
    }
    // the try that confirms a gain runs the other way round: soft, sharp, sharp, soft
    if (this.drawn === 0) this.opts.set(RUNS[this.run] === !this.first ? this.sharp : this.opts.soft);
    this.drawn += 1;
    this.last = now;
    return true;
  }

  private end(): void { if (this.running) { this.running = false; this.opts.restore(); } }

  /** A try thrown away. One a person's touch ended does not count: it says nothing about the device. */
  private stop(now: number, counts: boolean): void {
    this.end();
    if (counts) this.first = null;
    this.waitUntil = now + RETRY_MS;
    if (counts && ++this.tries >= TRIES) this.opts.done(null, this.view);
  }

  private finish(now: number): void {
    const [a, b, c, d] = this.means;
    if (!agree(a, d) || !agree(b, c)) { this.stop(now, true); return; }
    this.end();
    const outer = (a + d) / 2, inner = (b + c) / 2;
    const r: TrialResult = { sharpMs: this.first ? inner : outer, softMs: this.first ? outer : inner, sharp: this.sharp, soft: this.opts.soft };
    if (!clearlyFaster(r)) { this.opts.done(r, this.view); return; }
    const first = this.first;
    if (!first || !agree(first.sharpMs, r.sharpMs)) { this.first = r; this.waitUntil = now + STILL_MS; if (++this.tries >= TRIES) this.opts.done(null, this.view); return; }
    this.opts.done({ ...r, sharpMs: (first.sharpMs + r.sharpMs) / 2, softMs: (first.softMs + r.softMs) / 2 }, this.view);
  }
}
