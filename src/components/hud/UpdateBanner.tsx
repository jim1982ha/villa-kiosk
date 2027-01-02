// src/components/hud/UpdateBanner.tsx
// "A new version is ready" — the installed app's update notice (2.496.256).
//
// The installed app now opens from its saved copy (public/sw.js), so a new build is downloaded in the background and
// used from the next start. When it finishes downloading while the app is open, this says so and switches on a tap
// (utils/swUpdate.applyUpdate: the new worker takes over, the page reloads). Never shown inside the villa's system,
// where no service worker runs, and never for the very first install. Drawn as every notice is (Notice).
//
// ⚠️ THE TAP CLOSES THE WINDOWS (owner, 2026-12-07: "the button is not clickable" with a menu open). The reload waits
// until no window is open (utils/reopen), so a tap over an open window did nothing you could see. It now closes them
// first (closeWindowsForFreshView, as Upload Model does); a window holding a change not yet saved stays open, and the
// notice then says what it waits for. A form with something typed in it is asked about first (leaveOpenForms): Keep, and
// nothing happens.

import { useState, useSyncExternalStore } from "react";
import { RefreshCw } from "lucide-react";
import { applyUpdate, subscribeUpdate, updateReady } from "@/utils/swUpdate";
import { closeWindowsForFreshView } from "@/hooks/useBackToClose";
import { leaveOpenForms } from "@/hooks/openForms";
import { useConfig } from "@/config/ConfigContext";
import { NoticeView } from "./Notice";

export default function UpdateBanner() {
  const ready = useSyncExternalStore(subscribeUpdate, updateReady, () => false);
  const { config } = useConfig();
  const [waitsForSave, setWaitsForSave] = useState(false);
  if (!ready) return null;
  const tap = () => leaveOpenForms(() => {
    setWaitsForSave(!closeWindowsForFreshView(config));
    applyUpdate();
  });
  return (
    <NoticeView tone="info" icon={<RefreshCw size={16} />} leaves="tapped" onTap={tap}>
      {waitsForSave
        ? "A new version of VESTA is available: it loads once changes are saved or cancelled"
        : "New version of VESTA available, tap to reload"}
    </NoticeView>
  );
}
