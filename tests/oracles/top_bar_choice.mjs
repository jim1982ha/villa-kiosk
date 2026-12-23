// THE GUEST'S TOP BAR, drawn over the pretend villa (tests/consistency/villa.mjs) and read as a person reads it: never
// its source.
//
// ⚠️ A FAMILY'S BUTTON IS EVERY PROFILE'S (owner, 2026-12-06: "In guest profile, let the user click to hide an entity
// badge family … only a long press on these icons shall open the modal, the same way it's handled for other
// profiles"): for the guest too, a tap shows or hides the family on the map (a pressed switch), a hold lists it. Option
// C2 had made a guest's tap open the list and moved the show/hide switches into its Map window: both gone. The simple
// top bar (roles.json `topBar`, a guest's) keeps its words and has no Smaller and Bigger: the badges' size is in its
// Settings' Map keys tab.
import { register } from "node:module";
import { ck, done } from "../consistency/check.mjs";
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
const { h, drawAs, text, inside } = await import("../consistency/screen.mjs");
const { default: SettingsModal } = await import("@/components/settings/SettingsModal");
const { default: ConfigEditorModal } = await import("@/components/settings/ConfigEditorModal");
const { simpleTopBar } = await import("@/auth/permissions");

/** The top bar of the app opened as `role`: each of its family buttons (aria-label, pressed or not), and its other
 *  buttons' names. */
async function topBar(role) {
  const err = console.error;
  console.error = () => {};
  try {
    const html = renderToString(React.createElement(App, { world: await pretendVilla({ role }) }));
    const row = html.slice(html.indexOf('aria-label="Device category filters"'));
    // the family buttons: the row up to its separator, or its end
    const ends = [row.indexOf('class="hud-cat-sep'), row.indexOf("</div>")].filter((i) => i >= 0);
    const families = [...row.slice(0, Math.min(...ends)).matchAll(/<button([^>]*)>/g)]
      .map((m) => ({ name: /aria-label="([^"]*)"/.exec(m[1])?.[1], pressed: /aria-pressed="([^"]*)"/.exec(m[1])?.[1] ?? null }));
    const names = [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]);
    return { families, names };
  } finally {
    console.error = err;
  }
}

console.log("\n  a family's button hides it on the map, for the guest as for the owner (owner, 2026-12-06):");
ck("the one rule, from the role table: the guest's top bar is the simple one, the owner's and the facility manager's not",
   simpleTopBar("guest") && !simpleTopBar("owner") && !simpleTopBar("ops") && !simpleTopBar(null));
const guest = await topBar("guest");
ck("a guest's family buttons each show or hide the family on the map (pressed while shown), as every profile's",
   guest.families.length > 0 && guest.families.every((f) => / devices on the map$/.test(f.name) && f.pressed === "true")
   && guest.families.some((f) => f.name === "Light devices on the map"), guest.families);
ck("  ...no Smaller or Bigger in the guest's bar, and no (?): neither \"Map\" nor the colours' window",
   !guest.names.some((n) => /badge size|(smaller|bigger) badges/i.test(n)) && !guest.names.includes("Map")
   && !guest.names.some((n) => /colours/i.test(n)), guest.names);
for (const role of ["owner", "ops"]) {
  const bar = await topBar(role);
  ck(`${role === "owner" ? "the owner's" : "the facility manager's"} family buttons show or hide the family on the map (pressed while shown), as before`,
     bar.families.length > 0 && bar.families.every((f) => / devices on the map$/.test(f.name) && f.pressed === "true"), bar.families);
  ck("  ...Smaller and Bigger still in the bar, and no (?) any more (\"Map colours and keyboard keys\")",
     bar.names.includes("Smaller badges") && bar.names.includes("Bigger badges")
     && !bar.names.some((n) => /colours/i.test(n)) && !bar.names.includes("Map"), bar.names);
}

// ⚠️ THE (?) IS A TAB NOW (owner, 2026-12-06: "for all profiles, move the (?) icon and add it as a tab in the Advanced
// Settings modal"): Map keys, in Advanced Settings for the profile that opens it (the owner), in Settings for one that
// does not (the guest, the facility manager); the badges' size at its top, a guest's only way to it.
const mapKeys = { has3d: true, listable: ["light", "comfort", "access_control"], onListCategory() {}, onShowTips() {} };
// (its badge pictures are baked on a canvas: none here, so each picture is empty, as before the first frame)
globalThis.document = { createElement: () => ({ getContext: () => null }), querySelector: () => null, getElementById: () => null, documentElement: { getAttribute: () => null, classList: { contains: () => false } } };
/** The tabs a settings window shows, by name. */
const tabsOf = (html) => [...inside(html, "modal-tabs").matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => text(m[1]).replace(/\||\[icon\]/g, "").trim());
const settings = (role, tab = "general") => drawAs(role, h(SettingsModal, { manager: null, onClose() {}, onOpenConfigEditor() {}, mapKeys, tab, onTab() {} }));
for (const role of ["guest", "ops"]) {
  const tabs = tabsOf(await settings(role));
  ck(`${role === "guest" ? "a guest's" : "the facility manager's"} Settings has a Map keys tab (no Advanced Settings to hold it)`,
     tabs.includes("Map keys"), tabs);
}
const guestKeys = text(await settings("guest", "map"));
ck("  ...a guest's Map keys: the badges' size first (Smaller, 100%, Bigger), then what the colours mean",
   /\|Badge size\|\[icon\] Smaller\|100%\|\[icon\] Bigger\|/.test(guestKeys) && guestKeys.indexOf("Badge size") < guestKeys.indexOf("Device category"),
   guestKeys.slice(0, 600));
const ownerSettings = tabsOf(await settings("owner"));
ck("the owner's Settings has no Map keys tab: it is in Advanced Settings", !ownerSettings.includes("Map keys"), ownerSettings);
globalThis.__APP_VERSION__ = "0";   // Advanced Settings' title says the version (vite defines it)
const advanced = tabsOf(await drawAs("owner", h(ConfigEditorModal, { onBack() {}, mapKeys })));
ck("  ...Advanced Settings: Villa, Devices, System, Map keys", ["Villa", "Devices", "System", "Map keys"].every((t) => advanced.includes(t)), advanced);

delete globalThis.document;

done("✅ a guest's family button hides it on the map as everyone's; the (?) is the settings' Map keys tab");
