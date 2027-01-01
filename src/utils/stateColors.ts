// src/utils/stateColors.ts
// THE one table of status colours (STATUS_COLOR, below) and the reading of a state into its meaning: every pill,
// history bar, button, 3D object and legend swatch that colours a status reads it here.

import { domainOf } from "./entityDomain";
import { contactOf, UNKNOWN_STATES } from "./deviceHealth";

/** A history's stretch OLDER than what the villa's system still keeps of every change (its recorder's days): not a
 *  state the device was in, and never "unknown" or "unavailable" — historySource opens a window with it, a history
 *  bar paints it NOT_KEPT_COLOR and words it NOT_KEPT_WORDS (owner, 2026-10-20). */
export const NOT_KEPT = "\u0000not_kept";
export const NOT_KEPT_WORDS = "No longer kept";
/** A history's stretch BEFORE the device's first record (a sensor added this afternoon): not a state either, worded
 *  NO_RECORD_WORDS, painted NOT_KEPT_COLOR (owner, 2026-10-24: the presence chart's time before its stage sensor
 *  existed was the grey of "Empty", and read as an empty villa). */
export const NO_RECORD = "\u0000no_record";
export const NO_RECORD_WORDS = "No record yet";
/** Either stretch with nothing to show: never a state of the device, never in its palette or its "last seen". */
export const isNoHistory = (state: string): boolean => state === NOT_KEPT || state === NO_RECORD;

/**
 * THE status vocabulary: six meanings, one colour each, defined here and nowhere else (owner, 2026-11-13: "one
 * colour code for every status"). The same table paints the state pill, the history bar, the On button, the 3D
 * object, the map, the Cockpit, the presence tile, the camera's bar and the "Map colours & keys" legend.
 *
 *   active        green        on, doing something, nothing wrong: on, open, unlocked, armed
 *   detected      red          a detector sees something: motion, someone there, a sound (its "Clear" is usual, green:
 *                              owner, 2027-01-01, "Clear and detected colour need to be inverted")
 *   rest          red          at rest: off, closed, locked, disarmed, docked, idle, a person away
 *   usual         green        all well, with no on or off to say: no leak, no motion, connected, a reading in its range
 *   transitional  blue         in between: moving (opening, closing, locking, arming, returning), a cover partly open,
 *                              a player playing or paused (owner, 2026-12-12)
 *   warn          amber        needs attention: an alarm (a leak, smoke, jammed, a fault word), a critical device
 *                              offline, a critical door unlocked
 * ⚠️ ON IS GREEN, OFF IS RED, OFFLINE IS GREY (owner, 2027-01-01, every device alike: "put unlocked in green"). From
 *  2026-11-15 on was red and off green, and a toggle's off grey: the grey of offline. "usual" was both "off" and "no
 *  leak", so the two are two meanings now: a sensor finding nothing wrong is never the red of a light off. A lock
 *  follows the table like every device. An alarm is amber: urgency is no colour, what is urgent PULSES (deviceActivity.URGENT_MARKS, 08-shared.css urgent-pulse).
 *   unavailable   light grey   lost contact ("unavailable"), a plain colour, never striped
 *   noValue       empty track  nothing to show: "unknown", blank, "none", and history no longer kept
 *
 * ⚠️ A COLOUR IS NEVER A JUDGEMENT of on or off (owner, 2026-11-13): where a state is a problem, its other state is
 * "usual" and the problem amber. To change a colour, change its token (--status-active, --status-rest…), nothing
 * else. Until 2.496.792 "active" was green for
 * on and "idle" the empty track for off, so a light off, a curtain closed and a sensor with no value were one colour;
 * 2.496.792 then gave a closed curtain the Access control category's colour ("shut"). ⚠️ A CATEGORY COLOUR (--cat-*)
 * IS NEVER A STATUS: it is a device's identity, on its icon tile only. Stripes are not a colour either: a chart's
 * period that mixed several states is striped in the colours it mixed (timelineCells.cellBackground), nothing else.
 *
 * Anything that paints a status reads it from here, or the legend becomes a lie (tests/oracles/colour_rules.mjs
 * holds every surface to it). The camera status bar was the case that proved it: it had its own literal `#000` for a
 * camera being offline while the legend told the user that losing contact was another colour.
 */
export const STATUS_COLOR = {
  usual: "var(--status-usual)",
  active: "var(--status-active)",
  rest: "var(--status-rest)",
  detected: "var(--status-detected)",
  /** A device DOING something on request, neither of the two rest states it sits between and emphatically not a
   *  fault: without it every transitional state fell onto lost contact's colour, so a lock's history read "lost
   *  contact" for the second or two it spent motoring. See TRANSITIONAL_STATES. */
  transitional: "var(--status-pending)",
  /** Needs attention, the one colour of every problem a device states (an alarm, a critical device silent) and of an
   *  open fault: urgency is said by a pulse, never by a second colour (owner, 2026-11-15). */
  warn: "var(--status-warning)",
  /** The villa's system has lost contact ("unavailable"), never "unknown", a device answering with no value
   *  (contactOf "no-value": noValue). ⚠️ GREY, NO LONGER AMBER (owner, 2026-10-22: badge proposal 2), and LIGHT and
   *  PLAIN since 2026-11-13: the stripes it was drawn in were the chart's, not the state's. */
  unavailable: "var(--status-lost)",
  /** The track's own ground, so "nothing to show" and "not painted" are literally the same colour and cannot drift
   *  (owner, 2026-11-13: dark, far from the light grey of lost contact). */
  noValue: "var(--bg-input)",
} as const;

export type StatusKey = keyof typeof STATUS_COLOR;

/** The resolved themes (<html data-theme>: ConfigContext). */
export type ThemeName = "light" | "dark";

/**
 * THE table's colours as each theme's hexes — the ONE mirror of the status tokens (01-base.css, which define every
 * theme), for what cannot read a CSS variable (a baked canvas picture, a 3D material) or reads before the stylesheet
 * has painted (EntityCategories' fallbacks). ⚠️ NO SECOND COPY (owner, 2026-11-15: "the alarm colour must be defined
 * ONE time centrally"): the 3D colours, the room chip's pills and the badge marks all read it; tests/oracles/
 * colour_rules.mjs holds each value equal to its token. `noValue`: a mesh has no empty track, so the quiet
 * --status-off a resting object takes. ⚠️ EVERY THEME (owner, 2026-11-22, colour code rule 7: the same meaning in each
 * theme, in its own shade): it held the light theme's only, so the 3D villa and the room numbers kept the light
 * shades on a dark map. babylon/colors follows the theme in force (syncStatusTheme).
 */
export const STATUS_HEX_BY_THEME: Record<ThemeName, Record<StatusKey, string>> = {
  //            --status-usual --status-active --status-rest --status-detected --status-pending --status-warning --status-lost --status-off
  light: { usual: "#34845A", active: "#34845A", rest: "#B24232", detected: "#B24232", transitional: "#2B67C0", warn: "#B8801F", unavailable: "#9A9F98", noValue: "#D8D3C7" },
  dark: { usual: "#4FC07E", active: "#4FC07E", rest: "#E2685A", detected: "#E2685A", transitional: "#6A9BEC", warn: "#E0A93A", unavailable: "#C9CCC6", noValue: "#333833" },
};
/** The light theme's: what reads before any theme is known (EntityCategories' fallbacks before the stylesheet). */
export const STATUS_HEX: Record<StatusKey, string> = STATUS_HEX_BY_THEME.light;

/** The theme in force: <html data-theme>, the light theme before it is written (or with no document). */
export function themeInForce(): ThemeName {
  const t = typeof document === "undefined" ? null : document.documentElement.getAttribute("data-theme");
  return t === "dark" ? t : "light";
}

/** A stretch older than what the villa's system keeps (NOT_KEPT, NO_RECORD): nothing to show, the empty track — its
 *  words say which ("No longer kept"). ⚠️ NO LONGER ITS OWN BLUE HAZE (owner, 2026-11-13: "nothing to show is the empty
 *  track"); its own colour since 2026-10-20 sat beside the grey of lost contact. */
export const NOT_KEPT_COLOR = STATUS_COLOR.noValue;

/** A critical device's reading (on the villa's critical list): its lost contact needs attention (owner, 2026-11-13: "a
 *  critical device offline" is an alarm), amber like every alarm, and urgent (its "?" pulses). Every other meaning
 *  stays. The one escalation, applied to the meaning before anything paints it, through the device's rule (statusRule). */
export function criticalStatus(key: StatusKey, critical: boolean): StatusKey {
  return critical && key === "unavailable" ? "warn" : key;
}

/** ONE DEVICE'S RULE for every status it shows: a state's meaning, once it is known whether its device is on the
 *  villa's critical list (criticalStatus: lost contact needs attention) or hidden in the villa's
 *  system (never amber anywhere: its alarm reads as its usual state). The device's look
 *  carries it (deviceActivity.DeviceLook.statusRule); its badge, its 3D object, its room's number, the Cockpit's alarms
 *  and every pill of its window project what it says. */
export type StatusRule = (key: StatusKey) => StatusKey;

/** The rule of a device neither critical nor hidden (or before the villa is read): every meaning as it is. */
export const PLAIN_STATUS: StatusRule = (key) => key;

const HIDDEN_STATUS: StatusRule = (key) => (key === "warn" ? "usual" : key);
const CRITICAL_STATUS: StatusRule = (key) => criticalStatus(key, true);

/** The rule of a device with these facts (hidden wins: it is no device anywhere). The COLOUR of every state it shows;
 *  a critical door left unlocked is green like any unlocked door here, its alarm raised apart
 *  (deviceActivity.ownReadingOf `status`, owner 2026-11-15). */
export function statusRule(facts: { critical: boolean; hidden: boolean }): StatusRule {
  return facts.hidden ? HIDDEN_STATUS : facts.critical ? CRITICAL_STATUS : PLAIN_STATUS;
}

// ── The state → meaning map ───────────────────────────────────────────────
// The villa's system's own history colours states from a per-domain table, and its vocabulary is wider than the
// meanings this kiosk shows. Rather than import its palette (a second, unrelated set of hues in a deliberately
// narrow brand system), its DISTINCTIONS are mapped onto the VESTA vocabulary here.
//
// Lookup order, and each step exists for a reason:
//   1. unavailable / unknown / empty    — outranks everything, always
//   2. the entity's DOMAIN table        — where a domain disagrees below
//   3. the transitional and universal tables — states that mean the same everywhere
//   4. fall back to `usual`
//
// Step 4: a state no table names (a vendor's status word, a device type never seen) is the device reporting, so it is
// "alive, in its usual state" — never a fault and never lost contact, claims the data never made. The old helpers fell
// back to AMBER, so any state they did not enumerate read "lost contact". Entities whose states are not knowable ahead
// of time (a weather condition) should not reach here at all: paletteColorFor is the tool for those.

/** States that mean "mid-transition" — the device is moving between two rest
 *  states. Domain-independent: none of these words means anything else in any
 *  domain they are used in. Also consumed by babylon/meshVariants.ts to reach
 *  the virtual "half" pose, so the two cannot drift apart. */
export const TRANSITIONAL_STATES: ReadonlySet<string> = new Set([
  "opening", "closing", "locking", "unlocking", "arming", "disarming",
  "pending", "buffering", "returning", "returning_home", "docking",
]);

/** States whose meaning is the same in every domain they are used in. */
const UNIVERSAL_STATES: Record<string, StatusKey> = {
  on: "active",
  off: "rest",
  // presence / connectivity
  home: "active",
  not_home: "rest",
  detected: "detected",
  // a text sensor's own word ("no fault", fine weather): all well. A motion sensor says on and off.
  clear: "usual",
  connected: "usual",
  // media / capture
  // ⚠️ PLAYING AND PAUSED ARE "IN BETWEEN", BLUE (owner, 2026-12-12: "the Playing colour shall be the same colour as the
  // Partial Open or Locking / Unlocking colour for consistency", then Paused "Blue, like Playing", no new colour): a
  // player in the middle of something, playing or held, as a cover partly open; "on" (its power) is active, "off" at rest
  playing: "transitional",
  recording: "active",
  streaming: "active",
  paused: "transitional",
  standby: "rest",
  idle: "rest",
  // motion
  running: "active",
  active: "active",
  cleaning: "active",
  mowing: "active",
  docked: "rest",
  // Known-bad readings. Deliberately the same list of words
  // utils/deviceActivity.ts already treats as an alert on the map badge and
  // the device list — one device reporting "fault" must not be a red badge
  // and a grey history segment.
  jammed: "warn",
  triggered: "warn",
  problem: "warn",
  alarm: "warn",
  tripped: "warn",
  error: "warn",
  fault: "warn",
  faulted: "warn",
  failed: "warn",
  fail: "warn",
  // A device REPORTING that it is offline/unreachable is an observation the
  // device successfully made — not the same thing as the villa's system having
  // lost contact with the entity (which is `unavailable`, handled above).
  offline: "warn",
  disconnected: "warn",
  unreachable: "warn",
  down: "warn",
  disabled: "warn",
};

/** Where a domain reads a state differently from the universal table. */
const DOMAIN_STATES: Record<string, Record<string, StatusKey>> = {
  // A lock follows the table like every device (owner, 2026-11-15): locked at rest, unlocked in use (active),
  // critical or not; jammed the alarm (UNIVERSAL_STATES). `open` here is the latch being held open, NOT a cover's
  // "open" — the one state whose meaning genuinely inverts between two domains, and the reason this table has to be
  // domain-aware at all.
  lock: { locked: "rest", unlocked: "active", open: "active" },
  // part of the way open (panelRules.PARTIALLY_OPEN): the moving colour (owner, 2026-11-15)
  cover: { open: "active", closed: "rest", partially_open: "transitional" },
  valve: { open: "active", closed: "rest" },
  alarm_control_panel: {
    disarmed: "rest",
    armed_home: "active",
    armed_away: "active",
    armed_night: "active",
    armed_vacation: "active",
    armed_custom_bypass: "active",
  },
  climate: {
    heat: "active", cool: "active", heat_cool: "active",
    auto: "active", dry: "active", fan_only: "active",
  },
  water_heater: {
    eco: "active", electric: "active", gas: "active", heat_pump: "active",
    high_demand: "active", performance: "active",
  },
  // "idle" is a camera connected and showing its picture (classifyDeviceActivity), never one at rest
  camera: { idle: "usual" },
};

/**
 * THE mapping from a state string to the VESTA status vocabulary. `domain` may be a bare domain ("lock") or a full
 * entity_id ("lock.front_door") — anything before the first dot is used.
 */
export function statusKeyFor(state: string, domain?: string): StatusKey {
  // ⚠️ COERCED, BECAUSE THE DECLARED TYPE IS A HOPE AND NOT A GUARANTEE. This
  // is called with values that came off the villa's system's wire through
  // `HAHistoryAPI`, and a freshly added entity has history rows whose `state`
  // is null — nothing upstream filters those out, so `.trim()` threw
  // `Cannot read properties of null` inside a React render and took the whole
  // panel to the error screen. Reported 2026-09-08: a newly added smoke
  // detector could not have its badge opened at all.
  //
  // ⚠️ AND NULL LANDS ON THE BLANK BRANCH, NOT IN `UNKNOWN_STATES`. The set is the FACT "this entity's value is not
  // known", read by `isUnavailable` and by every string reader below; a missing history row on a brand-new entity is
  // not an outage. A blank state and the literal "none" are an entity with nothing to report: noValue, as "unknown".
  //
  // ⚠️ "UNKNOWN" IS NO VALUE, NOT LOST (owner, 2026-10-19 — architecture review): contactOf calls it "no-value", a
  // device that answers with nothing to say. Only "unavailable" is lost contact.
  const s = String(state ?? "").trim().toLowerCase();
  if (s === "unavailable") return "unavailable";
  if (s === "" || s === "none" || s === "unknown") return "noValue";
  if (domain) {
    const d = domainOf(domain);
    const hit = DOMAIN_STATES[d]?.[s];
    if (hit) return hit;
  }
  if (TRANSITIONAL_STATES.has(s)) return "transitional";
  return UNIVERSAL_STATES[s] ?? "usual";
}

/**
 * The `colorFor` a StateTimeline wants, for an entity whose domain says how
 * to read its states. Pass the entity_id — the domain is taken from it, so a
 * panel cannot accidentally colour a lock's history with a cover's rules.
 */
export function historyStateColor(entityId: string, rule: StatusRule): (state: string) => string {
  return (state: string) => STATUS_COLOR[rule(statusKeyFor(state, entityId))];
}

/** The meaning of a switchable device's power button (a light, a fan, a switch, a player): its switch's position read
 *  from the table, as its history bar reads "on" and "off" — on active, off at rest; a position the device cannot say
 *  (devicePower "unknown": no value, or moving) its state's own meaning. ⚠️ THE BIG ON BUTTON FOLLOWS THE STATE (owner,
 *  2026-11-13): it wore the device's category colour when on. */
export function powerStatus(position: "on" | "off" | "unknown", state: string | undefined, entityId: string): StatusKey {
  return position === "unknown" ? statusKeyFor(state ?? "", entityId) : statusKeyFor(position, entityId);
}

/**
 * The `.status-pill` modifier class for each meaning — the DOM counterpart of
 * STATUS_COLOR, so a panel picks its pill tone from the same reading of the
 * state that colours its history bar. Panels used to hand-write the ternary
 * (`locked ? "on" : "danger"`), which is where the misreport was most visible:
 * a lock spends a second or two "locking", which is not `locked`, so the pill
 * went red and read UNLOCKED every single time the door was secured.
 */
/** ⚠️ WHAT IS CHOSEN NOW IS FILLED IN THE STATE'S COLOUR (owner, 2026-11-22, colour code rule 3, option B): a window's
 *  chosen mode or speed (.segmented-device) and its chosen light colour's ring, as a list's switch and padlock (02-hud)
 *  and the window's pill. A button that ACTS wears where it leads instead (leadsTo). The fill and the ink on it, as CSS
 *  custom properties `--state` / `--state-ink`: `--on-status` on the strong fills (white; dark in the dark theme), dark on the amber and the light grey
 *  (healthPill's inks), the text's own on no value. */
const STATE_INK: Record<StatusKey, string> = {
  usual: "var(--on-status)", active: "var(--on-status)", rest: "var(--on-status)", detected: "var(--on-status)", transitional: "var(--on-status)", warn: "#17191A", unavailable: "#17191A",
  noValue: "var(--text-primary)",
};
export function stateFill(key: StatusKey): Record<string, string> {
  return { "--state": STATUS_COLOR[key], "--state-ink": STATE_INK[key] };
}

/** ⚠️ A WORDED BUTTON THAT MOVES A DEVICE WEARS WHERE IT LEADS (owner, 2026-11-22: "I expect to see the Lock Door
 *  button in green because that's the colour of Locked state, and similarly for all other similar button"): "Lock
 *  door", "Turn off" and "Close" the resting red, "Unlock door…", "Turn on" and "Open" the in-use green (2027-01-01);
 *  its icon shows that same end (a closed padlock on "Lock door"). Drawn tinted and outlined in it (`.action`,
 *  03-panels.css), never filled: a filled button is the state now (a list's switch and padlock, the chosen mode). A
 *  command that leads to no state (a blind's Stop) is plain. `target` is the state as the villa's system names it.
 *  A list heading's Turn all on/off over switches is the exception the owner chose (2026-12-09, BulkToggle): it wears
 *  the switches' own state, at rest all off, active one on. */
export function leadsTo(entityId: string, target: string, rule: StatusRule): Record<string, string> {
  return { "--leads": STATUS_COLOR[rule(statusKeyFor(target, entityId))] };
}

export const STATUS_PILL_CLASS: Record<StatusKey, string> = {
  usual: "usual",
  active: "active",
  rest: "rest",
  detected: "detected",
  transitional: "transitional",
  /** A device's "needs attention" is always urgent (an alarm, a critical device silent: an open fault is no state of
   *  the device), so its pill is the urgent one: amber, pulsing (03-panels `.status-pill.danger`). */
  warn: "danger",
  unavailable: "unavailable",
  noValue: "novalue",
};

/**
 * A binary_sensor's meaning. When it has a PROBLEM state — its device class's (leak, smoke, gas, tamper, a low
 * battery…: deviceCondition.windowProblemState) — that state needs attention (amber, urgent) and the OTHER one is the device alive in
 * its usual state: "usual", green. A detector's (`detects`: motion, presence, a sound) on is detected, red, and its
 * off usual, green. Any other (a door, a plug, a running pump): on is active, off at rest. Unavailable/unknown keep their own meaning.
 *
 * ⚠️ "NO LEAK" WAS GREY (owner, 2026-10-05): a leak sensor reporting no leak read "Off / idle", as if switched off,
 * when it is watching and finding nothing — the state an owner wants to see. ⚠️ AN OPEN DOOR IS ACTIVE AND A
 * DETECTION detected, never an alarm (owner, 2026-11-13).
 */
export function binaryStatus(state: string, alertState?: string, detects = false): StatusKey {
  const plain = statusKeyFor(state, "binary_sensor");
  if (state !== "on" && state !== "off") return plain;
  if (alertState === "on" || alertState === "off") return state === alertState ? "warn" : "usual";
  if (detects) return state === "on" ? "detected" : "usual";
  return plain;
}

/** A text sensor's own values that the table does not name are SERIES, told apart by colour, never statuses: the brand
 *  accents, which carry no status meaning (as MergedReadings' series). */
const SERIES = ["var(--accent)", "var(--accent-warm)", "var(--accent-strong)", "var(--accent-teal)"];

/** The meaning a state word has for this device (its domain's table, then the transitional and universal ones, as
 *  statusKeyFor: a band says what the pill above it says), or undefined: a word only a device of its own uses ("sunny",
 *  "charging"). */
function knownStatus(state: string, entityId: string): StatusKey | undefined {
  const own = DOMAIN_STATES[domainOf(entityId)]?.[state];
  if (own) return own;
  return TRANSITIONAL_STATES.has(state) ? "transitional" : UNIVERSAL_STATES[state];
}

/**
 * Stable colour-per-distinct-state for an arbitrary text/enum sensor whose possible values aren't known ahead of time
 * (an access point's "connected"/"disconnected", a weather condition string, …): a word the table knows takes its
 * meaning's colour (a "disconnected" is amber here as everywhere), any other a series colour in first-seen order,
 * cycling if there are more distinct words than colours.
 */
export function paletteColorFor(states: string[], entityId: string): (state: string) => string {
  const map = new Map<string, string>();
  let i = 0;
  for (const s of states) {
    // ⚠️ NOT A VALUE (2.496.179): "unavailable"/"unknown" took a palette slot
    // like "connected" did, so an access point's lost stretches were painted
    // dark green inside its green bar (owner's screenshot). They are the one
    // meaning every chart shows in the legend's colour — see paintState.
    if (UNKNOWN_STATES.has(s) || map.has(s)) continue;
    const known = knownStatus(s, entityId);
    map.set(s, known ? STATUS_COLOR[known] : SERIES[i++ % SERIES.length]);
  }
  return paintState((state: string) => map.get(state) ?? "var(--text-dim)");
}

/**
 * Any chart's colouring, with the one rule every chart shares: an unavailable stretch is ALWAYS lost contact's colour
 * (STATUS_COLOR.unavailable), and an unknown one ALWAYS the empty track (noValue), whatever the device's own mapping
 * says. The timeline applies it to whatever `colorFor` it is given, so no panel can forget it (2.496.179).
 */
export function paintState(colorFor: (state: string) => string): (state: string) => string {
  return (state: string) => {
    if (!UNKNOWN_STATES.has(state)) return colorFor(state);
    return contactOf(state) === "lost" ? STATUS_COLOR.unavailable : STATUS_COLOR.noValue;
  };
}

/* A lock's words and its bolt (lockState, lockBolt) are not colours: they moved to utils/entityState, beside the
   switch position they decide (architecture review, 2026-12-11). */
