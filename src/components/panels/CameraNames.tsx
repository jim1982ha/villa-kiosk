// src/components/panels/CameraNames.tsx
// The cameras' names at the very top of the camera window (CameraPanel hands them to the frame's `names`).
// ⚠️ ONE LINE, A ‹ AND A › AT ITS ENDS (owner, 2026-12-06: "put back all the camera names in a single row with left /
// right buttons on each side of the row to scroll right / left"). ⚠️ A FINGER SLIDES IT TOO (owner, 2026-12-14: "slide
// right / left on the camera top bar row, to also browse in the menu, so I can display more camera name"): its two
// buttons, a finger, a trackpad or a mouse wheel move the row, and none of them ever changes the camera (owner,
// 2026-12-06: "scrolling right or left makes the video stream switch to the next / previous camera"; CameraPanel's
// guard on `.camera-names-bar`).

import { scrollBehaviour } from "@/hooks/useInView";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Video } from "lucide-react";
import Button from "@/components/common/Button";

/** Where the row is: whether it holds more than it shows, and whether there is more before and after what it shows. */
interface RowPlace { overflows: boolean; before: boolean; after: boolean }
const ALL_SHOWN: RowPlace = { overflows: false, before: false, after: false };

export default function CameraNames({ ids, current, labelOf, onPick }: {
  ids: readonly string[]; current: string; labelOf: (id: string) => string; onPick: (id: string) => void;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<RowPlace>(ALL_SHOWN);
  // measured again when the names change (labelOf is new at every push of the villa's system: its words are the key)
  const names = ids.map(labelOf).join("\u0000");
  const measure = useCallback(() => {
    const bar = barRef.current, row = rowRef.current;
    if (!bar || !row) return;
    // against the whole bar's width: with the arrows away, would every name fit?
    const overflows = row.scrollWidth > bar.clientWidth + 1;
    const next = { overflows, before: overflows && row.scrollLeft > 1,
      after: overflows && row.scrollLeft + row.clientWidth < row.scrollWidth - 1 };
    setPlace((p) => (p.overflows === next.overflows && p.before === next.before && p.after === next.after ? p : next));
  }, []);
  useLayoutEffect(() => {
    measure();
    const seen = new ResizeObserver(measure);
    if (barRef.current) seen.observe(barRef.current);
    if (rowRef.current) seen.observe(rowRef.current);
    return () => seen.disconnect();
  }, [measure, names]);

  // the one watched in view, centred where the row allows: at once on opening, smoothly at each change of camera
  const opened = useRef(false);
  useEffect(() => {
    const row = rowRef.current;
    const cur = row?.querySelector<HTMLElement>("[aria-current]");
    if (!row || !cur) return;
    row.scrollTo({ left: cur.offsetLeft + cur.offsetWidth / 2 - row.clientWidth / 2, behavior: opened.current ? scrollBehaviour() : "auto" });
    opened.current = true;
  }, [current, ids, place.overflows]);

  /** About a row's width, less a chip: the name cut at the far edge comes whole to the near one. */
  const page = (dir: 1 | -1) => {
    const row = rowRef.current;
    if (!row) return;
    const chips = [...row.children] as HTMLElement[];
    const from = row.scrollLeft, to = from + row.clientWidth;
    let left: number | undefined;
    if (dir > 0) {
      const cut = chips.find((c) => c.offsetLeft + c.offsetWidth > to + 1);
      if (cut && cut.offsetLeft > from + 1) left = cut.offsetLeft;
    } else {
      const cut = chips.find((c) => c.offsetLeft + c.offsetWidth > from + 1);
      if (cut && cut.offsetLeft + cut.offsetWidth < to - 1) left = cut.offsetLeft + cut.offsetWidth - row.clientWidth;
    }
    row.scrollTo({ left: left ?? from + dir * row.clientWidth * 0.8, behavior: scrollBehaviour() });
  };

  // a trackpad's sideways scroll moves the row by itself (it scrolls); a mouse wheel's up / down is turned sideways
  // here. Either moves the row alone, never a camera (CameraPanel's guard)
  const onWheel = (e: React.WheelEvent) => {
    const row = rowRef.current;
    if (!row || !place.overflows || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
    row.scrollLeft += e.deltaY;
  };

  return (
    <div className="camera-names-bar" ref={barRef}>
      {/* both kept in place while the row overflows, each hidden at its own end: the row never shifts under a finger */}
      {place.overflows && (
        <Button on="photo" className={`camera-names-arrow${place.before ? "" : " is-away"}`} icon={<ChevronLeft aria-hidden="true" />}
          label="Previous Cameras" onClick={() => page(-1)} />
      )}
      <div className="camera-names slide-row" role="group" aria-label="Cameras" ref={rowRef} onScroll={measure} onWheel={onWheel}>
        {ids.map((id) => (
          <Button key={id} on="photo" lit={id === current} aria-current={id === current || undefined}
            icon={<Video aria-hidden="true" />} tip={null}
            onClick={() => { if (id !== current) onPick(id); }}>
            <span className="camera-name">{labelOf(id)}</span>
          </Button>
        ))}
      </div>
      {place.overflows && (
        <Button on="photo" className={`camera-names-arrow${place.after ? "" : " is-away"}`} icon={<ChevronRight aria-hidden="true" />}
          label="Next Cameras" onClick={() => page(1)} />
      )}
    </div>
  );
}
