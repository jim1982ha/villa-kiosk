// THE WHOLE APP OPENS on its villa view (architecture review round 2, 2026-12-06): 2.496.963 crashed on opening, a hook
// in the Dashboard's body reading the villa model the Dashboard only provided in its own return, and no check mounted
// the Dashboard or the App. This one opens the real App (main.tsx's tree, the error screen around it) over the pretend
// villa (tests/consistency/villa.mjs: every store handed a ready-made world, nothing fetched) and reads its first
// screen: the top bar, the bottom bar and the map's slot, and never "Something went wrong". For the owner, a guest,
// and a device shown the villa pictures.
//
// Drawn by react-dom/server: the first render only (no effect runs), which is where a provider read from above itself
// breaks. The map's own file is fetched lazily, so its slot holds "Loading the villa…" here as on a device's first frame.
import { register } from "node:module";
import { ck, done } from "../consistency/check.mjs";
// ⚠️ THE 3D VIEW'S FILE STAYS "LOADING" HERE, ON EVERY MACHINE (2.496.966's CI): the 3D view cannot load in Node (its
// Draco decoder is a .wasm file, its Babylon sources use syntax Node will not strip), and when its lazy import failed
// before the next screen was drawn (a slower machine) the page tried to reopen itself. A device's first frame shows
// the map's slot loading, so here the file is one that never arrives: the same first frame on every run.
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
const { default: ErrorBoundary } = await import("@/components/ErrorBoundary");
const { switchDeviceView } = await import("@/utils/deviceVerdict");
const { text } = await import("../consistency/screen.mjs");
const h = React.createElement;

/** The first screen of the app opened over the pretend villa, as `role`; what threw, if anything did. React's notes
 *  about the server render (a layout effect it cannot run) are kept apart from the markup. */
async function open(role, change) {
  const world = await pretendVilla({ role });
  change?.(world);
  const said = [];
  const err = console.error;
  console.error = (...a) => said.push(a.map(String).join(" "));
  try {
    return { html: renderToString(h(ErrorBoundary, null, h(App, { world }))), said };
  } catch (e) {
    return { html: "", threw: String(e?.stack ?? e), said };
  } finally {
    console.error = err;
  }
}

/** A boundary the server gave up on for a reason other than the lazily fetched file it does not wait for: an error. */
const LAZY = "The server did not finish this Suspense boundary";
const failedBoundaries = (html) => [...html.matchAll(/<template data-msg="([^"]*)"/g)].map((m) => m[1]).filter((m) => !m.startsWith(LAZY));
const has = (html, cls) => new RegExp(`class="(?:[^"]*\\s)?${cls}(?:\\s[^"]*)?"`).test(html);
/** The map's slot: the boundary the map's lazily fetched file is drawn in, holding "Loading the villa…" meanwhile. */
const mapSlot = (html) => /<!--\$!?-->(?:<template[^>]*><\/template>)?<div class="[^"]*center-overlay-loading[^"]*">/.test(html)
  && text(html).includes("Loading the villa…");

/** The bottom bar's summaries, as words; the top bar's family buttons. */
const summaries = (html) => { const i = html.indexOf('class="summary-bar"'); return i < 0 ? "" : text(html.slice(i, html.indexOf("</div>", i))); };
const families = (html) => [...html.matchAll(/aria-label="([^"]+) devices on the map"/g)].map((m) => m[1]);

function villaView(who, { html, threw, said }) {
  console.log(`\n  ${who}:`);
  ck("the app opens (nothing thrown while drawing the first screen)", !threw, threw?.split("\n").slice(0, 3).join(" | "));
  ck("  ...not the error screen", !text(html).includes("Something went wrong"));
  ck("  ...no part of it gave up with an error", failedBoundaries(html).length === 0, failedBoundaries(html));
  ck("the villa view, not the profile picker", has(html, "app-root") && !text(html).includes("Who's using VESTA?"));
  ck("  ...its top bar, the villa's name in it", has(html, "hud-topbar") && text(html).includes("|The Example House|"));
  ck("  ...its bottom bar", has(html, "bottom-bar"));
  ck("  ...the map's slot, loading the villa", mapSlot(html));
  const other = said.filter((s) => !/useLayoutEffect does nothing on the server/.test(s));
  if (other.length) console.log("    (React said: " + other.map((s) => s.split("\n")[0]).join(" / ") + ")");
  return html;
}

const owner = villaView("the owner, on a 3D device", await open("owner"));
// (a guest's summaries list only devices on the map, which a 3D device knows once its model is shown: none yet)
ck("  ...the summaries over the bottom bar, the lights among them", has(owner, "summary-bar") && text(owner).includes("|Lights|"));
ck("  ...the 3D view's own controls (first person)", owner.includes('aria-label="Switch to first-person view"'));
// the Facility Manager sees every family, so every summary (owner, 2026-12-11: "the display shall be handled fully and
// consistently for all profiles")
const fm = villaView("the Facility Manager, on a 3D device", await open("ops"));
ck("  ...the same summaries as the owner, the lights among them", has(fm, "summary-bar") && text(fm).includes("|Lights|")
  && summaries(fm) === summaries(owner), [summaries(fm), summaries(owner)]);
ck("  ...the same family buttons as the owner", families(fm).length > 0 && families(fm).join() === families(owner).join(), [families(fm), families(owner)]);
// a villa not yet read whole (a phone on mobile data: states coming in one by one, the whole read still on its way)
// shows no half of it: no summaries, no family buttons, no presence, rather than one tile, every family and "?"
const half = villaView("the owner, the villa not yet read whole", await open("owner", (w) => {
  const cams = Object.fromEntries(Object.entries(w.ha.state.entities).filter(([id]) => id.startsWith("camera.")));
  w.ha.state = { ...w.ha.state, entities: cams, villaRead: false };
}));
ck("  ...no summaries yet, never the Cameras tile alone", !has(half, "summary-bar"));
ck("  ...no family buttons yet, never every family", families(half).length === 0, families(half));
ck("  ...no presence yet, never \"?\"", !/data-presence=/.test(half));
villaView("a guest, on a 3D device", await open("guest"));
// this device given the villa pictures (Advanced Settings' Pictures view, saved)
switchDeviceView("pictures");
const pictures = villaView("the owner, on a device shown the villa pictures", await open("owner"));
ck("  ...the pictures, not the 3D view (no first person)", !pictures.includes('aria-label="Switch to first-person view"'));
ck("  ...the summaries over the bottom bar, the lights among them", has(pictures, "summary-bar") && text(pictures).includes("|Lights|"));

done("✅ the whole app opens on its villa view: owner, Facility Manager, guest, a villa not yet read whole, and the villa pictures");
