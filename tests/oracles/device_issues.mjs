// One answer per device (review L, owner 2026-10-25: "fix the recommended ones"): the map's badge mark, the device
// window's warning sign and the Cockpit's card say the same thing about a device. 2.496.525 read two predicates — the
// badge the fault RECORDS (faultDevices), the sign the Overview's cards — and they disagreed: an offline sensor with its
// fault was an amber "!" on the map and a grey sign in its window (the fault sat inside its "Unavailable" line); a pump
// with only late maintenance had an amber sign and no mark. Driven by value through the shipped modules, from the same
// villa state: attentionOf → attentionFor (the Overview) → deviceIssues (the badge) / issueSeverity (the sign)
// / cockpitCard (the card's icons).
import { ck, done } from "../consistency/check.mjs";
const { deviceLook, storeLookSource } = await import("@/utils/deviceActivity");
const { attentionOf, attentionFor, deviceIssues, issueSeverity, faultsFor, recordDevicePill, lateTasksOn, lateTaskLink } = await import("@/config/attention");
const { cockpitCard, foldWords, cardsSayState, alertCovers } = await import("@/config/cockpitCard");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
const { devicesOf } = await import("../consistency/devices.mjs");
const { cockpitButtonFor } = await import("../consistency/cockpitButton.mjs");
const { ticketsByDevice, recordWorkKey, offersTicket, overviewActions } = await import("@/fm/deviceWork");

const ent = (id, state) => ({ entity_id: id, state, attributes: {}, last_changed: "2026-10-25T08:00:00Z", last_updated: "" });
const old = new Date(Date.now() - 400 * 864e5).toISOString();
const ticket = (id, entityId, title) => ({ id, title, status: "open", openedAt: old, entityId, photoIds: [] });
const RANK = { danger: 0, warn: 1, lost: 2 };
const worstOf = (list) => list.reduce((w, s) => (w === null || RANK[s] < RANK[w] ? s : w), null);
// the colour a mark is drawn in, as the map draws it: red act now, amber check soon, grey no contact
const MARK_TONE = { critical: "danger", alarm: "danger", fault: "warn", lost: "lost" };

function seen(id, { state, unavailable = [], tickets = [], schedules = [] }) {
  const entities = { [id]: ent(id, state) };
  const entityMap = { [id]: { entityId: id, type: id.split(".")[0] } };
  const devices = devicesOf({ ids: [id], unavailable });
  const fmData = { ...EMPTY_FM_DATA, tickets, schedules };
  const items = attentionOf({ devices, entities, entityMap, resolvedRooms: {}, fmData }).attentionItems;
  const att = attentionFor({ devices, attentionItems: items }, () => true);
  const issues = deviceIssues(att.attentionGroups);
  const mark = deviceLook(id, storeLookSource(entities, { entityMap, isHidden: () => false,
    isCritical: devices.isCritical, hasFault: (x) => issues.amber.has(x), partsOf: () => [] })).mark;
  const sign = issueSeverity(att.attentionGroups, [id], (x) => x);
  const group = att.attentionGroups.find((g) => g.entityId === id);
  const card = group && cockpitCard(group, { checkMinutes: 5, nightlyAt: "02:00" });
  const cardTone = !card ? null : worstOf([...(card.lead?.severities ?? []), ...card.lines.flatMap((l) => l.own?.severities ?? [])]);
  const late = lateTasksOn(att.attentionItems, [id], devices.deviceOf).map(lateTaskLink);
  return { mark, markTone: MARK_TONE[mark] ?? null, sign, cardTone, card, late };
}

const A = seen("sensor.cellar_temp", { state: "unavailable", unavailable: ["sensor.cellar_temp"],
  tickets: [ticket("t1", "sensor.cellar_temp", "Cellar temp has been offline for 9 h")] });
ck("an offline sensor with its fault: amber on the map, amber sign, amber on its card — one answer",
   A.mark === "fault" && A.markTone === "warn" && A.sign === "warn" && A.cardTone === "warn", A);

const B = seen("switch.pool_pump", { state: "on",
  schedules: [{ id: "s1", title: "Clean pool pump filter", everyDays: 30, entityId: "switch.pool_pump", enabled: true, createdAt: old }] });
// owner, 2026-12-14: one card per task, on the Schedule tab ("there can be links of course, when relevant"): the pump keeps
// its amber "!", and its window says why in a link line to the Schedule tab, never a second card of the task
ck("  ...a pump with only late maintenance: its badge keeps the amber \"!\"; its window a link line naming the task, no card",
   B.mark === "fault" && B.markTone === "warn" && B.cardTone === null
   && JSON.stringify(B.late) === JSON.stringify(["Maintenance Due: Clean pool pump filter"]), B);

const C = seen("lock.front", { state: "unlocked", tickets: [ticket("t2", "lock.front", "Front door unlocked")] });
// owner, 2026-10-26: an unlocked door is in use, not an alarm — its alert is the one problem, amber everywhere
ck("  ...an unlocked door with its alert's fault: amber everywhere (in use is no alarm; the alert is the fault)",
   C.mark === "fault" && C.markTone === "warn" && C.sign === "warn" && C.cardTone === "warn", C);
const J = seen("lock.front", { state: "jammed", tickets: [ticket("t3", "lock.front", "Front door jammed")] });
ck("  ...a jammed lock with its fault: red everywhere (the alarm outranks the fault)",
   J.mark === "alarm" && J.markTone === "danger" && J.sign === "danger" && J.cardTone === "danger", J);

const D = seen("light.hall", { state: "unavailable", unavailable: ["light.hall"] });
ck("  ...a lamp offline and nothing else: grey everywhere, no amber",
   D.mark === "lost" && D.sign === "lost" && D.cardTone === "lost", D);

// ⚠️ ONE CASE SAID ONCE (owner, 2026-12-14: "so we never see double reports or faults or cards, for a single case"): the
// window's issue line says the lost contact or the alarm, and its pill gives way, only when its card holds that state
ck("the issue line holds a device's lost contact (its fault on it too) and says it: its window's pill gives way",
   cardsSayState([D.card], "unavailable", "light.hall", "Unavailable") && cardsSayState([A.card], "unavailable", "sensor.cellar_temp", "Unavailable"),
   [foldWords([D.card]), foldWords([A.card])]);
ck("  ...and a jammed lock's alarm", cardsSayState([J.card], "alarm", "lock.front", "Jammed"), [J.card?.lines.map((l) => l.key), foldWords([J.card])]);
// (a late task has no card now, only the Inbox's one line: owner, 2026-12-14)
ck("  ...never another problem's card (late maintenance: none), nor another device's",
   !cardsSayState([B.card].filter(Boolean), "unavailable", "switch.pool_pump", "Unavailable") && !cardsSayState([B.card].filter(Boolean), "alarm", "switch.pool_pump", "On")
   && !cardsSayState([D.card], "unavailable", "sensor.cellar_temp", "Unavailable"));
/** Does the folded line of `card` show "Unavailable"? */
const saysUnavailable = (card) => /(^|[^a-z])unavailable([^a-z]|$)/i.test(foldWords([card]));
{
  // the common case of an alerted offline device: VESTA's message of the alert tells the device's lost contact, so its
  // line takes the "Unavailable" line over (othersFirst); the window's issue line still says it, the pill still gives way
  const { issueAsTold } = await import("@/messages/messagesModel");
  const { parseVestaMessage } = await import("@/messages/announcements");
  const msg = parseVestaMessage({ seq: 71, key: "incident:171", title: "#171-P1 (new)", to: "To: Owner",
    body: "Hall lamp unavailable for 2h", status: ["⚠️ New alert"], buttons: [] });
  const lamp = { ...D.card, lines: [
    { key: "fault:t9", text: "x", story: [], alertNumber: 171, closing: null, records: [{ id: "t9", stage: "fault" }], actions: [], asked: null, openedAt: null },
    ...D.card.lines.map((l) => ({ ...l, text: "Unavailable" }))] };
  const told = issueAsTold(lamp, [msg]);
  ck("an alert whose message tells the device's lost contact takes its line over, and still holds it (CardLine.holds)",
     told.lines.length === 1 && told.lines[0].holds?.includes("unavailable:light.hall"), told.lines.map((l) => [l.key, l.text, l.holds]));
  ck("  ...the window's pill gives way when the folded line says it, and stays while it does not",
     !saysUnavailable(told) && !cardsSayState([told], "unavailable", "light.hall", "Unavailable")
     && cardsSayState([told], "unavailable", "light.hall", "new alert"), foldWords([told]));
  // the folded line of several problems says each one's state: one that does not show the device's word keeps the pill
  const quiet = { ...told, lines: [...told.lines, { ...C.card.lines[0], key: "fault:other" }] };
  ck("  ...but a folded line that does not show the word (several problems, each by its state) keeps the pill",
     /^2 problems/.test(foldWords([quiet])) && !saysUnavailable(quiet) && !cardsSayState([quiet], "unavailable", "light.hall", "Unavailable"),
     foldWords([quiet]));

  // ⚠️ "Motion detected" gives way only to an open ALERT of that device (owner: "while an alert covers that device")
  const same = (id) => id;
  ck("an open alert of the device covers its motion", alertCovers([told], ["light.hall"], same));
  ck("  ...a device's state, a fault with no alert or a late task does not",
     !alertCovers([D.card, A.card, B.card].filter(Boolean), ["light.hall", "sensor.cellar_temp", "switch.pool_pump"], same));
  ck("  ...nor an alert over (watched or closed), nor another device's alert",
     !alertCovers([{ ...told, look: "watched" }, { ...told, look: "closed" }], ["light.hall"], same) && !alertCovers([told], ["sensor.other"], same));
}

const E = seen("light.ok", { state: "on" });
ck("  ...nothing wrong: no mark, no sign, no card", E.mark === null && E.sign === null && E.cardTone === null, E);

{
  // architecture review item 5 (2026-11-13): a hidden device takes no card, badge or sign with it, and its findings
  // stay. Until then "hidden means hidden everywhere" (owner, 2026-10-25) dropped its fault and its late task too, so
  // a VESTA finding about a hidden, offline device, which exists BECAUSE it is hidden, was never seen.
  const id = "lock.old", entities = { [id]: ent(id, "locked") }, entityMap = { [id]: { entityId: id, type: "lock" } };
  const devices = devicesOf({ ids: [], hidden: new Set([id]) });
  const fmData = { ...EMPTY_FM_DATA, tickets: [ticket("t9", id, "Old lock battery low")],
    schedules: [{ id: "s1", title: "Service the old lock", entityId: id, everyDays: 30, enabled: true, createdAt: old }] };
  const problems = { devices, attentionItems: attentionOf({ devices, entities, entityMap, resolvedRooms: { [id]: "Cellar" }, fmData }).attentionItems };
  const att = attentionFor(problems, () => true);
  const cards = att.attentionGroups.map((g) => ({ title: g.title, room: g.room, opens: g.entityId ?? null }));
  const button = cockpitButtonFor(att, { entities, entityMap, resolvedRooms: { [id]: "Cellar" }, fmData });
  // owner, 2026-12-18 ("why does the room is `other` here"): a hidden device's card says its room, as any card does
  ck("a hidden device: its fault is still a Cockpit card, in the device's room, opening nothing; its late task counted in the late tasks' line",
     JSON.stringify(cards.map((c) => c.title).sort()) === JSON.stringify(["1 maintenance task requiring attention", "Old lock battery low"])
       && cards.every((c) => c.opens === null) && cards.find((c) => c.title === "Old lock battery low")?.room === "Cellar", cards);
  ck("  ...counted as any problem, and still no badge mark and no window sign: the hidden device itself has none",
     button.count === att.attentionGroups.length && button.level === "warn" && !deviceIssues(att.attentionGroups).amber.has(id)
       && issueSeverity(att.attentionGroups, [id], (x) => x) === null, { button, amber: [...deviceIssues(att.attentionGroups).amber] });
  ck("  ...and never listed: the profile's device list and its pickers leave it out (shows), its problems do not (raises)",
     !att.shows(id) && att.raises(id) && !att.devices.ids.includes(id));
  ck("  ...a profile that may not open it is told nothing of it",
     attentionFor(problems, (x) => x !== id).attentionGroups.length === 0);
  // architecture review item 8 (2026-11-13): the Tickets tab filed a hidden device's tickets under the device, one
  // card for all of them, while Open issues gave each its own card under "Other"
  const taken = [{ ...ticket("t7", id, "Old lock rattles"), status: "in_progress" }, { ...ticket("t8", id, "Old lock sticks"), status: "in_progress" }];
  const tabCards = ticketsByDevice(taken, devices.cardOfRecord);
  ck("  ...its Tickets in Progress: each a card of its own on the Tickets tab, as in Open Issues, and counted so",
     tabCards.length === 2 && attentionFor({ devices, ...attentionOf({ devices, entities, entityMap, resolvedRooms: {},
       fmData: { ...EMPTY_FM_DATA, tickets: taken } }) }, () => true).openWork.tickets.length === 2
       && recordWorkKey(fmData.tickets[0], devices.cardOfRecord) === att.attentionGroups.find((g) => g.title === "Old lock battery low")?.key,
     { tab: tabCards.map((c) => c.key), open: att.attentionGroups.map((g) => g.key) });
  const pill = recordDevicePill(taken[0], { devices, entityMap, entities, resolvedRooms: { [id]: "Cellar" } });
  ck("  ...its device named on each, opening nothing, as its Open Issues card", pill.label !== undefined && pill.opens === undefined, pill);
}

console.log("\n  every window as its profile sees the villa (architecture review N, card 5)");
{
  const id = "sensor.cellar_temp";
  const entities = { [id]: ent(id, "on") };
  const entityMap = { [id]: { entityId: id, type: "sensor" } };
  const devices = devicesOf({ ids: [id], unavailable: [] });
  const fmData = { ...EMPTY_FM_DATA, tickets: [ticket("t9", id, "Cellar temp reads wrong")] };
  const problems = { devices, attentionItems: attentionOf({ devices, entities, entityMap, resolvedRooms: {}, fmData }).attentionItems };
  const guest = (x) => x !== id, owner = () => true;
  const sign = (may) => issueSeverity(attentionFor(problems, may).attentionGroups, [id], (x) => x);
  ck("a profile that may see the device: its window's badge carries the \"!\" and its sign is amber",
     faultsFor(problems, owner).has(id) && sign(owner) === "warn");
  ck("  ...one that may not: no \"!\" in its windows, as no sign and no card in its Cockpit (they disagreed)",
     !faultsFor(problems, guest).has(id) && sign(guest) === null);
  ck("  ...the map, the same for everyone, still carries it",
     deviceIssues(attentionFor(problems, owner).attentionGroups).amber.has(id));
}

console.log("\n  a camera and its motion sensor (owner, 2026-11-07, visit #148-P1: two amber \"!\" on a camera with nothing wrong)");
{
  // the camera's detection is its linked entity, folded onto the camera's device; the fault names the detection
  const cam = "camera.cam_a", motion = "binary_sensor.cam_a_motion";
  const entities = { [cam]: ent(cam, "idle"), [motion]: ent(motion, "on") };
  const entityMap = { [cam]: { entityId: cam, type: "camera", linkedEntityId: motion } };
  const devices = devicesOf({ ids: [cam], folding: new Map([[motion, cam]]) });
  const look = (t) => {
    const fmData = { ...EMPTY_FM_DATA, tickets: [t] };
    const att = attentionFor({ devices, attentionItems: attentionOf({ devices, entities, entityMap, resolvedRooms: {}, fmData }).attentionItems }, () => true);
    const amber = deviceIssues(att.attentionGroups).amber;
    const l = deviceLook(cam, storeLookSource(entities, { entityMap, isHidden: () => false, isCritical: () => false, hasFault: (x) => amber.has(x), partsOf: () => [] }));
    return { mark: l.mark, linkPill: l.linkPill, cards: att.attentionGroups.length };
  };
  const fault = { ...ticket("t1", motion, "Camera A detection stuck"), source: "vesta_agent", origin: "alert", alertNumber: 91 };
  const F = look(fault);
  ck("a device fault on the camera's detection: ONE amber \"!\" (top-right); the other corner says the detection is on",
     F.mark === "fault" && F.linkPill === "on", F);
  const V = look({ ...fault, title: "Activity while the villa is empty", monitoredUntil: "2026-11-07T06:40:00Z" });
  ck("  ...an open visit naming the detection: no \"!\" at all, the detection's plain on pill; its card still listed",
     V.mark !== "fault" && V.linkPill === "on" && V.cards === 1, V);
}

console.log("\n  a device window's footer leaves the ticket to its issue card (UX review, 2026-12-06: Edit Ticket on the card, Open Ticket in the footer)");
ck("a card of a Ticket in Progress offers its ticket (Edit Ticket): the footer's Open Ticket gives way",
   offersTicket(overviewActions([{ id: "t1", stage: "ticket" }])));
ck("  ...a fault's card (Open Ticket) and a device's with no record alike",
   offersTicket(overviewActions([{ id: "f1", stage: "fault" }])) && offersTicket(overviewActions([], "lock.example")));

console.log("\n  a device window folds its issues to one line (owner, 2026-12-06: \"collapse the ticket/fault card (to only show 1 liner)\")");
{
  const inProgress = seen("sensor.cellar_temp", { state: "unavailable", unavailable: ["sensor.cellar_temp"],
    tickets: [{ ...ticket("t1", "sensor.cellar_temp", "Sensor_1234 has been offline for over 8d 13h."), status: "in_progress" }] }).card;
  ck("a Ticket in Progress on an offline sensor: where it stands, then what is wrong, without the name or a period",
     foldWords([inProgress]) === "Ticket in Progress · offline for over 8d 13h", foldWords([inProgress]));
  const { ticketCard, ticketSaysState } = await import("@/config/cockpitCard");
  const quietTicket = ticketCard({ ...ticket("t6", "sensor.cellar_temp", "Cellar temp reads wrong"), status: "in_progress" });
  const lostTicket = { ...quietTicket, status: [{ text: "Unavailable", tone: "tone-lost" }], lines: quietTicket.lines.map((l) => ({ ...l, state: [{ text: "Unavailable", tone: "tone-lost" }] })) };
  ck("  ...a ticket's line on a device out of contact says \"Unavailable\", so the window draws no second one; a ticket on a device that answers does not",
     ticketSaysState(lostTicket, "Unavailable") && /unavailable/i.test(foldWords([lostTicket])) && !ticketSaysState(quietTicket, "Unavailable"),
     [foldWords([lostTicket]), foldWords([quietTicket])]);
  ck("  ...a new fault says so", foldWords([A.card]) === "New Fault · offline for 9 h", foldWords([A.card]));
  const two = seen("switch.pool_pump", { state: "on",
    tickets: [{ ...ticket("t4", "switch.pool_pump", "Pump noisy"), status: "in_progress" }, ticket("t5", "switch.pool_pump", "Pump leaking")] }).card;
  ck("  ...several problems: their count, then each one's state once",
     /^2 problems · Ticket in Progress, \S/.test(foldWords([two])), foldWords([two]));
}

done("✅ one answer per device: the badge, the window's sign and the Cockpit's card agree");
