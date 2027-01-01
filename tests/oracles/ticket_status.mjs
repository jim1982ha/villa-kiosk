// tests/oracles/ticket_status.mjs
//
// Does a fault with a missing or corrupt status still reach the facility report?
//
// ⚠️ THIS FILE USED TO REPLAY BOTH RULES AND COMPARE THEM. It declared an OLD
// lambda (the bare `else` main shipped) and a NEW one (the explicit ladder) and
// ran both over its own fixture — proving the decision, and pinning nothing.
// `ticketStats` could have regressed to the bare `else` without a line going
// red, which is exactly the regression this file is named for.
//
// It calls the shipped function now. The contrast is kept as prose, because the
// REASON is the valuable part: an unknown status counting as resolved removes a
// fault from the report silently, and "a fault wrongly shown as open is a
// question someone asks; a fault wrongly shown as resolved is one nobody ever
// asks again."
const { ticketStats, isTicketResolved, stageOf } = await import("@/fm/fmEngine");
// what is OPEN is counted per device card (attention.openWork — the Tickets tab's unit, the recap's since
// 2.496.427); ticketStats keeps only the per-record figures (resolved, the mean). One record per device here.
const { attentionOf, openWork } = await import("@/config/attention");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
const { devicesOf } = await import("../consistency/devices.mjs");
const open = (tickets) => {
  const fmData = { ...EMPTY_FM_DATA, tickets: tickets.map((x, i) => ({ ...x, id: `t${i}`, entityId: `x.t${i}`, photoIds: [] })) };
  const { attentionItems, clearing } = attentionOf({ devices: devicesOf(), entities: {}, entityMap: {}, resolvedRooms: {}, fmData });
  const w = openWork(attentionItems, clearing);
  return { faults: w.faults.length, tickets: w.tickets.length };
};

let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`    ${ok ? "PASS" : "FAIL"}  ${name}  →  ${JSON.stringify(got)}${ok ? "" : `  (wanted ${JSON.stringify(want)})`}`);
  if (!ok) fail++;
};
const t = (status) => ({ id: "t", title: "x", status, openedAt: "2026-09-01T00:00:00Z" });

console.log("  the three real statuses:");
const three = [t("open"), t("in_progress"), t("resolved")];
eq("open", open(three).faults, 1);
eq("in progress", open(three).tickets, 1);
eq("resolved", ticketStats(three).resolved, 1);

console.log("\n  and everything else counts as OPEN, never resolved:");
// The bare `else` this replaced sent every one of these to `resolved`.
for (const bad of ["", "  ", "unknown", "REOPENED", "closed?", null, undefined]) {
  eq(`status ${JSON.stringify(bad)} → open`, [open([t(bad)]).faults, ticketStats([t(bad)]).resolved, stageOf(t(bad))], [1, 0, "fault"]);
}

console.log("\n  what is not resolved is what the tally calls open:");
const mixed = [t("open"), t("garbage"), t("in_progress"), t("resolved")];
eq("two faults and a ticket, the resolved one aside", [open(mixed), mixed.filter((x) => !isTicketResolved(x)).length], [{ faults: 2, tickets: 1 }, 3]);

console.log(`\n${fail ? `❌ ${fail} failed` : "✅ no fault leaves the report by bad data"}`);
process.exit(fail ? 1 : 0);
