// ONE WAY A DIALOG'S CONTROL CHANGES A SETTING (architecture review, owner approved 2026-12-05, Settings item 1):
// Settings and Advanced Settings wrote a setting in six ways, each picked by the control, so WHEN a change reached the
// villa depended on the call: Maintenance mode went to every tablet and the VESTA Agent 0.9 s after the tap, before
// Save, and a Cancel still left them seeing it for a moment. Now each setting is a row of one table
// (config/dialogSettings), its kind deciding the rest, and nothing a dialog changes reaches other tablets, the villa's
// stored settings or the Agent before Save (config/pendingEdits withUnsavedPutBack, what config/DeviceConfigSync sends).
//
// Driven by value, no rendering: for EVERY row of the table, the real dialog store (config/pendingEdits) and the
// config's own write rule (configSlice applyConfigChange), on a device whose shared store is sent what
// withUnsavedPutBack gives, as DeviceConfigSync sends it:
//   1. a Cancel within the pause leaves the shared store untouched, and nothing is written after it;
//   2. before Save nothing reaches the shared store, even once a typed value is written here; Save sends each change once;
//   3. Back from Advanced Settings over Settings keeps every change, for Settings' Save.
import { readFileSync } from "node:fs";
import { ck, done } from "../consistency/check.mjs";
const { DIALOG_SETTINGS, TYPED_DELAY_MS, reachOf, dialogSetting, kindOfKey } = await import("@/config/dialogSettings");
const { PendingEdits, withUnsavedPutBack } = await import("@/config/pendingEdits");
const { SETTINGS_KEYS, ADVANCED_SETTINGS_KEYS, applyConfigChange } = await import("@/config/configSlice");
const { DEFAULT_CONFIG, normaliseConfig } = await import("@/config/AppConfig");
const { pickSharedConfig, SHARED_CONFIG_KEYS } = await import("@/config/deviceConfig");
const E = await import("@/config/mappingEdits");
const { groupEdit } = await import("@/config/deviceGroups");
const { secondsWrite } = await import("@/components/settings/MessagesSettings");
const J = JSON.stringify;
const PAUSE = 40;                                       // the one pause of a typed value, short for the test
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const HALL = "light.example_hall";
const opened = normaliseConfig({
  ...DEFAULT_CONFIG,
  entityMap: { [HALL]: { entityId: HALL, type: "light", label: "Hall" } },
  meshBindings: { hall_mesh: HALL },
  fullScreen: [{ title: "Example visitor", seconds: 60 }],
});

/** One change per row, as its control makes it: [what the field shows, the write] (held: the list; afterSave: the view). */
const SAMPLES = {
  badgeStyle: { badgeStyle: "classic" }, textSize: { textSize: "large" }, glassBars: { glassBars: false }, highlightInteractive: { highlightInteractive: true },
  naturalScrolling: { naturalScrolling: false }, showSummaryBar: { showSummaryBar: false },
  ringsFullScreen: { ringsFullScreen: false }, tabletLanguage: { tabletLanguage: "de" },
  siteTitle: { siteTitle: "Example House" }, render: { render: { ...opened.render, exposure: 1.4 } },
  eyeHeight: { eyeHeight: 1.9 }, walkSpeed: { walkSpeed: 2.2 },
  roomGlowAndCones: { roomGlowAndCones: !opened.roomGlowAndCones },
  fullScreen: { fullScreen: [...opened.fullScreen, { title: "Example overload", seconds: 60 }] },
  fullScreenSeconds: secondsWrite("Example visitor", "15"),
  chatLanguages: { chatLanguages: { "notify.example_chat": "fr" } },
  maintenanceMode: { maintenanceMode: true }, latitude: { latitude: -8.5 }, longitude: { longitude: 115.2 },
  northOffsetDeg: { northOffsetDeg: 117 }, presenceSensor: { presenceSensor: "binary_sensor.example_empty" },
  entityMap: E.addMapping("sensor.example_new"), meshBindings: { meshBindings: { ...opened.meshBindings, pump_mesh: HALL } },
  dismissedEntityIds: { dismissedEntityIds: ["sensor.example_gone"] },
  deviceFields: E.patchMapping(HALL, { type: "switch" }), deviceLabel: E.patchMapping(HALL, { label: "Hall lamp" }),
  deviceIntensity: E.patchMapping(HALL, { lightIntensityRatio: 0.5 }),
  deviceGroups: (c) => groupEdit(c, { kind: "create", primaryEntityId: HALL, id: "g1" }),
  unavailableByDesign: { unavailableByDesign: ["binary_sensor.example_door"] },
  recordsKeptDays: { recordsKeptDays: 90 },
};

/** A device: its config, its open dialogs (ConfigContext editByDialog: each records the dialog's write as it lands),
 *  and what its shared store would be sent (DeviceConfigSync: the shared slice of withUnsavedPutBack). */
function device() {
  let config = opened;
  const dialogs = [];
  const editByDialog = (w) => {
    const next = applyConfigChange(config, w);
    if (!next) return;
    for (const d of dialogs) d.record(config, next);
    config = next;
  };
  const dev = {
    get config() { return config; },
    update: (w) => { config = applyConfigChange(config, w) ?? config; },
    sent: () => J(pickSharedConfig(withUnsavedPutBack(config))),
    open: (keys) => { const s = new PendingEdits(editByDialog, keys, PAUSE); s.open(); dialogs.push(s); return s; },
    /** Back, or the dialog going away (useDraftedSlice's unmount). */
    close: (s) => { s.close(); s.closed(); dialogs.splice(dialogs.indexOf(s), 1); },
  };
  return dev;
}

/** Make row `key`'s change in `store`, as its control does; returns what it counts (held sends, applied choices). */
function change(store, key) {
  const counted = { sent: 0, applied: 0 };
  const s = dialogSetting(store, key, key === "recipients" ? "owner" : undefined);
  switch (DIALOG_SETTINGS[key].kind) {
    case "now": s.set(SAMPLES[key]); break;
    case "typed": s.set("typed", SAMPLES[key]); break;
    case "held": s.set(["+notify.example_chat"], async () => { counted.sent++; return null; }); break;
    case "afterSave": s.set(true, () => { counted.applied++; }); break;
  }
  return counted;
}
/** What the row's change does to the config, or to nothing in it (held, afterSave). */
const changed = (key, config) => DIALOG_SETTINGS[key].writes.some((k) => J(config[k]) !== J(opened[k]));

const KEYS = Object.keys(DIALOG_SETTINGS);
const before = J(pickSharedConfig(opened));

console.log("  the table:");
ck("every key the dialogs write has its own row (its kind is what Settings' slice writes it by)",
   SETTINGS_KEYS.every((k) => k in DIALOG_SETTINGS), SETTINGS_KEYS.filter((k) => !(k in DIALOG_SETTINGS)));
ck("every row writes only the dialogs' keys (Cancel can put each back)",
   KEYS.every((k) => DIALOG_SETTINGS[k].writes.every((w) => SETTINGS_KEYS.includes(w))));
ck("four kinds, and a sample change for every row", KEYS.every((k) => ["now", "typed", "held", "afterSave"].includes(DIALOG_SETTINGS[k].kind))
   && KEYS.every((k) => k in SAMPLES || ["held", "afterSave"].includes(DIALOG_SETTINGS[k].kind)), KEYS.filter((k) => !(k in SAMPLES)));
ck("where a change goes once saved is read from the keys it writes: the villa's for a shared key, this device's otherwise",
   reachOf("maintenanceMode") === "villa" && reachOf("badgeStyle") === "device" && reachOf("deviceLabel") === "villa"
   && reachOf("recipients") === "villa" && reachOf("deviceView") === "device"
   && KEYS.every((k) => DIALOG_SETTINGS[k].kind === "held" || (reachOf(k) === "villa") === DIALOG_SETTINGS[k].writes.some((w) => SHARED_CONFIG_KEYS.includes(w))));
ck("one pause for every typed value", new PendingEdits(() => {}).typedDelayMs === TYPED_DELAY_MS && kindOfKey("latitude") === "typed"
   && kindOfKey("maintenanceMode") === "now");

console.log("\n  every row: a Cancel within the pause leaves the shared store untouched:");
for (const key of KEYS) {
  const dev = device();
  const store = dev.open(SETTINGS_KEYS);
  const counted = change(store, key);
  const dirty = store.dirtyOn(dev.config);
  const sentBefore = dev.sent();
  store.cancel(dev.update);
  await wait(PAUSE * 2);
  ck(`${key} (${DIALOG_SETTINGS[key].kind}): Save lit, nothing sent before or after Cancel, this device put back`,
     dirty && sentBefore === before && dev.sent() === before && !changed(key, dev.config) && !store.dirtyOn(dev.config)
     && counted.sent === 0 && counted.applied === 0, { dirty, sentBefore: sentBefore === before, sent: dev.sent() === before, counted });
  dev.close(store);
}

console.log("\n  every row: nothing reaches the shared store before Save; Save sends it once:");
for (const key of KEYS) {
  const dev = device();
  const store = dev.open(SETTINGS_KEYS);
  const counted = change(store, key);
  await wait(PAUSE * 2);                              // a typed value is written on this device by now
  const shown = DIALOG_SETTINGS[key].kind === "now" || DIALOG_SETTINGS[key].kind === "typed" ? changed(key, dev.config) : true;
  const sentBefore = dev.sent();
  const r = store.save(dev.update);
  const ok = typeof r === "boolean" ? r : (await r).kept;
  const sentAfter = dev.sent();
  const villa = reachOf(key) === "villa" && DIALOG_SETTINGS[key].kind !== "held";
  const sentOnce = DIALOG_SETTINGS[key].kind === "held" ? counted.sent === 1 : DIALOG_SETTINGS[key].kind === "afterSave" ? counted.applied === 1 : true;
  store.flushAll();
  await wait(PAUSE * 2);
  ck(`${key} (${reachOf(key)}): shown here, not sent before Save; Save ${villa ? "sends it" : "keeps it"}, once`,
     ok && shown && sentBefore === before && (villa ? sentAfter !== before : sentAfter === before)
     && (DIALOG_SETTINGS[key].writes.length === 0 || changed(key, dev.config)) && sentOnce && dev.sent() === sentAfter
     && counted.sent <= 1 && counted.applied <= 1 && !store.dirtyOn(dev.config),
     { ok, shown, sentBefore: sentBefore === before, sentAfter: sentAfter !== before, counted });
  dev.close(store);
}

console.log("\n  every row: Back from Advanced Settings over Settings keeps the change, for Settings' Save:");
for (const key of KEYS) {
  const dev = device();
  const settings = dev.open(SETTINGS_KEYS);
  const advanced = dev.open(ADVANCED_SETTINGS_KEYS);
  const counted = change(advanced, key);
  dev.close(advanced);                                // Back, within the pause
  const kept = DIALOG_SETTINGS[key].writes.length === 0 ? settings.size === 1 : changed(key, dev.config);
  const lit = settings.dirtyOn(dev.config), sentBefore = dev.sent();
  await wait(PAUSE * 2);
  const r = settings.save(dev.update);
  if (typeof r !== "boolean") await r;
  const villa = reachOf(key) === "villa" && DIALOG_SETTINGS[key].kind !== "held";
  ck(`${key}: kept and Settings' Save lit, nothing sent at Back; Settings' Save ${villa ? "sends it" : "keeps it"}`,
     kept && lit && sentBefore === before && counted.sent + counted.applied === (DIALOG_SETTINGS[key].writes.length === 0 ? 1 : 0)
     && (villa ? dev.sent() !== before : dev.sent() === before) && !settings.dirtyOn(dev.config),
     { kept, lit, sentBefore: sentBefore === before, counted });
  dev.close(settings);
}

console.log("\n  the wiring:");
{
  const src = (p) => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8");
  ck("the shared store is sent the config without what an open dialog has not saved",
     /pickSharedConfig\(withUnsavedPutBack\(config\)\)/.test(src("config/DeviceConfigSync.tsx")));
  ck("Settings' slice writes each key by its row's kind, with no way of its own", /kindOfKey\(k\) !== "typed"/.test(src("hooks/useDraftedSlice.ts"))
     && !/now: true/.test(src("components/settings/SettingsModal.tsx")));
}

done("✅ one way of changing a setting: nothing reaches the villa before Save, Cancel undoes it, Back keeps it");
