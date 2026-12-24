// tests/oracles/window_state.mjs
// WHAT A DEVICE'S WINDOW SAYS ABOUT ITS STATE, one reading (config/windowState; architecture review, owner
// 2026-12-11): its switch, its pill, what it shows (the badge's logo and the Now on row) and its controls' fill, by
// value, device kind by device kind. The same words and colours the windows showed before it.
import { ck, done } from "../consistency/check.mjs";
const { deviceWindowState, nowShowing } = await import("@/config/windowState");
const { readingOf } = await import("@/config/reading");
const { NOT_IN_HA } = await import("@/utils/deviceHealth");
const { PLAIN_STATUS, statusRule, stateFill, STATUS_COLOR } = await import("@/utils/stateColors");

const e = (id, state, attributes = {}) => ({ entity_id: id, state, attributes });
// over a villa read whole: a device whose state is absent is one the villa's system does not have (VillaDevices.missing)
const win = (face, ent, id = ent?.entity_id, rule = PLAIN_STATUS, position, missing = !ent) => deviceWindowState(face, ent, { entityId: id }, rule, missing, position);
const pill = (w) => `${w.pill.text}|${w.pill.status}|${w.pill.tone}`;
const RED = statusRule({ critical: true, hidden: false });

console.log("  a light, a switch, a fan:");
{
  const on = win("power", e("light.a", "on")), off = win("power", e("switch.a", "off"));
  ck("a light on: \"On\" in use, its switch on, thrown by its own toggle, its controls filled in use",
     pill(on) === "On|active|active" && on.power.on && on.power.flip?.service === "toggle"
     && JSON.stringify(on.fill) === JSON.stringify(stateFill("active")) && on.nowOn === undefined, on);
  ck("a switch off: \"Off\" at rest, its power button leading to in use", pill(off) === "Off|usual|usual" && !off.power.on
     && off.power.leads["--leads"] === STATUS_COLOR.active, off);
  const fan = win("power", e("fan.a", "on", { percentage: 40 }));
  ck("a fan on: \"On\", its speed shown (its switch on)", pill(fan) === "On|active|active" && fan.power.on);
  const unknown = win("power", e("light.a", "unknown"));
  ck("a light with no value: no position, its state in its words in the empty track's pill, nothing thrown on",
     pill(unknown) === "Unknown|noValue|novalue" && !unknown.power.on, pill(unknown));
}

console.log("  a TV:");
{
  // the villa's LG TV's features (it can pause and play, among others)
  const tv = (state, source) => e("media_player.example_tv", state, { supported_features: 4415421, ...(source === undefined ? {} : { source }) });
  const yt = win("power", tv("playing", "YouTube AdFree")), paused = win("power", tv("paused", "Netflix"));
  ck("on with a source: its pill says it (YouTube AdFree as YouTube), its Now on row what it does (Playing blue, owner 2026-12-12), with its logo",
     yt.pill.text === "YouTube" && yt.pill.status === "active" && yt.nowOn?.source === "YouTube" && yt.nowOn.logo?.title === "YouTube"
     && yt.nowOn.activity.text === "Playing" && yt.nowOn.activity.status === "transitional", yt);
  ck("paused: still ON (its power), Now on says Paused in Playing's blue (owner, 2026-12-12: \"Blue, like Playing\")",
     paused.power.on && paused.nowOn?.activity.text === "Paused" && paused.nowOn.activity.status === "transitional"
     && paused.nowOn.activity.tone === yt.nowOn.activity.tone && paused.pill.status === "active", paused);
  const bare = win("power", tv("on")), standby = win("power", tv("standby", "HDMI 1")), input = win("power", tv("on", "HDMI 1"));
  ck("on with no source: \"On\", no Now on row; in standby \"Off\" whatever its source; an input wears its HDMI tile",
     pill(bare) === "On|active|active" && bare.nowOn === undefined && pill(standby) === "Off|usual|usual" && standby.nowOn === undefined
     && input.nowOn?.source === "HDMI 1" && input.nowOn.logo?.title === "HDMI 1");
  const box = win("power", e("switch.tv_box", "on", { source: "Netflix", supported_features: 1 }));
  const mute = win("power", e("media_player.radio", "playing", { source: "Spotify", supported_features: 4 }));
  const half = win("power", e("media_player.box", "playing", { source: "Spotify", supported_features: 1 }));
  ck("a player that can pause has its Play / Pause as its Now on pill (owner, 2026-12-12); one that cannot, or another device that says a source, keeps its activity pill",
     yt.nowOn.player === true && paused.nowOn.player === true && box.nowOn?.player === false && mute.nowOn?.player === false && half.nowOn?.player === false,
     [box.nowOn, mute.nowOn]);
  const home = win("power", tv("on", "home")), idle = win("power", tv("idle", "Netflix"));
  ck("on its home screen, nothing to play: no Play and no pill (owner, 2026-12-21), its source with a capital (\"home\" as Home)",
     home.nowOn?.source === "Home" && home.nowOn.player === false && home.nowOn.activity === undefined && home.nowOn.logo?.title === "LG"
     && idle.nowOn?.player === false && idle.nowOn.activity === undefined, [home.nowOn, idle.nowOn]);
  const { HAServices } = await import("@/ha/HAServiceCalls");
  const sent = [];
  const ws = { callService: (d, s) => { sent.push(`${d}.${s}`); return Promise.resolve(); } };
  HAServices.mediaPlayOrPause(ws, "media_player.example_tv", true); HAServices.mediaPlayOrPause(ws, "media_player.example_tv", false);
  ck("Pause sends pause and Play sends play, never the toggle the villa's TV ignores (owner, 2026-12-12)",
     sent.join() === "media_player.media_pause,media_player.media_play", sent);
  ck("the header reads the same: the logo of what it shows while on, nothing in standby or with no source",
     nowShowing(tv("paused", "YouTube AdFree"), "media_player.example_tv")?.logo?.title === "YouTube"
     && nowShowing(tv("standby", "YouTube AdFree"), "media_player.example_tv") === undefined && nowShowing(tv("on"), "media_player.example_tv") === undefined);
}

console.log("  a lock, a cover:");
{
  const lock = (state) => win("lock", e("lock.door", state));
  ck("a lock: Locked at rest, Unlocked in use, Jammed the urgent amber, Unlocking moving; its bolt with it",
     pill(lock("locked")) === "Locked|usual|usual" && lock("locked").bolt === "thrown"
     && pill(lock("unlocked")) === "Unlocked|active|active" && lock("unlocked").bolt === "open"
     && pill(lock("jammed")) === "Jammed|warn|danger" && lock("jammed").bolt === "jammed"
     && pill(lock("unlocking")) === "Unlocking|transitional|transitional" && lock("unlocking").bolt === "moving",
     ["locked", "unlocked", "jammed", "unlocking"].map((s) => pill(lock(s))));
  ck("  ...a switch placed as a lock: on Unlocked, off Locked", win("lock", e("switch.gate", "on")).pill.text === "Unlocked"
     && win("lock", e("switch.gate", "off")).pill.text === "Locked");
  ck("  ...its controls filled in the pill's colour: jammed amber", JSON.stringify(lock("jammed").fill) === JSON.stringify(stateFill("warn")));
  const cover = (state, pos, drag) => win("cover", e("cover.blind", state, pos === undefined ? {} : { current_position: pos }), undefined, PLAIN_STATUS, drag);
  ck("a cover: Open, Partially open (40%) moving, Closed; the slider's position while dragged; none reported: as it says",
     pill(cover("open", 100)) === "Open|active|active" && pill(cover("open", 40)) === "Partially open (40%)|transitional|transitional"
     && pill(cover("closed", 0)) === "Closed|usual|usual" && cover("open", 100, 30).pill.text === "Partially open (30%)"
     && pill(cover("open")) === "Open|active|active",
     [pill(cover("open", 100)), pill(cover("open", 40)), pill(cover("closed", 0))]);
}

console.log("  any other device, a lost one, a missing one:");
{
  const ac = win("state", e("climate.ac", "cool"));
  ck("an A/C: its mode in its words, in use", pill(ac) === "Cool|active|active", pill(ac));
  const lost = win("power", e("switch.pump", "unavailable"));
  ck("lost contact: \"Unavailable\" grey, no switch to throw; a critical device's the urgent amber",
     pill(lost) === "Unavailable|unavailable|unavailable" && lost.power.flip === null && !lost.power.on
     && win("power", e("switch.pump", "unavailable"), undefined, RED).pill.tone === "danger", pill(lost));
  ck("  ...the same pill a sensor's lost reading draws", readingOf("sensor.t", e("sensor.t", "unavailable"), "sensor", PLAIN_STATUS).pill === lost.pill.tone
     && readingOf("sensor.t", e("sensor.t", "unavailable"), "sensor", RED).pill === "danger");
  const missing = win("state", undefined, "switch.gone");
  ck("a device the villa's system does not have: its words, as lost contact", missing.pill.text === NOT_IN_HA && missing.pill.status === "unavailable", missing.pill);
  const notYet = win("state", undefined, "switch.gone", PLAIN_STATUS, undefined, false);
  ck("  ...before the villa is read whole, a state not in yet: no value yet, quiet, never Missing",
     pill(notYet) === "Unknown|noValue|" + notYet.pill.tone && notYet.pill.text !== NOT_IN_HA, notYet.pill);
  const gonePower = win("power", undefined, "light.gone");
  ck("a power window whose device is gone: no On / Off, nothing shown, its switch not on", gonePower.pill.text !== "On" && gonePower.pill.text !== "Off" && !gonePower.nowOn && !gonePower.power.on, gonePower.pill);
  ck("a critical device's other colours are its own: a switch on is in use", win("power", e("switch.pump", "on"), undefined, RED).pill.tone === "active");
}

done("✅ a device's window says its state once: its switch, its pill, what it shows, its controls' fill");
