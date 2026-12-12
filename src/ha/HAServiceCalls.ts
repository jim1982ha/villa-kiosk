// src/ha/HAServiceCalls.ts
// Typed service-call wrappers. Each takes the live HAWebSocket instance.

import type { HAWebSocket } from "./HAWebSocket";
import type { HassEntity } from "@/types/ha.types";
import { devicePower } from "@/utils/devicePower";
import { flipService } from "@/utils/domainRules";
import { NOT_SENT, type ServiceOutcome } from "./serviceOutcome";

type WS = HAWebSocket;
const t = (entityId: string) => ({ entity_id: entityId });

export const HAServices = {
  /** Throw a device's power switch the other way — the service is
   *  devicePower's (lock/unlock, open/close, a domain's own toggle); nothing
   *  is sent when its position is unknown (NOT_SENT). Every wrapper returns
   *  the call's outcome. */
  power: (ws: WS, entity: HassEntity | undefined, id: string): Promise<ServiceOutcome> => {
    const f = devicePower(entity, id).flip;
    return f ? ws.callService(f.domain, f.service, {}, t(id)) : Promise.resolve(NOT_SENT);
  },
  // --- Lights ---
  setLightBrightness: (ws: WS, id: string, brightness: number) =>
    ws.callService("light", "turn_on", { brightness }, t(id)),
  /** `light.turn_on` with the data utils/panelRules builds (a colour, an effect, a colour temperature). */
  setLight: (ws: WS, id: string, data: Record<string, unknown>) =>
    ws.callService("light", "turn_on", data, t(id)),
  /** A light's scene choice (panelRules.sceneSelectOf): every profile — the add-on lets this select through, and no
   *  other (ha-commands.json sceneSelect). */
  selectOption: (ws: WS, id: string, option: string) =>
    ws.callService("select", "select_option", { option }, t(id)),

  /** A villa text helper's value: who gets the messages (messages/recipients), the owner's only (ha-commands.json
   *  villaLists). */
  setText: (ws: WS, id: string, value: string) =>
    ws.callService("input_text", "set_value", { value }, t(id)),

  // --- Climate ---
  setTemperature: (ws: WS, id: string, temperature: number) =>
    ws.callService("climate", "set_temperature", { temperature }, t(id)),
  setHvacMode: (ws: WS, id: string, hvac_mode: string) =>
    ws.callService("climate", "set_hvac_mode", { hvac_mode }, t(id)),
  setFanMode: (ws: WS, id: string, fan_mode: string) =>
    ws.callService("climate", "set_fan_mode", { fan_mode }, t(id)),

  // --- Locks ---
  // by the device's own domain (domainRules.flipService): a lock locks and unlocks, a switch placed as a lock is
  // turned off and on (entityState.lockState: "off" locked, "on" unlocked)
  lockDoor: (ws: WS, id: string) => { const f = flipService(id, false, true); return ws.callService(f.domain, f.service, {}, t(id)); },
  unlockDoor: (ws: WS, id: string) => { const f = flipService(id, true, true); return ws.callService(f.domain, f.service, {}, t(id)); },

  // --- Covers (curtains) ---
  openCover: (ws: WS, id: string) => ws.callService("cover", "open_cover", {}, t(id)),
  closeCover: (ws: WS, id: string) => ws.callService("cover", "close_cover", {}, t(id)),
  stopCover: (ws: WS, id: string) => ws.callService("cover", "stop_cover", {}, t(id)),
  setCoverPosition: (ws: WS, id: string, position: number) =>
    ws.callService("cover", "set_cover_position", { position }, t(id)),

  // --- Fans ---
  setFanPercentage: (ws: WS, id: string, percentage: number) =>
    ws.callService("fan", "set_percentage", { percentage }, t(id)),
  setFanPreset: (ws: WS, id: string, preset_mode: string) =>
    ws.callService("fan", "set_preset_mode", { preset_mode }, t(id)),

  // --- Switches ---

  // --- Generic toggle (works for switch, input_boolean, light, fan, …) ---

  // --- Media ---
  // ⚠️ PAUSE OR PLAY, NEVER THE TOGGLE (owner, 2026-12-12: "I see the play button blink but never updates to pause"): a
  // TV ignored media_play_pause while media_pause and media_play each acted and reported at once (tested live). The button
  // already says which one it does, so it sends that one.
  mediaPlayOrPause: (ws: WS, id: string, pause: boolean) =>
    ws.callService("media_player", pause ? "media_pause" : "media_play", {}, t(id)),
};
