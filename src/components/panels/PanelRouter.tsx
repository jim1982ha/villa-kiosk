// src/components/panels/PanelRouter.tsx
// Picks the correct control panel for the active entity, based on mapping.type.

import type { OpenDevice } from "@/types/panel.types";
import { useHAEntity } from "@/hooks/useHAEntity";
import LightPanel from "./LightPanel";
import ACPanel from "./ACPanel";
import LockPanel from "./LockPanel";
import CameraPanel from "./CameraPanel";
import SensorPanel from "./SensorPanel";
import CoverPanel from "./CoverPanel";
import FanPanel from "./FanPanel";
import SwitchPanel from "./SwitchPanel";
import MediaPanel from "./MediaPanel";
import GenericPanel from "./GenericPanel";

interface Props {
  /** The open device as it is set NOW (openDevice): a rename or a change made while it was open shows at once. */
  active: OpenDevice;
  onClose: () => void;
  pinContinuous?: () => () => void;
  /** Swap the open panel to another entity — used by the camera panel's
   *  prev/next buttons to cycle cameras without closing. */
  onOpenEntity?: (entityId: string) => void;
}

export default function PanelRouter({ active, onClose, pinContinuous, onOpenEntity }: Props) {
  const entity = useHAEntity(active.entityId);
  // Every panel's title comes from mapping.label: the name every screen gives the device (openDevice, through
  // displayLabelFor), so no panel shows the raw-id label a mesh binding can leave behind.
  const mapping = { ...active.mapping, label: active.label };
  const props = { entity, mapping, onClose };

  // ⚠️ A MERGED DEVICE OPENS ITS OWN KIND'S WINDOW, WHATEVER IT IS (owner, 2026-12-06: "one window with its readings'
  // graph together"): the frame adds its merged readings under its controls (BasePanel, MergedReadings). A device
  // merged around a reading opened a window of its own here (DeviceGroupPanel), one with no controls and no "Also on
  // this device"; one merged around a switch or a lock, its own window with its members as lines (2.496.260).

  // Explicit request for the compact panel over the type's own experience —
  // set ONLY by a camera long-press (see ActivePanel.detail's docstring for
  // why this is the same quick-action/compact-panel split isQuickToggle makes
  // for light/switch/fan, not an arbitrary type check).
  if (active.detail) {
    return <GenericPanel {...props} />;
  }

  // One panel per entity, chosen purely by type. Types with no controls of
  // their own fall through to GenericPanel's state + 24h history (see default).
  switch (mapping.type) {
    case "light":
      return <LightPanel {...props} />;
    case "climate":
      return <ACPanel {...props} />;
    case "lock":
      return <LockPanel {...props} />;
    case "camera":
      return <CameraPanel {...props} pinContinuous={pinContinuous} onOpenEntity={onOpenEntity} />;
    case "sensor":
    case "binary_sensor":
      return <SensorPanel {...props} />;
    case "cover":
      return <CoverPanel {...props} />;
    case "fan":
      return <FanPanel {...props} />;
    case "switch":
    case "input_boolean":
      return <SwitchPanel {...props} />;
    case "media_player":
      return <MediaPanel {...props} />;
    default:
      return <GenericPanel {...props} />;
  }
}
