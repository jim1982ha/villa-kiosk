// The control panels' per-device rules (src/utils/panelRules.ts, round 11,
// 2.496.165) — driven by value, and each panel pinned to them: a rule copied
// back into a .tsx would pass here and still be the one the screen runs.
import { readFileSync } from "node:fs";
import { ck, done } from "../consistency/check.mjs";
import * as JSX from "../consistency/jsx.mjs";
import ts from "typescript";
const R = await import("@/utils/panelRules");
const { setVillaTimeZone } = await import("@/utils/villaClock");
setVillaTimeZone("UTC");   // the moments a device writes below are in the villa's zone: one fixed here

const band = { min: 16, max: 30 };

// Thermostat
ck("a 0.1 step from 22.8 is 22.9 — not 22.900000000000002", R.climateStep(22.8, 1, 0.1, band) === 22.9, R.climateStep(22.8, 1, 0.1, band));
ck("a 0.5 step: 21.5 → 21", R.climateStep(21.5, -1, 0.5, band) === 21, R.climateStep(21.5, -1, 0.5, band));
ck("a step is clamped to the range", R.climateStep(30, 1, 1, band) === 30 && R.climateStep(16, -1, 1, band) === 16);
const r = R.climateRange({ min_temp: 7, max_temp: 35 });
ck("the range is the device's own", r.min === 7 && r.max === 35, r);
const d = R.climateRange(undefined);
ck("  ...HA's 16–30 when the device reports none", d.min === 16 && d.max === 30, d);
ck("a temperature in HA's unit — °F stays °F", R.fmtTemp(72, "°F") === "72°F" && R.fmtTemp(null, "°C") === "--°C", R.fmtTemp(72, "°F"));

// Fan
const five = R.fanLevels(20);
ck("a 20% step is five speeds, Low…High", five.length === 5 && five[0].label === "Low" && five[4].label === "High" && five[4].value === 100, five);
ck("  ...a STRINGIFIED step counts the same (Tuya/template fans)", R.fanLevels("20").length === 5);
ck("  ...no step, no levels", R.fanLevels(undefined).length === 0 && R.fanLevels(0).length === 0);
ck("  ...seven speeds fall back to percentages", R.fanLevels(100 / 7)[0].label === "14%", R.fanLevels(100 / 7)[0]);
ck("the nearest level to 55% of three is Medium (67 is nearer than 33)", R.nearestLevel(R.fanLevels(100 / 3), 55)?.label === "Medium");
ck("  ...none reported, none chosen", R.nearestLevel(five, undefined) === undefined);

// Cover
ck("a cover at 40% reads Partially open (40%)", R.coverStateLabel("open", 40) === "Partially open (40%)");
ck("  ...at 100% Open, without a position Open, closed Closed, moving is HA's word",
   R.coverStateLabel("open", 100) === "Open" && R.coverStateLabel("open", undefined) === "Open" && R.coverStateLabel("closed", 0) === "Closed" && R.coverStateLabel("opening", 20) === "opening");

// Light
ck("an rgb light takes brightness, not a colour temperature", JSON.stringify(R.lightSupport(["rgb"])) === '{"brightness":true,"temperature":false}');
ck("  ...onoff takes neither; color_temp both", !R.lightSupport(["onoff"]).brightness && R.lightSupport(["color_temp"]).temperature);

// The callers — each panel runs the shared rule, not its own copy.
const src = (f) => readFileSync(new URL(`../../src/components/panels/${f}`, import.meta.url), "utf8");
const ac = src("ACPanel.tsx"), fan = src("FanPanel.tsx"), light = src("LightPanel.tsx"), cover = src("CoverPanel.tsx");
ck("ACPanel steps through climateStep, reads HA's unit, writes no °C literal",
   /climateStep\(/.test(ac) && /unit_system\?\.temperature/.test(ac) && !/°C/.test(ac.replace(/\/\/.*$/gm, "")));
ck("FanPanel's levels come from fanLevels (no SPEED_LABELS of its own)", /fanLevels\(/.test(fan) && !/SPEED_LABELS/.test(fan));
// The draft's rules (hold, send on any release, back on a refusal) are
// utils/liveDraft.draftStep (2.496.231).
// owner, 2026-12-06: three quick taps on the thermostat's + are three steps, sent once when the taps stop
{
  const { draftStep } = await import("@/utils/liveDraft");
  let s = { value: 21, live: 21, held: false, waiting: false };
  const effects = [];
  const run = (e) => { const r = draftStep(s, e); s = r.state; effects.push(r.effect); };
  for (let i = 0; i < 3; i++) run({ type: "move", value: R.climateStep(s.value, 1, 0.5, band) });
  // the hook restarts one timer on each "send-soon": a burst sends once, after the last tap
  ck("three quick taps on + end three steps up, sent once when they stop",
     s.value === 22.5 && effects.every((e) => e === "send-soon"), { s, effects });
  run({ type: "live", value: 21.5 });
  ck("  ...the device's answer to an earlier tap does not put a waiting target back", s.value === 22.5 && s.live === 21.5, s);
  run({ type: "refused" });
  ck("  ...nor a refusal of an earlier value", s.value === 22.5, s);
  run({ type: "sent" }); run({ type: "live", value: 23 });
  ck("  ...once sent, it follows the device again", s.value === 23 && !s.waiting, s);
}
ck("the thermostat's + and − nudge the target (a burst is one command), each off at the end of the range",
   /target\.nudge\(/.test(ac) && !/target\.commit\(/.test(ac) && (ac.match(/disabled=\{next\(-?1\) === target\.value\}/g) ?? []).length === 2);
ck("the light's sliders and the cover's follow the device (useLiveDraft, one set of range handlers)",
   (light.match(/useLiveDraft</g) ?? []).length === 2 && (light.match(/\.rangeProps\}/g) ?? []).length === 2
   && /useLiveDraft</.test(cover) && /position\.rangeProps\}/.test(cover) && !/useState/.test(light));
// The notice is the device window's frame's (BasePanel), drawn for every window PanelRouter opens:
// tests/oracles/glb_ground_truth.mjs reads that from the compiler's tree.

// owner, 2026-10-21: a camera that turns and has a siren shows them on its video — found on the camera's DEVICE
{
  const reg = {
    "camera.cam_hd": "d1", "camera.cam_direct": "d1", "button.cam_move_up": "d1", "button.cam_move_down": "d1",
    "button.cam_move_left": "d1", "button.cam_move_right": "d1", "button.cam_reboot": "d1", "button.cam_format_sd_card": "d1",
    "siren.cam_siren": "d1", "button.cam_backup": "d1", "button.other_move_up": "d2", "siren.other_siren": "d2", "camera.plain": "d3",
    "camera.ptz2": "d4", "button.ptz2_pan_left": "d4", "button.ptz2_tilt_up": "d4",
  };
  const c = R.cameraControlsOf("camera.cam_hd", reg);
  ck("a camera's moves and siren are its own device's: the four moves, the siren — never reboot nor format",
     JSON.stringify(c) === JSON.stringify({ moves: { down: "button.cam_move_down", left: "button.cam_move_left",
       right: "button.cam_move_right", up: "button.cam_move_up" }, siren: "siren.cam_siren" }), c);
  ck("  ...another device's are never its own; a camera with neither has none; pan/tilt names count too",
     R.cameraControlsOf("camera.plain", reg) === null && R.cameraControlsOf("camera.unknown", reg) === null
     && JSON.stringify(R.cameraControlsOf("camera.ptz2", reg)) === JSON.stringify({ moves: { left: "button.ptz2_pan_left", up: "button.ptz2_tilt_up" }, siren: null }));
}

// THE SIREN NEEDS A PERSON (CLAUDE.md, owner 2026-10-25: sounding it asks first, stopping never does): the camera's
// siren button's press, pressed here (CameraDeviceButtons pressSiren)
{
  const { pressSiren } = await import("@/components/panels/CameraDeviceButtons");
  const press = (sounding) => {
    const calls = [], asked = [];
    pressSiren({ sounding, siren: "siren.cam_siren", name: "Example Gate Camera", ask: (q) => asked.push(q),
      callService: (domain, service, _data, target) => calls.push(`${domain}.${service} ${target.entity_id}`), sent: () => {} });
    return { calls, asked };
  };
  const quiet = press(false);
  ck("a press on a quiet siren sounds nothing: it asks, naming the camera",
     quiet.calls.length === 0 && quiet.asked.length === 1 && quiet.asked[0].confirmLabel === "Activate Siren"
     && quiet.asked[0].message.includes("Example Gate Camera"), quiet);
  quiet.asked[0].run();
  ck("  ...and only the person's yes sounds it, once", JSON.stringify(quiet.calls) === JSON.stringify(["siren.turn_on siren.cam_siren"]), quiet.calls);
  const loud = press(true);
  ck("a press on a sounding siren stops it at once, asking nothing",
     JSON.stringify(loud.calls) === JSON.stringify(["siren.turn_off siren.cam_siren"]) && loud.asked.length === 0, loud);
}

// owner, 2026-12-06: "only the cameras defined in the GLB, or modified as per VESTA settings, need to be listed" (a
// Tapo camera's second stream nobody placed, a camera the villa's system has but nobody placed: never listed)
{
  const all = ["camera.tapo_hd", "camera.tapo_hd_direct", "button.tapo_move_up", "camera.hik", "camera.hidden_cam",
    "camera.solo_direct"];
  // what is placed on the map: the one answer (config/onTheMap); a stream the villa's system has and nobody placed is not
  const { onTheMap } = await import("@/config/onTheMap");
  const rows = Object.fromEntries(["camera.tapo_hd", "camera.hik", "camera.hidden_cam", "button.tapo_move_up"]
    .map((id) => [id, { entityId: id, type: id.startsWith("camera.") ? "camera" : "switch" }]));
  const placed = onTheMap({ sceneEntityIds: new Set(), entityMap: rows, inHa: (id) => all.includes(id), hidden: new Set(),
    dismissed: new Set() }).placed;
  const got = R.cameraChoices(placed);
  ck("the cameras placed in the villa, each as itself, and no other", got.join() === "camera.hidden_cam,camera.hik,camera.tapo_hd", got);
  // ⚠️ the rule, no exception (architecture review, 2026-12-07): the camera window open on a stream nobody placed does
  // not add it to the list
  const { readFileSync } = await import("node:fs");
  ck("  ...the open camera too: one nobody placed is in no list", !R.cameraChoices(placed).includes("camera.tapo_hd_direct"));
  ck("  ...and the camera window steps through and lists exactly that",
     /camerasToWatch\(accessFor\(role\)\.watches, placedIds, entityLabel\)/
       .test(readFileSync(new URL("../../src/components/panels/CameraPanel.tsx", import.meta.url), "utf8")));
  // owner, 2026-12-06: one order for the window's names and the bottom bar's Cameras tile — by the name a person reads
  const names = { "camera.hik": "Zeta gate", "camera.tapo_hd": "Alpha room", "camera.hidden_cam": "Mid hall" };
  const order = R.cameraOrder(placed, (id) => names[id] ?? id);
  ck("the cameras' order is by their names, never their ids", order.join() === "camera.tapo_hd,camera.hidden_cam,camera.hik", order);
  // architecture review, 2026-12-06: the tile asked the category alone (a guest's include access_control, where a
  // doorbell camera sits) and the camera window asked nothing; one list now, by the profile's rule for a device
  {
    const roles = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/roles.json", import.meta.url), "utf8")).profiles;
    const entities = Object.fromEntries(all.map((id) => [id, { entity_id: id, state: "idle", attributes: {} }]));
    const map = { "camera.tapo_hd": { entityId: "camera.tapo_hd", type: "camera", category: "access_control" },
      "camera.hik": { entityId: "camera.hik", type: "camera", category: "access_control" },
      "camera.hidden_cam": { entityId: "camera.hidden_cam", type: "camera", category: "access_control" } };
    const { deviceAccess } = await import("@/auth/deviceAccess");
    // each profile's one answer (auth/deviceAccess: watches), as the bar and the camera window ask it
    const at = onTheMap({ sceneEntityIds: new Set(), entityMap: map, inHa: (id) => id in entities, hidden: new Set(), dismissed: new Set() });
    const watch = (role) => R.camerasToWatch(deviceAccess({ role, entityMap: map, entities, map: at }).watches, at.placed,
      (id) => names[id] ?? id);
    const seenBy = Object.fromEntries(Object.keys(roles).map((r) => [r, watch(r).join()]));
    ck("a profile denied cameras watches none, even a doorbell camera in a category it may see; every other profile all, in order",
       roles.guest.allowedCategories.includes("access_control") && roles.guest.deniedTypes.includes("camera")
       && Object.entries(roles).every(([r, p]) => seenBy[r] === (p.deniedTypes.includes("camera") ? "" : order.join()))
       && seenBy.guest === "" && seenBy.owner === order.join() && seenBy.ops === order.join() && watch(null).length === 0, seenBy);
  }
  // owner, 2026-12-06: a tap on the bar's Cameras tile lists every camera to pick one, the one watched last marked
  const { h, draw, text } = await import("../consistency/screen.mjs");
  const { TileMenuList } = await import("@/components/hud/TileMenu");
  const { Video } = await import("lucide-react");
  const list = (last) => draw(h(TileMenuList, { label: "Cameras", onPick: () => {},
    items: R.cameraMenu(order, last, (id) => names[id] ?? id, (id) => id === "camera.hidden_cam").map((c) => ({
      id: c.id, name: c.name, icon: Video, current: c.last, attention: c.lost ? "Unavailable" : undefined })) }));
  const seen = list("camera.hik");
  ck("  ...and the bar's Cameras list names every camera in that order, the lost one marked Unavailable",
     text(seen) === "|[icon]|Alpha room|[icon]|Mid hall|Unavailable|[icon]|Zeta gate|", text(seen));
  ck("  ...the one watched last here marked in its place, no other",
     (seen.match(/aria-checked="true"/g) ?? []).length === 1 && /aria-checked="true"[^>]*active[^>]*>(?:(?!<\/button>).)*Zeta gate/.test(seen), seen);
  ck("  ...and none marked when the one watched last is no longer listed",
     !/aria-checked="true"/.test(list("camera.gone")));
  ck("  ...and the bar draws the tile for the same list",
     /camerasToWatch\(access\.watches, placedIds, entityLabel\)/
       .test(readFileSync(new URL("../../src/components/hud/SummaryBar.tsx", import.meta.url), "utf8")));
}

// owner, 2026-12-06: the gate's window lists who came in and how — each unlock with what the lock said with it,
// whatever the lock calls it (no names known here)
{
  const day = Date.parse("2026-12-06T00:00:00Z");
  const at = (h, m, s = 0) => new Date(day + ((h * 60 + m) * 60 + s) * 1000).toISOString();
  const row = (state, t, attributes = {}) => ({ state, last_changed: t, last_updated: t, attributes: { friendly_name: "Gate", ...attributes } });
  const rows = [
    row("locked", at(0, 0), { unlock_type: "app", number: 1 }),
    row("unlocked", at(8, 12), { unlock_type: "app", number: 1 }),
    row("unlocked", at(8, 12, 2), { unlock_type: "card", number: 2 }),   // its attributes just after
    row("locked", at(8, 13), { unlock_type: "card", number: 2 }),
    row("unlocked", at(9, 0), { unlock_type: "card", number: 2 }),       // the same card again: unchanged, still said
    row("locked", at(9, 1), { unlock_type: "card", number: 2 }),
    row("unavailable", at(10, 0)),
    row("unlocked", at(10, 5), { unlock_type: "card", number: 2 }),      // found again: no unlock
  ];
  const u = R.lockUnlocks(rows, day);
  const line = (x) => x.facts.map((f) => (f.words ? `${f.words}: ${f.value}` : f.value)).join(" · ");
  ck("a lock's unlocks today, each with what changed with it, as words", u.length === 2
     && line(u[0]) === "card · number: 2" && line(u[1]) === "card · number: 2", u);
  ck("  ...the state it was in at midnight and a lock found again are no unlocks", u[0].at === Date.parse(at(8, 12)) && u[1].at === Date.parse(at(9, 0)));
  const plain = R.lockUnlocks([row("locked", at(0, 0)), row("unlocked", at(7, 0)), row("locked", at(7, 1))], day);
  ck("  ...a lock that says nothing more: the time alone", plain.length === 1 && plain[0].facts.length === 0, plain);
  const nobody = R.lockUnlocks([row("locked", at(0, 0), { changed_by: "Alice" }), row("unlocked", at(8, 59), { changed_by: "Unspecified" }),
    row("locked", at(9, 0), { changed_by: "Unspecified" })], day);
  ck("  ...an unknown opener (\"Unspecified\") is not said: the time alone", nobody.length === 1 && nobody[0].facts.length === 0, nobody);
  // owner, 2026-12-27: a lock made from a relay says nothing; the relay, same device, says whose card and when
  {
    const swipe = (h, m, s, name, type = "CARD") => {
      const attrs = { unlock_type: type, card_user_id: 0, last_unlocked: at(h, m, s).slice(0, 19).replace("T", " "), ...(name ? { name } : {}) };
      return [row("off", at(h, m, s), attrs), row("on", at(h, m, s), attrs), row("off", at(h, m, s + 2), attrs)];
    };
    const bare = (h, m, s) => [row("unlocked", at(h, m, s)), row("locked", at(h, m, s + 2))];
    const stale = { unlock_type: "CARD", last_unlocked: "2026-12-06 11:00:00", name: "Alice" };
    const lock = [row("locked", at(0, 0)), ...bare(9, 0, 0), ...bare(10, 0, 0), ...bare(11, 0, 0), ...bare(11, 0, 4), ...bare(12, 0, 0), ...bare(13, 0, 0)];
    const relay = [row("off", at(0, 0), { unlock_type: "CARD", last_unlocked: "2026-12-05 15:00:00", name: "Alice" }),
      ...swipe(9, 0, 0, "Alice"), ...swipe(10, 0, 0, null, "HOUSEHOLDER"), ...swipe(11, 0, 0, "Alice"),
      row("on", at(11, 0, 4), stale), row("off", at(11, 0, 6), stale),      // seconds later, no card: its moment is taken
      row("on", at(12, 0, 0), stale), row("off", at(12, 0, 2), stale),      // an hour later, no card: the old name still there
      ...swipe(13, 0, 6, "Bob")];                                           // another opening than the lock's
    const got = R.lockUnlocks(lock, day, [relay]).map(line);
    ck("a lock that says nothing takes who and how from its device's relay, at the same unlock only",
       JSON.stringify(got) === JSON.stringify(["Alice · card", "householder", "Alice · card", "", "", ""]), got);
    ck("  ...the same with no relay read: the times alone", R.lockUnlocks(lock, day).every((x) => x.facts.length === 0));
    // the device's clock against the villa's: just inside is the unlock's, just past is not
    const off = (s) => { const a = { last_unlocked: `2026-12-06 09:00:0${s}`, name: "Alice" };
      return line(R.lockUnlocks(lock.slice(0, 3), day, [[row("off", at(0, 0)), row("on", at(9, 0, 0), a)]])[0]); };
    ck("  ...its moment 5s away is that unlock's, 6s is not", off(5) === "Alice" && off(6) === "", [off(5), off(6)]);
    const turned = (s) => line(R.lockUnlocks(lock.slice(0, 3), day, [[row("off", at(0, 0)),
      row("on", at(9, 0, s), { last_unlocked: "2026-12-06 09:00:00", name: "Alice" })]])[0]);
    ck("  ...the relay turned on 2s away is that unlock, 3s is not", turned(2) === "Alice" && turned(3) === "", [turned(2), turned(3)]);
    const E = { "lock.gate": { state: "locked", attributes: {} }, "switch.relay": { state: "off", attributes: stale },
      "event.bell": { state: "2026-12-06T11:00:00.000+00:00", attributes: { original_time: "2026-12-06 11:00:00" } },
      "sensor.call": { state: "idle", attributes: {} }, "switch.other": { state: "off", attributes: stale } };
    const devs = { "lock.gate": "d", "switch.relay": "d", "event.bell": "d", "sensor.call": "d", "switch.other": "x" };
    ck("  ...asked of its own device's entities that write a moment, never an event or another device",
       R.lockTellers("lock.gate", E, devs).join() === "switch.relay", R.lockTellers("lock.gate", E, devs));
  }
  ck("an attribute's key as words, generically", R.attributeWords("card_user_id") === "card user id" && R.attributeWords("unlockType") === "unlock type");
}

// owner, 2026-11-26: a doorbell's latest snapshot (an image entity) opens in the camera window. Placed on the map, it
// is one of the pictures the window steps through; not placed, it is not (a camera device is listed by itself).
{
  const got = R.cameraChoices(new Set(["camera.gate", "image.bell_snapshot", "light.porch"])).sort().join();
  ck("a picture placed on the map is listed with the cameras; one not placed is not",
     got === "camera.gate,image.bell_snapshot", got);
  const { inferTypeFromEntityId } = await import("@/config/EntityMap");
  ck("  ...and a picture is a camera: its window is the camera's", inferTypeFromEntityId("image.bell_snapshot") === "camera");
  const { classifyDeviceActivity } = await import("@/utils/deviceActivity");
  const act = (state) => classifyDeviceActivity({ type: "camera", entity: { entity_id: "image.bell_snapshot", state, attributes: {} } });
  ck("  ...in use once it holds a picture (its state is when it was taken), resting before any",
     act("2026-11-24T19:09:55+00:00") === "on" && act("unknown") === "off", [act("2026-11-24T19:09:55+00:00"), act("unknown")]);
}

// A Missing device's advice (owner, 2026-10-25: "i don't have any devices named light.gym_light in the GLB file"): the 3D
// model is named only when it has the object; a deleted device opened from its Cockpit card says where it went.
// (owner, 2026-10-31: "the door lock entity should exist, no?"): a device the villa's system HAD, and dropped, is never
// blamed on the 3D model: the window says since when it is missing and to check it there. Driven from the history rows
// the villa's system keeps, through the history source, to the words.
{
  const { missingAdvice } = await import("@/utils/deviceHealth");
  const { loadOne } = await import("@/ha/historySource");
  const { momentText } = await import("@/utils/dateText");
  const t0 = 1_700_000_000_000, M = 60_000, iso = (t) => new Date(t).toISOString();
  // worked for weeks, then removed: the removal is one last row with no state
  const dropped = [{ state: "locked", last_changed: iso(t0) }, { state: "unlocked", last_changed: iso(t0 + 5 * M) },
    { state: "locked", last_changed: iso(t0 + 9 * M) }, { state: null, last_changed: iso(t0 + 10 * M) }];
  const port = (rows) => ({ stateRows: async () => rows, getStatisticsDuringPeriod: async () => ({}), keptFrom: async () => t0 - 60 * M });
  const seenOf = async (rows) => (await loadOne(port(rows), { kind: "lastSeen", ids: ["lock.x"] }, t0 + 600 * M))["lock.x"];
  const seen = await seenOf(dropped), never = await seenOf([]);
  ck("Missing, seen before: missing since its removal row, the moment VESTA names (architecture review 2026-10-31 #1)",
     seen === t0 + 10 * M && never === null, { seen, never });
  // ONE rule with VESTA: the agreement's cases (agent-contract.json leftAt), the Agent's left_at checked on the same
  const { lastRecorded } = await import("@/ha/historySource");
  const contract = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/agent-contract.json", import.meta.url), "utf8"));
  const cases = contract.leftAt?.cases ?? [];
  const wrong = cases.filter((c) => lastRecorded(c.rows, Date.parse(c.from)) !== (c.leftAt === null ? null : Date.parse(c.leftAt)));
  ck("  ...the agreement's cases, one rule with VESTA: the removal's moment, never the state carried over to the read's start",
     cases.length >= 5 && wrong.length === 0, wrong.map((c) => c._));
  // the shared fixture through the window's own read: quiet for days, removed; the read starts where the villa keeps
  const quiet = cases[0];
  const quietSeen = quiet && await loadOne({ stateRows: async () => quiet.rows, getStatisticsDuringPeriod: async () => ({}),
    keptFrom: async () => Date.parse(quiet.from) }, { kind: "lastSeen", ids: ["lock.x"] }, Date.parse(quiet.leftAt) + 600 * M);
  ck("  ...a device quiet for days, then removed: its window names the removal, never the start of what the villa keeps",
     !!quietSeen && quietSeen["lock.x"] === Date.parse(quiet.leftAt), quietSeen);
  const had = missingAdvice(true, seen);
  ck("  ...the window says when, to check the villa's system, and Edit if it comes back renamed; never the 3D model",
     had.includes(`missing since ${momentText(t0 + 10 * M)}`) && /check that it is still connected there/.test(had) && /another name.*Edit/.test(had)
     && !/3D model/.test(had), had);
  const hadGone = missingAdvice(false, seen);
  ck("  ...with no 3D object: when, and that it went in the villa's system; no Edit",
     hadGone.includes(`missing since ${momentText(t0 + 10 * M)}`) && /villa's system/.test(hadGone) && !/3D model|Edit/.test(hadGone), hadGone);
  ck("Missing, no record: a 3D object is renamed, removed or re-pointed; anything else went away in the villa's system",
     /3D model/.test(missingAdvice(true, null)) && !/3D model|Edit/.test(missingAdvice(false, null))
     && /villa's system/.test(missingAdvice(false, null)), [missingAdvice(true, null), missingAdvice(false, null)]);
  ck("Missing, history unread: both causes said, nothing guessed",
     /still connected/.test(missingAdvice(true, "unknown")) && /3D model/.test(missingAdvice(true, "unknown"))
     && !/3D model|Edit/.test(missingAdvice(false, "unknown")), [missingAdvice(true, "unknown"), missingAdvice(false, "unknown")]);
  const all = [seen, null, "unknown"].flatMap((s) => [missingAdvice(true, s), missingAdvice(false, s)]);
  ck("  ...words a person reads: no id, no \"entity\", no platform's name, no long dash",
     all.every((t) => !/lock\.|entity|Home Assistant|\bHA\b| — /.test(t)), all);
  const notice = readFileSync(new URL("../../src/components/panels/UnavailableNotice.tsx", import.meta.url), "utf8");
  // drawn: the paragraph the advice is written in, its words the model's objects and the history's answer, once read
  const tree = JSX.parseTsx("components/panels/UnavailableNotice.tsx");
  let advice = null, asked = null;
  const visit = (n) => {
    if (ts.isCallExpression(n) && n.expression.getText() === "missingAdvice") advice = n;
    if (ts.isVariableDeclaration(n) && n.name.getText() === "seen") asked = n.initializer.getText();
    ts.forEachChild(n, visit);
  };
  visit(tree);
  let para = advice?.parent;
  while (para && !JSX.tagOf(para)) para = para.parent;
  ck("  ...the window asks the model's own objects and the history (useLastSeen), never a fixed sentence",
     !!advice && advice.arguments.map((a) => a.getText()).join() === "mappedEntityIds.has(entityId!),seen"
     && ts.isJsxExpression(advice.parent) && JSX.tagOf(para) === "p" && JSX.guardsOf(para).join() === 'seen !== "loading"'
     && asked === "useLastSeen(missing ? entityId! : null)" && !/Rename or remove its object|No device has the id/.test(notice),
     [advice?.getText(), para && JSX.guardsOf(para), asked]);
}

done("✅ panel rules hold");

