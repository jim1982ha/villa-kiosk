// What the villa page tells the 3D view at a press (pages/sceneBridge, carried out by pages/useSceneBridge) and the
// villa view's own keys (pages/useVillaKeys), driven by value.
//
// They lived in the Dashboard as callbacks over the SceneManager and window listeners, checked by nothing but the
// page's source (architecture review, 2026-12-11).
import { ck, done } from "../consistency/check.mjs";
const { sceneOrders, sunOrder, REAL_SUN_EVERY_MS } = await import("@/pages/sceneBridge");
const { leavesWalk, opensSearch } = await import("@/pages/useVillaKeys");

const J = JSON.stringify;
const scene = (viewMode, floors = [1, 2]) => ({ viewMode, hasFloor: (f) => floors.includes(f) });
const OVER = scene("overview"), WALK = scene("first-person");
const said = (orders) => orders.map((o) => o.do + ("floor" in o ? `:${o.floor}` : "")).join(",");

console.log("  the brand icon");
ck("in the overview, its tap frames this device's saved default view (and says whether there was one)",
   said(sceneOrders({ ask: "home" }, OVER)) === "applyDefault");
ck("  ...while walking, it switches to the overview FIRST, then says whether a default existed",
   said(sceneOrders({ ask: "home" }, WALK)) === "overview,hasDefault");
ck("its hold saves the overview framing as the default", said(sceneOrders({ ask: "saveHome" }, OVER)) === "saveDefault");
ck("  ...and while walking saves nothing (no framing to capture)", sceneOrders({ ask: "saveHome" }, WALK).length === 0);

console.log("\n  the view toggle and the floors");
ck("the toggle flips the view in either mode", said(sceneOrders({ ask: "toggleView" }, OVER)) === "toggleView"
   && said(sceneOrders({ ask: "toggleView" }, WALK)) === "toggleView");
ck("a floor the model has: the scene switches to it, in either mode",
   said(sceneOrders({ ask: "floor", floor: 2 }, OVER)) === "floor:2" && said(sceneOrders({ ask: "floor", floor: 2 }, WALK)) === "floor:2");
{
  const none = sceneOrders({ ask: "floor", floor: 3 }, OVER);
  ck("  ...a floor it has not: nothing told to the scene, a notice says so",
     none.length === 1 && none[0].do === "notice" && none[0].text === "Floor 3 isn't modelled yet, coming soon.", none);
}
ck("a floor chip of the Rooms ring in the overview: that floor, then the floor framed whole",
   said(sceneOrders({ ask: "showFloor", floor: 2 }, OVER)) === "floor:2,applyDefault");
ck("  ...a floor not modelled: the notice, and the framing still",
   said(sceneOrders({ ask: "showFloor", floor: 3 }, OVER)) === "notice,applyDefault");
ck("  ...while walking: nothing at all (the view mode is kept)", sceneOrders({ ask: "showFloor", floor: 2 }, WALK).length === 0);

console.log("\n  the sun");
ck("the villa's sun.sun drives it when there is one", J(sunOrder({ state: "below_horizon" })) === J({ follow: "villa", state: "below_horizon" }));
ck("  ...else the real sun, re-aimed every 15 minutes",
   J(sunOrder(undefined)) === J({ follow: "real", everyMs: REAL_SUN_EVERY_MS }) && REAL_SUN_EVERY_MS === 15 * 60 * 1000);

console.log("\n  the keys");
const key = (k, more = {}) => ({ key: k, repeat: false, ctrlKey: false, metaKey: false, altKey: false, ...more });
const FREE = () => true, TAKEN = () => false;
ck("Escape leaves walking when nothing else takes the key", leavesWalk(key("Escape"), FREE));
ck("  ...not when a window or field takes it, nor on a held key's repeat",
   !leavesWalk(key("Escape"), TAKEN) && !leavesWalk(key("Escape", { repeat: true }), FREE));
ck("\"/\" opens Search when nothing else takes the key", opensSearch(key("/"), FREE));
ck("  ...not when a window or field takes it, with a modifier held, or on a repeat",
   !opensSearch(key("/"), TAKEN) && ["ctrlKey", "metaKey", "altKey", "repeat"].every((m) => !opensSearch(key("/", { [m]: true }), FREE)));

done("✅ what the page tells the 3D view, and its keys");
