// src/components/panels/LockPanel.tsx
import { Lock, Unlock } from "lucide-react";
import { leadsTo } from "@/utils/stateColors";
import BasePanel from "./BasePanel";
import type { PanelProps } from "@/types/panel.types";
import { useHA, useHAActions } from "@/ha/HAStateStore";
import { HAServices } from "@/ha/HAServiceCalls";
import { lockButtons } from "@/config/reading";
import { useStatusRule, useWindowState } from "./PanelActionsContext";
import ControlFrame from "./ControlFrame";
import DeviceAction from "./DeviceAction";
import { useDeviceCommand } from "@/hooks/useDeviceCommand";
import { switchAsk } from "@/utils/devicePower";
import { useEffect, useState } from "react";
import { lockRows } from "@/ha/HAHistoryAPI";
import { lockTellers, lockUnlocks, type LockUnlock } from "@/utils/panelRules";
import { wallClock, villaTime } from "@/utils/villaClock";
import { clockTime } from "@/utils/dateText";
import ReadingsSection from "./ReadingsSection";

export default function LockPanel({ entity, mapping, onClose }: PanelProps) {
  const { ws } = useHAActions();
  // where its bolt is, and its pill — the window's one reading (windowState "lock", entityState.lockBolt): the header's
  // icon, the pill's and the button agree
  const state = useWindowState("lock", entity, mapping);
  const bolt = state.bolt;
  const buttons = lockButtons(bolt);
  const PadIcon = bolt === "open" ? Unlock : Lock;
  // The pill reads the lock's ACTUAL state rather than `locked ? … : …`.
  // The old ternary had only two answers for a domain with five real ones, so
  // every state that wasn't literally "locked" — the "locking"/"unlocking" the
  // motor reports for a second or two, and "jammed" — was announced as a red
  // "UNLOCKED": an alarming claim about a door that was in fact busy securing
  // itself. Reporting the state HA actually sent is both truer and shorter.
  // its state in its colour (its device's rule): unlocked red, a critical lock's lost contact amber, as everywhere
  const rule = useStatusRule();
  // A deadbolt is the SLOWEST device class in the villa — a Z-Wave/Zigbee
  // lock routinely takes seconds to report back, and unlike a light there is
  // usually no way to see the result from where you're standing. This panel
  // was nonetheless the one with no in-flight feedback at all (the shared
  // PowerToggle already gave lights/switches/fans a pulse), so a tap looked
  // like it did nothing and invited a second tap on a physical lock. Watches
  // the raw state string, not just `locked`, so an intermediate "locking"/
  // "unlocking" report clears the pulse as soon as the motor actually moves.
  // Both buttons ask what every switch asks (devicePower.switchAsk): an
  // unlock always, a lock only when the owner set "ask before switching".
  // They name their direction rather than flipping, so a re-lock stays a lock.
  // Each waits on the raw state string, not just `locked`, so an intermediate
  // "locking"/"unlocking" report ends the waiting as soon as the motor moves; an
  // unlock, the consequential one, is felt differently (useDeviceCommand).
  const lock = useDeviceCommand({ ask: switchAsk({ domain: "lock", service: "lock" }, mapping), watch: entity?.state,
    send: () => HAServices.lockDoor(ws, mapping.entityId), where: "below" });
  const unlock = useDeviceCommand({ ask: switchAsk({ domain: "lock", service: "unlock" }, mapping), watch: entity?.state,
    send: () => HAServices.unlockDoor(ws, mapping.entityId), where: "below" });

  return (
    <BasePanel
      title={mapping.label}
      entityId={mapping.entityId}
      icon={<PadIcon size={22} />}
      onClose={onClose}
      // ⚠️ UNDER THE LINKED ENTITY'S TREND, FOLDED (owner, 2026-12-06: "must appear collapsed by default, and under the
      // linked entity mini-chart trend"): after the history and its linked rows, before "Also on this device"
      belowHistory={<UnlocksToday entityId={mapping.entityId} stamp={entity?.last_updated} />}
    >
      {/* The shared frame: nothing to command when the villa's system has lost the lock (the window's notice says
          so: BasePanel), the state pill and the buttons otherwise (ControlFrame). */}
      <ControlFrame entity={entity} mapping={mapping} state={state} pillIcon={PadIcon}>
      {/* The open padlock is reserved for a lock that is genuinely NOT
          secured. Mid-motion, jammed and unavailable all keep the closed
          icon, for the same reason meshVariants falls an unauthored state
          back to the closed pose: never imply a door is open on anything
          short of the device saying so. */}
      {/* the action its bolt calls for, large; both only while the lock cannot say (panelRules.lockButtons) */}
      {/* both the one large action (DeviceAction): same look, same behaviour (architecture review 2026-12-06) */}
      {buttons.map((b, n) => {
        const Icon = b === "lock" ? Lock : Unlock;
        // the colour of where it leads (owner, 2026-11-22): "Lock door" the locked green, "Unlock door…" the unlocked red
        const leads = leadsTo(mapping.entityId, b === "lock" ? "locked" : "unlocked", rule);
        return (
          <div key={b} className={n ? "mt" : undefined}>
            <DeviceAction command={b === "lock" ? lock : unlock} leads={leads}
              icon={<Icon size={22} />} label={b === "lock" ? "Lock door" : "Unlock door…"} />
          </div>
        );
      })}

      </ControlFrame>
    </BasePanel>
  );
}

/** ⚠️ WHO CAME IN TODAY AND HOW (owner, 2026-12-06): the lock's unlocks since the villa's midnight, newest first,
 *  each its time and what was said with it, by the lock or by the relay behind it on the same device ("08:12" |
 *  "Alice · card", panelRules.lockUnlocks and lockTellers), its time alone when nothing matches it. Read again whenever the lock reports (`stamp`): one lock, today.
 *  ⚠️ STYLED AS "ALSO ON THIS DEVICE" (owner, 2026-12-06: "fully reuse code, to comply with DRY"): the one
 *  ReadingsSection, its first few then Show all. */
function UnlocksToday({ entityId, stamp }: { entityId: string; stamp?: string }) {
  const { entities, entityDeviceIds } = useHA();
  const [unlocks, setUnlocks] = useState<LockUnlock[] | "failed" | null>(null);
  // who else on its device may say who opened it, read again when one of them reports
  const tellers = lockTellers(entityId, entities, entityDeviceIds);
  const told = tellers.join();
  const toldStamp = tellers.map((id) => entities[id]?.last_updated).join();
  useEffect(() => {
    let live = true;
    const now = Date.now();
    const w = wallClock(now);
    const from = villaTime(w.year, w.month, w.day);
    // one of them that cannot be read (a profile refused it) says nothing: the lock's own times stay
    const said = (told ? told.split(",") : []).map((id) => lockRows(id, from, now).catch(() => []));
    Promise.all([lockRows(entityId, from, now), ...said])
      .then(([rows, ...others]) => { if (live) setUnlocks(lockUnlocks(rows, from, others).reverse()); })
      .catch(() => { if (live) setUnlocks("failed"); });
    return () => { live = false; };
  }, [entityId, stamp, told, toldStamp]);
  if (unlocks === null) return null;
  const rows = unlocks === "failed" ? [] : unlocks.map((u, i) => ({ key: `${u.at}-${i}`, label: clockTime(u.at),
    value: u.facts.map((f) => (f.words ? `${f.words}: ${f.value}` : f.value)).join(" · ") }));
  return (
    <ReadingsSection title="Unlocked today" noun="unlock" resetOn={entityId} rows={rows}
      empty={unlocks === "failed" ? "Today's unlocks could not be read" : "No unlocks today"}
      emptyTone={unlocks === "failed" ? "warn" : undefined} />
  );
}
