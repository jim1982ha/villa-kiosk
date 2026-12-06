// The Rooms ring (owner, 2026-12-06: "long press on the Room button itself, presenting first 1F / 2F sub-menu, then
// the rooms themselves"; hud/roomDial): which floors it offers, where its chips go on a phone and the wall tablet, and
// what lifting the finger, a tap or a key does there, driven by value.
import { ck, done } from "../consistency/check.mjs";
const {
  ringFloors, openRoomRing, ringFloorItems, ringRoomItems, ringRelease, ringOver, ringKey,
} = await import("@/components/hud/roomDial");

const room = (name, floor) => ({ name, floor, position: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 } });
const points = [room("<b>", 1), room("<a>", 1), room("<c>", 2)];
const tablet = { width: 1280, height: 800 }, phone = { width: 390, height: 760 };
const button = { right: 64, top: 300, height: 48 };

console.log("  the floors it offers");
ck("with a 3D view: the left column's floor buttons", JSON.stringify(ringFloors(true, [1, 2, 3], points)) === "[1,2,3]");
ck("on the villa pictures (no floor buttons): the floors the rooms are on",
   JSON.stringify(ringFloors(false, [1], points)) === "[1,2]");

console.log("\n  where its chips go");
{
  const ring = openRoomRing([1, 2], points, button, tablet);
  {
    // owner, 2026-12-06: the 1F/2F chips at the Rooms button's height, even when the rooms' arc must sit lower to fit
    const high = { ...button, top: 120 };
    const r = openRoomRing([1, 2], points, high, tablet);
    const ys = ringFloorItems(r, null).map((i) => i.y);
    const mid = high.top + high.height / 2;
    ck("the floors sit level with the Rooms button", Math.abs((ys[0] + ys[ys.length - 1]) / 2 - mid) < 1, { ys, mid });
  }
  const floors = ringFloorItems(ring, null);
  ck("the floors sit right of the Rooms button, 1F above 2F",
     floors.every((f) => f.x > button.right) && floors[0].label === "1F" && floors[0].y < floors[1].y);
  ck("no floor is lit before the finger reaches one", floors.every((f) => !f.active));
  ck("the floor whose rooms show is lit", ringFloorItems(ring, 2).find((f) => f.floor === 2).active);
  const { items, listAt } = ringRoomItems(points, 1, ring, tablet);
  ck("on the tablet a floor's rooms are an arc, alphabetical, outside the floors",
     listAt === null && items.map((i) => i.label).join() === "<a>,<b>"
     && items.every((i) => i.x > Math.max(...floors.map((f) => f.x))));
  const many = Array.from({ length: 17 }, (_, i) => room(`<room ${String(i).padStart(2, "0")}>`, 1));
  const phoneRing = openRoomRing([1], many, button, phone);
  const onPhone = ringRoomItems(many, 1, phoneRing, phone);
  ck("17 rooms on a phone held upright: one column, right of the floor chips",
     onPhone.listAt !== null && onPhone.listAt > Math.max(...ringFloorItems(phoneRing, null).map((f) => f.x)));
}

console.log("\n  lifting the finger after the hold");
const lift = (item, extra = {}) => ringRelease({ item, opening: true, onButton: false, open: 1, keyed: false, ...extra });
ck("on a room: that room, as the Rooms picker chooses it",
   JSON.stringify(lift({ kind: "room", floor: 1, label: "<a>" })) === JSON.stringify({ do: "room", floor: 1, name: "<a>" }));
ck("on a floor: that floor, as its button does",
   JSON.stringify(lift({ kind: "floor", floor: 2, label: "2F" })) === JSON.stringify({ do: "floor", floor: 2 }));
ck("anywhere else: the ring closes", lift(null).do === "close");
ck("on Rooms itself, never slid: the ring stays for a tap", lift(null, { onButton: true }).do === "stay");

console.log("\n  a tap on the standing ring");
const tap = (item, extra = {}) => ringRelease({ item, opening: false, onButton: false, open: null, keyed: false, ...extra });
ck("on a floor: its rooms show",
   JSON.stringify(tap({ kind: "floor", floor: 2, label: "2F" })) === JSON.stringify({ do: "show", floor: 2 }));
ck("on the floor already showing its rooms: that floor", tap({ kind: "floor", floor: 2, label: "2F" }, { open: 2 }).do === "floor");
ck("Enter on a floor: that floor", tap({ kind: "floor", floor: 2, label: "2F" }, { keyed: true }).do === "floor");
ck("on a room: that room", tap({ kind: "room", floor: 2, label: "<c>" }).do === "room");
ck("outside: the ring closes", tap(null).do === "close");

console.log("\n  sliding the finger");
ck("onto a floor: its rooms show", ringOver({ kind: "floor", floor: 2 }, 1) === 2);
ck("from a floor onto its rooms: they stay", ringOver({ kind: "room", floor: 2 }, 2) === 2 && ringOver(null, 2) === 2);

console.log("\n  the keys");
const roomsOf = (f) => points.filter((p) => p.floor === f).map((p) => p.name).sort();
const key = (k, at) => ringKey(k, at, [1, 2], roomsOf);
ck("Down from the first floor: the next floor, its rooms showing",
   JSON.stringify(key("ArrowDown", null)) === JSON.stringify({ at: { kind: "floor", floor: 2 }, open: 2 }));
ck("Up on the first floor stays there", key("ArrowUp", { kind: "floor", floor: 1 }).at.floor === 1);
ck("Right: into that floor's first room",
   JSON.stringify(key("ArrowRight", { kind: "floor", floor: 1 }).at) === JSON.stringify({ kind: "room", floor: 1, name: "<a>" }));
ck("Down among the rooms: the next room", key("ArrowDown", { kind: "room", floor: 1, name: "<a>" }).at.name === "<b>");
ck("Left or Escape on a room: back to its floor", ["ArrowLeft", "Escape"].every((k) =>
   JSON.stringify(key(k, { kind: "room", floor: 1, name: "<b>" }).at) === JSON.stringify({ kind: "floor", floor: 1 })));
ck("Escape on a floor: the ring closes", key("Escape", { kind: "floor", floor: 2 }) === "close");
ck("Enter is the chip's own (not the ring's key)", key("Enter", { kind: "floor", floor: 1 }) === null);

done("✅ the Rooms ring offers the floors, then their rooms, and does what the floor or the picker does");
