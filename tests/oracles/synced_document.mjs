// A shared document's sync state machine (src/utils/syncedDocument.ts, round
// 10, 2.496.154), driven against a fake store: the four rules the config
// store's header states, the Facility store's failed-write retry, and the race
// only one of the two used to guard — a write started DURING a pull's fetch.
import { ck, done } from "../consistency/check.mjs";
const { SyncedDocument } = await import("@/utils/syncedDocument");
const { diffKeyed, applyKeyed, keyedDiffIsEmpty } = await import("@/utils/keyedSync");


/** A store of {key: value} with a revision, and hooks to hold a fetch open. */
function store(initial = {}) {
  const s = { doc: { ...initial }, rev: 1, down: false, saveFails: false, holdFetch: null, fetches: 0, saves: 0 };
  s.fetch = async () => {
    s.fetches++;
    if (s.down) return null;
    const snap = { doc: { ...s.doc }, rev: String(s.rev), raw: {} };
    if (s.holdFetch) await s.holdFetch;
    return snap;
  };
  s.save = async (next, rev) => {
    s.saves++;
    if (s.saveFails || s.down) return { ok: false, conflict: false };
    if (rev !== String(s.rev)) return { ok: false, conflict: true };
    s.doc = { ...next }; s.rev++;
    return { ok: true, rev: String(s.rev) };
  };
  return s;
}
const spec = (s, extra = {}) => ({
  fetch: s.fetch, save: s.save,
  // a document of one keyed part, as both stores' are of several (keyedSync KeyedParts)
  diff: (base, local) => ({ doc: diffKeyed(base, local) }),
  isEmpty: (d) => keyedDiffIsEmpty(d.doc),
  apply: (t, d) => applyKeyed(t, d.doc),
  rebase: (_b, fresh) => fresh,
  empty: {},
  ...extra,
});
const differs = (doc) => (f) => JSON.stringify(f.doc) !== JSON.stringify(doc);

console.log("  pull before push:");
{
  const s = store({ a: 1 });
  const d = new SyncedDocument(spec(s), null);
  const r = await d.push({ a: 1, b: 2 });
  ck("a document never pulled does not push (a freshly-detected map must not wipe the owner's)", !r.ok && r.reason === "not-pulled" && s.saves === 0);
  const p = await d.pull(() => ({}), differs({}));
  ck("the first pull applies the server's copy and makes it the baseline", p.action === "apply" && d.baseline.a === 1 && d.rev === "1");
}

console.log("\n  push only real changes; a pull never clobbers an unconfirmed edit:");
{
  const s = store({ a: 1 });
  const d = new SyncedDocument(spec(s), { a: 1 });
  let local = { a: 1 };
  ck("nothing changed: nothing sent", (await d.push(local)).reason === "nothing-to-push" && s.saves === 0);
  local = { a: 1, b: 2 };
  s.doc.c = 3; s.rev++;                                  // another device wrote meanwhile
  const p = await d.pull(() => local, differs(local));
  ck("an edit not yet pushed makes the pull stand back ('repush'), keeping the baseline", p.action === "repush" && d.baseline.c === undefined);
  const r = await d.push(local);
  ck("the push sends only this device's change, replayed onto the other device's write", r.ok && s.doc.b === 2 && s.doc.c === 3 && d.baseline.c === 3);
}

console.log("\n  a failed write is retried, never stranded:");
{
  const s = store({ a: 1 });
  const d = new SyncedDocument(spec(s), { a: 1 });
  s.saveFails = true;
  const r = await d.push({ a: 2 });
  ck("a failed save leaves the work flagged unsaved", !r.ok && d.hasUnsaved && d.isAhead({ a: 2 }));
  const fetchesBefore = s.fetches;
  const p = await d.pull(() => ({ a: 2 }), differs({ a: 2 }));
  ck("the next pull does not fetch over it — it asks for a re-push, without a fetch", p.action === "repush" && s.fetches === fetchesBefore);
  s.saveFails = false;
  ck("  ...which then lands and clears the flag", (await d.push({ a: 2 })).ok && !d.hasUnsaved && s.doc.a === 2);
}

console.log("\n  a write started DURING a pull's fetch (the config store's open hole):");
{
  const s = store({ a: 1 });
  const d = new SyncedDocument(spec(s), { a: 1 });
  let release; s.holdFetch = new Promise((res) => { release = res; });
  let local = { a: 1 };
  const pulling = d.pull(() => local, differs(local));     // fetch snapshot taken: a=1
  s.holdFetch = null;
  local = { a: 2 };
  const pushed = await d.push(local);                       // lands first: a=2
  release();
  const p = await pulling;
  ck("the push lands while the pull's fetch is out", pushed.ok && s.doc.a === 2);
  ck("  ...and the older fetched copy is NOT applied over it", p.action !== "apply" && d.baseline.a === 2, { action: p.action, baseline: d.baseline });
}

console.log("\n  the rest of the decision:");
{
  const s = store({});
  const d = new SyncedDocument(spec(s, { serverEmpty: (f) => Object.keys(f.doc).length === 0, empty: { seeded: true } }), null);
  const p = await d.pull(() => ({ x: 1 }), () => true);
  ck("an empty store is SEEDED: the baseline is the empty document, so the local copy is then pushed", p.action === "seed" && d.baseline.seeded === true);
  s.down = true;
  ck("unreachable: nothing changes", (await d.pull(() => ({}), () => true)).action === "unreachable");
  const g = new SyncedDocument(spec(store({ a: 1 }), { canWrite: () => false }), { a: 1 });
  ck("a device that may not write never sends (checked when the push runs)", (await g.push({ a: 9 })).reason === "not-allowed");
  const seen = [];
  const t = new SyncedDocument(spec(store({ a: 1 }), { onBaseline: (b) => seen.push(b) }), null);
  await t.pull(() => ({}), () => true);
  ck("every baseline move is reported (the config store persists it)", seen.length === 1 && seen[0].a === 1);
}

console.log("\n  a refresh with nothing unsent (diffKeyed, asked at every poll of a store to learn nothing here is unsent):");
{
  // 1,500 records, the screen holding the store's own objects but three: one changed, one new, one a copy saying the same
  let written = 0;
  const rec = (i) => ({ id: `r${i}`, steps: Array.from({ length: 20 }, (_, n) => `step ${n}`), toJSON() { written++; return { id: this.id, steps: this.steps }; } });
  const base = Object.fromEntries(Array.from({ length: 1500 }, (_, i) => [`r${i}`, rec(i)]));
  const next = { ...base, r7: { ...base.r7, steps: ["other"] }, r9: { ...base.r9 }, r2000: rec(2000) };
  delete next.r11;
  const copies = (k) => Object.fromEntries(Object.entries(k).map(([id, r]) => [id, { ...r }]));
  const J = (d) => JSON.stringify(d);
  const want = J(diffKeyed(copies(base), copies(next), true));
  written = 0;
  const got = diffKeyed(base, next, true);
  const asked = written;
  ck("the same answer as comparing every record's text: one changed (with what it was), one new, one removed",
    J(got) === want && J(Object.keys(got.set)) === J(["r7", "r2000"]) && J(got.del) === J(["r11"]) && J(Object.keys(got.was)) === J(["r7"]), got.del);
  ck("  ...and only the records that are other objects are written out (3 of 1,501: the changed, the copy, the new)", asked === 5, asked);
  written = 0;
  ck("  ...the store's copy against itself: nothing changed, no record written out",
    keyedDiffIsEmpty(diffKeyed(base, { ...base }, true)) && written === 0, written);
}

console.log("\n  a poll that brings nothing, after a save left the screen other objects than the store's copy:");
{
  const s = store({ a: { n: 1 }, b: { n: 2 } });
  let diffs = 0;
  const d = new SyncedDocument(spec(s, { diff: (base, local) => { diffs++; return { doc: diffKeyed(base, local) }; } }), null);
  let screen = {};
  const first = await d.pull(() => screen, () => true);
  screen = { a: { n: 1 }, b: { n: 2 } };          // the same words, other objects (a save's merge, a form's copy)
  const same = (f) => JSON.stringify(f.doc) !== JSON.stringify(screen);
  diffs = 0;
  const one = await d.pull(() => screen, same);
  const after1 = diffs;
  const two = await d.pull(() => screen, same), three = await d.pull(() => screen, same);
  ck("each poll is 'noop', and the two documents are compared once, not at every poll",
    first.action === "apply" && one.action === "noop" && two.action === "noop" && three.action === "noop" && after1 === 1 && diffs === 1, { after1, diffs });
  // an edit is a new document: it is compared, found unsent, and the pull stands back
  screen = { ...screen, b: { n: 3 } };
  const edited = await d.pull(() => screen, same);
  ck("an edit made since (a new document) is still seen: the pull stands back for it ('repush'), the store's copy not laid over it",
    edited.action === "repush" && d.isAhead(screen) && diffs >= 2, edited.action);
  ck("  ...and at every poll while it is unsent (an unsent document is never remembered as level)",
    (await d.pull(() => screen, same)).action === "repush");
  const sent = await d.push(screen);
  ck("  ...sent, the next polls are 'noop' again", sent.ok && s.doc.b.n === 3 && (await d.pull(() => screen, same)).action === "noop" && !d.isAhead(screen));
  // the store moves under the same screen: the baseline is another one, so the screen is compared again
  s.doc = { ...s.doc, a: { n: 9 } }; s.rev++;
  const moved = await d.pull(() => screen, same);
  ck("another device's change still arrives over a screen found level before", moved.action === "apply" && d.baseline.a.n === 9, moved.action);
}

done("✅ one sync machine for every shared store");
