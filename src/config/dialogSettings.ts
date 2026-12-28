// src/config/dialogSettings.ts
// ⚠️ ONE WAY A DIALOG'S CONTROL CHANGES A SETTING (architecture review, owner approved 2026-12-05, Settings item 1).
// Settings and Advanced Settings wrote a setting in six ways, each picked by the control: the slice's set with a
// half-second wait, the same set "now", a field's own pending value, the config's plain update that counted as the
// dialog's only because it sat inside a wrapper, a change held for the villa, and a choice applied after Save. So when a
// change reached the villa depended on which call a control happened to use: Maintenance mode went to every tablet and
// the VESTA Agent 0.9 s after the tap, before Save, and a Cancel still left them seeing it for a moment.
//
// Now every control asks for its setting by its row here (`dialogSetting`, hooks/useDialogSetting): its value, set and
// flush. The row's KIND decides the rest, the same for every setting of that kind:
//
//   kind        what it shows               written to this device        before Save, elsewhere
//   now         the config (written)        at once (the 3D view follows)  nothing (config/pendingEdits)
//   typed       the value as typed          after TYPED_DELAY_MS or flush  nothing
//   held        the change, at once         never: Save sends it           nothing
//   afterSave   the choice, at once         once Save has succeeded        nothing (it is this device's)
//               (and on screen behind the dialogs while it waits: pendingEdits chosenInOpenDialogs)
//
// Whatever the kind: NOTHING a dialog changes reaches other tablets, the villa's stored settings or the VESTA Agent before
// Save (config/pendingEdits withUnsavedPutBack, what the shared store is sent); Cancel undoes every kind (written: put
// back on this device; waiting, held or chosen: dropped); Back from Advanced Settings writes what is typed and hands what
// is held or chosen to Settings, whose Save or Cancel then owns it. A row's `writes` are the config keys it may change,
// each one of the dialog's keys (configSlice SETTINGS_KEYS), so Cancel can always put it back.
//
// Pure: tests/oracles/dialog_settings.mjs drives every row through Save, Cancel and Back.

import type { AppConfig } from "./AppConfig";
import type { SETTINGS_KEYS } from "./configSlice";
import { SHARED_CONFIG_KEYS } from "./deviceConfig";
import type { PendingEdits, PendingWrite, VillaSend } from "./pendingEdits";

/** How long a typed value waits before it is written: long enough to finish typing a number (a coordinate, a count of
 *  days, a number of seconds) or a word; leaving the field, Enter or releasing a slider writes it at once. The ONE pause
 *  for every typed value (there were four: 1500, 500, 350 and the slice's own 500). */
export const TYPED_DELAY_MS = 1500;

/** What a dialog's control does with a change: the table's column. */
export type SettingKind = "now" | "typed" | "held" | "afterSave";

type SettingsKey = (typeof SETTINGS_KEYS)[number];

interface Row {
  kind: SettingKind;
  /** The config keys its change may write (none: a change sent to the villa itself, or this device's view). */
  writes: readonly SettingsKey[];
}

const row = <Kd extends SettingKind, W extends SettingsKey>(kind: Kd, ...writes: W[]) => ({ kind, writes });

/** Every setting a dialog's control changes, by the key it is asked for. A config key's own row is the one Settings'
 *  slice writes it by (hooks/useDraftedSlice `set`). */
export const DIALOG_SETTINGS = {
  // ── Settings: this device's look and comfort ──
  badgeStyle: row("now", "badgeStyle"),
  textSize: row("now", "textSize"),
  glassBars: row("now", "glassBars"),
  highlightInteractive: row("now", "highlightInteractive"),
  naturalScrolling: row("now", "naturalScrolling"),
  showSummaryBar: row("now", "showSummaryBar"),
  ringsFullScreen: row("now", "ringsFullScreen"),
  tabletLanguage: row("now", "tabletLanguage"),
  siteTitle: row("typed", "siteTitle"),
  render: row("typed", "render"),
  eyeHeight: row("typed", "eyeHeight"),
  walkSpeed: row("typed", "walkSpeed"),
  // ── Settings: the villa's ──
  roomGlowAndCones: row("now", "roomGlowAndCones"),
  fullScreen: row("now", "fullScreen"),
  /** A picked announcement's seconds on screen (by its title). */
  fullScreenSeconds: row("typed", "fullScreen"),
  chatLanguages: row("now", "chatLanguages"),
  /** Who gets the messages: a list's chats (by its role), saved on the villa itself. */
  recipients: row("held"),
  // ── Advanced Settings › Villa ──
  maintenanceMode: row("now", "maintenanceMode"),
  latitude: row("typed", "latitude"),
  longitude: row("typed", "longitude"),
  /** The slider and Set North: the sky follows each step. */
  northOffsetDeg: row("now", "northOffsetDeg"),
  presenceSensor: row("now", "presenceSensor"),
  /** This device shows the villa as pictures ("pictures" or "3d"): previewed at once, kept once Save has succeeded. */
  deviceView: row("afterSave"),
  // ── Advanced Settings › Devices ──
  /** A device added, removed, re-pointed, or a 3D object given to it or taken off. */
  entityMap: row("now", "entityMap", "meshBindings", "deviceGroups", "dismissedEntityIds", "unavailableByDesign"),
  meshBindings: row("now", "meshBindings"),
  dismissedEntityIds: row("now", "dismissedEntityIds"),
  /** A device's type, category, link, "ask first" or "show in 3D" (by its entity id). */
  deviceFields: row("now", "entityMap"),
  /** A device's label (by its entity id). */
  deviceLabel: row("typed", "entityMap"),
  /** A light's intensity on the map (by its entity id). */
  deviceIntensity: row("typed", "entityMap"),
  deviceGroups: row("now", "deviceGroups"),
  unavailableByDesign: row("now", "unavailableByDesign"),
  // ── Advanced Settings › System ──
  recordsKeptDays: row("typed", "recordsKeptDays"),
} as const satisfies Record<string, Row>;

export type DialogSettingKey = keyof typeof DIALOG_SETTINGS;

/** Where a setting's change goes once saved: this device only, or the villa (every tablet, the VESTA Agent). Read from
 *  what it writes (deviceConfig SHARED_CONFIG_KEYS), never declared twice. */
export function reachOf(key: DialogSettingKey): "device" | "villa" {
  const { kind, writes } = DIALOG_SETTINGS[key] as Row;
  if (kind === "held") return "villa";
  return writes.some((k) => (SHARED_CONFIG_KEYS as readonly string[]).includes(k)) ? "villa" : "device";
}

/** The kind of a config key Settings' slice writes (hooks/useDraftedSlice): its own row's. */
export function kindOfKey(key: string): SettingKind {
  return (DIALOG_SETTINGS as Record<string, Row>)[key]?.kind ?? "now";
}

type Writes<K extends DialogSettingKey> = (typeof DIALOG_SETTINGS)[K]["writes"][number];
/** A change a row may make: only its own keys (a patch of them, or an edit computed from the config when it lands). */
export type SettingWrite<K extends DialogSettingKey> =
  | Partial<Pick<AppConfig, Writes<K>>> | ((config: AppConfig) => Partial<Pick<AppConfig, Writes<K>>>);

/** One setting, as its control uses it: what waits for it (`value`, undefined when nothing does and the stored value
 *  shows), how a change is made (`set`, by its kind), and `flush`, writing a typed value now (leaving the field). */
export type DialogSetting<K extends DialogSettingKey, T = unknown> = {
  now: { value: undefined; set: (write: SettingWrite<K>) => void; flush: () => void };
  /** `write` null: nothing to write yet (a half-typed number), said as `unwritable` if it is let go so. */
  typed: { value: T | undefined; set: (shown: T, write: SettingWrite<K> | null, unwritable?: string) => void; flush: () => void };
  /** `send` null: back to what the villa holds, nothing waits. */
  held: { value: T | undefined; set: (shown: T, send: VillaSend | null) => void; flush: () => void };
  /** `apply` null: set back to what it is, nothing waits. */
  afterSave: { value: T | undefined; set: (shown: T, apply: (() => void) | null) => void; flush: () => void };
}[(typeof DIALOG_SETTINGS)[K]["kind"]];

/** Any `typed` setting, as a field shared by several of them takes it (the two coordinates). */
export interface TypedSetting<T> {
  value: T | undefined;
  set: (shown: T, write: PendingWrite | null, unwritable?: string) => void;
  flush: () => void;
}

const nothing = () => {};

/** `key`'s setting in the dialog whose store is `store`; `id` tells one of several apart (a device, a title, a list). */
export function dialogSetting<K extends DialogSettingKey, T = unknown>(
  store: PendingEdits, key: K, id?: string,
): DialogSetting<K, T> {
  const at = id === undefined ? key : `${key}:${id}`;
  const kind = (DIALOG_SETTINGS[key] as Row).kind;
  const setting = (() => {
    switch (kind) {
      case "now":
        return { value: undefined, set: (write: PendingWrite) => store.write(write), flush: nothing };
      case "typed":
        return {
          value: store.shown(at),
          set: (shown: unknown, write: PendingWrite | null, unwritable?: string) => store.stage(at, shown, write, unwritable),
          flush: () => store.commit(at),
        };
      case "held":
        return {
          value: store.shown(at),
          set: (shown: unknown, send: VillaSend | null) => (send ? store.hold(at, shown, send) : store.forget(at)),
          flush: nothing,
        };
      case "afterSave":
        return {
          value: store.chosen(at),
          set: (shown: unknown, apply: (() => void) | null) => store.afterSave(at, shown, apply),
          flush: nothing,
        };
    }
  })();
  return setting as unknown as DialogSetting<K, T>;
}
