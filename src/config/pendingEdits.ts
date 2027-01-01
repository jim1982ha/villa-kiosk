// src/config/pendingEdits.ts
// A dialog's draft: what its controls changed and have not saved, in ONE store per dialog (hooks/useDraftedSlice), so
// the dialog's Save, Cancel and Back see every one of them. How each setting reaches it is the table's
// (config/dialogSettings: its kind); this is the store the table's kinds fill.
//
//   - its LEDGER: what the dialog's own writes changed in the config, item by item, and the value before (configSlice
//     recordEdit). Cancel puts exactly those back; a write from elsewhere never enters it (2.496.499).
//   - its WAITING ENTRIES, one per setting, each of one kind (`Kind`, internal): a value being typed (written after the
//     one pause, config/dialogSettings TYPED_DELAY_MS), a change held for the villa itself (sent by Save only), a choice
//     applied once Save has succeeded, or such a choice set back over the dialog under this one.
//
// ⚠️ NOTHING A DIALOG CHANGES LEAVES THIS DEVICE BEFORE SAVE (architecture review, 2026-12-05): its writes land in this
// device's config at once (the 3D view and every screen here preview them), but every open dialog's unsaved items are
// put back in what the shared store is sent (`withUnsavedPutBack`, read by config/DeviceConfigSync), so other tablets,
// the villa's stored settings and the VESTA Agent see a change only once Save forgets it from the ledger. Maintenance
// mode was pushed to every tablet 0.9 s after the tap, and a Cancel still left the Agent seeing it for a moment.
//
// Pure, no React: hooks/useDraftedSlice subscribes to it; tests/oracles/dialog_settings.mjs drives it by value.

import type { AppConfig } from "./AppConfig";
import type { ConfigEdit } from "./mappingEdits";
import type { RemoteChange } from "./deviceConfig";
import {
  EMPTY_LEDGER, ledgerDirty, ledgerOnRemote, recordEdit, revertLedger, type DraftLedger, type ReplacedSubject,
} from "./configSlice";
import { TYPED_DELAY_MS } from "./dialogSettings";

/** A write, as ConfigContext takes it. */
export type PendingWrite = Partial<AppConfig> | ConfigEdit;

/** A change sent to the villa itself when the dialog is saved (a list of who gets the messages): what went wrong, in
 *  words, or null once it landed. */
export type VillaSend = () => Promise<string | null>;

/** The kinds of waiting entry, told apart by their kind, never by which optional field is set. */
const Kind = {
  /** A value typed: shown at once, written after the pause (`write` null: nothing to write, a half-typed number). */
  Typed: "typed",
  /** A change for the villa itself: no timer, sent by Save only. */
  Held: "held",
  /** A choice applied once the dialog's Save has fully succeeded: no timer, never sent on its own. */
  AfterSave: "afterSave",
  /** A choice set back to what it is, in a dialog opened over another: handed over, it clears the other's choice. */
  Clears: "clears",
} as const;

type Entry =
  | { kind: typeof Kind.Typed; shown: unknown; write: PendingWrite | null; unwritable?: string; timer: ReturnType<typeof setTimeout> }
  | { kind: typeof Kind.Held; shown: unknown; send: VillaSend }
  | { kind: typeof Kind.AfterSave; shown: unknown; apply: () => void }
  | { kind: typeof Kind.Clears; shown: unknown };

// ── THE OPEN DIALOGS, ONE ANSWER ───────────────────────────────────────────
// ⚠️ WHICH DIALOG A DIALOG IS OPENED OVER (architecture review, 2026-11-25): Advanced Settings over Settings was told
// four ways, and a Save-only change made in it was sent at Back past Settings' Save. Every open dialog's store, with the
// order it was made in; the one under a dialog is the latest made before it that is still open. The same list is what
// the shared store is sent without (`withUnsavedPutBack`).
const OPEN = new Set<PendingEdits>();
const heard = new Set<() => void>();
let made = 0;
/** Moves when a dialog opens or closes, or when what an open one has not saved changes outside a config write. */
let openVersion = 0;
function openChanged(): void {
  openVersion++;
  for (const l of heard) l();
}
/** Hear dialogs open and close, and their unsaved changes forgotten (Save, Cancel); returns the unsubscribe. */
export const subscribeOpenDialogs = (l: () => void): (() => void) => {
  heard.add(l);
  return () => { heard.delete(l); };
};
export const openDialogsVersion = (): number => openVersion;
/** What a choice (`afterSave`) shows in the newest open dialog (set there, else waiting in one under it); undefined
 *  when none waits. What this device previews while it waits, behind the dialogs (deviceVerdict shownDeviceView): Save
 *  keeps it, Cancel drops it and the screen goes back. Heard through subscribeOpenDialogs. */
export function chosenInOpenDialogs(key: string): unknown {
  let top: PendingEdits | null = null;
  for (const s of OPEN) if (!top || s.order > top.order) top = s;
  return top?.chosen(key);
}

/** Does any open dialog hold a change not yet saved (or a value still waiting to be written)? */
export const anyDialogUnsaved = (config: AppConfig): boolean => [...OPEN].some((s) => s.dirtyOn(config));

/**
 * The config as the villa may see it: every open dialog's unsaved items put back as they were before it changed them
 * (newest dialog first, so the oldest "before" wins). What config/DeviceConfigSync sends the shared store: a dialog's
 * change reaches other tablets, the villa's stored settings and the VESTA Agent at its Save, never before. The same
 * config when no open dialog has changed anything.
 */
export function withUnsavedPutBack(config: AppConfig): AppConfig {
  const open = [...OPEN].filter((s) => Object.keys(s.ledger).length > 0).sort((a, b) => b.order - a.order);
  let out = config;
  for (const s of open) out = { ...out, ...revertLedger(s.ledger, out) } as AppConfig;
  return out;
}

export class PendingEdits {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  /** How a waiting value is written when its pause ends, or on flush (the dialog's own write). */
  write: (w: PendingWrite) => void;
  /** The config keys the dialog edits: the only ones its ledger records. */
  keys: readonly string[];
  /** The one pause of a typed value (config/dialogSettings TYPED_DELAY_MS; a test shortens it). */
  readonly typedDelayMs: number;
  /** What this dialog's own writes changed, item by item (configSlice recordEdit). */
  ledger: DraftLedger = EMPTY_LEDGER;
  /** The order the dialog was made in: the one under it is the latest made before it. */
  readonly order = made++;

  /** How the dialog says a value it could not take (the villa view's notice: hooks/useDraftedSlice).
   *  ⚠️ IT WAS SILENT (owner, 2026-11-10: a save that did not happen says so). */
  say: (line: string) => void = () => {};

  constructor(write: (w: PendingWrite) => void, keys: readonly string[] = [], typedDelayMs = TYPED_DELAY_MS) {
    this.write = write;
    this.keys = keys;
    this.typedDelayMs = typedDelayMs;
  }

  // ── open and closed ──
  /** The dialog is on screen: a dialog made after it is over it, and its unsaved changes stay on this device. */
  open(): void { OPEN.add(this); openChanged(); }
  /** The dialog is gone. */
  closed(): void { OPEN.delete(this); openChanged(); }
  /** The store of the dialog this one was opened over, while both are open: where its changes waiting for Save go on
   *  Back, and what a choice shows until it is changed here. */
  get under(): PendingEdits | null {
    if (!OPEN.has(this)) return null;
    let below: PendingEdits | null = null;
    for (const s of OPEN) if (s.order < this.order && (!below || s.order > below.order)) below = s;
    return below;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private changed(): void {
    this.version++;
    for (const l of this.listeners) l();
    // a choice set, handed on, dropped or applied: what this device previews moves (chosenInOpenDialogs)
    const choices = JSON.stringify([...this.entries].filter(([, e]) => e.kind === Kind.AfterSave || e.kind === Kind.Clears)
      .map(([k, e]) => [k, e.shown]));
    if (choices !== this.choicesSaid) { this.choicesSaid = choices; if (OPEN.has(this)) openChanged(); }
  }
  /** The choices as last heard (changed): open dialogs' listeners hear only when they move. */
  private choicesSaid = "[]";

  /** Moves on every change: what a section reading several of its values subscribes to (usePendingStore). */
  version = 0;

  /** How many values are waiting (dirty while any is). */
  get size(): number { return this.entries.size; }

  // ── the ledger ──
  /** A write of the dialog's own control landed (ConfigContext editByDialog, inside the config's update). */
  record(prev: AppConfig, next: AppConfig): void {
    this.ledger = recordEdit(this.ledger, this.keys as readonly (keyof AppConfig)[], prev, next);
  }
  /** A change from another tablet (configSlice ledgerOnRemote): what Cancel puts back follows it. Returns the items of
   *  this dialog it took over, for the dialog to say. */
  heardRemote(current: AppConfig, change: RemoteChange): ReplacedSubject[] {
    const r = ledgerOnRemote(this.ledger, current, change);
    if (r.ledger !== this.ledger) { this.ledger = r.ledger; openChanged(); }
    return r.replaced;
  }
  /** Anything this dialog changed and has not put back, or anything waiting. */
  dirtyOn(config: AppConfig): boolean {
    return this.entries.size > 0 || ledgerDirty(this.ledger, config);
  }

  // ── the waiting entries ──
  /** What `key`'s field shows while its value waits; undefined when nothing waits. */
  shown(key: string): unknown { return this.entries.get(key)?.shown; }

  /** The write waiting under `key`, if any. */
  writeOf(key: string): PendingWrite | null | undefined {
    const e = this.entries.get(key);
    return e?.kind === Kind.Typed ? e.write : undefined;
  }

  private put(key: string, entry: Entry | null): void {
    const was = this.entries.get(key);
    if (was?.kind === Kind.Typed) clearTimeout(was.timer);
    if (entry) this.entries.set(key, entry);
    else this.entries.delete(key);
    this.changed();
  }

  /** A value typed: shown at once, written after the one pause (a further value for the key restarts it).
   *  `unwritable`: what to say if it is let go with nothing to write (`write` null). */
  stage(key: string, shown: unknown, write: PendingWrite | null, unwritable?: string): void {
    this.put(key, { kind: Kind.Typed, shown, write, unwritable, timer: setTimeout(() => this.commit(key), this.typedDelayMs) });
  }

  /** `e` is let go: its write if it is a typed value with one; said when it had none and has words for it. */
  private letGo(e: Entry): PendingWrite | null {
    if (e.kind !== Kind.Typed) return null;
    if (!e.write && e.unwritable) this.say(e.unwritable);
    return e.write;
  }

  /** A change to send to the villa on Save, shown at once (`shown`): never on a timer, Cancel drops it. */
  hold(key: string, shown: unknown, send: VillaSend): void {
    this.put(key, { kind: Kind.Held, shown, send });
  }

  /** A choice applied only once Save has succeeded, every held send landed (this device's view): shown at once, Save
   *  lights, Cancel drops it. `apply` null: set back to what it is, so nothing waits (here, and in the dialog under
   *  this one once handed over). */
  afterSave(key: string, shown: unknown, apply: (() => void) | null): void {
    if (apply) this.put(key, { kind: Kind.AfterSave, shown, apply });
    else if (this.under?.chosen(key) !== undefined) this.put(key, { kind: Kind.Clears, shown });
    else this.put(key, null);
  }

  /** What a choice (`afterSave`) shows: set here, else waiting in the dialog under this one; undefined when none. */
  chosen(key: string): unknown {
    const e = this.entries.get(key);
    return e && (e.kind === Kind.AfterSave || e.kind === Kind.Clears) ? e.shown : this.under?.chosen(key);
  }

  /** Run every choice waiting for a successful Save, and forget it. */
  applySaved(): void {
    for (const [key, e] of [...this.entries]) {
      if (e.kind !== Kind.AfterSave && e.kind !== Kind.Clears) continue;
      this.entries.delete(key);
      if (e.kind === Kind.AfterSave) e.apply();
    }
    this.changed();
  }

  /** The held changes, in the order they were first made, left in place until each one lands (`forget`). */
  held(): [string, VillaSend][] {
    return [...this.entries].flatMap(([key, e]) => (e.kind === Kind.Held ? [[key, e.send] as [string, VillaSend]] : []));
  }

  /** `key` waits no more: its held change landed, or it is back to what the villa holds. */
  forget(key: string): void {
    if (this.entries.has(key)) this.put(key, null);
  }

  /** Write `key`'s waiting value now (leaving the field, Enter, a drag released, its pause over); a held change is
   *  sent and a choice applied (only as the dialog goes away without Save or Cancel: `flushAll`). */
  commit(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    this.put(key, null);
    const write = this.letGo(e);
    if (write) this.write(write);
    if (e.kind === Kind.Held) void e.send();
    if (e.kind === Kind.AfterSave) e.apply();
  }

  /** Write every waiting value now: the dialog goes away without Save or Cancel. Its held changes are sent and its
   *  choices applied, as every change of a dialog closed that way is kept. */
  flushAll(): void {
    for (const key of [...this.entries.keys()]) this.commit(key);
  }

  /** Hand every change that waits for Save (held sends, choices) to `under`, the dialog this one was opened over
   *  (Advanced Settings' Back to Settings): its Save sends and applies them, its Cancel drops them. */
  handOver(under: PendingEdits): void {
    for (const [key, e] of [...this.entries]) {
      if (e.kind === Kind.Held) under.hold(key, e.shown, e.send);
      else if (e.kind === Kind.AfterSave) under.afterSave(key, e.shown, e.apply);
      else if (e.kind === Kind.Clears) under.afterSave(key, e.shown, null);
      else continue;
      this.entries.delete(key);
    }
    this.changed();
  }

  /** Back, or the dialog going away without Save or Cancel: what is being typed is written, and opened over another
   *  dialog, every change waiting for Save is handed to it; on its own, those are kept (sent, applied). Its ledger
   *  goes with it: the dialog under it recorded the same writes. */
  close(): void {
    const below = this.under;
    if (below) this.handOver(below);
    this.flushAll();
  }

  /** Take every value waiting its pause out without writing it, for Save to write as kept (held changes and choices
   *  stay). `whole` false: one of them had nothing to write and was said (`say`), so Save's window stays for the line
   *  to be read. */
  take(): { writes: PendingWrite[]; whole: boolean } {
    const writes: PendingWrite[] = [];
    let whole = true;
    for (const [key, e] of [...this.entries]) {
      if (e.kind !== Kind.Typed) continue;
      clearTimeout(e.timer);
      const write = this.letGo(e);
      if (write) writes.push(write);
      else if (e.unwritable) whole = false;
      this.entries.delete(key);
    }
    this.changed();
    return { writes, whole };
  }

  /**
   * Save: what is typed is written as kept (`keep`: the config's plain update, never recorded as a change to cancel),
   * the ledger forgotten (from then on the shared store is sent it: `withUnsavedPutBack`), the held changes sent, and
   * the choices applied once every one landed. `true` at once with nothing held, `false` when a number typed was none;
   * with held changes, a promise of whether all of it was kept and what went wrong, in words (a refused change stays
   * held, for Save again or Cancel).
   */
  save(keep: (w: PendingWrite) => void): boolean | Promise<{ kept: boolean; problems: string[] }> {
    const { writes, whole } = this.take();
    for (const write of writes) keep(write);
    this.ledger = EMPTY_LEDGER;
    openChanged();
    const held = this.held();
    if (held.length === 0) {
      if (whole) this.applySaved();
      return whole;
    }
    return Promise.all(held.map(async ([key, send]) => {
      const said = await send().catch(() => "The change could not be saved. Retry.");
      if (said === null) this.forget(key);
      return said;
    })).then((said) => {
      const problems = said.filter((s): s is string => s !== null);
      // a choice waits for every send: after a refused one, Cancel can still take it back
      const kept = problems.length === 0 && whole;
      if (kept) this.applySaved();
      return { kept, problems };
    });
  }

  /** Cancel: every waiting value and held change dropped (their timers with them: a timer left would write it back
   *  after the undo), and exactly what this dialog changed put back through `keep` (the config's plain update, on the
   *  config as it is when it lands), so this device follows; none of it had left the device. Returns the undo. */
  cancel(keep: (w: PendingWrite) => void): ConfigEdit {
    this.drop();
    const undo = this.ledger;
    const edit: ConfigEdit = (now) => revertLedger(undo, now);
    keep(edit);
    this.ledger = EMPTY_LEDGER;
    openChanged();
    return edit;
  }

  /** Every waiting value and every held change dropped, timers with them. */
  drop(): void {
    for (const e of this.entries.values()) if (e.kind === Kind.Typed) clearTimeout(e.timer);
    this.entries.clear();
    this.changed();
  }
}
