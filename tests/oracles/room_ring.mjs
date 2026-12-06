// The Rooms ring (owner, 2026-12-06: "presenting first 1F / 2F sub-menu, then the rooms themselves"; then "by default
// it shall open the carousel menu, and if the user long-presses, then the Rooms modal appears"; a floor tapped shows
// it, held lists its rooms with the villa staying on its floor; hud/roomDial): which
// floors it offers, where its chips go on a phone and the wall tablet, and what a tap or a key does there, by value.
import { ck, done } from "../consistency/check.mjs";
const {
  ringFloors, openRoomRing, ringFloorItems, ringRoomItems, ringTap, ringOpensOn, ringKey, chipBox,
} = await import("@/components/hud/roomDial");

const room = (name, floor) => ({ name, floor, position: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 } });
const points = [room("<b>", 1), room("<a>", 1), room("<c>", 2)];
const tablet = { width: 1280, height: 800 }, phone = { width: 390, height: 760 };
const button = { right: 64, top: 300, height: 48 };

console.log("  the floors it offers");
ck("with a 3D view: the model's storeys", JSON.stringify(ringFloors(true, [1, 2, 3], points)) === "[1,2,3]");
ck("on the villa pictures (every floor on screen): the floors the rooms are on",
   JSON.stringify(ringFloors(false, [1], points)) === "[1,2]");

console.log("\n  where its chips go");
{
  const ring = openRoomRing([1, 2], button, tablet);
  {
    // owner, 2026-12-06: the 1F/2F chips at the Rooms button's height, even when the rooms' arc must sit lower to fit;
    // the first level with it, so the bigger chips never reach up into the top bar
    const high = { ...button, top: 60 };
    const r = openRoomRing([1, 2], high, tablet);
    const ys = ringFloorItems(r, null, null).map((i) => i.y);
    const mid = high.top + high.height / 2;
    ck("the floors sit level with the Rooms button, the first beside it, none above it",
       Math.abs(ys[0] - mid) < 1 && ys.every((y) => y >= mid - 1), { ys, mid });
  }
  const floors = ringFloorItems(ring, null, null);
  ck("the floors sit right of the Rooms button, 1F above 2F",
     floors.every((f) => f.x > button.right) && floors[0].label === "1F" && floors[0].y < floors[1].y);
  // owner, 2026-12-06: "Make the contextual 1F / 2F buttons appear bigger": a 50px chip (the Rooms button's), each
  // centre at least a chip and a gap from the next, and clear of the Rooms button
  ck("the floor chips are a finger's size apart and clear of the Rooms button",
     floors[1].y - floors[0].y >= 50 && floors.every((f) => f.x - 25 >= button.right + 8), floors.map((f) => [f.x, f.y]));
  ck("no floor is lit on the villa pictures (every floor on screen)", floors.every((f) => !f.active));
  ck("the floor the villa shows is lit, as its button was", ringFloorItems(ring, 2, null).find((f) => f.floor === 2).active
     && !ringFloorItems(ring, 2, null).find((f) => f.floor === 1).active);
  ck("the floor whose rooms show is marked", ringFloorItems(ring, 1, 2).find((f) => f.floor === 2).open);
  ck("a villa of one floor: no floor chip", ringFloorItems(openRoomRing([1], button, tablet), 1, 1).length === 0);
  const { items, rows } = ringRoomItems(points, 1, ring, tablet);
  ck("on the tablet a floor's rooms are an arc, alphabetical, outside the floors",
     rows === null && items.map((i) => i.label).join() === "<a>,<b>"
     && items.every((i) => i.x > Math.max(...floors.map((f) => f.x))));
  const many = Array.from({ length: 17 }, (_, i) => room(`<room ${String(i).padStart(2, "0")}>`, 1));
  const phoneRing = openRoomRing([1], button, phone);
  const onPhone = ringRoomItems(many, 1, phoneRing, phone);
  ck("17 rooms on a phone held upright: in rows, right of the Rooms button",
     onPhone.rows !== null && onPhone.rows.left > button.right && onPhone.items.every((i) => i.x > button.right));
  const twoFloors = [...many, room("<up>", 2)];
  const phoneRing2 = openRoomRing([1, 2], button, phone);
  const onPhone2 = ringRoomItems(twoFloors, 1, phoneRing2, phone);
  {
    // the lines level with a floor chip start right of the chips (a line below them, beside the Rooms button)
    const chips = ringFloorItems(phoneRing2, null, null).map(chipBox);
    const level = onPhone2.items.map(chipBox).filter((p) => chips.some((c) => p.top < c.bottom && c.top < p.bottom));
    ck("...and with two floors, right of the floor chips",
       onPhone2.rows !== null && level.length > 0 && level.every((p) => p.left > Math.max(...chips.map((c) => c.right))));
  }
}

// owner, 2026-12-06: "Show the room carousel more to the right, NOT overlapping the 1F/2F buttons" (his 2F has 13
// rooms): no room pill, at its widest name, meets a floor chip, another pill or the Rooms button's column, and every
// pill is on screen, on a laptop, the wall tablet and a phone (in rows there)
{
  const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  // the Rooms button as each screen places it (the left column's first button, under the top bar; measured)
  const screens = [
    ["laptop 1440x900", { width: 1440, height: 900 }, { right: 69, top: 65, height: 38 }],
    ["laptop 1280x800", { width: 1280, height: 800 }, { right: 69, top: 65, height: 38 }],
    ["phone 390x844", { width: 390, height: 844 }, { right: 55, top: 65, height: 40 }],
  ];
  for (const n of [3, 8, 13]) {
    const lots = [room("<down>", 1), ...Array.from({ length: n }, (_, i) => room(`<a long room name ${String(i).padStart(2, "0")}>`, 2))];
    for (const [name, vp, btn] of screens) {
      const ring = openRoomRing([1, 2], btn, vp);
      const chips = ringFloorItems(ring, 1, 2).map(chipBox);
      const { items, rows } = ringRoomItems(lots, 2, ring, vp);
      const chipsRight = Math.max(...chips.map((c) => c.right));
      const pills = items.map(chipBox);
      // in rows (a phone) a line below the chips starts beside the Rooms button: the lines level with a chip are the
      // ones 12px right of them
      const level = rows ? pills.filter((p) => chips.some((c) => p.top < c.bottom && c.top < p.bottom)) : pills;
      ck(`${n} rooms, ${name}: no room pill meets a floor chip, the rooms ${rows ? "level with them " : ""}start 12px or more right of them`,
         pills.every((p) => chips.every((c) => !meet(p, c))) && Math.min(...level.map((p) => p.left)) >= chipsRight + 12,
         { chipsRight, pills: pills.map((p) => [Math.round(p.left), Math.round(p.top)]) });
      ck(`${n} rooms, ${name}: no two room pills meet`, pills.every((p, i) => pills.every((q, j) => i === j || !meet(p, q))));
      ck(`${n} rooms, ${name}: every pill on screen, right of the Rooms button, none above it (under the top bar)`,
         pills.every((p) => p.left > btn.right && p.right <= vp.width && p.top >= btn.top && p.bottom <= vp.height));
    }
  }
  const lots = Array.from({ length: 13 }, (_, i) => room(`<r${i}>`, 2));
  ck("13 rooms on a phone held upright: in rows",
     ringRoomItems(lots, 2, openRoomRing([1, 2], screens[2][2], screens[2][1]), screens[2][1]).rows !== null);
  ck("13 rooms on a laptop: an arc", ringRoomItems(lots, 2, openRoomRing([1, 2], screens[0][2], screens[0][1]), screens[0][1]).rows === null);
}

// owner, 2026-12-06: "Fix the carousel display on mobile phone, so rooms don't appear as a vertical list" (his 1F has 16
// rooms, one column of big pills running behind the bottom bar): on a phone either way up, his 16 rooms flow in lines of
// several pills, read left to right, every one on screen above the bottom bar (the summary tiles), clear of the floor
// chips, the Rooms button's column and each other
{
  const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const names = ["<bedroom 1>", "<guest bathroom>", "<kitchen>", "<laundry room>", "<living room>", "<main bathroom>",
    "<main bedroom>", "<outdoor bath>", "<outdoor>", "<outdoor terrace>", "<patio 1>", "<utility room>", "<side back>",
    "<side front>", "<staircase>", "<storage room>"];
  const sixteen = [...names.map((n) => room(n, 1)), room("<up>", 2)];
  // the Rooms button and the summary tiles' top as each phone places them (measured, the harness)
  const phones = [
    ["phone 360x780", { width: 360, height: 780, barTop: 696 }, { right: 55, top: 65, height: 40 }],
    ["phone 390x844", { width: 390, height: 844, barTop: 760 }, { right: 55, top: 65, height: 40 }],
    ["phone on its side 844x390", { width: 844, height: 390, barTop: 298 }, { right: 55, top: 65, height: 40 }],
  ];
  for (const [name, vp, btn] of phones) {
    const ring = openRoomRing([1, 2], btn, vp);
    const chips = ringFloorItems(ring, 1, 1).map(chipBox);
    const { items, rows } = ringRoomItems(sixteen, 1, ring, vp);
    const pills = items.map(chipBox);
    const lines = [...new Set(pills.map((p) => p.top))];
    const perLine = lines.map((t) => pills.filter((p) => p.top === t).length);
    ck(`16 rooms, ${name}: in rows, more than one pill on a line, fewer lines than rooms`,
       rows !== null && Math.max(...perLine) > 1 && lines.length < 16, perLine);
    ck(`16 rooms, ${name}: read left to right, line by line (the keys' order)`,
       pills.every((p, i) => i === 0 || p.top > pills[i - 1].top || (p.top === pills[i - 1].top && p.left > pills[i - 1].right)));
    ck(`16 rooms, ${name}: every pill on screen, under the Rooms button's top, none past the bottom bar, no scrolling`,
       !rows.scrolls && pills.every((p) => p.left > btn.right && p.right <= vp.width && p.top >= btn.top && p.bottom <= vp.barTop),
       pills.map((p) => [Math.round(p.left), Math.round(p.bottom)]));
    ck(`16 rooms, ${name}: no pill meets a floor chip, the Rooms button's column or another pill; those level with a chip 12px or more right of it`,
       pills.every((p, i) => chips.every((c) => !meet(p, c)) && p.left > btn.right + 8 && pills.every((q, j) => i === j || !meet(p, q)))
       && pills.filter((p) => chips.some((c) => p.top < c.bottom && c.top < p.bottom))
         .every((p) => p.left >= Math.max(...chips.map((c) => c.right)) + 12));
    ck(`16 rooms, ${name}: a pill a finger can take (44px wide or more)`, pills.every((p) => p.right - p.left >= 44));
  }
  // a villa of very many rooms: still rows, the box scrolling inside itself, every line right of the floor chips (a
  // line passing under them as it scrolls would meet them)
  const huge = [...Array.from({ length: 90 }, (_, i) => room(`<a long room name ${String(i).padStart(2, "0")}>`, 1)), room("<up>", 2)];
  const [, vp, btn] = phones[0];
  const ring = openRoomRing([1, 2], btn, vp);
  const chipsRight = Math.max(...ringFloorItems(ring, 1, 1).map(chipBox).map((c) => c.right));
  const { items, rows } = ringRoomItems(huge, 1, ring, vp);
  ck("90 rooms on a phone: rows that scroll, every pill right of the floor chips",
     rows !== null && rows.scrolls && rows.left >= chipsRight + 12 && items.every((i) => i.x >= chipsRight + 12));
}

console.log("\n  what it opens on");
ck("a tap: the floors alone, a floor's rooms on its hold", ringOpensOn([1, 2], 1, false) === null);
ck("a key: the floor the villa shows, its rooms showing", ringOpensOn([1, 2], 2, true) === 2);
ck("a key on the villa pictures (no floor shown): the first floor", ringOpensOn([1, 2], null, true) === 1);
ck("a villa of one floor: its rooms at once", ringOpensOn([1], 1, false) === 1);

console.log("\n  a tap on the ring");
ck("on a room: that room, as the Rooms window chooses it",
   JSON.stringify(ringTap({ kind: "room", floor: 1, label: "<a>" })) === JSON.stringify({ do: "room", floor: 1, name: "<a>" }));
// owner, 2026-12-06: "when simply clicking on the contextual 1F / 2F buttons ... don't show the rest of the carousel.
// The room details shall only appear when the user long-presses 1F / 2F"
ck("on a floor: that floor, as its button did (the villa switches, the ring closes, no room shown)",
   JSON.stringify(ringTap({ kind: "floor", floor: 2, label: "2F" })) === JSON.stringify({ do: "floor", floor: 2 }));
// owner, 2026-12-06: "don't show the 2F floor without selecting a 2F room or confirming the end of the long press on the
// 2F button": a hold lists the rooms and leaves the villa where it is; a room of that floor, or a tap, moves it
ck("a floor held: its rooms listed, the villa staying on the floor it shows",
   JSON.stringify(ringTap({ kind: "floor", floor: 2, label: "2F" }, true)) === JSON.stringify({ do: "rooms", floor: 2 }));
ck("...then a room of that floor goes there (its floor with it)",
   JSON.stringify(ringTap({ kind: "room", floor: 2, label: "<c>" })) === JSON.stringify({ do: "room", floor: 2, name: "<c>" }));
ck("on the floor already shown: that floor again", ringTap({ kind: "floor", floor: 1, label: "1F" }).do === "floor");
ck("a room is chosen alike, tapped or held", ringTap({ kind: "room", floor: 1, label: "<a>" }, true).do === "room");
ck("outside: the ring closes", ringTap(null).do === "close");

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

{
  const one = (k, at) => ringKey(k, at, [1], roomsOf);
  ck("a villa of one floor: the keys start on its first room", one("ArrowDown", null).at.name === "<b>");
  ck("...Left stays, Escape closes", one("ArrowLeft", { kind: "room", floor: 1, name: "<a>" }) === null
     && one("Escape", { kind: "room", floor: 1, name: "<a>" }) === "close");
}

done("✅ the Rooms ring offers the floors, lists a held floor's rooms clear of the chips, and does what the floor or the Rooms window does");
