// src/components/panels/chartFrame.tsx
// The device window's chart, as the bands under it must line up with it (owner, 2026-11-14: a pump's power chart
// started right of its axis numbers and slider while its linked relay's bar ran the window's full width, so one time
// sat at two places). The window's chart (LineChart `frame`) says which columns stand beside its plot — the range
// slider, the left axis, a right axis — and the time it spans; a linked band (LinkedSensorRow) draws the same columns,
// empty, with the same classes, so its bar starts and ends exactly where the plot does, over the same time.
// No chart (a camera's bars, a lock's): the bands keep the window's full width, as they always did.

import { createContext, useContext, useState, type ReactNode } from "react";

export interface ChartFrame {
  /** The range slider's column, left of the axis numbers. */
  slider: boolean;
  /** A right-hand axis (a chart of two lines on two scales). */
  right: boolean;
  /** The time the plot spans, epoch ms; null when its steps are closed up (a range filter keeps some only), so its x
   *  is no longer time and nothing can line up with it. */
  window: { from: number; to: number } | null;
}

type Slot = [ChartFrame | null, (f: ChartFrame | null) => void];
const Frame = createContext<Slot | null>(null);

/** The window's one chart frame, set by its chart, read by its bands. */
export function ChartFrameShare({ children }: { children: ReactNode }) {
  const slot = useState<ChartFrame | null>(null);
  return <Frame.Provider value={slot}>{children}</Frame.Provider>;
}

/** The window's chart frame, or null (no chart, or outside a device window). */
export function useChartFrame(): ChartFrame | null {
  return useContext(Frame)?.[0] ?? null;
}

/** The setter a chart publishes its frame with; null outside a device window. */
export function useChartFrameSetter(): ((f: ChartFrame | null) => void) | null {
  return useContext(Frame)?.[1] ?? null;
}

/** `band` with the chart's columns beside it, empty: its bar under the plot exactly. Without a frame, as is.
 *  ⚠️ A SWITCH ON THE BAND'S LINE (owner, 2026-12-11: "show the toggle on the same line as the mini-chart trend, so the
 *  sub-title appears align with other sub-title"): `lead` (a row's switch) sits in the chart's left columns, at the
 *  band's height, so the row's name above starts at the window's edge like every other sub-title. A chart's left
 *  columns are never narrower than a switch in such a window (03-panels.css), so the band stays under the plot.
 *  ⚠️ WITH NO CHART ABOVE TOO (owner, 2026-12-12: "it shall be position on the left of the mini-chart it refers to"):
 *  under a band (a state's history) the switch sat at the end of its name's line; it leads its band there as well, in a
 *  column of the switch's width that every other band of the window keeps empty too (03-panels.css `frameless`), so
 *  their times stay under each other (owner, 2026-10-21: "over the same scale"). */
export function AlignedToChart({ frame, lead, children }: { frame: ChartFrame | null; lead?: ReactNode; children: ReactNode }) {
  if (!frame) {
    if (!lead) return <>{children}</>;
    return (
      <div className="chart-with-axis chart-aligned frameless">
        <span className="chart-aligned-switch">{lead}</span>
        <div className="chart-aligned-band">{children}</div>
      </div>
    );
  }
  const gutters = (
    <>
      {frame.slider && <span className="chart-range chart-gutter" aria-hidden />}
      <span className="chart-yaxis left chart-gutter" aria-hidden />
    </>
  );
  return (
    <div className="chart-with-axis chart-aligned">
      {lead
        ? <span className="chart-aligned-lead with-gutters"><span className="chart-aligned-gutters">{gutters}</span><span className="chart-aligned-switch">{lead}</span></span>
        : gutters}
      <div className="chart-aligned-band">{children}</div>
      {frame.right && <span className="chart-yaxis right chart-gutter" aria-hidden />}
    </div>
  );
}
