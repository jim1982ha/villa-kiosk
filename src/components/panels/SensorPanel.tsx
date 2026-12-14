// src/components/panels/SensorPanel.tsx
// A sensor's window: an on/off sensor (worded by its device class), a
// measurement, or a sensor whose state is words (an access point's
// "connected"). WHAT the reading is — words, number, colour, pill, alarm — is
// config/reading's, the one answer the grouped device window and "Also on
// this device" share; this window only lays it out.

import { Activity } from "lucide-react";
import BasePanel from "./BasePanel";
import ReadingHistory from "./ReadingHistory";
import ReadingPill from "./ReadingPill";
import type { PanelProps } from "@/types/panel.types";
import { readingOf } from "@/config/reading";
import { useVillaModel } from "@/config/VillaModel";
import { useStatusRule } from "./PanelActionsContext";
import { useIssueLineSays } from "./DeviceWindowPieces";
import { TrendText } from "./trendHue";
import { binarySensorClassInfo } from "@/config/BinarySensorClasses";
import { effectiveSensorClass, SENSOR_CLASS_ICON } from "@/config/SensorClasses";

export default function SensorPanel({ entity, mapping, onClose }: PanelProps) {
  const { devices } = useVillaModel();
  const r = readingOf(mapping.entityId, entity, mapping.type, useStatusRule(), devices.missing(mapping.entityId));
  const isBinary = r.kind === "binary";
  // ⚠️ SAID ONCE (owner, 2026-12-14: "so we never see double reports or faults or cards, for a single case"): an alarm
  // the window's issue line says already ("Leak detected", its card a tap away) draws no second pill of it
  const alarmTold = useIssueLineSays("alarm", mapping.entityId, r.value);
  const unit = entity?.attributes.unit_of_measurement ?? "";

  // Same resolution the 3D badge uses (babylon/badgeIconKeys.ts) — device_class,
  // falling back to unit_of_measurement for sensors that don't report one — so
  // the panel that opens from tapping a badge never shows a different glyph
  // than the badge itself. Activity is the generic fallback either couldn't
  // resolve (matches the badge's own TYPE_ICON_KEY.sensor default territory).
  const BinaryIcon = binarySensorClassInfo(entity?.attributes.device_class).icon;
  const sensorClass = !isBinary
    ? effectiveSensorClass(entity?.attributes.device_class as string | undefined, unit)
    : undefined;
  const SensorIcon = (sensorClass && SENSOR_CLASS_ICON[sensorClass]) || Activity;
  const icon = isBinary ? <BinaryIcon size={22} /> : <SensorIcon size={22} />;

  return (
    // ONE history, by what the sensor reports — config/reading's historyOf, drawn by ReadingHistory (the
    // presence window draws a sensor's the same way), in BasePanel's history slot.
    <BasePanel title={mapping.label} entityId={mapping.entityId} icon={icon} onClose={onClose}
      history={<ReadingHistory entityId={mapping.entityId} mappingType={mapping.type} />}>
      {/* its reading, unless contact is lost: then the frame's notice (BasePanel), as in every device window; nor an
          alarm the issue line says */}
      {r.contact !== "lost" && !(r.alarm && alarmTold) && (r.pill ? <ReadingPill r={r} icon={BinaryIcon} /> : (
      <div className="reading-large">
        {/* ⚠️ THE SAME RULE THE BADGE USES (utils/entityValue, inside
            config/reading): a 6570.989 W sensor reads "6.6 kW" here as on
            the badge in the villa behind it. */}
        <TrendText className="value-large" color={r.color}>{r.value}</TrendText>{" "}
        {r.unit && <span className="value-unit">{r.unit}</span>}
      </div>
      ))}
    </BasePanel>
  );
}
