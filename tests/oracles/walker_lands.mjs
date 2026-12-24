// THE VISITOR LANDS ON THE ROOM'S FLOOR, NEVER IN A PIECE OF FURNITURE (owner, 2026-12-24: "when switching from
// overview to FPS mode, make sure the virtual visitor always lands at ground floor of the room floor, so that it
// doesn't pop up on a 3D asset that could be in the middle point of the room"). The landing tested only the building
// (floor, walls, ceilings, the stairwell): furniture does not collide, so a room whose middle holds a sofa or a bed put
// the visitor inside it, and the floor follower then stood them on its seat. Now the spot must also be clear of any
// piece in the body's height, else the nearest clear spot of the same room, on its floor.
//
// walkerSpawn's own functions over a small room handed in through its ports (SpawnWorld): the villa's rays are the
// app's; here a room 10 m x 1.6 m with a sofa in its middle. Nothing here is a real villa's.
import { ck, done } from "../consistency/check.mjs";
const { roomSpawn, pickSpawn, groundUnder } = await import("@/babylon/walkerSpawn");

const EYE = 1.6;
const room = { name: "Living", pts: [[-5, -0.8], [5, -0.8], [5, 0.8], [-5, 0.8]] };
const inside = (x, z) => x > -5 && x < 5 && z > -0.8 && z < 0.8;
/** The room, its floor at 0, a ceiling at 2.6, and the pieces in it ({x0, x1, z0, z1, top, name}). */
function world(pieces) {
  const piece = (x, z) => pieces.find((p) => x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1);
  return {
    eyeHeight: EYE,
    floorAt: () => 0,
    // the building only: the ceiling, and outside the room the wall
    castUp: (x, y, z, len) => (!inside(x, z) ? { y, mesh: "Wall" } : 2.6 - y <= len ? { y: 2.6, mesh: "Ceiling" } : null),
    stairwellAt: () => null,
    groundRooms: () => [room],
    openestFacing: (x, y, z) => ({ x: x + 1, y, z }),
    // any piece of furniture over (x, z) from y up `len`: its name
    assetUp: (x, y, z, len) => { const p = piece(x, z); return p && p.top > y && y + len > 0 ? { y: Math.max(y, 0), mesh: p.name } : null; },
    roomAt: (x, floorY, z) => (inside(x, z) ? room.name : null),
  };
}
const sofa = { x0: -1, x1: 1, z0: -0.8, z1: 0.8, top: 0.45, name: "sofa" };
const picked = { name: "Living", floor: 1, position: { x: 0, y: -9, z: 0 }, target: { x: 1, y: 1.6, z: 0 } };

// the middle of the room is the sofa
let s = roomSpawn(world([sofa]), picked);
const { x, y, z } = s.position;
ck("a sofa in the middle: the visitor stands on the floor, at eye height over it", Math.abs(y - EYE) < 1e-6, s.position);
ck("  ...beside the sofa, not in it (a body's width clear of it)", Math.abs(x) >= 1.3 || Math.abs(z) >= 1.1, s.position);
ck("  ...in the same room", inside(x, z), s.position);
ck("  ...close to where it was asked (within 2 m)", Math.hypot(x, z) <= 2, s.position);

// nothing in the middle: exactly where it was asked, as before
s = roomSpawn(world([]), picked);
ck("nothing in the middle: the visitor lands exactly there, on the floor",
  s.position.x === 0 && s.position.z === 0 && Math.abs(s.position.y - EYE) < 1e-6, s.position);

// the default landing (no room picked) follows the same rule
s = pickSpawn(world([sofa]), [picked], () => null);
ck("the default landing: beside the sofa too, on the floor",
  (Math.abs(s.position.x) >= 1.3 || Math.abs(s.position.z) >= 1.1) && Math.abs(s.position.y - EYE) < 1e-6 && inside(s.position.x, s.position.z),
  s.position);

// nothing clear within reach (the whole room is furniture): as before, where it was asked — never another place
const wall = { x0: -6, x1: 6, z0: -1, z1: 1, top: 0.4, name: "low bench everywhere" };
s = roomSpawn(world([wall]), picked);
ck("nothing clear within reach: the picked room's spot as before, on its floor",
  s.position.x === 0 && s.position.z === 0 && Math.abs(s.position.y - EYE) < 1e-6, s.position);
s = pickSpawn(world([wall]), [picked], () => ({ name: "Stairs", floor: 1, position: { x: 4, y: 0, z: 0 }, target: { x: 0, y: 1.6, z: 0 } }));
ck("  ...and the default landing keeps its room's spot, on its floor, not the stairs",
  s.name === "Living" && s.position.x === 0 && Math.abs(s.position.y - EYE) < 1e-6, s);

// a clear spot only beyond reach (3 m): not taken
const long = { x0: -3.5, x1: 3.5, z0: -0.8, z1: 0.8, top: 0.45, name: "long sofa" };
s = roomSpawn(world([long]), picked);
ck("the nearest clear spot past 3 m: not taken, the asked spot as before", s.position.x === 0 && s.position.z === 0, s.position);
const near = { x0: -2.6, x1: 2.6, z0: -0.8, z1: 0.8, top: 0.45, name: "sofa" };
s = roomSpawn(world([near]), picked);
ck("  ...within 3 m: taken", Math.abs(s.position.x) >= 2.9 && Math.abs(s.position.x) <= 3.01 && inside(s.position.x, s.position.z), s.position);

// asked in no room (outside, a terrace the plan does not name): never moved, it could walk out through an opening
const outW = world([sofa]); outW.roomAt = () => null;
s = roomSpawn(outW, picked);
ck("a spot in no room of the plan: not moved", s.position.x === 0 && s.position.z === 0, s.position);

// two rooms of the same name are two rooms: a spot of the other one is not this one's
const twins = world([sofa]);
const A = { name: "Bedroom" }, B = { name: "Bedroom" };
twins.roomAt = (x, f, z) => (inside(x, z) ? (x < 1.5 ? A : B) : null);
s = roomSpawn(twins, picked);
ck("two rooms with one name: the visitor stays in the asked one", s.position.x < 1.5, s.position);

// ⚠️ UNDER A ROOF THAT IS PART OF THE BUILDING (owner, 2026-12-24: "when i click to enter the Outdoor Terrace room,
// the persona still land on the bamboo roof"): the last step of every landing stood the walker on the first surface
// of the building found from 20 m ABOVE, the terrace's pergola. Now from the feet down; from above only when nothing
// is under the feet (an eye that is not yet near any floor).
const pergola = (fromY) => (fromY > 2.6 ? 2.6 : fromY >= 0 ? 0 : null);   // the first surface below fromY
ck("on the terrace, eye 1.6 m over the ground: stands on the ground, not on the pergola at 2.6 m",
  groundUnder(1.6, EYE, pergola) === 0, groundUnder(1.6, EYE, pergola));
ck("an eye far below every floor (not placed yet): the floor found from above, as before",
  groundUnder(-5, EYE, pergola) === 2.6, groundUnder(-5, EYE, pergola));
ck("nothing anywhere: none", groundUnder(1.6, EYE, () => null) === null);

done("✅ the visitor lands on the room's floor, clear of its furniture");
