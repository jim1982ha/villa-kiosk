// A device's power — which way its switch sits and the service that throws it
// (src/utils/devicePower.ts, round 11, 2.496.164). Eight sites decided it: a
// linked LOCK read "Off" when unlocked and was sent `homeassistant.toggle`
// (a lock has none); a paused TV's power button and its badge disagreed with
// nobody saying they answer different questions.
import { readFileSync } from "node:fs";
import { ck, done } from "../consistency/check.mjs";
const { devicePower, deviceSwitch, switchAsk, POWER_DOMAINS } = await import("@/utils/devicePower");

const e = (id, state) => ({ entity_id: id, state, attributes: {} });
const p = (id, state) => devicePower(e(id, state));
const flip = (x) => (x.flip ? `${x.flip.domain}.${x.flip.service}` : null);

ck("a light: on/off, its own toggle", p("light.a", "on").position === "on" && flip(p("light.a", "off")) === "light.toggle");
ck("a LOCK: unlocked is ON (the state acted on), flipped with lock/unlock — never homeassistant.toggle",
   p("lock.a", "unlocked").position === "on" && flip(p("lock.a", "unlocked")) === "lock.lock" && flip(p("lock.a", "locked")) === "lock.unlock");
ck("  ...a jammed lock is not secured (on → lock it); one in motion is unknown, no switch",
   flip(p("lock.a", "jammed")) === "lock.lock" && p("lock.a", "locking").position === "unknown" && p("lock.a", "locking").flip === null);
ck("a cover: open (or partly) is on, closed off, moving unknown; open/close_cover",
   flip(p("cover.a", "open")) === "cover.close_cover" && flip(p("cover.a", "closed")) === "cover.open_cover" && p("cover.a", "opening").position === "unknown");
ck("a TV's POWER: paused and idle are ON (its badge's activity is another question)",
   p("media_player.example_tv", "paused").position === "on" && p("media_player.example_tv", "idle").position === "on" && p("media_player.example_tv", "standby").position === "off"
   && flip(p("media_player.example_tv", "paused")) === "media_player.toggle");
ck("unavailable, or never reported: unknown, and nothing is sent", p("switch.a", "unavailable").flip === null && devicePower(undefined, "switch.a").position === "unknown");
ck("a domain with no toggle of its own: homeassistant.toggle", flip(p("climate.a", "heat")) === "homeassistant.toggle");
// A SIREN placed on the map (owner, 2026-12-04): on while it sounds, sounded and stopped by its own services;
// sounding it always asks, whatever the device's setting, and stopping it never does.
const siren = (state, policy) => deviceSwitch(e("siren.gate", state), undefined, { label: "Gate siren", ...policy });
ck("a siren: on while it sounds, sounded by siren.turn_on and stopped by siren.turn_off",
   p("siren.gate", "on").position === "on" && flip(p("siren.gate", "on")) === "siren.turn_off" && flip(p("siren.gate", "off")) === "siren.turn_on");
ck("sounding a siren always asks, with no setting and with the setting off; stopping it never asks, even with the setting on",
   siren("off").ask?.question === "Sound Gate siren?" && siren("off", { requireConfirm: false }).ask !== null
   && siren("on").ask === null && siren("on", { requireConfirm: true }).ask === null);
ck("a siren that has never reported (\"unknown\") can be sounded, asked first; one out of contact cannot",
   flip(p("siren.gate", "unknown")) === "siren.turn_on" && siren("unknown").ask !== null && p("siren.gate", "unavailable").flip === null);
const table = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/ha-commands.json", import.meta.url), "utf8"));
// a siren (cameraControls) and a device's automation (automations) are the owner's: sent by no other profile's page,
// refused to them by the add-on
const outside = POWER_DOMAINS.filter((d) => d === "homeassistant" ? !table.homeassistantServices.includes("toggle")
  : !(d in table.serviceDomains) && !table.cameraControls.domains.includes(d) && !table.automations.domains.includes(d));
ck("a device's automation: on while enabled, switched by automation.turn_off / turn_on",
   p("automation.example_schedule", "on").position === "on" && flip(p("automation.example_schedule", "on")) === "automation.turn_off"
   && flip(p("automation.example_schedule", "off")) === "automation.turn_on" && p("automation.example_schedule", "unavailable").flip === null);
ck("every domain a flip can reach is in the one table of what the kiosk may send", outside.length === 0, outside);
// ...and, for a profile that is not the owner's, the very SERVICE each switch sends (a tap, a row's switch, Turn all
// on / off, a lock's two buttons): the add-on refuses a service the table does not name under its domain
const { flipService, hasRowSwitch } = await import("@/utils/domainRules");
const controlled = Object.keys(table.serviceDomains);
const flips = controlled.flatMap((d) => [true, false].flatMap((on) => [
  flipService(`${d}.a`, on),                                        // a tap, a window's switch
  ...(hasRowSwitch(`${d}.a`) ? [flipService(`${d}.a`, on, true)] : []),   // a row's switch, Turn all on / off, a lock's buttons
]));
const unlisted = [...new Set(flips.filter((f) => f.domain === "homeassistant" ? !table.homeassistantServices.includes(f.service)
  : !table.serviceDomains[f.domain]?.includes(f.service)).map((f) => `${f.domain}.${f.service}`))];
ck("every service a switch sends for a guest or the facility manager is in the table, under its domain",
   flips.length > controlled.length * 2 && unlisted.length === 0, unlisted);

const src = (f) => readFileSync(new URL(`../../src/${f}`, import.meta.url), "utf8");
{
  // the power windows (light, fan, switch, TV) read their switch from the window's one reading (windowState), which is
  // devicePower's: a paused TV on, one in standby off, a lost one with no switch
  const { deviceWindowState } = await import("@/config/windowState");
  const { PLAIN_STATUS } = await import("@/utils/stateColors");
  const cases = [["light.a", "on"], ["fan.a", "off"], ["switch.a", "on"], ["media_player.example_tv", "paused"], ["media_player.example_tv", "standby"], ["switch.a", "unavailable"]];
  const odd = cases.filter(([id, state]) => {
    const w = deviceWindowState("power", e(id, state), { entityId: id }, PLAIN_STATUS).power, d = p(id, state);
    return w.position !== d.position || flip(w) !== flip(d) || w.on !== (d.position === "on");
  });
  ck("the power windows read and throw through devicePower: a paused TV on, standby off, a lost switch unthrowable", odd.length === 0, odd);
}
const d = src("pages/Dashboard.tsx");
// The linked switch moved with the open panel's actions to components/panels/useOpenPanelActions (review 11).
const op = src("components/panels/useOpenPanelActions.ts");
ck("the quick tap and the linked switch throw through it; the linked switch knows 'unknown'",
   /HAServices\.power\(ws, entity, entityId\)/.test(d) && /HAServices\.power\(ws, entities\[entityId\], entityId\)/.test(op) && /useSwitchRow\(linkedEntityId,/.test(op) && /known: linkedPower\.position !== "unknown"/.test(op));
// The linked dot is deviceActivity.deviceLook's, which asks the one "on now" (isOnNow, as Only on) — driven by value: a
// device LINKED to an unlocked lock / a cover left part-way fills it, linked to a locked one / a closed one does not (a
// raw `state === "on"` said neither). A fully open cover rests (owner, 2026-12-06): only_on.mjs.
{
  const { deviceLook, storeLookSource } = await import("@/utils/deviceActivity");
  const cfg = { entityMap: { "sensor.p": { entityId: "sensor.p", type: "sensor", linkedEntityId: "lock.l" },
                             "sensor.q": { entityId: "sensor.q", type: "sensor", linkedEntityId: "cover.c" } }, isCritical: () => false, isHidden: () => false, hasFault: () => false, partsOf: () => [] };
  const linked = (lock, cover) => {
    const c = { ...e("cover.c", cover), attributes: { current_position: cover === "open" ? 50 : 0 } };
    const src = storeLookSource({ "sensor.p": e("sensor.p", "5"), "sensor.q": e("sensor.q", "5"), "lock.l": e("lock.l", lock), "cover.c": c }, cfg);
    return [deviceLook("sensor.p", src).linkedOn, deviceLook("sensor.q", src).linkedOn];
  };
  ck("the linked dot: an UNLOCKED lock and a cover left part-way fill it, locked / closed do not",
     linked("unlocked", "open").join() === "true,true" && linked("locked", "closed").join() === "false,false", [linked("unlocked", "open"), linked("locked", "closed")]);
}
ck("the device-list rows throw through it", /const sw = deviceSwitch\(e, id,/.test(src("components/panels/useDeviceRows.tsx")) && /const f = sw\.flip;/.test(src("components/panels/useDeviceRows.tsx")));

console.log("\n  asking first (2.496.259 — one tap in a room list unlocked a door):");
const sw = (id, state, policy) => deviceSwitch(e(id, state), id, policy);
ck("throwing a LOCKED lock is an unlock: it asks, by name, whoever owns the switch",
   sw("lock.f", "locked", { label: "Front door" }).ask?.question === "Unlock Front door?"
   && sw("lock.f", "locked", { label: "Front door" }).ask?.confirmLabel === "Confirm");
ck("  ...locking an unlocked one does not (securing a door is never the risk)",
   sw("lock.f", "unlocked", { label: "Front door" }).ask === null);
ck("  ...and a lock nobody can read offers nothing to ask about", sw("lock.f", "unavailable").ask === null);
ck("a plain light asks nothing; the owner's 'ask before switching' makes it ask, worded by where it goes",
   sw("light.a", "on").ask === null
   && sw("switch.gate", "off", { label: "Gate", requireConfirm: true }).ask?.question === "Turn on Gate?"
   && sw("switch.gate", "on", { label: "Gate", requireConfirm: true }).ask?.question === "Turn off Gate?"
   && sw("cover.g", "closed", { label: "Garage", requireConfirm: true }).ask?.question === "Open Garage?");
ck("an unnamed device is still asked about", switchAsk({ domain: "lock", service: "unlock" }).question === "Unlock this device?");
const { isQuickToggle } = await import("@/utils/quickAction");
ck("the map's quick tap reads the SAME answer: a flagged switch opens its panel, an unflagged one toggles",
   isQuickToggle({ entityId: "switch.gate", type: "switch", requireConfirm: true }, e("switch.gate", "off")) === false
   && isQuickToggle({ entityId: "switch.lamp", type: "switch" }, e("switch.lamp", "off")) === true);
// Every place that throws a switch renders that answer through the one hook.
const row = src("components/panels/EntityRowToggle.tsx"), pt = src("components/panels/PowerToggle.tsx"),
      lp = src("components/panels/LockPanel.tsx"), cf = src("components/panels/ControlFrame.tsx"), sg = src("components/panels/useDeviceRows.tsx");
ck("the list row passes deviceSwitch's ask, and its switch only requests (never toggles straight away)",
   /ask=\{sw\.ask\}/.test(sg) && /useDeviceCommand\(\{ ask,/.test(row) && /onClick=\{command\.request\}/.test(row) && !/onClick=\{\(\) => \{ tapFeedback\(\); toggle\(\); \}\}/.test(row));
{
  // the window's switch (windowState) asks what deviceSwitch asks, by the device's own name and flag
  const { deviceWindowState } = await import("@/config/windowState");
  const { PLAIN_STATUS } = await import("@/utils/stateColors");
  const winAsk = (id, state, policy) => deviceWindowState("power", e(id, state), { entityId: id, ...policy }, PLAIN_STATUS).power.ask;
  ck("the power window's switch asks as deviceSwitch: a flagged pump by name, an unflagged light not at all",
     winAsk("switch.pump", "on", { label: "Pump", requireConfirm: true })?.question === "Turn off Pump?"
     && winAsk("light.a", "off", { label: "Lamp" }) === null
     && JSON.stringify(winAsk("switch.pump", "off", { label: "Pump", requireConfirm: true })) === JSON.stringify(sw("switch.pump", "off", { label: "Pump", requireConfirm: true }).ask));
}
ck("the power button: its ask comes from the window's switch, through the one hook",
   /ask=\{power\.ask\}/.test(cf) && /useDeviceCommand\(\{ ask,/.test(pt) && /useAskFirst\(ask,/.test(src("hooks/useDeviceCommand.tsx"))
   && /onClick=\{command\.request\}/.test(src("components/panels/DeviceAction.tsx")));
ck("the lock panel: lock and unlock both through switchAsk and the hook; nothing unlocks outside it",
   /useDeviceCommand\(\{ ask: switchAsk\(\{ domain: "lock", service: "unlock" \}, mapping\)/.test(lp)
   && (lp.match(/unlockDoor/g) ?? []).length === 1 && /command=\{b === "lock" \? lock : unlock\}/.test(lp)
   && !/onClick=/.test(lp));
// owner, 2026-10-21: one button, the action the bolt calls for; both only while the lock cannot say
{
  const { lockButtons } = await import("@/config/reading");
  ck("the lock window: locked → Unlock only, unlocked → Lock only; jammed, moving or unknown → both, Lock first",
     lockButtons("thrown").join() === "unlock" && lockButtons("open").join() === "lock"
     && ["jammed", "moving", "unknown"].every((b) => lockButtons(b).join() === "lock,unlock")
     && /const buttons = lockButtons\(bolt\);/.test(lp) && /\{buttons\.map\(\(b, n\) =>/.test(lp));
}
ck("the linked switch: deviceSwitch with the linked device's own flag, asked by a dialog the panels cannot skip",
   /deviceSwitch\(entities\[entityId\], entityId, \{ label, requireConfirm \}\)/.test(op)
   && /useSwitchRow\(linkedEntityId, linkedEntityId \? config\.entityMap\[linkedEntityId\]\?\.requireConfirm/.test(op)
   && /useDeviceCommand\(\{ ask: power\?\.ask \?\? null,[^}]*send: toggle\.toggle, where: "dialog" \}\)/.test(op)
   && /toggle: linkedAsk\.request,/.test(op));
ck("no switch site reads requireConfirm for itself any more",
   [row, pt, lp, cf, sg].every((t) => !/requireConfirm \?/.test(t)) && !/mapping\.requireConfirm\) return false/.test(src("utils/quickAction.ts")));
ck("HAServices keeps no per-domain toggle of its own", !/toggle(Light|Fan|Switch|Entity|Media)\b/.test(src("ha/HAServiceCalls.ts")));

done("✅ a device's power, decided once");
