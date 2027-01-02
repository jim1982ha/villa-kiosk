// Every change to the Facility record is one pure step (src/fm/fmCommands.ts): who did it, when and the new ids are
// stamped there, the same for every write (architecture review, 2026-10-14). A fault a person RAISED carried no step
// and no author — "Opened 14:20" where its close read "by Facility manager". Driven by value. Since 2.496.623 the
// profile is stamped by its id beside its words (roles.authorStamp; architecture review round 8, 2026-10-30).
import { ck, done } from "../consistency/check.mjs";
const { applyFmCommand } = await import("@/fm/fmCommands");
const { faultMove, moveState, moveWho } = await import("@/fm/faultNotes");
// what a card draws of who last moved it (owner, 2026-11-05, the "Status on top" card): its state line, then its who
// line, never the stage or the word twice (faultNotes.moveState, moveWho)
const cardMove = (t, s) => { const m = faultMove(t), st = moveState(m); return [st?.text, moveWho(m, st ? [st.text] : [], undefined, s)].filter(Boolean).join(" | "); };
const faultWhen = cardMove;
const { ROLE_LABELS } = await import("@/auth/roles");
const { faultSource } = await import("@/fm/issueSource");

let n = 0;
const k = (by) => ({ now: "2026-10-14T06:20:00.000Z", id: (p) => `${p}${++n}`, by });
const EMPTY = { schedules: [], completions: [], costs: [], tickets: [], savedDocuments: [] };
const stamp = (at) => at.slice(11, 16);

console.log("  a raised fault says who raised it:");
const raised = applyFmCommand(EMPTY, { type: "addTicket", ticket: { title: "Dripping tap", photoIds: [] } }, k("owner"));
const t = raised.tickets[0];
ck("a new fault: open, stamped now, its first step the raising — by the profile that raised it",
   t.status === "open" && t.openedAt === "2026-10-14T06:20:00.000Z" && t.updates?.length === 1
   && t.updates[0].status === "open" && t.updates[0].by === "Owner" && t.updates[0].role === "owner" && !t.updates[0].kind, t);
ck("  ...a fault nobody moved has no pill of who last moved it", faultWhen(t, stamp) === "", faultWhen(t, stamp));
const guest = applyFmCommand(EMPTY, { type: "addTicket", ticket: { title: "Noisy AC", photoIds: [], reportedBy: "guest" } }, k("guest"));
ck("a guest's report: by Guest", guest.tickets[0].updates[0].by === "Guest");
// The stamp is the profile's id and the role table's label (roles.json profiles.<role> — ONE table for the app and the
// proxy). The words STORED on every step until 2.496.622 were "Guest", "Owner", "Facility manager": the facility
// profile's became "Facility Manager" (owner, 2026-10-30), and its old steps are read as its own (formerLabels), so
// the words are pinned here on purpose — a renamed label is a decision about old records too.
ck("the stamp is the profile's id and the role table's label",
   ROLE_LABELS.guest === "Guest" && ROLE_LABELS.owner === "Owner" && ROLE_LABELS.ops === "Facility Manager"
   && guest.tickets[0].updates[0].role === "guest" && guest.tickets[0].updates[0].by === "Guest", ROLE_LABELS);
ck("  ...and a card reads it back through the same table (its source icon: the Owner's badge), old words included",
   faultSource(t) === "owner" && faultSource({ ...t, updates: [{ ...t.updates[0], by: "x", role: "ops" }] }) === "fm"
   && faultSource({ ...t, updates: [{ at: t.openedAt, status: "open", photoIds: [], by: "Facility manager" }] }) === "fm"
   && faultWhen({ ...t, status: "in_progress", updates: [{ at: t.openedAt, status: "in_progress", photoIds: [], by: "Facility manager" }] }, stamp)
     === "Ticket in Progress | Opened by Facility Manager, on 06:20");

const opened = applyFmCommand(EMPTY, { type: "addTicket", ticket: { title: "Pump capacitor", photoIds: [] }, asTicket: true }, k("owner"));
const tk = opened.tickets[0];
ck("\"Open Ticket\" (owner, 2026-10-14): a TICKET at once — in progress, taken on by whoever opened it",
   tk.status === "in_progress" && tk.updates.length === 1 && tk.updates[0].status === "in_progress" && tk.updates[0].by === "Owner");
ck("  ...its card says when and by whom", faultWhen(tk, stamp) === "Ticket in Progress | Opened by Owner, on 06:20", faultWhen(tk, stamp));
// owner, 2026-11-01: "Opened by Wayan, on 31/10/2026 09:55" tracks "the latest status updated for this ticket"
{
  const step = (x) => ({ at: "2026-10-14T07:00:00.000Z", photoIds: [], ...x });
  const later = (x) => step({ at: "2026-10-14T08:00:00.000Z", ...x });
  const taken = step({ status: "in_progress", who: "Wayan", by: "Owner" });
  ck("the pill: the name typed for who does the work, before the profile",
     faultWhen({ ...tk, updates: [taken] }, stamp) === "Ticket in Progress | Opened by Wayan, on 07:00", faultWhen({ ...tk, updates: [taken] }, stamp));
  ck("  ...follows the latest status: done", faultWhen({ ...tk, status: "resolved", resolvedAt: later({}).at, updates: [taken, later({ status: "resolved", who: "Made" })] }, stamp)
     === "Resolved | Done by Made, on 08:00");
  ck("  ...closed with nothing done", faultWhen({ ...tk, status: "resolved", resolvedAt: later({}).at, updates: [taken, later({ status: "resolved", kind: "cleared", by: "Owner" })] }, stamp)
     === "Resolved | No Action Needed by Owner, on 08:00");
  // the stage in its colour: a ticket in progress the buttons' accent (owner, 2026-11-04), a closed one quiet grey (owner,
  // 2026-11-05: "Closed cards grey")
ck("  ...its stage's colour, a closed one's too", faultMove({ ...tk, updates: [taken] })?.tone === "tone-moving"
   && faultMove({ ...tk, status: "resolved", resolvedAt: later({}).at, updates: [taken, later({ status: "resolved", who: "Made" })] })?.tone === "tone-quiet");
ck("  ...reopened, and help asked", faultWhen({ ...tk, updates: [taken, later({ status: "in_progress", kind: "reopened", by: "Owner" })] }, stamp) === "Ticket in Progress | Reopened by Owner, on 08:00"
     && faultWhen({ ...tk, updates: [taken, later({ status: "in_progress", kind: "help", by: "Owner" })] }, stamp) === "Ticket in Progress | Need help requested by Owner, on 08:00");
  ck("  ...a note from Telegram or a new title is no status: it stays", faultWhen({ ...tk, updates: [taken, later({ status: "in_progress", kind: "noted", note: "Reminder sent" }),
     later({ status: "in_progress", kind: "retitled", title: "x", by: "VESTA Agent" })] }, stamp) === "Ticket in Progress | Opened by Wayan, on 07:00");
}

console.log("\n  every write, one way:");
const closed = applyFmCommand(raised, { type: "closeTickets", ids: [t.id] }, k("ops"));
ck("closing stamps who closed it", closed.tickets[0].status === "resolved"
   && closed.tickets[0].updates.at(-1).by === "Facility Manager" && closed.tickets[0].updates.at(-1).role === "ops");
const sched = applyFmCommand(EMPTY, { type: "addSchedule", schedule: { title: "Pool filter", intervalDays: 7 } }, k());
ck("a schedule gets its id and creation time from the stamp", sched.schedules[0].createdAt === "2026-10-14T06:20:00.000Z" && /^sc\d+$/.test(sched.schedules[0].id));
const doc = applyFmCommand(EMPTY, { type: "saveDocument", doc: { kind: "recap", month: "2026-09", markdown: "x" } }, k());
ck("a saved document too", doc.savedDocuments[0].generatedAt === "2026-10-14T06:20:00.000Z" && /^doc\d+$/.test(doc.savedDocuments[0].id));
const cost = applyFmCommand(EMPTY, { type: "addCost", cost: { at: "2026-10-14", amountIdr: 5, label: "x", category: "minor", photoIds: [] } }, k());
const fixed = applyFmCommand(cost, { type: "updateCost", id: cost.costs[0].id, patch: { amountIdr: 7 } }, k());
ck("a spend entry, then corrected", fixed.costs[0].amountIdr === 7 && fixed.costs.length === 1);
ck("removing every schedule keeps the completions (evidence of work done)",
   applyFmCommand({ ...EMPTY, schedules: [{ id: "s" }], completions: [{ id: "c" }] }, { type: "removeAllSchedules" }, k()).completions.length === 1);
ck("the record passed in is never changed", raised.tickets[0].status === "open" && EMPTY.tickets.length === 0);

console.log("\n  Done · Need help · Open Ticket on every issue card (owner, 2026-10-30):");
{
  const AGREED = JSON.parse((await import("node:fs")).readFileSync(new URL("../../rootfs/usr/share/vesta/agent-contract.json", import.meta.url), "utf8"));
  const two = applyFmCommand(applyFmCommand(EMPTY, { type: "addTicket", ticket: { title: "Pump weak", photoIds: [] } }, k("owner")),
    { type: "addTicket", ticket: { title: "Pump noisy", photoIds: [] }, asTicket: true }, k("owner"));
  const [a, b] = two.tickets;
  const helped = applyFmCommand(two, { type: "helpTickets", ids: [a.id, b.id] }, k("ops"));
  const last = (t) => t.updates[t.updates.length - 1];
  ck("Need help writes a \"help\" step on each record, by the profile, its status unchanged (the agreement's own kind)",
     helped.tickets.every((t, i) => last(t).kind === "help" && last(t).role === "ops" && t.status === two.tickets[i].status
       && last(t).status === t.status)
     && AGREED.ticketUpdate.kinds.includes("help") && AGREED.ticketUpdate.notStatusChanges.includes("help"), helped.tickets.map(last));
  const shut = applyFmCommand(two, { type: "closeTickets", ids: [a.id] }, k("owner"));
  ck("  ...a closed record gets none", applyFmCommand(shut, { type: "helpTickets", ids: [a.id] }, k("owner")).tickets[0].updates.length
     === shut.tickets[0].updates.length);
  const doneNew = applyFmCommand(EMPTY, { type: "addTicket", ticket: { title: "LED Strip: Unavailable", entityId: "light.example", photoIds: [] },
    then: "done" }, k("owner"));
  const helpNew = applyFmCommand(EMPTY, { type: "addTicket", ticket: { title: "LED Strip: Unavailable", entityId: "light.example", photoIds: [] },
    then: "help" }, k("owner"));
  ck("  ...Done on a card with no record: its fault raised and resolved in ONE write, by the profile, as work done",
     doneNew.tickets.length === 1 && doneNew.tickets[0].status === "resolved" && doneNew.tickets[0].updates.map((u) => u.status).join() === "open,resolved"
     && last(doneNew.tickets[0]).role === "owner" && last(doneNew.tickets[0]).kind === undefined
     && doneNew.completions.length === 1 && doneNew.completions[0].ticketId === doneNew.tickets[0].id, doneNew);
  // owner, 2026-10-30 (review round 4): a Done is WORK DONE wherever it is pressed — Telegram's filed a completion in
  // Recent work, the Cockpit card's a "Closed without action" gone after 90 days
  {
    const { DONE_STEP } = await import("@/fm/fmCommands");
    const { WORK_ACTIONS } = await import("@/fm/deviceWork");
    const done = applyFmCommand(two, { type: "advanceTickets", ids: [a.id, b.id], to: "resolved", step: DONE_STEP }, k("owner"));
    ck("a card's Done resolves every record as work done: one completion each, by who pressed, never \"Closed without action\"",
       done.tickets.every((t) => t.status === "resolved" && last(t).kind === undefined && last(t).note !== "Closed without action")
       && done.completions.filter((c) => c.ticketId === a.id || c.ticketId === b.id).length === 2
       && done.completions.every((c) => c.by === "Owner" && c.role === "owner"), done);
    ck("  ...the issue card's Done closes as pressed and files work (work: true, no question); the Tickets tab's Close stays a no-action close",
       WORK_ACTIONS.done.step.kind === "close" && WORK_ACTIONS.done.step.work === true && !WORK_ACTIONS.done.step.ask
       && WORK_ACTIONS.closeTicket.step.kind === "close" && !WORK_ACTIONS.closeTicket.step.work
       && WORK_ACTIONS.doneNew.step.kind === "raiseThen" && WORK_ACTIONS.doneNew.step.then === "done");
    // pressed and carried out (fm/workPress), with stand-in writers that record the command each sends
    const { pressOutcome, carryOut } = await import("@/fm/workPress");
    const sent = [];
    const writers = { advanceTickets: async (ids, to) => (sent.push(`advance ${to}`), { done: true }),
      closeTickets: async (ids, lasting) => (sent.push(lasting ? "close lasting" : "close"), { done: true }) };
    const carried = async (a, opts) => { const o = pressOutcome(a, opts); if (o.does === "write") await carryOut(o.write, writers); };
    const act = (kind) => ({ kind, ids: ["a"], ...WORK_ACTIONS[kind] });
    await carried(act("done")); await carried(act("closeTicket")); await carried(act("closeTicket"), { confirmed: true }); await carried(act("notAProblem"));
    ck("  ...the one confirm flow sends a work Done through the resolving command, a Close through the no-action one (after its yes)",
       sent.join(" | ") === "advance resolved | close | close lasting", sent);
  }
  ck("  ...Need help on it: raised and asked for help in ONE write, still open",
     helpNew.tickets[0].status === "open" && last(helpNew.tickets[0]).kind === "help", helpNew.tickets[0]);
  const { raisedFor } = await import("@/components/cockpit/IssueCard");
  const { recordPlace } = await import("@/fm/recordPlace");
  const lines = [{ text: "" }, { text: "Unavailable" }];
  const rooms = { "light.example": "Living Room", "light.roomless": "" };
  // the card's room line as IssueCard draws it ("Other" for a device in no room) is passed too: it must never be stored
  const r = raisedFor({ title: "LED Strip", room: "Somewhere else", lines }, recordPlace("light.example", "LED Strip", rooms));
  ck("  ...the fault it raises is titled by the device and what its line says, at its device's place (fm/recordPlace)",
     r.title === "LED Strip: Unavailable" && r.entityId === "light.example" && r.room === "Living Room" && r.deviceLabel === "LED Strip", r);
  // ⚠️ "OTHER" STORED AS A ROOM (architecture review round 6, 2026-10-30): the card's room line was saved as the ticket's
  // room, and "Other" is a label for no room — a pill on the Tickets tab no other record of it showed
  const none = raisedFor({ title: "LED Strip", room: "Other", lines }, recordPlace("light.roomless", "LED Strip", rooms));
  ck("  ...a device in no room: no room stored, never \"Other\"", none.entityId === "light.roomless" && !("room" in none), none);
}

// ⚠️ A CLOSE COUNTS ONCE (architecture review, 2027-01-02)
console.log("\n  Close on a ticket closed meanwhile:");
{
  const at = (now, by) => ({ now, id: (p) => `${p}${++n}`, by });
  const close = (d, ids, more, now, by) => applyFmCommand(d, { type: "advanceTickets", ids, to: "resolved", step: { photoIds: [] }, ...more }, at(now, by));
  const one = applyFmCommand(EMPTY, { type: "addTicket", asTicket: true, ticket: { title: "Dripping tap", photoIds: [] } }, k("owner"));
  const id = one.tickets[0].id;
  const shut = close(one, [id], {}, "2026-10-14T08:00:00.000Z", "owner");
  const twice = close(shut, [id], {}, "2026-10-14T09:00:00.000Z", "ops");
  ck("nothing entered: the first close stays, no second step, the work filed once", JSON.stringify(twice) === JSON.stringify(shut), twice);
  const cost = { amountIdr: 5000, category: "minor", label: "Washer" };
  const told = close(shut, [id], { step: { note: "Washer changed", photoIds: ["p1"] }, cost }, "2026-10-14T09:00:00.000Z", "ops");
  ck("work and a cost entered: kept, still closed once, at its first moment", told.tickets[0].updates.length === shut.tickets[0].updates.length
     && told.tickets[0].resolvedAt === "2026-10-14T08:00:00.000Z" && told.completions.at(-1).note === "Washer changed"
     && told.costs.length === 1 && told.completions.at(-1).costId === told.costs[0].id && told.tickets[0].photoIds.join() === "p1", told);
  const two = applyFmCommand(shut, { type: "addTicket", asTicket: true, ticket: { title: "Loose seal", photoIds: [] } }, k("owner"));
  const other = two.tickets[1].id;
  const both = close(two, [id, other], { cost }, "2026-10-14T09:00:00.000Z", "ops");
  ck("two tickets of a device, one closed already: the other closes, with the cost", both.tickets[1].status === "resolved" && both.completions.length === 2
     && both.completions.at(-1).ticketId === other && both.completions.at(-1).costId === both.costs[0].id, both.completions);
  const none = applyFmCommand(one, { type: "closeTickets", ids: [id] }, at("2026-10-14T08:00:00.000Z", "owner"));
  const after = close(none, [id], {}, "2026-10-14T09:00:00.000Z", "ops");
  ck("closed with No Action Needed, then Done: still closed once, the work filed", after.completions.length === 1
     && after.tickets[0].updates.length === none.tickets[0].updates.length && after.tickets[0].resolvedAt === "2026-10-14T08:00:00.000Z", after);
  ck("  ...pressed again: nothing more", close(after, [id], {}, "2026-10-14T09:30:00.000Z", "ops").completions.length === 1);
  const back = applyFmCommand(shut, { type: "advanceTickets", ids: [id], to: "in_progress", step: { photoIds: [] } }, at("2026-10-14T10:00:00.000Z", "owner"));
  ck("reopened then closed again: a second close, and its work, as it is one", close(back, [id], {}, "2026-10-14T11:00:00.000Z", "owner").completions.length === 2);
}

done("✅ every Facility change is one command, who and when stamped there");
