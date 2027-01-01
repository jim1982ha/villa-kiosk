// src/components/settings/DeviceSettingsWindow.tsx
// ⚠️ A DEVICE WINDOW'S EDIT OPENS THIS DEVICE'S OWN SHORT SETTINGS (owner, 2026-12-06): it opened Advanced Settings ›
// Devices with the raw entity id typed in its search, a card of seven fields, no room, and grouping in a section
// below that needed the name typed again. Here: its name first, its room (read only: the villa's system sets it), the
// devices it is shown together with, and the other fields folded under "More". Every field is the Devices card's own
// (MappingFields' parts, useObjectEdits) and grouping is Grouped devices' own edit (useGroupEdit), so a change made
// here is the change made there. Advanced Settings › Devices stays the full list.
//
// ⚠️ SAVE AND CANCEL ARE ADVANCED SETTINGS' (useDraftedSlice over ADVANCED_SETTINGS_KEYS, footerExits): every edit
// shows at once on this device and reaches every other one at Save; Cancel, Escape and the backdrop put it back. Only a
// profile that may edit the villa's set-up opens it (pages/surfaces mayOpen, the editDevices door).

import type { ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import Window, { WindowHeader } from "@/components/common/Window";
import ModalFooter, { footerExits } from "@/components/common/ModalFooter";
import RemovablePill from "@/components/common/RemovablePill";
import ProblemLine from "@/components/common/ProblemLine";
import { useAppNotice } from "@/components/hud/AppNotice";
import { PendingFields } from "@/hooks/useDialogSetting";
import { useDraftedSlice } from "@/hooks/useDraftedSlice";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { ADVANCED_SETTINGS_KEYS } from "@/config/configSlice";
import { useConfig } from "@/config/ConfigContext";
import { deviceRoom } from "@/config/devicePlace";
import { groupOf, newGroupId, showApartEdit, showTogetherEdit } from "@/config/deviceGroups";
import { useHA } from "@/ha/HAStateStore";
import type { EntityMapping } from "@/types/scene.types";
import CardField from "./CardField";
import EntityPicker from "./EntityPicker";
import Fold from "./Fold";
import RemoteReplacedNote from "./RemoteReplacedNote";
import { useObjectEdits } from "./ConfigEditor";
import { useGroupEdit } from "./GroupedDevices";
import { ConfirmToggle, OBJECT_FIELD, ObjectsField, useMappingDraft, useMappingFieldParts, type ObjectsFieldProps } from "./MappingFields";

export default function DeviceSettingsWindow({ entityId, onClose }: {
  entityId: string;
  /** Close it: the device's window comes back (pages/screen panelReturn). */
  onClose: () => void;
}) {
  const own = useDraftedSlice(ADVANCED_SETTINGS_KEYS);
  const notice = useAppNotice();
  // as Advanced Settings does: over another open dialog (`own.nested`) its Save / Cancel are that one's, and closing
  // hands every change waiting for Save to it (DraftedSlice.close)
  const commit = own.nested ? undefined
    : { dirty: own.dirty, saving: own.saving, error: own.problem, save: own.save, discard: () => { own.discard(); } };
  const back = () => { own.close(); onClose(); };
  const exit = commit ? footerExits(commit, onClose, notice).cancel : back;
  const name = useEntityLabel()(entityId);
  return (
    <PendingFields pending={own.pending}>
    <Window kind="content" label={`${name} Configuration`} onClose={exit} className="settings-modal device-settings-window">
      <WindowHeader focus title={`${name} Configuration`} icon={<SlidersHorizontal size={22} />} />
      <div className="modal-body">
        <DeviceSettingsFields entityId={entityId} />
      </div>
      <RemoteReplacedNote replaced={own.replaced} onDismiss={own.dismissReplaced} />
      <ModalFooter onClose={back} commit={commit} back={{ go: exit }} actions={own.nested ? <span /> : undefined} />
    </Window>
    </PendingFields>
  );
}

/** The window's fields, in their order: name, room, shown together with, then "More" folded. */
export function DeviceSettingsFields({ entityId }: { entityId: string }) {
  const { config, resolvedRooms } = useConfig();
  const mapping = config.entityMap[entityId];
  const objectEdits = useObjectEdits();
  const objects: ObjectsFieldProps = {
    entityId, objects: objectEdits.links.byDevice.get(entityId) ?? [], links: objectEdits.links,
    onAdd: objectEdits.addObject, onMoveTo: mapping ? objectEdits.moveTo : undefined,
    onGiveBack: mapping ? objectEdits.giveBack : undefined,
  };
  const room = deviceRoom(resolvedRooms, entityId);
  const roomField = (
    // ⚠️ WHERE THE ROOM IS CHANGED IS ITS (i) (owner, 2026-12-15: "Remove the redundant text for the room and show the
    // description as tooltip of an (i) icon instead"): the field says the room alone, as every other field its value
    <CardField label="Room" tip="The room is maintained in the villa's system.">
      <div className="device-settings-room" aria-readonly="true">
        <span>{room || "None"}</span>
      </div>
    </CardField>
  );
  return (
    <>
      {mapping
        ? <MappedFields entityId={entityId} mapping={mapping} objects={objects} room={roomField} />
        : (
          <>
            {roomField}
            <ShowTogether entityId={entityId} />
            {/* a device not on the map: its "3D object" field alone, as its card in Devices */}
            <Fold title="Additional Parameters"><CardField label={OBJECT_FIELD}><ObjectsField {...objects} /></CardField></Fold>
          </>
        )}
      {objectEdits.dialog}
    </>
  );
}

/** A device on the map: its Name first, the room, together with, and every other field of its card under "More". */
function MappedFields({ entityId, mapping, objects, room }: {
  entityId: string; mapping: EntityMapping; objects: ObjectsFieldProps; room: ReactNode;
}) {
  const { entities } = useHA();
  const f = useMappingFieldParts({ entryKey: entityId, entityId, mapping, entity: entities[entityId], objects });
  const { draftField, m } = useMappingDraft(entityId, mapping);
  return (
    <>
      {f.label}
      {room}
      <ShowTogether entityId={entityId} />
      <Fold title="Additional Parameters">
        {f.object}{f.type}{f.category}{f.intensity}{f.linked}{f.automation}
        <ConfirmToggle m={m} draftField={draftField} />
      </Fold>
    </>
  );
}

/** "Show together with": the devices this one is shown with on the map (its group), each with its ✕, and a picker of
 *  the villa's devices to add one (deviceGroups.showTogetherEdit: joins or makes the group, as Grouped devices does). */
function ShowTogether({ entityId }: { entityId: string }) {
  const { config } = useConfig();
  const nameOf = useEntityLabel();
  const { edit, notice } = useGroupEdit();
  const group = groupOf(config.deviceGroups, entityId);
  const mates = group ? [group.primaryEntityId, ...group.memberEntityIds].filter((id) => id !== entityId) : [];
  return (
    <>
      <CardField label="Grouped With" tip={<>
        Devices representing a single unit, such as a temperature and humidity sensor, displayed as one badge on the
        map. The first device holds the badge; the others are listed in its window.
      </>}>
        <div className="group-members">
          {mates.map((id) => (
            <RemovablePill key={id} label={nameOf(id)} tip={id} removeLabel={`Remove from group: ${nameOf(id)}`}
              onRemove={() => { const e = showApartEdit(config.deviceGroups, entityId, id); if (e) edit(e); }} />
          ))}
          <div className="group-members-add">
            <EntityPicker exclude={entityId} placeholder="Select a device to group…"
              onChange={(id) => edit(showTogetherEdit(config.deviceGroups, entityId, id, newGroupId()))} />
          </div>
        </div>
      </CardField>
      <ProblemLine>{notice}</ProblemLine>
    </>
  );
}
