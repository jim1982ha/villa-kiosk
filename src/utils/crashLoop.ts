// src/utils/crashLoop.ts
// This device's record of the 3D villa's loads (localStorage, which survives an out-of-memory kill): each load attempt
// stands until it ends, so one left standing is a page killed while opening the villa (diagnostics' top note says why
// nothing else can see that). The 3D view checks it before it starts; deviceVerdict reads it to choose the view.
// The same stored record keeps what diagnostics notes as a load runs (phase, model, last error): readDiag/writeDiag.

import { readJson, writeJson } from "@/utils/storedJson";

const DIAG_KEY = "villa-kiosk:diag";
// ⚠️ ONE LOAD THAT NEVER ENDED STOPS THE NEXT (owner, 2026-11-24: opening the villa crashed a TV, and the next try
// would have crashed it again; two in 90 s caught an iPhone reload loop but never a device reopened by hand). Only a
// page killed mid-load leaves its attempt standing (a reload, a hidden page, a caught error all end theirs), so one
// is already the signal; "Try once more" clears it. The window only forgets a kill from another day.
const CRASH_LOOP_THRESHOLD = 1;
const CRASH_LOOP_WINDOW_MS = 6 * 3600_000;

export type LoadPhase =
  | "engine-init"
  | "fetch-config"
  | "fetch-model"
  | "import-mesh"      // Babylon ImportMeshAsync: Draco decode + texture decode + GPU upload — the usual OOM point
  | "post-process"
  | "ready";

export interface CapturedError {
  code: string;
  message: string;
  stack?: string;
  source?: string;
  at: number;
}

/** One scene-load start. `id` tells two starts apart, so ending one never drops another's. */
interface StoredAttempt { id: string; at: number }

export interface DiagState {
  attempts: StoredAttempt[];        // the scene-load starts that have not ended yet
  phase?: LoadPhase;                // furthest phase reached on the last attempt
  model?: { path?: string; bytes?: number; sha256?: string };
  lastError?: CapturedError | null; // most recent captured JS error (may predate a crash)
  /** How far the last import got (ModelLoader.importSoFar), kept as it runs: what a killed page reached. */
  progress?: Record<string, number | string> | null;
  contextLosses?: number;
}

/** A stored attempt, or none. A bare number is the format before attempts had an id: its start time is its id. */
function storedAttempt(a: unknown): StoredAttempt[] {
  if (typeof a === "number" && Number.isFinite(a)) return [{ id: String(a), at: a }];
  const o = a as Partial<StoredAttempt> | null;
  return o && typeof o === "object" && typeof o.id === "string" && typeof o.at === "number" ? [{ id: o.id, at: o.at }] : [];
}

export function readDiag(): DiagState {
  const s = readJson<DiagState>(DIAG_KEY, (v): v is DiagState => !!v && typeof v === "object");
  if (!s) return { attempts: [] };
  return { ...s, attempts: Array.isArray(s.attempts) ? s.attempts.flatMap(storedAttempt) : [] };
}

export function writeDiag(patch: Partial<DiagState>): void {
  // Storage full/blocked: diagnostics are best-effort.
  writeJson(DIAG_KEY, { ...readDiag(), ...patch });
}

/** Recent (in-window) load starts that never ended. */
function recentAttempts(now = Date.now()): StoredAttempt[] {
  return readDiag().attempts.filter((a) => now - a.at < CRASH_LOOP_WINDOW_MS);
}

/** True when the scene has already failed to load repeatedly in quick
 *  succession — call BEFORE building the scene so the caller can bail instead
 *  of triggering another crash. */
export function isCrashLooping(): boolean {
  return recentAttempts().length >= CRASH_LOOP_THRESHOLD;
}

export function crashLoopInfo(): { count: number; sinceMs: number } {
  const a = recentAttempts();
  return { count: a.length, sinceMs: a.length ? Date.now() - Math.min(...a.map((x) => x.at)) : 0 };
}

/**
 * How a load attempt ended. "ready": the villa is on screen (every attempt still open is dropped: this device copes
 * with the model, so an earlier one cannot have been a crash). "failed": an error this page caught and shows itself
 * (WebGL refused, a broken model, a fetch refused, the context lost before ready). "left": the load stopped by the
 * page's own code (the canvas unmounted, the page hidden or closed, no model to show).
 */
export type LoadOutcome = "ready" | "failed" | "left";

export interface LoadAttempt {
  /** Ends the attempt; only the first call counts. True when this call ended it. */
  end(outcome: LoadOutcome): boolean;
  readonly ended: boolean;
}

/**
 * Start a scene-load attempt. It is stored until it ends, and every way the load can stop ends it, so the only
 * attempts left standing are the loads whose page was killed before it could run any code again (an out-of-memory
 * kill): those, and only those, count towards the crash loop.
 * ⚠️ A FAILURE THIS PAGE CAUGHT WAS CALLED OUT OF MEMORY (owner, 2026-11-12): a GLB with a texture missing its image
 * failed at import twice with its own MODEL_LOAD_FAILED; the third opening said "The device most likely ran out of
 * memory". A WebGL refusal never dropped its attempt at all, and the drop took the LAST attempt, not its own.
 */
export function startLoadAttempt(now = Date.now()): LoadAttempt {
  const id = `${now}-${Math.random().toString(36).slice(2, 8)}`;
  writeDiag({ attempts: [...recentAttempts(now), { id, at: now }], phase: "engine-init" });
  let ended = false;
  return {
    get ended() { return ended; },
    end(outcome) {
      if (ended) return false;
      ended = true;
      if (outcome === "ready") writeDiag({ attempts: [], phase: "ready", lastError: null });
      else writeDiag({ attempts: readDiag().attempts.filter((a) => a.id !== id) });
      return true;
    },
  };
}

/** Manual "try again": reset the loop counter so the next load runs normally. */
export function clearCrashLoop(): void {
  writeDiag({ attempts: [] });
}
