// src/components/settings/MappingFields.tsx
// The editable fields of ONE device's mapping — the 3D objects that show it,
// type, category, label, "confirm before toggling", a light's intensity, the
// linked entity and the automation — for its card in Advanced Settings › Devices.
//
// ⚠️ TWO EDITORS FOR THE SAME RECORD, IN ONE MODAL (round 10, 2.496.156).
// The bound-objects table and the entity table each rendered these fields
// themselves. ad68ef49 had to make "the two identical dropdowns in one modal
// stop disagreeing"; the label still committed two ways (a 500 ms debounce in
// one, on blur in the other), and the linked entity's hint said "ring only" in
// one table while the other, correctly, said it adds an on/off switch. The
// fields, their drafts and their words are here once, each a field of the card
// (CardField), what it is for in its name's (i).

import { ShieldCheck } from "lucide-react";
import OnOffToggle from "@/components/common/OnOffToggle";
import Dropdown from "@/components/common/Dropdown";
import EntityPicker from "./EntityPicker";
import CardField from "./CardField";
import SearchPicker from "@/components/common/SearchPicker";
import { ObjectName } from "@/components/common/IdText";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { objectOffers, type ObjectLinks } from "@/config/deviceRecord";
import { useDialogSetting } from "@/hooks/useDialogSetting";
import { patchMapping } from "@/config/mappingEdits";
import { CATEGORY_ORDER, CATEGORY_LABELS, effectiveCategory, subjectOf } from "@/config/EntityCategories";
import { offersAskSetting } from "@/utils/domainRules";
import { maySwitchDomain } from "@/auth/permissions";
import { ROLE_LABELS, ROLE_ORDER } from "@/auth/roles";
import { labelField } from "@/config/EntityMap";
import { ENTITY_DOMAINS, type HassEntity } from "@/types/ha.types";
import type { Category, EntityMapping, EntityType } from "@/types/scene.types";

/**
 * A mapping row's clicked fields (type, category, link, "ask first", "show in 3D"): `draftField` writes a change as the
 * dialog (its setting's row, `deviceFields`: at once on this device, to every other one at Save) and `m` is the
 * mapping. Shared by this table and the entity map's own row (written out in both until 2.496.263). A label and an
 * intensity are typed: they wait the one pause (config/dialogSettings TYPED_DELAY_MS).
 */
export function useMappingDraft(entryKey: string, mapping: EntityMapping) {
  const fields = useDialogSetting("deviceFields", entryKey);
  const draftField = (change: Partial<EntityMapping>) => fields.set(patchMapping(entryKey, change));
  return { draftField, m: mapping };
}

export interface MappingFieldsProps {
  /** The device's key in the map: what its changes are written to. */
  entryKey: string;
  entityId: string;
  mapping: EntityMapping;
  /** This row's own live entity (its device_class decides the category). */
  entity: HassEntity | undefined;
  /** Its "3D object" field: the objects that show it. */
  objects: ObjectsFieldProps;
}

/** The card in Advanced Settings › Devices: every field, "3D object" first. */
export default function MappingFields(props: MappingFieldsProps) {
  const f = useMappingFieldParts(props);
  return <>{f.object}{f.type}{f.category}{f.label}{f.intensity}{f.linked}{f.automation}</>;
}

/**
 * ⚠️ EACH FIELD DEFINED ONCE, LAID OUT BY TWO WINDOWS (owner, 2026-12-06): the Devices card shows them all, "3D object"
 * first (MappingFields); a device's own settings (DeviceSettingsWindow) shows its Label first and folds the rest under
 * "More". Each part is the same field, its words, its draft and its (i), wherever it is drawn.
 */
export function useMappingFieldParts({ entryKey, entityId, mapping, entity, objects }: MappingFieldsProps) {
  const label = useDialogSetting<"deviceLabel", string>("deviceLabel", entryKey);
  const intensity = useDialogSetting<"deviceIntensity", number>("deviceIntensity", entryKey);
  const { draftField, m } = useMappingDraft(entryKey, mapping);

  // The owner's own name, or empty with the name actually shown in grey (EntityMap.labelField)
  const named = labelField(entityId, m.label, entity?.attributes.friendly_name as string | undefined);
  const ratio = intensity.value ?? m.lightIntensityRatio ?? 0;
  const pct = Math.round(ratio * 100);
  return {
    // ⚠️ "3D OBJECT" FIRST on the Devices card (owner, 2026-11-06): right under the card's first line, above Type; a
    // device not on the map shows it alone, so the field is at the same place on both lists' cards
    object: <CardField label={OBJECT_FIELD}><ObjectsField {...objects} /></CardField>,
    type: (
      <CardField label="Type" tip="What kind of device this is: it decides the window that opens for it.">
        <Dropdown<EntityType> value={m.type} ariaLabel="Type"
          onChange={(type) => draftField({ type })}
          options={ENTITY_DOMAINS.map((t) => ({ value: t, label: t }))} />
      </CardField>
    ),
    category: (
      <CardField label="Category" tip="Which of the map's filter groups this device belongs to.">
        <Dropdown<Category> value={effectiveCategory(subjectOf(entityId, m, entity))}
          // `categoryPicked` records that this was CHOSEN. Without it the pick
          // round-trips through the legacy-default discard and the dropdown
          // snaps straight back — six of the options were unselectable.
          onChange={(category) => draftField({ category, categoryPicked: true })}
          ariaLabel="Category"
          options={CATEGORY_ORDER.map((c) => ({ value: c, label: CATEGORY_LABELS[c] }))} />
      </CardField>
    ),
    label: (
      <CardField label="Name" tip="The name shown for this device. Leave it empty to use the device's own name.">
        {/* Written after the one pause once typing stops (config/dialogSettings), or at once on leaving the field. */}
        <input placeholder={named.placeholder} aria-label="Name"
          value={label.value ?? named.value}
          onChange={(e) => label.set(e.target.value, patchMapping(entryKey, { label: e.target.value }))}
          onBlur={label.flush} />
      </CardField>
    ),
    intensity: m.type === "light" && (
      <CardField label="Intensity" tip="This light's glow on the map, more or less than its live brightness and the Light effect strength setting give it. 0% changes nothing.">
        {/* its value right of its track, as a Settings slider's on a wide screen (.setting-row-value) */}
        <div className="card-slider">
          <input type="range" min={-100} max={100} step={5} value={pct}
            onChange={(e) => {
              const r = Number(e.target.value) / 100;
              intensity.set(r, patchMapping(entryKey, { lightIntensityRatio: r }));
            }}
            onMouseUp={intensity.flush}
            onTouchEnd={intensity.flush}
            aria-label={`Intensity override for ${entityId}`} />
          <span className="setting-row-value">{pct > 0 ? "+" : ""}{pct}%</span>
        </div>
      </CardField>
    ),
    // ONE link for every type (owner, 2026-10-22: a camera's "Motion sensor" merged into it) — see
    // EntityMapping.linkedEntityId. What it drives follows what it is: a switch gets an on/off in the device's
    // window, a motion sensor linked to a camera drives its beam; every one is the badge's bottom-right pill.
    linked: (
      <CardField label="Linked entity">
        <EntityPicker value={m.linkedEntityId}
          onChange={(id) => draftField({ linkedEntityId: id })}
          onClear={() => draftField({ linkedEntityId: undefined })}
          allowCustom
          placeholder={m.type === "camera" ? "Linked entity, its motion sensor or a switch…" : "Linked entity, a switch or a sensor…"} />
      </CardField>
    ),
    // The villa's automation that runs this device (EntityMapping.automationId, owner 2026-12-11): an on/off for it in
    // the device's window, under the linked entity's row.
    automation: (
      <CardField label="Automation" tip={`An automation of the villa that runs this device: the device's window shows a switch to turn it on or off, under the linked entity. Shown to: ${AUTOMATION_SWITCHERS}.`}>
        <EntityPicker value={m.automationId} domains={["automation"]}
          onChange={(id) => draftField({ automationId: id })}
          onClear={() => draftField({ automationId: undefined })}
          placeholder="An automation…" />
      </CardField>
    ),
  };
}

/** The profiles a device's automation is shown to (permissions.maySwitch over the automation domain), by their names. */
const AUTOMATION_SWITCHERS = ROLE_ORDER.filter((r) => maySwitchDomain(r, "automation")).map((r) => ROLE_LABELS[r]).join(", ");

/** The "3D object" field's name: a device's card in Devices, on the map or not. */
export const OBJECT_FIELD = "3D object";

export interface ObjectsFieldProps {
  entityId: string;
  /** The objects that show it (deviceRecord.objectLinks' byDevice). */
  objects: readonly string[];
  /** Every object of the model and what it shows: the search's rows. */
  links: ObjectLinks;
  onAdd: (object: string, entityId: string) => void;
  /** A device on the map: its objects and settings moved to another entity of the villa's system (its search's pick). */
  onMoveTo?: (entityId: string, to: string) => void;
  /** An object re-mapped to this device given back to the model's own device (mappingEdits.giveObjectBack). */
  onGiveBack?: (object: string, entityId: string) => void;
}

/**
 * ⚠️ ONE PLACE FOR A DEVICE'S 3D OBJECTS (owner, 2026-11-06): the objects that show it, linked by their name or bound,
 * then an "Add a 3D object…" search, a field of the card's own size (owner, 2026-12-04: its small pills beside the
 * full fields under them read as another style). ⚠️ NO OBJECT IS TAKEN OFF A DEVICE HERE (owner,
 * 2026-11-21: "remove hide"): since 2.496.868 each object is a row whose ✕ gives a re-mapped object back to the
 * model's own device; the hiding edit went with its pill. The search lists the model's
 * objects, those showing nothing first, each saying what it shows; picking one shows this device on it (bindMesh).
 * It replaced Villa's "Bound 3D objects" lists and Devices' "· 3D object: …" with its pencil.
 * ⚠️ SAID FOR WHAT IT IS, ON ITS ONE LINE (owner, 2026-11-12: "camera.storage_room" pointed at another camera read as
 * a second device): each object by its cube (ObjectName, the same in the search's rows), its hover saying it is the
 * model's object and whom it shows; the search says what it moves, and when an object was re-mapped to this device
 * ("Re-mapped to this device · search to point it at another entity…", owner, 2026-11-12: it did not say so).
 * ⚠️ ON THE MAP, ITS SEARCH LISTS THE VILLA'S ENTITIES (owner, 2026-11-11: a device renamed in the villa's system could
 * not be given its new name here, the search listing only the model's objects): a device on the map with 3D objects
 * moves them and its settings to the entity picked (mappingEdits.repointDevice, asked first); the model's objects are
 * the search of a device not on the map, or of one no object shows yet.
 */
export function ObjectsField({ entityId, objects, links, onAdd, onMoveTo, onGiveBack }: ObjectsFieldProps) {
  const nameOf = useEntityLabel();
  // ⚠️ TWO FIELDS, WHAT THE MODEL HAS AND WHAT DRIVES IT (owner, 2026-11-21: "camera.server_room" beside "Re-mapped to
  // this device · search to point it…" read as the old camera still linked): at the left the object's own name in the
  // model, greyed and fixed, its hover saying which device it showed originally; at the right which device drives it:
  // this one, a chosen value with its ✕ (back to the model's own device), when it was re-mapped here; empty, with its
  // hint, when the object is this device's own.
  if (onMoveTo && objects.length > 0) {
    return (
      <div className="object-rows">
        {objects.map((o) => {
          const remapped = o !== entityId;
          return (
            <div key={o} className="object-row">
              <div className="object-model" aria-readonly="true" data-tip={`Originally: ${nameOf(o)}`}>
                {/* its name alone (owner, 2026-12-15: "remove the in the 3D model redundant text"): the cube says it */}
                <ObjectName name={o} />
              </div>
              <div className="object-device">
                <EntityPicker exclude={entityId} value={remapped ? entityId : undefined}
                  placeholder="Edit entity…"
                  onChange={(to) => onMoveTo(entityId, to)}
                  onClear={remapped && onGiveBack ? () => onGiveBack(o, entityId) : undefined} />
              </div>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className="group-members">
      <div className="group-members-add">
        <SearchPicker placeholder="Add a 3D object…" onPick={(o) => onAdd(o, entityId)}
          empty={links.shows.size === 0 ? "No 3D model loaded yet." : undefined}
          rows={(q) => objectOffers(q, links, entityId).map(({ object, shows }) => ({
            key: object, label: <ObjectName name={object} />,
            side: shows === null ? "shows nothing yet" : `shows ${nameOf(shows)}, moves it here`,
          }))} />
      </div>
    </div>
  );
}

/**
 * "Confirm before toggling", on the device card's own line, at its right (owner, 2026-10-22: no checkbox among the
 * fields; owner, 2026-11-03: On | Off, as every on/off setting). Only where a tap or its window's switch would act at once (domainRules.offersAskSetting): never on a
 * siren, which always asks.
 */
export function ConfirmToggle({ m, draftField }: { m: EntityMapping; draftField: (change: Partial<EntityMapping>) => void }) {
  if (!offersAskSetting(m.entityId)) return null;
  return (
    <OnOffToggle compact ariaLabel="Confirm before toggling" className="config-confirm" on={!!m.requireConfirm}
      onChange={(requireConfirm) => draftField({ requireConfirm })}
      title="Confirm before toggling: a tap on its badge opens its window, and its on/off asks first"
      icon={<ShieldCheck size={16} />} label="Confirm before toggling" />
  );
}
