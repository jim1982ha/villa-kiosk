// "HAS VESTA FINISHED READING THE VILLA?": ONE ANSWER (architecture review approved by the owner, 2026-12-14: "do the
// recommended ones"; owner, 2026-12-11: nothing counted until the whole villa is read). The store subscribes to the
// state changes before it reads the states (tests/oracles/entity_store.mjs), so on a slow link a few devices come
// before the whole list. The bars waited for the whole read, while the missing devices and Advanced Settings took
// "any state in" for read: "Remove 12" and "The villa's system does not have this device" for devices whose state had
// simply not come yet.
//
// Drawn over the pretend villa (tests/consistency/villa.mjs) as the store holds it half read (a few states pushed,
// villaRead false), then read whole with one device gone from the villa's system: what the villa model hands every
// surface (Advanced Settings' gaps, the attention a profile is shown, the offline count), a device window's notice and
// the top bar, read from the screen and the model's values, never from the source. The device gone is a row of the
// settings with an open fault on it (a 3D object needs the map, which a piece of the view does not draw). Placeholder
// ids.
import { ck, done } from "../consistency/check.mjs";
import { pretendVilla, withinVilla } from "../consistency/villa.mjs";
const React = (await import("react")).default;
const { renderToStaticMarkup } = await import("react-dom/server");
const { useVillaModel } = await import("@/config/VillaModel");
const { useVillaAttention } = await import("@/components/cockpit/useVillaAttention");
const { default: UnavailableNotice } = await import("@/components/panels/UnavailableNotice");
const { default: PanelRouter } = await import("@/components/panels/PanelRouter");
const { PanelActionsProvider, NO_PANEL_ACTIONS } = await import("@/components/panels/PanelActionsContext");
const { useConfig } = await import("@/config/ConfigContext");
const { default: SummaryBar } = await import("@/components/hud/SummaryBar");
const { text } = await import("../consistency/screen.mjs");
const h = React.createElement;

const GONE = "light.example_bath_mirror";              // the villa's system no longer has it, once read whole
const OFFLINE = "sensor.example_study_temperature";    // its state is in, and it is "unavailable"
const EARLY = ["light.example_living_ceiling", "light.example_living_lamp", "light.example_kitchen_spot"];

/** A window's actions for a profile that manages Facility work: its issue line shows the device's open cards. */
const managing = (id) => ({ ...NO_PANEL_ACTIONS, faults: { ids: [id], showCard() {}, editTicket() {}, raiseTicket() {} } });
/** How many times `words` is said in `s`, whatever its case. */
const times = (s, words) => s.toLowerCase().split(words.toLowerCase()).length - 1;

/** What the owner is shown over the villa as the store holds it: `keep` the states in, `villaRead` its read. */
async function shown({ keep, villaRead }) {
  const world = await pretendVilla({ role: "owner" });
  const { state } = world.ha;
  for (const id of Object.keys(state.entities)) if (!keep(id)) delete state.entities[id];
  state.villaRead = villaRead;
  world.fm.data.tickets.push({ id: "t-gone", title: "Bath mirror flickers", status: "open", openedAt: new Date().toISOString(),
    entityId: GONE, deviceLabel: "Bath mirror", room: "Bath", photoIds: [], updates: [] });
  let got = null;
  function Probe() {
    const model = useVillaModel();
    const view = useVillaAttention();
    const { config } = useConfig();
    // the device's whole window, as a tap on its badge opens it (its pill, its notice), its own Settings row its mapping
    const open = { entityId: GONE, mapping: config.entityMap[GONE], label: "Bath mirror" };
    got = {
      stale: model.settings.stale,
      offline: model.visibleDevices.unavailable,
      cards: view.attentionItems.filter((i) => i.kind === "unavailable").map((i) => `${i.entityId}: ${i.detail}`).sort(),
      faultLost: view.attentionItems.find((i) => i.ticketId === "t-gone")?.offline,
    };
    return h("div", null,
      h("section", { id: "window" }, h(UnavailableNotice, { entityId: GONE })),
      h("section", { id: "whole" }, h(PanelActionsProvider, { value: NO_PANEL_ACTIONS }, h(PanelRouter, { active: open, onClose() {} }))),
      h("section", { id: "bar" }, h(SummaryBar, { onOpenEntity() {}, scenes: [] })),
      // the same windows for a profile that manages Facility work: the issue line on top (DeviceIssues)
      ...[["managedGone", GONE, "Bath mirror"], ["managedOffline", OFFLINE, "Study temperature"]].map(([sid, id, label]) =>
        h("section", { id: sid }, h(PanelActionsProvider, { value: managing(id) },
          h(PanelRouter, { active: { entityId: id, mapping: config.entityMap[id], label }, onClose() {} })))));
  }
  const err = console.error;
  console.error = () => {};   // react-dom/server's notes about the layout effects it cannot run
  let html;
  try { html = renderToStaticMarkup(await withinVilla(world, h(Probe))); } finally { console.error = err; }
  const part = (id) => text(html.slice(html.indexOf(`<section id="${id}">`), html.indexOf("</section>", html.indexOf(`<section id="${id}">`))));
  return { ...got, window: part("window"), whole: part("whole"), bar: part("bar"),
    managedGone: part("managedGone"), managedOffline: part("managedOffline") };
}

console.log("  half read (a few states pushed, the whole list not in yet):");
const half = await shown({ keep: (id) => EARLY.includes(id), villaRead: false });
ck("Advanced Settings lists nothing as missing and offers to remove nothing", half.stale.length === 0, half.stale);
ck("  ...no device is Missing or Unavailable in what needs attention, and none is counted offline",
   half.cards.length === 0 && half.offline.length === 0, half);
ck("  ...the fault on the device not in yet is not on a device that lost contact", half.faultLost === false, half.faultLost);
ck("  ...a device whose state has not come is not called missing in its window", !half.window.includes("Missing")
   && !half.window.includes("does not have this device"), half.window);
ck("  ...nor anywhere in its whole window, nor called lost contact: its state is not known yet",
   !/missing|unavailable/i.test(half.whole) && half.whole.includes("Bath mirror"), half.whole);
ck("  ...and the top bar waits", !/\w/.test(half.bar), half.bar);

console.log("  read whole (one device gone from the villa's system):");
const whole = await shown({ keep: (id) => id !== GONE, villaRead: true });
ck("Advanced Settings lists the device the villa's system does not have, to remove", JSON.stringify(whole.stale) === JSON.stringify([GONE]), whole.stale);
ck("  ...the fault on it is on a device that lost contact", whole.faultLost === true, whole.faultLost);
ck("  ...the device whose state is in and lost is Unavailable, and counted offline",
   JSON.stringify(whole.cards) === JSON.stringify([`${OFFLINE}: Unavailable`]) && JSON.stringify(whole.offline) === JSON.stringify([OFFLINE]), whole);
ck("  ...its window says the villa's system does not have it", whole.window.includes("Missing"), whole.window);
ck("  ...and its whole window says so", whole.whole.includes("Missing"), whole.whole);
ck("  ...and the top bar shows, all at once", /\w/.test(whole.bar), whole.bar);

console.log("  one case said once (owner, 2026-12-14: \"so we never see double reports or faults or cards, for a single case\"):");
ck("a window whose issue line tells another problem (a fault, the device not on the map) keeps its Missing pill",
   whole.managedGone.includes("flickers") && times(whole.managedGone, "Missing") === 1 && whole.managedGone.includes(GONE),
   whole.managedGone);
ck("a window whose issue line says the device lost contact says Unavailable once, no \"UNAVAILABLE SINCE\" pill",
   times(whole.managedOffline, "Unavailable") === 1 && !/unavailable since/i.test(whole.managedOffline), whole.managedOffline);
ck("  ...and still says why it has no controls, in a plain line", /controls are not available until it reports again/i.test(whole.managedOffline),
   whole.managedOffline);
ck("a profile with no issue line keeps the pill", whole.window.includes("Missing") && whole.whole.includes("Missing"), whole.window);

done("✅ nothing is missing, counted or offered for removal until the villa is read whole; then all of it at once");
