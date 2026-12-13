// tests/oracles/clickable_glow.mjs
// The 3D map's blue "you can tap this" glow, decided in one place (src/babylon/clickableGlow.ts), through Babylon's
// NullEngine: the real outline fields, the real mesh-name rule (config/EntityMap), the real profile rule
// (auth/deviceAccess) and the real PickHandler raycast, no GPU.
//
// The owner's report (2026-12-14): with Clickable Glow on, a curtain, shutter or door that moved after the map had
// loaded lost its blue glow (its new pose was hidden when the glow was put on), until the floor or a setting changed;
// an AC unit never glowed blue (off nothing, running its red outline). After: every tappable object on the floor looked
// at glows, judged again whenever a pose, the floor, the profile or a setting moves; every object that glows answers a
// tap. EntityVisuals hands the glow its inputs as they come (setConfig, setFloor, showPose, setMeshes) and passes the
// glow itself to the PickHandler, as this file does.
import { ck, done } from "../consistency/check.mjs";
const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
const { Scene } = await import("@babylonjs/core/scene.js");
const { MeshBuilder } = await import("@babylonjs/core/Meshes/meshBuilder.js");
const { TransformNode } = await import("@babylonjs/core/Meshes/transformNode.js");
const { FreeCamera } = await import("@babylonjs/core/Cameras/freeCamera.js");
const { Vector3, Matrix } = await import("@babylonjs/core/Maths/math.vector.js");
const { Color3 } = await import("@babylonjs/core/Maths/math.color.js");
const { ClickableGlow } = await import("@/babylon/clickableGlow");
const { PickHandler } = await import("@/babylon/PickHandler");
const { accessSubject, admits } = await import("@/auth/deviceAccess");
const { storeLookSource } = await import("@/utils/deviceActivity");

const CURTAIN = "cover.room_curtain", AC = "climate.room_ac", CAM = "camera.room_cam", PUMP = "switch.room_pump";
const LOCK = "lock.upstairs_door";
const entityMap = Object.fromEntries([
  [CURTAIN, "cover"], [AC, "climate"], [CAM, "camera"], [PUMP, "switch"], [LOCK, "lock"],
].map(([entityId, type]) => [entityId, { entityId, type }]));
const entities = Object.fromEntries(Object.keys(entityMap).map((id) => [id, { entity_id: id, state: "off", attributes: {} }]));
const marks = { isCritical: () => false, isHidden: () => false, hasFault: () => false, partsOf: () => [] };

// The map's config, as EntityVisuals holds it (each edit a new object), and its admitted: the profile rule.
let config = { highlightInteractive: false, entityMap, meshBindings: {}, deniedTypes: [], hiddenCategories: [] };
const edit = (patch) => { config = { ...config, ...patch }; glow.setConfig(config); };
const looks = storeLookSource(entities, { entityMap, ...marks });
const admitted = (id, type) => admits(config, id, accessSubject(id, looks, { type }));

const scene = new Scene(new NullEngine());
const camera = new FreeCamera("eye", new Vector3(0, 40, 0.01), scene);
camera.setTarget(Vector3.Zero());
scene.activeCamera = camera;
function box(name, x, z, floor, parent = null) {
  const m = MeshBuilder.CreateBox(name, { size: 1 }, scene);
  m.position.set(x, floor === 2 ? 3 : 0, z);
  if (parent) m.parent = parent; else m.metadata = { floorIndex: floor };
  m.computeWorldMatrix(true);
  return m;
}
// Ground floor: a curtain authored as two poses at one place, an AC unit, a camera, a pump whose GLB node carries the
// name and whose body mesh does not, a wall. Upper floor: a door lock (hidden while the ground floor is looked at).
const open = box(`${CURTAIN}__open`, -6, 0, 1), closed = box(`${CURTAIN}__closed`, -6, 0, 1);
closed.isVisible = false;
const ac = box(AC, -2, 0, 1), cam = box(CAM, 2, 0, 1), wall = box("wall_shell", 6, 0, 1);
const pumpNode = new TransformNode(PUMP, scene);
pumpNode.metadata = { floorIndex: 1 };
const pump = box("pump_body", 0, 5, 1, pumpNode);
const lock = box(LOCK, 0, -5, 2);
lock.setEnabled(false);
const meshes = [open, closed, ac, cam, wall, pump, lock];

const glow = new ClickableGlow(config, admitted);
glow.setMeshes(meshes);
// The PickHandler, asking the glow's own rule (EntityVisuals.tapTarget / deviceOf pass straight to it).
let tapped = null;
const pick = new PickHandler(scene, (id) => { tapped = id; }, glow);
pick.indexInteractiveMeshes(meshes);

/** What a tap on the middle of this object opens, through the real raycast. */
function tapOn(m) {
  scene.render();
  const w = scene.getEngine().getRenderWidth(), h = scene.getEngine().getRenderHeight();
  const p = Vector3.Project(m.getBoundingInfo().boundingBox.centerWorld, Matrix.Identity(),
    scene.getTransformMatrix(), camera.viewport.toGlobal(w, h));
  tapped = null;
  pick.pickAtScreen(p.x, p.y);
  return tapped;
}
const glowing = () => meshes.filter((m) => glow.glowing().has(m)).map((m) => m.name).sort();
/** Every object drawn on the floor looked at glows exactly when a tap on it opens its device; every glowing object
 *  answers a tap. */
function sameAsTaps(what, floor) {
  const drawn = meshes.filter((m) => m.isEnabled() && m.isVisible && (m.metadata ?? m.parent.metadata).floorIndex === floor);
  const opens = drawn.filter((m) => tapOn(m) !== null).map((m) => m.name).sort();
  ck(`${what}: the objects that glow are exactly the ones a tap opens on this floor`, glowing().join() === opens.join(),
    { glowing: glowing(), opens });
  ck(`${what}: every object that glows answers a tap`, meshes.filter((m) => glow.glowing().has(m)).every((m) => tapOn(m)));
}
const isBlue = (m) => m.renderOverlay && m.renderOutline && m.overlayColor.equals(new Color3(0.25, 0.55, 1.0))
  && m.overlayAlpha === 0.3 && Math.abs(m.outlineWidth - 0.04) < 1e-9;
const isBare = (m) => !m.renderOverlay && !m.renderOutline;

console.log("\n  Clickable Glow off:");
ck("nothing glows", meshes.every(isBare) && glowing().length === 0, glowing());
ck("a tap still opens a device", tapOn(open) === CURTAIN);

console.log("\n  Clickable Glow on:");
edit({ highlightInteractive: true });
ck("the shown curtain pose, the AC unit (off), the camera and the pump's body glow blue, the wall does not",
  glowing().join() === [AC, CAM, `${CURTAIN}__open`, "pump_body"].sort().join() && [open, ac, cam, pump].every(isBlue)
  && isBare(wall) && isBare(closed), glowing());
ck("the upper floor's lock, not drawn, does not glow", isBare(lock));
sameAsTaps("on load", 1);

console.log("\n  the curtain moves after load:");
const poses = new Map([["open", [open]], ["closed", [closed]]]);
ck("the glow swaps the poses", glow.showPose(poses, "closed") && closed.isVisible && !open.isVisible);
ck("its new pose glows, the hidden one no longer does", isBlue(closed) && isBare(open), glowing());
ck("the same pose again changes nothing", !glow.showPose(poses, "closed") && isBlue(closed));
ck("a tap on it opens the curtain", tapOn(closed) === CURTAIN);
sameAsTaps("after a pose swap", 1);

console.log("\n  the AC unit:");
const red = new Color3(0.9, 0.2, 0.2);
glow.setStatusOutline(ac, red);
ck("running: its red outline only, never the blue", glow.look(ac) === "status" && ac.overlayColor.equals(red)
  && ac.outlineColor.equals(red) && ac.overlayAlpha === 0.55 && ac.renderOverlay && ac.renderOutline);
glow.judge();
ck("a re-judge keeps it red", glow.look(ac) === "status" && ac.overlayColor.equals(red));
sameAsTaps("with the AC running", 1);
glow.setStatusOutline(ac, null);
ck("off again: blue", glow.look(ac) === "blue" && isBlue(ac));
edit({ highlightInteractive: false });
glow.setStatusOutline(ac, red);
ck("running with Clickable Glow off: its red outline", glow.look(ac) === "status" && ac.renderOverlay);
glow.setStatusOutline(ac, null);
ck("stopped with Clickable Glow off: nothing", isBare(ac));
edit({ highlightInteractive: true });

console.log("\n  the floor changes:");
lock.setEnabled(true);
glow.setFloor(2);
ck("the upper floor's lock glows, the ground floor's devices below it do not", glowing().join() === LOCK && isBlue(lock)
  && [closed, ac, cam, pump].every(isBare), glowing());
ck("a ground-floor device seen from the upper floor (drawn: floors are cumulative) still answers a tap",
  tapOn(cam) === CAM && tapOn(closed) === CURTAIN);
sameAsTaps("on the upper floor", 2);
lock.setEnabled(false);
glow.setFloor(1);
ck("back on the ground floor: its devices glow again", isBlue(closed) && isBlue(cam) && isBare(lock));

console.log("\n  the profile and the family filter:");
edit({ deniedTypes: ["camera"] });
ck("a kind the profile may not see does not glow", isBare(cam) && !glow.glowing().has(cam));
ck("nor does it answer a tap", tapOn(cam) === null);
sameAsTaps("with cameras denied", 1);
edit({ deniedTypes: [] });
ck("a profile that may see it: it glows again", isBlue(cam));
edit({ hiddenCategories: ["comfort"] });
ck("a family switched off in the bar (the curtain and the AC are comfort): they do not glow",
  isBare(closed) && isBare(ac) && isBlue(cam), glowing());
sameAsTaps("with comfort hidden", 1);
edit({ hiddenCategories: [] });

console.log("\n  a villa picture is taken:");
glow.setStatusOutline(ac, red);
glow.suspend(true);
ck("every outline is off while it is taken", meshes.every(isBare));
glow.showPose(poses, "open");
ck("a curtain moving meanwhile paints nothing", meshes.every(isBare));
glow.suspend(false);
ck("after: the glow as judged meanwhile (the curtain's new pose), the AC red", isBlue(open) && isBare(closed)
  && glow.look(ac) === "status" && ac.overlayColor.equals(red));
glow.setStatusOutline(ac, null);

console.log("\n  a re-index:");
glow.setMeshes([open, closed, wall]);
ck("an object no longer in the model loses its glow", isBare(ac) && isBare(cam) && isBare(pump) && isBlue(open));

console.log("\n  Clickable Glow off again:");
edit({ highlightInteractive: false });
ck("every glow goes out", meshes.every(isBare) && glow.glowing().size === 0);

done("✅ clickable glow: judged in one place, again at every change; what glows is what a tap opens");
