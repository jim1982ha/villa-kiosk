// What each way of asking VESTA can do now (src/messages/askReadiness.ts; owner 2026-12-04, architecture review
// 2026-12-05): the VESTA Agent says which part is down; the talk button is marked only when talking cannot work, the
// typed Ask when the AI cannot answer, and every reason is written in the conversation.
import { ck, done } from "../consistency/check.mjs";
const { askProblems, askReadiness } = await import("@/messages/askReadiness");

const read = (ask) => ({ items: [], last: 0, first: 0, kept: null, said: { vesta: "online", ...(ask === undefined ? {} : { ask }) } });
const ready = (ask) => askReadiness(askProblems(read(ask)));
const HEARD = { link: "heard", say: "VESTA cannot hear a spoken question." };
const ANSWERED = { link: "answered", say: "VESTA cannot answer: Anthropic refused the API key." };
const ALOUD = { link: "aloud", say: "VESTA cannot answer aloud. Its answers come as text." };

const aloud = ready([ALOUD]);
ck("the voice alone down: talking and typing both work, the reason is written", aloud.talk.length === 0 && aloud.type.length === 0 && aloud.notes[0] === ALOUD.say, aloud);
const heard = ready([HEARD]);
ck("the speech-to-text down: talking stops, typing works", heard.talk[0] === HEARD.say && heard.type.length === 0, heard);
const ai = ready([ANSWERED]);
ck("the AI down: talking and typing both stop", ai.talk[0] === ANSWERED.say && ai.type[0] === ANSWERED.say, ai);
const old = ready(["VESTA cannot hear a spoken question."]);
ck("an Agent that names no part (before this agreement): both stop, as the button did", old.talk.length === 1 && old.type.length === 1, old);
ck("nothing stops a question, or the add-on does not say: nothing marked", ready([]).notes.length === 0 && ready(undefined).notes.length === 0);
ck("anything that is not a sentence is left out", ready(["", 3, null, { link: "heard" }, "x"]).notes.join() === "x");
ck("a part the page does not know names no part (it stops both)", ready([{ link: "other", say: "y" }]).type[0] === "y");
done();
