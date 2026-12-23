// tests/oracles/merge_announcements.mjs
// What a page holds after a read (messagesModel.mergeAnnouncements), since it is answered from two tables read once
// (audit, 2026-12-24) and no longer by asking every record of every other: the same list as before, on generated
// lists (the same number read again, a key rewritten, a villa message one of VESTA's cards takes, one erased from what
// is held). The rule as it was written before stands here as the reference. And the copy a read brings of a number
// already held takes its place, in the messages and in VESTA's conversation alike: what a return's read relies on
// (supervisor-proxy _feed_handler: a record as this profile is told it now).
import { ck, done } from "../consistency/check.mjs";

const { mergeAnnouncements, supersedes, idOf } = await import("@/messages/messagesModel");
const { mergeTurns } = await import("@/messages/conversationModel");
const J = JSON.stringify;

/** The rule before 2026-12-24: each record once, then none another stands in place of. */
function mergedBefore(held, incoming) {
  const all = [...new Map([...held, ...incoming].map((a) => [idOf(a), a])).values()];
  return all.filter((a) => !all.some((b) => supersedes(b, a))).sort((x, y) => x.seq - y.seq);
}

// a seeded generator (mulberry32): the same lists at every run
function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const KEYS = ["visit-1", "visit-2", "ring", "#91-P2", "#92-P1"], RUNS = ["run-a", "run-b", "run-c"];
function record(rnd, n) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const vesta = rnd() < 0.45;
  const takes = vesta && rnd() < 0.5 ? Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick([...KEYS, ...RUNS])) : undefined;
  return { seq: 1 + Math.floor(rnd() * 14), at: "", title: `r${n}`, to: "", text: "", status: "", photos: [], buttons: [],
    key: rnd() < 0.7 ? pick(KEYS) : null,
    ...(vesta ? { feed: "vesta" } : {}), ...(takes ? { takes } : {}),
    ...(!vesta && rnd() < 0.5 ? { run: pick(RUNS) } : {}) };
}

const CASES = 400;
const differing = [];
let dropped = 0, again = 0;
for (let c = 0; c < CASES; c++) {
  const rnd = seeded(1000 + c);
  const held = Array.from({ length: Math.floor(rnd() * 12) }, (_, i) => record(rnd, `h${i}`));
  const incoming = Array.from({ length: Math.floor(rnd() * 8) }, (_, i) => record(rnd, `i${i}`));
  // what a page holds came from this very function: the list as held is a merged one, sometimes with one erased since
  const page = c % 2 ? mergedBefore([], held).filter(() => rnd() > 0.15) : held;
  const was = mergedBefore(page, incoming), now = mergeAnnouncements(page, incoming);
  if (J(was) !== J(now)) differing.push({ c, was: was.map((a) => a.title), now: now.map((a) => a.title) });
  dropped += page.length + incoming.length - now.length;
  again += incoming.filter((a) => page.some((h) => idOf(h) === idOf(a))).length;
}
ck(`${CASES} generated lists: the page holds the same as by the rule as it was written before`, differing.length === 0, differing.slice(0, 3));
ck("  ...and they were not all alike: records replaced or taken, and numbers read again, among them", dropped > CASES && again > 100,
   [dropped, again]);

// the copy a read brings of a number already held takes its place
const ring = { seq: 7, at: "2026-12-24T10:00:00Z", title: "Ring", to: "", text: "words", status: "", key: "ring", buttons: [],
  photos: [{ id: `${"a".repeat(32)}.jpg`, label: "Gate", at: "" }] };
const other = { ...ring, seq: 8, key: null, title: "Other" };
ck("a message read again under its number takes the place of the copy held (its photos no longer named: gone)",
   J(mergeAnnouncements([ring, other], [{ ...ring, photos: [] }])) === J([{ ...ring, photos: [] }, other]));
const turn = { seq: 3, key: "answer-1", at: "2026-12-24T10:00:00Z", from: "vesta", text: "words", photos: ["a.jpg"] };
ck("  ...and so does a conversation's line", J(mergeTurns([turn], [{ ...turn, photos: [] }], false, 0, [3])) === J([{ ...turn, photos: [] }]),
   mergeTurns([turn], [{ ...turn, photos: [] }], false, 0, [3]));
ck("  ...while an older number never takes a newer one's place",
   J(mergeTurns([{ ...turn, seq: 5 }], [turn], false)) === J([{ ...turn, seq: 5 }])
   && J(mergeAnnouncements([{ ...ring, seq: 9 }], [ring])) === J([{ ...ring, seq: 9 }]));

done("✅ a page's merged list is the one the rule gave before, and a record read again takes its copy's place");
