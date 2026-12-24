// Generated stores at a chosen size, for the oracles that read the cards over many records (cards_kept.mjs at the
// owner's size; cards_growth.mjs at that size and three times it). Placeholders only: nothing here is a real villa's.
//
//   const s = storesOf({ tickets: 500, messages: 350 });   // s.ids, s.entities, s.tickets, s.messages, s.ticket(i), s.at(min)
//
// ⚠️ MORE RECORDS ARE MORE HISTORY, NOT MORE GOING WRONG NOW: whatever `tickets` is, the six newest are open and the
// tickets in progress are among the newest 500 (every ninth), as a villa's past grows while its present does not. The
// devices are the same villa at every size: 400, the first 300 named by records, the rest by none.
export const STORES_NOW = new Date(2026, 11, 24, 20, 0).getTime();
const RECENT = 500, DEVICES = 400;
/** How many of the devices the records name: `ids.slice(0, WITH_RECORDS)`; the others are on no card. */
export const WITH_RECORDS = 300;

export function storesOf({ tickets: nTickets = 500, messages: nMessages = 350, now = STORES_NOW } = {}) {
  const at = (min) => new Date(now + min * 60_000).toISOString();
  const ids = Array.from({ length: DEVICES }, (_, i) => `${["light", "switch", "sensor", "lock"][i % 4]}.room${i % 20}_thing${i}`);
  const entities = Object.fromEntries(ids.map((id, i) => [id, { entity_id: id, state: i % 2 ? "on" : "off",
    attributes: { friendly_name: `Thing ${i}` }, last_changed: at(-300), last_updated: at(-300), context: { id: "" } }]));
  const ticket = (i) => {
    const age = (nTickets - i) * 90, open = i >= nTickets - 6, recent = i - (nTickets - RECENT);
    const taken = recent >= 0 && recent % 9 === 0 && !open;
    const updates = [{ at: at(-age), status: "open", photoIds: [], by: "VESTA", note: `Problem ${i} began` },
      { at: at(-age + 5), status: "open", photoIds: [], by: "VESTA", kind: "noted", note: "read again" },
      ...(taken ? [{ at: at(-age + 10), status: "in_progress", photoIds: [], by: "Owner", who: "Owner" }] : []),
      ...(!open && !taken ? [{ at: at(-age + 15), status: "resolved", photoIds: [], by: "Owner", note: "done" }] : [])];
    const last = updates[updates.length - 1];
    return { id: `t${i}`, title: `Problem ${i}`, openedAt: at(-age), entityId: ids[(i * 7) % WITH_RECORDS], photoIds: [], source: "vesta_agent",
      origin: "alert", check: "minutes", alertNumber: 1000 + i, alertPriority: "P2", room: `Room ${i % 20}`,
      status: last.status, ...(last.status === "resolved" ? { resolvedAt: last.at, confirmsBy: at(-age + 45) } : {}), updates };
  };
  // VESTA's messages: one per record, the oldest records first
  const messages = Array.from({ length: nMessages }, (_, i) => ({ seq: i + 1, at: at(-(nMessages - i) * 40), title: `#${1000 + i}-P2 problem`, to: "Owner",
    text: `words of message ${i}`, status: "Closed", photos: [], key: `incident:${1000 + i}`, buttons: [], feed: "vesta", story: [], record: `t${i}` }));
  return { at, ids, entities, ticket, tickets: Array.from({ length: nTickets }, (_, i) => ticket(i)), messages };
}
