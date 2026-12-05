// src/components/common/InterfaceTheme.tsx
// The interface's theme (light, dark, auto), in the header of Settings and of the Cockpit.
//
// ⚠️ APPLIED AT ONCE, OUTSIDE THE WINDOW'S SAVE AND CANCEL (owner, 2026-12-05: "don't link their application/validation
// to the Save / Cancel buttons"). It is this device's look, chosen with a glance at the result: it is kept the moment it
// is picked, Save has nothing of it to keep and Cancel nothing to put back. A plain config write (ConfigContext `update`),
// never the dialog's (`editByDialog`), so no window's draft records it.
//
// Not the villa's lighting (Settings' "Villa lighting", Day / Auto / Night, which relights the 3D model): that is why
// this one carries a written label too.

import { Sun, Moon, Monitor } from "lucide-react";
import SegmentedGroup from "@/components/common/SegmentedGroup";
import { useConfig } from "@/config/ConfigContext";
import { useProfile } from "@/auth/ProfileContext";
import { roleCan } from "@/auth/permissions";

export default function InterfaceTheme() {
  const { config, update } = useConfig();
  const { role } = useProfile();
  if (!roleCan(role, "customizeAppearance")) return null;
  return (
    <>
      <span className="settings-inline-label">Interface</span>
      <SegmentedGroup ariaLabel="Interface theme" layout="natural" active={config.theme} onChange={(theme) => update({ theme })} options={[
        { key: "light", title: "Light interface theme", label: <Sun size={17} /> },
        { key: "dark", title: "Dark interface theme", label: <Moon size={17} /> },
        { key: "auto", title: "Auto, follows the system, and dims to the night theme after dark", label: <Monitor size={17} /> },
      ]} />
    </>
  );
}
