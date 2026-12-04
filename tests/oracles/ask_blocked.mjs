// What stops a question asked now, as the "Ask VESTA" button says it (owner, 2026-12-04): the VESTA Agent's own
// sentences, read from the conversation's feed; an add-on or an Agent that says none marks nothing.
import { ck, done } from "../consistency/check.mjs";
const { askBlocked, blockedSaid } = await import("@/messages/conversation");

const read = (ask) => ({ items: [], last: 0, first: 0, kept: null, said: { vesta: "online", ...(ask === undefined ? {} : { ask }) } });
const two = ["VESTA cannot hear a spoken question: the villa's speech-to-text is not running.",
  "VESTA cannot answer aloud: the villa's voice is not running. Its answers come as text."];
ck("each sentence the Agent says is one the button says", JSON.stringify(askBlocked(read(two))) === JSON.stringify(two), askBlocked(read(two)));
ck("...said one after the other in its tip", blockedSaid(two) === `${two[0]} ${two[1]}`, blockedSaid(two));
ck("nothing stops a question: no mark", askBlocked(read([])).length === 0);
ck("an add-on that does not say (before this version): no mark", askBlocked(read(undefined)).length === 0);
ck("anything that is not a sentence is left out", JSON.stringify(askBlocked(read(["", 3, null, "x"]))) === '["x"]', askBlocked(read(["", 3, null, "x"])));
ck("a list in another shape: no mark", askBlocked(read("down")).length === 0);
done();
