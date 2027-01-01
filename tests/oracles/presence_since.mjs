// THE PRESENCE WINDOW'S TIMES, FOR A PROFILE THAT IS NOT GIVEN THE PEOPLE (owner, 2026-12-25: "Latest movement · quiet
// since" and nothing after it). The villa keeps the people from a guest or staff session and refuses their history; the
// window asked for it, and that one refusal emptied every other time of the window.
import { h, draw, text } from "../consistency/screen.mjs";
import { ck, done } from "../consistency/check.mjs";
const { presenceOf, presenceWatched, presenceWhy } = await import("@/config/presence");
const { PresencePanel } = await import("@/components/hud/PresenceTile");
const { answerOnceRead, loadHistory, stateSinceAnswer, stateSinceRequests } = await import("@/ha/historySource");
const { momentText } = await import("@/utils/dateText");

const MIN = 60_000, now = Date.now(), quiet = now - 12 * MIN, home = now - 90 * MIN;
const EMPTY = "binary_sensor.example_empty", STAGE = "sensor.example_stage", MOTION = "binary_sensor.example_motion", WHO = "person.example";
const ent = (id, state, attributes = {}) => ({ entity_id: id, state, attributes, last_changed: new Date(now - MIN).toISOString() });
const given = Object.fromEntries([
  ent(EMPTY, "off", { people: [WHO], sensors: [MOTION], stage_sensor: STAGE }),
  ent(STAGE, "occupied", { stages: [["occupied", "Someone home"], ["empty", "Empty"]] }),
  ent(MOTION, "off", { friendly_name: "Hall motion" }),
].map((e) => [e.entity_id, e]));
const row = (state, t) => ({ state, last_changed: new Date(t).toISOString() });
const ROWS = { [MOTION]: [row("on", quiet - MIN), row("off", quiet)], [STAGE]: [row("empty", home - MIN), row("occupied", home)] };
/** The villa's history, refusing `refused` as the proxy does (403). */
const port = (refused, asked = []) => ({
  stateRows: async (id) => { asked.push(id); if (refused.includes(id)) throw new Error("History request failed: 403"); return ROWS[id] ?? []; },
  getStatisticsDuringPeriod: async () => ({}), keptFrom: async () => now - 10 * 24 * 60 * MIN,
});
const read = async (ids, p) => {
  const data = await loadHistory(p, stateSinceRequests(ids, ids.filter((id) => !given[id])), now);
  return (id) => answerOnceRead(stateSinceAnswer(data, id, given[id]), "ready", null);
};
const shown = (sinceOf, rooms = { [MOTION]: "Hall" }) => {
  const why = presenceWhy(EMPTY, given, sinceOf, {}, rooms);
  return text(draw(h(PresencePanel, { presence: presenceOf(EMPTY, given), when: "", why, showPeople: false, showMovement: true,
    canOpen: () => false, onOpenEntity() {}, onClose() {} })));
};

const asked = [];
const screen = shown(await read(presenceWatched(EMPTY, given), port([WHO], asked)));
ck("the people this profile is not given are not asked for", !asked.includes(WHO) && asked.includes(MOTION), asked);
ck("the latest movement says its room and its time, not the sensor's name",
  screen.includes(momentText(quiet)) && /Hall/.test(screen) && !/Hall motion|No Motion/.test(screen), screen);
ck("the heading says its time", screen.includes(`since ${momentText(home)}`), screen);

const partial = await read([MOTION, STAGE], port([STAGE]));
ck("one history refused: the others keep their time", partial(MOTION)?.at === quiet && partial(STAGE) === null, [partial(MOTION), partial(STAGE)]);

const none = shown(() => null);
ck("a sensor in no room: its own name", shown(() => null, {}).includes("Hall motion"));
ck("no time known: \"No Motion\", never \"since\" and nothing", /No Motion/.test(none) && !/since/.test(none), none);
// the other window that reads one history: a device the villa no longer has ("last seen", useLastSeen)
const { missingAdvice } = await import("@/utils/deviceHealth");
const gone = await loadHistory(port(["lock.example_gone"]), { seen: { kind: "lastSeen", ids: ["lock.example_gone"] } }, now);
const seen = (status) => answerOnceRead(gone.seen["lock.example_gone"], status, "unknown");
ck("a missing device whose history is refused: its window still gives its advice, not a wait without end",
  seen("ready") === "unknown" && missingAdvice(true, seen("ready")).length > 0, seen("ready"));
ck("  ...and waits only while the read runs", seen("loading") === "loading");
done();
