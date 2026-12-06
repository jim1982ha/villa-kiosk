// Every button with a tap and a hold reads a press the same way (architecture review, 2026-12-07: "On every button
// with a tap and a hold, a finger, a mouse, OK or Space all tap and hold alike, with one hold time"; hooks/useTapOrHold):
// presses played through the props a button gets, on a clock of the check's own, as the family buttons, the home icon
// and the pictures use it (a tap and a hold), and as the Rooms button does (let go on its click).
import { ck, done } from "../consistency/check.mjs";
const { pressReader } = await import("@/hooks/useTapOrHold");
const { LONG_PRESS_MS, HOLD_SCROLL_TOL_PX } = await import("@/utils/tapThresholds");

/** A clock the check moves by hand. */
function handClock() {
  let now = 0, timers = [];
  return {
    after: (ms, fn) => { const t = { at: now + ms, fn }; timers.push(t); return t; },
    cancel: (t) => { timers = timers.filter((x) => x !== t); },
    pass: (ms) => {
      now += ms;
      for (const t of timers.filter((x) => x.at <= now)) { timers = timers.filter((x) => x !== t); t.fn(); }
    },
  };
}

const button = { id: "button" }, other = { id: "other" };
const ev = (extra = {}) => ({
  currentTarget: button, button: 0, clientX: 100, clientY: 100, detail: 1, repeat: false,
  preventDefault() { this.prevented = true; }, stopPropagation() {}, ...extra,
});

/** One button that taps and holds: what it did, in order, and the press played. */
function tapOrHoldButton(opts = {}) {
  const clock = handClock();
  const did = [];
  const props = pressReader(opts, clock).acts({ tap: () => did.push("tap"), hold: () => did.push("hold") });
  return { did, props, clock };
}

/** A key held `ms` on the button, then let go (repeats while held, as a held key sends). */
function holdKey(key, ms) {
  const b = tapOrHoldButton();
  const down = ev({ key });
  b.props.onKeyDown(down);
  b.clock.pass(ms / 2);
  b.props.onKeyDown(ev({ key, repeat: true }));
  b.clock.pass(ms / 2);
  const up = ev({ key });
  b.props.onKeyUp(up);
  // the browser's own click is kept from the button (Enter's on its keydown, Space's on its release)
  return { did: b.did.join(), kept: !!(down.prevented && up.prevented) };
}

// the family buttons, the home icon and the pictures' badges, cells and chips: each `press.acts({ tap, hold })`
{
  console.log("  a family button, the home icon, a badge of the pictures");
  for (const [key, name] of [["Enter", "OK (Enter)"], [" ", "Space"]]) {
    const held = holdKey(key, LONG_PRESS_MS + 20);
    ck(`${name} held is a hold, never a tap too`, held.did === "hold" && held.kept, held);
    const tapped = holdKey(key, 80);
    ck(`${name} pressed is a tap`, tapped.did === "tap" && tapped.kept, tapped);
  }
  {
    const b = tapOrHoldButton();
    b.props.onPointerDown(ev()); b.clock.pass(80); b.props.onPointerUp(ev());
    b.props.onClick(ev());
    ck("a finger's tap is one tap (its click after it, nothing)", b.did.join() === "tap", b.did);
  }
  {
    const b = tapOrHoldButton();
    b.props.onPointerDown(ev()); b.clock.pass(LONG_PRESS_MS + 20); b.props.onPointerUp(ev()); b.props.onClick(ev());
    ck("a finger held is a hold, when the hold time is reached, and nothing at its release", b.did.join() === "hold", b.did);
  }
  {
    const b = tapOrHoldButton();
    b.props.onPointerDown(ev()); b.clock.pass(LONG_PRESS_MS - 20);
    ck("not yet a hold just under the hold time", b.did.length === 0, b.did);
  }
  {
    const b = tapOrHoldButton();
    b.props.onPointerDown(ev()); b.clock.pass(100); b.props.onPointerLeave(ev({ buttons: 1 }));
    b.clock.pass(LONG_PRESS_MS); b.props.onPointerUp(ev({ currentTarget: other }));
    ck("slid off: neither a tap nor a hold", b.did.length === 0, b.did);
  }
  {
    const b = tapOrHoldButton();
    b.props.onPointerDown(ev()); b.props.onPointerMove(ev({ clientX: 100 + HOLD_SCROLL_TOL_PX + 4 }));
    b.clock.pass(LONG_PRESS_MS); b.props.onPointerUp(ev()); b.props.onClick(ev());
    ck("a finger that drifts (a scroll) presses nothing", b.did.length === 0, b.did);
  }
  {
    const b = tapOrHoldButton();
    b.props.onPointerDown(ev()); b.props.onPointerCancel(ev()); b.clock.pass(LONG_PRESS_MS); b.props.onPointerUp(ev());
    ck("a press the browser takes (pointercancel) presses nothing", b.did.length === 0, b.did);
  }
  {
    const b = tapOrHoldButton();
    b.props.onPointerDown(ev({ button: 2 })); b.clock.pass(LONG_PRESS_MS);
    ck("the mouse's right button is not a hold", b.did.length === 0, b.did);
  }
  {
    const b = tapOrHoldButton();
    b.props.onClick(ev({ detail: 0 }));
    ck("a click no finger nor key made (a screen reader) is a tap", b.did.join() === "tap", b.did);
  }
  {
    const b = tapOrHoldButton();
    b.props.onKeyDown(ev({ key: "Enter", currentTarget: other })); b.props.onKeyUp(ev({ key: "Enter" }));
    ck("a key let go here, pressed on another button, is no tap here", b.did.length === 0, b.did);
  }
}

console.log("\n  the Rooms button (let go on its click)");
{
  const clock = handClock();
  const steps = [];
  const props = pressReader({ letGoOnClick: true }, clock)((p) => steps.push(p.type));
  props.onPointerDown(ev()); clock.pass(80); props.onPointerUp(ev()); props.onPointerLeave(ev()); props.onClick(ev());
  ck("a finger's tap: down, then up at its click (the leave after the lift is no slide off)",
     steps.join() === "down,up", steps);
  steps.length = 0;
  props.onPointerDown(ev()); props.onPointerLeave(ev({ buttons: 1 })); props.onClick(ev());
  ck("slid off while pressed: off, and the click after it no let go", steps.join() === "down,off", steps);
  steps.length = 0;
  props.onKeyDown(ev({ key: "Enter" })); clock.pass(LONG_PRESS_MS + 20); props.onKeyUp(ev({ key: "Enter" }));
  ck("OK held: down, the hold time, up", steps.join() === "down,holdTime,up", steps);
}

done("✅ a family button, the home icon, the pictures and Rooms read a finger, OK and Space alike: a tap, a hold at one hold time, a slide off nothing");
