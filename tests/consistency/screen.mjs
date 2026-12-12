// Draw a screen and read it — the one harness the oracles draw with (architecture review, round two, 2026-10-17).
//
// A check that draws what the owner sees fails only when what they see changes; one that matches the code's text
// breaks when code moves and passes when the screen is wrong (165 of 208 checks did that). Three oracles had their own
// copy of this harness; they import it from here now.
//
//   import { h, draw, inside, text } from "../consistency/screen.mjs";
//   const html = draw(h(SomeScreen, props));          // the markup React renders, as a string, in the pretend villa
//   drawAs("guest", h(SomeScreen, props))             // ...as another profile (owner | ops | guest)
//   inside(html, "fm-record-head")                    // the markup of the first element with that class
//   text(html)                                        // what a reader sees: words, an [icon] for each svg, "|" between
//   switchNamed(html, "Ceiling schedule")             // that switch as drawn: { label, checked, disabled, fill }
//
// The alias hook (the `@/` imports, .tsx screens, stylesheets emptied) is registered once for the run (register.mjs).
import { pretendVilla, withinVilla } from "./villa.mjs";
const React = (await import("react")).default;
const { renderToStaticMarkup } = await import("react-dom/server");

export { React };
export const h = React.createElement;

/** The pretend villa for each profile, made once (tests/consistency/villa.mjs). */
const worlds = new Map();
const PIECE = "vesta-check-piece";

/** The markup `el` draws as `role`, a piece of the villa view in the pretend villa: under every provider the app sets
 *  up (App `piece`), so it reads what it reads in the app, and a read outside its provider throws as it would there
 *  (architecture review round 3, 2026-12-06: the stand-ins that answered such a read are gone). */
export async function drawAs(role, el) {
  if (!worlds.has(role)) worlds.set(role, await pretendVilla({ role }));
  return pieceOf(renderToStaticMarkup(await withinVilla(worlds.get(role), h(PIECE, null, el))));
}
const pieceOf = (html) => html.slice(html.indexOf(`<${PIECE}>`) + PIECE.length + 2, html.lastIndexOf(`</${PIECE}>`));

const owner = await pretendVilla({ role: "owner" });
const { default: App } = await import("@/App");
/** The markup `el` draws, as the owner, in the pretend villa (drawAs). */
export const draw = (el) => pieceOf(renderToStaticMarkup(h(App, { world: owner, piece: h(PIECE, null, el) })));

/** The markup between the first element whose class starts with `cls` and its own closing tag — exact for nested
 *  divs; "" when there is none. */
export function inside(html, cls) {
  const at = html.indexOf(`class="${cls}`);
  if (at < 0) return "";
  let depth = 0;
  const i = html.lastIndexOf("<", at);
  const tag = /^<(\w+)/.exec(html.slice(i))[1];
  for (const m of html.slice(i).matchAll(new RegExp(`<(\\/?)${tag}\\b[^>]*>`, "g"))) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(i, i + m.index + m[0].length);
  }
  return html.slice(i);
}

/** The switch a person knows by `name` (a row's name: "Ceiling schedule"), as it is drawn: whether it says on
 *  (`checked`, a toggle's aria-checked; a padlock has none), what it says (`label`), whether it can be thrown and the
 *  fill it wears (SwitchFace.switchFill); null when the markup has none. Found by its spoken name, never by the code's
 *  classes, so it fails only when the switch a person sees changes. */
export function switchNamed(html, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tag = new RegExp(`<button\\b[^>]*\\baria-label="${esc}: [^"]*"[^>]*>`).exec(html)?.[0];
  if (!tag) return null;
  const attr = (a) => new RegExp(`\\s${a}="([^"]*)"`).exec(tag)?.[1];
  return { label: attr("aria-label"), checked: attr("aria-checked"), disabled: attr("disabled") !== undefined,
    fill: /--switch-fill:\s*([^;"]+)/.exec(attr("style") ?? "")?.[1]?.trim() };
}

/** What a reader sees: the words, each icon as [icon], "|" where one element's words end and the next begin. */
export const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, "[icon]").replace(/<[^>]+>/g, "|").replace(/\|+/g, "|")
  .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** A plain button, for a card's actions. */
export const btn = (label) => h("button", { type: "button", className: "btn" }, label);
