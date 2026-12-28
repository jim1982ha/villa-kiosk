// tests/oracles/ray_positions.mjs
// A tap, the floor ray, a badge's view line and a walker's collision answer exactly as Babylon's own tests did, and no
// longer leave a kept object per corner of the shape they touched (babylon/rayPositions). Owner, 2026-12-07: the page
// climbed from about 240 MB to 350 MB over a night, one Vector3 per corner of every shape a ray had touched.
// On Babylon's NullEngine: the same shapes and rays answered by Babylon's stock code first, then by VESTA's.
import { ck, done } from "../consistency/check.mjs";
const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
const { Scene } = await import("@babylonjs/core/scene.js");
const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");
const { Ray } = await import("@babylonjs/core/Culling/ray.js");
const { MeshBuilder } = await import("@babylonjs/core/Meshes/meshBuilder.js");
const { StandardMaterial } = await import("@babylonjs/core/Materials/standardMaterial.js");
await import("@babylonjs/core/Collisions/collisionCoordinator.js");
const { installTypedRayPositions } = await import("@/babylon/rayPositions");

/** A floor of many triangles, a wall, and a box on the floor: the kinds of shape the villa's rays meet. */
function world() {
  const scene = new Scene(new NullEngine());
  scene.collisionsEnabled = true;
  const mat = new StandardMaterial("m", scene);
  const floor = MeshBuilder.CreateGround("floor", { width: 20, height: 20, subdivisions: 40 }, scene);
  const wall = MeshBuilder.CreateBox("wall", { width: 0.2, height: 3, depth: 10 }, scene);
  wall.position.set(3, 1.5, 0);
  const table = MeshBuilder.CreateBox("table", { size: 1 }, scene);
  table.position.set(-2, 0.5, 1);
  const lines = MeshBuilder.CreateLines("rail", { points: [new Vector3(-5, 1, -5), new Vector3(5, 1, -5)] }, scene);
  for (const m of [floor, wall, table]) { m.material = mat; m.checkCollisions = true; m.computeWorldMatrix(true); }
  lines.intersectionThreshold = 0.1;
  const walker = MeshBuilder.CreateSphere("walker", { diameter: 0.5 }, scene);
  walker.position.set(0, 1, 0);
  walker.ellipsoid = new Vector3(0.25, 0.25, 0.25);
  walker.computeWorldMatrix(true);
  scene.render = () => {};
  return { scene, floor, wall, table, lines, walker };
}

const RAYS = [
  ["a tap from above onto the floor", new Vector3(1.3, 10, -2.7), new Vector3(0, -1, 0)],
  ["a floor ray under the walker", new Vector3(-7.1, 1.6, 4.2), new Vector3(0, -1, 0)],
  ["a view line that meets the wall", new Vector3(0, 1.5, 0.3), new Vector3(1, 0.05, 0.02)],
  ["a tap on the table's top", new Vector3(-2.2, 5, 1.1), new Vector3(0.01, -1, 0)],
  ["a ray that misses everything", new Vector3(0, 5, 0), new Vector3(0, 1, 0)],
  ["a pick on the rail line", new Vector3(0, 5, -5), new Vector3(0, -1, 0)],
];

/** Every answer the app reads: what a ray hit, where, which face; a walk into the wall; whether corners were kept. */
function answers() {
  const w = world();
  const out = {};
  for (const [name, origin, dir] of RAYS) {
    const ray = new Ray(origin, dir.normalize(), 100);
    const pick = w.scene.pickWithRay(ray, (m) => m !== w.walker);
    const meshHit = ray.intersectsMesh(w.wall, false);
    const fast = w.scene.pickWithRay(ray, (m) => m !== w.walker, true);
    const lineHit = ray.intersectsMesh(w.lines, false);
    out[name] = {
      mesh: pick?.pickedMesh?.name ?? null, d: pick?.hit ? +pick.distance.toFixed(5) : null, face: pick?.faceId ?? -1,
      p: pick?.pickedPoint ? pick.pickedPoint.asArray().map((v) => +v.toFixed(5)) : null,
      wall: meshHit.hit ? +meshHit.distance.toFixed(5) : null, fast: fast?.pickedMesh?.name ?? null,
      line: lineHit.hit ? +lineHit.distance.toFixed(4) : null,
    };
  }
  // the walker walks 5 m towards the wall: it stops in front of it
  w.walker.moveWithCollisions(new Vector3(5, 0, 0));
  out.walk = +w.walker.position.x.toFixed(4);
  // a walk into the table, then along the floor
  w.walker.position.set(-4, 0.5, 1); w.walker.computeWorldMatrix(true);
  w.walker.moveWithCollisions(new Vector3(3, 0, 0));
  out.walkTable = +w.walker.position.x.toFixed(4);
  // a large shape (a knot of 16,000 triangles, the kind read run by run): 400 rays from every side, each one's nearest
  // hit, its face, and whether anything is in the way at all
  const knot = MeshBuilder.CreateTorusKnot("knot", { radius: 2, tube: 0.5, radialSegments: 256, tubularSegments: 32 }, w.scene);
  knot.position.set(0, 6, 0); knot.rotation.set(0.3, 0.7, 0.1); knot.scaling.set(1.5, 1, 0.8); knot.computeWorldMatrix(true);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const many = () => {
    const list = [];
    for (let i = 0; i < 400; i++) {
      const from = new Vector3(rnd() * 8, 6 + rnd() * 8, rnd() * 8);
      const axis = i % 4 === 0 ? new Vector3(0, -1, 0) : i % 4 === 1 ? new Vector3(1, 0, 0) : null;   // straight down, straight along, or towards the knot
      const dir = axis ?? new Vector3(rnd() * 2, 6 + rnd() * 2, rnd() * 2).subtract(from);
      const ray = new Ray(from, dir.normalize(), 40);
      const near = ray.intersectsMesh(knot, false), any = ray.intersectsMesh(knot, true);
      list.push([near.hit ? near.faceId : -1, near.hit ? +near.distance.toFixed(6) : null, any.hit, any.hit ? any.faceId : -1]);
    }
    return list;
  };
  out.knot = many();
  out.knotHits = out.knot.filter((k) => k[0] >= 0).length;
  // its corners replaced (a new list, moved 3 m up): the rays answer for the new corners
  const moved = knot.getVerticesData("position").map((v, i) => (i % 3 === 1 ? v + 3 : v));
  knot.setVerticesData("position", moved, false);
  knot.refreshBoundingInfo();
  seed = 12345;
  out.knotMoved = many();
  // ...and a shape whose corners are rewritten in place (the light strips): the next ray reads the new ones
  const sheet = MeshBuilder.CreateGround("sheet", { width: 4, height: 4, subdivisions: 30, updatable: true }, w.scene);
  sheet.position.y = 20; sheet.computeWorldMatrix(true);
  const down = () => { const h = new Ray(new Vector3(0.3, 30, 0.2), new Vector3(0, -1, 0), 100).intersectsMesh(sheet, false); return h.hit ? +h.distance.toFixed(5) : null; };
  const before = down();
  const corners = sheet.getVerticesData("position");
  for (let i = 1; i < corners.length; i += 3) corners[i] += 2;
  sheet.updateVerticesData("position", corners);
  sheet.refreshBoundingInfo();
  out.sheet = [before, down()];
  // ── walks among walls of every kind (owner, 2026-12-28): 3,000 steps, the walker as VESTA's camera is (0.3 m wide, taller
  // than wide), each step's end. A knot turned and stretched, a wall that is one great piece, one mirrored (a GLB's own
  // left-handed turn), one of loose triangles, one cut in pieces, one with no material, one that opens as it is walked at.
  const walls = [];
  const big = MeshBuilder.CreateGround("big", { width: 12, height: 4, subdivisions: 60 }, w.scene); big.rotation.x = Math.PI / 2; big.position.set(0, 1, 6); walls.push(big);
  const mirror = MeshBuilder.CreateTorusKnot("mirror", { radius: 1, tube: 0.3, radialSegments: 128, tubularSegments: 16 }, w.scene); mirror.scaling.set(-1.4, 1, 1); mirror.position.set(-4, 1, -4); walls.push(mirror);
  const loose = MeshBuilder.CreateSphere("loose", { diameter: 2, segments: 12 }, w.scene); loose.convertToUnIndexedMesh(); loose.position.set(4, 1, -4); walls.push(loose);
  const cut = MeshBuilder.CreateTorusKnot("cut", { radius: 1.2, tube: 0.3, radialSegments: 128, tubularSegments: 16 }, w.scene); cut.subdivide(8); cut.position.set(4, 1, 3); walls.push(cut);
  const bare = MeshBuilder.CreateBox("bare", { size: 1.5 }, w.scene); bare.position.set(-4, 0.7, 3); bare.rotation.y = 0.6; walls.push(bare);
  const door = MeshBuilder.CreateBox("door", { width: 2, height: 3, depth: 0.1 }, w.scene); door.position.set(0, 1.5, -3); walls.push(door);
  for (const m of walls) { if (m !== bare) m.material = w.floor.material; m.checkCollisions = true; m.computeWorldMatrix(true); if (m === big || m === mirror) m.refreshBoundingInfo(); }
  w.walker.ellipsoid = new Vector3(0.3, 0.85, 0.3);
  seed = 777; const steps = []; let stopped = 0;
  for (let i = 0; i < 3000; i++) {
    if (i % 30 === 0) { w.walker.position.set(rnd() * 7, 1 + rnd() * 0.4, rnd() * 7); }
    if (i % 10 === 0) { door.rotation.y = i / 500; door.computeWorldMatrix(true); }
    w.walker.computeWorldMatrix(true);
    const go = new Vector3(rnd() * 0.6, i % 3 ? 0 : -0.1, rnd() * 0.6), from = w.walker.position.clone();
    w.walker.moveWithCollisions(go);
    if (w.walker.position.subtract(from).subtract(go).length() > 1e-6) stopped++;
    steps.push(w.walker.position.asArray(), w.walker.collider?.collidedMesh?.name ?? "");
  }
  out.steps = steps; out.stopped = stopped;
  const world3 = w.scene.meshes.reduce((n, m) => n + (m.subMeshes ?? []).reduce((k, x) => k + (x._lastColliderWorldVertices?.length ?? 0) + (x._trianglePlanes?.length ?? 0), 0), 0);
  const kept = w.scene.geometries.reduce((a, g) => a + (g._positionsCache?.length ?? 0), 0);
  const vectorLists = w.scene.geometries.filter((g) => Array.isArray(g._positions) && g._positions[0] instanceof Vector3).length;
  return { out, kept, vectorLists, world3, corners: w.scene.geometries.reduce((a, g) => a + g.getTotalVertices(), 0) };
}

const stock = answers();
installTypedRayPositions();
const typed = answers();

ck("Babylon's stock tests did keep a Vector3 per corner (what this replaces)", stock.kept > 1000, stock.kept);
for (const [name] of RAYS) {
  ck(`${name}: the same answer as Babylon's own test`, JSON.stringify(typed.out[name]) === JSON.stringify(stock.out[name]),
    { stock: stock.out[name], typed: typed.out[name] });
}
ck("a ray actually hit the floor, the wall and the rail (the comparison is not of misses)",
  typed.out[RAYS[0][0]].mesh === "floor" && typed.out[RAYS[2][0]].wall !== null && typed.out[RAYS[5][0]].line !== null, typed.out);
ck("400 rays at a shape of 16,000 triangles: each one the same face at the same distance as Babylon's own test, and the same 'something is in the way'",
  JSON.stringify(typed.out.knot) === JSON.stringify(stock.out.knot), typed.out.knot.findIndex((k, i) => JSON.stringify(k) !== JSON.stringify(stock.out.knot[i])));
ck("  ...some of them hits, some misses (the comparison is of both)", typed.out.knotHits > 100 && typed.out.knotHits < 380, typed.out.knotHits);
ck("  ...and the same again once its corners are replaced, never the answers of the old ones",
  JSON.stringify(typed.out.knotMoved) === JSON.stringify(stock.out.knotMoved) && JSON.stringify(typed.out.knotMoved) !== JSON.stringify(typed.out.knot));
ck("a shape rewritten in place is read as it now stands (2 m nearer)", JSON.stringify(typed.out.sheet) === JSON.stringify(stock.out.sheet)
  && typed.out.sheet[0] === 10 && typed.out.sheet[1] === 8, typed.out.sheet);
ck("the walker stops at the wall, where it stopped before", typed.out.walk === stock.out.walk && typed.out.walk < 3,
  { stock: stock.out.walk, typed: typed.out.walk });
ck("  ...and at the table", typed.out.walkTable === stock.out.walkTable && typed.out.walkTable < -2,
  { stock: stock.out.walkTable, typed: typed.out.walkTable });
const apart = typed.out.steps.findIndex((v, i) => JSON.stringify(v) !== JSON.stringify(stock.out.steps[i]));
ck("3,000 steps among walls of every kind: each one ends at the very same place, against the same wall, as Babylon's own",
  apart === -1, apart === -1 ? "" : [apart / 2, stock.out.steps[apart], typed.out.steps[apart]]);
ck("  ...many of them stopped or turned aside, many free (the comparison is of both)", typed.out.stopped > 600 && typed.out.stopped < 2900, typed.out.stopped);
ck("  ...and nothing of the walls is kept afterwards, where Babylon kept every corner and plane", typed.world3 === 0 && stock.world3 > 10000, [stock.world3, typed.world3]);
ck("after every ray and walk, no shape keeps a Vector3 per corner", typed.kept === 0 && typed.vectorLists === 0,
  { kept: typed.kept, lists: typed.vectorLists, corners: typed.corners });
done();
