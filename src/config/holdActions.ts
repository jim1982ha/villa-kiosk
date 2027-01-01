// src/config/holdActions.ts
// Every button that does one thing on a tap and another on a hold, written ONCE (owner, 2026-12-14: "A press-and-hold
// button's words written once"): what a tap does, what a hold does, how the Quick tips call it. Its tip, its
// screen-reader words and its Quick tips line are made here from those words, so they cannot disagree.
// ⚠️ NO DOT ANY MORE: the "hold does more" dot (.has-hold-action) was on the home icon alone, until a default view was
// saved, and the Quick tips taught it; the Quick tips now name the buttons a hold works on (holdNames).

/** A button as the Quick tips name it; proper: its own name, drawn bold ("Rooms"), else a description. */
export interface HoldName { words: string; proper: boolean }

/** One button with a tap and a hold. */
export interface HoldControl {
  /** Its name, before its tip ("Rooms: tap…"); none where the tap's words name it already, or its own label does. */
  name?: string;
  /** What a tap does, as said after "tap" ("for the floors"). */
  tap: string;
  /** What a hold does, as said after "hold" ("for the list of every room"). */
  hold: string;
  /** Enter or Space held is a hold too (hooks/useTapOrHold); false: a finger or the mouse only. */
  keys: boolean;
  /** A right-click does what the hold does. */
  rightClick?: boolean;
  /** How the Quick tips call it in "Press and hold …"; none: not named there. */
  called?: HoldName;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "tap …, hold …": the one sentence every copy of a button's words is made of. */
export const tapAndHold = (c: HoldControl) => `tap ${c.tap}, hold${c.rightClick ? " or right-click" : ""} ${c.hold}`;

/** What a mouse over it reads (the app's tip). */
export const holdTip = (c: HoldControl) => c.name ? `${c.name}: ${tapAndHold(c)}` : capital(tapAndHold(c));

/** What a screen reader says after its name: the same sentence, and how a keyboard holds. */
export const holdHint = (c: HoldControl) =>
  `${capital(tapAndHold(c))}.${c.keys ? " To hold, keep Enter or Space pressed." : ""}`;

/** The app icon at the top left (hud/useHomeAnchor), on the 3D view. */
export const HOME: HoldControl = {
  name: "Home", tap: "to display this device's default view", hold: "to save the current view as default", keys: true,
  rightClick: true, called: { words: "Home", proper: true },
};

/** The Rooms button (the grid icon, left column): a tap opens the ring of floors, a hold the Rooms window. */
export const ROOMS: HoldControl = {
  name: "Rooms", tap: "to display the floors", hold: "to list all rooms", keys: true,
  called: { words: "Rooms", proper: true },
};

/** A floor on the Rooms ring (RadialRoomMenu): its own name is its label. */
export const FLOOR: HoldControl = { tap: "to display this floor", hold: "to list its rooms", keys: true };

const FAMILY_BUTTON: HoldName = { words: "a category button", proper: false };

/** A family's button in the top bar: a tap shows or hides its devices on the map, a hold lists them. */
export const family = (label: string, hidden: boolean): HoldControl => ({
  tap: `to ${hidden ? "show" : "hide"} ${label} devices on the map`, hold: "to list them", keys: true,
  called: FAMILY_BUTTON,
});

/** Ask VESTA where the page can record (messages/TalkButton): a tap opens the conversation, a hold talks. The hold is
 *  a finger's or the mouse's (the session records while it is down). */
export const ASK_VESTA: HoldControl = {
  name: "Ask VESTA", tap: "to open", hold: "to speak", keys: false, called: { words: "Ask VESTA", proper: true },
};

/** Where the buttons with a hold are drawn: the 3D view (the home icon), how many family buttons the top bar has, and
 *  whether Ask VESTA is shown on a page that can record. */
export interface HoldPlaces { has3d: boolean; families: number; askTalks: boolean }

/** The buttons with a hold drawn in the villa view, as the Quick tips name them, in the owner's order (2026-12-14:
 *  "Press and hold Home, Rooms, a family button or Ask VESTA to do more"). */
export function holdNames({ has3d, families, askTalks }: HoldPlaces): HoldName[] {
  return [
    ...(has3d ? [HOME] : []),
    ROOMS,
    ...(families > 0 ? [{ called: FAMILY_BUTTON }] : []),
    ...(askTalks ? [ASK_VESTA] : []),
  ].flatMap((c) => c.called ? [c.called] : []);
}

/** "A", "A or B", "A, B or C": the names joined as the Quick tips say them. */
export function joinedOr<T>(items: readonly T[]): (T | string)[] {
  return items.flatMap((it, i) => [...(i === 0 ? [] : [i === items.length - 1 ? " or " : ", "]), it]);
}
