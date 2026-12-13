// src/components/panels/MergedReadings.tsx
// A merged device's readings (config.deviceGroups: several entities of the villa's system that are one physical
// device, a temperature + humidity sensor, a plug and its power meter, a lock and its battery), as a SECTION of its
// window, drawn by the frame (BasePanel) under the window's own controls, whatever its kind: its own history, the other
// members' values, then one graph of every numeric reading of the device together (one dual-axis chart for two series), then each on/off
// or words member's own band.
//
// ⚠️ ONE WINDOW PER MERGED DEVICE, WHATEVER IT IS (owner, 2026-12-06: "one device (one card, one window with its
// readings' graph together) per device the owner merged"). This was a window of its own (DeviceGroupPanel), opened only
// when the device merged first was a reading: a merged plug opened the plug's window with its power as a line under
// "Also on this device", its graph one tap away, and the reading window switched "Also on this device" off, so a
// battery disappeared when a sensor was merged (architecture review 2026-12-07, item 3).

import { Fragment, type ReactNode } from "react";
import NumericHistory from "./NumericHistory";
import ReadingPill from "./ReadingPill";
import { useStatusRule } from "./PanelActionsContext";
import { useHA } from "@/ha/HAStateStore";
import { useConfig } from "@/config/ConfigContext";
import type { DeviceGroup } from "@/config/AppConfig";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { historyOf, readingOf } from "@/config/reading";
import { binarySensorClassInfo } from "@/config/BinarySensorClasses";
import { domainOf } from "@/utils/entityDomain";
import LastDayTimeline from "./LastDayTimeline";
import { useVillaModel } from "@/config/VillaModel";

/**
 * Colours for telling one plotted SERIES from another — nothing more.
 *
 * These were the status tokens (green / amber / red), which quietly asserted something they had no basis for: a
 * group's second series was drawn in the app's "needs attention" red and its
 * third in the amber that means "Home Assistant has lost contact", purely
 * because of the order the members happened to be listed in. A humidity line
 * is not alarming for being second.
 *
 * The brand accents carry no status meaning, so they can be assigned by index
 * without claiming anything. Same reasoning as the rule against reusing the
 * --cat-* category hues for non-category UI (see CLAUDE.md): a colour that
 * means something specific elsewhere must not be spent on "these are
 * different lines".
 */
const SERIES_COLORS = ["var(--accent-teal)", "var(--accent)", "var(--accent-warm)", "var(--accent-strong)"];

/** The entities of a merged device, the one keeping the badge first. */
export const mergedIds = (group: DeviceGroup): string[] => [group.primaryEntityId, ...group.memberEntityIds];

export default function MergedReadings({ group, own }: {
  group: DeviceGroup;
  /** The window's own history (its device's band, a sensor's chart): drawn first, under its controls, unless the
   *  device's own reading is one of the numbers plotted together below. */
  own: ReactNode;
}) {
  const { entities } = useHA();
  const { config } = useConfig();
  const entityLabel = useEntityLabel();
  const rule = useStatusRule();
  const { devices } = useVillaModel();

  // Each member's reading is config/reading's — the SAME answer its own window gives: its words, its pill and its
  // alarm, read as the kind it is placed as (a plug's switch as a switch). ⚠️ This window used to assemble it from
  // the pieces itself: a detector in alarm lost its capitals and warning icon.
  const rows = mergedIds(group).map((id) => {
    const entity = entities[id];
    const numeric = Number(entity?.state);
    const reading = readingOf(id, entity, config.entityMap[id]?.type ?? domainOf(id), rule, devices.missing(id));
    return {
      id,
      label: entityLabel(id),
      // ⚠️ THE CHART'S UNIT IS THE RAW ONE: it plots the raw series and labels
      // its axis from this; the reading's own unit is scaled with its headline
      // number ("kW"), which must match the badge.
      unit: (entity?.attributes.unit_of_measurement as string | undefined) ?? "",
      numeric: Number.isFinite(numeric) ? numeric : undefined,
      reading,
    };
  });
  // A reading with a unit is a measurement even while it is UNAVAILABLE — that is exactly when its chart's shaded
  // outage has something to say (config/sensorReading, the rule the sensor panel shares).
  const numericRows = rows.filter((r) => historyOf(r.reading) === "numbers" && (r.numeric !== undefined || r.unit !== ""));
  const plotsOwn = numericRows.some((r) => r.id === group.primaryEntityId);
  // the device's own value is the window's (a sensor's headline, a plug's switch, a lock's bolt): the others' here
  const others = rows.filter((r) => r.id !== group.primaryEntityId);
  // EVERY member offline: the frame's notice (BasePanel), the one presentation of lost contact across the app
  const allLost = rows.every((r) => r.reading.contact === "lost");
  return (
    <>
      {!plotsOwn && own}
      {!allLost && others.length > 0 && (
        <div className="row-buttons" style={{ margin: "12px 0 18px" }}>
          {others.map((r) => (
            <div key={r.id} className="center" style={{ flex: 1, minWidth: 90 }}>
              <div className="value-large" style={{ fontSize: "var(--text-2xl)" }}>
                {/* A SINGLE offline member inside an otherwise-live device can't take over the whole window, so it
                    shows the shared pill inline — same wording/styling, just scoped to that reading. Unit on the SAME
                    line as the value (73%, not 73 over a second line with % on its own), a bit smaller, as
                    SensorPanel does it. */}
                {r.reading.pill
                  // The windows' pill at its own size (StatusPill) — inside the large-number style an
                  // alarm's capitals ("SMOKE DETECTED") broke awkwardly — kept
                  // inside its column: on a phone it wraps within the pill
                  // rather than running into its neighbour.
                  ? <ReadingPill r={r.reading} inline
                      icon={binarySensorClassInfo(entities[r.id]?.attributes.device_class).icon} />
                  : <span style={{ color: r.reading.color }}>{r.reading.value}{r.reading.unit && <span className="value-unit" style={{ fontSize: "var(--text-md)", marginLeft: 3 }}>{r.reading.unit}</span>}</span>}
              </div>
              <div className="muted body-text">{r.label}</div>
            </div>
          ))}
        </div>
      )}
      {/* One range for the whole device — a temp+humidity pair plotted over two different windows would invite exactly
          the wrong comparison. */}
      {numericRows.length > 0 && (
        <NumericHistory name={numericRows.length === 1 ? numericRows[0].label : undefined} series={numericRows.map((r, i) => ({
          id: r.id, label: r.label, unit: r.unit, color: SERIES_COLORS[i % SERIES_COLORS.length] }))} />
      )}
      {/* each on/off or words member's own state history, drawn as in its own window (config/reading's historyOf) */}
      {others.filter((r) => historyOf(r.reading) !== "numbers").map((r) => (
        <Fragment key={`h-${r.id}`}>
          <div className="muted body-text" style={{ margin: "12px 0 4px" }}>{r.label}</div>
          {historyOf(r.reading) === "states"
            ? <LastDayTimeline entityId={r.id} colorFor={r.reading.stateColor ?? undefined} />
            : <LastDayTimeline entityId={r.id} palette />}
        </Fragment>
      ))}
    </>
  );
}
