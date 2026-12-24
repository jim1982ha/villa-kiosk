// The stores for the runtime scan (README.md), generated: placeholders only. `scale` 0 = empty, 1 = a villa a few
// years old (500 tickets of 2 to 102 steps, about 0.9 MB; 350 of VESTA's messages; 400 announcements; 40 turns of the
// conversation), 3 = three times that. tests/oracles/cards_growth.mjs counts over the same sizes.
const TICKETS = 500, MESSAGES = 350;
const MIN = 60_000;
const W = ["device", "reads", "offline", "since", "the", "night", "check", "battery", "low", "door", "left", "open", "again", "villa", "answer", "pump", "power", "normal"];
const words = (n, seed) => Array.from({ length: n }, (_, i) => W[(i * 7 + seed) % W.length]).join(" ");
const KINDS = [...Array(48).fill("noted"), ...Array(21).fill(undefined), ...Array(20).fill("cleared"), ...Array(6).fill("retitled"), ...Array(5).fill("reopened")];
export function entityIds(n = 370) {
  const doms = ["sensor", "sensor", "binary_sensor", "light", "switch", "sensor", "climate", "cover"];
  return Array.from({ length: n }, (_, i) => `${doms[i % doms.length]}.room${i % 20}_thing${i}`);
}
export function fmOf(scale, base) {
  const now = Date.now(), at = (min) => new Date(now + min * MIN).toISOString();
  const ids = entityIds();
  const n = TICKETS * scale;
  const tickets = [];
  for (let i = 0; i < n; i++) {
    const age = (n - i) * 95 + 600;
    const nUp = i % TICKETS === 100 ? 102 : i % 10 < 5 ? 2 + (i % 3) : i % 10 < 9 ? 4 + ((i * 7) % 6) : 13 + ((i * 13) % 12);
    const big = i % TICKETS === 100;
    const updates = [];
    for (let k = 0; k < nUp; k++) {
      const kind = k === 0 ? undefined : k === nUp - 1 ? "cleared" : KINDS[(i * 31 + k * 17) % 100];
      updates.push({ at: at(-age + k * 7), status: k === nUp - 1 || kind === "cleared" ? "resolved" : "open", by: k % 4 === 3 ? "Owner" : "VESTA Agent", photoIds: [],
        ...(kind ? { kind } : {}), note: words(big ? 42 : 26, i + k), ...(kind === "retitled" ? { title: `Problem ${i} ${words(4, k)}`, was: `Problem ${i}` } : {}) });
    }
    const last = updates[updates.length - 1];
    tickets.push({ id: `t${i}`, title: `Problem ${i}: ${words(6, i)}`, titlePattern: `Problem {n}: ${words(6, i)}`, status: "resolved", openedAt: at(-age), resolvedAt: last.at, updatedAt: last.at,
      since: at(-age - 5), entityId: ids[(i * 13) % ids.length], deviceLabel: `Thing ${(i * 13) % ids.length}`, room: `Room ${(i * 13) % 20}`, photoIds: [], documentIds: [],
      alertNumber: 1000 + i, origin: i % 3 ? "alert" : "night", source: "vesta_agent", check: i % 3 ? "minutes" : "nightly", note: words(12, i), updates });
  }
  const completions = Array.from({ length: 72 * scale }, (_, i) => ({ id: `c${i}`, scheduleId: i % 2 ? "s-pool" : "s-ac-filters", at: at(-(i + 2) * 60 * 24), by: "Facility Manager", role: "ops", photoIds: [], note: words(10, i) }));
  return { ...base, tickets: [...tickets, ...(base.tickets ?? []).filter((t) => scale === 0 || t.status === "in_progress")], completions: [...(base.completions ?? []), ...completions] };
}
export function messagesOf(scale) {
  const now = Date.now(), at = (min) => new Date(now + min * MIN).toISOString();
  const n = MESSAGES * scale, nT = TICKETS * scale;
  return Array.from({ length: n }, (_, i) => {
    const r = i % MESSAGES, kind = r % 29 === 28 ? "thread" : r % 7 < 2 ? "note" : "incident";
    const tk = nT - 1 - Math.floor(i * 1.3);
    const nSt = r % 10 === 9 ? 10 + (r % 11) : 2 + (r % 5);
    const bodyW = r % 10 === 9 ? 420 : r % 10 > 5 ? 150 : 70;
    return { seq: i + 1, at: at(-(n - i) * 130), since: at(-(n - i) * 130 - 30), key: kind === "incident" ? `incident:${1000 + Math.max(0, tk)}` : `${kind}:${i}`,
      title: kind === "incident" ? `#${1000 + Math.max(0, tk)}-P2 ${words(5, i)}` : `Villa note ${i} ${words(3, i)}`, to: "Owner & FM", roles: ["owner", "ops"],
      lead: words(8, i), body: `<b>${words(4, i)}</b>\n${words(bodyW, i)}`, status: Array.from({ length: nSt }, (_, k) => `${words(9, i + k)} at 0${k % 10}:1${k % 6}`),
      stage: i % 9 === 0 ? "watch" : "closed", takes: [], photos: [], asked: r % 6 === 0, quiet: r % 5 === 0, mark: "", languages: {} };
  });
}
export function announcementsOf(scale, base) {
  const now = Date.now(), at = (min) => new Date(now + min * MIN).toISOString();
  const n = 400 * scale;      // about 1.3 KB a record
  const made = Array.from({ length: n }, (_, i) => {
    const ring = i % 4 === 0;
    return { seq: 0, at: at(-(n - i) * 100 - 6000), key: ring ? `ring:g${i}` : i % 4 === 1 ? `visit:g${i}` : `event:g${i}`, asked: ring, buttons: [], photos: [],
      message: `<b>${ring ? "Someone rang at the gate" : "Notice " + i + " " + words(3, i)}</b>\nTo: Owner & FM\n<blockquote>${words(i % 20 === 0 ? 700 : 110, i)}</blockquote>\n\nStatus:\n<blockquote><i>${words(8, i)}</i>\n<i>Closed at 09:12</i></blockquote>`,
      ...(i % 3 === 0 ? { device: "Gate", entity_id: "camera.gate" } : {}) };
  });
  return [...made, ...base].map((a, i) => ({ ...a, seq: i + 1 }));
}
export function turnsOf(scale) {
  const now = Date.now();
  return Array.from({ length: 40 * scale }, (_, i) => ({ seq: i + 1, key: `turn:${i}`, from: i % 2 ? "vesta" : "person", at: new Date(now - (4000 - i * 30) * MIN).toISOString(), text: words(i % 2 ? 90 : 12, i), photos: [], buttons: [] }));
}
