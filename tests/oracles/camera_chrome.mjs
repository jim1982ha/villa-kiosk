// When the camera window's controls show and hide (cameraChrome, architecture review 2026-12-13, item 2): a press on
// any control restarts the 10s countdown (owner, 2026-12-11: "each touch or click is not taking into account into the
// timer to display the button"), a tap on the picture toggles, a drag does not, a hold freezes then re-arms.
import { ck, done } from "../consistency/check.mjs";
const { CHROME_START, CHROME_IDLE_MS, TAP_SLOP_PX, TAP_MAX_MS, chromeNext, chromeShown } =
  await import("@/components/panels/cameraChrome");

/** Plays inputs `[at, input]` from the start; returns whether the controls are on screen at `when`. */
const play = (steps, when) => {
  let s = CHROME_START;
  for (const [at, input] of steps) s = chromeNext(s, input, at);
  return chromeShown(chromeNext(s, { kind: "time" }, when));
};
const finger = (kind, on, x = 100, y = 100) => ({ kind, pointer: "touch", on, x, y });
const tapAt = (at, on = "picture") => [[at, finger("down", on)], [at + 50, finger("up", on)]];

ck("nothing shows on first open", play([], 0) === false);
ck("a mouse move shows the controls", play([[0, { kind: "move", pointer: "mouse" }]], 1) === true);
ck("  ...and the countdown hides them", play([[0, { kind: "move", pointer: "mouse" }]], CHROME_IDLE_MS) === false);
ck("  ...a finger moving over the window shows nothing", play([[0, { kind: "move", pointer: "touch" }]], 1) === false);
ck("a key counts like the mouse", play([[0, { kind: "key" }]], 1) === true
  && play([[0, { kind: "key" }]], CHROME_IDLE_MS) === false);
{
  const shown = [[0, { kind: "move", pointer: "mouse" }]];
  const pressed = [...shown, [8_000, finger("down", "control")]];
  ck("a press on a control restarts the countdown", play(pressed, CHROME_IDLE_MS + 1_000) === true
    && play(pressed, 8_000 + CHROME_IDLE_MS) === false);
  ck("  ...a press on a control shows hidden controls", play([[0, finger("down", "control")]], 1) === true);
  ck("  ...and never hides them", play([...shown, ...tapAt(1_000, "control")], 2_000) === true);
}
ck("a tap on the picture shows the controls", play(tapAt(0), 100) === true);
ck("  ...a second tap hides them", play([...tapAt(0), ...tapAt(1_000)], 1_100) === false);
ck("  ...a mouse click on the picture toggles nothing", play([
  [0, { kind: "down", pointer: "mouse", on: "picture", x: 1, y: 1 }],
  [50, { kind: "up", pointer: "mouse", on: "picture", x: 1, y: 1 }]], 100) === false);
ck("a drag on the picture does not toggle (a pan, a pinch, a swipe to the next camera)", play([
  [0, finger("down", "picture", 100, 100)], [200, finger("up", "picture", 100 + TAP_SLOP_PX + 1, 100)]], 300) === false);
ck("  ...nor a press held longer than a tap", play([
  [0, finger("down", "picture")], [TAP_MAX_MS + 1, finger("up", "picture")]], TAP_MAX_MS + 2) === false);
ck("  ...nor a press the browser cancelled", play([
  [0, finger("down", "picture")], [20, { kind: "cancel" }], [50, finger("up", "picture")]], 100) === false);
{
  const held = [[0, { kind: "move", pointer: "mouse" }], [1_000, { kind: "hold", held: true }]];
  ck("a hold freezes the countdown", play(held, 60_000) === true);
  const released = [...held, [30_000, { kind: "hold", held: false }]];
  ck("  ...letting go re-arms it from then", play(released, 30_000 + CHROME_IDLE_MS - 1) === true
    && play(released, 30_000 + CHROME_IDLE_MS) === false);
  ck("  ...a hold that never started leaves the first open hidden", play([[0, { kind: "hold", held: false }]], 1) === false);
}
done("✅ the camera window's controls show and hide by one rule");
