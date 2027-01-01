// src/pages/sceneBridge.ts
// WHAT the villa page tells the 3D view at a press, decided as values: each press (the brand icon, its hold, the
// view toggle, a floor, a floor chip of the Rooms ring) becomes the list of orders the scene is given, in their order,
// from what the scene is like at that moment. pages/useSceneBridge carries them out on the SceneManager and mirrors
// what they change; tests/oracles/scene_bridge.mjs drives the rules by value.

export type ViewMode = "first-person" | "overview";

/** A press the page passes to the 3D view. */
export type SceneAsk =
  /** the brand icon's tap (HUD.tsx's .hud-brand + useHomeAnchor): this device's saved default view */
  | { ask: "home" }
  /** its long-press / right-click: the CURRENT overview framing becomes the default */
  | { ask: "saveHome" }
  /** first-person walking ⇄ the bird's-eye overview */
  | { ask: "toggleView" }
  /** a floor picked (a room's framing on another floor included: pages/useChosenRoom) */
  | { ask: "floor"; floor: number }
  /** a floor chip of the Rooms ring (the 1F/2F buttons' job) */
  | { ask: "showFloor"; floor: number };

/** The scene at the press. */
export interface SceneNow {
  viewMode: ViewMode;
  hasFloor: (floor: number) => boolean;
}

/** One thing the scene is told (or, for a notice, the page raises instead). */
export type SceneOrder =
  /** setViewMode("overview"), which applies the saved default itself (or auto-fits, if none); the page mirrors it */
  | { do: "overview" }
  /** toggleViewMode; the page mirrors the mode it answers */
  | { do: "toggleView" }
  /** applyOverviewDefault: answers whether a saved default was applied */
  | { do: "applyDefault" }
  /** answers whether this device has a saved default (hasOverviewDefault) */
  | { do: "hasDefault" }
  /** saveOverviewDefault; the page's "has a default" turns on, the answer is yes */
  | { do: "saveDefault" }
  /** floors.switchToFloor; the page mirrors the floor */
  | { do: "floor"; floor: number }
  /** nothing told to the scene: the page raises this notice */
  | { do: "notice"; text: string };

/** The orders a press gives the scene, in the order they are given. The press's answer (the brand icon's flash) is the
 *  last answering order's (applyDefault, hasDefault, saveDefault); with none, "no". */
export function sceneOrders(a: SceneAsk, now: SceneNow): SceneOrder[] {
  switch (a.ask) {
    // Unlike the old floor-stack anchor button (overview mode only), the brand icon is always visible, so a press
    // from first-person switches into overview FIRST, then reports whether a saved default existed.
    case "home":
      return now.viewMode !== "overview" ? [{ do: "overview" }, { do: "hasDefault" }] : [{ do: "applyDefault" }];
    // Meaningless outside overview (there's no framing to capture): the same guard SceneManager.saveOverviewDefault
    // already enforces; the answer just lets the confirmation flash say so instead of silently doing nothing.
    case "saveHome":
      return now.viewMode === "overview" ? [{ do: "saveDefault" }] : [];
    case "toggleView":
      return [{ do: "toggleView" }];
    case "floor":
      return now.hasFloor(a.floor)
        ? [{ do: "floor", floor: a.floor }]
        : [{ do: "notice", text: `Floor ${a.floor} is not available in the 3D model.` }];
    // A floor chip only decides what the SCENE does, and it must PRESERVE the current view mode:
    //   • Overview  → switch to that storey and frame the whole floor (this
    //                 device's saved bird's-eye default, or the auto-fit).
    //   • First-person → do nothing to the camera/mode. You're browsing to a room;
    //                 picking one then teleports (and switches floors) in first-
    //                 person. Forcing overview here was the bad UX being reported.
    case "showFloor":
      return now.viewMode === "overview" ? [...sceneOrders({ ask: "floor", floor: a.floor }, now), { do: "applyDefault" }] : [];
  }
}

/** Every 15 minutes the real sun is re-aimed, while no sun.sun entity drives it. */
export const REAL_SUN_EVERY_MS = 1000 * 60 * 15;

/** How the scene's sun is lit: by the villa's sun.sun when it has one, else by the real sun for the villa's location
 *  (re-aimed every REAL_SUN_EVERY_MS). */
export function sunOrder(haSun: { state: string } | undefined): { follow: "villa"; state: string } | { follow: "real"; everyMs: number } {
  return haSun ? { follow: "villa", state: haSun.state } : { follow: "real", everyMs: REAL_SUN_EVERY_MS };
}
