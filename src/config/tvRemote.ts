// src/config/tvRemote.ts
// THE KEYS OF A PLAYER'S REMOTE (owner, 2026-12-21: "a click on the icon on the `Now on` section will open a new modal
// with a virtual remote"; design 5, the apps first, with design 6's volume rocker on the right). Pure: what the player
// and the entities of its device offer, each key with the one command it sends; a key the device does not offer is
// absent, and the window draws only what is here (tests/oracles/tv_remote.mjs).
//
// ⚠️ FROM WHAT THE DEVICE OFFERS, NEVER A MAKE: a player's own features first (volume, mute, its source list), then the
// entities of its device and of the devices the villa's system links to it by a shared connection (a TV's MAC address:
// one integration gives the player, another the remote's buttons). A key is a button entity named for it ("…_remote_up",
// "…_dpad_left", "…_nav_ok"), a volume a number entity named "…_volume", a mute a switch named "…_mute", the apps a
// select named "…_app" / "…_apps" / "…_launch_app".

import type { HassEntity } from "@/types/ha.types";

export type NavKey = "up" | "down" | "left" | "right" | "ok" | "back" | "home";
export const NAV_KEYS: readonly NavKey[] = ["up", "down", "left", "right", "ok", "back", "home"];

/** One command: the villa's service and its data, sent to `target`. */
export interface RemoteCall {
  domain: string;
  service: string;
  data: Record<string, unknown>;
  target: string;
}

export interface RemoteKeys {
  /** The arrows, OK, Back and Home it has. */
  nav: Partial<Record<NavKey, RemoteCall>>;
  /** Its volume: the level (0-100) when it reports one, louder and quieter when it can step or be set. */
  volume: { level: number | undefined; up: RemoteCall | undefined; down: RemoteCall | undefined } | undefined;
  /** Its mute, and whether it is muted now. */
  mute: { on: boolean; set: (on: boolean) => RemoteCall } | undefined;
  /** The apps it can open, the one it shows now (by name), and the command that opens one. */
  apps: { options: string[]; current: string | undefined; open: (name: string) => RemoteCall } | undefined;
}

// HA's media_player features
const VOLUME_SET = 4, VOLUME_MUTE = 8, SELECT_SOURCE = 2048, VOLUME_STEP = 1024;

const NAV_WORD = /(?:^|_)(?:remote|dpad|nav|navigate|cursor|key)_(up|down|left|right|ok|select|enter|back|home)$/;
const NAV_OF: Record<string, NavKey> = { up: "up", down: "down", left: "left", right: "right", ok: "ok", select: "ok", enter: "ok", back: "back", home: "home" };

const objectId = (id: string) => id.slice(id.indexOf(".") + 1);
const usable = (e: HassEntity | undefined): e is HassEntity => !!e && e.state !== "unavailable";

/** Any key at all: the Now on row's logo opens the remote only then. */
export function hasRemote(keys: RemoteKeys): boolean {
  return Object.keys(keys.nav).length > 0 || !!keys.volume || !!keys.mute || !!keys.apps;
}

/**
 * The remote of `playerId`. `entities`: the villa's states. `linked`: the entity ids of its device and of the devices
 * linked to it (tvRemote.linkedEntityIds), the player's own included or not.
 */
export function remoteKeys(playerId: string, entities: Readonly<Record<string, HassEntity>>, linked: readonly string[]): RemoteKeys {
  const player = entities[playerId];
  const f = Number(player?.attributes.supported_features ?? 0);
  const others = linked.filter((id) => id !== playerId).map((id) => entities[id]).filter(usable);
  const named = (domain: string, re: RegExp) => others.find((e) => e.entity_id.startsWith(`${domain}.`) && re.test(objectId(e.entity_id)));
  const press = (e: HassEntity): RemoteCall => ({ domain: "button", service: "press", data: {}, target: e.entity_id });
  const toPlayer = (service: string, data: Record<string, unknown> = {}): RemoteCall => ({ domain: "media_player", service, data, target: playerId });

  const nav: Partial<Record<NavKey, RemoteCall>> = {};
  for (const e of others) {
    if (!e.entity_id.startsWith("button.")) continue;
    const m = NAV_WORD.exec(objectId(e.entity_id));
    if (m && !nav[NAV_OF[m[1]]]) nav[NAV_OF[m[1]]] = press(e);
  }

  // the volume: the player's own level, else its device's number
  const levelOf = typeof player?.attributes.volume_level === "number" && (f & VOLUME_SET)
    ? Math.round((player.attributes.volume_level as number) * 100) : undefined;
  const volNumber = named("number", /(?:^|_)volume$/);
  const numLevel = volNumber && Number.isFinite(Number(volNumber.state)) ? Number(volNumber.state) : undefined;
  const level = levelOf ?? numLevel;
  const setLevel = (to: number): RemoteCall | undefined => {
    if (levelOf !== undefined) return toPlayer("volume_set", { volume_level: Math.min(100, Math.max(0, to)) / 100 });
    if (!volNumber) return undefined;
    const min = Number(volNumber.attributes.min ?? 0), max = Number(volNumber.attributes.max ?? 100);
    return { domain: "number", service: "set_value", data: { value: Math.min(max, Math.max(min, to)) }, target: volNumber.entity_id };
  };
  const stepBtn = (dir: "up" | "down") => named("button", new RegExp(`(?:^|_)volume_${dir}$`));
  const step = (dir: "up" | "down"): RemoteCall | undefined => {
    if (f & VOLUME_STEP) return toPlayer(dir === "up" ? "volume_up" : "volume_down");
    const b = stepBtn(dir);
    if (b) return press(b);
    // a level it can only set: a step of its own (its number's `step`), one point otherwise
    const by = volNumber && levelOf === undefined ? Number(volNumber.attributes.step ?? 1) || 1 : 1;
    return level !== undefined ? setLevel(level + (dir === "up" ? by : -by)) : undefined;
  };
  const up = step("up"), down = step("down");
  const volume = level !== undefined || up || down ? { level, up, down } : undefined;

  // the mute: the player's own, else its device's switch
  let mute: RemoteKeys["mute"];
  if ((f & VOLUME_MUTE) && typeof player?.attributes.is_volume_muted === "boolean") {
    mute = { on: player.attributes.is_volume_muted as boolean, set: (on) => toPlayer("volume_mute", { is_volume_muted: on }) };
  } else {
    const sw = named("switch", /(?:^|_)mute$/);
    if (sw) mute = { on: sw.state === "on", set: (on) => ({ domain: "switch", service: on ? "turn_on" : "turn_off", data: {}, target: sw.entity_id }) };
  }

  // the apps: the player's own source list, else its device's "launch app" choice
  const current = typeof player?.attributes.source === "string" ? player.attributes.source as string : undefined;
  const list = player?.attributes.source_list;
  let apps: RemoteKeys["apps"];
  if ((f & SELECT_SOURCE) && Array.isArray(list) && list.length > 0) {
    apps = { options: list.map(String), current, open: (source) => toPlayer("select_source", { source }) };
  } else {
    const sel = named("select", /(?:^|_)(?:launch_)?apps?$/);
    const options = sel?.attributes.options;
    if (sel && Array.isArray(options) && options.length > 0) {
      // the app shown now: the choice's own state when it is one of its options, else the player's source
      const own = options.map(String).find((o) => o === sel.state);
      apps = { options: options.map(String), current: own ?? current, open: (option) => ({ domain: "select", service: "select_option", data: { option }, target: sel.entity_id }) };
    }
  }
  return { nav, volume, mute, apps };
}

/** Is `option` the app shown now (`current`)? By its name in any case, or, for a TV that names an app shorter while it
 *  shows it ("browser" for "Web Browser", owner 2026-12-21), the one option of `options` that ends with that word. */
export function isCurrentApp(option: string, current: string | undefined, options: readonly string[] = [option]): boolean {
  if (!current) return false;
  const want = current.trim().toLowerCase(), name = option.trim().toLowerCase();
  if (name === want) return true;
  if (options.some((o) => o.trim().toLowerCase() === want)) return false;
  const ends = options.filter((o) => o.trim().toLowerCase().endsWith(` ${want}`));
  return ends.length === 1 && ends[0] === option;
}

/**
 * The entity ids of `entityId`'s device, of the whole it is a part of (deviceUnits), and of the devices the villa's
 * system links to it by a shared connection (deviceTwins).
 */
export function linkedEntityIds(entityId: string, entityDeviceIds: Readonly<Record<string, string>>,
  deviceUnits: Readonly<Record<string, string>>, deviceTwins: Readonly<Record<string, string>>): string[] {
  const whole = (d: string) => { const u = deviceUnits[d] ?? d; return deviceTwins[u] ?? u; };
  const own = entityDeviceIds[entityId];
  if (!own) return [];
  const mine = whole(own);
  return Object.keys(entityDeviceIds).filter((id) => whole(entityDeviceIds[id]) === mine);
}
