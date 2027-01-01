// ONE COLOUR PER MEANING, ON EVERY SURFACE (owner, 2026-11-13: "one colour code for every status"). The table is
// utils/stateColors STATUS_COLOR: active green (on), rest red (off), usual green ("all well": no leak, connected) (owner, 2027-01-01),
// moving blue, needs attention amber (an alarm included since 2026-11-15: urgency is a pulse, never a colour), lost
// contact a light grey, nothing to show the empty track. This drives the states of every kind of device through it by
// value, holds the 3D object's colours, the pills and the theme tokens to the same six meanings, and a device type
// nobody has seen yet to a sensible answer.
//
// ⚠️ IT GUARDS THE DEVICES TO COME: a new domain or a new state word lands on a meaning here (or falls back to "usual"),
// and a new surface reads STATUS_COLOR — the scan at the end refuses a status colour written anywhere else.
import { readFileSync } from "node:fs";
import { ck, done, tsFiles } from "../consistency/check.mjs";
const { h, draw } = await import("../consistency/screen.mjs");
const {
  STATUS_COLOR, STATUS_PILL_CLASS, NOT_KEPT_COLOR, statusKeyFor, binaryStatus, historyStateColor, powerStatus,
  criticalStatus, paletteColorFor, PLAIN_STATUS, statusRule: ruleOf,
} = await import("@/utils/stateColors");
const { STATUS_COLOR3 } = await import("@/babylon/colors");
const { windowStatusOf } = await import("@/config/deviceCondition");
const { presenceOf, presenceStateWords, stageStatus, stageColor } = await import("@/config/presence");
const { default: PowerToggle } = await import("@/components/panels/PowerToggle");

const KEYS = ["usual", "active", "rest", "detected", "transitional", "warn", "unavailable", "noValue"];
const src = (f) => readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8");

console.log("  every kind of device, its on/open state green and its off/closed state red:");
// [domain or entity id, state, meaning]
const TABLE = [
  ["light", "off", "rest"], ["light", "on", "active"],
  ["fan", "off", "rest"], ["fan", "on", "active"],
  ["switch", "off", "rest"], ["switch", "on", "active"],
  ["humidifier", "off", "rest"], ["humidifier", "on", "active"],
  ["cover", "closed", "rest"], ["cover", "open", "active"], ["cover", "opening", "transitional"], ["cover", "closing", "transitional"],
  ["valve", "closed", "rest"], ["valve", "open", "active"],
  ["cover", "partially_open", "transitional"],
  ["lock", "locked", "rest"], ["lock", "unlocked", "active"], ["lock", "open", "active"], ["lock", "locking", "transitional"],
  ["lock", "unlocking", "transitional"], ["lock", "jammed", "warn"],
  ["alarm_control_panel", "disarmed", "rest"], ["alarm_control_panel", "armed_away", "active"],
  ["alarm_control_panel", "arming", "transitional"], ["alarm_control_panel", "triggered", "warn"],
  ["media_player", "off", "rest"], ["media_player", "idle", "rest"], ["media_player", "paused", "transitional"],
  ["media_player", "playing", "transitional"], ["media_player", "buffering", "transitional"],
  ["vacuum", "docked", "rest"], ["vacuum", "cleaning", "active"], ["vacuum", "returning", "transitional"],
  ["climate", "off", "rest"], ["climate", "cool", "active"],
  ["person", "not_home", "rest"], ["person", "home", "active"],
  ["sensor", "fault", "warn"], ["sensor", "21.5", "usual"],
];
const bad = TABLE.filter(([d, s, want]) => statusKeyFor(s, d) !== want).map(([d, s, want]) => ({ d, s, want, got: statusKeyFor(s, d) }));
ck("each domain's states read the meaning the rule gives them", bad.length === 0, bad);
{
  // owner, 2026-11-15: a cover part of the way open is its own state, in the moving colour; fully open active, closed at rest
  const { coverState } = await import("@/utils/panelRules");
  const { deviceWindowState } = await import("@/config/windowState");
  const coverPill = (id, state, position, rule) =>
    deviceWindowState("cover", { entity_id: id, state, attributes: { current_position: position } }, { entityId: id }, rule).pill;
  ck("a cover open at 47% is partially open, in the moving colour; at 100% open; closed closed; one with no position as it says",
     coverState("open", 47) === "partially_open" && coverState("open", 100) === "open" && coverState("closed", 0) === "closed"
     && coverState("open", undefined) === "open"
     && coverPill("cover.<room>_curtain", "open", 47, PLAIN_STATUS).tone === STATUS_PILL_CLASS.transitional
     && coverPill("cover.<room>_curtain", "open", 100, PLAIN_STATUS).tone === STATUS_PILL_CLASS.active
     && coverPill("cover.<room>_curtain", "closed", 0, PLAIN_STATUS).tone === STATUS_PILL_CLASS.rest);
}
ck("  ...the same by a full entity id as by its domain (a lock's \"open\", its latch held, is in use as a cover's open)",
   statusKeyFor("open", "lock.<room>_door") === "active" && statusKeyFor("open", "cover.<room>_blind") === "active"
   && statusKeyFor("locked", "lock.<room>_door") === "rest");

// [device class, state, meaning]: a problem class's problem state amber and its other state green; a class in use
// (a door, a plug) on green and off red; a detector (motion, a sound) detected red and clear green (owner, 2027-01-01)
const BINARY = [
  ["motion", "on", "detected"], ["motion", "off", "usual"],
  ["occupancy", "on", "detected"], ["occupancy", "off", "usual"],
  ["sound", "on", "detected"], ["vibration", "off", "usual"],
  ["door", "on", "active"], ["door", "off", "rest"],
  ["moisture", "on", "warn"], ["moisture", "off", "usual"],
  ["smoke", "on", "warn"], ["gas", "on", "warn"], ["tamper", "on", "warn"],
  ["connectivity", "off", "warn"], ["connectivity", "on", "usual"],
  ["plug", "on", "active"], ["plug", "off", "rest"],
];
const binBad = BINARY.map(([dc, s, want]) => ({ dc, s, want,
  got: windowStatusOf({ entity_id: "binary_sensor.<room>_sensor", state: s, attributes: { device_class: dc } }) }))
  .filter((r) => r.got !== r.want);
ck("a binary sensor: a problem marked by its class is amber, its other state green; in use green, at rest red; a detector Detected red, Clear green",
   binBad.length === 0, binBad);
ck("  ...the problem state needs attention whichever state it is (\"off\" for a lost link)",
   binaryStatus("off", "off") === "warn" && binaryStatus("on", "off") === "usual" && binaryStatus("on", "on") === "warn");

{
  // one device, one colour: its plain window's band says what the pill above it says, whatever its domain
  const pairs = [["camera.x", "idle"], ["update.x", "on"], ["update.x", "off"], ["valve.x", "closed"], ["alarm_control_panel.x", "disarmed"], ["sensor.x", "clear"]];
  const off = pairs.filter(([id, s]) => paletteColorFor([s], id)(s) !== STATUS_COLOR[statusKeyFor(s, id)]);
  ck("a plain window's band and its pill agree; a camera showing its picture and a sensor saying \"clear\" are all well, green",
     off.length === 0 && statusKeyFor("idle", "camera") === "usual" && statusKeyFor("clear", "sensor") === "usual", off);
}

console.log("\n  no contact, no value, and a device nobody has seen yet:");
const anyDomain = ["light", "lock", "cover", "binary_sensor", "sensor", "lawn_mower", "water_heater", undefined];
ck("\"unavailable\" is lost contact, for every domain", anyDomain.every((d) => statusKeyFor("unavailable", d) === "unavailable"));
ck("\"unknown\", a blank, \"none\" and a missing value are no value, for every domain",
   anyDomain.every((d) => ["unknown", "", "none", null, undefined].every((s) => statusKeyFor(s, d) === "noValue")));
let threw = null, unseen = [];
try {
  unseen = [statusKeyFor("mowing", "lawn_mower"), statusKeyFor("returning", "lawn_mower"), statusKeyFor("error", "lawn_mower"),
    statusKeyFor("unknown", "water_heater"), statusKeyFor("some_vendor_word", "a_domain_nobody_has")];
} catch (e) { threw = String(e); }
ck("a domain never seen falls back to a meaning, never throws: mowing active, returning moving, error amber, unknown "
   + "no value, any other word usual", !threw && unseen.join() === "active,transitional,warn,noValue,usual", threw ?? unseen);
ck("  ...and a history bar paints it in a colour of the table", Object.values(STATUS_COLOR).includes(historyStateColor("lawn_mower.x", PLAIN_STATUS)("docked")));

console.log("\n  the table: eight meanings, six colours (on and all well share the green, off and detected the red), none a category's:");
ck("STATUS_COLOR has exactly the eight meanings", JSON.stringify(Object.keys(STATUS_COLOR).sort()) === JSON.stringify([...KEYS].sort()),
   Object.keys(STATUS_COLOR));
const tokens = Object.values(STATUS_COLOR);
ck("  ...eight distinct theme tokens", new Set(tokens).size === 8 && tokens.every((t) => /^var\(--[\w-]+\)$/.test(t)), tokens);
ck("  ...none of them a category colour (--cat-*): a category is a device's identity, never a state",
   tokens.every((t) => !t.includes("--cat-")), tokens);
ck("  ...history no longer kept is the empty track, as no value", NOT_KEPT_COLOR === STATUS_COLOR.noValue);
ck("the 3D object's colours have the same eight keys, six distinct colours",
   JSON.stringify(Object.keys(STATUS_COLOR3).sort()) === JSON.stringify([...KEYS].sort())
   && new Set(Object.values(STATUS_COLOR3).map((c) => c.toHexString())).size === 6, Object.keys(STATUS_COLOR3));
ck("the pills have the same eight keys, eight distinct classes, each drawn by the stylesheet",
   JSON.stringify(Object.keys(STATUS_PILL_CLASS).sort()) === JSON.stringify([...KEYS].sort())
   && new Set(Object.values(STATUS_PILL_CLASS)).size === 8
   && Object.values(STATUS_PILL_CLASS).every((c) => src("styles/03-panels.css").includes(`.status-pill.${c} {`)),
   STATUS_PILL_CLASS);

// Each theme block of the tokens: every status token has a value, the six are six colours, and the usual colour is
// no category's (2.496.792 borrowed the Access control category's for a closed curtain)
const css = src("styles/01-base.css");
const block = (sel) => { const i = css.indexOf(`${sel} {`); return css.slice(i, css.indexOf("\n}", i)); };
const val = (b, name) => (b.match(new RegExp(`--${name}:\\s*([^;]+);`)) ?? [])[1]?.trim();
const BASE = block(":root"), THEMES = { light: BASE, dark: block(':root[data-theme="dark"]') };
const themeBad = [];
for (const [name, b] of Object.entries(THEMES)) {
  const own = (t) => val(b, t) ?? val(BASE, t);
  const vals = tokens.map((t) => own(t.slice(6, -1)));
  const cats = [...BASE.matchAll(/--(cat-[\w-]+):/g)].map((m) => own(m[1]));
  if (vals.some((v) => !v) || new Set(vals).size !== 6 || own("status-active") !== own("status-usual") || own("status-detected") !== own("status-rest") || cats.includes(own("status-usual"))) themeBad.push({ name, vals, cats });
}
ck("every theme gives the eight meanings six colours, on and all well the same green, off and detected the same red, none of its category colours", themeBad.length === 0, themeBad);
{
  // owner, 2026-11-15: every colour of a meaning defined ONE time — the light theme's tokens, and the one mirror the 3D
  // colours, the baked pills and the badge marks read (stateColors.STATUS_HEX), the same values
  // ...and every theme's (owner, 2026-11-22, colour code rule 7: the 3D villa and the room numbers in each theme's shade)
  const { STATUS_HEX, STATUS_HEX_BY_THEME } = await import("@/utils/stateColors");
  const TOKEN = { usual: "status-usual", active: "status-active", rest: "status-rest", detected: "status-detected", transitional: "status-pending", warn: "status-warning",
    unavailable: "status-lost", noValue: "status-off" };
  const blocks = { light: BASE, ...THEMES };
  const off = Object.entries(blocks).flatMap(([name, b]) => Object.entries(TOKEN)
    .filter(([k, t]) => (val(b, t) ?? val(BASE, t))?.toLowerCase() !== STATUS_HEX_BY_THEME[name]?.[k]?.toLowerCase())
    .map(([k, t]) => ({ name, k, token: val(b, t) ?? val(BASE, t), mirror: STATUS_HEX_BY_THEME[name]?.[k] })));
  ck("the table's one hex mirror equals each theme's tokens, theme by theme, meaning by meaning",
     off.length === 0 && Object.keys(STATUS_HEX_BY_THEME).sort().join() === Object.keys(blocks).sort().join()
     && STATUS_HEX === STATUS_HEX_BY_THEME.light, off);
}

// ...and no status colour is the alarm's old violet (owner, 2026-11-15: the alarm merged into amber, urgency is a pulse):
// every status token of every theme a hue at least 30° from the three old values, the token itself gone
const hue = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (!d) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};
const apart = (a, b) => { const d = Math.abs(hue(a) - hue(b)); return Math.min(d, 360 - d); };
const OLD_ALARM = ["#6E57B8", "#A48BE0", "#8C76C8"];
const violet = [];
for (const [name, b] of Object.entries(THEMES)) {
  const own = (t) => val(b, t) ?? val(BASE, t);
  if (own("status-alarm")) violet.push({ name, token: "status-alarm", colour: own("status-alarm") });
  for (const m of BASE.matchAll(/--(status-[\w-]+):/g)) {
    const c = own(m[1]);
    if (/^#[0-9a-f]{6}$/i.test(c) && OLD_ALARM.some((o) => apart(c, o) < 30)) violet.push({ name, token: m[1], colour: c });
  }
}
ck("no status colour is the alarm's old violet, in any theme: the alarm is the amber of needs attention", violet.length === 0, violet);

console.log("\n  the villa's presence, the On button, a critical device:");
const st = { sensorId: "sensor.<villa>_stage", order: [["home", "Someone home"], ["quiet", "Waiting for indoor quiet"],
  ["settle", "Settling"], ["empty", "Empty"]], now: "home", since: null };
ck("presence stages: someone home detected (red), every stage on its way moving, empty green",
   ["home", "quiet", "settle", "empty"].map((s) => stageStatus(st, s)).join() === "detected,transitional,transitional,usual"
   && stageColor(st, "home") === STATUS_COLOR.detected, ["home", "quiet", "settle", "empty"].map((s) => stageStatus(st, s)));
ck("  ...a stage it does not list: lost contact grey when unavailable, else no value",
   stageStatus(st, "unavailable") === "unavailable" && stageStatus(st, "unknown") === "noValue");
const villa = (s) => presenceOf("binary_sensor.<villa>_empty", { "binary_sensor.<villa>_empty": { entity_id: "binary_sensor.<villa>_empty", state: s, attributes: {} } });
ck("  ...the villa empty green, occupied red, lost grey, unknown no value; its band says the same",
   villa("on").tone === "usual" && villa("off").tone === "detected" && villa("unavailable").tone === "unavailable"
   && villa("unknown").tone === "noValue" && presenceStateWords("on").tone === "usual" && presenceStateWords("off").tone === "detected");
ck("the On button's meaning comes from the table: on active, off at rest, no value or moving its state's",
   powerStatus("on", "on", "light.x") === "active" && powerStatus("off", "off", "fan.x") === "rest"
   && powerStatus("on", "on", "switch.x") === "active" && powerStatus("unknown", "unknown", "light.x") === "noValue"
   && powerStatus("unknown", "opening", "cover.x") === "transitional");
// owner, 2026-11-13: the window's pill says the state; the power button names its action. Since 2026-11-22 (colour
// code) its colour is where it leads, as "Lock door" the locked green (owner, 2026-11-22), tinted, never filled
const { deviceWindowState } = await import("@/config/windowState");
// a window's pill as ControlFrame reads it: a switch's ("power") when it has a position, else its state's ("state")
const controlPill = (id, entity, power, rule) => {
  const { pill, nowOn } = deviceWindowState(power ? "power" : "state", entity, { entityId: id }, rule);
  return { text: pill.text, tone: pill.tone, ...(nowOn && { showing: { source: nowOn.source, activity: nowOn.activity?.text, activityTone: nowOn.activity.tone } }) };
};
const { stateFill, leadsTo } = await import("@/utils/stateColors");
const button = (on) => draw(h(PowerToggle, { on, leads: leadsTo("light.x", on ? "off" : "on", PLAIN_STATUS), onClick: () => {} }));
ck("  ...the power button says what a tap does in words, in the colour of where it leads, never a category's",
   button(true).includes("Turn Off") && button(false).includes("Turn On")
   && [button(true), button(false)].every((b) => /class="big-toggle action"/.test(b) && !/--cat-|--device-/.test(b))
   && button(true).includes(`--leads:${STATUS_COLOR.rest}`) && button(false).includes(`--leads:${STATUS_COLOR.active}`), button(true));
ck("  ...every action wears where it leads: Lock door and Close red, Unlock door and Open green",
   leadsTo("lock.x", "locked", PLAIN_STATUS)["--leads"] === STATUS_COLOR.rest && leadsTo("lock.x", "unlocked", PLAIN_STATUS)["--leads"] === STATUS_COLOR.active
   && leadsTo("cover.x", "closed", PLAIN_STATUS)["--leads"] === STATUS_COLOR.rest && leadsTo("cover.x", "open", PLAIN_STATUS)["--leads"] === STATUS_COLOR.active);
ck("  ...a window's controls read the state from its pill: stateFill of the pill's meaning, the theme's own ink on the strong fills (white, dark in the dark theme), dark on amber",
   JSON.stringify(deviceWindowState("power", { entity_id: "light.x", state: "on", attributes: {} }, { entityId: "light.x" }, PLAIN_STATUS).fill) === JSON.stringify(stateFill("active"))
   && JSON.stringify(deviceWindowState("lock", { entity_id: "lock.x", state: "jammed", attributes: {} }, { entityId: "lock.x" }, PLAIN_STATUS).fill) === JSON.stringify(stateFill("warn"))
   && stateFill("usual")["--state"] === STATUS_COLOR.usual && stateFill("active")["--state-ink"] === "var(--on-status)"
   && stateFill("warn")["--state-ink"] === "#17191A");
const light = (state) => ({ entity_id: "light.x", state, attributes: {} });
ck("  ...and every window's pill says the state the same way: On active, Off at rest, an A/C's mode in its words",
   JSON.stringify(controlPill("light.x", light("on"), "on", PLAIN_STATUS)) === JSON.stringify({ text: "On", tone: STATUS_PILL_CLASS.active })
   && JSON.stringify(controlPill("fan.x", light("off"), "off", PLAIN_STATUS)) === JSON.stringify({ text: "Off", tone: STATUS_PILL_CLASS.rest })
   && controlPill("climate.x", { entity_id: "climate.x", state: "cool", attributes: {} }, null, PLAIN_STATUS).tone === STATUS_PILL_CLASS.active);
{
  const tv = (state, source) => ({ entity_id: "media_player.example_tv", state, attributes: source === undefined ? {} : { source } });
  ck("a TV that is on says its source in its pill (YouTube AdFree as YouTube), On when it reports none, Off when off",
     controlPill("media_player.example_tv", tv("playing", "YouTube AdFree"), "on", PLAIN_STATUS).text === "YouTube"
     && controlPill("media_player.example_tv", tv("on", "HDMI 1"), "on", PLAIN_STATUS).text === "HDMI 1"
     && controlPill("media_player.example_tv", tv("on"), "on", PLAIN_STATUS).text === "On"
     && controlPill("media_player.example_tv", tv("on", "  "), "on", PLAIN_STATUS).text === "On"
     && controlPill("media_player.example_tv", tv("off", "HDMI 1"), "off", PLAIN_STATUS).text === "Off"
     && controlPill("switch.tv", { entity_id: "switch.tv", state: "on", attributes: {} }, "on", PLAIN_STATUS).text === "On");
}
{
  const { appLogo } = await import("@/config/appLogos");
  const tvOn = (state) => controlPill("media_player.example_tv", { entity_id: "media_player.example_tv", state, attributes: { source: "YouTube AdFree" } }, "on", PLAIN_STATUS);
  ck("a TV that is on says what it is doing with its source (its Now on row), in that state's own colour: Paused the blue of Playing (owner, 2026-12-12)",
     tvOn("playing").showing?.source === "YouTube" && tvOn("playing").showing?.activity === "Playing"
     && tvOn("paused").showing?.activity === "Paused" && tvOn("paused").showing?.activityTone === tvOn("playing").showing?.activityTone
     && controlPill("media_player.example_tv", { entity_id: "media_player.example_tv", state: "on", attributes: {} }, "on", PLAIN_STATUS).showing === undefined);

  ck("what a TV shows gets its app's logo by the brand's name (YouTube AdFree: YouTube's); no source, no logo",
     appLogo("YouTube AdFree")?.title === "YouTube" && appLogo("Netflix")?.title === "Netflix"
     && appLogo("Spotify - Music and Podcasts")?.title === "Spotify" && appLogo(undefined) === undefined && appLogo(" ") === undefined);
  // EVERY SOURCE OF THE VILLA'S TV HAS A LOGO (owner, 2026-12-12: "make sure there is a logo for each of them"): its
  // brand's, LG's for the TV's own apps ("a unique logo is enough"), an HDMI tile with its port, else its first letter
  {
    const list = ["HDMI 1", "JBL Sound Bar (HDMI2)", "HDMI 3", "HDMI 4", "Live TV", "Apple TV", "Apps", "beIN Sports Connect",
      "Camera", "Disney+", "Glasshouse", "Home Hub", "Homebrew Channel", "LG Gallery+", "LG Link", "Media Player", "Memory Care", "Home",
      "Netflix", "PlxNative", "PlxNative · Standard", "Prime Video", "Sports", "Spotify - Music and Podcasts", "Web Browser",
      "YouTube AdFree", "Settings", "AirPlay", "Airplay 2"];
    const got = list.map((n) => appLogo(n)?.title);
    const want = ["HDMI 1", "HDMI 2", "HDMI 3", "HDMI 4", "LG", "Apple TV", "LG", "beIN Sports", "LG", "Disney+", "Glasshouse", "LG",
      "Homebrew Channel", "LG", "LG", "LG", "Memory Care", "LG", "Netflix", "Plex", "Plex", "Prime Video", "LG", "Spotify", "Web Browser",
      "YouTube", "LG", "AirPlay", "AirPlay"];
    ck("each source of the TV gets its logo: brands by name, LG for the TV's own apps, HDMI by its port (the sound bar's is HDMI 2), any other its first letter",
       got.join("|") === want.join("|"), list.map((n, i) => got[i] === want[i] ? null : `${n}: ${got[i]}`).filter(Boolean));
    // a logo is drawn as its parts, each in its own colour: Prime Video white on its blue tile, HDMI 2 its number on a dark tile
    const { default: AppMark } = await import("@/components/panels/AppMark");
    // the face it fills (the tile's background), then each part's colour, as drawn
    const fills = (source) => {
      const html = draw(h(AppMark, { source, size: 56, className: "now-on-mark" }));
      const face = /background:\s*(#[0-9A-Fa-f]+)/.exec(html)?.[1];
      return [face, ...[...html.matchAll(/<path [^>]*fill="([^"]+)"/g)].map((m) => m[1])].join();
    };
    const letter = (source) => appLogo(source)?.parts;
    ck("  ...drawn in their colours, part by part: Prime Video white on Prime blue, an HDMI input white on a dark tile, a first letter white on a colour of its own, the same each time; Glasshouse its white house on black, Plex white on black with its yellow chevron, Homebrew Channel its mug on crimson",
       fills("Prime Video") === "#0A7AFF,#FFFFFF,#FFFFFF,#FFFFFF" && fills("HDMI 2") === "#1F2328,#FFFFFF,#FFFFFF"
       && fills("Memory Care").endsWith(",#FFFFFF") && fills("Memory Care") === fills("Memory Care")
       && letter("Memory Care")[1].d !== letter("Kodi")[1].d && appLogo("HDMI 2").parts[2].d !== appLogo("HDMI 3").parts[2].d
       && fills("Glasshouse") === "#000000,#FFFFFF" && fills("PlxNative") === "#121212,#FFFFFF,#EBAF00"
       && fills("Homebrew Channel") === "#D6155C,#F2588C,#F7A9C6,#FFFFFF,#FFFFFF",
       [fills("Prime Video"), fills("HDMI 2"), fills("Memory Care"), fills("Glasshouse")]);
    // EVERY LOGO FILLS ITS PLACE (owner, 2026-12-12: "consistently taking the whole space in their placeholder"): a tile
    // logo all of its 56 px face, a plain one (YouTube, LG) nearly all of its white face, never a small mark in the middle
    const span = (source) => Number(/<svg[^>]*\swidth="(\d+)"/.exec(draw(h(AppMark, { source, size: 56, className: "now-on-mark" })))?.[1]);
    const spans = ["Disney+", "Prime Video", "HDMI 1", "Memory Care", "YouTube AdFree", "Settings", "beIN Sports Connect"].map(span);
    ck("  ...each across its whole place: a tile logo all of it, a plain one on white nearly all of it (no wide white frame)",
       spans.slice(0, 4).every((w) => w === 56) && spans.slice(4).every((w) => w >= 48 && w < 56), spans);
  }

  // one icon for every surface (owner, 2026-12-12): the map's badge, the window's header, the device lists
  const { iconKeyFor, appOfKey } = await import("@/babylon/badgeIconKeys");
  const tv = (state, source) => ({ entity_id: "media_player.example_tv", state, attributes: source ? { source } : {} });
  const logoOf = (state, source) => appOfKey(iconKeyFor("media_player", tv(state, source)))?.title;
  ck("a TV's badge wears the logo of what it shows while it is on (paused too, an input or an unknown app as well), its own glyph when it is off or shows nothing",
     logoOf("playing", "YouTube AdFree") === "YouTube" && logoOf("paused", "Netflix") === "Netflix"
     && logoOf("on", "JBL Sound Bar (HDMI2)") === "HDMI 2" && logoOf("on", "Memory Care") === "Memory Care" && logoOf("on", "Settings") === "LG"
     && iconKeyFor("media_player", tv("off", "YouTube AdFree")) === "music"
     && iconKeyFor("media_player", tv("on")) === "music" && appOfKey("music") === undefined);
}
{
  // ONE rule per device (architecture review item 5, 2026-11-14): the look carries it, every surface applies it
  const { statusRule } = await import("@/utils/stateColors");
  const crit = statusRule({ critical: true, hidden: false }), hid = statusRule({ critical: true, hidden: true }),
    plain = statusRule({ critical: false, hidden: false });
  ck("a device's rule: critical, its lost contact needs attention; hidden, never amber; plain, every meaning as it is",
     KEYS.every((k) => crit(k) === criticalStatus(k, true) && plain(k) === k && hid(k) !== "warn")
     && hid("unavailable") === "unavailable" && hid("active") === "active", KEYS.map((k) => [k, crit(k), hid(k)]));
}
ck("a critical device: lost contact needs attention (amber); every other meaning stays",
   criticalStatus("unavailable", true) === "warn" && criticalStatus("unavailable", false) === "unavailable"
   && KEYS.filter((k) => k !== "unavailable").every((k) => criticalStatus(k, true) === k));
ck("a text sensor's words: a word the table knows takes its meaning (\"disconnected\" amber), others a series colour, "
   + "never a status", (() => {
     const p = paletteColorFor(["sunny", "disconnected", "cloudy"], "sensor.x");
     return p("disconnected") === STATUS_COLOR.warn && !tokens.includes(p("sunny")) && !tokens.includes(p("cloudy"))
       && p("unavailable") === STATUS_COLOR.unavailable && p("unknown") === STATUS_COLOR.noValue;
   })());

console.log("\n  one table: no status colour written anywhere else:");
// ⚠️ A SCAN, BECAUSE THE OWNER ASKED FOR A DEFINITION FUTURE CODE CANNOT BYPASS (owner, 2026-11-13). These read the
// tokens by name on purpose: the table itself, its 3D twin's comments, and the badge bake resolving them for a canvas.
const ALLOWED = new Set(["utils/stateColors.ts", "babylon/colors.ts", "config/EntityCategories.ts"]);
const root = new URL("../../src/", import.meta.url).pathname;
const leaks = [];
for (const f of tsFiles(root)) {
  const rel = f.slice(root.length);
  if (ALLOWED.has(rel)) continue;
  readFileSync(f, "utf8").split("\n").forEach((line, i) => {
    const code = line.trim();
    if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) return;
    if (/var\(--status-|var\(--cat-|["'`]--status-/.test(code)) leaks.push(`${rel}:${i + 1}`);
  });
}
ck("no .ts/.tsx outside the table names a status or category token as a colour: read STATUS_COLOR "
   + "(utils/stateColors) for a state, categoryColor for a device's identity", leaks.length === 0, leaks);

// a room's glow: an alarm amber, someone detected red, a door open green (owner, 2026-11-13; the alarm amber since 2026-11-15)
{
  const { motionRouting, motionLit, motionChanges, NOTHING_LIT } = await import("@/babylon/motionRouting");
  const at = (entityId, deviceClass) => motionRouting({ entityId, deviceClass, on: true, type: "binary_sensor", room: "Laundry",
    cameras: [], hasBeam: () => false, cameraRoom: () => undefined, denied: false, enabled: true });
  const leak = at("binary_sensor.example_leak", "moisture"), motion = at("binary_sensor.example_motion", "motion"), door = at("binary_sensor.example_door", "door");
  const { roomKey } = await import("@/config/roomKey");
  const calm = motionLit([motion]), wet = motionLit([motion, leak]);
  const again = motionChanges(calm, wet).rooms;
  ck("a leak's room glows amber, a detection's red, an open door's green; a room lit by two wears the stronger, lit again when it changes",
     leak.rooms[0]?.tone === "warn" && motion.rooms[0]?.tone === "detected" && door.rooms[0]?.tone === "active"
     && again.length === 1 && again[0].on && again[0].tone === "warn" && motionLit([door, motion]).tones.get(roomKey("Laundry")) === "detected"
     && motionChanges(NOTHING_LIT, calm).rooms[0]?.tone === "detected", { leak, motion, again });
}
// ⚠️ THE COLOUR CODE'S RULES (owner, 2026-11-22): a colour says what is true now (1), red only "at rest" (2), a control
// quiet at rest (3), brand green never a state (6)
{
  const read = (f) => readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8");
  const css = ["01-base.css", "02-hud.css", "03-panels.css", "07-facility.css", "08-shared.css"].map((f) => read(`styles/${f}`)).join("\n");
  ck("rule 1: a button that acts wears where it leads, tinted and outlined (.action, --leads); what is chosen now is filled in the state",
     /\.btn\.action \{\s*background: color-mix\(in srgb, var\(--leads\) 18%/.test(css)
     && (read("components/panels/CoverPanel.tsx").match(/look="action"/g) ?? []).length === 2
     && /look="action"/.test(read("components/panels/PlayPause.tsx")) && /big-toggle action/.test(read("components/panels/DeviceAction.tsx")) && /<DeviceAction /.test(read("components/panels/LockPanel.tsx")));
  ck("rule 2: red is only \"at rest\": no app red (--status-danger), no second green (--status-on), no red button",
     !/--status-danger|--status-on\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, "")) && !/\.btn\.danger|\.danger:hover/.test(css));
  {
    // the switch as drawn, a toggle and a padlock, off and on: the fill it wears (SwitchFace.switchFill)
    const { default: SwitchFace } = await import("@/components/panels/SwitchFace");
    const { switchA11y } = await import("@/utils/switchWords");
    const { switchNamed } = await import("../consistency/screen.mjs");
    const fill = (id, on) => switchNamed(draw(h(SwitchFace, { entityId: id, isOn: on, ...switchA11y(id, "Pick", on) })), "Pick")?.fill;
    const unsure = (c) => switchNamed(draw(h(SwitchFace, { entityId: "switch.x", isOn: false, unsure: c, ...switchA11y("switch.x", "Pick", false) })), "Pick")?.fill;
    ck("rule 3: a linked switch offline is the grey of offline, never the red of off; on its way, blue",
       unsure("lost") === STATUS_COLOR.unavailable && unsure("ok") === STATUS_COLOR.transitional && unsure("no-value") === STATUS_COLOR.noValue);
    const got = { off: fill("switch.x", false), on: fill("switch.x", true), locked: fill("lock.x", false), open: fill("lock.x", true) };
    // and no rule of the styles paints a switch itself otherwise (its knob is its own; 2.496.1018 filled a window's in its band's colour)
    const painted = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, sel, body]) => sel.split(",").some((one) => /summary-entity-(toggle|lock)[^\s]*\s*$/.test(one.trim())) && /(^|[;\s])background(-color)?\s*:/.test(body)
        && !/(^|[;\s])background(-color)?\s*:\s*var\(--switch-fill\)\s*;/.test(body))
      .map(([, sel]) => sel.trim());
    ck("rule 3: a switch red when off, green when on, a padlock red locked, green open (owner, 2027-01-01); never another fill",
       got.off === "var(--status-rest)" && got.on === "var(--status-active)" && got.locked === "var(--status-rest)"
       && got.open === "var(--status-active)" && painted.length === 0, { got, painted });
  }
  ck("rule 6: a strip that reports a state takes the status colours: all well green, in between blue, never the brand's",
     /\.strip-ok \{ --strip: var\(--status-usual\); \}/.test(css) && /\.strip-moving \{ --strip: var\(--status-pending\); \}/.test(css));
}
{
  // an error message is amber, as every problem (owner, 2026-11-22, colour code rule 2; it was the app's red, 2026-11-15)
  const { NoticeView } = await import("@/components/hud/Notice");
  const { default: ProblemLine } = await import("@/components/common/ProblemLine");
  const notice = draw(h(NoticeView, { tone: "error", children: "Could not save" }));
  ck("an error notice wears the amber of every problem, never a red",
     notice.includes("var(--status-warning)") && !/--status-(danger|rest)/.test(notice), notice);
  const css = readFileSync(new URL("../../src/styles/08-shared.css", import.meta.url), "utf8");
  const line = draw(h(ProblemLine, { children: "Could not save" }));
  ck("  ...and so does an error line (ProblemLine)",
     /class="problem-line"/.test(line) && /\.problem-line \{[^}]*color: var\(--status-warning-ink\)/.test(css), line);
}

console.log("\n  one amber for every problem, urgency by a pulse (owner, 2026-11-15):");
{
  const { markSurface } = await import("@/config/EntityCategories");
  const { healthPill } = await import("@/babylon/colors");
  const { isUrgent, URGENT_MARKS } = await import("@/utils/deviceActivity");
  const { readingOf } = await import("@/config/reading");
  const { statusRule, STATUS_HEX } = await import("@/utils/stateColors");
  const [alarm, fault, critical] = ["alarm", "fault", "critical"].map((m) => markSurface(m).fill);
  ck("a badge's alarm \"!\", its fault \"!\" and a critical device's \"?\" are one amber", alarm === fault && critical === fault
     && !["#6E57B8", "#A48BE0", "#8C76C8"].includes(alarm.toUpperCase()), { alarm, fault, critical });
  ck("  ...and a room's number is that amber for an alarm as for a fault", healthPill("alert").fill === healthPill("fault").fill
     && healthPill("fault").fill === STATUS_HEX.warn, [healthPill("alert"), healthPill("fault")]);
  const leak = readingOf("binary_sensor.<room>_leak", { entity_id: "binary_sensor.<room>_leak", state: "on",
    attributes: { device_class: "moisture" } }, "binary_sensor", PLAIN_STATUS);
  const silent = readingOf("binary_sensor.<room>_door", { entity_id: "binary_sensor.<room>_door", state: "unavailable",
    attributes: { device_class: "door" } }, "binary_sensor", statusRule({ critical: true, hidden: false }));
  ck("  ...a leak's pill and a critical device's silent pill are amber, the urgent pill",
     leak.status === "warn" && silent.status === "warn" && leak.pill === silent.pill, { leak: leak.pill, silent: silent.pill });
  ck("only an alarm or a critical device silent is urgent (pulses), on either corner of its badge; an Open Fault does not",
     isUrgent({ mark: "alarm", linkPill: null }) && isUrgent({ mark: "critical", linkPill: null })
     && isUrgent({ mark: null, linkPill: "alarm" }) && !isUrgent({ mark: "fault", linkPill: "fault" })
     && !isUrgent({ mark: "lost", linkPill: "on" }) && URGENT_MARKS.size === 2);

  // what the stylesheet does with an urgent mark: the rules that name a selector, outside and inside reduced motion
  const sheet = ["01-base.css", "02-hud.css", "03-panels.css", "04-modals.css", "07-facility.css", "08-shared.css"]
    .map((f) => readFileSync(new URL(`../../src/styles/${f}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")).join("\n");
  const reduced = [...sheet.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
  const plain = sheet.replace(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/g, "");
  const animation = (css, sel) => {
    let found = null;
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sels = m[1].split(",").map((x) => x.trim());
      const a = /(?:^|;|\s)animation:\s*([^;]+)/.exec(m[2]);
      if (a && sels.includes(sel)) found = a[1].trim();
    }
    return found;
  };
  const URGENT = [".status-pill.danger", ".icon-btn.has-alert", ".cockpit-attention-danger", ".urgent"];
  const CALM = [".status-pill.warn", ".icon-btn.has-warn", ".cockpit-attention-warn"];
  const moves = URGENT.map((sel) => [sel, animation(plain, sel)]);
  ck("an urgent pill, the alert button, the Cockpit's urgent icon pulse with the one shared pulse",
     moves.every(([, a]) => /^urgent-pulse\b/.test(a ?? "")), moves);
  ck("  ...their amber twins that are not urgent (a fault, a warning) stay still",
     CALM.every((sel) => !animation(plain, sel)), CALM.map((sel) => [sel, animation(plain, sel)]));
  ck("  ...and with reduced motion asked for, nothing pulses: the amber stays",
     URGENT.every((sel) => animation(reduced, sel) === "none !important"), URGENT.map((sel) => [sel, animation(reduced, sel)]));
}
// A critical device that lost contact is amber on every line of its window: its pill, a linked part's row and the
// history bars under it (architecture review 2026-12-06, item 2: the rule was optional, and five places left it out).
{
  const { readingOf } = await import("@/config/reading");
  const critical = ruleOf({ critical: true, hidden: false });
  const lost = { entity_id: "binary_sensor.x_motion", state: "unavailable", attributes: { device_class: "motion" } };
  const r = readingOf("binary_sensor.x_motion", lost, "binary_sensor", critical);
  ck("a critical device's part that lost contact: its pill amber", r.status === "warn");
  ck("  ...its history band's lost stretch amber too", r.stateColor("unavailable") === STATUS_COLOR.warn);
  ck("  ...and a history bar without a class's colours", historyStateColor("camera.x", critical)("unavailable") === STATUS_COLOR.warn);
  ck("  ...a plain device's lost contact stays grey", historyStateColor("camera.x", PLAIN_STATUS)("unavailable") === STATUS_COLOR.unavailable);
}
done("✅ one colour per meaning, on every surface, for every device");
