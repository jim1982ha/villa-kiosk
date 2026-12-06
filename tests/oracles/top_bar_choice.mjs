// THE GUEST'S TOP BAR (owner, 2026-12-06, the choices round, option C2), drawn over the pretend villa
// (tests/consistency/villa.mjs) and read as a person reads it: never its source.
//
// For the simple top bar (roles.json `topBar`, a guest's): a family's button (Comfort, Lights, Access…) opens its list,
// as the bottom bar's tile does; showing or hiding each family on the map and Smaller / Bigger are in the Help window,
// named Map; the bar has no Smaller and Bigger. The owner's and the facility manager's top bar, tap-to-hide and Help
// window stay as they were.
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
const { h, drawAs, text } = await import("../consistency/screen.mjs");
const { default: LegendModal } = await import("@/components/hud/LegendModal");
const { simpleTopBar } = await import("@/auth/permissions");

/** The top bar of the app opened as `role`: each of its family buttons (aria-label, pressed or not), and its other
 *  buttons' names. */
async function topBar(role) {
  const err = console.error;
  console.error = () => {};
  try {
    const html = renderToString(React.createElement(App, { world: await pretendVilla({ role }) }));
    const row = html.slice(html.indexOf('aria-label="Device category filters"'));
    const families = [...row.slice(0, row.indexOf('class="hud-cat-sep')).matchAll(/<button([^>]*)>/g)]
      .map((m) => ({ name: /aria-label="([^"]*)"/.exec(m[1])?.[1], pressed: /aria-pressed="([^"]*)"/.exec(m[1])?.[1] ?? null }));
    const names = [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]);
    return { families, names };
  } finally {
    console.error = err;
  }
}

console.log("\n  C2: a guest's family button opens its list; the owner's hides it (owner, 2026-12-06):");
ck("the one rule, from the role table: the guest's top bar is the simple one, the owner's and the facility manager's not",
   simpleTopBar("guest") && !simpleTopBar("owner") && !simpleTopBar("ops") && !simpleTopBar(null));
const guest = await topBar("guest");
ck("a guest's family buttons each open the family's list (\"Lights list\"), none a pressed show/hide switch",
   guest.families.length > 0 && guest.families.every((f) => / list$/.test(f.name) && f.pressed === null)
   && guest.families.some((f) => f.name === "Lights list"), guest.families);
ck("  ...no Smaller or Bigger in the guest's bar; its Help is the Map window's button",
   !guest.names.some((n) => /label size/i.test(n)) && guest.names.includes("Map"), guest.names);
for (const role of ["owner", "ops"]) {
  const bar = await topBar(role);
  ck(`${role === "owner" ? "the owner's" : "the facility manager's"} family buttons show or hide the family on the map (pressed while shown), as before`,
     bar.families.length > 0 && bar.families.every((f) => / devices on the map$/.test(f.name) && f.pressed === "true"), bar.families);
  ck("  ...Smaller and Bigger still in the bar, Help still \"Map colours and keyboard keys\"",
     bar.names.includes("Decrease label size") && bar.names.includes("Increase label size")
     && bar.names.includes("Map colours and keyboard keys") && !bar.names.includes("Map"), bar.names);
}

// the Map window as the simple top bar opens it (HUD hands it the bar's own show/hide and size), against the Help window
const map = { hidden: ["comfort"], onToggle() {}, scale: 1, canSmaller: true, canBigger: true, onStep() {} };
const families = ["light", "comfort", "access_control"];
// (its badge pictures are baked on a canvas: none here, so each picture is empty, as before the first frame)
globalThis.document = { createElement: () => ({ getContext: () => null }), querySelector: () => null, documentElement: { getAttribute: () => null, classList: { contains: () => false } } };
const mapHtml = await drawAs("guest", h(LegendModal, { onClose() {}, listable: families, onListCategory() {}, onShowTips() {}, map }));
const mapWindow = text(mapHtml);
/** The option pressed in a family's On | Off switch. */
const pressed = (label) => {
  const group = mapHtml.slice(mapHtml.indexOf(`aria-label="${label} badges on the map"`));
  return text(/<button[^>]*aria-pressed="true"[^>]*>([\s\S]*?)<\/button>/.exec(group)?.[1] ?? "").replace(/\|/g, "");
};
ck("the guest's Map window: \"Map\", each family's switch on the map (Comfort off, as hidden), then the badges' size",
   mapWindow.startsWith("|Map|") && /\|Show on the map\|/.test(mapWindow) && /\|Lights\|On\|Off\|/.test(mapWindow)
   && pressed("Light") === "On" && pressed("Comfort") === "Off"
   && /\|Badge size\|\[icon\] Smaller\|100%\|\[icon\] Bigger\|/.test(mapWindow), [pressed("Light"), pressed("Comfort"), mapWindow.slice(0, 400)]);
const help = text(await drawAs("owner", h(LegendModal, { onClose() {}, listable: families, onListCategory() {}, onShowTips() {} })));
ck("  ...the Help window without them stays \"Map colours & keys\"", help.startsWith("|Map colours & keys|") && !help.includes("Show on the map"),
   help.slice(0, 120));

delete globalThis.document;

done("✅ the guest's top bar opens lists, its Map window holds the switches; the owner's is as before");
