// THE VISITOR LANDS ON THE ROOM'S FLOOR, NEVER IN OR ON A PIECE OF FURNITURE (owner, 2026-12-24: "when switching from
// overview to FPS mode, make sure the virtual visitor always lands at ground floor of the room floor, so that it
// doesn't pop up on a 3D asset that could be in the middle point of the room"; then on 2.496.1096: "i am still landing
// on some 3D assets (ie: bedroom 3, i land on the bed)"). The villa's model fuses its furniture into its structure
// meshes, so a bed is "building": the landing walked up onto it (a surface within a step of the floor) and a
// furniture-only ray never saw it. Now a person lands at the plan room's floor, the body's height above it empty of
// anything, else at the nearest such spot of the same room — with few rays (each crosses the whole villa on a device).
//
// walkerSpawn's own functions over a small room handed in through its ports (SpawnWorld): the villa's rays are the
// app's; here a room 10 m x 1.6 m. Nothing here is a real villa's.
import { ck, done } from "../consistency/check.mjs";
const { roomSpawn, pickSpawn, groundUnder } = await import("@/babylon/walkerSpawn");

const EYE = 1.6;
const room = { name: "Living", floorY: 0, pts: [[-5, -0.8], [5, -0.8], [5, 0.8], [-5, 0.8]] };
const inside = (x, z) => x > -5 && x < 5 && z > -0.8 && z < 0.8;
/** The room, its floor at 0, a ceiling at 2.6, and the pieces in it ({x0, x1, z0, z1, top, name}), fused into the
 *  building as in the villa's model: the building's own rays see them, and walking up a step stands on a low one. */
function world(pieces) {
  const piece = (x, z) => pieces.find((p) => x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1);
  const w = {
    rays: 0,
    eyeHeight: EYE,
    floorAt: () => 0,
    castUp: (x, y, z, len) => {
      w.rays++;
      if (!inside(x, z)) return { y, mesh: "Wall" };
      const p = piece(x, z);
      if (p && y < p.top) return { y: y + len >= p.top ? p.top : y, mesh: `Structure_${p.name}` };
      return 2.6 - y <= len ? { y: 2.6, mesh: "Ceiling" } : null;
    },
    stairwellAt: () => null,
    groundRooms: () => [room],
    openestFacing: (x, y, z) => ({ x: x + 1, y, z }),
    planRoom: (x, z) => (inside(x, z) ? room : null),
    bodyUp: (x, y, z, len) => w.castUp(x, y, z, len),
  };
  return w;
}
const beside = (p, half) => Math.abs(p.x) >= half + 0.3 || Math.abs(p.z) >= 1.1;
const onFloor = (p) => Math.abs(p.y - EYE) < 1e-6;
const bed = { x0: -1, x1: 1, z0: -0.8, z1: 0.8, top: 0.5, name: "bed" };
const picked = { name: "Living", floor: 1, position: { x: 0, y: -9, z: 0 }, target: { x: 1, y: 1.6, z: 0 } };

// the middle of the room is a bed, fused into the building (the bedroom 3 case)
let w = world([bed]);
let s = roomSpawn(w, picked);
ck("a bed in the middle: the visitor stands on the room's floor, at eye height over it, not on the bed", onFloor(s.position), s.position);
ck("  ...beside the bed, a body's width clear of it", beside(s.position, 1), s.position);
ck("  ...in the same room", inside(s.position.x, s.position.z), s.position);
ck(`  ...found with few rays (each crosses the whole villa on a device): ${w.rays}`, w.rays <= 40, w.rays);

// nothing in the middle: exactly where it was asked, as before
s = roomSpawn(world([]), picked);
ck("nothing in the middle: the visitor lands exactly there, on the floor", s.position.x === 0 && s.position.z === 0 && onFloor(s.position), s.position);

// the default landing (no room picked) follows the same rule
s = pickSpawn(world([bed]), [picked], () => null);
ck("the default landing: beside the bed too, on the floor", beside(s.position, 1) && onFloor(s.position) && inside(s.position.x, s.position.z), s.position);

// nothing clear within reach (something tall over the whole room): the landing as it was, never another place
const bench = { x0: -6, x1: 6, z0: -1, z1: 1, top: 2.0, name: "bench" };
s = roomSpawn(world([bench]), picked);
ck("nothing clear within reach: the picked room's spot as before", s.position.x === 0 && s.position.z === 0, s.position);

// reach: 1.8 m around the asked spot
s = roomSpawn(world([{ ...bed, x0: -1.4, x1: 1.4 }]), picked);
ck("a clear spot 1.8 m away: taken", beside(s.position, 1.4) && Math.hypot(s.position.x, s.position.z) <= 1.81 && onFloor(s.position), s.position);
s = roomSpawn(world([{ ...bed, x0: -2.2, x1: 2.2 }]), picked);
ck("  ...the nearest clear spot farther than that: not taken, the asked spot as before", s.position.x === 0 && s.position.z === 0, s.position);

// asked in no room of the plan (outside, a terrace it does not name): never moved, a ring could step out of an opening
w = world([bed]); w.planRoom = () => null;
s = roomSpawn(w, picked);
ck("a spot in no room of the plan: not moved", s.position.x === 0 && s.position.z === 0, s.position);

// two rooms of the same name are two rooms: a spot of the other one is not this one's
w = world([bed]);
const A = { name: "Bedroom", floorY: 0 }, B = { name: "Bedroom", floorY: 0 };
w.planRoom = (x, z) => (inside(x, z) ? (x < 1.5 ? A : B) : null);
s = roomSpawn(w, picked);
ck("two rooms with one name: the visitor stays in the asked one", s.position.x < 1.5 && beside(s.position, 1), s.position);

// the worst case for rays: every spot fails only at its last edge point (along a wall): a landing stays under budget
w = world([bed]);
const bodyRay = w.bodyUp;
let nth = 0;   // each spot: its middle and three edge points clear, the fifth ray blocked
let looks = 0;
w.bodyUp = (x, y, z, len) => { w.rays++; looks++; return ++nth % 5 === 0 ? { y, mesh: "edge" } : null; };
w.rays = 0;
s = roomSpawn(w, picked);
ck(`the worst case for rays (spots failing at their edge): ${looks} looking for a spot, never more than 40`, looks <= 40, looks);
ck(`  ...then the landing as before: ${w.rays} rays in all, under a second on a device (50)`, w.rays <= 50, w.rays);
w.bodyUp = bodyRay;

// the room's floor is the plan's: a raised room stands on its own floor
w = world([]); const raised = { ...room, floorY: 0.4 }; w.planRoom = (x, z) => (inside(x, z) ? raised : null);
s = roomSpawn(w, picked);
ck("a raised room: the visitor stands on its floor (0.4 m), at eye height over it", Math.abs(s.position.y - (0.4 + EYE)) < 1e-6, s.position);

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

done("✅ the visitor lands on the room's floor, clear of everything standing on it");
