// tests/oracles/only_on.mjs
// ⚠️ ONLY ON (owner, 2026-12-06: "show an 'Only On' icon that will allow to only display entities on the MAP view that
// are ON. The objective is for the user to quickly see only the devices/entities that are currently ON at home"): what
// a person sees, over the pretend villa (tests/consistency/villa.mjs: five lights on, four off, the speaker playing,
// the gate and the front door locked, the blind open, a sensor not answering).
//
//   - every profile's top bar has "Only on" where the (?) was, a switch: not pressed, then pressed in the accent's
//     selected look once it is on (AppConfig.onlyOn, this device's);
//   - pressed, the map (3D or pictures: one answer, deviceAccess.onMap / mapShows) shows only the devices whose badge
//     is lit or whose linked dot is filled (what "N lights on" counts too), and those in trouble (owner, 2026-12-30 and
//     2026-12-31: an alarm, a critical device silent, an open fault's "!", lost contact's "?"; one answer, deviceActivity.onOrInTrouble): the lit
//     lights, not the dark ones, no sensor, no camera, no locked lock; a family hidden in the bar stays hidden (both
//     apply); a device's window is still the profile's (Search, a list);
//   - nothing on: the map shows nothing and says "Nothing is on right now"; not while the map is still loading;
//   - every reader agrees, device by device and state by state: the badge lit, its linked dot, Only on, the counts.
import { register } from "node:module";
import { ck, done, hasClass } from "../consistency/check.mjs";
// the 3D view's file never arrives here, as in app_opens.mjs: the same first frame on every machine
register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === "@/components/canvas/BabylonCanvas") {
      return { url: "data:text/javascript," + encodeURIComponent("const never = new Promise(() => {}); export default function BabylonCanvas() { throw never; }"), shortCircuit: true };
    }
    return next(specifier, context);
  }`));
import { pretendDevice, pretendVilla } from "../consistency/villa.mjs";
pretendDevice({ search: "?view=3d" });
const React = (await import("react")).default;
const { renderToString } = await import("react-dom/server");
const { default: App } = await import("@/App");
const { deviceAccess, nothingOnShown } = await import("@/auth/deviceAccess");
const { deviceLook, storeLookSource, lookMarks, NO_MARKS, hasOnOff, isUrgent } = await import("@/utils/deviceActivity");
const { picturedBadges } = await import("@/components/canvas/pictureLayout");
const { onTheMap } = await import("@/config/onTheMap");
/** The map with `ids` placed on it (each drawn by a 3D object): the one answer (config/onTheMap). */
const mapOf = (ids, entityMap) => onTheMap({ sceneEntityIds: new Set(ids), entityMap, inHa: () => true, hidden: new Set(), dismissed: new Set() });

/** Where the notice reads the villa, as the page hands it (pages/Dashboard). */
const from = (entities, entityMap, marks = NO_MARKS) => storeLookSource(entities, { entityMap, ...lookMarks(marks) });

/** The app opened as `role`, Only on pressed or not: its "Only on" button's tag. */
async function onlyOnButton(role, onlyOn) {
  const world = await pretendVilla({ role });
  world.config.config = { ...world.config.config, onlyOn };
  const err = console.error;
  console.error = () => {};
  try {
    const html = renderToString(React.createElement(App, { world }));
    return /<button[^>]*aria-label="Only on[^"]*"[^>]*>/.exec(html)?.[0] ?? "";
  } finally {
    console.error = err;
  }
}

console.log("\n  the button, every profile's:");
for (const role of ["guest", "owner", "ops"]) {
  const off = await onlyOnButton(role, false), on = await onlyOnButton(role, true);
  ck(`${role}: "Only on" in the top bar, not pressed; pressed once on, in the selected (accent) look`,
     /aria-pressed="false"/.test(off) && !hasClass(off, "active") && /aria-pressed="true"/.test(on) && hasClass(on, "active"),
     [off, on]);
}

console.log("\n  what the map shows while it is pressed:");
const world = await pretendVilla({ role: "owner" });
const { entities } = world.ha.state;
const { entityMap } = world.config.config;
const ids = Object.keys(entityMap);
const map = mapOf(ids, entityMap);
const mapped = map.placed;
const access = (role, more = {}) => deviceAccess({ role, entityMap, entities, map, marks: NO_MARKS, ...more });
const shown = (a) => ids.filter((id) => a.onMap(id)).sort();
// "on" is what the badge shows (owner, 2026-12-06: a TV at rest, a curtain fully open, are off): a device with an
// on/off whose badge face is lit, or whose linked dot is filled by a linked entity with an on/off
const source = storeLookSource(entities, { entityMap, ...lookMarks(NO_MARKS) });
const badgeShowsOn = (id, src) => {
  const look = deviceLook(id, src), link = src.config.entityMap[id]?.linkedEntityId;
  return (hasOnOff(id) && look.face === "active") || (!!link && hasOnOff(link) && look.linkPill === "on");
};
const switchedOn = ids.filter((id) => badgeShowsOn(id, source)).sort();
const onlyOn = shown(access("owner", { onlyOn: true }));
// the villa's one sensor not answering: its grey "?" keeps it (owner, 2026-12-31)
const silent = "sensor.example_study_temperature";
ck("the owner's map, Only on: exactly the devices whose badge shows them on, and the one out of contact",
   onlyOn.join() === [...switchedOn, silent].sort().join() && switchedOn.length > 0 && !switchedOn.includes(silent), { onlyOn, switchedOn });
ck("  ...the lit lights, never a dark one",
   ["light.example_living_ceiling", "light.example_kitchen_spot", "light.example_study_desk"].every((id) => onlyOn.includes(id))
   && !onlyOn.includes("light.example_kitchen_counter") && !onlyOn.includes("light.example_bath_mirror"), onlyOn);
ck("  ...no other sensor, no camera, no locked lock",
   !onlyOn.some((id) => id !== silent && /^(sensor|binary_sensor|camera)\./.test(id)) && !onlyOn.includes("lock.example_gate"), onlyOn);
ck("  ...not pressed, the dark lights and the sensors are on the map as before",
   shown(access("owner")).includes("light.example_kitchen_counter") && shown(access("owner")).includes("binary_sensor.example_bath_leak"));
const noLights = shown(access("owner", { onlyOn: true, filter: ["light"] }));
ck("  ...with Lights hidden in the bar too, both apply: no light, the rest of what is on",
   !noLights.some((id) => id.startsWith("light.")) && noLights.length > 0 && noLights.every((id) => onlyOn.includes(id)), noLights);
const guestOn = shown(access("guest", { onlyOn: true }));
ck("a guest's map, Only on: what is on among what a guest may see",
   guestOn.includes("light.example_living_lamp") && guestOn.every((id) => onlyOn.includes(id))
   && guestOn.every((id) => access("guest").onMap(id)), guestOn);
ck("  ...a device's window is still the profile's (Search, a list: only the map is filtered)",
   access("owner", { onlyOn: true }).panel("light.example_kitchen_counter", { control: false }) !== null);
const pictures = picturedBadges(ids.map((id) => ({ id })), access("owner", { onlyOn: true })).map((b) => b.id).sort();
ck("the villa pictures draw the same badges", pictures.join() === onlyOn.join(), pictures);

console.log("\n  nothing on:");
const dark = Object.fromEntries(Object.entries(entities).map(([id, e]) =>
  [id, ["light", "media_player", "cover", "climate", "switch", "fan"].includes(id.split(".")[0])
    ? { ...e, state: id.startsWith("cover.") ? "closed" : "off" } : id === silent ? { ...e, state: "21" } : e]));
const darkButSilent = { ...dark, [silent]: entities[silent] };
const darkAccess = deviceAccess({ role: "owner", entityMap, entities: dark, map, marks: NO_MARKS, onlyOn: true });
const lit = from(entities, entityMap), none = from(dark, entityMap);
ck("Only on with nothing on: no badge on the map, and the notice says so",
   shown(darkAccess).length === 0 && nothingOnShown(true, mapped, darkAccess, none));
ck("  ...not while a device is out of contact: its badge is there",
   !nothingOnShown(true, mapped, darkAccess, from(darkButSilent, entityMap)));
ck("  ...not while something is on, not when Only on is off, not while the map is still loading",
   !nothingOnShown(true, mapped, access("owner", { onlyOn: true }), lit) && !nothingOnShown(false, mapped, darkAccess, none)
   && !nothingOnShown(true, new Set(), darkAccess, none));
const everyFamilyHidden = access("owner", { onlyOn: true, filter: ["comfort", "light", "network", "energy", "access_control", "others"] });
ck("  ...nor when what is on is only hidden by the family buttons (it is not \"nothing is on\")",
   !nothingOnShown(true, mapped, everyFamilyHidden, lit));

console.log("\n  a curtain at rest is off, fully open or closed; one left part-way is on (owner, 2026-12-06)");
{
  const { classifyDeviceActivity } = await import("@/utils/deviceActivity");
  const at = (pos) => classifyDeviceActivity({ type: "cover", entity: { entity_id: "cover.c", state: pos > 0 ? "open" : "closed",
    attributes: { current_position: pos } }, condition: "ok" });
  ck("closed (0%): off", at(0) === "off");
  ck("fully open (100%): off", at(100) === "off");
  ck("part-way (81%): on", at(81) === "on");
}

console.log("\n  a device whose linked entity is on shows with Only on (owner, 2026-12-06: the jacuzzi pump's relay)");
{
  const e = (id, state) => ({ entity_id: id, state, attributes: {}, last_changed: "", last_updated: "" });
  const em = { "sensor.pump_power": { entityId: "sensor.pump_power", type: "sensor", linkedEntityId: "switch.pump_relay" } };
  const on = { "sensor.pump_power": e("sensor.pump_power", "0"), "switch.pump_relay": e("switch.pump_relay", "on") };
  const off = { ...on, "switch.pump_relay": e("switch.pump_relay", "off") };
  const a = (entities) => deviceAccess({ role: "owner", entityMap: em, entities, map: mapOf(["sensor.pump_power"], em), marks: NO_MARKS, onlyOn: true });
  ck("its relay on: the power sensor's badge stays on the map", a(on).onMap("sensor.pump_power"));
  ck("  ...its relay off: it goes", !a(off).onMap("sensor.pump_power"));
  ck("  ...and the map is not called empty while the relay is on",
    !nothingOnShown(true, new Set(["sensor.pump_power"]), a(on), from(on, em)));
}

console.log("\n  one answer: the badge, its linked dot, Only on and the counts agree, state by state (owner, 2026-12-06)");
{
  const { lightFacts, climateFacts, placedKinds } = await import("@/config/villaSummary");
  const e = (id, state, attributes = {}) => ({ entity_id: id, state, attributes, last_changed: "", last_updated: "" });
  const host = "sensor.example_host_power";
  // [name, entity, on as the owner reads it]
  const cases = [
    ["curtain closed (0%)", e("cover.example_curtain", "closed", { current_position: 0 }), false],
    ["curtain part-way (50%)", e("cover.example_curtain", "open", { current_position: 50 }), true],
    ["curtain fully open (100%)", e("cover.example_curtain", "open", { current_position: 100 }), false],
    ["TV on, idle", e("media_player.example_tv", "on"), false],
    ["TV idle", e("media_player.example_tv", "idle"), false],
    ["TV playing", e("media_player.example_tv", "playing"), true],
    ["TV paused", e("media_player.example_tv", "paused"), false],
    ["switch on", e("switch.example_relay", "on"), true],
    ["switch off", e("switch.example_relay", "off"), false],
    ["lock locked", e("lock.example_door", "locked"), false],
    ["lock unlocked", e("lock.example_door", "unlocked"), true],
    ["light on", e("light.example_lamp", "on"), true],
    ["light off", e("light.example_lamp", "off"), false],
    ["A/C cooling", e("climate.example_ac", "cool"), true],
    ["A/C off", e("climate.example_ac", "off"), false],
    ["sensor reading", e("sensor.example_temperature", "21"), false],
    ["motion detected", e("binary_sensor.example_pir", "on", { device_class: "motion" }), false],
  ];
  for (const [name, dev, want] of cases) {
    const id = dev.entity_id;
    // the device drawn as its domain is, and a power sensor whose linked entity it is
    const em = { [id]: { entityId: id }, [host]: { entityId: host, type: "sensor", linkedEntityId: id } };
    const ents = { [id]: dev, [host]: e(host, "12") };
    const src = storeLookSource(ents, { entityMap: em, ...lookMarks(NO_MARKS) });
    const a = deviceAccess({ role: "owner", entityMap: em, entities: ents, map: mapOf([id, host], em), marks: NO_MARKS, onlyOn: true });
    const lit = hasOnOff(id) && deviceLook(id, src).face === "active";
    const dot = deviceLook(host, src).linkPill;
    const placed = placedKinds(ents, em);
    const counted = (id.startsWith("light.") ? lightFacts(placed)?.on : id.startsWith("climate.") ? climateFacts(placed)?.active : null);
    const seen = {
      badge: lit, onlyOn: a.onMap(id), linkedOnlyOn: a.onMap(host), dot, counted,
      nothingOn: nothingOnShown(true, new Set([id, host]), a, src),
    };
    // a detection fills a linked dot as in use, a camera's pill (owner, 2026-10-22), yet is never "on"
    const dotSays = id.startsWith("binary_sensor.") ? true : dot === (want ? "on" : "off");
    ck(`${name}: ${want ? "on" : "off"} for the badge, its linked dot, Only on${counted ? ", the count" : ""} and the notice`,
       (hasOnOff(id) ? lit === want : !seen.onlyOn) && seen.onlyOn === want && seen.linkedOnlyOn === want && dotSays
       && (counted ? counted.includes(id) === want : true) && seen.nothingOn === !want, seen);
  }
}

console.log("\n  a badge in trouble stays, on or not (owner, 2026-12-30 and 2026-12-31: \"include all the items badges where a current fault is on\")");
{
  const e = (id, state, attributes = {}) => ({ entity_id: id, state, attributes, last_changed: "", last_updated: "" });
  const leak = "binary_sensor.example_leak", lock = "lock.example_door", cam = "camera.example_gate", host = "sensor.example_host_power";
  const marks = (more) => ({ ...NO_MARKS, ...more });
  const critical = (id) => marks({ critical: new Set([id]) });
  const { UnavailableByDesign } = await import("@/ha/unavailableByDesign");
  const asleep = (dev) => { const lens = new UnavailableByDesign(); lens.setIds(new Set([dev.entity_id]), {}); return lens.see(dev); };
  // [name, entity, marks, shown with Only on, blinks (else as shown)]
  const cases = [
    ["a leak", e(leak, "on", { device_class: "moisture" }), NO_MARKS, true],
    ["  ...dry again", e(leak, "off", { device_class: "moisture" }), NO_MARKS, false],
    ["a jammed lock", e(lock, "jammed"), NO_MARKS, true],
    ["a critical camera offline", e(cam, "unavailable"), critical(cam), true],
    ["  ...another camera offline (a still grey \"?\"; owner, 2026-12-31)", e(cam, "unavailable"), NO_MARKS, true, false],
    ["a critical sensor offline", e(leak, "unavailable", { device_class: "moisture" }), critical(leak), true],
    ["an open fault or a ticket (a still \"!\"; owner, 2026-12-31)", e(cam, "idle"), marks({ faults: new Set([cam]) }), true, false],
    ["  ...on a device out of contact", e(cam, "unavailable"), marks({ faults: new Set([cam]) }), true, false],
    ["  ...one hidden in the villa's system", e(cam, "idle"), marks({ faults: new Set([cam]), isHidden: (id) => id === cam }), false],
    ["a camera asleep by design (the \"z\")", asleep(e(cam, "unavailable")), NO_MARKS, false],
    ["a leak hidden in the villa's system", e(leak, "on", { device_class: "moisture" }), marks({ isHidden: (id) => id === leak }), false],
  ];
  for (const [name, dev, m, want, blinks = want] of cases) {
    const id = dev.entity_id;
    const em = { [id]: { entityId: id }, [host]: { entityId: host, type: "sensor", linkedEntityId: id } };
    const ents = { [id]: dev, [host]: e(host, "12") };
    const at = mapOf([id, host], em), src = from(ents, em, m);
    const a = (more = {}) => deviceAccess({ role: "owner", entityMap: em, entities: ents, map: at, marks: m, onlyOn: true, ...more });
    const seen = { blinks: isUrgent(deviceLook(id, src)), shown: a().onMap(id), linkBlinks: isUrgent(deviceLook(host, src)),
      linkShown: a().onMap(host), nothingOn: nothingOnShown(true, new Set([id, host]), a(), src),
      familyHidden: a({ filter: [a().category(id)] }).onMap(id) };
    ck(`${name}: ${want ? `stays on the map${blinks ? ", blinking" : ""}` : "goes"}, as does a badge linked to it; the notice agrees`,
       seen.blinks === blinks && seen.shown === want && seen.linkBlinks === blinks && seen.linkShown === want
       && seen.nothingOn === !(seen.shown || seen.linkShown) && !seen.familyHidden, seen);
  }
}

done("✅ Only on: every profile's switch, the map shows what is on or in trouble by the one reading, and says when nothing is");
