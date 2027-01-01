// A BUTTON WITH A TAP AND A HOLD SAYS BOTH, THE SAME WAY EVERYWHERE (owner, 2026-12-14: "A press-and-hold button's
// words written once … Its tip, its screen-reader words and its Quick tips line come from there"; and yes to "Replace
// [the dot line] with a line naming the buttons that do something on a hold"). Read as a person reads the villa view
// drawn over the pretend villa (tests/consistency/villa.mjs): the tip a mouse reads, the words a screen reader says
// after the button's name, and the Quick tips, never the source.
import { register } from "node:module";
import { ck, done } from "../consistency/check.mjs";
// the 3D view's file never arrives here, as in app_opens.mjs: the same first frame on every machine
register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === "@/components/canvas/BabylonCanvas") {
      return { url: "data:text/javascript," + encodeURIComponent("const never = new Promise(() => {}); export default function BabylonCanvas() { throw never; }"), shortCircuit: true };
    }
    return next(specifier, context);
  }`));
import { pretendDevice, pretendVilla } from "../consistency/villa.mjs";
pretendDevice({ search: "?view=3d" });
const React = (await import("react")).default;
const { renderToString } = await import("react-dom/server");
const { default: App } = await import("@/App");
const { h, drawAs, text } = await import("../consistency/screen.mjs");
const { default: FirstRunTips } = await import("@/components/hud/FirstRunTips");
const holds = await import("@/config/holdActions");

const unescape = (s) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const attr = (tag, a) => { const v = new RegExp(`\\s${a}="([^"]*)"`).exec(tag)?.[1]; return v === undefined ? undefined : unescape(v); };

/** The villa view as `role` sees it: every button (its tag) and the words of each element by id. */
async function villaView(role) {
  const err = console.error;
  console.error = () => {};
  try {
    const html = renderToString(React.createElement(App, { world: await pretendVilla({ role }) }));
    const buttons = [...html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
    const byId = (id) => {
      const m = new RegExp(`<(\\w+)[^>]*\\sid="${id}"[^>]*>([\\s\\S]*?)</\\1>`).exec(html);
      return m ? text(m[2]).replace(/^\||\|$/g, "") : null;
    };
    return { buttons, byId };
  } finally {
    console.error = err;
  }
}

/** "Name: tap X, hold Y" or "Tap X, hold Y": the tap's and the hold's words, null when the tip has no hold. */
const tapHoldOf = (words) => {
  const m = /(?:^|: )tap (.+?), hold(?: or right-click)? (.+?)(?:\.|$)/i.exec(words ?? "");
  return m ? { tap: m[1], hold: m[2] } : null;
};

console.log("\n  each button with a tap and a hold, as defined once:");
const defined = [["Home", holds.HOME], ["Rooms", holds.ROOMS], ["a floor of the Rooms ring", holds.FLOOR],
  ["a hidden family's button", holds.family("Light", true)], ["a shown family's button", holds.family("Light", false)],
  ["Enter a Question", holds.ASK_VESTA]];
for (const [who, c] of defined) {
  const tip = tapHoldOf(holds.holdTip(c)), hint = tapHoldOf(holds.holdHint(c));
  ck(`${who}: its tip and its screen-reader words both say what a tap and a hold do, in the same words`,
     !!tip && !!hint && tip.tap === hint.tap && tip.hold === hint.hold && tip.tap.length > 0 && tip.hold.length > 0,
     { tip: holds.holdTip(c), hint: holds.holdHint(c) });
}
ck("  ...a hidden family's tap shows it, a shown family's hides it",
   /^to show /.test(holds.family("Light", true).tap) && /^to hide /.test(holds.family("Light", false).tap));

console.log("\n  the owner's villa view (3D), as drawn:");
const view = await villaView("owner");
const home = view.buttons.find((b) => attr(b, "aria-label") === "Go to this device's default overview view");
const rooms = view.buttons.find((b) => /^Rooms\b/.test(attr(b, "aria-label") ?? ""));
const familyButtons = view.buttons.filter((b) => / devices on the map$/.test(attr(b, "aria-label") ?? ""));
const asks = view.buttons.filter((b) => /^Enter a Question/.test(attr(b, "aria-label") ?? ""));
ck("the home icon, Rooms and the family buttons are drawn", !!home && !!rooms && familyButtons.length > 0,
   { home: !!home, rooms: !!rooms, families: familyButtons.length });
for (const [who, b] of [["the home icon", home], ["Rooms", rooms], ...familyButtons.map((f) => [attr(f, "aria-label"), f])]) {
  if (!b) continue;
  const tip = tapHoldOf(attr(b, "data-tip"));
  const said = view.byId(attr(b, "aria-describedby") ?? "-");
  const hint = tapHoldOf(said);
  ck(`${who}: its tip says the tap and the hold, and a screen reader hears the same words after its name`,
     !!tip && !!hint && tip.tap === hint.tap && tip.hold === hint.hold, { tip: attr(b, "data-tip"), said });
}
ck("  ...the home icon wears no dot of its own (the Quick tips name the buttons with a hold instead)",
   !!home && !/has-hold-action/.test(attr(home, "class") ?? ""), home);
// on Node the page cannot record: Ask VESTA opens the conversation, with no hold to teach
const askTalks = asks.some((b) => tapHoldOf(attr(b, "aria-label")) !== null);
ck("Enter a Question where the page cannot record says no hold", asks.every((b) => attr(b, "aria-label") === "Enter a Question"),
   asks.map((b) => attr(b, "aria-label")));

console.log("\n  the Quick tips name the buttons with a hold this screen draws:");
const tipsLine = (html) => /Press and hold (.+?) to do more\./.exec(text(html).replace(/\|/g, ""))?.[1] ?? null;
const named = (line) => line?.split(/, | or /) ?? [];
const drawn = [...(home ? ["Home"] : []), "Rooms", ...(familyButtons.length ? ["a family button"] : []),
  ...(askTalks ? ["Enter a Question"] : [])];
const ownerTips = await drawAs("owner", h(FirstRunTips, { onClose() {}, places: { has3d: !!home, families: familyButtons.length } }));
const ownerLine = tipsLine(ownerTips);
ck("the owner's Quick tips: one line naming exactly the buttons with a hold drawn, in their order",
   named(ownerLine).join() === drawn.join(), { ownerLine, drawn });
ck("  ...no dot is taught any more", !/\bdot\b/.test(text(ownerTips)), text(ownerTips));
const roomsWords = tapHoldOf(attr(rooms, "data-tip"));
const ownerText = text(ownerTips).replace(/\|/g, "");
ck("  ...the Rooms line says what Rooms' tap and hold do, in its tip's words",
   !!roomsWords && ownerText.includes(roomsWords.tap) && ownerText.includes(roomsWords.hold), { roomsWords, ownerText });
const floor = tapHoldOf(holds.holdTip(holds.FLOOR));
ck("  ...and what a floor's tap and hold do, in the floor's own words",
   !!floor && ownerText.includes(floor.tap) && ownerText.includes(floor.hold), { floor, ownerText });
const pictures = tipsLine(await drawAs("owner", h(FirstRunTips, { onClose() {}, places: { has3d: false, families: 0 } })));
ck("the villa pictures with no family button: the Quick tips name Rooms alone (no home icon there)",
   named(pictures).join() === "Rooms", pictures);
const guestTips = await drawAs("guest", h(FirstRunTips, { onClose() {}, places: { has3d: true, families: 3 } }));
ck("a guest's Quick tips teach no hold line, as before", tipsLine(guestTips) === null, text(guestTips));

done("✅ every button with a tap and a hold says both, its tip and its screen-reader words alike; the Quick tips name them");
