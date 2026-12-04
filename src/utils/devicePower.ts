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
import { isUnavailable } from "@/utils/deviceHealth";
import { switchPosition, type SwitchPosition } from "@/utils/entityState";
import { domainOf } from "./entityDomain";

interface DevicePower {
  /** "unknown": not observed (unavailable, a lock in motion) — no switch. */
  position: SwitchPosition;
  /** The service that throws it the other way; null when it cannot be thrown. */
  flip: { domain: string; service: string } | null;
}

/** A media player is powered in any of these (a paused or idle TV is ON). */
const MEDIA_POWERED = new Set(["on", "idle", "playing", "paused", "buffering"]);
/** Domains with their own toggle service. */
const OWN_TOGGLE = new Set(["light", "switch", "fan", "input_boolean", "media_player"]);

export function devicePower(e: HassEntity | undefined, entityId?: string): DevicePower {
  const id = e?.entity_id ?? entityId ?? "";
  const domain = domainOf(id);
  let position: SwitchPosition;
  if (domain === "media_player") {
    position = isUnavailable(e) || !e ? "unknown" : MEDIA_POWERED.has(e.state) ? "on" : "off";
  } else if (domain === "siren") {
    // ⚠️ A SIREN THAT HAS NEVER SAID WHETHER IT SOUNDS IS NOT SOUNDING (owner, 2026-12-04: a tap on one did nothing).
    // Many report nothing until first sounded, so the villa's system holds "unknown": read as a missing position it
    // left no service to send, and the tap sent none. Only lost contact ("unavailable", no entity) leaves no switch.
    position = !e || e.state === "unavailable" ? "unknown" : e.state === "on" ? "on" : "off";
  } else if (domain === "cover") {
    // Open (or partly open) is "on" — the state a person acts on — and a
    // cover in motion is unknown, like a lock.
    position = isUnavailable(e) || !e ? "unknown"
      : e.state === "opening" || e.state === "closing" ? "unknown"
      : e.state === "closed" ? "off" : "on";
  } else {
    position = switchPosition(e, domain);
  }
  if (position === "unknown") return { position, flip: null };
  const on = position === "on";
  const flip = domain === "lock" ? { domain, service: on ? "lock" : "unlock" }
    : domain === "cover" ? { domain, service: on ? "close_cover" : "open_cover" }
    : domain === "siren" ? { domain, service: on ? "turn_off" : "turn_on" }
    : OWN_TOGGLE.has(domain) ? { domain, service: "toggle" }
    : { domain: "homeassistant", service: "toggle" };
  return { position, flip };
}

/** Every domain a flip can be sent to — held to the one table of what the
 *  kiosk may send (ha-commands.json) by tests/oracles/device_power.mjs. */
export const POWER_DOMAINS = ["lock", "cover", "siren", ...OWN_TOGGLE, "homeassistant"] as const;

// ── Asking first ──────────────────────────────────────────────────────────
// ⚠️ THE CONFIRM RULE HAD THREE OWNERS AND TWO OMISSIONS (2.496.259). The
// lock panel asked before unlocking; the power button and the map's quick tap
// read the owner's per-device "ask before switching" (requireConfirm); and
// the device lists' row switch and a panel's linked switch asked nothing — so
// ONE TAP in a room list unlocked a door, and a door relay the owner had
// flagged could be thrown from any list. The question is now the device's,
// answered here, and every place that throws a switch renders this answer
// (hooks/useAskFirst).

export interface SwitchAsk {
  /** "Unlock Front door?" */
  question: string;
  /** The danger button's word. */
  confirmLabel: string;
}

/** What the owner's device settings say about asking (EntityMapping). */
interface AskPolicy {
  label?: string;
  /** EntityMapping.requireConfirm — "ask before switching". */
  requireConfirm?: boolean;
}

/**
 * Should a person be asked before sending `action`? Unlocking always asks: it
 * opens a door, and nothing on screen shows whether anyone is standing there.
 * Anything else asks only when the owner flagged the device. null = act now.
 */
export function switchAsk(action: { domain: string; service: string } | null, policy: AskPolicy = {}): SwitchAsk | null {
  if (!action) return null;
  const name = policy.label?.trim() || "this device";
  if (action.domain === "lock" && (action.service === "unlock" || action.service === "open")) {
    // the question says what; the answer is "Confirm", in red (owner, 2026-11-15)
    return { question: `Unlock ${name}?`, confirmLabel: "Confirm" };
  }
  // ⚠️ A SIREN NEEDS A PERSON'S OWN PRESS MADE FOR THAT SOUNDING (CLAUDE.md): sounding one always asks, whatever the
  // device's setting says; stopping it never does (as the camera's own siren button, CameraDeviceButtons.pressSiren).
  if (action.domain === "siren") {
    return action.service === "turn_on" ? { question: `Sound ${name}?`, confirmLabel: "Sound siren" } : null;
  }
  if (!policy.requireConfirm) return null;
  const verb = action.service === "lock" ? "Lock"
    : action.service === "open_cover" ? "Open"
    : action.service === "close_cover" ? "Close"
    : action.service === "turn_off" ? "Turn off"
    : action.service === "turn_on" ? "Turn on"
    : null;
  return { question: verb ? `${verb} ${name}?` : `Switch ${name}?`, confirmLabel: "Confirm" };
}

interface DeviceSwitch extends DevicePower {
  /** Ask before throwing it the other way; null = a tap acts at once. */
  ask: SwitchAsk | null;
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
