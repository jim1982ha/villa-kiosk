// tests/oracles/pointer_picks.mjs
// A press, a release and a drag on the 3D map cast no ray at the villa; a tap and a mouse hover still find their device.
// Through Babylon's NullEngine and its real pointer handling (scene.inputManager), the real PickHandler, no GPU.
//
// The owner's report (2026-12-23): "I feel the navigation is pretty laggy in FPS mode". Babylon cast its own ray at
// the whole model on every pointer down and up (nobody read the answer), and the hover cursor cast one at every mouse
// move, a look-drag's included. After: neither; a tap casts one ray, a hover one per drawn frame.
import { ck, done } from "../consistency/check.mjs";
const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
const { Scene } = await import("@babylonjs/core/scene.js");
const { MeshBuilder } = await import("@babylonjs/core/Meshes/meshBuilder.js");
const { FreeCamera } = await import("@babylonjs/core/Cameras/freeCamera.js");
const { Vector3, Matrix } = await import("@babylonjs/core/Maths/math.vector.js");
const { PickHandler } = await import("@/babylon/PickHandler");
const { PickTimer } = await import("@/babylon/pickTimer");

const DEVICE = "switch.room_pump";

/** A scene looked at from above, a device at the middle of the picture and a wall beside it, on a canvas that keeps
 *  its cursor; Babylon's pointer handling attached as in the page. */
function villa() {
  const engine = new NullEngine();
  const w = engine.getRenderWidth(), h = engine.getRenderHeight();
  const canvas = { style: { cursor: "" }, focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }) };
  const scene = new Scene(engine);
  scene.attachControl(); // before the canvas: with no element Babylon wires no browser listener, the test sends the events
  engine._renderingCanvas = canvas;
  const camera = new FreeCamera("eye", new Vector3(0, 40, 0.01), scene);
  camera.setTarget(Vector3.Zero());
  scene.activeCamera = camera;
  const device = MeshBuilder.CreateBox(DEVICE, { size: 1 }, scene);
  const wall = MeshBuilder.CreateBox("wall_shell", { size: 1 }, scene);
  wall.position.x = 6;
  scene.render();
  const at = (m) => {
    const p = Vector3.Project(m.getBoundingInfo().boundingBox.centerWorld, Matrix.Identity(), scene.getTransformMatrix(),
      camera.viewport.toGlobal(w, h));
    return { x: p.x, y: p.y };
  };
  const timer = new PickTimer(scene);
  let id = 0;
  /** A pointer event as the browser hands it to Babylon. */
  const send = (kind, m, buttons, pointerType = "mouse") => {
    const { x, y } = at(m);
    const evt = { type: `pointer${kind}`, pointerId: 1, pointerType, button: kind === "move" ? -1 : 0, buttons,
      clientX: x, clientY: y, offsetX: x, offsetY: y, movementX: 0, movementY: 0, inputIndex: kind === "move" ? 12 : 2,
      target: canvas, timeStamp: (id += 1), preventDefault() {} };
    scene._inputManager[{ down: "_onPointerDown", up: "_onPointerUp", move: "_onPointerMove" }[kind]](evt);
  };
  return { scene, canvas, device, wall, at, timer, send };
}
const targets = { tapTarget: (n) => (n?.name === DEVICE ? { entityId: DEVICE } : null), deviceOf: (n) => (n?.name === DEVICE ? { entityId: DEVICE } : null) };

console.log("\n  a scene somebody listens to, left as Babylon has it:");
{
  const v = villa();
  v.scene.onPointerObservable.add(() => {});
  v.send("down", v.device, 1);
  ck("Babylon casts its own ray on a press (what this file guards against)", v.timer.picks === 1, v.timer.picks);
  v.send("up", v.device, 0);
  ck("and another on the release", v.timer.picks === 2, v.timer.picks);
}

console.log("\n  the map, with its tap handler:");
const v = villa();
let tapped = null;
const frames = [];
const pick = new PickHandler(v.scene, (id) => { tapped = id; }, targets, undefined, undefined, (run) => frames.push(run));
const drawFrame = () => { for (const run of frames.splice(0)) run(); };
let seen = 0;
v.scene.onPointerObservable.add(() => { seen += 1; });

v.send("down", v.device, 1);
v.send("up", v.device, 0);
ck("a press and a release cast no ray", v.timer.picks === 0, v.timer.picks);
ck("the map's listeners still hear them", seen >= 2, seen);

const p = v.at(v.device);
pick.pickAtScreen(p.x, p.y);
ck("a tap on a device opens it, with one ray", tapped === DEVICE && v.timer.picks === 1, { tapped, picks: v.timer.picks });
tapped = null;
const q = v.at(v.wall);
pick.pickAtScreen(q.x, q.y);
ck("a tap on a wall opens nothing", tapped === null);
ck("the pick timer kept the longest ray", v.timer.picks === 2 && v.timer.worstMs >= 0);
v.timer.reset();
ck("and starts again at a new window", v.timer.picks === 0 && v.timer.worstMs === 0);

console.log("\n  the mouse:");
v.send("move", v.device, 0);
v.send("move", v.device, 0);
v.send("move", v.device, 0);
ck("three moves between two frames cast no ray yet", v.timer.picks === 0 && frames.length === 1, { picks: v.timer.picks, queued: frames.length });
drawFrame();
ck("the frame casts one, and the hand shows over a device", v.timer.picks === 1 && v.canvas.style.cursor === "pointer",
  { picks: v.timer.picks, cursor: v.canvas.style.cursor });
v.send("move", v.wall, 0);
drawFrame();
ck("over a wall the arrow comes back", v.canvas.style.cursor === "" && v.timer.picks === 2, v.canvas.style.cursor);
v.send("move", v.device, 0);
v.send("move", v.wall, 0);
drawFrame();
ck("the look is at the newest place", v.canvas.style.cursor === "");

v.timer.reset();
v.send("down", v.wall, 1);
v.send("move", v.device, 1);
v.send("move", v.wall, 1);
drawFrame();
ck("a drag (a button held) casts no ray at all", v.timer.picks === 0 && frames.length === 0, v.timer.picks);
ck("and the cursor stays as it was at the press", v.canvas.style.cursor === "");
v.send("up", v.wall, 0);
ck("nor does its release", v.timer.picks === 0);
v.send("move", v.device, 0);
drawFrame();
ck("released: the hover looks again", v.timer.picks === 1 && v.canvas.style.cursor === "pointer");
v.timer.reset();
v.send("move", v.wall, 0, "touch");
drawFrame();
ck("a finger has no hover", v.timer.picks === 0 && v.canvas.style.cursor === "pointer", { picks: v.timer.picks, cursor: v.canvas.style.cursor });

const w = villa();
const late = [];
new PickHandler(w.scene, () => {}, targets, undefined, () => true, (run) => late.push(run));
w.send("move", w.wall, 0);
late.splice(0).forEach((run) => run());
ck("over a badge the hand shows without a ray", w.canvas.style.cursor === "pointer" && w.timer.picks === 0);
w.send("move", w.wall, 0);
w.scene.dispose();
late.splice(0).forEach((run) => run());
ck("a look waiting when the map closes does nothing", w.timer.picks === 0);

done("✅ pointer picks: no ray on a press, a release or a drag; a tap and a hover still find their device");
