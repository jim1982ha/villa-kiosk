// src/config/windowState.ts
// WHAT A DEVICE'S WINDOW SAYS ABOUT ITS STATE — one reading (architecture review, owner 2026-12-11: "Do all of the
// strong ones"). Pure: tests/oracles/window_state.mjs drives it by value, device kind by device kind.
//
// ⚠️ SIX PLACES READ IT FOR THEMSELVES. "Is it on" was decided by the window's header (devicePower, then the source,
// then the logo), by ControlFrame (deviceSwitch for its power button, controlPill for its pill and its Now on row), by
// the fan and the TV windows (devicePower(...).position === "on" for their controls); the lock window read its bolt
// and worded its pill itself, the blind its pill; and the controls' fill took the pill's CSS class and read it BACK to
// a meaning (stateColors.pillKey). Every window now asks here and only lays the answer out; the meaning stays a status
// key throughout, and its pill class is derived once, in `pillOf`.
//
// POWER, NOT ACTIVITY: "on" here is the switch's position (devicePower: a paused TV is on). "Lit right now", what a
// map badge shows (deviceActivity.isOnNow), is a different question and stays there.

import type { HassEntity } from "@/types/ha.types";
import { deviceSwitch, type DeviceSwitch } from "@/utils/devicePower";
import { lockBolt, lockState, type LockBolt } from "@/utils/entityState";
import { leadsTo, powerStatus, stateFill, statusKeyFor, STATUS_PILL_CLASS, type StatusKey, type StatusRule } from "@/utils/stateColors";
import { NOT_IN_HA } from "@/utils/deviceHealth";
import { coverState, coverStateLabel } from "@/utils/panelRules";
import { appLogo, type AppLogo } from "./appLogos";
import { stateWords } from "./reading";

/** How a window says its device's state, as its panel draws it: "power", a switch with its big button (a light, a fan,
 *  a switch, a player); "state", its state in its words (an A/C's mode, any other device); "lock", its bolt; "cover",
 *  its position. */
export type WindowFace = "power" | "state" | "lock" | "cover";

/** A window's state pill: its words, its meaning (its device's rule applied) and that meaning's `.status-pill` class. */
export interface WindowPill {
  text: string;
  status: StatusKey;
  /** The `.status-pill` modifier class ("active", "danger", "transitional"…): `status`, painted. */
  tone: string;
}

/** What a device that is on shows: its source as the owner says it ("YouTube"), and its app's logo when the Kiosk has
 *  one (config/appLogos). */
export interface NowShowing {
  source: string;
  logo: AppLogo | undefined;
}

/** The window's Now on row (panels/NowOn): what it shows, and what the device is doing with it ("Playing", "Paused"),
 *  in that state's own pill unless the device can be paused. */
export interface NowOnRow extends NowShowing {
  /** Undefined for a player that can play and pause but has nothing to play (a TV on its home screen): its power
   *  button already says it is on, and a Play there would play nothing (owner, 2026-12-21). */
  activity: WindowPill | undefined;
  /** A player that can play and pause (canPlayPause): its pill IS its Play / Pause button (owner, 2026-12-12: "allow
   *  user to directly play/pause in this pill"), named by what a tap does; any other device's says its activity. */
  player: boolean;
}

export interface WindowState {
  face: WindowFace;
  /** Its switch (devicePower.deviceSwitch): which way it sits, the service that throws it, whether to ask first; `on`
   *  its position is on; `leads` the power button's colour, where a tap leads (stateColors.leadsTo). */
  power: DeviceSwitch & { on: boolean; leads: Record<string, string> };
  /** The pill above its controls (ControlFrame), or what GenericPanel shows. */
  pill: WindowPill;
  /** A switch that is on and says what it shows: its Now on row, drawn under its power button instead of the pill. */
  nowOn: NowOnRow | undefined;
  /** What is chosen now (a mode, a speed, a light's colour) is filled in the pill's colour (`--state`,
   *  stateColors.stateFill), so it cannot say another state than the pill. */
  fill: Record<string, string>;
  /** A lock's bolt (entityState.lockBolt): its padlock and its buttons; "unknown" for any other face. */
  bolt: LockBolt;
}

/** The one place a meaning becomes its pill's class. */
function pillOf(text: string, status: StatusKey): WindowPill {
  return { text, status, tone: STATUS_PILL_CLASS[status] };
}

/** A state's meaning, the same reading that colours its history bar (stateColors.statusKeyFor, by the entity's
 *  domain), its device's rule applied; no entity at all is lost contact, never the empty track of a blank state. */
const stateStatus = (id: string, state: string | undefined, rule: StatusRule): StatusKey =>
  rule(state === undefined ? "unavailable" : statusKeyFor(state, id));

/** What a device that is on shows, as the owner says it: its `source` (a TV's app or input), "YouTube AdFree" as
 *  "YouTube"; undefined when it reports none. */
function sourceOf(entity: HassEntity | undefined): string | undefined {
  const raw = entity?.attributes.source;
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) return undefined;
  if (/^youtube adfree$/i.test(name)) return "YouTube";
  // a source reported all in small letters ("home", a TV's home screen) starts with a capital, as every name on screen
  // (owner, 2026-12-21: "home")
  return name === name.toLowerCase() ? name.charAt(0).toUpperCase() + name.slice(1) : name;
}

/** A player that says it can pause AND play (HA's media_player features PAUSE 1, PLAY 16384), which sends media_pause
 *  or media_play, each refused without its own bit. The bits are a player's: another domain's same bits mean
 *  something else. */
function pausable(entity: HassEntity | undefined, entityId: string): boolean {
  const f = Number(entity?.attributes.supported_features ?? 0);
  return entityId.startsWith("media_player.") && (f & 16385) === 16385;
}

/** What a player has in hand: playing, paused or loading something. "on" or "idle" is a player with nothing to play
 *  (a TV on its home screen). */
const HOLDS_MEDIA = new Set(["playing", "paused", "buffering"]);

/** A pausable player with something to play: its window offers Play / Pause (panels/PlayPause). ⚠️ ONLY WITH SOMETHING
 *  TO PLAY (owner, 2026-12-21: "show the Play button only when there is something to play"): a TV on its home screen
 *  showed Play, and a tap played nothing. */
export function canPlayPause(entity: HassEntity | undefined, entityId: string): boolean {
  return pausable(entity, entityId) && HOLDS_MEDIA.has(entity?.state ?? "");
}

/** What a device shows while its switch is on (devicePower: a paused TV is on), undefined when it is not on or
 *  reports no source. Its badge wears its logo (badgeIconKeys.iconKeyFor: map, header, lists), its Now on row says
 *  it (`nowOn`). */
export function nowShowing(entity: HassEntity | undefined, entityId: string): NowShowing | undefined {
  if (deviceSwitch(entity, entityId).position !== "on") return undefined;
  const source = sourceOf(entity);
  return source ? { source, logo: appLogo(source) } : undefined;
}

/** What the owner's device settings give the window: its id, its name, "ask before switching" (EntityMapping). */
interface WindowMapping {
  entityId: string;
  label?: string;
  requireConfirm?: boolean;
}

/**
 * THE reading of one device window's state. `rule`: its device's (DeviceLook.statusRule, the window's
 * PanelActions.badge.statusRule). `position`: a cover's, as its slider shows it while dragged (it follows the device
 * otherwise); the device's own when not given.
 *
 * The pill: a switch says On or Off (its power, as its history bar colours it: stateColors.powerStatus), or what it
 * shows when it is on and reports a source ("YouTube", "HDMI 1"); a lock its bolt in a lock's words ("Unlocking",
 * "Jammed"); a cover "Open", "Partially open (40%)", "Closed"; any other its state in its words ("Cool", "Playing"). A
 * switch whose position cannot be read (no value, moving) says its state as any other device.
 */
export function deviceWindowState(
  face: WindowFace,
  entity: HassEntity | undefined,
  mapping: WindowMapping,
  rule: StatusRule,
  /** The villa's system does not have it (VillaDevices.missing, the villa model's one answer): false until the villa has
   *  been read whole. */
  missing: boolean,
  position?: number,
): WindowState {
  const id = mapping.entityId;
  // ⚠️ NOT MISSING BEFORE THE VILLA IS READ (review of the villa read, 2026-12-14): an absent state was Missing here
  // whatever the read; until the whole villa is read it is a state with no value yet ("unknown": "Unknown", quiet)
  const state = entity?.state ?? (missing ? undefined : "unknown");
  const sw = deviceSwitch(entity, id, mapping);
  const on = sw.position === "on";
  const power = { ...sw, on, leads: leadsTo(id, on ? "off" : "on", rule) };
  let pill: WindowPill;
  let nowOn: NowOnRow | undefined;
  if (face === "lock") {
    // in a lock's words, a switch placed as a lock too (entityState.lockState: "on" Unlocked, "off" Locked); its tone
    // its own domain's, which colours on as unlocked and off as locked. ⚠️ NOT SHOUTED BY ITS WORDS (owner,
    // 2026-11-13): an alarm's pill is in capitals by its tone, every window alike (03-panels .status-pill)
    const words = (lockState(state) ?? "unknown").replace(/_/g, " ");
    pill = pillOf(words.charAt(0).toUpperCase() + words.slice(1), stateStatus(id, state, rule));
  } else if (face === "cover") {
    const pos = position ?? (typeof entity?.attributes.current_position === "number" ? entity.attributes.current_position as number : undefined);
    // part of the way open: the moving colour, as its history bar (panelRules.PARTIALLY_OPEN)
    pill = pillOf(coverStateLabel(state, pos), stateStatus(id, coverState(state, pos), rule));
  } else if (face === "power" && sw.position !== "unknown") {
    pill = pillOf(on ? "On" : "Off", rule(powerStatus(sw.position, state, id)));
    // ⚠️ A PLAYER THAT IS ON SAYS WHAT IT SHOWS (owner, 2026-12-11): its source, "On" when it reports none
    const shows = nowShowing(entity, id);
    if (shows && entity) {
      pill = { ...pill, text: shows.source };
      const activity = stateWords(id, entity.attributes.device_class as string | undefined)(entity.state);
      const idle = pausable(entity, id) && !HOLDS_MEDIA.has(entity.state);
      nowOn = { ...shows, activity: idle ? undefined : pillOf(activity, stateStatus(id, entity.state, rule)), player: canPlayPause(entity, id) };
    }
  } else {
    const dc = entity?.attributes.device_class as string | undefined;
    pill = pillOf(state !== undefined ? stateWords(id, dc)(state) : NOT_IN_HA, stateStatus(id, state, rule));
  }
  return { face, power, pill, nowOn, fill: stateFill(pill.status), bolt: face === "lock" ? lockBolt(state) : "unknown" };
}
