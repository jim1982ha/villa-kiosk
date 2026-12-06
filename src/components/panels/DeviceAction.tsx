// src/components/panels/DeviceAction.tsx
// A window's large action button (the power button, a lock's Lock and Unlock): its command (useDeviceCommand), worn
// in the colour of where it leads, or the question it asks first in its place (drawn by the command: inline). Every large action of a device window
// is this one, so they look and behave alike (architecture review 2026-12-06, item 1: a lock's two buttons were two
// different looks in one window).

import type { CSSProperties, ReactNode } from "react";
import type { DeviceCommand } from "@/hooks/useDeviceCommand";

export default function DeviceAction({ command, leads, icon, label, compact = false }: {
  command: DeviceCommand;
  /** The colour of where a tap leads (stateColors.leadsTo). */
  leads: Record<string, string>;
  icon: ReactNode;
  label: ReactNode;
  /** The smaller button that sits in a row beside the device's other choices (PowerSection). */
  compact?: boolean;
}) {
  if (command.asking) return <>{command.question}</>;
  return (
    <button className={`big-toggle action${compact ? " compact" : ""}`} style={leads as CSSProperties}
      onClick={command.request} aria-busy={command.pending || undefined}>
      {icon} {label}
    </button>
  );
}
