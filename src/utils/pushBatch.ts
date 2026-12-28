// src/utils/pushBatch.ts
// Live Home Assistant state events, batched for React.
//
// ⚠️ ONE OBJECT SPREAD AND ONE FULL RE-RENDER PER EVENT (2.496.197). The state
// store did `setEntities((prev) => ({ ...prev, [id]: ns }))` for every
// `state_changed` — several a second in a villa this size — and `entities`
// is the context value every useHA() reader keys on, so each event re-ran
// villaDevices (twice), the summary tiles, the villa summary, the weather
// station search and the attention list. The reconnect path had been diffed
// and instrumented for exactly this reason; the live path never was.
//
// The 3D layer is NOT behind this: badges, lights and fans take each event
// synchronously through the store's imperative `notify`. Only what React
// renders waits: `windowMs` at most, or a little over PATIENT_MS for an event
// that says it can (2026-12-28).
//
// Pure: the store gives it a clock and a scheduler, so the rule ("the newest
// state per entity, drained once per window") is driven by value.

/** Whether a state is a figure (a power, a load, a signal): it reports again and again, and no single report of it
 *  tells a person anything the next will not. */
export const isFigure = (state: string | undefined): boolean => !!state && state.trim() !== "" && Number.isFinite(Number(state));

/** How long an event that can wait does; one that cannot, coming at the end of it, adds its own window. */
export const PATIENT_MS = 2000;

export class PushBatch<T extends { entity_id: string }> {
  private readonly pending = new Map<string, T>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the armed drain is a patient one: an event that cannot wait brings it forward. */
  private patient = false;
  /** Held: states are kept, newest per entity, and nothing drains until release() (the page is hidden). */
  private held = false;
  private readonly windowMs: number;
  private readonly drain: (batch: ReadonlyMap<string, T>) => void;
  private readonly schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly cancel: (t: ReturnType<typeof setTimeout>) => void;

  // No parameter properties: Node's type stripping (the oracles) refuses them.
  //
  // ⚠️ THE DEFAULTS ARE ARROWS, NOT THE BARE `setTimeout` (2.496.204). A bare
  // `setTimeout` stored on the instance is called as `this.schedule(...)`,
  // i.e. with a PushBatch as `this` — and in a browser that is
  // "TypeError: Illegal invocation" (window functions refuse a foreign
  // `this`). Node does not care, so tsc and the oracle were green while
  // every state_changed event on the wall threw inside the store BEFORE
  // notify(): no state reached the badges or React, the error reporter
  // posted one telemetry event per HA event, and the kiosk read as dead.
  // patient_updates.mjs runs the batch through a scheduler that enforces the
  // browser's rule.
  constructor(
    windowMs: number,
    drain: (batch: ReadonlyMap<string, T>) => void,
    schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = (fn, ms) => setTimeout(fn, ms),
    cancel: (t: ReturnType<typeof setTimeout>) => void = (t) => clearTimeout(t),
  ) {
    this.windowMs = windowMs; this.drain = drain; this.schedule = schedule; this.cancel = cancel;
  }

  /** Take an event. The newest state per entity wins within a window; the
   *  first event of a window arms the drain. `patient`: it can wait PATIENT_MS
   *  for one that cannot, and leaves with it (owner, 2026-12-28: 81 of 102
   *  redraws of his page carried no device of the map). */
  push(state: T, patient = false): void {
    this.pending.set(state.entity_id, state);
    if (this.held || (this.timer !== null && (patient || !this.patient))) return;
    if (this.timer !== null) this.cancel(this.timer);
    this.patient = patient;
    this.timer = this.schedule(() => this.flush(), patient ? PATIENT_MS : this.windowMs);
  }

  /** The window's drain. */
  private flush(): void {
    if (this.timer !== null) { this.cancel(this.timer); this.timer = null; }
    if (this.pending.size === 0) return;
    const batch = new Map(this.pending);
    this.pending.clear();
    this.drain(batch);
  }

  /** Keep what arrives without draining it until release(). */
  hold(): void {
    this.held = true;
    if (this.timer !== null) { this.cancel(this.timer); this.timer = null; }
  }

  /** Drain what was kept while held, at once, and batch per window again. */
  release(): void {
    if (!this.held) return;
    this.held = false;
    this.flush();
  }

  /** Forget what is pending without draining (the store is being disposed). */
  dispose(): void {
    if (this.timer !== null) { this.cancel(this.timer); this.timer = null; }
    this.pending.clear();
  }

  /** `base` with the pending states laid over it — what an imperative reader
   *  (a badge being built between two drains) must see. Allocates only while
   *  something is pending. */
  overlay(base: Record<string, T>): Record<string, T> {
    if (this.pending.size === 0) return base;
    return { ...base, ...Object.fromEntries(this.pending) };
  }
}
