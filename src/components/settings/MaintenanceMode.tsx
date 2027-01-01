// src/components/settings/MaintenanceMode.tsx
// The villa's maintenance mode (owner, 2026-10-29): its switch (Advanced Settings › Villa, first, owner only) and THE ONE
// explanation of it, shown by the switch's (i) and by the top bar's "Maintenance" mark while it is on (owner: "describe
// properly and clearly what the maintenance switch does in a (i) … and in the TOP BAR"). The VESTA Agent reads the
// switch from the stored villa settings (agent-contract.json `heartbeat.answer.maintenance`).

import { Wrench } from "lucide-react";
import { useConfig } from "@/config/ConfigContext";
import { useDialogSetting } from "@/hooks/useDialogSetting";
import OnOffToggle from "@/components/common/OnOffToggle";
import { ROLE_LABELS } from "@/auth/roles";

/** What maintenance mode does, in the owner's words: the (i) of the switch and of the top bar's mark. */
export function MaintenanceModeExplained() {
  return (
    <>
      To be activated during work in the villa, so that VESTA does not follow up on alarms caused by the work. While
      active:
      <ul>
        <li>urgent (P1) alerts still reach the {ROLE_LABELS.owner} and the {ROLE_LABELS.ops} through VESTA, numbered
          and followed up as usual;</li>
        <li>any other new alert is not processed by VESTA: no number, no reminder, no fault. The villa's own message
          still appears in its chat and in VESTA;</li>
        <li>alerts already open are processed as before.</li>
      </ul>
      Effective within a few minutes. Every device displays "Maintenance" in its top bar while active. Deactivate in
      Advanced Settings › Villa on completion of the work; alerts received in the meantime are not sent afterwards.
    </>
  );
}

/** The switch: one for every tablet (AppConfig.maintenanceMode), a setting line named as every other, what it does in
 *  its (i) (architecture review 19 #5: its line showed a grey sentence where its name goes). */
export default function MaintenanceMode() {
  const { config } = useConfig();
  // the dialog's setting (useDialogSetting): every tablet and the VESTA Agent get it at Save, never before
  const mode = useDialogSetting("maintenanceMode");
  const on = config.maintenanceMode;
  return (
    <OnOffToggle ariaLabel="Maintenance Mode" title="Maintenance Mode, on every device" on={on}
      onChange={(maintenanceMode) => mode.set({ maintenanceMode })}
      icon={<Wrench size={16} />} label="Maintenance Mode" tip={<MaintenanceModeExplained />} />
  );
}
