// A device the villa's system no longer has says so on its Inbox card, whatever else the card holds (owner,
// 2026-10-31: a lock the villa's system dropped at night, its hub no longer sharing it, showed only its old alert —
// "#…-P1 (new)", VESTA's Status lines, "Ticket opened in the Cockpit" — while its window on the map said MISSING; "the
// same way the LED strip is seen unavailable"). The card's line held the device's "Missing" with the alert folded onto
// it (one problem, one line), and the alert's card named the line by VESTA's title alone, so the word went.
//
// Driven by value through the production path: the villa's devices (villaDevices, over a states fixture), the items
// (attentionOf), the cards (groupAttention → cockpitCard), the Inbox's alert card drawn (issueAsTold → CockpitAttentionRow), and
// the counts (the top bar's Cockpit button, cockpitButtonFor). Placeholder ids.
import { ck, done } from "../consistency/check.mjs";
import { h, draw, inside, text } from "../consistency/screen.mjs";
const { villaDevices } = await import("@/config/deviceGroups");
const { onTheMap } = await import("@/config/onTheMap");
/** What is on the map, the one answer (config/onTheMap): `scene` drawn by 3D objects, the rows the villa's system has. */
const mapOf = (scene, entityMap, entities, hidden = new Set(), dismissed = new Set()) => onTheMap({ sceneEntityIds: new Set(scene),
  entityMap, inHa: (id) => !entities || id in entities, hidden, dismissed });
const { attentionOf, attentionFor } = await import("@/config/attention");
const { cockpitCard } = await import("@/config/cockpitCard");
const { NOT_IN_HA } = await import("@/utils/deviceHealth");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");
const { cockpitButtonFor } = await import("../consistency/cockpitButton.mjs");
const { CockpitAttentionRow } = await import("@/components/cockpit/IssueCard");
const { issueAsTold } = await import("@/messages/messagesModel");
const { parseVestaMessage } = await import("@/messages/announcements");

const ent = (id, state) => ({ entity_id: id, state, attributes: { friendly_name: id } });
const LOCK = "lock.placeholder_door", STRIP = "light.placeholder_strip", LAMP = "light.placeholder_lamp";
// the 3D model names all three; the villa's system has the strip (unavailable) and the lamp, not the lock any more
const mapped = new Set([LOCK, STRIP, LAMP]);
const live = { [STRIP]: ent(STRIP, "unavailable"), [LAMP]: ent(LAMP, "on") };
const alertTicket = { id: "t-1", title: "Door unlocked while vacant", status: "open", openedAt: "2026-10-30T22:00:00Z",
  photoIds: [], updates: [], entityId: LOCK, alertNumber: 7 };
const alert = parseVestaMessage({ seq: 1, key: "incident:7", title: "#7-P1 (new)", to: "Owner",
  body: "The door was unlocked while the villa was vacant.", status: ["⚠️ New alert"], buttons: [] });

function cockpit(entities, tickets = [], villaRead = true) {
  const devices = villaDevices({ entityMap: {}, deviceGroups: [], dismissed: new Set(), hidden: new Set(), suppressed: new Set(), batteries: new Set(),
    map: mapOf(mapped, {}, entities), entities, villaRead, entityDeviceIds: {}, deviceUnits: {} });
  const problems = { devices, attentionItems: attentionOf({ devices, entities, entityMap: {}, resolvedRooms: {},
    fmData: { ...EMPTY_FM_DATA, tickets } }).attentionItems };
  const view = attentionFor(problems, () => true);
  return { view, cards: view.attentionGroups.map((g) => cockpitCard(g, null)),
    button: cockpitButtonFor(view, { entities, fmData: { ...EMPTY_FM_DATA, tickets } }) };
}
const cardOf = (cards, id) => cards.find((c) => c.entityId === id);
const words = (card) => card?.lines.map((l) => l.text) ?? [];
const pills = (card) => card?.status?.map((s) => s.text) ?? [];

console.log("  a device the villa's system no longer has:");
{
  const { cards, button } = cockpit(live);
  ck(`its card carries the "${NOT_IN_HA}" pill`, pills(cardOf(cards, LOCK)).join("|") === NOT_IN_HA, pills(cardOf(cards, LOCK)));
  ck("  ...beside the strip's \"Unavailable\", in the same pill", pills(cardOf(cards, STRIP)).join("|") === "Unavailable",
     pills(cardOf(cards, STRIP)));
  ck("  ...and the top bar's Cockpit button counts it: 2 open issues, amber", button.count === 2 && button.level === "warn"
     && button.summary === "2 open issues", button);
}
{
  const { cards } = cockpit(live, [alertTicket]);
  const card = cardOf(cards, LOCK);
  ck("  ...its alert rides on that line (one problem, one line), and the card's status pill says it", card?.lines.length === 1
     && pills(card).join() === NOT_IN_HA && !card.lines[0].text.includes(NOT_IN_HA), [words(card), card?.status]);
  const drawn = draw(h(CockpitAttentionRow, { card: issueAsTold(card, [alert]), onOpenEntity() {},
    canManage: false, onEditTicket() {}, onRaiseTicket() {} }));
  // owner, 2026-11-01: never before the alert's name: one format for every card
  // owner, 2026-11-01: a state is every card's status pill, never the words of a line
  ck(`  ...and the Inbox's alert card says "${NOT_IN_HA}" in the status pill every card has, VESTA's alert name its strip's chip (as VESTA's title writes it, the record knowing no priority), its message under it`,
     /class="fm-record-status">Missing · New alert</.test(drawn) && drawn.includes('fm-record-number">#7-P1<') && !drawn.includes("(new)") && !drawn.includes(`${NOT_IN_HA}, #7`)
     && drawn.includes("The door was unlocked while the villa was vacant."), drawn);
  // architecture review 29 (2026-11-06): where its alert stands, VESTA's Status, is its state line's, said once: never
  // again under its words, the stage's mark read as the line's colour
  ck("  ...where its alert stands (VESTA's Status, \"New alert\") is its state line, once: not again under its words",
     // (its Status fold holds its room and its "To:" alone, owner 2026-12-07)
     !/⚠️ New alert/.test(drawn) && text(inside(drawn, "announcement-full-status")) === "|Other · To: Owner|", drawn);
  {
    const watched = draw(h(CockpitAttentionRow, { card: { ...issueAsTold(card, [alert]), look: "watched", nextCheck: { when: "Closes 15:06", tip: "t" } },
      onOpenEntity() {}, canManage: false, onEditTicket() {}, onRaiseTicket() {} }));
    ck("  ...on the Watch list its state is when it closes, and VESTA's Status stays under its words",
       /fm-record-status">Closes 15:06</.test(watched) && watched.includes("⚠️ New alert"), watched);
  }
  const strip = cockpit(live, [{ ...alertTicket, id: "t-2", entityId: STRIP, alertNumber: 8, title: "Strip offline" }]).cards;
  const alert8 = { ...alert, key: "incident:8", title: "#8-P2 (new)" };
  const stripDrawn = draw(h(CockpitAttentionRow, { card: issueAsTold(cardOf(strip, STRIP), [alert8]),
    onOpenEntity() {}, canManage: false, onEditTicket() {}, onRaiseTicket() {} }));
  ck("  ...an unavailable device's alert card unchanged: its alert says it is offline, no second word",
     stripDrawn.includes('fm-record-number">#8-P2<') && !stripDrawn.includes("Unavailable, #8"), stripDrawn);
}
console.log("  before the villa has been read whole:");
{
  const { cards, button } = cockpit({}, [], false);
  ck("no device is Missing or Unavailable, and nothing is counted", cards.length === 0 && button.count === 0 && button.level === "ok",
     cards.map((c) => `${c.title}: ${words(c)}`));
}

done("✅ a device the villa's system no longer has says so on its card, like an unavailable one");
