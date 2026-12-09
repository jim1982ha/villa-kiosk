// src/components/panels/BulkToggle.tsx
// "Turn all on/off" for a set of devices: a device list's header (the whole list) and each of its room's or floor's
// headings (SummaryGroupPanel, the facility page's sections) are this one control.

import type { CSSProperties } from "react";
import { Power, PowerOff, Lock, Unlock } from "lucide-react";
import { useHAActions } from "@/ha/HAStateStore";
import { deviceLook, groupLook, type LookSource } from "@/utils/deviceActivity";
import { bulkSwitchPlan, bulkWords } from "@/config/activeDevices";
import { leadsTo } from "@/utils/stateColors";
import type { HassEntity } from "@/types/ha.types";
import { allSent } from "@/ha/serviceOutcome";
import CommandButton from "./CommandButton";

/**
 * "Turn all on/off" for a set of devices, behind the same second tap.
 * Bulk-toggling many devices from one tap is easy to trigger by accident, so it
 * asks first, in the app's one question dialog (CommandButton). Icon-only in a list: the text cost too much
 * width, on a phone above all; the icon carries the direction (Power = will
 * turn on, PowerOff = will turn off; over locks alone the padlock it will throw) and the tooltip says what it will switch (bulkWords: "Turn off 1 fan"). "On" is
 * POWER (groupLook's onCount), and the switch is config/activeDevices' — one
 * call PER DOMAIN (a lock: lock / unlock). Shown over any heading with a device a row switches (owner, 2026-10-20:
 * one switch, four locks — every heading that has one). Once sent it waits as every command button does
 * (usePendingAck), until one of the devices it switches says so.
 * `words`: its short words beside the icon, where its neighbours have theirs; its tooltip and its question still say
 * every device kind it switches.
 */
export default function BulkToggle({ devices, looks, words: shown }: { devices: HassEntity[]; looks: LookSource; words?: string }) {
  const { callService } = useHAActions();
  const anyOn = groupLook(devices.map((e) => deviceLook(e.entity_id, looks)), { showingDevices: true }).onCount > 0;
  // what it will change, said (owner, 2026-10-20): the devices now on when it turns off, else those now off
  const changing = devices.map((e) => e.entity_id).filter((id) => (deviceLook(id, looks).power === "on") === anyOn);
  if (devices.length === 0) return null;
  const words = bulkWords(changing, !anyOn);
  // ⚠️ LOCKS ONLY, A PADLOCK (owner, 2026-11-22: a lock is a padlock, never an on/off switch — SwitchFace): a heading
  // over locks alone shows the bolt it will throw, Lock with any unlocked, Unlock… with all locked, and says it so.
  // what each device is placed as (the badge's type), never its id's kind (owner, 2026-12-07: "no exceptions"): a
  // relay placed as a lock is a lock here too
  const locks = devices.every((e) => looks.typeOf(e.entity_id) === "lock");
  const icon = locks ? (anyOn ? <Lock size={18} /> : <Unlock size={18} />) : (anyOn ? <PowerOff size={18} /> : <Power size={18} />);
  const confirmLabel = locks ? (anyOn ? "Lock" : "Unlock") : (anyOn ? "Turn off" : "Turn on");
  // over locks, the colour of where it leads, as a window's button (stateColors.leadsTo; owner, 2026-11-22): "Lock" the
  // resting green, "Unlock…" the in-use red. ⚠️ OVER SWITCHES, AS THE SWITCHES UNDER IT (owner, 2026-12-09: "to keep it
  // consistent, adjust also the background colour of the TURN ALL ON circle buttons"): grey while every one is off
  // (--switch-off-ink, the off switch's grey for strokes), red while one is on — the row switches' own two colours
  const leads = (locks
    ? leadsTo(devices[0].entity_id, anyOn ? "locked" : "unlocked", deviceLook(devices[0].entity_id, looks).statusRule)
    : anyOn ? leadsTo(devices[0].entity_id, "on", deviceLook(devices[0].entity_id, looks).statusRule)
      : { "--leads": "var(--switch-off-ink)" }) as CSSProperties;
  // Always asked (many devices from one tap), sent and waited on as every device button (useDeviceCommand): it waits
  // until one of the devices it switches says so; an unlock is felt as the lock window's.
  return (
    <CommandButton look="action" style={leads} icon={icon} label={words} tip={words} watch={changing.join()}
      ask={{ question: `${words}?`, confirmLabel, firm: locks && !anyOn }}
      send={() => allSent(bulkSwitchPlan(devices.map((e) => e.entity_id), !anyOn)
        .map((call) => callService(call.domain, call.service, {}, { entity_id: call.entityIds })))}>
      {shown}
    </CommandButton>
  );
}
