// tests/oracles/tv_remote.mjs
// A PLAYER'S REMOTE (config/tvRemote; owner, 2026-12-21: the Now on row's logo opens a remote, design 5 with design
// 6's volume rocker): the keys come from what the device offers, the player's own features first, then the entities
// of its device and of the devices linked to it by a shared hardware address; a key it does not offer is absent.
import { ck, done } from "../consistency/check.mjs";
const { remoteKeys, hasRemote, linkedEntityIds, isCurrentApp } = await import("@/config/tvRemote");
const { deviceTwins } = await import("@/ha/registryResolve");

const e = (id, state, attributes = {}) => ({ entity_id: id, state, attributes });
const byId = (...list) => Object.fromEntries(list.map((x) => [x.entity_id, x]));

console.log("  a TV whose remote's buttons come from a second integration:");
{
  // the player (one integration) and its remote's buttons (another), two devices with one MAC address
  const twins = deviceTwins([
    { id: "dev_player", area_id: null, connections: [["mac", "EC:31:00:00:00:01"]] },
    { id: "dev_buttons", area_id: null, connections: [["mac", "ec:31:00:00:00:01"]] },
    { id: "dev_other", area_id: null, connections: [["mac", "aa:aa:aa:aa:aa:aa"]] },
  ]);
  ck("two devices with one address are one machine (in any case); a device with its own address is absent",
     twins.dev_player === twins.dev_buttons && twins.dev_other === undefined, twins);
  const devs = { "media_player.example_tv": "dev_player", "button.tv_remote_up": "dev_buttons", "button.tv_remote_ok": "dev_buttons",
    "button.tv_remote_back": "dev_buttons", "button.tv_volume_up": "dev_buttons", "button.tv_volume_down": "dev_buttons",
    "number.tv_volume": "dev_buttons", "switch.tv_mute": "dev_buttons", "select.tv_app": "dev_buttons",
    "button.lamp_remote_down": "dev_other" };
  const linked = linkedEntityIds("media_player.example_tv", devs, {}, twins);
  ck("its remote reads its own device and the linked one, never another device's", linked.includes("button.tv_remote_up")
     && linked.includes("select.tv_app") && !linked.includes("button.lamp_remote_down"), linked);
  const states = byId(
    e("media_player.example_tv", "on", { source: "Netflix", supported_features: 384 }),
    e("button.tv_remote_up", "unknown"), e("button.tv_remote_ok", "unknown"), e("button.tv_remote_back", "unavailable"),
    e("button.tv_volume_up", "unknown"), e("button.tv_volume_down", "unknown"),
    e("number.tv_volume", "47", { min: 0, max: 100 }), e("switch.tv_mute", "off"),
    e("select.tv_app", "unknown", { options: ["Netflix", "YouTube", "Settings"] }),
    e("button.lamp_remote_down", "unknown"));
  const k = remoteKeys("media_player.example_tv", states, linked);
  ck("its keys: Up and OK pressed on their buttons; no Down (another device's), no Back (not answering), no arrow from a volume button",
     k.nav.up?.target === "button.tv_remote_up" && k.nav.up.service === "press" && k.nav.ok?.target === "button.tv_remote_ok"
     && !k.nav.down && !k.nav.back && !k.nav.home, k.nav);
  ck("its volume: the level its number reports, louder and quieter its buttons",
     k.volume?.level === 47 && k.volume.up?.target === "button.tv_volume_up" && k.volume.down?.target === "button.tv_volume_down", k.volume);
  ck("its mute: its switch, turned on when muting", k.mute?.on === false && k.mute.set(true).service === "turn_on" && k.mute.set(true).target === "switch.tv_mute");
  ck("its apps: its choice's options, opened by choosing one; the one shown now is the player's source, in any case",
     k.apps?.options.join() === "Netflix,YouTube,Settings" && k.apps.open("YouTube").data.option === "YouTube"
     && isCurrentApp("Netflix", k.apps.current) && isCurrentApp("netflix ", "Netflix") && !isCurrentApp("YouTube", k.apps.current), k.apps);
  ck("a remote with any key opens; one with none does not", hasRemote(k)
     && !hasRemote(remoteKeys("media_player.example_tv", byId(e("media_player.example_tv", "on", { supported_features: 384 })), [])), k);
}

console.log("  a player that offers it all itself:");
{
  // VOLUME_SET 4 + VOLUME_MUTE 8 + VOLUME_STEP 1024 + SELECT_SOURCE 2048
  const p = e("media_player.box", "playing", { supported_features: 4 + 8 + 1024 + 2048, volume_level: 0.3, is_volume_muted: true,
    source: "Spotify", source_list: ["Spotify", "TuneIn"] });
  const k = remoteKeys("media_player.box", byId(p), ["media_player.box"]);
  ck("its own level, steps, mute and sources; no arrows (it offers none)",
     k.volume?.level === 30 && k.volume.up?.service === "volume_up" && k.mute?.on === true
     && k.mute.set(false).data.is_volume_muted === false && k.apps?.open("TuneIn").service === "select_source"
     && Object.keys(k.nav).length === 0, k);
  const bare = remoteKeys("media_player.bare", byId(e("media_player.bare", "on", { supported_features: 384 })), ["media_player.bare"]);
  ck("a player offering none of it has no remote", !hasRemote(bare), bare);
  const setOnly = remoteKeys("media_player.s", byId(e("media_player.s", "on", { supported_features: 4, volume_level: 1 })), []);
  ck("a level it can only set: louder and quieter set it a step, never past the top",
     setOnly.volume?.up?.data.volume_level === 1 && setOnly.volume.down?.data.volume_level === 0.99, setOnly.volume);
}

console.log("  an app the TV names shorter while it shows it:");
{
  const opts = ["Home Hub", "Web Browser", "Netflix"];
  ck("\"browser\" rings Web Browser alone; \"home\" rings nothing (Home Hub only starts with it)",
     isCurrentApp("Web Browser", "browser", opts) && !isCurrentApp("Netflix", "browser", opts)
     && !opts.some((o) => isCurrentApp(o, "home", opts)) && isCurrentApp("Netflix", "netflix", opts));
  const { appLogo } = await import("@/config/appLogos");
  ck("its logo is the app's, both names", appLogo("browser")?.title === "Web Browser" && appLogo("Web Browser")?.title === "Web Browser"
     && appLogo("Browser")?.title === "Web Browser");
}

console.log("  its limits, from both sides:");
{
  const at = (lvl) => remoteKeys("media_player.s", byId(e("media_player.s", "on", { supported_features: 4, volume_level: lvl })), []).volume;
  ck("just under the top: louder reaches it; at the bottom: quieter stays at 0, just above it reaches 0",
     at(0.99).up.data.volume_level === 1 && at(0).down.data.volume_level === 0 && at(0.01).down.data.volume_level === 0, [at(0.99), at(0)]);
  const num = (v, attrs) => remoteKeys("media_player.n", byId(e("media_player.n", "on", { supported_features: 0 }),
    e("number.n_volume", String(v), attrs)), ["number.n_volume"]).volume;
  ck("a number's own range and step: 5 a step, never past its max or under its min",
     num(50, { min: 0, max: 60, step: 5 }).up.data.value === 55 && num(58, { min: 0, max: 60, step: 5 }).up.data.value === 60
     && num(3, { min: 0, max: 60, step: 5 }).down.data.value === 0 && num(5, { min: 0, max: 60, step: 5 }).down.data.value === 0,
     num(50, { min: 0, max: 60, step: 5 }));
  const t = deviceTwins([{ id: "a", connections: [["mac", "1"]] }, { id: "b", connections: [["mac", "2"]] },
    { id: "c", connections: [["mac", "1"], ["mac", "2"]] }]);
  ck("a machine seen through two addresses is one whole", t.a === "a" && t.b === "a" && t.c === "a", t);
}

done("✅ a player's remote draws what its device offers, from the player and its linked devices");
