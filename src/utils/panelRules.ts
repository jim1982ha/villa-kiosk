// src/utils/panelRules.ts
// The per-device rules behind the control panels — a fan's speed levels, a
// cover's state words, a thermostat's step and range, what a light supports.
//
// ⚠️ THEY LIVED IN THE .tsx PANELS (round 11, 2.496.165), where no oracle can
// load them, and two were wrong there: a 0.1 °C thermostat step displayed
// "22.900000000000002" (target ± step, unrounded), and the thermostat always
// said "°C" whatever Home Assistant's unit system. Pure now:
// tests/oracles/panel_rules.mjs.

import { hsToRgb } from "./colorUtils";
import { isDomain, isPicture } from "@/utils/entityDomain";
import { villaTime } from "@/utils/villaClock";

/** Labels for a fan with N discrete speeds (HA's percentage_step). */
const SPEED_LABELS: Record<number, string[]> = {
  1: ["On"],
  2: ["Low", "High"],
  3: ["Low", "Medium", "High"],
  4: ["Low", "Medium", "High", "Max"],
  5: ["Low", "Med-Low", "Medium", "Med-High", "High"],
  6: ["1", "2", "3", "4", "5", "6"],
};

/** A fan's discrete speeds from its percentage_step — a number OR a numeric
 *  string (Tuya/template fans stringify it; the type check once collapsed a
 *  5-speed fan to its presets). Empty when it reports no step. */
export function fanLevels(stepRaw: unknown): { value: number; label: string }[] {
  const step = typeof stepRaw === "number" ? stepRaw : Number(stepRaw);
  const n = Number.isFinite(step) && step > 0 ? Math.round(100 / step) : 0;
  return Array.from({ length: n }, (_, i) => {
    const value = Math.round(((i + 1) / n) * 100);
    return { value, label: SPEED_LABELS[n]?.[i] ?? `${value}%` };
  });
}

/** The level nearest a reported percentage (undefined: none reported). */
export function nearestLevel<L extends { value: number }>(levels: readonly L[], pct: unknown): L | undefined {
  if (typeof pct !== "number" || levels.length === 0) return undefined;
  return levels.reduce((a, b) => (Math.abs(b.value - pct) < Math.abs(a.value - pct) ? b : a));
}

/** A cover's state in words: "Open", "Partially open (40%)", "Closed", or
 *  HA's own word for anything else (opening, closing…). */
/** A cover open part of the way (owner, 2026-11-15: its own state, "Partially open", in the moving colour): what its
 *  history bar, its pill and the legend call it. Not a state of the villa's system — it says "open" with a
 *  current_position between 0 and 100. */
export const PARTIALLY_OPEN = "partially_open";

/** A cover's state as its window reads it: "open" with a position strictly between 0 and 100 is PARTIALLY_OPEN; a cover
 *  that reports no position is open or closed, as it says. */
export function coverState(state: string | undefined, position: unknown): string | undefined {
  return state === "open" && typeof position === "number" && position > 0 && position < 100 ? PARTIALLY_OPEN : state;
}

export function coverStateLabel(state: string | undefined, position: number | undefined): string {
  if (state === "open") return typeof position === "number" && position < 100 ? `Partially open (${position}%)` : "Open";
  if (state === "closed") return "Closed";
  return state ?? "Unknown";
}

/** A thermostat's adjustable range: the device's own, with the villa's system's defaults when unreported.
 *  ⚠️ NO PROFILE BAND (architecture review B, 2026-10-22): a guest's narrower range was declared, read here, and set
 *  by nothing — no profile carried one and no screen could; removed with its code ("no half features"). */
export function climateRange(attrs: { min_temp?: number; max_temp?: number } | undefined): { min: number; max: number } {
  return { min: attrs?.min_temp ?? 16, max: attrs?.max_temp ?? 30 };
}

/** One step of a thermostat's target: clamped to its range and ROUNDED to
 *  the step's own precision (a 0.1 step showed 22.900000000000002). */
export function climateStep(target: number, dir: 1 | -1, step: number, range: { min: number; max: number }): number {
  const decimals = (String(step).split(".")[1] ?? "").length;
  const next = Number((target + dir * step).toFixed(decimals));
  return Math.min(range.max, Math.max(range.min, next));
}

/** A temperature in Home Assistant's own unit ("24°C", "75°F"); a bare degree
 *  when the unit is unknown or empty — never an assumed Celsius; "--" for no
 *  value. ONE formatter: the AC tile had its own (villaSummary.fmtClimateTemp,
 *  gone 2.496.263) that disagreed only on an empty unit. */
export function fmtTemp(v: number | undefined | null, unit?: string): string {
  return v === undefined || v === null ? `--${unit || "°"}` : `${v}${unit || "°"}`;
}

/** What a light can be asked for, from its supported_color_modes. */
export function lightSupport(modes: readonly string[]): { brightness: boolean; temperature: boolean } {
  return {
    brightness: modes.some((m) => ["brightness", "color_temp", "hs", "rgb", "rgbw", "rgbww", "xy", "white"].includes(m)),
    temperature: modes.includes("color_temp"),
  };
}

/** The colour modes a light takes a colour in (the villa's system's supported_color_modes). */
const COLOUR_MODES = ["hs", "rgb", "rgbw", "rgbww", "xy"];

/** The choices a light's window offers beside its On button (owner, 2026-10-19: an LED strip's colours and effects
 *  sat nowhere). `colour`: the field a colour is sent in — `hs_color` for a light that takes hue/saturation, else
 *  `rgb_color` (an rgb/rgbw/rgbww/xy light; the villa's system converts it to the light's own mode); null for a light
 *  that takes no colour. `temperatureInRow`: a white-only light (color_temp and no colour) has its temperature slider
 *  there instead. `effects`: its effect_list. `any`: whether there is a row at all — a light with none of these keeps
 *  the big On button. */
export interface LightChoices {
  colour: "hs_color" | "rgb_color" | null;
  temperatureInRow: boolean;
  effects: string[];
  any: boolean;
}

export function lightChoices(attrs: Record<string, unknown> | undefined): LightChoices {
  const modes = Array.isArray(attrs?.supported_color_modes) ? (attrs.supported_color_modes as unknown[]).map(String) : [];
  const colour = modes.includes("hs") ? "hs_color" : modes.some((m) => COLOUR_MODES.includes(m)) ? "rgb_color" : null;
  const temperatureInRow = !colour && modes.includes("color_temp");
  const effects = Array.isArray(attrs?.effect_list)
    ? (attrs.effect_list as unknown[]).filter((e): e is string => typeof e === "string" && e !== "") : [];
  return { colour, temperatureInRow, effects, any: !!colour || temperatureInRow || effects.length > 0 };
}

/** The data of the `light.turn_on` that sets this colour (hue 0-360, saturation 0-100) on this light: in the field
 *  lightChoices chose; null for a light that takes no colour. */
export function lightColourData(choices: Pick<LightChoices, "colour">, hue: number, sat: number): Record<string, unknown> | null {
  const h = Math.round(((hue % 360) + 360) % 360), s = Math.round(Math.min(100, Math.max(0, sat)));
  if (choices.colour === "hs_color") return { hs_color: [h, s] };
  if (choices.colour === "rgb_color") {
    const c = hsToRgb(h, s);
    return { rgb_color: [c.r, c.g, c.b].map((v) => Math.round(v * 255)) };
  }
  return null;
}

/** The `light.turn_on` data that runs one of the light's effects; null for a name its effect_list does not hold. */
export function lightEffectData(choices: Pick<LightChoices, "effects">, effect: string): Record<string, unknown> | null {
  return choices.effects.includes(effect) ? { effect } : null;
}

/** The `light.turn_on` data for a colour temperature, in kelvin (whole). */
export function lightTemperatureData(kelvin: number): Record<string, unknown> {
  return { color_temp_kelvin: Math.round(kelvin) };
}

/** A light's SCENE CHOICE: a `select` of the light's own device that picks its scenes (owner, 2026-10-20: an LED
 *  strip's Effect list was only "off" and "Scene", its 38 scenes sat in a select of the same device nobody showed).
 *  Generic, never a villa's names: the select is on the light's device (the villa system's device registry,
 *  `entityDeviceIds`) and its id says it is the scene choice — `select.scene` or `select.<…>_scene`, the add-on's own
 *  rule (ha-commands.json `sceneSelect`: the one select every profile reads and may pick in; tests/oracles holds the
 *  two equal) — and has options. Its first such by id; null for a light with none. */
export function sceneSelectOf(
  lightId: string,
  entities: Readonly<Record<string, { state: string; attributes: Record<string, unknown> } | undefined>>,
  entityDeviceIds: Readonly<Record<string, string>>,
): string | null {
  const dev = entityDeviceIds[lightId];
  if (!dev) return null;
  const named = (id: string) => /^(?:.+_)?scene$/.test(id.slice(id.indexOf(".") + 1));
  const found = Object.keys(entityDeviceIds)
    .filter((id) => entityDeviceIds[id] === dev && isDomain(id, "select") && named(id)
      && sceneOptions(entities[id]?.attributes).length > 0)
    .sort();
  return found[0] ?? null;
}

/** The controls a camera's own DEVICE offers, shown as buttons on its video (owner, 2026-10-21: "when there is PTZ
 *  control and siren entity available for a camera … show them as clickable icons"): its move buttons — a `button`
 *  whose object id ends in `move_`/`pan_`/`tilt_` + up, down, left or right, as the camera integrations name them —
 *  and its siren (the first `siren` of the device). Found through the villa's device registry, never by a camera's
 *  name; null when its device has neither. */
interface CameraControls {
  moves: Partial<Record<"up" | "down" | "left" | "right", string>>;
  siren: string | null;
}

export function cameraControlsOf(
  cameraId: string, entityDeviceIds: Readonly<Record<string, string>>,
): CameraControls | null {
  const dev = entityDeviceIds[cameraId];
  if (!dev) return null;
  const mine = Object.keys(entityDeviceIds).filter((id) => entityDeviceIds[id] === dev).sort();
  const moves: CameraControls["moves"] = {};
  for (const id of mine) {
    const m = isDomain(id, "button") ? /(?:^|_)(?:move|pan|tilt)_(up|down|left|right)$/.exec(id.slice(7)) : null;
    if (m && !moves[m[1] as keyof CameraControls["moves"]]) moves[m[1] as keyof CameraControls["moves"]] = id;
  }
  const siren = mine.find((id) => isDomain(id, "siren")) ?? null;
  return Object.keys(moves).length || siren ? { moves, siren } : null;
}

/** The cameras a camera's window steps through and its picker lists. ⚠️ THE CAMERAS DEFINED FOR THE VILLA, NOTHING ELSE
 *  (owner, 2026-12-06: "only the cameras defined in the GLB, or modified as per VESTA settings, need to be listed"):
 *  each camera or picture placed on the map (`placed`: config/onTheMap, the one answer — a 3D object or a Settings row,
 *  switched on, not hidden in the villa's system), as itself; a stream nobody placed is never listed, whatever the
 *  villa's system says. ⚠️ Owner, 2026-12-07: a placed camera hidden in the villa's system is in none of them, like
 *  every hidden device. No exception for the open camera either: one not on the map is in no list (its window opens,
 *  with nothing to step to). Sorted by id: cameraOrder sorts by name. */
export function cameraChoices(placed: Iterable<string>): string[] {
  return [...placed].filter((id) => isDomain(id, "camera") || isPicture(id)).sort();
}

/** The villa's cameras in the order every camera list shows them: cameraChoices, by the name a person reads (`label`),
 *  never by id ("camera.doorbell_main" reads "Main Door Camera"). ⚠️ ONE ORDER (owner, 2026-12-06): the camera
 *  window's names and its steps, and the bottom bar's Cameras list. `current`: "" for none open. */
export function cameraOrder(placed: Iterable<string>, label: (id: string) => string): string[] {
  return cameraChoices(placed).sort((a, b) => label(a).localeCompare(label(b)));
}

/** THE cameras this profile may watch, in the order every camera list shows them (cameraOrder), each one `watches`
 *  says (auth/deviceAccess, the profile's one answer): the bottom bar's Cameras tile and its list, the camera window's
 *  steps, its names and its picker. `placed`: what is placed on the map (VillaModel.placedIds).
 *
 *  ⚠️ ONE LIST, ONE RULE (architecture review, 2026-12-06): the tile filtered cameraOrder by category alone and the
 *  camera window by nothing, each its own way. */
export function camerasToWatch(
  watches: (id: string) => boolean, placed: ReadonlySet<string>, label: (id: string) => string,
): string[] {
  return cameraOrder(placed, label).filter(watches);
}

/** The camera that took a photo, by the photo's camera name (AnnouncementPhoto `label`: the villa writes the camera's
 *  own name there, its friendly name): of `cameras` (camerasToWatch, those this profile may watch), the one one of whose
 *  `names` (the name a person reads, the villa's own) is that label, letter case and edges aside; null for a photo with
 *  no camera named, or a camera this profile may not watch. ⚠️ THE VISIT'S WATCH LIVE (owner, 2026-12-06, option B1):
 *  the villa does not send the photo's camera id, only its name. Pure: tests/oracles/inbox_choices.mjs. */
export function cameraOfPhoto(label: string, cameras: readonly string[], names: (id: string) => readonly string[]): string | null {
  const said = label.trim().toLowerCase();
  if (!said) return null;
  return cameras.find((id) => names(id).some((n) => n.trim().toLowerCase() === said)) ?? null;
}

/** The rows of the bottom bar's Cameras list: every camera the tile counts, in its order (cameraOrder), each with the
 *  name a person reads, whether it lost contact, and whether it is the one watched last on this device (`last`, marked
 *  in place: the order stays the one every camera list shows). Owner, 2026-12-06: a tap on the tile lists the cameras. */
export function cameraMenu(
  order: readonly string[], last: string | null, label: (id: string) => string, lost: (id: string) => boolean,
): { id: string; name: string; lost: boolean; last: boolean }[] {
  return order.map((id) => ({ id, name: label(id), lost: lost(id), last: id === last }));
}

/** One state of a lock as the villa's system recorded it, its attributes with it (HAHistoryAPI.lockRows). */
export interface LockRow {
  state: string | null;
  last_changed: string;
  last_updated?: string;
  attributes?: Record<string, unknown>;
}

/** One unlock: when, and what was said with it, in the order it is read: who, then how. A text speaks for itself
 *  ("The pool guy", "card": `words` empty); a number or a yes/no keeps its name ("number: 2"). */
export interface LockUnlock {
  at: number;
  facts: { words: string; value: string }[];
}

/** An attribute's key as words: "unlock_type" → "unlock type", "cardUserId" → "card user id". Generic: nothing here
 *  knows one lock's attribute names. */
export function attributeWords(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ").trim().toLowerCase();
}

/** How long after an unlock the lock may still report what came with it (its attributes often arrive just after). */
const UNLOCK_SETTLE_MS = 30_000;
/** A lock not secured: unlocked, or its latch opened. */
const UNSECURED = new Set(["unlocked", "open"]);
/** A state after which "unlocked" is the lock found again, not an unlock. */
const NOT_KNOWN = new Set(["unavailable", "unknown"]);
/** What a lock reports when it does not know (who opened it, how): words that say nothing. */
const NOTHING_SAID = new Set(["unspecified", "unknown", "none", "null", "undefined", "n/a", "na", "-", "not specified", "unavailable"]);

/** How far a device's other entity may turn on from the lock's own unlock and still be that unlock (one relay: ms). */
const SAME_RELAY_MS = 2_000;
/** How far the device's own clock may be from the villa's for the moment it gives to be that unlock's. */
const SAID_AT_MS = 5_000;
/** Turned on, or unlocked: what an entity behind a lock reads at an unlock. */
const RELEASED = new Set(["on", ...UNSECURED]);
/** Attributes the villa's system gives any entity: about the entity, never about one unlock. */
const ABOUT_ENTITY = new Set(["friendly_name", "icon", "device_class", "entity_picture", "attribution"]);
/** An attribute that says WHO ("name", "changed by", "card holder"), read first and as written. */
const WHO = /(?:^| )(?:name|by|user|holder|person)$/;

/** The moment a value writes ("2026-12-27 13:18:42", in the villa's zone unless it names its own); null when it is
 *  not one. */
function momentSaid(v: unknown): number | null {
  const m = typeof v === "string" ? /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:\.\d+)?(Z|[+-]\d\d:?\d\d)?$/.exec(v.trim()) : null;
  if (!m) return null;
  const t = m[7] ? Date.parse(m[0].replace(" ", "T")) : villaTime(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
  return Number.isFinite(t) ? t : null;
}

/** ⚠️ WHO OPENED IT, WHEN THE LOCK ITSELF CANNOT SAY (owner, 2026-12-27): a lock made from a relay says only locked or
 *  unlocked, while the relay, on the same device, says whose card and when. The other entities of `lockId`'s device
 *  (the villa's device registry) that write the moment of something among their attributes; never one whose state is
 *  itself a moment (an event, a button). By id. Generic: no lock's, card's or attribute's name is known here. */
export function lockTellers(
  lockId: string,
  entities: Readonly<Record<string, { state: string; attributes: Record<string, unknown> } | undefined>>,
  entityDeviceIds: Readonly<Record<string, string>>,
): string[] {
  const dev = entityDeviceIds[lockId];
  if (!dev) return [];
  return Object.keys(entityDeviceIds).filter((id) => {
    const e = id !== lockId && entityDeviceIds[id] === dev ? entities[id] : undefined;
    return !!e && momentSaid(e.state) === null && Object.values(e.attributes).some((v) => momentSaid(v) !== null);
  }).sort();
}

/** What `tellers` (each one's rows today) said of the unlock at `at`: the texts of the one that turned on with it AND
 *  gives that very moment, a moment no earlier unlock was given (`used`). Nothing when none matches: a name is never
 *  carried over from an earlier opening. */
function toldOf(at: number, tellers: readonly (readonly LockRow[])[], used: Set<number>): Record<string, unknown> {
  for (const rows of tellers) {
    const on = rows.find((r, i) => i > 0 && RELEASED.has(r.state ?? "") && !RELEASED.has(rows[i - 1].state ?? "")
      && Math.abs(Date.parse(r.last_changed) - at) <= SAME_RELAY_MS);
    const attrs = Object.entries(on?.attributes ?? {});
    const said = attrs.map(([, v]) => momentSaid(v)).find((t) => t !== null && Math.abs(t - at) <= SAID_AT_MS && !used.has(t));
    if (said == null) continue;
    used.add(said);
    return Object.fromEntries(attrs.filter(([k, v]) => typeof v === "string" && !ABOUT_ENTITY.has(k) && momentSaid(v) === null));
  }
  return {};
}

/** One attribute as a line reads it (LockUnlock): a code written in capitals ("CARD", "FACE_ID") in small letters. */
function factOf(key: string, v: unknown): { words: string; value: string } {
  const words = attributeWords(key);
  if (typeof v !== "string") return { words, value: String(v) };
  return { words: "", value: !WHO.test(words) && /^[A-Z][A-Z0-9_]+$/.test(v) ? attributeWords(v.toLowerCase()) : v };
}

/** A lock's unlocks in `rows` (oldest first, from `from`), oldest first. ⚠️ WHO CAME IN AND HOW (owner, 2026-12-06):
 *  each unlock carries the attributes that changed with it, and every attribute that changed with any other unlock
 *  that day (a card used twice is the same number twice: unchanged, yet said). Its time alone when the lock reports
 *  nothing. A state carried in from before `from`, or a lock found again after losing contact, is no unlock.
 *  `tellers`: the rows of its device's other entities that may say it instead (lockTellers, toldOf). */
export function lockUnlocks(rows: readonly LockRow[], from: number, tellers: readonly (readonly LockRow[])[] = []): LockUnlock[] {
  const t = (r: LockRow) => Date.parse(r.last_updated ?? r.last_changed);
  // ⚠️ A VALUE THAT SAYS NOTHING IS NOT SAID (owner, 2026-12-06: "08:59 · changed by: Unspecified"): a lock that does
  // not know who opened it reports a placeholder; the unlock then shows its time alone
  const said = (v: unknown): v is string | number | boolean =>
    (typeof v === "string" && v.trim() !== "" && !NOTHING_SAID.has(v.trim().toLowerCase()))
    || typeof v === "number" || typeof v === "boolean";
  const found: { at: number; attrs: Record<string, unknown>; changed: string[] }[] = [];
  rows.forEach((r, i) => {
    const prev = i > 0 ? rows[i - 1] : null;
    if (!UNSECURED.has(r.state ?? "") || UNSECURED.has(prev?.state ?? "")) return;
    if (prev ? prev.state === null || NOT_KNOWN.has(prev.state) : t(r) <= from + 1000) return;
    // what it says once settled: the rows that follow while it stays unsecured, a short while
    let j = i;
    while (j + 1 < rows.length && UNSECURED.has(rows[j + 1].state ?? "") && t(rows[j + 1]) - t(r) <= UNLOCK_SETTLE_MS) j++;
    const attrs = rows[j].attributes ?? {};
    const before = prev?.attributes ?? {};
    found.push({ at: t(r), attrs, changed: prev ? Object.keys(attrs).filter((k) => said(attrs[k]) && before[k] !== attrs[k]) : [] });
  });
  const withUnlocks = new Set(found.flatMap((u) => u.changed));
  const used = new Set<number>();
  return found.map(({ at, attrs }) => {
    const all = { ...toldOf(at, tellers, used), ...Object.fromEntries(Object.entries(attrs).filter(([k]) => withUnlocks.has(k))) };
    const keys = Object.keys(all).filter((k) => said(all[k]));
    const who = (k: string) => WHO.test(attributeWords(k));
    return { at, facts: [...keys.filter(who), ...keys.filter((k) => !who(k))].map((k) => factOf(k, all[k])) };
  });
}

/** A scene select's options (its `options` attribute, names only). */
export function sceneOptions(attrs: Record<string, unknown> | undefined): string[] {
  return Array.isArray(attrs?.options) ? (attrs.options as unknown[]).filter((o): o is string => typeof o === "string" && o !== "") : [];
}

/** What picking one scene sends, in order: the select's option first; then, when the light's effect_list has an
 *  effect named "Scene" (any case: the light's own mode that runs the chosen scene), `light.turn_on` with it. A name
 *  the select does not offer sends nothing. */
export function scenePick(
  choices: Pick<LightChoices, "effects">, lightId: string, selectId: string, options: readonly string[], option: string,
): { domain: "select" | "light"; service: string; data: Record<string, unknown>; entityId: string }[] {
  if (!options.includes(option)) return [];
  const mode = choices.effects.find((e) => e.toLowerCase() === "scene");
  return [
    { domain: "select", service: "select_option", data: { option }, entityId: selectId },
    ...(mode ? [{ domain: "light" as const, service: "turn_on", data: { effect: mode }, entityId: lightId }] : []),
  ];
}
