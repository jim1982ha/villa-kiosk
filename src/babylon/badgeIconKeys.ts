// src/babylon/badgeIconKeys.ts
// Which badgeIconNodes.ts glyph each entity gets — hardcoded (see
// badgeIcons.ts for the rest of the design: fixed category background,
// thick white line art, no per-user customisation). binary_sensor keys
// mirror config/BinarySensorClasses.ts's own icon choices (used for the
// device panel) so a device_class reads the same glyph in both places. Plain
// sensor keys mirror config/SensorClasses.ts's SENSOR_CLASS_ICON the same way
// — both resolve through that module's effectiveSensorClass() first, so a
// sensor with no device_class (inferred from its unit instead) still agrees
// between its 3D badge and its panel.

import type { EntityType } from "@/types/scene.types";
import type { HassEntity } from "@/types/ha.types";
import { effectiveSensorClass } from "@/config/SensorClasses";
import { SWITCH_PURPOSE_HINTS } from "@/config/EntityCategories";
import { nowShowing } from "@/config/windowState";
import { appLogo, type AppLogo } from "@/config/appLogos";

/** A key naming an app's LOGO, not a glyph: "app:YouTube". badgeIcons draws it on a white face. */
const APP_KEY = "app:";

/** The logo an icon key names, undefined for a glyph's key. */
export function appOfKey(iconKey: string): AppLogo | undefined {
  return iconKey.startsWith(APP_KEY) ? appLogo(iconKey.slice(APP_KEY.length)) : undefined;
}

/** One glyph per entity TYPE — the fallback for binary_sensor/sensor when no
 *  (or an unrecognised) device_class is reported. */
const TYPE_ICON_KEY: Record<EntityType, string> = {
  light: "lightbulb",
  climate: "thermometer",
  lock: "lock",
  camera: "cctv",
  cover: "blinds",
  fan: "fan",
  binary_sensor: "activity",
  sensor: "gauge",
  media_player: "music",
  switch: "power",
  input_boolean: "toggleLeft",
  assist_satellite: "mic",
};

/** device_class -> glyph, for binary_sensor entities. Mirrors
 *  BinarySensorClasses.ts's own icon per class. */
const BINARY_SENSOR_ICON_KEY: Record<string, string> = {
  moisture: "droplets",
  smoke: "flame",
  gas: "wind",
  carbon_monoxide: "wind",
  safety: "shieldAlert",
  problem: "alertTriangle",
  tamper: "shieldAlert",
  heat: "thermometer",
  cold: "snowflake",
  battery: "batteryWarning",
  connectivity: "wifi",
  motion: "activity",
  moving: "activity",
  occupancy: "eye",
  presence: "home",
  sound: "volume2",
  vibration: "vibrate",
  light: "lightbulb",
  door: "doorOpen",
  garage_door: "doorOpen",
  window: "doorOpen",
  opening: "doorOpen",
  lock: "unlock",
  plug: "plug",
  running: "activity",
  battery_charging: "batteryCharging",
  update: "refreshCw",
};

/** device_class -> glyph, for sensor entities. */
const SENSOR_ICON_KEY: Record<string, string> = {
  temperature: "thermometer",
  humidity: "droplets",
  power: "zap",
  energy: "batteryCharging",
  current: "zap",
  voltage: "zap",
  battery: "battery",
  illuminance: "sun",
  pressure: "gauge",
  gas: "wind",
  carbon_dioxide: "wind",
  volatile_organic_compounds: "wind",
  pm25: "wind",
  signal_strength: "signal",
  timestamp: "clock",
  duration: "timer",
};

/** device_class -> glyph, for switch entities (HA defines just these two). */
const SWITCH_ICON_KEY: Record<string, string> = {
  outlet: "plug",
  switch: "power",
};

/** Resolve the badge glyph key for an entity — device_class override (for the
 *  catch-all domains) then a name hint (for generic relays), falling back to
 *  the per-type default. ONE resolver for every surface that draws an entity
 *  icon (3D badges, panel headers, the bottom-bar group modals), so a device
 *  reads the same glyph everywhere. */
export function iconKeyFor(type: EntityType, entity?: HassEntity): string {
  // ⚠️ THE LOGO OF WHAT IT SHOWS, ON EVERY SURFACE (owner, 2026-12-12: the map's badge "consistent with the icon at
  // the top left of the modal"): a device that is on and shows an app the Kiosk has a logo for wears that logo, on the
  // map, in its window's header and in the device lists alike; its glyph comes back when it stops
  const shows = entity ? nowShowing(entity, entity.entity_id) : undefined;
  if (shows?.logo) return APP_KEY + shows.logo.title;
  const dc = entity?.attributes?.device_class as string | undefined;
  if (type === "binary_sensor" && dc) {
    const key = BINARY_SENSOR_ICON_KEY[dc];
    if (key) return key;
  }
  if (type === "sensor") {
    const unit = entity?.attributes?.unit_of_measurement as string | undefined;
    const effectiveClass = effectiveSensorClass(dc, unit);
    const key = effectiveClass ? SENSOR_ICON_KEY[effectiveClass] : undefined;
    if (key) return key;
  }
  if (type === "switch" || type === "input_boolean") {
    if (dc) {
      const key = SWITCH_ICON_KEY[dc];
      if (key) return key;
    }
    // Same SHARED hint table that decides this switch's CATEGORY (colour), so
    // the glyph and the badge colour always describe the same purpose. Matched
    // on the entity_id — exactly what categoryForEntity tests — so the two
    // can't disagree on a device whose friendly name differs from its id.
    const id = entity?.entity_id ?? "";
    for (const [re, , key] of SWITCH_PURPOSE_HINTS) {
      if (re.test(id)) return key;
    }
  }
  return TYPE_ICON_KEY[type] ?? "gauge";
}
