// src/utils/quickAction.ts
// Decides whether a TAP on an entity should act instantly (an in-world on/off
// toggle) instead of opening its bottom-sheet control panel. Entities whose
// only real interaction is a rich control (covers, climate, media, cameras,
// sensors) always open their panel on tap.
//
// Richer controls (brightness/colour for a dimmable light, fan speed, …) — and
// the more deliberate, harder-to-trigger action a "confirm before acting" gate
// would otherwise provide — are reached with a LONG-PRESS, which always opens
// the panel regardless of type. So a single tap stays a fast on/off and the
// panel is one press-and-hold away.

import type { EntityMapping } from "@/types/scene.types";
import type { HassEntity } from "@/types/ha.types";
import { deviceSwitch } from "@/utils/devicePower";
import { tapsAtOnce } from "@/utils/domainRules";

// Which domains a tap acts on at once, which give a list row its switch and which offer "Confirm before toggling"
// are each domain's own answers (domainRules: tapsAtOnce, hasRowSwitch, offersAskSetting), read by the entity's
// DOMAIN everywhere. ⚠️ They were three sets here, one checked against the drawn TYPE: a siren, drawn as a switch,
// passed the tap set and was offered the setting it ignores, while the row set, checked by domain, left it out.

/**
 * True when a tap should act directly (on/off toggle) rather than open the panel.
 * Requires a live entity — an unmapped or not-yet-loaded entity falls through to
 * the panel (which surfaces its status and avoids a silent no-op toggle on
 * something HA doesn't currently expose). Dimmable lights are included: a tap
 * toggles them, and their brightness/colour panel is reached via long-press.
 *
 * A device whose switch must be confirmed (devicePower.deviceSwitch's `ask`:
 * the owner's "ask before switching", say on a door relay modelled as a plain
 * switch) opens its panel on tap like any rich control, where its own
 * PowerToggle asks the same question before acting. One answer, read here and
 * by every switch (2.496.259).
 */
export function isQuickToggle(mapping: EntityMapping, entity: HassEntity | undefined): boolean {
  if (!entity) return false; // unmapped / not yet loaded → show the panel
  if (!tapsAtOnce(mapping.entityId)) return false;
  return deviceSwitch(entity, mapping.entityId, mapping).ask === null;
}
