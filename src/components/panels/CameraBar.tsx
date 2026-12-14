// src/components/panels/CameraBar.tsx
// The camera window's day bar (architecture review, 2026-12-13: "the camera's bar in its own part"): this camera's
// online/offline day layered with its motion sensor's (cameraDayBar.ts), slim and aligned with the buttons. ⚠️ THE VIDEO
// PLAYER'S LOOK (owner, 2026-12-07, the approved mock-up): a thin line in the status colours, what the camera SAW
// (motion) standing on it as rectangles, the hours under it and LIVE at its right end; a tap opens the picture taken in
// that slice (cameraMarks), and the picture shown stands where LIVE stood. On the side rail (a phone held sideways) it
// is the history band every window draws, run top to bottom (StateTimeline `vertical`).
// What it draws and picks is cameraDayBar.ts, by value; the band's cells, look and tooltip are StateTimeline's.

import { useMemo } from "react";
import { useHistorySource } from "@/hooks/useHistorySource";
import StateTimeline, { BandTip, useBandCells, useBandLook } from "./StateTimeline";
import { useChartPointer } from "./useChartPointer";
import { useStatusRule } from "./PanelActionsContext";
import { ChartEmpty } from "./LineChart";
import { cellAt, distinctStates, type Cell } from "@/utils/timelineCells";
import type { StateHistoryPoint } from "@/types/ha.types";
import type { HistoryStatus } from "@/utils/statisticsSeries";
import {
  CAMERA_BAR_BASELINE, CAMERA_BAR_HOURS, cameraBarColour, cameraBarHistory, cameraBarPx, cameraBarWords, momentFrac, momentWords,
  pickOnBar, playerHours, playerRuns,
} from "./cameraDayBar";

export default function CameraBar({ cameraId, motionId, withLinkedStrip, vertical, shownAt, onPick }: {
  cameraId: string;
  /** Its motion sensor (its linked entity when that detects presence: windowRows); a camera linked to anything else
   *  shows its reachability only. */
  motionId?: string;
  /** A linked sensor's strip under it (the frame's, BasePanel): the two together keep the buttons' height. */
  withLinkedStrip: boolean;
  /** The side rail (useRailLayout): the band, run top to bottom. */
  vertical: boolean;
  /** The moment of the picture shown, when one is (epoch ms). */
  shownAt?: number;
  /** A tap: [from, to) in epoch ms, the slice whose picture to open. */
  onPick: (from: number, to: number) => void;
}) {
  const { data: barStates, status } = useHistorySource({ s: {
    kind: "states", ids: [cameraId, ...(motionId ? [motionId] : [])], hours: CAMERA_BAR_HOURS } });
  const history = useMemo(() => barStates
    ? cameraBarHistory(barStates.s[cameraId] ?? [], motionId ? barStates.s[motionId] ?? [] : undefined)
    : [], [barStates, cameraId, motionId]);
  // its device's rule, for the bar's colours (a critical camera's lost contact amber, its motion part too)
  const colorFor = cameraBarColour(useStatusRule());
  if (!vertical) return <PlayerLine data={history} status={status} colorFor={colorFor} shownAt={shownAt} onPick={onPick} />;
  return (
    // an overlay on the video, aligned with its buttons: no legend row (its colours are the map's)
    <StateTimeline data={history} status={status} height={cameraBarPx(withLinkedStrip)} vertical hours={CAMERA_BAR_HOURS}
      baselineStates={CAMERA_BAR_BASELINE} legend={false} labelFor={cameraBarWords} colorFor={colorFor} onPick={tapOnBar(onPick)} />
  );
}

/** How far beside a red rectangle a tap still opens it: half a finger's 44 px. */
const FINGER_REACH_PX = 22;

/** What a tap on either look of the bar opens: the red rectangle under it or within a fingertip of it (pickOnBar). */
const tapOnBar = (onPick: (from: number, to: number) => void) =>
  (cells: readonly Cell[], frac: number, lengthPx: number) => {
    const got = pickOnBar(cells, frac, lengthPx > 0 ? FINGER_REACH_PX / lengthPx : 0);
    if (got) onPick(got.from, got.to);
  };

/** The player look: the line, its raised runs, the hours, LIVE or the moment shown, the cursor and the tooltip. */
function PlayerLine({ data, status, colorFor: ownColour, shownAt, onPick }: {
  data: StateHistoryPoint[]; status: HistoryStatus; colorFor: (s: string) => string; shownAt?: number;
  onPick: (from: number, to: number) => void;
}) {
  const hours = CAMERA_BAR_HOURS;
  const { colorFor, wordsFor } = useBandLook(ownColour, cameraBarWords);
  const { frac, fracOf, touchAction, handlers } = useChartPointer<HTMLDivElement>("x");
  const { cells, bucketMs, windowEnd } = useBandCells(data, hours, undefined, undefined, CAMERA_BAR_BASELINE);
  // keyed on the colours it paints, never on colorFor's identity (a new function each render: StateTimeline's rule)
  const paintKey = distinctStates(cells).map((s) => `${s}=${colorFor(s)}`).join("|");
  const runs = useMemo(() => playerRuns(cells, colorFor), [cells, paintKey]);

  if (data.length === 0 || cells.length === 0) return <ChartEmpty status={status} bar />;

  const start = windowEnd - hours * 3_600_000;
  const cell = frac === null ? null : cells[cellAt(cells, frac)] ?? null;
  const hover = cell && frac !== null ? { frac, cell } : null;
  // the slice under a tap, read from the tap itself (the hover is the pointer's, which a tap may not have moved); a red
  // rectangle within a fingertip of it is taken (tapOnBar)
  const pick = (e: Parameters<typeof fracOf>[0]) => tapOnBar(onPick)(cells, fracOf(e), e.currentTarget.getBoundingClientRect().width);
  return (
    <div className="spark-wrap state-band player-wrap">
      <div className="state-timeline state-timeline-player" style={{ touchAction }} {...handlers} onClick={pick}>
        {runs.map((r, i) => (
          <div key={i} className="player-run" style={{ left: `${r.left}%`, width: `calc(${r.width}% + 1px)` }}>
            <div className="player-line" style={{ background: r.line }} />
            {r.up && <div className="player-mark" style={{ background: r.bg }} />}
          </div>
        ))}
        {playerHours(start, windowEnd).map((h) => (
          <span key={h.label} className={`player-hour h${h.label.slice(0, 2)}`} style={{ left: `${h.frac * 100}%` }}>{h.label}</span>
        ))}
        {/* now, at the right end; the picture shown takes its place, its time sliding by the same fraction, so it stays
            on the bar at either end (--f) */}
        {shownAt !== undefined ? (() => {
          const f = momentFrac(shownAt, start, windowEnd);
          return <span className="player-moment" style={{ left: `${f * 100}%`, ["--f" as string]: f }}><span className="player-live-dot" /><span>{momentWords(shownAt)}</span></span>;
        })() : <span className="player-live"><span className="player-live-dot" /><span>LIVE</span></span>}
        {hover && <div className="state-timeline-cursor" style={{ left: `${hover.frac * 100}%` }} />}
      </div>
      {hover && <BandTip hover={hover} bucketMs={bucketMs} hours={hours} colorFor={colorFor} wordsFor={wordsFor} />}
    </div>
  );
}
