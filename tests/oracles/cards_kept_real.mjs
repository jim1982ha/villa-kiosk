// THE CARDS KEPT THROUGH A SETTING SAVED ARE THE CARDS A FRESH PAGE MAKES, ON THE APP'S OWN VILLA MODEL (wave 3's
// guard, 2026-12-24). cockpitIssues.cardSettings keys the cards on three settings, not the whole settings; the guard
// of tests/oracles/cards_kept_differential.mjs runs a hand copy of the villa model, so a reading the real one does
// and the copy does not could never fail it. Here nothing is copied: the app's own providers (ConfigProvider,
// HAStateProvider, FmDataProvider, AgentProvider, the villa page's useVillaModelValue / useVillaSets) and its own
// useCockpitIssues run under React (tests/consistency/fakedom.mjs) over the pretend villa (tests/consistency/villa.mjs).
// One page lives through every setting saved, each in its turn, through the settings' own write (useConfig().update);
// after each, a page opened afresh on the same settings makes its cards with no memory. Both must say the same.
// Nothing here is a real villa's (placeholders).
import { isDeepStrictEqual } from "node:util";
import { ck, done } from "../consistency/check.mjs";
import { mountRoot } from "../consistency/fakedom.mjs";
import { pretendVilla } from "../consistency/villa.mjs";

/** A root to mount a page in, with the browser pieces the page's own readings ask for (utils/telemetry), as
 *  tests/oracles/fm_unsent_kept.mjs gives them (each mount sets up its document again); nothing is sent anywhere. */
function root() {
  const r = mountRoot();
  Object.assign(globalThis, { addEventListener() {}, removeEventListener() {}, screen: { width: 1024, height: 768 } });
  globalThis.window.location = { pathname: "/", href: "http://kiosk/", origin: "http://kiosk" };
  document.querySelector = () => null;
  globalThis.fetch = async () => ({ ok: true, status: 204, json: async () => ({}), text: async () => "" });
  return r;
}
const lived = root();
const React = lived.React, h = React.createElement;
const { ConfigProvider, useConfig } = await import("@/config/ConfigContext");
const { ProfileProvider } = await import("@/auth/ProfileContext");
const { HAStateProvider } = await import("@/ha/HAStateStore");
const { FmDataProvider } = await import("@/fm/FmDataContext");
const { AgentProvider } = await import("@/agent/AgentContext");
const { VillaModelProvider, useVillaModelValue, useVillaSets } = await import("@/config/VillaModel");
const { useCockpitIssues } = await import("@/components/cockpit/useVillaAttention");
const { DEFAULT_CONFIG } = await import("@/config/AppConfig");

const world = await pretendVilla({ role: "owner" });
// every device of the pretend villa on the map (the villa page holds what its map reports drawing)
const scene = new Set(Object.keys(world.ha.state.entities));

/** The villa page's model over `scene`, as pages/Dashboard sets it up, and the probe under it. */
function Page({ probe }) {
  const villa = useVillaModelValue(useVillaSets(scene));
  return h(VillaModelProvider, { value: villa }, h(Probe, { probe }));
}
function Probe({ probe }) {
  const { config, update } = useConfig();
  probe.config = config; probe.update = update;
  probe.cards = useCockpitIssues();
  return null;
}
const app = (config, probe) => h(ConfigProvider, { world: { ...world.config, config } },
  h(ProfileProvider, { world: world.profile }, h(HAStateProvider, { world: world.ha },
    h(FmDataProvider, { world: world.fm }, h(AgentProvider, { world: world.agent }, h(Page, { probe }))))));

const kept = {};
await lived.render(app(world.config.config, kept));
ck("the pretend villa's page has cards to keep", (kept.cards?.open ?? []).length + (kept.cards?.tickets ?? []).length > 0,
  kept.cards && Object.fromEntries(Object.entries(kept.cards).map(([k, v]) => [k, Array.isArray(v) ? v.length : v])));

/** The cards a page opened afresh on `config` makes: a new root, no memory. */
async function anew(config) {
  const fresh = root(), probe = {};
  await fresh.render(app(structuredClone(config), probe));
  await fresh.unmount();
  return probe.cards;
}

const first = Object.keys(world.ha.state.entities).find((id) => id in kept.config.entityMap);
const sensor = "sensor.example_study_temperature";
// every setting, another value (a list or a record: another object, a list of words one shorter), then the ones the
// cards stand on with what changes a card: a device's name, turned off, its category, shown as one, removed
const turns = Object.keys(DEFAULT_CONFIG).map((k) => [`setting ${k}`, (c) => {
  const v = c[k];
  return { [k]: typeof v === "boolean" ? !v : typeof v === "number" ? v + 1 : typeof v === "string" ? `${v}x`
    : Array.isArray(v) ? (v.length && v.every((x) => typeof x === "string") ? v.slice(1) : structuredClone(v))
    : v && typeof v === "object" ? structuredClone(v) : v === null ? null : "set" };
}]);
turns.push(
  ["a device renamed", (c) => ({ entityMap: { ...c.entityMap, [sensor]: { ...c.entityMap[sensor], label: "Study thermometer" } } })],
  ["a device turned off", (c) => ({ entityMap: { ...c.entityMap, [sensor]: { ...c.entityMap[sensor], disabled: true } } })],
  ["a device turned on again", (c) => ({ entityMap: { ...c.entityMap, [sensor]: { ...c.entityMap[sensor], disabled: false } } })],
  ["a category picked", (c) => ({ entityMap: { ...c.entityMap, [first]: { ...c.entityMap[first], category: "security", categoryPicked: true } } })],
  ["two devices shown as one", () => ({ deviceGroups: [{ id: "g1", name: "Study", primaryEntityId: sensor, memberEntityIds: [sensor, "light.example_study_desk"] }] })],
  ["the group taken apart", () => ({ deviceGroups: [] })],
  ["a device removed", () => ({ dismissedEntityIds: [sensor] })],
  ["the device back", () => ({ dismissedEntityIds: [] })],
  ["the map's filter", () => ({ hiddenCategories: ["lights"] })],
  ["only on", (c) => ({ onlyOn: !c.onlyOn })],
);

let differ = 0, changed = 0, before = kept.cards;
for (const [name, change] of turns) {
  await lived.act(() => kept.update(change(kept.config)));
  if (kept.cards !== before) changed++;
  before = kept.cards;
  const made = await anew(kept.config);
  if (!isDeepStrictEqual(kept.cards, made)) {
    differ++;
    if (differ <= 3) {
      const where = ["open", "watched", "closed", "tickets", "ticketAlerts", "inProgress"].filter((k) => !isDeepStrictEqual(kept.cards[k], made[k]));
      console.log(`    after "${name}": the cards kept differ from a fresh page's in ${where.join(", ")}`);
    }
  }
}
ck(`the cards kept are a fresh page's after each of ${turns.length} settings saved (${differ} differed)`, differ === 0);
// the guard sees changes: a device removed, renamed or turned off changes what the cards say
ck(`the cards changed with the settings that change them (${changed} of ${turns.length} saves)`, changed >= 3);
done("✅ the cards kept through every setting saved are a fresh page's, on the app's own villa model");
