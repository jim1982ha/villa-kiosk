// The camera's day bar (cameraDayBar.ts, architecture review 2026-12-13: "the camera's bar in its own part"): given a day
// of the camera's and its motion sensor's states, what a tap at a place on the bar picks, and where the picture shown
// stands on it.
import { ck, done } from "../consistency/check.mjs";
const B = await import("@/components/panels/cameraDayBar");
const { timelineCells } = await import("@/utils/timelineCells");
const { markIn } = await import("@/components/panels/cameraMarks");

const MIN = 60_000, H = 60 * MIN;
const end = Date.UTC(2026, 11, 13, 12), start = end - B.CAMERA_BAR_HOURS * H;
const at = (hoursIn, minutes = 0) => start + hoursIn * H + minutes * MIN;
const frac = (t) => (t - start) / (end - start);

// the day: the camera online, motion from 08:00 to 08:20 into the window, the camera lost from 15:00 to 16:00 into it
const camera = [{ t: start - H, state: "streaming" }, { t: at(15), state: "unavailable" }, { t: at(16), state: "streaming" }];
const motion = [{ t: start - H, state: "off" }, { t: at(8), state: "on" }, { t: at(8, 20), state: "off" }];
const history = B.cameraBarHistory(camera, motion);
const cells = timelineCells(history, end, B.CAMERA_BAR_HOURS, 5 * MIN, B.CAMERA_BAR_BASELINE);

{
  const tap = B.pickOnBar(cells, frac(at(8, 12)), 0);
  ck("a tap on a red rectangle picks from where the rectangle began up to the slice tapped",
    tap?.from === at(8) && tap?.to === at(8, 15), tap);
  const pictures = [{ name: "early", at: at(8, 2) }, { name: "later", at: at(8, 17) }];
  ck("  ...so it opens the last picture the camera took before that point, though none was taken in the slice itself",
    markIn(pictures, tap.from, tap.to) === 0);
  ck("  ...a tap on its first slice picks that slice", JSON.stringify(B.pickOnBar(cells, frac(at(8, 2)), 0)) === JSON.stringify({ from: at(8), to: at(8, 5) }));
  const rest = B.pickOnBar(cells, frac(at(3, 7)), 0);
  ck("a tap where nothing happened picks only the five minutes under it", rest?.from === at(3, 5) && rest?.to === at(3, 10), rest);
  // a fingertip's reach (owner, 2026-12-14: "It's hard to click on a red rectangle in the bar"): 10 minutes either side here
  const reach = frac(at(0, 10)) - frac(at(0));
  const near = B.pickOnBar(cells, frac(at(8, 27)), reach);
  ck("a tap just after a red rectangle, within a fingertip, picks that rectangle", near?.from === at(8) && near?.to === at(8, 20), near);
  const before = B.pickOnBar(cells, frac(at(7, 53)), reach);
  ck("  ...and just before it, its first slice", before?.from === at(8) && before?.to === at(8, 5), before);
  const far = B.pickOnBar(cells, frac(at(9, 2)), reach);
  ck("  ...a tap further than a fingertip picks only the slice under it", far?.from === at(9) && far?.to === at(9, 5), far);
  const lost = B.pickOnBar(cells, frac(at(15, 32)), 0);
  ck("a tap while the camera was lost picks only its slice: lost contact never stands up as a rectangle",
    lost?.from === at(15, 30) && lost?.to === at(15, 35), lost);
}
{
  const runs = B.playerRuns(cells, B.cameraBarColour(() => "unavailable"));
  ck("the line shows one raised rectangle, the motion's, as wide as it lasted",
    runs.filter((r) => r.up).length === 1 && Math.abs(runs.find((r) => r.up).width - (20 / (24 * 60)) * 100) < 1e-6, runs.filter((r) => r.up));
}
{
  ck("the picture shown stands where it was taken on the bar", Math.abs(B.momentFrac(at(6), start, end) - 0.25) < 1e-9);
  ck("  ...and stays on the bar at either end", B.momentFrac(start - H, start, end) === 0 && B.momentFrac(end + H, start, end) === 1);
  const hours = B.playerHours(start, end);
  ck("the hours under the line: every six hours of the villa's clock, inside the day",
    hours.length === 4 && hours.every((h) => /^(00|06|12|18)h$/.test(h.label) && h.frac > 0 && h.frac <= 1), hours);
}
{
  ck("a motion sensor that lost contact is said as lost, never as the camera's all-clear",
    B.cameraBarHistory(camera, [{ t: start, state: "unavailable" }]).some((p) => p.state === "motion-unavailable"));
  ck("the bar, a linked sensor's strip and the gap between them keep the height of the bar alone",
    B.cameraBarPx(true) + B.LINKED_STRIP_GAP_PX + B.LINKED_STRIP_PX === B.cameraBarPx(false) && B.cameraBarPx(true) === 36);
}
done("✅ the camera's day bar, by value");
