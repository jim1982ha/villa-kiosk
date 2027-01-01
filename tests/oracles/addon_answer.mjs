// The add-on's own reason, said where a question or a press did not go (storeSave.answerSaid; architecture review
// 2026-12-05): "Not sent, try again" was said for a recording with no sound, a profile that does not talk to VESTA,
// or VESTA not running, a retry that fails the same way.
import { ck, done } from "../consistency/check.mjs";
const { askVesta } = await import("@/messages/conversation");
const { pressOf, pressedRow } = await import("@/messages/announcements");
const { pressesOf } = await import("@/messages/presses");

globalThis.window = globalThis.window ?? { location: { pathname: "/" } };     // the page's address, as announcements.mjs gives it
const answer = (status, error) => async () => ({ ok: status < 300, status, json: async () => (error ? { error } : {}) });

const noSound = await askVesta(new Blob(["x"]), answer(400, "This recording has no sound."));
ck("a spoken question refused says the add-on's reason", noSound.outcome === "failed" && noSound.said === "This recording has no sound.", noSound);
const off = await askVesta("hello", answer(503, "VESTA is not running."));
ck("VESTA not running: its kind and the add-on's words", off.outcome === "offline" && off.said === "VESTA is not running.", off);
const terse = await askVesta("hello", answer(400, "a question names text"));
ck("a reason written for a program, not a person, is not shown", terse.outcome === "failed" && terse.said === undefined, terse);
ck("a question that went says nothing", (await askVesta("hello", answer(200))).said === undefined);

const rec = { key: "turn:1", seq: 1, buttons: [{ command: "yes", label: "Yes" }], feed: "turn" };
const busy = await pressOf(rec, "yes", answer(429, "Request limit reached. Retry in one minute."));
ck("a press refused says the add-on's reason", busy.outcome === "failed" && busy.said === "Request limit reached. Retry in one minute.", busy);
const presses = pressesOf((a, c) => pressOf(a, c, answer(503, "VESTA is not running.")));
presses.press(rec, "yes");
await new Promise((r) => setTimeout(r, 10));
const row = pressedRow(rec.buttons, presses.get(rec), undefined, presses.whyFailed(rec));
ck("...and its row of buttons says it, the buttons given back", row.said === "VESTA is not running." && row.buttons.length === 1, row);
ck("with no reason given, the row still says to try again", pressedRow(rec.buttons, { yes: "failed" }).said === "Send Failed, Retry");
done();
