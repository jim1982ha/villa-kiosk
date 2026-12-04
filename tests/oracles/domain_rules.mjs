// What a domain is (src/utils/domainRules.ts, architecture review 2026-12-04): fourteen small lists answered it and
// disagreed. A siren passed the tap list by its drawn type, missed the row list by its domain, and its card offered
// "Confirm before toggling", which it ignores. Each case here is what a person sees, per domain, through one table.
import { ck, done } from "../consistency/check.mjs";
const R = await import("@/utils/domainRules");
const { bulkSwitchPlan } = await import("@/config/activeDevices");
const { deviceSwitch } = await import("@/utils/devicePower");
const { isQuickToggle } = await import("@/utils/quickAction");
const { hasOnOff } = await import("@/utils/deviceActivity");

const e = (id, state) => ({ entity_id: id, state, attributes: {} });

// per domain: [tap acts at once, row switch, counted in "N on", "Confirm before toggling" offered]
const expect = {
  "light.a": [true, true, true, true], "switch.a": [true, true, true, true], "fan.a": [true, true, true, true],
  "input_boolean.a": [true, true, true, true], "media_player.a": [false, false, true, true],
  "lock.a": [false, true, true, false], "cover.a": [false, false, true, false], "siren.a": [false, false, true, false],
  "climate.a": [false, false, true, false], "sensor.a": [false, false, false, false], "binary_sensor.a": [false, false, false, false],
};
const wrong = Object.entries(expect).filter(([id, want]) =>
  [R.tapsAtOnce(id), R.hasRowSwitch(id), hasOnOff(id), R.offersAskSetting(id)].some((v, i) => v !== want[i])).map(([id]) => id);
ck("each domain: tap, row switch, counted in N on, ask setting, as a person sees them", wrong.length === 0, wrong);

ck("a siren's card offers no \"Confirm before toggling\", and a stored one never makes stopping it ask",
   !R.offersAskSetting("siren.gate") && deviceSwitch(e("siren.gate", "on"), undefined, { requireConfirm: true }).ask === null);
ck("a tap on a siren opens its window (it always asks), whatever type it is drawn as",
   isQuickToggle({ entityId: "siren.gate", type: "switch" }, e("siren.gate", "off")) === false);
ck("a switch flagged \"Confirm before toggling\" still asks",
   deviceSwitch(e("switch.relay", "off"), undefined, { label: "Gate", requireConfirm: true }).ask?.question === "Turn on Gate?");

const plan = (ids, on) => bulkSwitchPlan(ids, on).map((c) => `${c.domain}.${c.service}:${c.entityIds.length}`).sort().join(" ");
ck("\"Turn all on\" sends each its own service: lights on, locks unlocked; curtains, sirens and sensors left alone",
   plan(["light.a", "light.b", "lock.d", "cover.c", "siren.s", "sensor.t"], true) === "light.turn_on:2 lock.unlock:1",
   plan(["light.a", "light.b", "lock.d", "cover.c", "siren.s", "sensor.t"], true));
ck("\"Turn all off\" turns off and locks", plan(["fan.f", "lock.d"], false) === "fan.turn_off:1 lock.lock:1");

ck("a guarded domain names its capability: a siren is the owner's",
   R.capabilityNeeded("siren.gate") === "controlCameras" && R.capabilityNeeded("light.a") === null);

done("✅ each domain answers tap, row switch, count, asking and who may see it from one table");
