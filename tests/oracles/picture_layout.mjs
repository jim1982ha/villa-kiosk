// tests/oracles/picture_layout.mjs
// Where the villa pictures put things (components/canvas/pictureLayout), as a person sees them: 2F over 1F, a badge
// on its spot, badges that touch grouped as the 3D villa groups them (cards, room chips with their name and count),
// a remote's arrow going the way it points. Owner, 2026-11-24: a device too weak for the 3D villa shows a picture of
// each floor, 2F stacked over 1F, with live badges over it; 2026-12-06: "the same grouping as the 3D villa".
import { ck, done } from "../consistency/check.mjs";
const { floorBands, containRect, placePictureBadges, badgeToward, roomAt, pictureSky, moonPath } = await import("@/components/canvas/pictureLayout");
const { badgeMetricsFor } = await import("@/babylon/badgeMetrics");
const { chipBox } = await import("@/babylon/roomChips");

const floor = (n) => ({ floor: n, label: `${n}F`, day: `f${n}-day.webp`, night: `f${n}-night.webp`, width: 1600, height: 1000 });

console.log("\n  the floors:");
{
  const tv = floorBands({ x: 0, y: 60, w: 960, h: 400 }, [floor(2), floor(1)], 10);
  ck("on a wide TV the floors sit side by side, 1F on the left", tv[0].floor.floor === 1 && tv[1].floor.floor === 2
     && tv[0].band.x + tv[0].band.w <= tv[1].band.x && tv[0].band.y === tv[1].band.y, tv.map((b) => [b.floor.label, b.band]));
  const stackedH = (400 - 10) / 2;   // what each picture would get stacked
  ck("  ...and each picture is larger than it would be stacked", tv[0].band.w / 1.6 > stackedH, tv.map((b) => b.band));
  const phone = floorBands({ x: 0, y: 60, w: 390, h: 700 }, [floor(1), floor(2)], 10);
  ck("on an upright phone 2F is stacked above 1F", phone[0].floor.floor === 2 && phone[1].floor.floor === 1
     && phone[0].band.y + phone[0].band.h <= phone[1].band.y, phone.map((b) => [b.floor.label, b.band]));
  const gap = phone[1].band.y - (phone[0].band.y + phone[0].band.h);
  ck("  ...the two floors sit together, not each alone in its half", Math.abs(gap - 10) < 1e-9, phone.map((b) => b.band));
  const r = containRect({ x: 0, y: 0, w: 1000, h: 300 }, 1600, 1000);
  ck("a picture keeps its shape, whole and centred in its band", Math.abs(r.w / r.h - 1.6) < 1e-9 && r.h === 300 && r.x > 0, r);
}

console.log("\n  the badges, grouped as the 3D villa groups them (owner's rules: nothing on the map overlaps; badges group only when they touch):");
{
  const m = badgeMetricsFor("coarse");
  const laptop = { w: 1366, h: 900, cover: [] };
  const spot = (id, x, y, type = "light", category = "light") => ({ id, x, y, type, category });
  const place = (spots, rooms, view = laptop, iconScale = 1, open = null) => placePictureBadges(spots, view, { metrics: m, iconScale, rooms, open });
  // what is drawn, as boxes on the screen: a badge's round box, a card's whole arrangement, a chip's drawn box
  const drawnBoxes = (p) => [
    ...p.badges.map((b) => ({ what: b.id, cx: b.x, cy: b.y, hw: (m.badgeDiameterPx / 2) * p.scale, hh: m.classicHalfHPx * p.scale })),
    ...p.cards.map((c) => ({ what: c.key, cx: c.x, cy: c.y, hw: (c.lay.width / 2) * p.scale, hh: (c.lay.height / 2) * p.scale })),
    ...p.chips.map((c) => ({ what: `chip ${c.key}`, ...chipBox(c) })),
  ];
  const overlaps = (p) => {
    const b = drawnBoxes(p), bad = [];
    for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) {
      if (Math.abs(b[i].cx - b[j].cx) < b[i].hw + b[j].hw - 0.01 && Math.abs(b[i].cy - b[j].cy) < b[i].hh + b[j].hh - 0.01) bad.push([b[i].what, b[j].what]);
    }
    return bad;
  };
  const everyOnce = (p, ids) => {
    const all = [...p.badges.map((b) => b.id), ...p.cards.flatMap((c) => c.ids), ...p.chips.flatMap((c) => c.ids)].sort();
    return all.length === ids.length && new Set(all).size === ids.length;
  };

  const alone = place([spot("light.c", 400, 100), spot("light.d", 700, 400)], { "light.c": "<room-a>", "light.d": "<room-a>" });
  ck("a badge with room around it stays exactly on its spot, alone", alone.badges.length === 2 && alone.cards.length === 0
     && alone.badges.some((b) => b.id === "light.c" && b.x === 400 && b.y === 100), alone.badges);
  const two = place([spot("light.a", 400, 300), spot("light.b", 420, 305), spot("light.far", 900, 600)],
    { "light.a": "<room-a>", "light.b": "<room-a>", "light.far": "<room-a>" });
  ck("two badges that touch become one card showing both devices, as on the 3D map", two.cards.length === 1
     && two.cards[0].ids.slice().sort().join() === "light.a,light.b" && two.cards[0].lay.cells === 2 && two.badges.length === 1, two.cards);
  ck("  ...drawn entirely above the point between them, as the 3D card hangs over its devices",
     two.cards[0].y + (two.cards[0].lay.height / 2) * two.scale <= 302.5 + 1e-6 && Math.abs(two.cards[0].x - 410) < 1e-6, two.cards[0]);
  ck("  ...and on a phone a card of three is a pair beside a single, as on the 3D map's phone",
     place([spot("light.a", 200, 300), spot("light.b", 212, 305), spot("light.e", 206, 312)], {}, { w: 390, h: 844, cover: [] })
       .cards[0]?.lay.cards.every((c) => c.cells <= 2));
  // a crowded room: more devices on one spot than a card can show
  const crowd10 = Array.from({ length: 10 }, (_, i) => spot(`light.l${i}`, 300 + (i % 4) * 6, 300 + Math.floor(i / 4) * 6));
  const rooms10 = Object.fromEntries(crowd10.map((s) => [s.id, "<room-living>"]));
  const chipped = place(crowd10, rooms10);
  ck("a room too crowded for a card is the room's chip: its name and its count", chipped.chips.length === 1 && chipped.badges.length === 0
     && chipped.chips[0].lines[0].room === "<room-living>" && chipped.chips[0].ids.length === 10, chipped.chips.map((c) => c.lines));
  // two crowded rooms side by side: one chip, its second room folded behind the `+N` pill, opened on demand
  const crowdB = crowd10.map((s, i) => spot(`light.k${i}`, s.x + 40, s.y));
  const roomsAB = { ...rooms10, ...Object.fromEntries(crowdB.map((s) => [s.id, "<room-kitchen>"])) };
  const merged = place([...crowd10, ...crowdB], roomsAB, laptop, 1.6);
  ck("two crowded rooms whose chips touch are one chip, a line per room, folded behind its +N pill",
     merged.chips.length === 1 && merged.chips[0].lines.length === 2 && merged.chips[0].overhang > 0 && !merged.chips[0].open, merged.chips.map((c) => c.lines.map((l) => l.room)));
  const opened = place([...crowd10, ...crowdB], roomsAB, laptop, 1.6, merged.chips[0].key);
  ck("  ...and its pill opens it: every room's line drawn", !!opened.chips[0]?.open && opened.chips[0].open.rows * opened.chips[0].open.cols >= 2, opened.chips[0]?.open);

  // the real thing: a hundred badges crowded on one floor, at a TV's size, a laptop's and a phone's, every label size
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const crowd = Array.from({ length: 109 }, (_, i) => spot(`light.n${i}`, 60 + rnd() * 300, 80 + rnd() * 160));
  const rooms = Object.fromEntries(crowd.map((s, i) => [s.id, i % 3 ? "<room-a>" : i % 2 ? "<room-b>" : "<room-c>"]));
  const ids = crowd.map((s) => s.id);
  const bad = [];
  for (const view of [{ w: 960, h: 540, cover: [] }, laptop, { w: 390, h: 844, cover: [] }]) {
    for (const k of [0.5, 0.8, 1, 1.3, 1.6, 2]) {
      const p = place(crowd, rooms, view, k);
      const o = overlaps(p);
      if (o.length) bad.push([view.w, k, "overlap", o.slice(0, 2)]);
      if (!everyOnce(p, ids)) bad.push([view.w, k, "a badge drawn twice or lost"]);
    }
  }
  ck("109 crowded badges on a TV, a laptop and a phone, at every label size: nothing drawn overlaps, every badge is "
     + "drawn exactly once (alone, in a card or in its room's chip)", bad.length === 0, bad.slice(0, 4));
  // a floor with room to spare: how many badges stand alone at each label size
  const sparse = Array.from({ length: 40 }, (_, i) => spot(`light.s${i}`, 100 + rnd() * 900, 120 + rnd() * 600));
  const sparseRooms = Object.fromEntries(sparse.map((s, i) => [s.id, `<room-${i % 6}>`]));
  const alone2 = Object.fromEntries([0.5, 1, 2].map((k) => [k, place(sparse, sparseRooms, laptop, k).badges.length]));
  ck("  ...and Bigger groups more, Smaller less (the grouping follows the size, the full range)",
     alone2[0.5] > alone2[1] && alone2[1] > alone2[2], alone2);
  const sparseBad = [];
  let cards = 0;
  for (const k of [0.5, 0.8, 1, 1.3, 1.6, 2]) {
    const p = place(sparse, sparseRooms, laptop, k);
    cards += p.cards.length;
    if (overlaps(p).length || !everyOnce(p, sparse.map((x) => x.id))) sparseBad.push([k, overlaps(p).slice(0, 2)]);
  }
  ck("  ...where cards form (a floor with room to spare), still nothing overlaps and nothing is lost", sparseBad.length === 0 && cards > 0, { sparseBad, cards });
  const s1 = place(crowd.slice(0, 1), rooms, laptop, 1), s2 = place(crowd.slice(0, 1), rooms, laptop, 2);
  ck("  ...a lone badge's size follows the label size past where the old picture size stopped (twice the size at 2)",
     s2.scale === 2 * s1.scale, [s1.scale, s2.scale]);
}

console.log("\n  a remote's arrows:");
{
  const at = [{ id: "left", x: 100, y: 200 }, { id: "right", x: 500, y: 210 }, { id: "below", x: 300, y: 400 }];
  ck("Right goes to the badge on the right, Down to the one below, Up from the top row goes nowhere",
     badgeToward({ x: 300, y: 200 }, at, "ArrowRight") === "right" && badgeToward({ x: 300, y: 200 }, at, "ArrowDown") === "below"
     && badgeToward({ x: 300, y: 200 }, at, "ArrowUp") === null);
}

console.log("\n  a device's room from the pictures:");
{
  const rooms = [{ name: "<room-a>", floor: 1, pts: [[0, 0], [0.5, 0], [0.5, 1], [0, 1]] },
    { name: "<room-b>", floor: 2, pts: [[0, 0], [0.5, 0], [0.5, 1], [0, 1]] }];
  ck("a device drawn inside a room's outline on its own floor is in that room, and in none elsewhere",
     roomAt(rooms, 1, 0.2, 0.5) === "<room-a>" && roomAt(rooms, 2, 0.2, 0.5) === "<room-b>" && roomAt(rooms, 1, 0.8, 0.5) === null);
}

console.log("\n  the sky:");
{
  // a tropical villa (8°S), its model facing true north: noon there is 04:00 UTC
  const place = { latitude: -8.6, longitude: 115.1, northOffsetDeg: 180 };
  const noon = pictureSky(new Date("2026-11-25T04:00:00Z"), place, "auto", null);
  const night = pictureSky(new Date("2026-11-25T16:00:00Z"), place, "auto", null);
  const lum = (hex) => [1, 3, 5].reduce((n, i) => n + parseInt(hex.slice(i, i + 2), 16), 0);
  ck("at noon the sun is in a light sky, inside the view", noon.body?.kind === "sun" && lum(noon.top) > lum(night.top)
     && noon.body.x > 0 && noon.body.x < 1 && noon.body.y > 0 && noon.body.y < 1, noon);
  ck("  ...at night no sun: the moon when it is up, or nothing", night.body === null || night.body.kind === "moon", night);
  ck("  ...Settings' Night preview darkens the sky at noon without moving the sun out",
     lum(pictureSky(new Date("2026-11-25T04:00:00Z"), place, "night", null).top) < lum(noon.top));
  ck("  ...no place known: the villa's day or night colours it, no body",
     pictureSky(new Date(), { latitude: 0, longitude: 0, northOffsetDeg: 0 }, "auto", false).body === null);
  ck("a full moon is the whole disc, a new one a sliver of nothing", moonPath(1, 1, true).includes("A1,1 0 0 1 0,-1")
     && moonPath(1, 0, true).includes("A1,1 0 0 0 0,-1"));
}

done("The villa pictures' layout: 2F over 1F, badges on their spots, grouped as the 3D villa groups them, none overlapping, arrows go where they point");
