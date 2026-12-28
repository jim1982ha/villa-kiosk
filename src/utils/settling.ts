// src/utils/settling.ts
// A value that never stops changing, followed at most once every so often: at once after a quiet stretch, else when the
// stretch is over, with the value as it stands then, so the last one is never missed. PURE; hooks/useStateSince.ts uses it.

export class Settling {
  private held = "";
  private at = -Infinity;
  private readonly everyMs: number;
  constructor(everyMs: number) { this.everyMs = everyMs; }
  /** What to follow at `now`, the value being `want`; `wait`: how long until `want` is due, 0 when it is followed. */
  follow(want: string, now: number): { held: string; wait: number } {
    if (want !== this.held) {
      const wait = this.at + this.everyMs - now;
      if (wait > 0) return { held: this.held, wait };
      this.held = want; this.at = now;
    }
    return { held: this.held, wait: 0 };
  }
}
