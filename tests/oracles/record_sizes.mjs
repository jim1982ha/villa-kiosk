// How full each of VESTA's records is, on the Readiness page (owner, 2026-12-16 retro item 1: "The Readiness page shows
// how full each record is, next to its limit, and turns amber past 75%"). The add-on answers each record's size, limit
// and whole percent (GET /record-sizes, tests/store-doors.py); the page draws one check from them, and none when it
// could not read them (an older add-on, a refused or failed read): never a fail for not knowing. Page only: the saved
// snapshot and the monthly recap are about the villa, not VESTA's own records.
import { ck, done } from "../consistency/check.mjs";
const { buildReadiness } = await import("@/fm/readiness");
const { parseRecordSizes } = await import("@/fm/recordSizes");
const { DOCUMENT_KINDS } = await import("@/fm/monthlyDocument");
const { EMPTY_FM_DATA, NO_FM_TERMS } = await import("@/fm/fmTypes");

const noDevices = { ids: [], unavailable: [], partlyLost: [], healthOf: () => ({ kind: "alive" }), missing: () => false,
  lostContact: () => false, has: () => false, deviceOf: (id) => id, recordCard: (id) => id, cardOfRecord: (id) => id,
  isCritical: () => false, isHidden: () => false };
const LIMIT = 4_000_000;
/** A record as the add-on answers it: its whole percent is the add-on's (floored), given here as it would send it. */
const rec = (name, bytes, limit, percent, rolls = false) => ({ name, bytes, limit, percent, rolls });
/** The add-on's answer: the Facility record at `bytes` (`percent`) of its 4 MB, a small record, and VESTA's messages at
 *  99%, a record that drops its oldest (full by design). */
const answer = (bytes, percent) => parseRecordSizes({ records: [
  rec("The Facility record", bytes, LIMIT, percent),
  rec("The shared rooms", 100_000, 1_000_000, 10),
  rec("VESTA's messages", 2_090_000, 2_100_000, 99, true),
] });
const view = { devices: noDevices, attentionItems: [], openWork: { faults: [], tickets: [] } };
const page = (sizes) => buildReadiness({}, view, {}, sizes);
const check = (sizes) => page(sizes).checks.find((c) => c.id === "records");

console.log("  the records' check, from both sides of 75%, amber up to full:");
const low = check(answer(1_100_000, 27));
ck("well under 75%: passes, says every record has room, each with its size next to its limit",
   low?.state === "pass" && low.label === "Record Storage Capacity" && low.detail.startsWith("All records are within capacity.")
   && low.detail.includes("The Facility record: 1.1 MB of 4 MB") && low.detail.includes("The shared rooms: 0.1 MB of 1 MB"),
   low);
ck("  ...a record that drops its oldest, at 99%, is neither counted (the check passes) nor named",
   low?.state === "pass" && !low.detail.includes("VESTA's messages"), low);
const under75 = check(answer(LIMIT * 0.75 - 1, 74));
ck("one byte under 75% (74): still passes", under75?.state === "pass", under75);
const at75 = check(answer(LIMIT * 0.75, 75));
ck("at 75%: amber, the record marked with how full it is, every other record still listed with its size and limit",
   at75?.state === "warn" && at75.label === "1 record near capacity"
   && at75.detail.includes("The Facility record: 3 MB of 4 MB, 75% full")
   && at75.detail.includes("The shared rooms: 0.1 MB of 1 MB") && !at75.detail.includes("10% full"), at75);
ck("  ...and says a record past its limit can no longer be saved",
   at75?.detail.endsWith("A record that exceeds its limit can no longer be saved."), at75?.detail);
const at95 = check(answer(LIMIT * 0.95, 95)), full = check(answer(LIMIT, 100));
ck("at 95% and at 100%: still amber, never a fail (no guest sees it): the verdict stays amber",
   at95?.state === "warn" && at95.detail.includes("95% full") && full?.state === "warn" && full.detail.includes("100% full")
   && page(answer(LIMIT, 100)).overall === "warn", { at95, full });
ck("the percent is the add-on's (99.99% is sent as 99, said 99, as the villa's sensor says it)",
   check(answer(3_999_600, 99))?.detail.includes("99% full"), check(answer(3_999_600, 99))?.detail);

console.log("  sizes in plain words, both sides of 0.1 MB:");
const tiny = (bytes) => check(parseRecordSizes({ records: [rec("The shared rooms", bytes, 1_000_000, 0)] }))?.detail;
ck("99,999 bytes reads \"under 0.1 MB\"", tiny(99_999)?.includes("The shared rooms: under 0.1 MB of 1 MB"), tiny(99_999));
ck("  ...100,000 bytes reads \"0.1 MB\"", tiny(100_000)?.includes("The shared rooms: 0.1 MB of 1 MB"), tiny(100_000));

console.log("  no sizes, no check (never a false fail):");
ck("not read (an older add-on, a failed read): no check at all", check(null) === undefined
   && page(null).checks.every((c) => c.id !== "records"));
ck("  ...an answer that is not one reads as not read", parseRecordSizes({ error: "forbidden" }) === null
   && check(parseRecordSizes("<html>")) === undefined);
ck("  ...only records that drop their oldest: no check either",
   check([rec("VESTA's messages", 2_090_000, 2_100_000, 99, true)]) === undefined);

console.log("  the page only, never the saved documents:");
const withSizes = page(answer(LIMIT, 100)), without = page(null);
const docs = (readiness) => ({ fm: EMPTY_FM_DATA, terms: NO_FM_TERMS, readiness, villaName: "V",
  now: Date.parse("2026-12-17T10:00:00Z"), openWork: view.openWork });
// the clock's "Generated:" line aside (two builds may straddle a minute)
const stamped = (doc) => doc.replace(/^\*\*Generated:\*\*.*$/m, "");
const snap = (r) => stamped(DOCUMENT_KINDS.readiness.build(docs(r), "2026-12")), recap = (r) => stamped(DOCUMENT_KINDS.recap.build(docs(r), "2026-12"));
ck("a snapshot saved while a record is full is the snapshot without the sizes (same checks, same count, same verdict)",
   withSizes.checks.some((c) => c.id === "records") && snap(withSizes) === snap(without), snap(withSizes));
ck("  ...and so is the monthly recap", recap(withSizes) === recap(without));

done("✅ the Readiness page says how full VESTA's records are");
