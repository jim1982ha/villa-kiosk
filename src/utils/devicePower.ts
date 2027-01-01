// src/utils/devicePower.ts
// A device's POWER: which way its switch sits, and the one service that
// throws it — for every panel's big button, the 3D quick tap, a device's
// linked-entity switch, the device lists' row switches and the linked ring on
// the map.
//
// ⚠️ EIGHT SITES DECIDED IT THEMSELVES (round 11, 2.496.164). The Fan, Light
// and Switch panels tested `state === "on"`, the Media panel its own list, the
// linked switch and the map's linked ring `=== "on"` — so a LOCK or a COVER
// chosen as a device's linked entity read "Off" when unlocked or open, and
// "Off" again when Home Assistant had lost it — and the flip was
// `homeassistant.toggle` for the linked switch and the quick tap (a lock has
// no toggle), `light.toggle` / `fan.toggle` / `media_player.toggle` in their
// panels, lock/unlock in the lists. entityState.switchPosition already owned
// the three answers; nothing but the lists asked it.
//
// POWER, NOT ACTIVITY: a paused TV is ON here (its power button), while its
// map badge — deviceActivity, a different question — rests until it plays.
//
// Pure: tests/oracles/device_power.mjs.

import type { HassEntity } from "@/types/ha.types";
import type { SwitchPosition } from "@/utils/entityState";
import { alwaysAsks, flipService, powerPosition } from "./domainRules";
import type { Question } from "./question";

interface DevicePower {
  /** "unknown": not observed (unavailable, a lock in motion) — no switch. */
  position: SwitchPosition;
  /** The service that throws it the other way; null when it cannot be thrown. */
  flip: { domain: string; service: string } | null;
}

/** Which way a device's switch sits and the service that throws it: each domain's own answer (domainRules). */
export function devicePower(e: HassEntity | undefined, entityId?: string): DevicePower {
  const id = e?.entity_id ?? entityId ?? "";
  const position = powerPosition(e, id);
  if (position === "unknown") return { position, flip: null };
  return { position, flip: flipService(id, position !== "on") };
}

export { POWER_DOMAINS } from "./domainRules";

// ── Asking first ──────────────────────────────────────────────────────────
// ⚠️ THE CONFIRM RULE HAD THREE OWNERS AND TWO OMISSIONS (2.496.259). The
// lock panel asked before unlocking; the power button and the map's quick tap
// read the owner's per-device "ask before switching" (requireConfirm); and
// the device lists' row switch and a panel's linked switch asked nothing — so
// ONE TAP in a room list unlocked a door, and a door relay the owner had
// flagged could be thrown from any list. The question is now the device's,
// answered here, and every place that throws a switch renders this answer
// (hooks/useAskFirst).

/** What the owner's device settings say about asking (EntityMapping). */
interface AskPolicy {
  label?: string;
  /** EntityMapping.requireConfirm — "ask before switching". */
  requireConfirm?: boolean;
}

/**
 * Should a person be asked before sending `action`? Some always ask (domainRules.alwaysAsks: unlocking, sounding a
 * siren); anything else asks only when the owner flagged the device. null = act now.
 */
export function switchAsk(action: { domain: string; service: string } | null, policy: AskPolicy = {}): Question | null {
  if (!action) return null;
  const name = policy.label?.trim() || "this device";
  // Unlocking a door and sounding a siren always ask, stopping a siren never does (domainRules.alwaysAsks); anything
  // else is the device's own setting.
  const always = alwaysAsks(action, name);
  if (always !== undefined) return always;
  if (!policy.requireConfirm) return null;
  const verb = action.service === "lock" ? "Lock"
    : action.service === "open_cover" ? "Open"
    : action.service === "close_cover" ? "Close"
    : action.service === "turn_off" ? "Turn Off"
    : action.service === "turn_on" ? "Turn On"
    : null;
  return { question: verb ? `${verb} ${name}?` : `Switch ${name}?`, message: "Confirmation is required for this device.", confirmLabel: "Confirm" };
}

export interface DeviceSwitch extends DevicePower {
  /** Ask before throwing it the other way; null = a tap acts at once. */
  ask: Question | null;
}

/**
 * THE answer to "what happens when a person throws this device's switch":
 * which way it sits, the service that throws it, and whether to ask first.
 * A toggle is worded by where it is going ("Turn off Pump?"), not as a toggle.
 */
export function deviceSwitch(e: HassEntity | undefined, entityId?: string, policy: AskPolicy = {}): DeviceSwitch {
  const power = devicePower(e, entityId);
  const toward = power.flip && power.flip.service === "toggle"
    ? { domain: power.flip.domain, service: power.position === "on" ? "turn_off" : "turn_on" }
    : power.flip;
  return { ...power, ask: switchAsk(toward, policy) };
}
