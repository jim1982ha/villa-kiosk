// src/babylon/PickHandler.ts
// Turn a tap on the canvas into an entity selection. Tap *detection* lives in
// CameraController (the single owner of the canvas pointer pipeline + capture);
// it calls pickAtScreen() here, which raycasts and resolves the picked mesh (or
// its parents) to an entity. This avoids a second scene.onPointerObservable tap
// listener that touch POINTERUP events race against (Babylon and the camera
// both grab/release pointer capture). We keep a lightweight POINTERMOVE
// listener only to drive the mouse hover cursor.

import { PointerEventTypes } from "@babylonjs/core/Events/pointerEvents";
import type { PointerInfo } from "@babylonjs/core/Events/pointerEvents";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import type { Node } from "@babylonjs/core/node";
import { tapDebug } from "@/utils/tapDebug";
import type { EntityMapping } from "@/types/scene.types";
// Babylon prototype patches this module depends on — see babylonSideEffects.
import "./babylonSideEffects";

/** Which object a tap opens: EntityVisuals, which holds the live config, floor and device_class the rule reads. */
export interface TapTargets {
  /** The device a tap on this object opens, or null (ClickableGlow.tapTarget): the rule the blue glow is judged by
   *  (the glow adds the floor looked at), so every object that glows answers a tap. */
  tapTarget(node: Node | null): EntityMapping | null;
  /** The device this object belongs to, whatever the floor and the filters: may a tap ever answer on it. */
  deviceOf(node: Node | null): EntityMapping | null;
}

export class PickHandler {
  private scene: Scene;
  private onPicked: (entityId: string, clientX: number, clientY: number) => void;
  private onLongPicked: (entityId: string, clientX: number, clientY: number) => void;
  /** ⚠️ ASKED, NOT MIRRORED. This kept its own copy of the maps, the profile's denied kinds and the family filter
   *  ("mirrors SceneManager.applyHighlight's glow"). The rule is ClickableGlow.tapTarget's, one definition for the
   *  glow and the tap. A device on a floor below the one looked at is drawn and answers a tap; it does not glow. */
  private targets: TapTargets;

  /** Optional: is a state badge under these client coords? Wired from
   *  SceneManager to EntityVisuals.pickBadgeAt so the hover cursor also
   *  reacts to badges, not just 3D meshes (badges have no pointer handling
   *  of their own — see EntityVisuals.pickBadgeAt's docstring). */
  private badgeHitTest: ((clientX: number, clientY: number) => boolean) | null = null;

  /** Where the mouse last hovered (client coords), and whether a hover look is already waiting for the next frame. */
  private hoverX = 0;
  private hoverY = 0;
  private hoverQueued = false;
  private nextFrame: (run: () => void) => void;

  constructor(
    scene: Scene,
    onPicked: (entityId: string, clientX: number, clientY: number) => void,
    targets: TapTargets,
    onLongPicked?: (entityId: string, clientX: number, clientY: number) => void,
    badgeHitTest?: (clientX: number, clientY: number) => boolean,
    /** Runs `run` before the next frame is drawn (the browser's own clock; a test passes its own). */
    nextFrame: (run: () => void) => void = (run) => { requestAnimationFrame(run); },
  ) {
    this.scene = scene;
    this.onPicked = onPicked;
    // A long-press always opens the full panel; default to the same handler.
    this.onLongPicked = onLongPicked ?? onPicked;
    this.targets = targets;
    this.badgeHitTest = badgeHitTest ?? null;
    this.nextFrame = nextFrame;

    // ⚠️ BABYLON PICKED TOO, ON EVERY PRESS AND RELEASE, AND NOBODY READ IT (owner, 2026-12-23: "I feel the
    // navigation is pretty laggy in FPS mode"). A scene with a listener on onPointerObservable gets Babylon's own
    // scene.pick at each pointer down and each pointer up (scene.inputManager: _onPointerDown, _initActionManager),
    // to fill `pointerInfo.pickInfo`: a ray against the whole villa, on the main thread, between two frames of a
    // look-drag. VESTA's listeners (this one, SceneManager's motion wake) read the event's type and buttons only;
    // there is no ActionManager, no scene.onPointerDown/Up/Pick, no mesh-attached GUI (the badge layer is a
    // fullscreen one, with its own 2D test and no pointer blockers), and both cameras take their input from the
    // canvas (canvasInput). A tap is picked here, once, by pickAtScreen. A move was never picked by Babylon (it is
    // lazy unless an action is registered), so its flag stays as it is.
    scene.skipPointerDownPicking = true;
    scene.skipPointerUpPicking = true;
    // The cursor has one writer, the hover look below. Babylon put the arrow back at every pointer move (it and its
    // GUI layer do, for meshes and controls with a cursor of their own: VESTA has none), which the look undid in
    // the same event; now that the look waits for the frame, that would flicker.
    scene.doNotHandleCursors = true;

    scene.onPointerObservable.add((info) => this.handlePointer(info));
  }

  /** Flag device meshes pickable; everything else stays non-interactive. Whatever the floor and the filters: they
   *  move after load, and a tap asks tapTarget then. */
  indexInteractiveMeshes(meshes: AbstractMesh[]): void {
    for (const m of meshes) {
      m.isPickable = !!this.targets.deviceOf(m) || m.isPickable; // keep walls pickable for ray stop
    }
  }

  private resolveMesh(mesh: Node | null): EntityMapping | null {
    return this.targets.tapTarget(mesh);
  }

  /** Mouse-only hover cursor: show a pointer over interactive objects (3D
   *  meshes or state badges). Touch has no hover, so this is a no-op there
   *  and never interferes with tapping. */
  private handlePointer(info: PointerInfo): void {
    if (info.type !== PointerEventTypes.POINTERMOVE) return;
    const evt = info.event as PointerEvent;
    if (evt.pointerType === "touch") return;
    // A move with a button held is a drag (looking around, panning), not a hover: it ran a pick of the whole villa
    // at every mouse event of the drag, several per frame. The cursor keeps what it showed when the button went down.
    if (evt.buttons) return;
    // One look per drawn frame, at the newest place: a mouse reports faster than the screen draws.
    this.hoverX = evt.clientX;
    this.hoverY = evt.clientY;
    if (this.hoverQueued) return;
    this.hoverQueued = true;
    this.nextFrame(this.hover);
  }

  private hover = (): void => {
    this.hoverQueued = false;
    if (this.scene.isDisposed) return;
    const canvas = this.scene.getEngine().getRenderingCanvas();
    if (!canvas) return;
    const overBadge = !!this.badgeHitTest?.(this.hoverX, this.hoverY);
    const pick = overBadge ? null : this.scene.pick(this.scene.pointerX, this.scene.pointerY);
    const interactive = overBadge || (!!pick?.hit && !!pick.pickedMesh && !!this.resolveMesh(pick.pickedMesh));
    canvas.style.cursor = interactive ? "pointer" : "";
  };

  /** The scene pick under these CSS client coordinates (canvas-relative).
   *  One conversion for the asking and the acting pick (2.496.263). */
  private pickAt(clientX: number, clientY: number) {
    const rect = this.scene.getEngine().getRenderingCanvas()?.getBoundingClientRect();
    return this.scene.pick(clientX - (rect?.left ?? 0), clientY - (rect?.top ?? 0));
  }

  /**
   * Which entity (if any) the 3D geometry at these client coordinates resolves
   * to — the same question `pickAtScreen` answers, ASKED instead of ACTED on.
   *
   * Exists because "is this point empty map?" is a real question with no
   * side effects (double-tap-to-zoom asks it), and the only way to ask it
   * before was to call pickAtScreen and watch what it did to the UI.
   */
  entityAtScreen(clientX: number, clientY: number): string | null {
    const pick = this.pickAt(clientX, clientY);
    if (!pick?.hit || !pick.pickedMesh) return null;
    return this.resolveMesh(pick.pickedMesh)?.entityId ?? null;
  }

  /**
   * Resolve a confirmed tap (or long-press) at client coordinates to the
   * entity mapped to the picked mesh. Called by the active camera controller
   * on a clean gesture (mouse or touch). A long-press always routes the
   * resolved entity to onLongPicked (the full panel).
   */
  pickAtScreen(clientX: number, clientY: number, longPress = false): void {
    const pick = this.pickAt(clientX, clientY);
    if (!pick?.hit || !pick.pickedMesh) {
      tapDebug("3D pick: no hit");
      return;
    }

    const mapping = this.resolveMesh(pick.pickedMesh);
    // ⚠️ COLLISION STATE ON THE LINE, because "can I walk through this?" was
    // asked of this exact log twice and it could not answer. The owner walked
    // through a glass balcony railing and fell a storey; the mesh's bounding
    // box was measured against applyStructure's rule and PASSED it, but that
    // is the rule ON PAPER — whether the flag was actually set on the mesh is
    // a different claim, and running the two together is how a round was lost.
    // One tap now separates "collision never enabled here" from "enabled and
    // the geometry lets you through", which need completely different fixes.
    const cm = pick.pickedMesh;
    const bb = cm.getBoundingInfo().boundingBox.extendSizeWorld;
    tapDebug(
      `3D pick: mesh="${cm.name}" mapping=${mapping?.entityId ?? "none"}`
      + ` collides=${cm.checkCollisions ? "y" : "n"}`
      + ` enabled=${cm.isEnabled() ? "y" : "n"} pickable=${cm.isPickable ? "y" : "n"}`
      + ` h=${(bb.y * 2).toFixed(2)} foot=${(bb.x * 2).toFixed(2)}x${(bb.z * 2).toFixed(2)}`,
    );
    if (mapping) (longPress ? this.onLongPicked : this.onPicked)(mapping.entityId, clientX, clientY);
  }
}
