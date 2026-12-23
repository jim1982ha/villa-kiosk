// tests/consistency/page_reads.mjs
// The page's side of a check that starts in the add-on (tests/store-doors.py came_back_same_as_whole): the answers the
// real add-on gave one page, read by the page's own reader of that feed and held by its own rule, compared with what a
// whole read at that moment makes the page hold. Every feed the add-on's one door answers (supervisor-proxy
// _feed_handler): the villa's announcements and VESTA's messages (fetchAnnouncements, fetchVestaMessages; held by
// AnnouncementsContext feedAfter) and VESTA's conversation (fetchConversation; held by conversationModel mergeTurns,
// as ConversationContext does).
//
//   stdin:  [{ feed: "announcements" | "messages" | "turns", steps: [{ body, full, missed, whole? }] }]   one per page;
//           `body`: the add-on's answer to the read, `full`: a whole read, `missed`: a return's read (feed.ts
//           watchFeed), `whole`: the add-on's answer to a whole read made at that same moment by the same profile
//   stdout: [[{ step, same, held, whole, announced }]]      for each step that has a `whole`; `announced`: how many
//           reads were announced so far (the conversation announces none: 0)
//
//   node --no-warnings --import ./tests/consistency/register.mjs tests/consistency/page_reads.mjs < reads.json

const doc = new EventTarget(); doc.hidden = false;
globalThis.document = doc;
globalThis.window = Object.assign(new EventTarget(), { location: { pathname: "/", href: "http://kiosk/", origin: "http://kiosk" } });

const { fetchAnnouncements, fetchVestaMessages } = await import("@/messages/announcements");
const { feedAfter, NO_FEED } = await import("@/messages/AnnouncementsContext");
const { fetchConversation } = await import("@/messages/conversation");
const { mergeTurns } = await import("@/messages/conversationModel");

/** A message feed's page: what it holds and what it announced. */
const messages = (fetchIt) => ({
  fetchIt, empty: NO_FEED,
  after: (page, got, full, missed) => feedAfter(page, got.items, full, got.first, got.kept, missed),
  held: (page) => page.kept, announced: (page) => page.fresh?.n ?? 0,
});
const FEEDS = {
  announcements: messages(fetchAnnouncements),
  messages: messages(fetchVestaMessages),
  turns: { fetchIt: fetchConversation, empty: [], after: (page, got, full) => mergeTurns(page, got.items, full, got.first, got.kept),
    held: (page) => page, announced: () => 0 },
};

let answer = null;
globalThis.fetch = async () => new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });

let input = "";
for await (const chunk of process.stdin) input += chunk;
const out = [];
for (const { feed, steps } of JSON.parse(input)) {
  const f = FEEDS[feed];
  /** The add-on's answer `body`, as the page's reader of this feed reads it. */
  const read = async (body, after, atOnce) => { answer = body; return f.fetchIt(after, new AbortController().signal, atOnce); };
  let page = f.empty, last = null;
  const told = [];
  for (const [i, step] of steps.entries()) {
    const got = await read(step.body, step.full ? null : last, step.missed === true);
    page = f.after(page, got, step.full === true, step.missed === true);
    last = got.last;
    if (step.whole === undefined) continue;
    const whole = f.held(f.after(f.empty, await read(step.whole, null, false), true, false));
    told.push({ step: i, same: JSON.stringify(f.held(page)) === JSON.stringify(whole), held: f.held(page), whole, announced: f.announced(page) });
  }
  out.push(told);
}
process.stdout.write(JSON.stringify(out));
